import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_OFF, type ChatMessage, type ProviderId } from '@orquel/ipc-contract';
import { ProviderError, type LoopMessage } from './types';

/**
 * What every external agent (ADR-025) shares: the user's own, unmodified CLI is found where its
 * official installer puts it, runs in an empty folder of Orquel's own with a cleaned environment, and
 * is stopped with its whole process tree. Orquel never reads a CLI's credentials.
 */

const MAX_LINE = 4 * 1024 * 1024;
/** Variables that would make the CLI bill an API key or another endpoint instead of the plan. */
const DROPPED_ENV =
  /^(ANTHROPIC_|CLAUDE_CODE_USE_|OPENAI_|CODEX_API_KEY|CODEX_ACCESS_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|MISTRAL_API_KEY|KIMI_API_KEY|MOONSHOT_API_KEY|ELECTRON_|ORQUEL_)/;

/** Where the CLI lives: PATH first, then the official native installer's folder (PATH not refreshed yet). */
function claudeBinary(): string {
  const native = join(
    homedir(),
    '.local',
    'bin',
    process.platform === 'win32' ? 'claude.exe' : 'claude',
  );
  // shortcut: an npm install (claude.cmd) is not run, as .cmd needs a shell; add it if users ask.
  return existsSync(native) ? native : 'claude';
}

/** Copilot CLI: the official winget/MSI install, else PATH. */
function copilotBinary(): string {
  const local = join(
    process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
    'GitHubCopilotCLI',
    'copilot.exe',
  );
  return process.platform === 'win32' && existsSync(local) ? local : 'copilot';
}

/** Codex CLI: the official winget install links it here, else PATH. */
function codexBinary(): string {
  const linked = join(
    process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
    'Microsoft',
    'WinGet',
    'Links',
    'codex.exe',
  );
  return process.platform === 'win32' && existsSync(linked) ? linked : 'codex';
}

/** A CLI that winget links into its Links folder (Antigravity, Mistral Vibe), else PATH. */
const wingetLinked = (exe: string) => (): string => {
  const linked = join(
    process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
    'Microsoft',
    'WinGet',
    'Links',
    `${exe}.exe`,
  );
  return process.platform === 'win32' && existsSync(linked) ? linked : exe;
};

/** Kimi Code: its official installer puts it in ~/.kimi-code/bin, else PATH. */
function kimiBinary(): string {
  const own = join(
    homedir(),
    '.kimi-code',
    'bin',
    process.platform === 'win32' ? 'kimi.exe' : 'kimi',
  );
  return existsSync(own) ? own : 'kimi';
}

/** The CLIs Orquel can run, how to find each one and how it signs in (its own command, its own flow). */
export const CLIS = {
  'claude-code': { title: 'Claude Code', binary: claudeBinary, signIn: ['auth', 'login'] },
  copilot: { title: 'GitHub Copilot', binary: copilotBinary, signIn: ['login'] },
  codex: { title: 'Codex', binary: codexBinary, signIn: ['login'] },
  // Antigravity signs in when started without arguments; Vibe has its own --setup.
  antigravity: { title: 'Antigravity', binary: wingetLinked('agy'), signIn: [] },
  vibe: { title: 'Mistral Vibe', binary: wingetLinked('vibe-acp'), signIn: ['--setup'] },
  kimi: { title: 'Kimi Code', binary: kimiBinary, signIn: ['login'] },
} as const satisfies Partial<
  Record<ProviderId, { title: string; binary: () => string; signIn: readonly string[] }>
>;
export type CliProvider = keyof typeof CLIS;
export const isCli = (p: ProviderId): p is CliProvider => p in CLIS;

/** The child's environment: the user's own, minus anything that would switch billing or leak Orquel's settings. */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => !DROPPED_ENV.test(k.toUpperCase())),
  );
}

/**
 * Opens the CLI's own sign-in (`claude auth login`, `copilot login`, `codex login`) in its own console window: the user signs in inside the CLI's flow and
 * Orquel never sees it. The path and arguments come from CLIS (no quotes possible); nothing from the page.
 */
let lastSignIn = 0;
export function openSignIn(provider: ProviderId, now = Date.now()): void {
  if (!isCli(provider) || CLI_OFF.includes(provider)) throw ProviderError.of('bad_request');
  const { title, binary, signIn } = CLIS[provider];
  if (process.platform !== 'win32') throw ProviderError.of('unavailable');
  // A page cannot flood the desktop with console windows: one every few seconds at most.
  if (now - lastSignIn < 3000) return;
  lastSignIn = now;
  const child = spawn(
    'cmd.exe',
    ['/d', '/s', '/c', `"start "${title}" "${binary()}" ${signIn.join(' ')}"`],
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
export function toPrompt(loop: LoopMessage[], system?: string): string {
  // CLIs are never offered Orquel's tools, so only plain messages reach them.
  const messages = loop.filter(
    (m): m is ChatMessage => m.role === 'user' || m.role === 'assistant',
  );
  // A CLI has no system field of ours: the user's instructions lead the prompt (the chat says so).
  const lead = system ? `Instructions from the user's Orquel skills:\n\n${system}\n\n---\n\n` : '';
  if (messages.length === 1) return lead + (messages[0]?.content ?? '');
  // shortcut: the history travels as a transcript; switch to `--resume` sessions if answers suffer.
  const turns = messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`);
  return `${lead}Conversation so far:\n\n${turns.join('\n\n')}\n\nAnswer the last user message.`;
}

export type Spawner = (
  bin: string,
  args: string[],
  cwd: string,
  env?: Readonly<Record<string, string>>,
) => ChildProcess;

export const defaultSpawn: Spawner = (bin, args, cwd, env = {}) =>
  spawn(bin, args, {
    cwd,
    env: { ...cliEnv(), ...env },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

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
export async function* jsonLines(child: ChildProcess): AsyncGenerator<Record<string, unknown>> {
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

/** An empty folder of Orquel's own as the working directory, so no project file is ever in reach. */
export function cliFolder(): string {
  const dir = join(tmpdir(), 'orquel-cli');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Resolves once the child has exited (at once if it already has), or after `limitMs` at most. */
export const afterExit = (child: ChildProcess, limitMs = 3000): Promise<void> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => {
        const timer = setTimeout(resolve, limitMs);
        timer.unref?.();
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        child.once('close', done);
        child.once('error', done);
      });

/** Deletes a run folder; a folder Windows still holds is left for the next sweep. */
export function removeFolder(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Still in use: sweepRunFolders takes it later.
  }
}

/** Run folders older than this were left by a crash or a stuck CLI; any answer sweeps them. */
export const STALE_RUN_MS = 10 * 60 * 1000;

export function sweepRunFolders(root: string, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    // Only our own run folders: "<provider>-XXXXXX" as mkdtemp makes them.
    if (!/^[a-z-]+-[A-Za-z0-9]{6}$/.test(name)) continue;
    const dir = join(root, name);
    try {
      if (statSync(dir).isDirectory() && now - statSync(dir).mtimeMs > STALE_RUN_MS)
        removeFolder(dir);
    } catch {
      // Gone already.
    }
  }
}
