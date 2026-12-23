import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from '../core';
import { decide } from '../permissions';
import { openDb } from '../storage/db';
import { MIGRATIONS } from '../storage/migrations';
import { listDir, MAX_FILE_BYTES, readText, removeFile, resolveIn, writeText } from './files';
import { Approvals } from './approvals';
import { changedIn, keepOriginal, undoRun } from './snapshots';

const KEY = 'd'.repeat(64);
const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A started core with one project (outside AppData: the temp folder is protected). */
function setup() {
  const data = mkdtempSync(join(tmpdir(), 'orquel-agent-'));
  const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
  dirs.push(data, work);
  const core = new Core(data, KEY);
  cores.push(core);
  core.start();
  const folder = join(work, 'site');
  mkdirSync(folder);
  const project = core.handle({ cmd: 'projects.add', path: folder });
  const db = core['requireDb']();
  const trashed: string[] = [];
  const trash = async (abs: string) => {
    trashed.push(abs);
    rmSync(abs);
  };
  return { core, db, data, work, folder, project, trash, trashed };
}

const code = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'no error';
};

describe('migration 12', () => {
  it('upgrades a database with projects, keeping them and the activity log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-agent-'));
    dirs.push(dir);
    const before = new Core(dir, KEY, MIGRATIONS.slice(0, 11));
    before.start();
    before.close();
    const old = openDb(join(dir, 'orquel.db'), KEY);
    old
      .prepare("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'x', 'C:\\x', 0)")
      .run();
    old.close();
    const core = new Core(dir, KEY);
    cores.push(core);
    core.start();
    expect(core.handle({ cmd: 'projects.list' })[0]?.name).toBe('x');
    expect(core.approvals.pendingCount()).toBe(0);
  });
});

describe('paths inside a project', () => {
  it('refuses anything that could leave the project or name a device', async () => {
    const { project } = setup();
    for (const rel of [
      '..',
      'a/../../x',
      'C:\\Windows\\win.ini',
      'C:win.ini',
      '\\\\server\\share\\x',
      '/etc/passwd',
      'notes.txt:secret',
      'CON',
      'nul.txt',
      'com1',
      'trailing.',
      'space ',
      'a\0b',
      'what?.txt',
    ])
      expect(await code(() => resolveIn(project, rel)), rel).toBe('outside');
    expect(resolveIn(project, 'src\\./app.ts').rel).toBe('src/app.ts');
    expect(resolveIn(project, '').rel).toBe('');
  });

  it('refuses a link inside the project that points out of it', async () => {
    const { project, folder } = setup();
    symlinkSync(homedir(), join(folder, 'home'), 'junction');
    expect(await code(() => resolveIn(project, 'home/x.txt'))).toBe('outside');
    expect(await code(() => readText(project, 'home/.gitconfig'))).toBe('outside');
    // Listed, never followed.
    expect(listDir(project, '').entries).toEqual([{ name: 'home', kind: 'link', size: null }]);
  });

  it('refuses a project folder that was swapped for a link after it was added', async () => {
    const { project, folder, work } = setup();
    renameSync(folder, join(work, 'moved'));
    symlinkSync(homedir(), folder, 'junction');
    expect(await code(() => listDir(project, ''))).toBe('outside');
  });
});

describe('reading', () => {
  it('reads text, refuses folders, binaries, big files and hard links', async () => {
    const { project, folder, work } = setup();
    writeFileSync(join(folder, 'a.txt'), 'hola');
    writeFileSync(join(folder, 'img.bin'), Buffer.from([1, 0, 2]));
    writeFileSync(join(folder, 'big.txt'), 'x'.repeat(MAX_FILE_BYTES + 1));
    writeFileSync(join(work, 'outside.txt'), 'secret');
    linkSync(join(work, 'outside.txt'), join(folder, 'hard.txt'));
    mkdirSync(join(folder, 'src'));
    expect(readText(project, 'a.txt')).toBe('hola');
    expect(await code(() => readText(project, 'img.bin'))).toBe('binary');
    expect(await code(() => readText(project, 'big.txt'))).toBe('too-big-file');
    expect(await code(() => readText(project, 'hard.txt'))).toBe('outside');
    expect(await code(() => readText(project, 'src'))).toBe('not-a-file');
    expect(await code(() => readText(project, 'missing.txt'))).toBe('not-found');
  });
});

