import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join, relative } from 'node:path';
import { CoreError } from '../errors';
import { cliEnv, killTree } from '../providers/cli';
import type { Db } from '../storage/db';

/** Consoles would run any text as commands; system tools that can break Windows. Never run. */
const BLOCKED = new Set([
  'cmd', 'powershell', 'pwsh', 'bash', 'sh', 'wsl', 'wscript', 'cscript', 'mshta', 'rundll32',
  'regsvr32', 'format', 'diskpart', 'reg', 'regedit', 'shutdown', 'takeown', 'icacls', 'cacls',
  'bcdedit', 'schtasks', 'net', 'net1', 'sc', 'vssadmin', 'wmic', 'cipher', 'sfc', 'dism',
  'runas', 'setx', 'attrib', 'certutil', 'bitsadmin', 'netsh', 'del', 'erase', 'rd', 'rmdir',
]); // prettier-ignore
/** Tools whose job is the network: they follow the network rule (blocked unless allowed). */
const NETWORK = new Set(['curl', 'wget', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'nc', 'ncat']);
const GIT_NETWORK = new Set(['push', 'pull', 'fetch', 'clone', 'remote', 'submodule', 'ls-remote']);
/** Installs change the machine and fetch code: they always ask and never join the list. */
const INSTALL: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'add', 'ci', 'update', 'exec', 'x', 'init', 'create', 'publish'],
  pnpm: ['install', 'i', 'add', 'update', 'up', 'dlx', 'exec', 'x', 'create'],
  yarn: ['install', 'add', 'dlx', 'up', 'create', 'publish'],
  pip: ['install', 'download'],
  pip3: ['install', 'download'],
  cargo: ['install', 'add'],
  go: ['install', 'get'],
  dotnet: ['add', 'tool', 'new', 'restore', 'workload'],
  bun: ['install', 'i', 'add', 'update', 'x', 'create'],
  composer: ['install', 'require', 'update', 'create-project', 'global'],
  bundle: ['install', 'add', 'update'],
  gem: ['install', 'update'],
};
const ALWAYS_INSTALL = new Set([
  'npx',
  'pnpx',
  'bunx',
  'winget',
  'choco',
  'scoop',
  'uv',
  'uvx',
  'pipx',
]);
/** Code written on the command line itself: nothing the list can vouch for. */
const INLINE: Record<string, readonly string[]> = {
  node: ['-e', '--eval', '-p', '--print'],
  python: ['-c'],
  python3: ['-c'],
  py: ['-c'],
  deno: ['eval'],
  ruby: ['-e'],
  perl: ['-e'],
};

/** Alone on a line these run any script or subcommand: a list entry has to say which. */
const TOO_BROAD = new Set([...Object.keys(INLINE), ...Object.keys(INSTALL), 'git', 'java']);

