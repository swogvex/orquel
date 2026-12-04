import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from './core';
import { createAdapters } from './providers/service';

const KEY = 'c'.repeat(64);
const fixture = (name: string) =>
  readFileSync(join(__dirname, '../test-fixtures/imports', name), 'utf8');
const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-import-'));
  dirs.push(dir);
  const core = new Core(dir, KEY, undefined, () => undefined, createAdapters());
  core.start();
  cores.push(core);
  const file = (name: string, bytes: Uint8Array | string) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  return { core, file };
}

describe('import', () => {
  it('reads a ChatGPT export zip, keeps branches and models, and never imports twice', () => {
    const { core, file } = setup();
    const zip = file(
      'chatgpt.zip',
      zipSync({
        'conversations.json': strToU8(fixture('chatgpt-conversations.json')),
        'chat.html': strToU8('<html></html>'),
        'user.json': strToU8('{}'),
      }),
    );
    const preview = core.handle({ cmd: 'import.preview', paths: [zip] });
    expect(preview).toMatchObject({
      sources: ['chatgpt'],
      conversations: 2,
      messages: 6, // system prompts, tool calls and hidden context are left out
      alreadyHere: 0,
    });
    expect(core.handle({ cmd: 'import.run', id: preview.id })).toEqual({ imported: 2, skipped: 0 });
    const list = core.handle({ cmd: 'conversations.list', view: 'active', query: '', limit: 10 });
    const node = list.items.find((c) => c.title === 'Node.js Network Libraries');
    expect(node?.provider).toBe('openai');
    const turns = core.handle({ cmd: 'conversations.get', id: node?.id ?? '' }).turns;
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns[1]?.model).toBe('gpt-4o-mini');
    // Imported text is searchable like the rest.
    expect(
      core.handle({ cmd: 'conversations.list', view: 'active', query: 'insights', limit: 10 })
        .total,
    ).toBeGreaterThan(0);

    // Again: nothing new; the same preview id cannot be run twice.
    const again = core.handle({ cmd: 'import.preview', paths: [zip] });
    expect(again).toMatchObject({ conversations: 0, alreadyHere: 2 });
    expect(core.handle({ cmd: 'import.run', id: again.id })).toEqual({ imported: 0, skipped: 2 });
    expect(() => core.handle({ cmd: 'import.run', id: again.id })).toThrow('not-found');
  });

  it('reads the claude.ai export in parts (conversations-000.zip), with branches and thinking', () => {
    const { core, file } = setup();
    const part = zipSync({ 'conversations.json': strToU8(fixture('claude-conversations.json')) });
    const other = file('light_metadata-000.zip', zipSync({ 'users.json': strToU8('[]') }));
    const paths = [file('conversations-000.zip', part), other];
    const preview = core.handle({ cmd: 'import.preview', paths });
    // The empty conversation is skipped; tool blocks are not messages.
    expect(preview).toMatchObject({ sources: ['claude'], conversations: 2, messages: 8 });
    expect(preview.from).toBe(Date.parse('2025-03-02T10:00:00Z'));
    core.handle({ cmd: 'import.run', id: preview.id });
    const list = core.handle({ cmd: 'conversations.list', view: 'active', query: '', limit: 10 });
    expect(list.items.map((c) => c.title).sort()).toEqual([
      'Receta rápida de ramen', // no name: the first message titles it
      'Índice HNSW o IVF-PQ',
    ]);
    const hnsw = list.items.find((c) => c.title.startsWith('Índice'));
    const turns = core.handle({ cmd: 'conversations.get', id: hnsw?.id ?? '' }).turns;
    // The newest branch is on screen; the edited question has two versions.
    expect(turns.map((t) => t.content)).toEqual([
      '¿HNSW o IVF-PQ para 5 millones de embeddings que cambian a diario?',
      'Usa HNSW si priorizas recall con poca latencia y te cabe el índice en memoria.',
      '¿Y si la RAM sobra?',
      'Entonces HNSW, sin duda.',
    ]);
    expect(turns[1]?.reasoning).toBe('Compare recall, memory and update cost.');
    expect(turns[2]?.branches).toHaveLength(2);
    expect(turns[1]?.provider).toBe('anthropic');
  });

  it('handles an export with hundreds of thousands of conversations', () => {
    const { core, file } = setup();
    const many = Array.from({ length: 150_000 }, (_, i) => ({
      uuid: `c-${i}`,
      name: `n${i}`,
      created_at: '2025-01-01T00:00:00Z',
      chat_messages: [{ uuid: `m-${i}`, sender: 'human', text: 'hi' }],
    }));
    const preview = core.handle({
      cmd: 'import.preview',
      paths: [file('conversations.json', JSON.stringify(many))],
    });
    expect(preview).toMatchObject({ conversations: 150_000, messages: 150_000 });
  }, 60_000);

  it('opens a zip that holds the other zips, and refuses what is not an export', () => {
    const { core, file } = setup();
    const inner = zipSync({ 'conversations.json': strToU8(fixture('claude-conversations.json')) });
    const outer = file('export.zip', zipSync({ 'conversations-000.zip': inner }));
    expect(core.handle({ cmd: 'import.preview', paths: [outer] }).conversations).toBe(2);
    const notExport = file('photos.zip', zipSync({ 'a.jpg': new Uint8Array([1, 2, 3]) }));
    expect(() => core.handle({ cmd: 'import.preview', paths: [notExport] })).toThrow('bad-export');
    const broken = file('broken.zip', new Uint8Array([80, 75, 3, 4, 9, 9, 9]));
    expect(() => core.handle({ cmd: 'import.preview', paths: [broken] })).toThrow('bad-export');
    const other = file('conversations.json', '[{"something": 1}]');
    expect(() => core.handle({ cmd: 'import.preview', paths: [other] })).toThrow('bad-export');
  });
});