describe('writing, deleting and undo', () => {
  it('keeps the first original of each file, then undo puts everything back', async () => {
    const { db, data, project, folder, trash, trashed } = setup();
    const run = randomUUID();
    const keep = (t: Parameters<typeof keepOriginal>[4]) => keepOriginal(db, data, run, project, t);
    writeFileSync(join(folder, 'a.txt'), 'original');
    writeFileSync(join(folder, 'old.txt'), 'to delete');
    writeText(project, 'a.txt', 'first edit', keep);
    writeText(project, 'a.txt', 'second edit', keep);
    writeText(project, 'new/dir/b.txt', 'created', keep);
    await removeFile(project, 'old.txt', trash, keep);
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('second edit');
    expect(existsSync(join(folder, 'old.txt'))).toBe(false);
    expect(changedIn(db, run, project.id)).toEqual(['a.txt', 'new/dir/b.txt', 'old.txt']);

    expect(await undoRun(db, data, run, project, trash)).toEqual({ restored: 2, removed: 1 });
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('original');
    expect(readFileSync(join(folder, 'old.txt'), 'utf8')).toBe('to delete');
    expect(existsSync(join(folder, 'new/dir/b.txt'))).toBe(false);
    // Deleting goes to the recycle bin, never for good: the deleted file and the created one.
    expect(trashed).toEqual([join(folder, 'old.txt'), join(folder, 'new', 'dir', 'b.txt')]);
    expect(existsSync(join(data, 'snapshots', run))).toBe(false);
    expect(await code(() => undoRun(db, data, run, project, trash))).toBe('not-found');
  });

  it('refuses folders, the project itself, and content over the cap', async () => {
    const { project, folder, trash } = setup();
    mkdirSync(join(folder, 'src'));
    const keep = () => undefined;
    expect(await code(() => writeText(project, 'src', 'x', keep))).toBe('not-a-file');
    expect(await code(() => writeText(project, '', 'x', keep))).toBe('not-a-file');
    expect(await code(() => removeFile(project, 'src', trash, keep))).toBe('not-a-file');
    expect(await code(() => writeText(project, 'a', 'x'.repeat(MAX_FILE_BYTES + 1), keep))).toBe(
      'too-big-file',
    );
  });

  it('never names a snapshot folder from anything but a UUID', async () => {
    const { db, data, project } = setup();
    const target = resolveIn(project, 'a.txt');
    expect(await code(() => keepOriginal(db, data, '../../evil', project, target))).toBe('failed');
  });
});

