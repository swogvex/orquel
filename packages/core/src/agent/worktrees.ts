import type {
  Project,
  ReviewApplyResult,
  ReviewDiff,
  ReviewFile,
  ReviewStatus,
} from '@orquel/ipc-contract';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { getProject, isInside } from '../projects';
import { cliEnv, killTree } from '../providers/cli';
import type { Db } from '../storage/db';
import { findProgram } from './commands';
import { resolveIn } from './files';

/** A project as an agent sees it: in a worktree, `path` is the project's folder inside it. */
export type Workspace = Project & { worktreeId?: string | null };

export const MAX_REVIEW_FILES = 500;
export const MAX_DIFF_BYTES = 2_000_000;
/** The user's uncommitted new files are copied into a new worktree up to these limits. */
const MAX_CARRIED_FILES = 2_000;
const MAX_CARRIED_BYTES = 50_000_000;
const MAX_PATCH_BYTES = 100_000_000;
const GIT_TIMEOUT_MS = 120_000;

interface Row {
  id: string;
  conversation_id: string;
  project_id: string;
  repo: string;
  prefix: string;
  path: string;
  gitfile: string;
  branch: string;
  base: string;
}

const folder = (dataDir: string) => join(dataDir, 'worktrees');

/**
 * The clean/smudge filters and diff drivers the repository's config names, switched off one by one
 * (`-c filter.x.clean=` …): git would run them on checkout, add and diff. Reading config runs nothing.
 */
function quietDrivers(bin: string, cwd: string): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn(
      bin,
      [
        '-c',
        'core.fsmonitor=false',
        'config',
        '--name-only',
        '--get-regexp',
        String.raw`^(filter|diff)\..+\.(clean|smudge|process|textconv|command)$`,
      ],
      { cwd, env: { ...cliEnv(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, windowsHide: true },
    );
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
    child.on('error', () => resolve([]));
    child.on('close', () =>
      resolve(
        out
          .split('\n')
          .map((k) => k.trim())
          .filter(Boolean)
          .flatMap((k) => {
            const off = ['-c', `${k}=`];
            // A "required" filter with no program would stop git: it is made optional too.
            if (k.startsWith('filter.'))
              off.push('-c', `${k.slice(0, k.lastIndexOf('.'))}.required=false`);
            return off;
          }),
      ),
    );
  });
}

/**
 * Runs git without a shell. Hooks and the file-system monitor are off (both run programs the
 * repository names), prompts are off, and paths are never read as patterns unless marked.
 */
async function git(
  bin: string,
  dataDir: string,
  cwd: string,
  args: string[],
  input?: Buffer,
  max = MAX_PATCH_BYTES,
): Promise<{ code: number | null; out: Buffer; err: string; truncated: boolean }> {
  const safe = [
    '-c',
    'core.fsmonitor=false',
    '-c',
    `core.hooksPath=${join(dataDir, 'no-hooks')}`,
    '-c',
    'core.longpaths=true',
    '-c',
    'core.quotepath=false',
    // A signing program, and git's own background upkeep, are programs too.
    '-c',
    'commit.gpgsign=false',
    '-c',
    'gc.auto=0',
    '-c',
    'maintenance.auto=false',
    ...(await quietDrivers(bin, cwd)),
  ];
  // External diff tools and text converters come from the repository's config: never ours to run.
  const run =
    args[0] === 'diff' ? ['diff', '--no-ext-diff', '--no-textconv', ...args.slice(1)] : args;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...safe, ...run], {
      cwd,
      env: { ...cliEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let err = '';
    child.stdout.on('data', (c: Buffer) => {
      if (size >= max) return void (truncated = true);
      chunks.push(c.subarray(0, max - size));
      if (c.length > max - size) truncated = true;
      size += c.length;
    });
    child.stderr.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-8_000)));
    const timer = setTimeout(() => killTree(child), GIT_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(chunks), err, truncated });
    });
    child.stdin.on('error', () => {}); // git may close stdin early on a bad patch
    child.stdin.end(input);
  });
}

async function must(...a: Parameters<typeof git>): Promise<Buffer> {
  const r = await git(...a);
  if (r.code !== 0) {
    console.error('git failed', a[3][0], r.err.slice(0, 500));
    throw new CoreError('failed');
  }
  return r.out;
}

