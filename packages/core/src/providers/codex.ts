import type { ChildProcess } from 'node:child_process';
import type { ModelInfo } from '@orquel/ipc-contract';
import { startToolServer, TOKEN_ENV, TOOL_SERVER, type ToolServer } from '../agent/tool-server';
import { CLIS, cliFolder, defaultSpawn, jsonLines, killTree, toPrompt, type Spawner } from './cli';
import { ProviderError, unknownModel, type ProviderAdapter, type StreamPart } from './types';

/**
 * External agent (ADR-025): the user's own, unmodified Codex CLI signed in with their ChatGPT plan.
 * OpenAI documents `codex exec` reusing the saved ChatGPT sign-in "to use ChatGPT/Codex rate limits
 * instead of API billing" (learn.chatgpt.com/docs/non-interactive-mode, read 2026-12-05). Orquel only
 * starts it; Codex owns its login. The only tools it can get are Orquel's own: every one that could
 * run commands, browse, use the computer or plugins is switched off with Codex's own flags, the sandbox is read-only, the folder is
 * empty, user config and rules are ignored, and nothing is saved as a Codex session.
 */

/** Codex CLI 0.174.0 (`codex exec --help`, `codex features list`, read 2026-12-05). */
export const EXEC_ARGS = [
  'exec',
  '--json',
  '--ephemeral',
  '--ignore-user-config',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--sandbox',
  'read-only',
  '--color',
  'never',
  ...[
    'shell_tool',
    'unified_exec',
    'browser_use',
    'browser_use_external',
    'computer_use',
    'in_app_browser',
    'apps',
    'plugins',
    'remote_plugin',
    'image_generation',
    'view_image',
    'sleep_tool',
    'tool_suggest',
  ].flatMap((feature) => ['--disable', feature]),
];
/** Codex would refuse every call (nobody answers its prompts here): Orquel's own rules decide instead. */
const toolArgs = (server: ToolServer) =>
  [
    `url="${server.url}"`,
    `bearer_token_env_var="${TOKEN_ENV}"`,
    'default_tools_approval_mode="approve"',
    // An approval waits as long as the user needs.
    `tool_timeout_sec=${24 * 60 * 60}`,
  ].flatMap((setting) => ['--config', `mcp_servers.${TOOL_SERVER}.${setting}`]);
const SAFE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

/** Runs a short Codex command and returns its stdout (capped); ENOENT = not installed. */
async function capture(spawner: Spawner, args: string[], cwd: string, signal?: AbortSignal) {
  let child: ChildProcess;
  try {
    child = spawner(CLIS.codex.binary(), args, cwd);
  } catch {
    throw ProviderError.of('unavailable');
  }
  let out = '';
  child.stdout?.on('data', (c: Buffer) => {
    if (out.length < 4 * 1024 * 1024) out += c.toString('utf8');
  });
  child.stderr?.resume();
  child.stdin?.end();
  const stop = () => killTree(child);
  signal?.addEventListener('abort', stop, { once: true });
  const code = await new Promise<number | 'missing'>((resolve) => {
    child.on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ENOENT' ? 'missing' : -1));
    child.on('close', (c) => resolve(c ?? -1));
  });
  signal?.removeEventListener('abort', stop);
  if (code === 'missing') throw ProviderError.of('unavailable');
  return { code, out };
}

/** The models Codex lists for this sign-in, from its own catalog (`codex debug models`). */
export function parseCatalog(raw: string): ModelInfo[] {
  let list: unknown;
  try {
    const json = JSON.parse(raw) as { models?: unknown };
    list = Array.isArray(json) ? json : json.models;
  } catch {
    throw ProviderError.of('server', null, null, 'model catalog unreadable');
  }
  if (!Array.isArray(list)) return [];
  const models: ModelInfo[] = [];
  for (const m of list as Record<string, unknown>[]) {
    const id = m['slug'];
    if (typeof id !== 'string' || !SAFE.test(id) || m['visibility'] === 'hide') continue;
    const name =
      typeof m['display_name'] === 'string' ? (m['display_name'] as string).slice(0, 200) : id;
    const ctx = m['context_window'];
    const levels = Array.isArray(m['supported_reasoning_levels'])
      ? (m['supported_reasoning_levels'] as { effort?: unknown }[])
          .map((l) => (typeof l === 'string' ? l : l.effort))
          .filter((e): e is string => typeof e === 'string' && SAFE.test(e))
      : [];
    models.push({
      ...unknownModel(id, name),
      contextTokens: Number.isInteger(ctx) && (ctx as number) > 0 ? (ctx as number) : null,
      reasoning: levels.length ? 'supported' : 'unknown',
      efforts: levels,
      source: 'live',
    });
  }
  return models;
}

