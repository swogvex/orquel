import type { ChatEvent, ToolStep } from '@orquel/ipc-contract';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from '../core';
import { createAdapters } from '../providers/service';
import type { LoopMessage, SendRequest, ToolCall } from '../providers/types';
import { unknownModel } from '../providers/types';

const KEY = 'e'.repeat(64);
const ACCOUNT = '00000000-0000-4000-8000-0000000000a1';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * A core with a local model that calls `script` tools in order (one call per round), then answers
 * with the results it read. `tools` reports whether the model reports tool use.
 */
function setup(script: Omit<ToolCall, 'id'>[], tools: 'supported' | 'unknown' = 'supported') {
  const data = mkdtempSync(join(tmpdir(), 'orquel-tools-'));
  const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
  dirs.push(data, work);
  const folder = join(work, 'site');
  mkdirSync(folder);
  const events: ChatEvent[] = [];
  const requests: SendRequest[] = [];
  const trashed: string[] = [];
  const changed: string[] = [];
  const adapters = createAdapters(async () => new Response(null, { status: 500 }));
  adapters.ollama = {
    listModels: async () => ({ models: [], limits: null }),
    async *send(req) {
      requests.push(req);
      const results = req.messages.filter(
        (m): m is Extract<LoopMessage, { role: 'result' }> => m.role === 'result',
      );
      const next = script[results.length];
      if (req.tools && next) {
        const call = { ...next, id: `c${results.length}` };
        yield { type: 'text', delta: `step ${results.length}` };
        yield { type: 'calls', raw: { mine: results.length }, calls: [call] };
        yield { type: 'done', stopReason: 'tool_use' };
        return;
      }
      yield { type: 'text', delta: `read: ${results.map((r) => r.content).join(' | ')}` };
      yield { type: 'done', stopReason: 'end' };
    },
  };
  const core = new Core(
    data,
    KEY,
    undefined,
    (e) => events.push(e),
    adapters,
    (what) => changed.push(what),
    async (abs) => {
      trashed.push(abs);
      rmSync(abs);
    },
  );
  cores.push(core);
  core.start();
  core.handle({
    cmd: 'accounts.add',
    id: ACCOUNT,
    provider: 'ollama',
    alias: 'local',
    keyHint: null,
    preferred: true,
    baseUrl: null,
  });
  core['requireDb']()
    .prepare('INSERT INTO models_cache (account_id, fetched_at, models) VALUES (?, ?, ?)')
    .run(ACCOUNT, Date.now(), JSON.stringify([{ ...unknownModel('qwen3:14b'), tools }]));
  const project = core.handle({ cmd: 'projects.add', path: folder });
  let n = 0;
  let projectId: string | undefined;
  const steps = (streamId: string) =>
    events.flatMap((e) => (e.streamId === streamId && e.type === 'tool' ? [e.step] : []));
  const ended = (streamId: string) =>
    events.some((e) => e.streamId === streamId && e.type === 'done');
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    if (!ok()) throw new Error('timed out');
  };
  /** Sends one message; `answer` replies to each approval as it comes. */
  const send = async (
    text: string,
    answer: (step: ToolStep) => 'once' | 'always' | 'deny' | 'cancel' = () => 'once',
  ) => {
    const streamId = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    core.handle({
      cmd: 'chat.send',
      streamId,
      conversationId: CONV,
      accountId: ACCOUNT,
      key: null,
      model: 'qwen3:14b',
      modelName: 'qwen3:14b',
      effort: null,
      text,
      ...(projectId ? { projectId } : {}),
    });
    const answered = new Set<string>();
    await until(() => {
      for (const step of steps(streamId))
        if (step.state === 'asking' && step.approvalId && !answered.has(step.approvalId)) {
          answered.add(step.approvalId);
          const a = answer(step);
          if (a === 'cancel') core.handle({ cmd: 'chat.cancel', streamId });
          else core.handle({ cmd: 'approvals.answer', id: step.approvalId, answer: a });
        }
      return ended(streamId);
    });
    const answer_ = core.handle({ cmd: 'conversations.get', id: CONV }).turns.at(-1);
    return {
      steps: steps(streamId),
      text: answer_?.content ?? '',
      state: answer_?.state,
      stored: answer_?.steps ?? [],
      id: answer_?.id ?? '',
      undoable: answer_?.undoable,
    };
  };
  /** The next message carries the project: a new chat's first one, or a later switch. */
  const inProject = () => {
    projectId = project.id;
  };
  return { core, folder, project, requests, trashed, changed, send, inProject };
}

