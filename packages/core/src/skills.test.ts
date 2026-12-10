import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSkill, type ChatEvent, type SkillScope } from '@orquel/ipc-contract';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from './core';
import { createAdapters } from './providers/service';
import {
  download,
  githubSource,
  MAX_SOURCE_BYTES,
  MAX_SYSTEM_CHARS,
  readFolder,
  readZip,
  resolveSkills,
  safeRelative,
} from './skills';
import { CoreError } from './errors';

const KEY = 'c'.repeat(64);
const ACCOUNT = '20000000-0000-4000-8000-000000000001';
const OTHER = '20000000-0000-4000-8000-000000000002';
const CONV = '30000000-0000-4000-8000-000000000001';
const STREAM = '40000000-0000-4000-8000-000000000001';

const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'orquel-skills-'));
  dirs.push(d);
  return d;
};

const md = (name: string, text: string, extra = '') =>
  `---\nname: ${name}\ndescription: ${name} rules\n${extra}---\n${text}\n`;

/** A core with two local accounts; the model's system instructions are recorded per answer. */
function setup() {
  const dir = temp();
  const events: ChatEvent[] = [];
  const systems: (string | undefined)[] = [];
  const adapters = createAdapters(async () => new Response(null, { status: 500 }));
  adapters.ollama = {
    listModels: async () => ({ models: [], limits: null }),
    async *send({ system }) {
      systems.push(system);
      yield { type: 'text', delta: 'ok' };
      yield { type: 'done', stopReason: 'end' };
    },
  };
  const core = new Core(dir, KEY, undefined, (e) => events.push(e), adapters);
  core.start();
  cores.push(core);
  for (const [id, alias] of [
    [ACCOUNT, 'local'],
    [OTHER, 'second'],
  ] as const)
    core.handle({
      cmd: 'accounts.add',
      id,
      provider: 'ollama',
      alias,
      keyHint: null,
      preferred: id === ACCOUNT,
      baseUrl: null,
    });
  const add = (name: string, text: string, scope: SkillScope = 'global', target = '') =>
    core.handle({ cmd: 'skills.create', body: md(name, text), scope, target });
  const send = async () => {
    core.handle({
      cmd: 'chat.send',
      streamId: STREAM,
      conversationId: CONV,
      accountId: ACCOUNT,
      key: null,
      model: 'qwen3:14b',
      modelName: 'qwen3:14b',
      effort: null,
      text: 'hello',
      editOf: null,
    });
    for (let i = 0; i < 200; i++) {
      if (events.some((e) => e.type === 'done')) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('stream did not finish');
  };
  return { core, dir, add, send, systems, events };
}

const ctx = (over: Partial<Parameters<typeof resolveSkills>[2]> = {}) => ({
  provider: 'ollama',
  accountId: ACCOUNT,
  model: 'qwen3:14b',
  projectId: null,
  conversationId: CONV,
  tools: false,
  inPrompt: false,
  ...over,
});

describe('SKILL.md', () => {
  it('reads Agent Skills frontmatter with Orquel fields and block values', () => {
    const parsed = parseSkill(
      '---\nname: "web guide"\ndescription: >\n  How to write\n  the web\nscope: project\nkind: workflow\n---\n1. Read style.md\n',
    );
    expect(parsed).toEqual({
      name: 'web guide',
      description: 'How to write the web',
      kind: 'workflow',
      scope: 'project',
      instructions: '1. Read style.md',
      problem: null,
    });
  });

  it('names what is wrong with an unusable one', () => {
    expect(parseSkill('just text').problem).toBe('no-frontmatter');
    expect(parseSkill('---\ndescription: x\n---\n').problem).toBe('no-name');
    expect(parseSkill('---\nname: x\n---\n').problem).toBe('no-description');
    expect(parseSkill('---\nname: x\ndescription: y\nkind: magic\n---\n').problem).toBe('bad-kind');
    expect(parseSkill('---\nname: x\ndescription: y\nscope: team\n---\n').problem).toBe(
      'bad-scope',
    );
    expect(parseSkill(`---\nname: ${'n'.repeat(65)}\ndescription: y\n---\n`).problem).toBe(
      'long-name',
    );
  });
});

describe('skill precedence', () => {
  it('orders every scope conversation > project > model > account > provider > global', () => {
    const { core, dir, add } = setup();
    // Outside AppData: the temp folder is protected.
    const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
    dirs.push(work);
    const project = join(work, 'site');
    mkdirSync(project);
    const { id: projectId } = core.handle({ cmd: 'projects.add', path: project });
    add('g', 'GLOBAL');
    add('p', 'PROVIDER', 'provider', 'ollama');
    add('a', 'ACCOUNT', 'account', ACCOUNT);
    add('m', 'MODEL', 'model', 'qwen3:14b');
    add('j', 'PROJECT', 'project', projectId);
    const db = core['requireDb']();
    const { system, context } = resolveSkills(db, dir, ctx({ projectId, conversationId: null }));
    const order = ['PROJECT', 'MODEL', 'ACCOUNT', 'PROVIDER', 'GLOBAL'].map(
      (t) => system?.indexOf(t) ?? -1,
    );
    expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0)))).toBe(true);
    // Safety comes before every skill.
    expect(system?.startsWith("Orquel's safety rules come first")).toBe(true);
    expect(context?.skills.map((s) => s.scope)).toEqual([
      'project',
      'model',
      'account',
      'provider',
      'global',
    ]);
  });

  it('lets a more specific skill of the same name replace a broader one, and says so', () => {
    const { core, dir, add } = setup();
    add('style', 'BROAD');
    add('style', 'NARROW', 'account', ACCOUNT);
    const db = core['requireDb']();
    const { system, context } = resolveSkills(db, dir, ctx());
    expect(system).toContain('NARROW');
    expect(system).not.toContain('BROAD');
    expect(context?.skills).toMatchObject([
      { name: 'style', scope: 'account', state: 'applied' },
      { name: 'style', scope: 'global', state: 'overridden', by: 'style' },
    ]);
  });

  it('only applies skills whose target matches, and skips disabled ones', () => {
    const { core, dir, add } = setup();
    add('mine', 'MINE', 'account', ACCOUNT);
    add('theirs', 'THEIRS', 'account', OTHER);
    add('other model', 'OTHER MODEL', 'model', 'llama3');
    add('openai only', 'OPENAI', 'provider', 'openai');
    const off = add('off', 'OFF');
    core.handle({ cmd: 'skills.update', id: off.id, enabled: false });
    const db = core['requireDb']();
    const { system } = resolveSkills(db, dir, ctx());
    expect(system).toContain('MINE');
    for (const absent of ['THEIRS', 'OTHER MODEL', 'OPENAI', 'OFF'])
      expect(system).not.toContain(absent);
  });

  it('keeps the instructions under the cap, leaving out the broadest skills first', () => {
    const { core, dir, add } = setup();
    const long = 'x'.repeat(90_000);
    add('a', long, 'account', ACCOUNT);
    add('b', long, 'provider', 'ollama');
    add('c', long);
    const db = core['requireDb']();
    const { system, context } = resolveSkills(db, dir, ctx());
    expect(system?.length).toBeLessThan(MAX_SYSTEM_CHARS + 1000);
    expect(context?.skills.map((s) => s.state)).toEqual(['applied', 'applied', 'left-out']);
  });

  it('sends a tool skill as text only to a model without tools', () => {
    const { core, dir } = setup();
    core.handle({
      cmd: 'skills.create',
      body: md('run tests', 'Run pnpm test', 'kind: tool\n'),
      scope: 'global',
      target: '',
    });
    const db = core['requireDb']();
    expect(resolveSkills(db, dir, ctx()).context?.skills[0]?.state).toBe('text-only');
    expect(resolveSkills(db, dir, ctx({ tools: true })).context?.skills[0]?.state).toBe('applied');
  });

  it('reaches the model as system instructions and is kept with the answer', async () => {
    const { core, add, send, systems, events } = setup();
    add('style', 'Answer briefly.');
    await send();
    expect(systems[0]).toContain('Answer briefly.');
    expect(events.find((e) => e.type === 'context')).toMatchObject({
      context: { system: 'field', skills: [{ name: 'style', state: 'applied' }] },
    });
    const turn = core.handle({ cmd: 'conversations.get', id: CONV }).turns[1];
    expect(turn?.context?.skills[0]?.name).toBe('style');
  });

  it('sends nothing extra when no skill applies', async () => {
    const { send, systems, events } = setup();
    await send();
    expect(systems[0]).toBeUndefined();
    expect(events.some((e) => e.type === 'context')).toBe(false);
  });
});

