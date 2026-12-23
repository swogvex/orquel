import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AnswerContext,
  findArtifacts,
  MAX_MEMORY_CHARS,
  MAX_MEMORY_FACT,
  type ChatEvent,
} from '@orquel/ipc-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from './core';
import { createAdapters } from './providers/service';

const KEY = 'd'.repeat(64);
const ACCOUNT = '20000000-0000-4000-8000-000000000001';
const CONV = '30000000-0000-4000-8000-000000000001';

const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A core with one local account; the model's system instructions are recorded per answer. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-memory-'));
  dirs.push(dir);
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
  core.handle({
    cmd: 'accounts.add',
    id: ACCOUNT,
    provider: 'ollama',
    alias: 'local',
    keyHint: null,
    preferred: true,
    baseUrl: null,
  });
  const send = async () => {
    const streamId = crypto.randomUUID();
    core.handle({
      cmd: 'chat.send',
      streamId,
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
      if (events.some((e) => e.streamId === streamId && e.type === 'done')) return streamId;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('stream did not finish');
  };
  /** A project (outside AppData: the temp folder is protected) holding the conversation. */
  const inProject = async () => {
    const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
    dirs.push(work);
    mkdirSync(join(work, 'site'));
    const project = core.handle({ cmd: 'projects.add', path: join(work, 'site') });
    await send(); // the conversation exists after its first message
    core.handle({ cmd: 'conversations.setProject', id: CONV, projectId: project.id });
    return project;
  };
  const contextOf = (streamId: string) =>
    events.find((e) => e.streamId === streamId && e.type === 'context');
  return { core, send, inProject, systems, contextOf };
}

describe('memory facts', () => {
  it('saves, edits and deletes facts, newest first', () => {
    const { core } = setup();
    const a = core.handle({ cmd: 'memory.save', text: '  I write TypeScript  ' });
    expect(a.text).toBe('I write TypeScript');
    core.handle({ cmd: 'memory.save', text: 'I live in Madrid' });
    core.handle({ cmd: 'memory.save', id: a.id, text: 'I write Rust' });
    expect(core.handle({ cmd: 'memory.list' }).facts.map((f) => f.text)).toEqual([
      'I live in Madrid',
      'I write Rust',
    ]);
    core.handle({ cmd: 'memory.delete', id: a.id });
    expect(core.handle({ cmd: 'memory.list' }).facts).toHaveLength(1);
    expect(() => core.handle({ cmd: 'memory.delete', id: a.id })).toThrow('not-found');
  });

  it('refuses past the total size and never trims a fact silently', () => {
    const { core } = setup();
    const long = 'x'.repeat(MAX_MEMORY_FACT);
    const n = Math.floor(MAX_MEMORY_CHARS / MAX_MEMORY_FACT);
    for (let i = 0; i < n; i++) core.handle({ cmd: 'memory.save', text: long });
    expect(() => core.handle({ cmd: 'memory.save', text: long })).toThrow('too-big');
    expect(core.handle({ cmd: 'memory.list' }).facts).toHaveLength(n);
  });
});

describe('memory in a chat', () => {
  it('is not sent outside a project, nor in a project that did not turn it on', async () => {
    const { core, send, inProject, systems, contextOf } = setup();
    core.handle({ cmd: 'memory.save', text: 'I prefer short answers' });
    const outside = await send();
    expect(systems[0]).not.toContain('short answers');
    expect(contextOf(outside)).toBeUndefined();
    await inProject();
    const off = await send();
    expect(systems.at(-1)).not.toContain('short answers');
    expect(contextOf(off)).toBeUndefined();
  });

  it('is sent where the project turned it on, and kept with the answer as it was then', async () => {
    const { core, send, inProject, systems, contextOf } = setup();
    const fact = core.handle({ cmd: 'memory.save', text: 'I prefer short answers' });
    const project = await inProject();
    expect(core.handle({ cmd: 'projects.setMemory', id: project.id, memory: true }).memory).toBe(
      true,
    );
    const on = await send();
    expect(systems.at(-1)).toContain('- I prefer short answers');
    expect(contextOf(on)).toMatchObject({
      context: { skills: [], memory: { state: 'sent', facts: ['I prefer short answers'] } },
    });
    core.handle({ cmd: 'memory.save', id: fact.id, text: 'Changed later' });
    const turns = core.handle({ cmd: 'conversations.get', id: CONV }).turns;
    expect(turns.at(-1)?.context?.memory?.facts).toEqual(['I prefer short answers']);
  });

  it('never reaches an excluded provider; the answer says it was not sent', async () => {
    const { core, send, inProject, systems, contextOf } = setup();
    core.handle({ cmd: 'memory.save', text: 'Secret plan' });
    const project = await inProject();
    core.handle({ cmd: 'projects.setMemory', id: project.id, memory: true });
    expect(core.handle({ cmd: 'memory.setExcluded', provider: 'ollama', excluded: true })).toEqual(
      expect.objectContaining({ excluded: ['ollama'] }),
    );
    const out = await send();
    expect(systems.at(-1) ?? '').not.toContain('Secret plan');
    expect(contextOf(out)).toMatchObject({ context: { memory: { state: 'excluded', facts: [] } } });
    core.handle({ cmd: 'memory.setExcluded', provider: 'ollama', excluded: false });
    await send();
    expect(systems.at(-1)).toContain('Secret plan');
  });

  it('comes after the skills, under the same safety rules, and both show with the answer', async () => {
    const { core, send, inProject, systems, contextOf } = setup();
    core.handle({ cmd: 'memory.save', text: 'I prefer short answers' });
    core.handle({
      cmd: 'skills.create',
      body: '---\nname: style\ndescription: style rules\n---\nAnswer in English.\n',
      scope: 'global',
      target: '',
    });
    const project = await inProject();
    core.handle({ cmd: 'projects.setMemory', id: project.id, memory: true });
    const both = await send();
    const system = systems.at(-1) ?? '';
    const order = [
      'You are chatting with the user in orquel',
      "Orquel's safety rules come first",
      'Answer in English.',
      '## Memory',
    ].map((text) => system.indexOf(text));
    expect(order[0]).toBe(0);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(contextOf(both)).toMatchObject({
      context: { skills: [{ name: 'style', state: 'applied' }], memory: { state: 'sent' } },
    });
  });

  it('reads answers saved before memory existed', () => {
    expect(AnswerContext.parse({ skills: [], system: 'field' }).memory).toBeNull();
  });
});

describe('artifacts', () => {
  it('finds HTML and Markdown fenced blocks with their titles, in order', () => {
    const text = [
      'Here:',
      '```html',
      '<title>Chart</title><p>hi</p>',
      '```',
      '```js',
      'not one',
      '```',
      '~~~md',
      '# Notes',
      '- a',
      '~~~',
      '```markdown',
      '',
      '```',
    ].join('\n');
    expect(findArtifacts(text)).toEqual([
      { kind: 'html', title: 'Chart', source: '<title>Chart</title><p>hi</p>' },
      { kind: 'markdown', title: 'Notes', source: '# Notes\n- a' },
    ]);
  });

  it('serves a saved answer’s artifact by index, and nothing else', async () => {
    const { core, send } = setup();
    await send();
    const answer = core.handle({ cmd: 'conversations.get', id: CONV }).turns[1];
    expect(answer?.role).toBe('assistant');
    const messageId = answer?.id ?? '';
    expect(() => core.handle({ cmd: 'artifact.get', messageId, index: 0 })).toThrow('not-found');
  });
});