/** git walks into links and junctions; a file reached through one may live outside the project. */
function staysIn(path: string, root: string): boolean {
  try {
    return isInside(realpathSync.native(path), root);
  } catch {
    return false;
  }
}

const gitBin = (project: Project): string | null => {
  try {
    return findProgram('git', project.path);
  } catch {
    return null;
  }
};

const rowFor = (db: Db, conversationId: string, projectId: string) =>
  db
    .prepare('SELECT * FROM worktrees WHERE conversation_id = ? AND project_id = ?')
    .get(conversationId, projectId) as Row | undefined;

/** The project folder inside the worktree, by its real path (resolveIn compares real paths). */
function workspace(row: Row, project: Project): Workspace {
  const inner = join(row.path, ...row.prefix.split('/').filter(Boolean));
  mkdirSync(inner, { recursive: true });
  return { ...project, path: realpathSync.native(inner), worktreeId: row.id };
}

/** The worktree's `.git` file still points where git put it: a changed one could aim git anywhere. */
function intact(row: Row): void {
  let now: string;
  try {
    now = readFileSync(join(row.path, '.git'), 'utf8');
  } catch {
    throw new CoreError('not-found');
  }
  if (now !== row.gitfile) throw new CoreError('failed');
}

/** The chat's existing worktree for this project, if any. */
export function activeWorkspace(
  db: Db,
  conversationId: string | null,
  project: Project,
): Workspace | null {
  if (!conversationId) return null;
  const row = rowFor(db, conversationId, project.id);
  if (!row || !existsSync(row.path)) return null;
  return workspace(row, project);
}

const creating = new Map<string, Promise<Workspace | null>>();

/**
 * The chat's own worktree, made the first time it changes something. Null when the project does not
 * use one (switched off, not a repository, no commit yet, git missing): changes then go to the
 * folder itself, with undo. The new worktree starts from the project as it is now, including the
 * user's uncommitted changes and new files, so the review shows only what the agent did.
 */
export function ensureWorkspace(
  db: Db,
  dataDir: string,
  conversationId: string | null,
  project: Project,
): Promise<Workspace | null> {
  if (!conversationId) return Promise.resolve(null);
  const key = `${conversationId}:${project.id}`;
  const running = creating.get(key);
  if (running) return running;
  const made = create(db, dataDir, conversationId, project).finally(() => creating.delete(key));
  creating.set(key, made);
  return made;
}