describe('stored skills', () => {
  it('keep every version, and restoring an old one saves it again as the newest', () => {
    const { core, add } = setup();
    const s = add('style', 'one');
    core.handle({ cmd: 'skills.update', id: s.id, body: md('style', 'two') });
    // Saving the same text again makes no new version.
    core.handle({ cmd: 'skills.update', id: s.id, body: md('style', 'two') });
    const restored = core.handle({ cmd: 'skills.restore', id: s.id, version: 1 });
    expect(restored.version).toBe(3);
    const detail = core.handle({ cmd: 'skills.get', id: s.id });
    expect(detail.versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(detail.body).toContain('one');
    expect(core.handle({ cmd: 'skills.version', id: s.id, version: 2 })).toContain('two');
  });

  it('refuses an unusable SKILL.md, a name used twice in one place, and a missing target', () => {
    const { core, add } = setup();
    add('style', 'x');
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as CoreError).code;
      }
      return 'ok';
    };
    expect(
      code(() =>
        core.handle({ cmd: 'skills.create', body: 'no frontmatter', scope: 'global', target: '' }),
      ),
    ).toBe('bad-skill');
    expect(code(() => add('Style', 'y'))).toBe('duplicate');
    expect(code(() => add('style', 'y', 'account', ACCOUNT))).toBe('ok');
    expect(code(() => add('x', 'y', 'project', '50000000-0000-4000-8000-000000000001'))).toBe(
      'not-found',
    );
    expect(code(() => add('x', 'y', 'global', 'something'))).toBe('failed');
  });

  it('go with the conversation they belong to', async () => {
    const { core, add, send } = setup();
    await send();
    add('here', 'only here', 'conversation', CONV);
    expect(core.handle({ cmd: 'skills.list' })[0]?.targetName).toBe('hello');
    core.handle({ cmd: 'conversations.trash', id: CONV });
    core.handle({ cmd: 'conversations.delete', id: CONV });
    expect(core.handle({ cmd: 'skills.list' })).toEqual([]);
  });

  it('export as a SKILL.md file', () => {
    const { core, add } = setup();
    const s = add('Web guide', 'x');
    expect(core.handle({ cmd: 'skills.export', id: s.id })).toEqual({
      filename: 'web-guide.SKILL.md',
      content: md('Web guide', 'x'),
    });
  });
});

