import type { ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelInfo } from '@orquel/ipc-contract';
import { startToolServer, TOOL_SERVER, type ToolServer } from '../agent/tool-server';
import {
  afterExit,
  CLIS,
  cliFolder,
  defaultSpawn,
  jsonLines,
  killTree,
  removeFolder,
  sweepRunFolders,
  toPrompt,
  type CliProvider,
  type Spawner,
} from './cli';
import { ProviderError, unknownModel, type ProviderAdapter, type StreamPart } from './types';

/**
 * External agent over the Agent Client Protocol (agentclientprotocol.com): JSON-RPC on the CLI's
 * stdin/stdout. The CLI lists the models the user's own plan allows (`session/new`), answers a prompt
 * in chunks, and reports token usage. Orquel runs one fresh session per answer, offers no file system
 * or terminal to the agent, and turns down every permission request but those for Orquel's own tools
 * (which ask by Orquel's rules).
 */
export interface AcpAgent {
  provider: CliProvider;
  /** Flags that start the ACP server with every tool, MCP server and instruction file off. */
  args: readonly string[];
  /** How a model is chosen at start; without it, Orquel picks it over ACP after `session/new`. */
  modelArgs?: (model: string) => string[];
  /**
   * The session mode that asks before every tool. Orquel switches to it (Orquel then refuses every
   * request) and will not send a prompt if the agent does not confirm it.
   */
  askMode?: string;
  /** How this CLI takes Orquel's tools; without it (never seen working) it stays a chat. */
  tools?: {
    /** Flags with the tools' names, instead of `noToolArgs`. */
    args?: (names: string[]) => string[];
    /** Whether a permission request is for one of Orquel's tools, by what the CLI itself reports. */
    isOurs?: (call: { name?: unknown; kind?: unknown }, names: string[]) => boolean;
  };
  /** Flags for an answer without tools. */
  noToolArgs?: readonly string[];
  /** Settings passed as variables, for CLIs that turn their tools off only in config. */
  env?: Readonly<Record<string, string>>;
}

/**
 * Copilot CLI 1.0.121 (`copilot --help`, read 2026-12-04). It keeps its own session log on disk; no flag
 * turns it off. An empty `--available-tools` still left it reading files and running read-only commands
 * unasked (checked 2026-12-07): deny rules win over everything, so every tool kind is denied as well.
 */
export const COPILOT: AcpAgent = {
  provider: 'copilot',
  args: [
    '--acp',
    '--no-custom-instructions',
    '--disable-builtin-mcps',
    '--disable-client-telemetry',
    '--disallow-temp-dir',
    '--deny-tool=shell',
    '--deny-tool=write',
    '--deny-tool=read',
    '--deny-tool=url',
    '--deny-tool=memory',
  ],
  modelArgs: (model) => ['--model', model],
  noToolArgs: ['--available-tools'],
  tools: {
    args: (names) => [
      `--available-tools=${names.map((n) => `${TOOL_SERVER}-${n}`).join(',')}`,
      `--allow-tool=${TOOL_SERVER}`,
    ],
  },
};

/**
 * Antigravity CLI 1.5.24 (`agy acp --help`, read 2026-12-05). Google's FAQ (antigravity.google/docs/faq,
 * read 2026-12-04) permits running the unmodified harness through its supported interfaces, including
 * "wrapping it with a third-party UI (for example, via Agent Client Protocol)"; reusing its OAuth tokens
 * or turning it into a raw model proxy is not, and Orquel does neither.
 */
export const ANTIGRAVITY: AcpAgent = {
  provider: 'antigravity',
  args: ['acp', '--disable-telemetry'],
  askMode: 'default',
  tools: {
    isOurs: ({ name, kind }, names) =>
      kind === 'other' && names.some((n) => name === `mcp_${TOOL_SERVER}_${n}`),
  },
};

