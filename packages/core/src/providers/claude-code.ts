import type { ChildProcess } from 'node:child_process';
import type { ModelInfo } from '@orquel/ipc-contract';
import { startToolServer, TOKEN_ENV, TOOL_SERVER, type ToolServer } from '../agent/tool-server';
import { CLIS, cliFolder, defaultSpawn, jsonLines, killTree, toPrompt, type Spawner } from './cli';
import { ProviderError, unknownModel, type ProviderAdapter, type StreamPart } from './types';

/**
 * External agent (ADR-025): runs the user's own, unmodified Claude Code CLI so their plan does the
 * work. Every built-in tool, the user's MCP servers, slash commands and customizations are off, and
 * nothing is saved as a CLI session: the only tools it can get are Orquel's own. Orquel never reads
 * the CLI's credentials; it only asks `claude auth status` whether someone is signed in.
 */

/** Aliases `claude --help` documents for `--model` (2.1.337, read 2026-12-04). */
const ALIASES = ['sonnet', 'opus', 'fable'] as const;
/** Effort levels `claude --help` documents for `--effort` (same version and date). */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CHAT_ARGS = [
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-partial-messages',
  '--tools',
  '',
  '--no-session-persistence',
  '--permission-prompts',
  'none',
  '--strict-mcp-config',
  '--disable-slash-commands',
  // A chat, not a coding agent. The CLI still appends its own environment lines (folder, OS); they
  // only reach the user's own account, and no documented flag removes them.
  '--system-prompt',
  'You are Claude, talking with the user in orquel, a desktop chat app.',
];
/** `--safe-mode` also refuses the server we pass, so with tools the user's settings are left out by name. */
const toolArgs = (server: ToolServer) => [
  '--setting-sources',
  '',
  '--mcp-config',
  JSON.stringify({
    mcpServers: {
      [TOOL_SERVER]: {
        type: 'http',
        url: server.url,
        headers: { Authorization: `Bearer \${${TOKEN_ENV}}` },
      },
    },
  }),
  '--allowedTools',
  `mcp__${TOOL_SERVER}`,
];
const toolEnv = (server: ToolServer) => ({
  [TOKEN_ENV]: server.token,
  // An approval waits as long as the user needs; long pages and files arrive whole.
  MCP_TOOL_TIMEOUT: String(24 * 60 * 60 * 1000),
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0',
  MAX_MCP_OUTPUT_TOKENS: '200000',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
});

/** Runs the CLI once; ENOENT = not installed. Resolves with its stdout lines and exit code. */
function run(
  spawner: Spawner,
  args: string[],
  cwd: string,
  stdin: string | null,
  signal?: AbortSignal,
  env?: Readonly<Record<string, string>>,
) {
  let child: ChildProcess;
  try {
    child = spawner(CLIS['claude-code'].binary(), args, cwd, env);
  } catch {
    throw ProviderError.of('unavailable');
  }
  const exited = new Promise<number | 'missing'>((resolve) => {
    child.on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ENOENT' ? 'missing' : -1));
    child.on('close', (code) => resolve(code ?? -1));
  });
  child.stderr?.resume(); // its own diagnostics; never shown, never kept
  child.stdin?.on('error', () => {}); // closed early when the CLI exits first
  child.stdin?.end(stdin ?? '');
  const stop = () => killTree(child);
  signal?.addEventListener('abort', stop, { once: true });
  return { child, exited, done: () => signal?.removeEventListener('abort', stop) };
}

/** Maps the CLI's own error fields to the usual kinds. */
function cliError(event: Record<string, unknown>): ProviderError {
  const status = typeof event['api_error_status'] === 'number' ? event['api_error_status'] : null;
  const code = String(event['error'] ?? '');
  const detail = code.slice(0, 100);
  if (status === 401 || code === 'authentication_failed')
    return ProviderError.of('auth', status, null, detail);
  if (status === 429 || code === 'rate_limit')
    return ProviderError.of('rate_limit', status, null, detail);
  if (status === 404 || code === 'model_not_found')
    return ProviderError.of('not_found', status, null, detail);
  if (code === 'billing_error') return ProviderError.of('credit', status, null, detail);
  if (status !== null && status >= 500) return ProviderError.of('server', status, null, detail);
  return ProviderError.of('bad_request', status, null, detail);
}

const isAlias = (model: string): model is (typeof ALIASES)[number] =>
  (ALIASES as readonly string[]).includes(model);