function codexError(message: string): ProviderError {
  const detail = message.slice(0, 300);
  if (/not supported|not found|does not exist|unknown model/i.test(detail))
    return ProviderError.of('not_found', null, null, detail);
  if (/log ?in|sign ?in|auth|unauthori[sz]ed|401/i.test(detail))
    return ProviderError.of('auth', null, null, detail);
  if (/usage limit|rate limit|429|quota|too many/i.test(detail))
    return ProviderError.of('rate_limit', null, null, detail);
  return ProviderError.of('server', null, null, detail);
}

export function codexAdapter(
  cwd: () => string = cliFolder,
  spawner: Spawner = defaultSpawn,
): ProviderAdapter {
  let queue: Promise<unknown> = Promise.resolve();

  return {
    async listModels(_key, signal) {
      // `login status` exits 0 only with saved credentials; nothing else of it is read.
      const status = await capture(spawner, ['login', 'status'], cwd(), signal);
      if (status.code !== 0) throw ProviderError.of('auth');
      const catalog = await capture(spawner, ['debug', 'models'], cwd(), signal);
      if (catalog.code !== 0)
        throw ProviderError.of('server', null, null, `catalog exit ${catalog.code}`);
      return { models: parseCatalog(catalog.out), limits: null };
    },

    async *send({ model, effort, messages, signal, system, tools, callTool }) {
      if (!SAFE.test(model)) throw ProviderError.of('not_found');
      const args = [...EXEC_ARGS, '--model', model];
      if (effort !== null && SAFE.test(effort))
        args.push('--config', `model_reasoning_effort="${effort}"`);
      const turn = queue.then(() => undefined);
      let release = () => {};
      queue = new Promise<void>((r) => (release = r));
      let server: ToolServer | null = null;
      try {
        await turn;
        if (signal.aborted) return;
        if (tools?.length && callTool) server = await startToolServer(tools, callTool);
        if (server) args.push(...toolArgs(server));
        args.push('-'); // the prompt comes on stdin, never on the command line
        const env = server ? { [TOKEN_ENV]: server.token } : undefined;
        yield* run(spawner, args, cwd(), toPrompt(messages, system), signal, env);
      } finally {
        server?.close();
        release();
      }
    },
  };
}

async function* run(
  spawner: Spawner,
  args: string[],
  cwd: string,
  prompt: string,
  signal: AbortSignal,
  env?: Readonly<Record<string, string>>,
): AsyncGenerator<StreamPart> {
  let child: ChildProcess;
  try {
    child = spawner(CLIS.codex.binary(), args, cwd, env);
  } catch {
    throw ProviderError.of('unavailable');
  }
  const exited = new Promise<number | 'missing'>((resolve) => {
    child.on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ENOENT' ? 'missing' : -1));
    child.on('close', (c) => resolve(c ?? -1));
  });
  child.stderr?.resume(); // its own warnings; never shown, never kept
  child.stdin?.on('error', () => {});
  child.stdin?.end(prompt);
  const stop = () => killTree(child);
  signal.addEventListener('abort', stop, { once: true });
  let said = false;
  let finished = false;
  try {
    for await (const event of jsonLines(child)) {
      const item = event['item'] as { type?: unknown; text?: unknown } | undefined;
      if (event['type'] === 'item.completed' && typeof item?.text === 'string' && item.text) {
        // Codex sends whole messages; separate a working note from the answer that follows it.
        if (item.type === 'agent_message') {
          yield { type: 'text', delta: (said ? '\n\n' : '') + item.text };
          said = true;
        } else if (item.type === 'reasoning') yield { type: 'reasoning', delta: item.text };
      } else if (event['type'] === 'turn.failed' || event['type'] === 'error') {
        const err =
          (event['error'] as { message?: unknown } | undefined)?.message ?? event['message'];
        throw codexError(String(err ?? ''));
      } else if (event['type'] === 'turn.completed') {
        const u = event['usage'] as { input_tokens?: unknown; output_tokens?: unknown } | undefined;
        const n = (v: unknown) => (Number.isInteger(v) ? (v as number) : 0);
        yield { type: 'usage', input: n(u?.input_tokens), output: n(u?.output_tokens) };
        yield { type: 'done', stopReason: 'end' };
        finished = true;
      }
    }
    const code = await exited;
    if (signal.aborted) return;
    if (code === 'missing') throw ProviderError.of('unavailable');
    if (!finished) throw ProviderError.of('server', null, null, 'codex stopped without a result');
  } finally {
    signal.removeEventListener('abort', stop);
    killTree(child);
  }
}
