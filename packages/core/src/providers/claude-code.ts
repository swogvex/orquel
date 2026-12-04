import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage, ModelInfo } from '@orquel/ipc-contract';
import { ProviderError, unknownModel, type ProviderAdapter, type StreamPart } from './types';

/**
 * External agent (ADR-025): runs the user's own, unmodified Claude Code CLI so their plan does the
 * work. Chat only: every built-in tool, MCP server, slash command and user customization is off, and
 * nothing is saved as a CLI session. Orquel never reads the CLI's credentials; it only asks
 * `claude auth status` whether someone is signed in.
 */

/** Aliases `claude --help` documents for `--model` (2.1.337, read 2026-12-04). */
const ALIASES = ['sonnet', 'opus', 'fable'] as const;
/** Effort levels `claude --help` documents for `--effort` (same version and date). */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_LINE = 4 * 1024 * 1024;
/** Variables that would make the CLI bill an API key or another endpoint instead of the plan. */
const DROPPED_ENV = /^(ANTHROPIC_|CLAUDE_CODE_USE_|ELECTRON_|ORQUEL_)/;

/** Where the CLI lives: PATH first, then the official native installer's folder (PATH not refreshed yet). */
export function claudeBinary(): string {
  const native = join(
    homedir(),
    '.local',
    'bin',
    process.platform === 'win32' ? 'claude.exe' : 'claude',
  );
  // shortcut: an npm install (claude.cmd) is not run, as .cmd needs a shell; add it if users ask.
  return existsSync(native) ? native : 'claude';
}

/** The child's environment: the user's own, minus anything that would switch billing or leak Orquel's settings. */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => !DROPPED_ENV.test(k.toUpperCase())),
  );
}

/**
 * Opens `claude auth login` in its own console window: the user signs in inside the CLI's flow and
 * Orquel never sees it. The path comes from claudeBinary (no quotes possible); nothing from the page.
 */
let lastSignIn = 0;
export function openSignIn(now = Date.now()): void {
  if (process.platform !== 'win32') throw ProviderError.of('unavailable');
  // A page cannot flood the desktop with console windows: one every few seconds at most.
  if (now - lastSignIn < 3000) return;
  lastSignIn = now;
  const child = spawn(
    'cmd.exe',
    ['/d', '/s', '/c', `"start "Claude Code" "${claudeBinary()}" auth login"`],
    {
      cwd: cliFolder(),
      env: cliEnv(),
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    },
  );
  child.on('error', () => {});
  child.unref();
}

/** One prompt from the whole conversation: the CLI keeps no session of ours, so it gets the history each time. */
export function toPrompt(messages: ChatMessage[]): string {
  if (messages.length === 1) return messages[0]?.content ?? '';
  // shortcut: the history travels as a transcript; switch to `--resume` sessions if answers suffer.
  const turns = messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`);
  return `Conversation so far:\n\n${turns.join('\n\n')}\n\nAnswer the last user message.`;
}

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
  '--safe-mode',
  // A chat, not a coding agent. The CLI still appends its own environment lines (folder, OS); they
  // only reach the user's own account, and no documented flag removes them.
  '--system-prompt',
  'You are Claude, chatting with the user in a desktop chat app. You have no tools in this chat.',
];

export type Spawner = (bin: string, args: string[], cwd: string) => ChildProcess;

const defaultSpawn: Spawner = (bin, args, cwd) =>
  spawn(bin, args, { cwd, env: cliEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

/** Stops the CLI and anything it started (Windows has no process groups, so taskkill /T). */
export function killTree(child: ChildProcess): void {
  // Already gone: its pid may belong to another process by now.
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32')
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on(
      'error',
      () => child.kill(),
    );
  else child.kill('SIGTERM');
}

/** Lines of JSON from a child's stdout; ends when the process does. */
async function* jsonLines(child: ChildProcess): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of child.stdout as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > MAX_LINE && !buffer.includes('\n')) throw ProviderError.of('server');
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      try {
        yield JSON.parse(line) as Record<string, unknown>;
      } catch {
        // A line that is not JSON (a warning) is not part of the answer.
      }
    }
  }
}

/** Runs the CLI once; ENOENT = not installed. Resolves with its stdout lines and exit code. */
function run(
  spawner: Spawner,
  args: string[],
  cwd: string,
  stdin: string | null,
  signal?: AbortSignal,
) {
  let child: ChildProcess;
  try {
    child = spawner(claudeBinary(), args, cwd);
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

/** An empty folder of Orquel's own as the working directory, so no project file is ever in reach. */
export function cliFolder(): string {
  const dir = join(tmpdir(), 'orquel-cli');
  mkdirSync(dir, { recursive: true });
  return dir;
}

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

    async *send({ model, effort, messages, signal }) {
      // Never let a value from the page become a flag: only the documented aliases and levels pass.
      if (!isAlias(model)) throw ProviderError.of('not_found');
      const args = [...CHAT_ARGS, '--model', model];
      if (effort !== null && EFFORTS.includes(effort)) args.push('--effort', effort);

      const turn = queue.then(() => undefined);
      let release = () => {};
      queue = new Promise<void>((r) => (release = r));
      try {
        await turn;
        if (signal.aborted) return;
        yield* stream(spawner, args, cwd(), toPrompt(messages), signal);
      } finally {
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
): AsyncGenerator<StreamPart> {
  const proc = run(spawner, args, cwd, prompt, signal);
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
