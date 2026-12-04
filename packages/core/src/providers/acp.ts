import type { ChildProcess } from 'node:child_process';
import type { ModelInfo } from '@orquel/ipc-contract';
import {
  CLIS,
  cliFolder,
  defaultSpawn,
  jsonLines,
  killTree,
  toPrompt,
  type CliProvider,
  type Spawner,
} from './cli';
import { ProviderError, unknownModel, type ProviderAdapter, type StreamPart } from './types';

/**
 * External agent over the Agent Client Protocol (agentclientprotocol.com): JSON-RPC on the CLI's
 * stdin/stdout. The CLI lists the models the user's own plan allows (`session/new`), answers a prompt
 * in chunks, and reports token usage. Orquel runs one fresh session per answer, offers no file system
 * or terminal to the agent, and turns down every permission request, so it stays a chat.
 */
export interface AcpAgent {
  provider: CliProvider;
  /** Flags that start the ACP server with every tool, MCP server and instruction file off. */
  args: readonly string[];
  /** How a model is chosen at start. */
  modelArgs: (model: string) => string[];
}

/** Copilot CLI 1.0.121 (`copilot --help`, read 2026-12-04). It keeps its own session log on disk; no flag turns it off. */
export const COPILOT: AcpAgent = {
  provider: 'copilot',
  args: [
    '--acp',
    '--available-tools',
    '--no-custom-instructions',
    '--disable-builtin-mcps',
    '--disable-client-telemetry',
  ],
  modelArgs: (model) => ['--model', model],
};

/** A model id from the page never becomes a flag: no leading dash, no spaces. */
const SAFE_MODEL = /^[a-z0-9][a-z0-9._:/-]{0,99}$/i;

/** One JSON-RPC conversation with the CLI. */
class Rpc {
  private next = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >();
  readonly done: Promise<void>;

  constructor(
    private readonly child: ChildProcess,
    onNotify: (method: string, params: Record<string, unknown>) => void,
  ) {
    child.stdin?.on('error', () => {});
    this.done = (async () => {
      for await (const msg of jsonLines(child)) {
        const id = msg['id'];
        const method = msg['method'];
        if (typeof method === 'string' && id !== undefined) this.answer(id, method, msg['params']);
        else if (typeof method === 'string')
          onNotify(method, (msg['params'] ?? {}) as Record<string, unknown>);
        else if (typeof id === 'number') {
          const w = this.waiting.get(id);
          this.waiting.delete(id);
          if (msg['error']) w?.reject(rpcError(msg['error']));
          else w?.resolve(msg['result']);
        }
      }
      for (const w of this.waiting.values())
        w.reject(ProviderError.of('server', null, null, 'cli exited'));
    })();
  }

  call(method: string, params: unknown): Promise<unknown> {
    const id = this.next++;
    this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }

  notify(method: string, params: unknown): void {
    this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  /** The agent asking us something: permissions are refused, anything else is not offered. */
  private answer(id: unknown, method: string, params: unknown) {
    const reply =
      method === 'session/request_permission'
        ? { result: { outcome: { outcome: 'cancelled' } } }
        : { error: { code: -32601, message: 'not offered' } };
    void params;
    this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n');
  }
}

/** The CLI's error message mapped to the usual kinds (its text stays in the core's log). */
function rpcError(error: unknown): ProviderError {
  const message = String((error as { message?: unknown })?.message ?? '').slice(0, 300);
  if (/not available|unknown model|not found/i.test(message))
    return ProviderError.of('not_found', null, null, message);
  if (/auth|log ?in|sign ?in|token/i.test(message))
    return ProviderError.of('auth', null, null, message);
  if (/rate|quota|limit|premium request|exceeded/i.test(message))
    return ProviderError.of('rate_limit', null, null, message);
  return ProviderError.of('server', null, null, message);
}

async function open(
  agent: AcpAgent,
  spawner: Spawner,
  cwd: string,
  extra: string[],
  onNotify: (m: string, p: Record<string, unknown>) => void,
) {
  let child: ChildProcess;
  try {
    child = spawner(CLIS[agent.provider].binary(), [...agent.args, ...extra], cwd);
  } catch {
    throw ProviderError.of('unavailable');
  }
  const missing = new Promise<never>((_, reject) =>
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? ProviderError.of('unavailable') : ProviderError.of('server')),
    ),
  );
  missing.catch(() => {});
  child.stderr?.resume();
  const rpc = new Rpc(child, onNotify);
  const call = (method: string, params: unknown) =>
    Promise.race([rpc.call(method, params), missing]);
  await call('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  const session = (await call('session/new', { cwd, mcpServers: [] })) as {
    sessionId?: unknown;
    models?: { availableModels?: { modelId?: unknown; name?: unknown }[] };
  };
  if (typeof session?.sessionId !== 'string')
    throw ProviderError.of('server', null, null, 'no session');
  return { child, rpc, call, session, sessionId: session.sessionId };
}

