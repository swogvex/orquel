import { PermissionSetInput } from '@orquel/ipc-contract';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from './core';
import { isRoot } from './projects';
import { openDb } from './storage/db';
import { MIGRATIONS } from './storage/migrations';

const KEY = 'c'.repeat(64);
const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A started core, and a scratch folder outside AppData (the system temp folder is protected). */
function setup() {
  const data = mkdtempSync(join(tmpdir(), 'orquel-perm-'));
  const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
  dirs.push(data, work);
  const core = new Core(data, KEY);
  cores.push(core);
  core.start();
  const folder = (name: string) => {
    const path = join(work, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  return { core, data, work, folder };
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'no error';
};

describe('migration 11', () => {
  it('upgrades a database from the task engine version, keeping its data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-perm-'));
    dirs.push(dir);
    const before = new Core(dir, KEY, MIGRATIONS.slice(0, 10));
    before.start();
    before.close();
    const old = openDb(join(dir, 'orquel.db'), KEY);
    old
      .prepare(
        "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 't', 0, 0)",
      )
      .run();
    old.close();
    const core = new Core(dir, KEY);
    cores.push(core);
    core.start();
    expect(core.handle({ cmd: 'conversations.get', id: 'c1' }).title).toBe('t');
    expect(core.handle({ cmd: 'projects.list' })).toEqual([]);
    expect(core.handle({ cmd: 'permissions.get', scope: { kind: 'global' } }).mode).toBe(
      'askSensitive',
    );
  });
});

describe('projects', () => {
  it('adds a folder by its real path and lists it', () => {
    const { core, folder } = setup();
    const p = core.handle({ cmd: 'projects.add', path: folder('site') });
    expect(p.name).toBe('site');
    expect(core.handle({ cmd: 'projects.list' })).toEqual([p]);
  });

  it('refuses drives, the profile, AppData, Windows, its own data and files', () => {
    const { core, data, work } = setup();
    const file = join(work, 'notes.txt');
    writeFileSync(file, 'x');
    for (const path of [
      parse(process.cwd()).root,
      homedir(),
      join(homedir(), 'AppData'),
      tmpdir(), // inside AppData\Local on Windows
      process.env.SystemRoot ?? 'C:\\Windows',
      data,
      file,
      join(work, 'missing'),
    ])
      expect(
        code(() => core.handle({ cmd: 'projects.add', path })),
        path,
      ).toBe('bad-folder');
  });

  it('treats every drive and share root as too broad', () => {
    for (const root of ['D:\\', 'E:\\', 'C:', '\\\\server\\share\\', '\\\\server\\share'])
      expect(isRoot(root), root).toBe(true);
    for (const folder of ['D:\\work', '\\\\server\\share\\site'])
      expect(isRoot(folder), folder).toBe(false);
  });

  it('follows links: a junction to the profile is refused', () => {
    const { core, work } = setup();
    const link = join(work, 'home-link');
    symlinkSync(homedir(), link, 'junction');
    expect(code(() => core.handle({ cmd: 'projects.add', path: link }))).toBe('bad-folder');
  });

  it('refuses a folder inside, around or equal to a project', () => {
    const { core, folder } = setup();
    core.handle({ cmd: 'projects.add', path: folder('a') });
    expect(code(() => core.handle({ cmd: 'projects.add', path: folder('a/src') }))).toBe('overlap');
    expect(code(() => core.handle({ cmd: 'projects.add', path: folder('a') }))).toBe('overlap');
    expect(code(() => core.handle({ cmd: 'projects.add', path: folder('A') }))).toBe('overlap');
    expect(code(() => core.handle({ cmd: 'projects.add', path: folder('') }))).toBe('overlap');
    // A sibling whose name starts like the project is not inside it.
    expect(core.handle({ cmd: 'projects.add', path: folder('ab') }).name).toBe('ab');
  });

  it('removing a project drops its rules but leaves the files', () => {
    const { core, folder } = setup();
    const path = folder('keep');
    writeFileSync(join(path, 'a.txt'), 'x');
    const p = core.handle({ cmd: 'projects.add', path });
    const scope = { kind: 'project', id: p.id } as const;
    core.handle({ cmd: 'permissions.set', input: { scope, category: 'write', value: 'free' } });
    core.handle({ cmd: 'projects.remove', id: p.id });
    expect(core.handle({ cmd: 'projects.list' })).toEqual([]);
    expect(code(() => core.handle({ cmd: 'permissions.get', scope }))).toBe('not-found');
    const again = core.handle({ cmd: 'projects.add', path });
    const rows = core.handle({ cmd: 'permissions.get', scope: { kind: 'project', id: again.id } });
    expect(rows.rows.find((r) => r.category === 'write')?.from).toBe('mode');
  });
});