describe('decide', () => {
  const ask = (rule: string) => ({ verdict: 'ask', rule });
  it('follows the mode, then global, provider and project rules, safety rules first', () => {
    const { core, db, project } = setup();
    const base = { provider: 'openai', projectId: project.id, untrusted: false } as const;
    const d = (category: 'read' | 'write' | 'delete' | 'execute' | 'network', extra = {}) =>
      decide(db, { ...base, category, ...extra });
    expect(d('read')).toEqual({ verdict: 'allow', rule: 'mode' });
    expect(d('write')).toEqual(ask('mode'));
    expect(d('delete')).toEqual(ask('mode'));
    expect(d('network')).toEqual({ verdict: 'deny', rule: 'mode' });
    expect(d('execute')).toEqual(ask('mode'));
    expect(d('execute', { allowlisted: true })).toEqual({ verdict: 'allow', rule: 'mode' });

    const set = (scope: object, category: string, value: string) =>
      core.handle({ cmd: 'permissions.set', input: { scope, category, value } as never });
    set({ kind: 'global' }, 'write', 'blocked');
    set({ kind: 'provider', id: 'openai' }, 'write', 'ask');
    set({ kind: 'project', id: project.id }, 'write', 'free');
    expect(d('write')).toEqual({ verdict: 'allow', rule: 'project' });
    expect(decide(db, { ...base, provider: 'anthropic', category: 'write' })).toEqual({
      verdict: 'allow',
      rule: 'project',
    });
    set({ kind: 'project', id: project.id }, 'read', 'blocked');
    expect(d('read')).toEqual({ verdict: 'deny', rule: 'project' });

    // After untrusted content only the listed commands that just read stay free.
    expect(d('execute', { allowlisted: true, untrusted: true })).toEqual(ask('untrusted'));
    expect(d('execute', { allowlisted: true, onlyReads: true, untrusted: true })).toEqual({
      verdict: 'allow',
      rule: 'mode',
    });
    expect(d('execute', { untrusted: true })).toEqual(ask('mode'));
    // "Ask everything" lets nothing run free, whatever the rules say.
    core.handle({ cmd: 'permissions.setMode', mode: 'askAll' });
    expect(d('write')).toEqual(ask('askAll'));
    expect(d('read')).toEqual({ verdict: 'deny', rule: 'project' });
  });
});

describe('approvals', () => {
  const request = (projectId: string, category: 'write' | 'delete' = 'write') => ({
    provider: 'openai' as const,
    model: 'gpt',
    projectId,
    conversationId: null,
    taskId: null,
    runId: randomUUID(),
    category,
    action: category,
    resource: 'src/app.ts',
    preview: '+ hola',
    rule: 'mode',
    untrusted: false,
    alwaysEntry: null,
  });

  it('waits for the answer; "always" saves a project rule where one is allowed', async () => {
    const { db, project } = setup();
    const changes: number[] = [];
    const approvals = new Approvals(
      () => db,
      () => changes.push(1),
    );
    const signal = new AbortController().signal;
    const once = approvals.ask(request(project.id), signal).answer;
    expect(approvals.pendingCount()).toBe(1);
    const [pending] = approvals.list();
    approvals.answer(pending?.id ?? '', 'once');
    expect(await once).toBe('allowed');
    expect(approvals.pendingCount()).toBe(0);
    expect(changes.length).toBe(2);
    expect(await code(() => approvals.answer(pending?.id ?? '', 'deny'))).toBe('not-found');

    const del = approvals.ask(request(project.id, 'delete'), signal).answer;
    const delId = approvals.list()[0]?.id ?? '';
    expect(await code(() => approvals.answer(delId, 'always'))).toBe('failed');
    approvals.answer(delId, 'deny');
    expect(await del).toBe('denied');

    const always = approvals.ask(request(project.id), signal).answer;
    approvals.answer(approvals.list()[0]?.id ?? '', 'always');
    expect(await always).toBe('allowed');
    expect(
      decide(db, {
        provider: 'openai',
        projectId: project.id,
        category: 'write',
        untrusted: false,
      }),
    ).toEqual({ verdict: 'allow', rule: 'project' });
  });

  it('expires when the call is cancelled or the app restarts', async () => {
    const { core, project, data } = setup();
    const stop = new AbortController();
    const cancelled = core.approvals.ask(request(project.id), stop.signal).answer;
    stop.abort();
    expect(await cancelled).toBe('expired');

    void core.approvals.ask(request(project.id), new AbortController().signal).answer;
    expect(core.approvals.pendingCount()).toBe(1);
    core.close();
    cores.splice(cores.indexOf(core), 1);
    const again = new Core(data, KEY);
    cores.push(again);
    again.start();
    expect(again.approvals.pendingCount()).toBe(0);
    expect(again.approvals.list().map((a) => a.state)).toEqual(['expired', 'expired']);
  });
});
