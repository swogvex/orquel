import { spawn } from 'node:child_process';
import { cliEnv } from '../providers/cli';

/** Never looked up on PATH as a real tool: git reports "cannot run" and goes on. */
const NO_PROGRAM = 'orquel-no-program';

/** Every filter and diff driver the repository's config names. Reading config runs nothing. */
function driverKeys(bin: string, cwd: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      [
        'config',
        '-z',
        '--name-only',
        '--get-regexp',
        String.raw`^(filter|diff)\..+\.(clean|smudge|process|textconv|command)$`,
      ],
      { cwd, env: { ...cliEnv(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, windowsHide: true },
    );
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
    child.on('error', reject);
    // 1: no such key. Anything else means the list is not known, so git must not run.
    child.on('close', (code) =>
      code === 0 || code === 1
        ? resolve(out.split('\0').filter(Boolean))
        : reject(new Error('git config failed')),
    );
  });
}

/**
 * The environment in which git runs no program the repository's own config names: filters, diff
 * drivers, the file-system monitor, signing tools, nor a transport to fetch missing objects.
 * Through GIT_CONFIG_* rather than `-c`, which cannot say a name that holds "=".
 */
export async function quietGitEnv(bin: string, cwd: string): Promise<NodeJS.ProcessEnv> {
  const config: [string, string][] = [
    ['core.fsmonitor', 'false'],
    ['diff.external', ''],
    ['diff.submodule', 'short'],
    ['status.submoduleSummary', 'false'],
    ['submodule.recurse', 'false'],
    ['log.showSignature', 'false'],
    ['gpg.program', NO_PROGRAM],
    ['gpg.openpgp.program', NO_PROGRAM],
    ['gpg.x509.program', NO_PROGRAM],
    ['gpg.ssh.program', NO_PROGRAM],
  ];
  const optional = new Set<string>();
  for (const key of await driverKeys(bin, cwd)) {
    config.push([key, '']);
    // A "required" filter with no program would stop git: it is made optional too.
    if (key.startsWith('filter.')) optional.add(`${key.slice(0, key.lastIndexOf('.'))}.required`);
  }
  for (const key of optional) config.push([key, 'false']);
  const env: NodeJS.ProcessEnv = {
    ...cliEnv(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    // The same for a git older than 2.44: no transport is called "none", so none is allowed.
    GIT_ALLOW_PROTOCOL: 'none',
    LC_ALL: 'C',
    GIT_CONFIG_COUNT: String(config.length),
  };
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/** Flags a subcommand needs on top: external diff tools, and looking inside submodules, are off. */
export function quietGitArgs(args: readonly string[]): string[] {
  const [sub = '', ...rest] = args;
  if (sub === 'blame') return [sub, '--no-textconv', ...rest];
  if (sub === 'status') return [sub, '--ignore-submodules=dirty', ...rest];
  if (['diff', 'log', 'show', 'diff-tree'].includes(sub))
    return [sub, '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', ...rest];
  return [...args];
}