export function claudeCodeAdapter(
  cwd: () => string = cliFolder,
  spawner: Spawner = defaultSpawn,
): ProviderAdapter {
  // One CLI install = one person's plan: runs wait their turn instead of piling onto its limits.
  let queue: Promise<unknown> = Promise.resolve();

  return {
    async listModels(_key, signal) {
      const status = run(spawner, ['auth', 'status', '--json'], cwd(), null, signal);
      let out = '';
      status.child.stdout?.on('data', (c: Buffer) => {
        if (out.length < 64 * 1024) out += c.toString('utf8');
      });
      const code = await status.exited;
      status.done();
      if (code === 'missing') throw ProviderError.of('unavailable');
      let signedIn = false;
      try {
        // Only this one field is read; the rest (email, folders) is dropped right here.
        signedIn = (JSON.parse(out) as { loggedIn?: unknown }).loggedIn === true;
      } catch {
        throw ProviderError.of('server', null, null, 'auth status unreadable');
      }
      if (!signedIn) throw ProviderError.of('auth');
      const models: ModelInfo[] = ALIASES.map((id) => ({
        ...unknownModel(id),
        efforts: EFFORTS,
        source: 'registry',
        checkedAt: '2026-12-04',
      }));
      return { models, limits: null };
    },

    async *send({ model, effort, messages, signal, system, tools, callTool }) {
      // Never let a value from the page become a flag: only the documented aliases and levels pass.
      if (!isAlias(model)) throw ProviderError.of('not_found');
      const args = [...CHAT_ARGS, '--model', model];
      if (effort !== null && EFFORTS.includes(effort)) args.push('--effort', effort);

      const turn = queue.then(() => undefined);
      let release = () => {};
      queue = new Promise<void>((r) => (release = r));
      let server: ToolServer | null = null;
      try {
        await turn;
        if (signal.aborted) return;
        if (tools?.length && callTool) server = await startToolServer(tools, callTool);
        args.push(...(server ? toolArgs(server) : ['--safe-mode']));
        const env = server ? toolEnv(server) : undefined;
        yield* stream(spawner, args, cwd(), toPrompt(messages, system), signal, env);
      } finally {
        server?.close();
        release();
      }
    },
  };
}

async function* stream(
  spawner: Spawner,
  args: string[],
  cwd: string,
  prompt: string,
  signal: AbortSignal,
  env?: Readonly<Record<string, string>>,
): AsyncGenerator<StreamPart> {
  const proc = run(spawner, args, cwd, prompt, signal, env);
  let finished = false;
  try {
    for await (const event of jsonLines(proc.child)) {
      if (event['type'] === 'stream_event') {
        const inner = event['event'] as {
          type?: string;
          delta?: { type?: string; text?: unknown; thinking?: unknown };
        };
        const d = inner?.type === 'content_block_delta' ? inner.delta : undefined;
        if (d?.type === 'text_delta' && typeof d.text === 'string' && d.text)
          yield { type: 'text', delta: d.text };
        else if (d?.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking)
          yield { type: 'reasoning', delta: d.thinking };
      } else if (event['type'] === 'assistant' && event['error'] !== undefined) {
        throw cliError(event);
      } else if (event['type'] === 'rate_limit_event') {
        const info = event['rate_limit_info'] as
          { status?: unknown; resetsAt?: unknown } | undefined;
        if (info?.status === 'rejected') {
          const at = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 - Date.now() : NaN;
          throw ProviderError.of('rate_limit', null, at > 0 ? Math.round(at) : null, 'plan limit');
        }
      } else if (event['type'] === 'result') {
        if (event['is_error'] === true) throw cliError(event);
        const usage = event['usage'] as
          { input_tokens?: unknown; output_tokens?: unknown } | undefined;
        const n = (v: unknown) => (Number.isInteger(v) ? (v as number) : 0);
        yield { type: 'usage', input: n(usage?.input_tokens), output: n(usage?.output_tokens) };
        yield {
          type: 'done',
          stopReason: event['stop_reason'] === 'max_tokens' ? 'max_tokens' : 'end',
        };
        finished = true;
      }
    }
    const code = await proc.exited;
    if (signal.aborted) return;
    if (code === 'missing') throw ProviderError.of('unavailable');
    // The CLI stopped without a result line (crashed, killed from outside).
    if (!finished) throw ProviderError.of('server', null, null, `exit ${code}`);
  } finally {
    proc.done();
    killTree(proc.child);
  }
}
