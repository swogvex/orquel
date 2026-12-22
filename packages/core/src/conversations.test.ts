import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEvent, ChatMessage } from '@orquel/ipc-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { titleFrom } from '@orquel/ipc-contract';
import { DRAFT_DAYS, TRASH_DAYS } from './conversations';
import { fileNameFor } from './export';
import { Core } from './core';
import { createAdapters } from './providers/service';
import { ProviderError } from './providers/types';

const KEY = 'b'.repeat(64);
const ACCOUNT = '20000000-0000-4000-8000-000000000001';
const conv = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const stream = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 24 * 60 * 60 * 1000;

const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A core with one local account whose model answers `reply(history)`, or fails with `fail`. */
function setup(reply: (history: ChatMessage[]) => string[] = () => ['ok']) {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-conv-'));
  dirs.push(dir);
  const events: ChatEvent[] = [];
  const seen: ChatMessage[][] = [];
  const adapters = createAdapters(async () => new Response(null, { status: 500 }));
  adapters.ollama = {
    listModels: async () => ({ models: [], limits: null }),
    async *send({ messages }) {
      // No project here, so no tools: only plain messages.
      const plain = messages as ChatMessage[];
      seen.push(plain);
      const parts = reply(plain);
      if (parts[0] === 'FAIL') throw ProviderError.of('network');
      for (const delta of parts) yield { type: 'text', delta };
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
  let n = 0;
  const send = async (conversationId: string, text: string | null, editOf?: string) => {
    const streamId = stream(++n);
    core.handle({
      cmd: 'chat.send',
      streamId,
      conversationId,
      accountId: ACCOUNT,
      key: null,
      model: 'qwen3:14b',
      modelName: 'qwen3:14b',
      effort: 'high',
      text,
      editOf: editOf ?? null,
    });
    for (let i = 0; i < 200; i++) {
      if (events.some((e) => e.streamId === streamId && e.type === 'done')) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('stream did not finish');
  };
  const list = (view: 'active' | 'archived' | 'trash' = 'active', query = '') =>
    core.handle({ cmd: 'conversations.list', view, query, limit: 100 });
  return { core, dir, send, list, seen };
}

describe('conversations', () => {
  it('are created by the first message and keep the history the model sees', async () => {
    const { core, send, seen } = setup((h) => [`echo ${h.length}`]);
    await send(conv(1), 'first question\nwith a second line');
    await send(conv(1), 'second question');
    expect(seen.at(-1)).toEqual([
      { role: 'user', content: 'first question\nwith a second line' },
      { role: 'assistant', content: 'echo 1' },
      { role: 'user', content: 'second question' },
    ]);
    const detail = core.handle({ cmd: 'conversations.get', id: conv(1) });
    expect(detail.title).toBe('first question');
    expect(detail.provider).toBe('ollama');
    expect(detail.choice).toEqual({
      accountId: ACCOUNT,
      model: 'qwen3:14b',
      modelName: 'qwen3:14b',
      effort: 'high',
    });
    expect(detail.turns.map((t) => [t.role, t.content, t.state])).toEqual([
      ['user', 'first question\nwith a second line', 'done'],
      ['assistant', 'echo 1', 'done'],
      ['user', 'second question', 'done'],
      ['assistant', 'echo 3', 'done'],
    ]);
  });

  it('keeps a failed answer with its cause, leaves it out of the history and retries it', async () => {
    let fail = true;
    const { core, send, seen } = setup(() => (fail ? ['FAIL'] : ['fine']));
    await send(conv(1), 'hello');
    const failed = core.handle({ cmd: 'conversations.get', id: conv(1) }).turns.at(-1);
    expect(failed).toMatchObject({ state: 'error', error: { kind: 'network' } });
    fail = false;
    await send(conv(1), null);
    expect(seen.at(-1)).toEqual([{ role: 'user', content: 'hello' }]);
    const turns = core.handle({ cmd: 'conversations.get', id: conv(1) }).turns;
    expect(turns.map((t) => [t.role, t.content, t.state])).toEqual([
      ['user', 'hello', 'done'],
      ['assistant', 'fine', 'done'],
    ]);
  });

  it('searches titles and messages, pinned first, and moves through archive and trash', async () => {
    const { core, send, list } = setup(() => ['la acción terminó']);
    await send(conv(1), 'alpha');
    await send(conv(2), 'beta');
    await send(conv(3), 'gamma 100%_done');
    core.handle({ cmd: 'conversations.update', id: conv(1), pinned: true });
    expect(list().items.map((c) => c.id)).toEqual([conv(1), conv(3), conv(2)]);

    // Diacritics folded in messages; % and _ in titles are matched literally.
    expect(list('active', 'accion').total).toBe(3);
    expect(list('active', 'accion').items[0]?.snippet).toContain('[acción]');
    expect(list('active', '100%_').items.map((c) => c.id)).toEqual([conv(3)]);
    expect(list('active', '0%x').total).toBe(0);

    core.handle({ cmd: 'conversations.update', id: conv(2), archived: true, title: 'renamed' });
    expect(list().items.map((c) => c.id)).toEqual([conv(1), conv(3)]);
    expect(list('archived').items).toMatchObject([{ id: conv(2), title: 'renamed' }]);

    core.handle({ cmd: 'conversations.trash', id: conv(3) });
    expect(list('trash').items.map((c) => c.id)).toEqual([conv(3)]);
    expect(list('active', 'nothing matches').counts).toEqual({ active: 1, archived: 1, trash: 1 });
    // Nothing can be sent to a conversation in the trash.
    expect(() =>
      core.handle({
        cmd: 'chat.send',
        streamId: stream(99),
        conversationId: conv(3),
        accountId: ACCOUNT,
        key: null,
        model: 'm',
        modelName: 'm',
        effort: null,
        text: 'x',
      }),
    ).toThrow('not-found');
    core.handle({ cmd: 'conversations.restore', id: conv(3) });
    expect(list().total).toBe(2);
    // Deleting for good only works from the trash.
    expect(() => core.handle({ cmd: 'conversations.delete', id: conv(1) })).toThrow('not-found');
    core.handle({ cmd: 'conversations.trash', id: conv(1) });
    core.handle({ cmd: 'conversations.delete', id: conv(1) });
    expect(() => core.handle({ cmd: 'conversations.get', id: conv(1) })).toThrow('not-found');
  });

  it('empties old trash and marks an answer cut by a crash as stopped at the next start', async () => {
    const { core, dir, send } = setup();
    await send(conv(1), 'old');
    await send(conv(2), 'recent');
    core.handle({ cmd: 'conversations.trash', id: conv(1) });
    core.handle({ cmd: 'conversations.trash', id: conv(2) });
    core.close();

    // Reopen the file to fake an old trash date and an answer left half written.
    const { openDb } = await import('./storage/db');
    const db = openDb(join(dir, 'orquel.db'), KEY);
    db.prepare('UPDATE conversations SET trashed_at = ? WHERE id = ?').run(
      Date.now() - (TRASH_DAYS + 1) * DAY,
      conv(1),
    );
    db.prepare("UPDATE messages SET state = 'streaming' WHERE role = 'assistant'").run();
    db.close();

    const again = new Core(dir, KEY, undefined, () => undefined, createAdapters());
    again.start();
    expect(() => again.handle({ cmd: 'conversations.get', id: conv(1) })).toThrow('not-found');
    expect(again.handle({ cmd: 'conversations.get', id: conv(2) }).turns.at(-1)?.state).toBe(
      'cancelled',
    );
    again.close();
  });

  it('keeps drafts in the database, replaces them, deletes empty ones and drops old ones', async () => {
    const { core, dir } = setup();
    const key = conv(7);
    expect(core.handle({ cmd: 'drafts.get', key })).toBeNull();
    core.handle({ cmd: 'drafts.save', key, text: 'half' });
    core.handle({ cmd: 'drafts.save', key, text: 'half written' });
    expect(core.handle({ cmd: 'drafts.get', key })).toBe('half written');
    core.handle({ cmd: 'drafts.save', key, text: '' });
    expect(core.handle({ cmd: 'drafts.get', key })).toBeNull();
    core.handle({ cmd: 'drafts.save', key, text: 'old' });
    core.close();
    const { openDb } = await import('./storage/db');
    const db = openDb(join(dir, 'orquel.db'), KEY);
    db.prepare('UPDATE drafts SET updated_at = ?').run(Date.now() - (DRAFT_DAYS + 1) * DAY);
    db.close();
    const again = new Core(dir, KEY, undefined, () => undefined, createAdapters());
    again.start();
    expect(again.handle({ cmd: 'drafts.get', key })).toBeNull();
    again.close();
  });

  it('editing a past message makes a branch; switching shows the newest end of each', async () => {
    const { core, send, seen } = setup((h) => [`echo ${h.at(-1)?.content}`]);
    await send(conv(1), 'one');
    await send(conv(1), 'two');
    await send(conv(1), 'three');
    const get = () => core.handle({ cmd: 'conversations.get', id: conv(1) });
    const two = get().turns[2];
    expect(two?.content).toBe('two');
    expect(two?.branches).toEqual([]);

    // Edit "two": the model sees the branch only, not the old "two"/"three".
    await send(conv(1), 'TWO', two?.id);
    expect(seen.at(-1)).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'echo one' },
      { role: 'user', content: 'TWO' },
    ]);
    let turns = get().turns;
    expect(turns.map((t) => t.content)).toEqual(['one', 'echo one', 'TWO', 'echo TWO']);
    expect(turns[2]?.branches).toHaveLength(2);
    expect(turns[2]?.branches[0]).toBe(two?.id);

    // Back to the first version: it continues where it ended ("three").
    core.handle({ cmd: 'conversations.branch', id: conv(1), messageId: two?.id ?? '' });
    turns = get().turns;
    expect(turns.map((t) => t.content)).toEqual([
      'one',
      'echo one',
      'two',
      'echo two',
      'three',
      'echo three',
    ]);
    // A new message continues the branch on screen.
    await send(conv(1), 'four');
    expect(seen.at(-1)?.map((m) => m.content)).toEqual([
      'one',
      'echo one',
      'two',
      'echo two',
      'three',
      'echo three',
      'four',
    ]);
    expect(() =>
      core.handle({ cmd: 'conversations.branch', id: conv(1), messageId: conv(99) }),
    ).toThrow('not-found');
  });

  it('exports the branch on screen as markdown and html, and every branch as json', async () => {
    const { core, send } = setup(() => ['<b>bold</b> & "quotes"']);
    await send(conv(1), 'CON');
    const first = core.handle({ cmd: 'conversations.get', id: conv(1) }).turns[0];
    await send(conv(1), 'edited', first?.id);
    const md = core.handle({ cmd: 'conversations.export', id: conv(1), format: 'markdown' });
    expect(md.filename).toBe('CON_.md'); // a reserved Windows name gets a suffix
    expect(md.content).toContain('**you**\n\nedited');
    expect(md.content).not.toContain('\n\nCON\n');
    const html = core.handle({ cmd: 'conversations.export', id: conv(1), format: 'html' });
    expect(html.content).toContain('&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quotes&quot;');
    expect(html.content).not.toMatch(/<script|<b>|src=|href=/i);
    expect(html.content).toContain('<html lang="en">');
    // Main sends the words in the app language; the page says which language it is.
    const labels = {
      lang: 'es' as const,
      you: 'tú',
      model: 'modelo',
      empty: '(vacío)',
      stopped: 'detenida',
      cutShort: 'cortada',
      failed: 'falló',
    };
    const es = core.handle({ cmd: 'conversations.export', id: conv(1), format: 'html', labels });
    expect(es.content).toContain('<html lang="es">');
    expect(es.content).toContain('<p class="who">tú</p>');
    expect(
      core.handle({ cmd: 'conversations.export', id: conv(1), format: 'markdown', labels }).content,
    ).toContain('**tú**\n\nedited');
    const json = JSON.parse(
      core.handle({ cmd: 'conversations.export', id: conv(1), format: 'json' }).content,
    ) as { messages: { parentId: string | null; content: string }[] };
    expect(json.messages.map((m) => m.content)).toEqual([
      'CON',
      '<b>bold</b> & "quotes"',
      'edited',
      '<b>bold</b> & "quotes"',
    ]);
    expect(json.messages[2]?.parentId).toBeNull();
    expect(fileNameFor('a/b: c?*  ', 'json')).toBe('a b c.json');
    expect(fileNameFor('...', 'html')).toBe('conversation.html');
  });

  it('compare saves nothing until an answer is kept, into the conversation it came from', async () => {
    const { core, send, seen } = setup((h) => [`echo ${h.at(-1)?.content}`]);
    await send(conv(1), 'context');
    const compare = (streamId: string, conversationId: string | null) =>
      core.handle({
        cmd: 'chat.compare',
        streamId,
        conversationId,
        accountId: ACCOUNT,
        key: null,
        model: 'qwen3:14b',
        modelName: 'qwen3:14b',
        effort: null,
        text: 'which?',
        round: streamId,
        blind: false,
      });
    compare(stream(50), conv(1));
    await new Promise((r) => setTimeout(r, 100));
    // The model saw the conversation's branch, and nothing was added to it.
    expect(seen.at(-1)?.map((m) => m.content)).toEqual(['context', 'echo context', 'which?']);
    expect(core.handle({ cmd: 'conversations.get', id: conv(1) }).turns).toHaveLength(2);
    core.handle({ cmd: 'conversations.keep', streamId: stream(50), conversationId: conv(1) });
    const turns = core.handle({ cmd: 'conversations.get', id: conv(1) }).turns;
    expect(turns.map((t) => t.content)).toEqual([
      'context',
      'echo context',
      'which?',
      'echo which?',
    ]);
    // Kept once only; an unknown stream cannot be kept.
    expect(() =>
      core.handle({ cmd: 'conversations.keep', streamId: stream(50), conversationId: conv(1) }),
    ).toThrow('not-found');
    // From nothing: keeping creates the conversation, titled by the question.
    compare(stream(51), null);
    await new Promise((r) => setTimeout(r, 100));
    core.handle({ cmd: 'conversations.keep', streamId: stream(51), conversationId: conv(2) });
    expect(core.handle({ cmd: 'conversations.get', id: conv(2) })).toMatchObject({
      title: 'which?',
      choice: { model: 'qwen3:14b' },
    });
  });

  it('the arena counts kept answers against the models they were compared with', async () => {
    const { core } = setup();
    let n = 60;
    const round = async (blind: boolean, keepModel: string, models: string[]) => {
      const id = stream(++n);
      const streams = models.map((model) => ({ model, streamId: stream(++n) }));
      for (const s of streams)
        core.handle({
          cmd: 'chat.compare',
          streamId: s.streamId,
          conversationId: null,
          accountId: ACCOUNT,
          key: null,
          model: s.model,
          modelName: s.model.toUpperCase(),
          effort: null,
          text: 'q',
          round: id,
          blind,
        });
      await new Promise((r) => setTimeout(r, 100));
      const kept = streams.find((s) => s.model === keepModel)?.streamId ?? '';
      core.handle({ cmd: 'conversations.keep', streamId: kept, conversationId: conv(++n) });
    };
    await round(false, 'a', ['a', 'b']);
    await round(true, 'b', ['a', 'b', 'c']);
    await round(false, 'a', ['a']); // one model: not a comparison, not counted
    const all = core.handle({ cmd: 'arena.stats', blindOnly: false });
    expect(all).toMatchObject({ choices: 2, blind: 1 });
    expect(all.rows.map((r) => [r.name, r.picked, r.compared])).toEqual([
      ['A', 1, 2],
      ['B', 1, 2],
      ['C', 0, 1],
    ]);
    const blind = core.handle({ cmd: 'arena.stats', blindOnly: true });
    expect(blind.rows.map((r) => [r.name, r.picked, r.compared])).toEqual([
      ['B', 1, 1],
      ['A', 0, 1],
      ['C', 0, 1],
    ]);
    core.handle({ cmd: 'arena.clear' });
    expect(core.handle({ cmd: 'arena.stats', blindOnly: false })).toEqual({
      choices: 0,
      blind: 0,
      rows: [],
    });
  });

  it('titles come from the first line, cut at a word', () => {
    expect(titleFrom('  hola   mundo \nmore')).toBe('hola mundo');
    const long = `${'palabra '.repeat(20)}fin`;
    const title = titleFrom(long);
    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.endsWith('palabra…')).toBe(true);
  });
});