export const MAX_ARGS = 64;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Characters cmd.exe would read as commands, when a .cmd/.bat shim has to run through it. */
const CMD_UNSAFE = /["&|<>^%!\r\n`]/;
const ARG = /^[^\0\r\n]{0,4000}$/;

/** The program name as the rules know it: lower case, without .exe/.cmd/.bat. */
export const baseName = (command: string) =>
  command.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');

export type CommandClass =
  { kind: 'blocked' } | { kind: 'run'; category: 'execute' | 'network'; alwaysAsk: boolean };

/** What a command is, before any rule: blocked, network, an install, or a plain command. */
export function classify(command: string, args: readonly string[]): CommandClass {
  const name = baseName(command);
  if (BLOCKED.has(name)) return { kind: 'blocked' };
  const first = args[0]?.toLowerCase() ?? '';
  if (NETWORK.has(name) || (name === 'git' && GIT_NETWORK.has(first)))
    return { kind: 'run', category: 'network', alwaysAsk: true };
  const install = ALWAYS_INSTALL.has(name) || (INSTALL[name]?.includes(first) ?? false);
  const inline = args.some((a) => INLINE[name]?.includes(a.toLowerCase()) ?? false);
  return { kind: 'run', category: 'execute', alwaysAsk: install || inline };
}

/** The line the user reads and the list stores: tokens joined by single spaces. */
export const commandLine = (command: string, args: readonly string[]) =>
  [command, ...args].map((a) => (/[\s"]/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ');

/** A list entry: plain tokens (no quotes or console characters), a program name first. */
export function parseEntry(text: string): string[] {
  const tokens = text.trim().split(/\s+/);
  const [name] = tokens;
  if (!name || text.length > 200 || tokens.length > 12 || !NAME.test(name))
    throw new CoreError('failed');
  if (tokens.some((t) => CMD_UNSAFE.test(t) || /\s/.test(t))) throw new CoreError('failed');
  const kind = classify(name, tokens.slice(1));
  // Only plain commands may run free; installs, inline code, network and blocked ones never.
  if (kind.kind !== 'run' || kind.category !== 'execute' || kind.alwaysAsk)
    throw new CoreError('failed');
  if (tokens.length === 1 && TOO_BROAD.has(baseName(name))) throw new CoreError('failed');
  return [baseName(name), ...tokens.slice(1)];
}

export function listAllowed(db: Db): string[] {
  return (
    db.prepare('SELECT entry FROM command_allowlist ORDER BY entry').all() as { entry: string }[]
  ).map((r) => r.entry);
}
export function allow(db: Db, text: string, now = Date.now()): string {
  const entry = parseEntry(text).join(' ');
  db.prepare(
    'INSERT INTO command_allowlist (entry, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING',
  ).run(entry, now);
  return entry;
}
export function disallow(db: Db, entry: string): void {
  db.prepare('DELETE FROM command_allowlist WHERE entry = ?').run(entry);
}
/** Flags that make a checking tool change files (linters, formatters): never free. */
const WRITES = new Set([
  '--fix',
  '--write',
  '--apply',
  '--apply-unsafe',
  '--unsafe-fixes',
  '--output',
]);
/**
 * Options that run another program, load code or config from a path, or write output somewhere
 * (fd -x, rg --pre, git grep -O, go test -exec, cargo --config, npm --script-shell, eslint -c, tsc
 * --outDir…): a listed command that carries one asks first. Over-broad on purpose: a false match only
 * adds an approval card.
 */
const RISKY = new Set(
  ['--pre', '--hostname-bin', '--exec', '--exec-batch', '--open-files-in-pager', '-exec',
   '-toolexec', '-vettool', '-overlay', '-modfile', '--config', '--config-file', '--rcfile',
   '--script-shell', '--userconfig', '--globalconfig', '--prefix', '--require', '--plugin',
   '--plugins', '--load-plugins', '--rulesdir', '--resolve-plugins-relative-to', '--format',
   '--formatter', '--reporter', '--setupFiles', '--setup-files', '--globalSetup', '--bootstrap',
   '--outDir', '--outFile', '--declarationDir', '--tsBuildInfoFile', '--generateTrace',
   '--target-dir', '--output-file', '--outputFile', '--output-dir', '--junitxml', '--basetemp',
   '--directory', '--working-dir', '--manifest-path', '--rootdir', '--init-hook', '--cache-dir',
   '--cache-location', '--node-options', '--index-url', '--extra-index-url', '--find-links',
   '--proxy', '--trusted-host', '--outdated', '--registry'], // prettier-ignore
);
/** Short options (also with the value attached, `-Ocalc`) that do the same in one of the tools. */
const RISKY_SHORT = new Set(['x', 'X', 'O', 'o', 'c', 'r', 'f', 'C', 'S', 'Z']);
/** A path that leaves the project: drive or root paths, UNC, or a `..` step. */
const LEAVES = (v: string): boolean =>
  /^[a-z]:/i.test(v) ||
  /^[\\/]{2}/.test(v) ||
  // `/s` style Windows switches (findstr, where) are options; their value (`/g:file`) is checked too.
  (/^[\\/]/.test(v) && !/^\/[a-z?]{1,3}(:.*)?$/i.test(v)) ||
  (/^\/[a-z?]{1,3}:./i.test(v) && LEAVES(v.slice(v.indexOf(':') + 1))) ||
  v.split(/[\\/]/).includes('..') ||
  // A URL means the network (pip --index-url, a registry): that is never free.
  v.includes('://');
function risky(arg: string): boolean {
  const [name = arg, value] = arg.split(/=(.*)/s);
  if (WRITES.has(name) || RISKY.has(name)) return true;
  // git takes a long option by any unique start (`--open` = --open-files-in-pager).
  if (/^--\w/.test(name) && [...WRITES, ...RISKY].some((r) => r.startsWith(name))) return true;
  // Short options bundle (`-nOcalc` = -n -O calc): any letter of the bundle counts.
  if (/^-[^-]/.test(arg) && [...arg.slice(1)].some((c) => RISKY_SHORT.has(c))) return true;
  return LEAVES(arg) || (value !== undefined && LEAVES(value));
}

/** `git branch` lists with these; any other argument creates, renames or deletes a branch. */
const BRANCH_READ = new Set(
  ['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '-l', '--list', '--show-current',
   '--merged', '--no-merged', '--sort', '--format', '--column', '--no-column', '--color',
   '--no-color', '--abbrev', '--no-abbrev', '-i', '--ignore-case'], // prettier-ignore
);

/** git options that call the programs `quietGitEnv` keeps off, or look inside submodules. */
const GIT_RISKY = ['--ext-diff', '--textconv', '--filters', '--show-signature', '--dirty',
  '--broken', '--ignore-submodules', '--submodule', '--recurse-submodules']; // prettier-ignore

/** Listed git commands that only read: they run with `quietGitEnv`. */
const GIT_READS = ['status', 'diff', 'log', 'branch', 'show', 'rev-parse', 'ls-files', 'ls-tree',
  'blame', 'describe', 'shortlog', 'reflog show', 'stash list', 'tag --list', 'config --get',
  'config --list', 'grep', 'cat-file', 'show-ref', 'merge-base', 'name-rev', 'diff-tree',
  'count-objects', 'worktree list', 'check-ignore', '--version']; // prettier-ignore
export const isGitRead = (command: string, args: readonly string[]) =>
  baseName(command) === 'git' &&
  GIT_READS.some((read) => read.split(' ').every((word, i) => args[i] === word));

const READERS = new Set(['where', 'findstr', 'tree', 'fc', 'rg', 'fd']);
/**
 * Tools whose version flag reads nothing of the project. Not npm, pnpm, yarn, cargo, go or dotnet:
 * a file in the folder can make those start another program first.
 */
const VERSIONED = new Set(['node', 'deno', 'python', 'python3', 'py', 'ruby', 'php', 'java', 'javac',
  'gcc', 'clang', 'cmake', 'make']); // prettier-ignore

/**
 * Whether a listed command only reads. The others (tests, builds, linters) run code and config that
 * the project's files bring, so they are not free once the model has read something untrusted.
 */
export const onlyReads = (command: string, args: readonly string[]) =>
  isGitRead(command, args) ||
  READERS.has(baseName(command)) ||
  (args.length === 1 && /^--?version$/.test(args[0] ?? '') && VERSIONED.has(baseName(command)));

/**
 * On the list when the command starts with one entry, token by token (the name case-blind), and the
 * rest cannot make it change things: no fix/write flags, no option that runs or loads another program
 * or writes output, no path outside the project, and `git branch` only lists.
 */
export function isAllowed(db: Db, command: string, args: readonly string[]): boolean {
  const tokens = [baseName(command), ...args];
  if (
    tokens[0] === 'git' &&
    args[0] === 'branch' &&
    !args.slice(1).every((a) => BRANCH_READ.has(a.split('=')[0] ?? a))
  )
    return false;
  if (
    tokens[0] === 'git' &&
    args.some((a) => /^--\w/.test(a) && GIT_RISKY.some((r) => r.startsWith(a.split('=')[0] ?? a)))
  )
    return false;
  return listAllowed(db).some((entry) => {
    const want = entry.split(' ');
    return (
      want.every((w, i) => (i === 0 ? w.toLowerCase() === tokens[0] : w === tokens[i])) &&
      // What follows the entry may not run, load or write anything, nor point outside the project.
      !args.slice(want.length - 1).some(risky)
    );
  });
}

/** Checks a call's program and arguments; returns the arguments unchanged. */
export function checkCommand(command: string, args: readonly string[]): void {
  if (!NAME.test(command) || args.length > MAX_ARGS || !args.every((a) => ARG.test(a)))
    throw new CoreError('failed');
}

/**
 * Finds a bare program name on PATH, as Windows would (PATHEXT), skipping folders inside the project:
 * a program the model wrote there never runs as a trusted name. null: no project (MCP servers).
 */
export function findProgram(
  command: string,
  projectRoot: string | null,
  env = process.env,
): string {
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((d) => isAbsolute(d));
  const exts =
    process.platform === 'win32'
      ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          // Only programs: never scripts Windows would hand to another host (.js, .vbs, .ps1).
          .filter((e) => /^\.(com|exe|bat|cmd)$/i.test(e))
      : [''];
  if (
    process.platform === 'win32' &&
    extname(command) &&
    !/^\.(com|exe|bat|cmd)$/i.test(extname(command))
  )
    throw new CoreError('not-found');
  const named = extname(command) ? [''] : exts;
  for (const dir of dirs) {
    const rel = projectRoot === null ? '..' : relative(projectRoot, dir);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) continue;
    for (const ext of named) {
      const file = join(dir, command + ext.toLowerCase());
      try {
        if (existsSync(file) && statSync(file).isFile()) return file;
      } catch {
        // An unreadable PATH folder is skipped.
      }
    }
  }
  throw new CoreError('not-found');
}

export const COMMAND_TIMEOUT_MS = 120_000;
export const MAX_OUTPUT = 200_000;

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  truncated: boolean;
}

/**
 * Starts one program without a shell. A .cmd or .bat shim (pnpm, npm, npx) can only run through
 * cmd.exe: its arguments must hold no character cmd reads as a command, or it throws.
 */
export function spawnProgram(
  program: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ChildProcess {
  const shim = /\.(cmd|bat)$/i.test(program);
  if (shim && [program, ...args].some((a) => CMD_UNSAFE.test(a))) throw new CoreError('failed');
  return shim
    ? spawn(
        process.env['ComSpec'] ?? 'cmd.exe',
        ['/d', '/s', '/c', `"${[program, ...args].map((a) => `"${a}"`).join(' ')}"`],
        { cwd, env, windowsHide: true, windowsVerbatimArguments: true },
      )
    : spawn(program, [...args], { cwd, env, windowsHide: true });
}

/**
 * Runs one program without a shell, in `cwd`, with the core's own environment minus secrets. A .cmd
 * or .bat shim (pnpm, npm) can only run through cmd.exe: its arguments must hold no character cmd
 * reads as a command. Output keeps its start and end; the whole tree is killed on timeout or stop.
 */
export function runProgram(
  program: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs = COMMAND_TIMEOUT_MS,
  env = cliEnv(),
): Promise<CommandResult> {
  let child: ChildProcess;
  try {
    child = spawnProgram(program, args, cwd, env);
  } catch (error) {
    return Promise.reject(error as Error);
  }
  child.stdin?.end();
  return new Promise((resolve, reject) => {
    let head = '';
    let tail = '';
    let truncated = false;
    let timedOut = false;
    const half = MAX_OUTPUT / 2;
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (head.length < half) {
        const room = half - head.length;
        head += text.slice(0, room);
        if (text.length <= room) return;
        tail += text.slice(room);
      } else tail += text;
      if (tail.length > half) {
        truncated = true;
        tail = tail.slice(-half);
      }
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    const stop = () => killTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', (error) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      const output = truncated ? `${head}\n… output cut …\n${tail}` : head + tail;
      resolve({ exitCode: code, output, timedOut, truncated });
    });
  });
}