describe('file tools in a chat', () => {
  it('are only offered in a project, to a model that reports tool use', async () => {
    const { send, requests, inProject } = setup([{ name: 'list_files', args: { path: '' } }]);
    await send('hola');
    expect(requests.at(-1)?.tools).toBeUndefined();
    inProject();
    await send('again');
    expect(requests.at(-1)?.tools?.map((t) => t.name)).toEqual([
      'list_files',
      'read_file',
      'write_file',
      'delete_file',
      'run_command',
    ]);

    const other = setup([{ name: 'list_files', args: { path: '' } }], 'unknown');
    other.inProject();
    await other.send('hola');
    expect(other.requests.at(-1)?.tools).toBeUndefined();
  });

  it('reads freely, asks before writing, and replays the model turn with each result', async () => {
    const { send, folder, requests, inProject } = setup([
      { name: 'read_file', args: { path: 'notes.txt' } },
      { name: 'write_file', args: { path: 'src/new.txt', content: 'creado' } },
    ]);
    writeFileSync(join(folder, 'notes.txt'), 'hola');
    inProject();
    const asked: ToolStep[] = [];
    const out = await send('edit', (s) => (asked.push(s), 'once'));
    expect(out.steps.map((s) => `${s.tool}:${s.state}`)).toEqual([
      'read_file:running',
      'read_file:done',
      'write_file:asking',
      'write_file:running',
      'write_file:done',
    ]);
    expect(asked[0]).toMatchObject({ path: 'src/new.txt', preview: 'creado', rule: 'mode' });
    expect(readFileSync(join(folder, 'src/new.txt'), 'utf8')).toBe('creado');
    // What the model did stays with the answer, each call in its last state.
    expect(out.stored.map((st) => `${st.tool}:${st.state}`)).toEqual([
      'read_file:done',
      'write_file:done',
    ]);
    expect(out.text).toBe('step 0\n\nstep 1\n\nread: hola | written');
    // The model's own turn is replayed as it sent it, before each result.
    expect(requests.at(-1)?.messages.slice(-4)).toEqual([
      {
        role: 'calls',
        raw: { mine: 0 },
        calls: [{ id: 'c0', name: 'read_file', args: { path: 'notes.txt' } }],
      },
      {
        role: 'result',
        call: { id: 'c0', name: 'read_file', args: { path: 'notes.txt' } },
        content: 'hola',
      },
      expect.objectContaining({ role: 'calls' }),
      expect.objectContaining({ role: 'result', content: 'written' }),
    ]);
  });

  it('tells the model when the user says no, a rule blocks it, or the path leaves the project', async () => {
    const { core, send, folder, project, inProject } = setup([
      { name: 'write_file', args: { path: 'a.txt', content: 'x' } },
      { name: 'read_file', args: { path: '../secret.txt' } },
      { name: 'delete_file', args: { path: 'keep.txt' } },
      { name: 'nope', args: {} },
    ]);
    writeFileSync(join(folder, 'keep.txt'), 'x');
    inProject();
    core.handle({
      cmd: 'permissions.set',
      input: { scope: { kind: 'project', id: project.id }, category: 'delete', value: 'blocked' },
    });
    const out = await send('try', () => 'deny');
    expect(out.text).toContain(
      'read: refused: the user said no | refused: that path is outside the project | refused: a permission rule blocks this | error: unknown tool',
    );
    expect(existsSync(join(folder, 'a.txt'))).toBe(false);
    expect(existsSync(join(folder, 'keep.txt'))).toBe(true);
  });

  it('after reading a file, deleting asks even where it would not, and goes to the recycle bin', async () => {
    const { send, folder, trashed, inProject } = setup([
      { name: 'read_file', args: { path: 'old.txt' } },
      { name: 'delete_file', args: { path: 'old.txt' } },
    ]);
    writeFileSync(join(folder, 'old.txt'), 'bye');
    inProject();
    const out = await send('clean');
    const asking = out.steps.find((s) => s.state === 'asking');
    expect(asking).toMatchObject({ tool: 'delete_file', category: 'delete' });
    expect(trashed).toEqual([join(folder, 'old.txt')]);
  });

  it('stopping while it waits for a yes expires the approval and stops the answer', async () => {
    const { core, send, folder, inProject } = setup([
      { name: 'write_file', args: { path: 'a.txt', content: 'x' } },
    ]);
    inProject();
    const out = await send('go', () => 'cancel');
    expect(out.state).toBe('cancelled');
    expect(existsSync(join(folder, 'a.txt'))).toBe(false);
    expect(core.approvals.list()[0]?.state).toBe('expired');
  });

  it('lists approvals and agent actions, and undoes what one answer changed', async () => {
    const { core, send, folder, trashed, changed, inProject } = setup([
      { name: 'write_file', args: { path: 'notes.txt', content: 'new' } },
      { name: 'write_file', args: { path: 'made.txt', content: 'x' } },
    ]);
    writeFileSync(join(folder, 'notes.txt'), 'old');
    inProject();
    const out = await send('edit');
    // The inbox hears when something waits and when it is answered.
    expect(changed.filter((c) => c === 'approvals').length).toBeGreaterThanOrEqual(4);
    expect(core.handle({ cmd: 'approvals.list' }).map((a) => a.state)).toEqual([
      'allowed',
      'allowed',
    ]);
    const all = { provider: null, action: null, decision: null, since: null };
    expect(core.handle({ cmd: 'activity.list', query: all }).map((r) => r.resource)).toEqual([
      'made.txt',
      'notes.txt',
    ]);
    const writes = { ...all, action: 'write_file' as const, decision: 'allowed' as const };
    expect(core.handle({ cmd: 'activity.list', query: writes })).toHaveLength(2);
    expect(core.handle({ cmd: 'activity.list', query: { ...all, decision: 'denied' } })).toEqual(
      [],
    );
    expect(
      core.handle({ cmd: 'activity.list', query: { ...all, since: Date.now() + 1000 } }),
    ).toEqual([]);

    expect(out.undoable).toBe(true);
    expect(await core.handle({ cmd: 'runs.undo', id: out.id })).toEqual({
      restored: 1,
      removed: 1,
    });
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('old');
    expect(trashed).toEqual([join(folder, 'made.txt')]);
    expect(core.handle({ cmd: 'conversations.get', id: CONV }).turns.at(-1)?.undoable).toBe(false);
  });

  it('runs listed commands at once, asks for others, refuses blocked ones and the network', async () => {
    const { core, send, folder, inProject } = setup([
      { name: 'run_command', args: { command: 'node', args: ['--version'] } },
      { name: 'run_command', args: { command: 'node', args: ['hi.js', 'a & b'] } },
      { name: 'run_command', args: { command: 'cmd', args: ['/c', 'dir'] } },
      { name: 'run_command', args: { command: 'curl', args: ['https://example.com'] } },
      { name: 'run_command', args: { command: 'node', args: ['-e', '1'] } },
      { name: 'run_command', args: { command: 'C:/x/evil.exe', args: [] } },
    ]);
    writeFileSync(join(folder, 'hi.js'), 'console.log("hi", process.argv[2])');
    inProject();
    const asked: ToolStep[] = [];
    const out = await send('run', (s) => {
      asked.push(s);
      return s.command === 'node -e 1' ? 'deny' : s.canAlways ? 'always' : 'once';
    });
    expect(out.stored.map((s) => `${s.command}:${s.state}`)).toEqual([
      'node --version:done',
      'node hi.js "a & b":done',
      'cmd /c dir:refused',
      'curl https://example.com:refused',
      'node -e 1:refused',
      'C:/x/evil.exe:failed',
    ]);
    expect(out.stored[1]).toMatchObject({ exitCode: 0, output: 'hi a & b\n', category: 'execute' });
    // Only the unlisted command and the inline code asked; inline code is never offered "always".
    expect(asked.map((s) => [s.command, s.canAlways])).toEqual([
      ['node hi.js "a & b"', false],
      ['node -e 1', false],
    ]);
    expect(out.text).toContain('exit code: 0');
    expect(core.handle({ cmd: 'allowlist.list' })).not.toContain('node hi.js');
  });

  it('"always" adds a command to the list; after a write, listed commands ask', async () => {
    const { core, send, inProject } = setup([
      { name: 'run_command', args: { command: 'node', args: ['--help'] } },
      { name: 'write_file', args: { path: 'a.txt', content: 'x' } },
      { name: 'run_command', args: { command: 'node', args: ['--version'] } },
    ]);
    inProject();
    const asked: string[] = [];
    await send('go', (s) => (asked.push(s.command ?? s.path), 'always'));
    expect(asked).toEqual(['node --help', 'a.txt', 'node --version']);
    expect(core.handle({ cmd: 'allowlist.list' })).toContain('node --help');
    expect(core.handle({ cmd: 'allowlist.remove', entry: 'node --help' })).not.toContain(
      'node --help',
    );
    expect(() => core.handle({ cmd: 'allowlist.add', entry: 'npm install' })).toThrow();
  });
});