/** Mistral Vibe's own ACP server (`vibe-acp` 3.2.1, winget MistralAI.MistralVibe.ACP), signed in with the user's plan. */
// Its default mode, accept-edits, approves file edits without asking: Orquel switches to `ask`. Even
// in `ask` it runs read-only shell commands unasked, outside its folder too (checked 2026-12-07), and
// has no flag for that: its `VIBE_*` variables override the user's config for this process only.
export const VIBE: AcpAgent = {
  provider: 'vibe',
  args: [],
  askMode: 'ask',
  env: { VIBE_DISABLED_TOOLS: '["*"]', VIBE_OUTSIDE_WORKDIR: 'deny' },
};

/** Kimi Code 2.9.0 (`kimi acp`, read 2026-12-05): models and thinking as config options; `default` = manual approvals. */
// No tools yet: it connects to Orquel's server, but no answer could be checked (plan without access).
export const KIMI: AcpAgent = { provider: 'kimi', args: ['acp'], askMode: 'default' };

/** How long a CLI may take to start and open a session before Orquel stops it. */
export const SETUP_MS = 60_000;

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
    private readonly stderr: () => string = () => '',
    private readonly isOurs: (call: Record<string, unknown>) => boolean = () => false,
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
        w.reject(ProviderError.of('server', null, null, `cli exited: ${this.stderr().trim()}`));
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

  /** The agent asking us something: only Orquel's own tools may run, anything else is not offered. */
  private answer(id: unknown, method: string, params: unknown) {
    const { toolCall, options } = (params ?? {}) as {
      toolCall?: Record<string, unknown>;
      options?: { optionId?: unknown; kind?: unknown }[];
    };
    // Saying no lets it go on and answer; "cancelled" would end the answer there.
    const kind = toolCall && this.isOurs(toolCall) ? 'allow_once' : 'reject_once';
    const choice = (Array.isArray(options) ? options : []).find((o) => o.kind === kind);
    const reply =
      method === 'session/request_permission'
        ? {
            result: {
              outcome: choice
                ? { outcome: 'selected', optionId: choice.optionId }
                : { outcome: 'cancelled' },
            },
          }
        : { error: { code: -32601, message: 'not offered' } };
    this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n');
  }
}

/** The CLI's error message mapped to the usual kinds (its text stays in the core's log). */
function rpcError(error: unknown): ProviderError {
  const message = String((error as { message?: unknown })?.message ?? '').slice(0, 300);
  // Signed in, but the plan does not include it (Kimi sends this as -32000 too).
  if (/subscription|upgrade your plan/i.test(message))
    return ProviderError.of('entitlement', null, null, message);
  // -32000 is ACP's "authentication required" (Antigravity, Vibe say it in their own words).
  if ((error as { code?: unknown })?.code === -32000 || /api key/i.test(message))
    return ProviderError.of('auth', null, null, message);
  if (/not available|unknown model|not found/i.test(message))
    return ProviderError.of('not_found', null, null, message);
  if (/auth|log ?in|sign ?in|token/i.test(message))
    return ProviderError.of('auth', null, null, message);
  if (/rate|quota|limit|premium request|exceeded/i.test(message))
    return ProviderError.of('rate_limit', null, null, message);
  return ProviderError.of('server', null, null, message);
}

type ConfigOption = {
  id?: unknown;
  category?: unknown;
  currentValue?: unknown;
  options?: { value?: unknown; name?: unknown; _meta?: { thinking_levels?: unknown } }[];
};
type Session = {
  sessionId?: unknown;
  models?: { availableModels?: { modelId?: unknown; name?: unknown }[]; currentModelId?: unknown };
  modes?: { currentModeId?: unknown };
  configOptions?: ConfigOption[];
};
const option = (s: Session, category: string) =>
  (Array.isArray(s.configOptions) ? s.configOptions : []).find((o) => o.category === category);
const values = (o: ConfigOption | undefined) =>
  (o?.options ?? []).filter(
    (v): v is { value: string; name?: unknown; _meta?: { thinking_levels?: unknown } } =>
      typeof v.value === 'string' && SAFE_MODEL.test(v.value),
  );