async function create(
  db: Db,
  dataDir: string,
  conversationId: string,
  project: Project,
): Promise<Workspace | null> {
  const existing = activeWorkspace(db, conversationId, project);
  if (existing) return existing;
  if (!project.isolate) return null;
  const bin = gitBin(project);
  if (!bin) return null;
  const top = await git(bin, dataDir, project.path, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return null; // not a repository
  const head = await git(bin, dataDir, project.path, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (head.code !== 0) return null; // a repository without a commit yet
  const repo = realpathSync.native(top.out.toString('utf8').trim());
  const prefix = (await must(bin, dataDir, project.path, ['rev-parse', '--show-prefix']))
    .toString('utf8')
    .trim();

  const id = randomUUID();
  const branch = `orquel/${id.slice(0, 8)}`;
  mkdirSync(folder(dataDir), { recursive: true });
  const path = join(folder(dataDir), id);
  await must(bin, dataDir, repo, ['worktree', 'add', '-q', '-b', branch, path, 'HEAD']);
  try {
    const real = realpathSync.native(path);
    // The user's uncommitted work comes along: tracked changes as a patch, new files copied.
    const changes = await must(bin, dataDir, repo, ['diff', '--binary', 'HEAD']);
    if (changes.length) await must(bin, dataDir, real, ['apply', '--binary'], changes);
    const untracked = (
      await must(bin, dataDir, repo, ['ls-files', '-z', '--others', '--exclude-standard'])
    )
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    let bytes = 0;
    for (const rel of untracked.slice(0, MAX_CARRIED_FILES)) {
      const from = join(repo, rel);
      const stat = lstatSync(from, { throwIfNoEntry: false });
      if (!stat?.isFile() || !staysIn(from, repo) || (bytes += stat.size) > MAX_CARRIED_BYTES)
        continue;
      mkdirSync(dirname(join(real, rel)), { recursive: true });
      copyFileSync(from, join(real, rel));
    }
    await must(bin, dataDir, real, ['add', '-A']);
    await must(bin, dataDir, real, [
      '-c',
      'user.name=Orquel',
      '-c',
      'user.email=orquel@localhost',
      'commit',
      '-q',
      '--no-verify',
      '--allow-empty',
      '-m',
      'Starting point: the project as it was, uncommitted changes included',
    ]);
    const base = (await must(bin, dataDir, real, ['rev-parse', 'HEAD'])).toString('utf8').trim();
    linkModules(repo, real);
    const row: Row = {
      id,
      conversation_id: conversationId,
      project_id: project.id,
      repo,
      prefix,
      path: real,
      gitfile: readFileSync(join(real, '.git'), 'utf8'),
      branch,
      base,
    };
    db.prepare(
      `INSERT INTO worktrees (id, conversation_id, project_id, repo, prefix, path, gitfile, branch, base, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      conversationId,
      project.id,
      repo,
      prefix,
      real,
      row.gitfile,
      branch,
      base,
      Date.now(),
    );
    logActivity(db, {
      kind: 'worktree.created',
      actor: 'app',
      summary: branch,
      projectId: project.id,
      conversationId,
      result: 'ok',
    });
    return workspace(row, project);
  } catch (error) {
    await removeTree(bin, dataDir, { repo, path, branch }).catch(() => {});
    throw error instanceof CoreError ? error : new CoreError('failed');
  }
}

/**
 * Dependencies are not in a new worktree (they are ignored by git): each `node_modules` folder of
 * the repository is linked at the same place, so tests and builds run. File tools never follow the
 * link (resolveIn refuses paths whose real path leaves the project), so agents only read through it
 * with commands; installs always ask.
 * shortcut: links up to 4 folders deep and 5000 folders scanned; deeper monorepos link by hand.
 */
function linkModules(repo: string, worktree: string): void {
  let scanned = 0;
  const walk = (rel: string, depth: number) => {
    if (depth > 4 || scanned > 5_000) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(join(repo, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === '.git') continue;
      scanned++;
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.name !== 'node_modules') {
        walk(next, depth + 1);
        continue;
      }
      const link = join(worktree, next);
      if (existsSync(link) || !existsSync(dirname(link))) continue;
      try {
        symlinkSync(join(repo, next), link, 'junction');
      } catch {
        // Not fatal: the agent's commands then run without that folder's dependencies.
      }
    }
  };
  walk('', 0);
}

/** Removes the links first, so nothing below can ever reach the project's own dependencies. */
function unlinkModules(worktree: string): void {
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isSymbolicLink() || lstatSync(full).isSymbolicLink()) {
        if (e.name === 'node_modules') unlinkSync(full);
      } else if (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules')
        walk(full, depth + 1);
    }
  };
  walk(worktree, 0);
}

async function removeTree(
  bin: string | null,
  dataDir: string,
  t: { repo: string; path: string; branch: string },
): Promise<void> {
  // Only ever a folder Orquel made under its own data folder.
  const own = existsSync(folder(dataDir)) ? realpathSync.native(folder(dataDir)) : folder(dataDir);
  if (!isInside(t.path, own) || t.path.toLowerCase() === own.toLowerCase())
    throw new CoreError('failed');
  unlinkModules(t.path);
  if (bin && existsSync(t.repo)) {
    await git(bin, dataDir, t.repo, ['worktree', 'remove', '--force', '--force', t.path]);
    await git(bin, dataDir, t.repo, ['branch', '-D', t.branch]);
  }
  rmSync(t.path, { recursive: true, force: true });
  if (bin && existsSync(t.repo)) await git(bin, dataDir, t.repo, ['worktree', 'prune']);
}

/** Pathspecs for the project's part of the repository; linked dependencies are never changes. */
const specs = (prefix: string, only?: string[]) => [
  ...(only ? only.map((p) => `:(literal)${prefix}${p}`) : prefix ? [`:(literal)${prefix}`] : []),
  ':(exclude,glob)**/node_modules',
  ':(exclude,glob)**/node_modules/**',
];

/** The worktree of the chat's current project. */
function needRow(db: Db, conversationId: string): { row: Row; project: Project } {
  const conv = db
    .prepare('SELECT project_id FROM conversations WHERE id = ?')
    .get(conversationId) as { project_id: string | null } | undefined;
  const project = conv?.project_id ? getProject(db, conv.project_id) : null;
  const row = project && rowFor(db, conversationId, project.id);
  if (!row || !project) throw new CoreError('not-found');
  return { row, project };
}

async function staged(db: Db, dataDir: string, conversationId: string) {
  const { row, project } = needRow(db, conversationId);
  intact(row);
  const bin = gitBin(project);
  if (!bin) throw new CoreError('not-found');
  // Staging in the worktree's own index is how new files show up in the diff.
  await must(bin, dataDir, row.path, ['add', '-A', '--', ...specs(row.prefix)]);
  return { row, project, bin };
}

/** What the chat changed so far, or null when it has no worktree in its project. */
export async function reviewStatus(
  db: Db,
  dataDir: string,
  conversationId: string,
): Promise<ReviewStatus | null> {
  try {
    needRow(db, conversationId);
  } catch {
    return null;
  }
  const { row, bin } = await staged(db, dataDir, conversationId);
  const diff = (extra: string) =>
    must(bin, dataDir, row.path, [
      'diff',
      '--cached',
      '--no-renames',
      extra,
      '-z',
      row.base,
      '--',
      ...specs(row.prefix),
    ]).then((b) => b.toString('utf8').split('\0'));
  const kinds = await diff('--name-status');
  const counts = await diff('--numstat');
  const lines = new Map<string, [number | null, number | null]>();
  // numstat -z: "added\tremoved\tpath" per entry ("-" for binary files).
  for (const entry of counts) {
    const [a, r, ...rest] = entry.split('\t');
    if (rest.length)
      lines.set(rest.join('\t'), [a === '-' ? null : Number(a), r === '-' ? null : Number(r)]);
  }
  const files: ReviewFile[] = [];
  for (let i = 0; i + 1 < kinds.length; i += 2) {
    const kind = kinds[i];
    const full = kinds[i + 1] ?? '';
    if (!full.startsWith(row.prefix)) continue;
    const [added, removed] = lines.get(full) ?? [null, null];
    files.push({
      path: full.slice(row.prefix.length),
      status: kind === 'A' ? 'added' : kind === 'D' ? 'deleted' : 'modified',
      added,
      removed,
    });
  }
  return {
    branch: row.branch,
    files: files.slice(0, MAX_REVIEW_FILES),
    truncated: files.length > MAX_REVIEW_FILES,
  };
}

/** One changed file's diff (unified, against the starting point). */
export async function reviewDiff(
  db: Db,
  dataDir: string,
  conversationId: string,
  path: string,
): Promise<ReviewDiff> {
  const status = await reviewStatus(db, dataDir, conversationId);
  const file = status?.files.find((f) => f.path === path);
  if (!file) throw new CoreError('not-found');
  const { row, project } = needRow(db, conversationId);
  const bin = gitBin(project);
  if (!bin) throw new CoreError('not-found');
  const r = await git(
    bin,
    dataDir,
    row.path,
    ['diff', '--cached', '--no-renames', row.base, '--', ...specs(row.prefix, [path])],
    undefined,
    MAX_DIFF_BYTES,
  );
  if (r.code !== 0 && !r.truncated) throw new CoreError('failed');
  return { text: r.out.toString('utf8'), binary: file.added === null, truncated: r.truncated };
}

/** git apply names the files that no longer match; their paths, relative to the project. */
function conflicts(err: string, prefix: string): string[] {
  const found = new Set<string>();
  for (const m of err.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+)?(?:: .*)?$/gm)) {
    const p = m[1] ?? '';
    if (p.startsWith('while searching')) continue;
    found.add(p.startsWith(prefix) ? p.slice(prefix.length) : p);
  }
  return [...found].slice(0, 50);
}

// git apply --exclude takes a pattern: wildcard characters in a name are escaped.
const pattern = (p: string) => p.replace(/[\\*?[\]]/g, (c) => `\\${c}`);

/**
 * Applies the chat's changes to the project folder, uncommitted, all or nothing: if a file changed
 * there since, nothing is written and the files are listed. Applied or not, files left out stay
 * only in the worktree, which is removed after a successful apply.
 */
export async function reviewApply(
  db: Db,
  dataDir: string,
  conversationId: string,
  exclude: string[],
): Promise<ReviewApplyResult> {
  const { row, project, bin } = await staged(db, dataDir, conversationId);
  const patch = await git(bin, dataDir, row.path, [
    'diff',
    '--cached',
    '--binary',
    '--no-renames',
    row.base,
    '--',
    ...specs(row.prefix),
  ]);
  if (patch.code !== 0) throw new CoreError('failed');
  if (patch.truncated) throw new CoreError('too-big');
  // A link in the project (made after the copy, or never copied) could carry a file outside it.
  const status = await reviewStatus(db, dataDir, conversationId);
  const outside = (status?.files ?? [])
    .filter((f) => !exclude.includes(f.path))
    .filter((f) => {
      try {
        resolveIn(project, f.path);
        return false;
      } catch {
        return true;
      }
    })
    .map((f) => f.path);
  if (outside.length) return { applied: false, conflicts: outside };
  const args = ['apply', '--binary', ...exclude.map((p) => `--exclude=${pattern(row.prefix + p)}`)];
  if (patch.out.length) {
    const check = await git(bin, dataDir, row.repo, [...args, '--check'], patch.out);
    if (check.code !== 0) return { applied: false, conflicts: conflicts(check.err, row.prefix) };
    const done = await git(bin, dataDir, row.repo, args, patch.out);
    if (done.code !== 0) return { applied: false, conflicts: conflicts(done.err, row.prefix) };
  }
  logActivity(db, {
    kind: 'worktree.applied',
    actor: 'user',
    summary: `${row.branch}${exclude.length ? ` (${exclude.length} left out)` : ''}`,
    projectId: project.id,
    conversationId,
    result: 'ok',
  });
  await drop(db, dataDir, row, bin);
  return { applied: true, conflicts: [] };
}

/** Throws the chat's worktree away, with its branch and its undo copies. */
export async function reviewDiscard(
  db: Db,
  dataDir: string,
  conversationId: string,
): Promise<void> {
  const { row, project } = needRow(db, conversationId);
  await drop(db, dataDir, row, gitBin(project));
  logActivity(db, {
    kind: 'worktree.discarded',
    actor: 'user',
    summary: row.branch,
    projectId: project.id,
    conversationId,
    result: 'ok',
  });
}

async function drop(db: Db, dataDir: string, row: Row, bin: string | null): Promise<void> {
  await removeTree(bin, dataDir, row);
  const runs = db
    .prepare('SELECT DISTINCT run_id FROM snapshots WHERE worktree_id = ?')
    .all(row.id) as { run_id: string }[];
  db.prepare('DELETE FROM snapshots WHERE worktree_id = ?').run(row.id);
  for (const { run_id } of runs)
    if (!db.prepare('SELECT 1 FROM snapshots WHERE run_id = ?').get(run_id))
      rmSync(join(dataDir, 'snapshots', run_id), { recursive: true, force: true });
  db.prepare('DELETE FROM worktrees WHERE id = ?').run(row.id);
}

/** Worktrees whose chat or project is gone, or whose folder vanished, are removed. */
export async function sweepWorktrees(db: Db, dataDir: string): Promise<void> {
  const rows = db
    .prepare(
      `SELECT w.* FROM worktrees w
        WHERE NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = w.conversation_id)
           OR NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = w.project_id)`,
    )
    .all() as Row[];
  for (const row of rows) {
    // Without the project, git is looked up from the data folder (never a project folder anyway).
    const bin = gitBin(getProject(db, row.project_id) ?? ({ path: dataDir } as Project));
    await drop(db, dataDir, row, bin).catch((e: unknown) => console.error('sweep failed', e));
  }
}