describe('permission rules', () => {
  const row = (core: Core, scope: Parameters<Core['handle']>[0] & { cmd: 'permissions.get' }) =>
    Object.fromEntries(core.handle(scope).rows.map((r) => [r.category, `${r.value}/${r.from}`]));

  it('starts in "ask on sensitive" with safe defaults', () => {
    const { core } = setup();
    const view = core.handle({ cmd: 'permissions.get', scope: { kind: 'global' } });
    expect(view.mode).toBe('askSensitive');
    expect(row(core, { cmd: 'permissions.get', scope: { kind: 'global' } })).toEqual({
      read: 'free/mode',
      write: 'ask/mode',
      delete: 'ask/mode',
      execute: 'allowlist/mode',
      network: 'blocked/mode',
      browse: 'free/mode',
      act: 'ask/mode',
      mcp: 'ask/mode',
    });
  });

  it('the most specific rule wins and clearing it inherits again', () => {
    const { core, folder } = setup();
    const p = core.handle({ cmd: 'projects.add', path: folder('web') });
    const project = { kind: 'project', id: p.id } as const;
    const global = { kind: 'global' } as const;
    core.handle({
      cmd: 'permissions.set',
      input: { scope: global, category: 'write', value: 'blocked' },
    });
    expect(row(core, { cmd: 'permissions.get', scope: project }).write).toBe('blocked/global');
    core.handle({
      cmd: 'permissions.set',
      input: { scope: project, category: 'write', value: 'free' },
    });
    expect(row(core, { cmd: 'permissions.get', scope: project }).write).toBe('free/project');
    core.handle({
      cmd: 'permissions.set',
      input: { scope: project, category: 'write', value: null },
    });
    expect(row(core, { cmd: 'permissions.get', scope: project }).write).toBe('blocked/global');
    const provider = { kind: 'provider', id: 'openai' } as const;
    expect(row(core, { cmd: 'permissions.get', scope: provider }).write).toBe('blocked/global');
  });

  it('the mode changes the defaults, not the rules', () => {
    const { core } = setup();
    const global = { kind: 'global' } as const;
    core.handle({
      cmd: 'permissions.set',
      input: { scope: global, category: 'read', value: 'ask' },
    });
    core.handle({ cmd: 'permissions.setMode', mode: 'autonomous' });
    const rows = row(core, { cmd: 'permissions.get', scope: global });
    expect(rows.write).toBe('free/mode');
    expect(rows.read).toBe('ask/global');
    expect(rows.delete).toBe('ask/mode');
  });

  it('never lets deleting run free or the network be opened', () => {
    const scope = { kind: 'global' } as const;
    expect(PermissionSetInput.safeParse({ scope, category: 'delete', value: 'free' }).success).toBe(
      false,
    );
    expect(
      PermissionSetInput.safeParse({ scope, category: 'network', value: 'free' }).success,
    ).toBe(false);
    expect(
      PermissionSetInput.safeParse({ scope, category: 'read', value: 'allowlist' }).success,
    ).toBe(false);
    const { core } = setup();
    expect(
      code(() =>
        core.handle({
          cmd: 'permissions.set',
          input: { scope, category: 'delete', value: 'free' },
        }),
      ),
    ).toBe('failed');
  });
});