describe('installing skills', () => {
  it('previews every SKILL.md of a zip and installs one with its files', async () => {
    const { core, dir } = setup();
    const zip = join(temp(), 'skills.zip');
    writeFileSync(
      zip,
      zipSync({
        'repo-main/a/SKILL.md': strToU8(md('alpha', 'A')),
        'repo-main/a/scripts/run.py': strToU8('print(1)'),
        'repo-main/b/SKILL.md': strToU8('broken'),
      }),
    );
    const preview = await core.handle({
      cmd: 'skills.preview',
      source: { kind: 'path', path: zip },
    });
    expect(preview.source).toBe('zip');
    expect(preview.candidates).toMatchObject([
      {
        dir: 'a',
        name: 'alpha',
        files: ['scripts/run.py'],
        scripts: ['scripts/run.py'],
        problem: null,
      },
      { dir: 'b', problem: 'no-frontmatter' },
    ]);
    const skill = core.handle({
      cmd: 'skills.install',
      id: preview.id,
      index: 0,
      scope: 'global',
      target: '',
      enabled: false,
    });
    expect(skill).toMatchObject({ name: 'alpha', enabled: false, scripts: 1, source: 'zip' });
    expect(readFileSync(join(dir, 'skills', skill.id, 'scripts', 'run.py'), 'utf8')).toBe(
      'print(1)',
    );
    expect(() =>
      core.handle({
        cmd: 'skills.install',
        id: preview.id,
        index: 1,
        scope: 'global',
        target: '',
        enabled: true,
      }),
    ).toThrow('bad-skill');
  });

  it('refuses a zip whose paths leave the folder (zip slip)', () => {
    for (const name of ['../evil.txt', 'a/../../evil.txt', 'C:/Windows/evil.txt', '/etc/evil'])
      expect(() => readZip(zipSync({ 'SKILL.md': strToU8('x'), [name]: strToU8('x') }))).toThrow(
        'outside',
      );
    expect(safeRelative('a\\b/./c.md')).toBe('a/b/c.md');
    expect(safeRelative('a/CON.')).toBeNull();
  });

  it('refuses a zip that unpacks past the size limit', () => {
    const big = new Uint8Array(MAX_SOURCE_BYTES + 1);
    expect(() => readZip(zipSync({ 'SKILL.md': big }, { level: 9 }))).toThrow('too-big');
  });

  it('reads a folder without following links out of it', () => {
    const folder = temp();
    writeFileSync(join(folder, 'SKILL.md'), md('f', 'x'));
    const outside = temp();
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    try {
      symlinkSync(outside, join(folder, 'link'), 'junction');
    } catch {
      // No permission to make links here: nothing to check.
    }
    expect([...readFolder(folder).keys()]).toEqual(['SKILL.md']);
  });

  it('downloads GitHub repositories from codeload only, capped, without redirects', async () => {
    expect(githubSource('https://github.com/anthropics/skills')).toEqual({
      download: 'https://codeload.github.com/anthropics/skills/zip/HEAD',
      folder: '',
    });
    expect(githubSource('https://github.com/o/r.git/tree/main/skills/pdf/')).toEqual({
      download: 'https://codeload.github.com/o/r/zip/main',
      folder: 'skills/pdf',
    });
    expect(githubSource('https://github.com/o/r/tree/main/../x').folder).toBe('');
    expect(() => githubSource('https://evil.com/o/r')).toThrow('bad-url');
    let init: RequestInit | undefined;
    const huge = async (_: unknown, i?: RequestInit) => {
      init = i;
      return new Response(new Uint8Array(MAX_SOURCE_BYTES + 1));
    };
    await expect(
      download('https://codeload.github.com/o/r/zip/HEAD', huge as typeof fetch),
    ).rejects.toThrow('too-big');
    expect(init?.redirect).toBe('error');
  });

  it('installs nothing without a preview, and a file source becomes one skill', async () => {
    const { core } = setup();
    const file = join(temp(), 'my.md');
    writeFileSync(file, md('one', 'x'));
    expect(() =>
      core.handle({
        cmd: 'skills.install',
        id: '60000000-0000-4000-8000-000000000001',
        index: 0,
        scope: 'global',
        target: '',
        enabled: true,
      }),
    ).toThrow('not-found');
    const preview = await core.handle({
      cmd: 'skills.preview',
      source: { kind: 'path', path: file },
    });
    expect(preview).toMatchObject({
      source: 'file',
      origin: 'my.md',
      candidates: [{ name: 'one' }],
    });
    expect(existsSync(file)).toBe(true);
  });
});