export function acpAdapter(
  agent: AcpAgent,
  cwd: () => string = cliFolder,
  spawner: Spawner = defaultSpawn,
): ProviderAdapter {
  // One CLI install = one person's plan: answers wait their turn.
  let queue: Promise<unknown> = Promise.resolve();

  return {
    async listModels(_key, signal) {
      const conn = await open(agent, spawner, cwd(), [], () => {});
      const stop = () => killTree(conn.child);
      signal?.addEventListener('abort', stop, { once: true });
      try {
        const seen = new Set<string>();
        const models: ModelInfo[] = [];
        for (const m of conn.session.models?.availableModels ?? []) {
          if (typeof m.modelId !== 'string' || !SAFE_MODEL.test(m.modelId) || seen.has(m.modelId))
            continue;
          seen.add(m.modelId);
          const name = typeof m.name === 'string' && m.name.length <= 200 ? m.name : m.modelId;
          models.push(unknownModel(m.modelId, name));
        }
        return { models, limits: null };
      } finally {
        signal?.removeEventListener('abort', stop);
        stop();
      }
    },

    async *send({ model, messages, signal }) {
      if (!SAFE_MODEL.test(model)) throw ProviderError.of('not_found');
      const turn = queue.then(() => undefined);
      let release = () => {};
      queue = new Promise<void>((r) => (release = r));
      try {
        await turn;
        if (signal.aborted) return;
        yield* answer(agent, spawner, cwd(), model, toPrompt(messages), signal);
      } finally {
        release();
      }
    },
  };
}

async function* answer(
  agent: AcpAgent,
  spawner: Spawner,
  cwd: string,
  model: string,
  prompt: string,
  signal: AbortSignal,
): AsyncGenerator<StreamPart> {
  // Chunks arrive as notifications; they are handed out in order as the generator is read.
  const parts: StreamPart[] = [];
  let wake = () => {};
  const push = (p: StreamPart) => {
    parts.push(p);
    wake();
  };
  const conn = await open(agent, spawner, cwd, agent.modelArgs(model), (method, params) => {
    if (method !== 'session/update') return;
    const u = params['update'] as
      { sessionUpdate?: string; content?: { type?: string; text?: unknown } } | undefined;
    const text =
      u?.content?.type === 'text' && typeof u.content.text === 'string' ? u.content.text : '';
    if (!text) return;
    if (u?.sessionUpdate === 'agent_message_chunk') push({ type: 'text', delta: text });
    else if (u?.sessionUpdate === 'agent_thought_chunk') push({ type: 'reasoning', delta: text });
  });
  const stop = () => {
    conn.rpc.notify('session/cancel', { sessionId: conn.sessionId });
    killTree(conn.child);
  };
  signal.addEventListener('abort', stop, { once: true });
  type Result = { stopReason?: unknown; usage?: { inputTokens?: unknown; outputTokens?: unknown } };
  const out: { result: Result | null; failure: unknown; finished: boolean } = {
    result: null,
    failure: null,
    finished: false,
  };
  void conn
    .call('session/prompt', { sessionId: conn.sessionId, prompt: [{ type: 'text', text: prompt }] })
    .then(
      (r) => (out.result = r as Result),
      (e: unknown) => (out.failure = e),
    )
    .finally(() => {
      out.finished = true;
      wake();
    });
  try {
    while (true) {
      while (parts.length) yield parts.shift() as StreamPart;
      if (out.finished) break;
      await new Promise<void>((r) => (wake = r));
    }
    if (signal.aborted) return;
    if (out.failure)
      throw out.failure instanceof ProviderError ? out.failure : ProviderError.of('server');
    const n = (v: unknown) => (Number.isInteger(v) ? (v as number) : 0);
    const r = out.result;
    yield { type: 'usage', input: n(r?.usage?.inputTokens), output: n(r?.usage?.outputTokens) };
    yield {
      type: 'done',
      stopReason:
        r?.stopReason === 'max_tokens'
          ? 'max_tokens'
          : r?.stopReason === 'cancelled'
            ? 'cancelled'
            : 'end',
    };
  } finally {
    signal.removeEventListener('abort', stop);
    killTree(conn.child);
  }
}