/** The models a session offers: ACP's model list, else the "model" config option (Mistral Vibe). */
export function sessionModels(s: Session): ModelInfo[] {
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  const add = (id: unknown, name: unknown, efforts: string[]) => {
    if (typeof id !== 'string' || !SAFE_MODEL.test(id) || seen.has(id)) return;
    seen.add(id);
    const label = typeof name === 'string' && name.length <= 200 ? name : id;
    models.push({
      ...unknownModel(id, label),
      efforts,
      reasoning: efforts.length ? 'supported' : 'unknown',
    });
  };
  const listed = s.models?.availableModels ?? [];
  if (listed.length) for (const m of listed) add(m.modelId, m.name, []);
  else {
    const efforts = values(option(s, 'thought_level')).map((v) => v.value);
    for (const v of values(option(s, 'model'))) {
      // Vibe states each model's own levels; fall back to the session's thinking option.
      const own = v._meta?.thinking_levels;
      const levels = Array.isArray(own)
        ? own.filter((l): l is string => typeof l === 'string' && SAFE_MODEL.test(l))
        : efforts;
      add(v.value, v.name, levels);
    }
  }
  return models;
}

async function open(
  agent: AcpAgent,
  spawner: Spawner,
  cwd: string,
  extra: string[],
  onNotify: (m: string, p: Record<string, unknown>) => void,
  onChild: (child: ChildProcess) => void = () => {},
  signal?: AbortSignal,
  ours?: { server: ToolServer; names: string[] },
) {
  let child: ChildProcess;
  try {
    child = spawner(CLIS[agent.provider].binary(), [...agent.args, ...extra], cwd, agent.env);
  } catch {
    throw ProviderError.of('unavailable');
  }
  onChild(child);
  const missing = new Promise<never>((_, reject) =>
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? ProviderError.of('unavailable') : ProviderError.of('server')),
    ),
  );
  missing.catch(() => {});
  // The CLI's own last words, for the core's log only (never shown, never kept).
  let stderr = '';
  child.stderr?.on('data', (c: Buffer) => {
    stderr = (stderr + c.toString('utf8')).slice(-600);
  });
  const rpc = new Rpc(
    child,
    onNotify,
    () => stderr,
    (call) => !!ours && (agent.tools?.isOurs?.(call, ours.names) ?? false),
  );
  const call = (method: string, params: unknown) =>
    Promise.race([rpc.call(method, params), missing]);
  // Setup has a time limit and obeys stop/pause; a CLI that fails or hangs here is stopped, never left running.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(ProviderError.of('timeout', null, null, 'acp setup')),
      SETUP_MS,
    );
    onAbort = () => reject(ProviderError.of('server', null, null, 'stopped'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  limit.catch(() => {});
  try {
    await Promise.race([
      call('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }),
      limit,
    ]);
    const session = (await Promise.race([
      call('session/new', {
        cwd,
        mcpServers: ours
          ? [
              {
                type: 'http',
                name: TOOL_SERVER,
                url: ours.server.url,
                headers: [{ name: 'Authorization', value: `Bearer ${ours.server.token}` }],
              },
            ]
          : [],
      }),
      limit,
    ])) as Session;
    if (typeof session?.sessionId !== 'string')
      throw ProviderError.of('server', null, null, 'no session');
    return { child, rpc, call, session, sessionId: session.sessionId };
  } catch (error) {
    killTree(child);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Before the prompt: the mode that asks before every tool (confirmed, or no prompt is sent), then the
 * model and effort through whichever ACP call the agent offers.
 */
async function prepare(
  agent: AcpAgent,
  conn: { session: Session; sessionId: string; call: (m: string, p: unknown) => Promise<unknown> },
  model: string,
  effort: string | null,
) {
  const { session, sessionId, call } = conn;
  if (agent.askMode && session.modes?.currentModeId !== agent.askMode) {
    try {
      await call('session/set_mode', { sessionId, modeId: agent.askMode });
    } catch {
      throw ProviderError.of(
        'server',
        null,
        null,
        'could not switch the agent to ask before tools',
      );
    }
  }
  if (!agent.modelArgs) {
    const config = option(session, 'model');
    if (session.models?.availableModels?.length) {
      if (session.models.currentModelId !== model)
        await call('session/set_model', { sessionId, modelId: model });
    } else if (config && config.currentValue !== model) {
      if (!values(config).some((v) => v.value === model)) throw ProviderError.of('not_found');
      await call('session/set_config_option', { sessionId, configId: config.id, value: model });
    }
  }
  const level = option(session, 'thought_level');
  if (
    effort !== null &&
    level &&
    level.currentValue !== effort &&
    values(level).some((v) => v.value === effort)
  )
    await call('session/set_config_option', { sessionId, configId: level.id, value: effort });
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
      const conn = await open(agent, spawner, cwd(), [...(agent.noToolArgs ?? [])], () => {});
      const stop = () => killTree(conn.child);
      signal?.addEventListener('abort', stop, { once: true });
      try {
        return { models: sessionModels(conn.session), limits: null };
      } finally {
        signal?.removeEventListener('abort', stop);
        stop();
      }
    },

    async *send({ model, effort, messages, signal, system, tools, callTool }) {
      if (!SAFE_MODEL.test(model)) throw ProviderError.of('not_found');
      const turn = queue.then(() => undefined);
      let release = () => {};
      queue = new Promise<void>((r) => (release = r));
      let server: ToolServer | null = null;
      try {
        await turn;
        if (signal.aborted) return;
        if (agent.tools && tools?.length && callTool)
          server = await startToolServer(tools, callTool);
        const ours = server ? { server, names: (tools ?? []).map((t) => t.name) } : undefined;
        const prompt = toPrompt(messages, system);
        yield* answer(agent, spawner, cwd(), model, effort, prompt, signal, ours);
      } finally {
        server?.close();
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
  effort: string | null,
  prompt: string,
  signal: AbortSignal,
  ours?: { server: ToolServer; names: string[] },
): AsyncGenerator<StreamPart> {
  // Chunks arrive as notifications; they are handed out in order as the generator is read.
  const parts: StreamPart[] = [];
  let wake = () => {};
  const push = (p: StreamPart) => {
    parts.push(p);
    wake();
  };
  // A fresh empty folder per answer, removed after it: whatever an agent writes in its own folder
  // without asking (Antigravity does) never stays on disk or reaches another session.
  sweepRunFolders(cwd);
  const runDir = mkdtempSync(join(cwd, `${agent.provider}-`));
  let child: ChildProcess | null = null;
  // After the CLI exits: Windows will not delete a folder a running process works in.
  const removeRun = () =>
    void (child ? afterExit(child) : Promise.resolve()).then(() => removeFolder(runDir));
  let conn: Awaited<ReturnType<typeof open>>;
  try {
    conn = await open(
      agent,
      spawner,
      runDir,
      [
        ...(ours ? (agent.tools?.args?.(ours.names) ?? []) : (agent.noToolArgs ?? [])),
        ...(agent.modelArgs?.(model) ?? []),
      ],
      (method, params) => {
        if (method !== 'session/update') return;
        const u = params['update'] as
          { sessionUpdate?: string; content?: { type?: string; text?: unknown } } | undefined;
        const text =
          u?.content?.type === 'text' && typeof u.content.text === 'string' ? u.content.text : '';
        if (!text) return;
        if (u?.sessionUpdate === 'agent_message_chunk') push({ type: 'text', delta: text });
        else if (u?.sessionUpdate === 'agent_thought_chunk')
          push({ type: 'reasoning', delta: text });
      },
      (c) => (child = c),
      signal,
      ours,
    );
  } catch (error) {
    removeRun();
    if (signal.aborted) return;
    throw error;
  }
  const stop = () => {
    conn.rpc.notify('session/cancel', { sessionId: conn.sessionId });
    killTree(conn.child);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await prepare(agent, conn, model, effort);
  } catch (error) {
    signal.removeEventListener('abort', stop);
    killTree(conn.child);
    removeRun();
    throw error;
  }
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
    removeRun();
  }
}
