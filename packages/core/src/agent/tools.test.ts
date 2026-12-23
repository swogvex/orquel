import type { ChatEvent, ToolStep } from '@orquel/ipc-contract';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from '../core';
import { createAdapters } from '../providers/service';
import type { LoopMessage, SendRequest, ToolCall } from '../providers/types';
import { ProviderError, unknownModel } from '../providers/types';

const KEY = 'e'.repeat(64);
const ACCOUNT = '00000000-0000-4000-8000-0000000000a1';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const dirs: string[] = [];
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * A core with a local model that calls `script` tools in order (one call per round), then answers
 * with the results it read. `tools` reports whether the model reports tool use.
 */
function setup(
  script: Omit<ToolCall, 'id'>[],
  tools: 'supported' | 'unknown' | 'unsupported' = 'supported',
  opts: {
    git?: boolean;
    /** The API answers 400 to a request with tools. */ refuses?: boolean;
  } = {},
) {
  const data = mkdtempSync(join(tmpdir(), 'orquel-tools-'));
  const work = mkdtempSync(join(process.cwd(), '.orquel-projects-'));
  dirs.push(data, work);
  const folder = join(work, 'site');
  mkdirSync(folder);
  if (opts.git) {
    git(folder, 'init', '-q', '-b', 'main');
    git(folder, 'config', 'core.autocrlf', 'false'); // line endings as written, on every machine
    writeFileSync(join(folder, 'a.txt'), 'one\n');
    writeFileSync(join(folder, '.gitignore'), 'node_modules/\n');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-q', '-m', 'first');
  }
  const events: ChatEvent[] = [];
  const requests: SendRequest[] = [];
  const trashed: string[] = [];
  const changed: string[] = [];
  const adapters = createAdapters(async () => new Response(null, { status: 500 }));
  adapters.ollama = {
    listModels: async () => ({ models: [], limits: null }),
    async *send(req) {
      requests.push(req);
      if (opts.refuses && req.tools) throw ProviderError.of('bad_request', 400);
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
  // These folders sit inside this repository: only the git tests use a worktree (of their own repo).
  const project = core.handle({
    cmd: 'projects.setIsolate',
    id: core.handle({ cmd: 'projects.add', path: folder }).id,
    isolate: opts.git === true,
  });
  let n = 0;
  let projectId: string | undefined;
  const steps = (streamId: string) =>
    events.flatMap((e) => (e.streamId === streamId && e.type === 'tool' ? [e.step] : []));
  const ended = (streamId: string) =>
    events.some((e) => e.streamId === streamId && e.type === 'done');
  const until = async (ok: () => boolean) => {
    // By clock, not by count: with the whole suite running, git worktree steps take seconds.
    const end = Date.now() + (opts.git ? 60_000 : 15_000); // under the test timeout, so this message wins
    while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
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
  it('are offered in a project, unless the model is known to lack tool use', async () => {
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
    expect(other.requests.at(-1)?.tools).toHaveLength(5);

    const without = setup([], 'unsupported');
    without.inProject();
    await without.send('hola');
    expect(without.requests.at(-1)?.tools).toBeUndefined();
    expect(without.requests.at(-1)?.system).toContain('This model has no tools in orquel');
  });

  it('a model that turns out not to take tools still answers, and is remembered', async () => {
    const { send, requests, inProject, core } = setup([], 'unknown', { refuses: true });
    inProject();
    const first = await send('hola');
    expect([first.state, first.text]).toEqual(['done', 'read: ']);
    expect(requests.map((r) => Boolean(r.tools))).toEqual([true, false]);
    expect(requests[0]?.system).toContain('project folder "site"');
    expect(requests[1]?.system).toContain('This model has no tools in orquel');
    await send('otra vez');
    expect(requests.map((r) => Boolean(r.tools))).toEqual([true, false, false]);
    const model = unknownModel('qwen3:14b');
    expect(core['providers']['toolSupport']('ollama', ACCOUNT, model)).toBe('unsupported');
  });

  it('a model that does take tools keeps its error: nothing is hidden', async () => {
    const { send, requests, inProject } = setup([], 'supported', { refuses: true });
    inProject();
    expect((await send('hola')).state).toBe('error');
    expect(requests).toHaveLength(1);
  });

  it('a plan CLI runs its own loop: same tools, approvals and steps, one at a time', async () => {
    const { send, core, folder, inProject } = setup([]);
    writeFileSync(join(folder, 'notes.txt'), 'hola');
    let most = 0;
    let running = 0;
    core['providers']['adapters'].ollama.send = async function* (req) {
      const call = async (name: string, args: object) => {
        most = Math.max(most, ++running);
        const text = (await req.callTool?.({ id: crypto.randomUUID(), name, args })) ?? '';
        running--;
        return text;
      };
      yield { type: 'text', delta: 'Voy a mirar.' };
      const read = await call('read_file', { path: 'notes.txt' });
      const wrote = await call('write_file', { path: 'b.txt', content: 'x' });
      const none = await call('format_disk', {});
      // Some CLIs start their next message with blank lines of their own.
      yield { type: 'text', delta: '\n\n' + [read, wrote, none].join(' | ') };
      yield { type: 'done', stopReason: 'end' };
    };
    inProject();
    const asked: string[] = [];
    const answer = await send('hola', (step) => (asked.push(step.tool), 'deny'));
    expect(asked).toEqual(['write_file']);
    expect(answer.text).toMatch(/^Voy a mirar\.\n\n(?=\S).*hola/s);
    expect(answer.text).toContain('error');
    expect(answer.stored.map((s) => [s.tool, s.state])).toEqual([
      ['read_file', 'done'],
      ['write_file', 'refused'],
      ['read_file', 'failed'], // an unknown tool never runs
    ]);
    expect(most).toBe(1);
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
    await send('go', (s) => (asked.push(s.command ?? s.path), s.canAlways ? 'always' : 'once'));
    expect(asked).toEqual(['node --help', 'a.txt', 'node --version']);
    expect(core.handle({ cmd: 'allowlist.list' })).toContain('node --help');
    expect(core.handle({ cmd: 'allowlist.remove', entry: 'node --help' })).not.toContain(
      'node --help',
    );
    expect(() => core.handle({ cmd: 'allowlist.add', entry: 'npm install' })).toThrow();
  });

  it('after reading a file, listed tests ask', async () => {
    const { send, inProject } = setup(
      [
        { name: 'read_file', args: { path: 'a.txt' } },
        { name: 'run_command', args: { command: 'npm', args: ['test'] } },
      ],
      'supported',
      { git: true },
    );
    inProject();
    const asked: [string, boolean][] = [];
    await send('go', (s) => (asked.push([s.command ?? '', s.canAlways]), 'deny'));
    expect(asked).toEqual([['npm test', false]]);
  });

  it('a free git status starts neither the monitor nor the filters the repository names', async () => {
    const { core, project, send, folder, inProject } = setup(
      [
        { name: 'read_file', args: { path: 'a.txt' } },
        { name: 'run_command', args: { command: 'git', args: ['status', '--short'] } },
      ],
      'supported',
      { git: true },
    );
    const mark = (n: string) => join(folder, '..', n).replaceAll('\\', '/');
    writeFileSync(join(folder, '.gitattributes'), '*.txt filter=a=b\n');
    git(folder, 'config', 'filter.a=b.clean', `echo x > ${mark('clean')}; cat`);
    git(folder, 'config', 'core.fsmonitor', `echo x > ${mark('monitor')}; true`);
    writeFileSync(join(folder, 'a.txt'), 'two\n');
    inProject();
    // In the folder itself, not in a copy.
    core.handle({ cmd: 'projects.setIsolate', id: project.id, isolate: false });
    const asked: string[] = [];
    const out = await send('go', (s) => (asked.push(s.command ?? ''), 'deny'));
    expect(asked).toEqual([]);
    expect(out.stored.at(-1)).toMatchObject({ state: 'done', exitCode: 0 });
    expect(out.stored.at(-1)?.output).toContain('a.txt');
    for (const n of ['clean', 'monitor']) expect(existsSync(join(folder, '..', n)), n).toBe(false);
  }, 90_000);

  it('a listed command asks when a link in the project leads outside it', async () => {
    // One command per answer: after any command, later listed ones ask anyway.
    const { send, folder, inProject } = setup([
      { name: 'run_command', args: { command: 'node', args: ['--version'] } },
    ]);
    // A link that stays inside (as pnpm makes them) keeps listed commands free.
    mkdirSync(join(folder, 'pkg'));
    symlinkSync(join(folder, 'pkg'), join(folder, 'inner'), 'junction');
    inProject();
    const asked: string[] = [];
    await send('one', (s) => (asked.push(s.command ?? ''), 'once'));
    expect(asked).toEqual([]);
    const elsewhere = join(folder, '..', 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(folder, 'deep'));
    symlinkSync(elsewhere, join(folder, 'deep', 'jx'), 'junction');
    await send('two', (s) => (asked.push(s.command ?? ''), 'once'));
    expect(asked).toEqual(['node --version']);
    unlinkSync(join(folder, 'deep', 'jx'));
    unlinkSync(join(folder, 'inner'));
  });
});

// Each case runs up to 80 real git processes; on Windows (antivirus, busy CI runners) one can take
// half a second, so the 5 s default is too tight for them.
describe('worktrees', { timeout: 90_000 }, () => {
  const work = (core: Core) =>
    (core['requireDb']().prepare('SELECT path FROM worktrees').get() as { path: string }).path;

  it('a chat in a git project changes its own copy; the review shows it and applies it', async () => {
    const { core, folder, send, inProject } = setup(
      [
        { name: 'read_file', args: { path: 'a.txt' } },
        { name: 'write_file', args: { path: 'b.txt', content: 'hello' } },
        { name: 'write_file', args: { path: 'a.txt', content: 'changed\n' } },
      ],
      'supported',
      { git: true },
    );
    // The user's own work in progress: a change not committed, a new file and dependencies.
    writeFileSync(join(folder, 'a.txt'), 'one\ntwo\n');
    writeFileSync(join(folder, 'mine.txt'), 'draft');
    mkdirSync(join(folder, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(folder, 'node_modules', 'dep', 'index.js'), 'module.exports = 1');
    inProject();
    const r = await send('edit');
    expect(r.text).toContain('one\ntwo'); // it read the folder as it was, uncommitted change included
    expect(r.undoable).toBe(true);
    // Nothing reached the folder yet.
    expect(existsSync(join(folder, 'b.txt'))).toBe(false);
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    const copy = work(core);
    expect(readFileSync(join(copy, 'mine.txt'), 'utf8')).toBe('draft');
    expect(existsSync(join(copy, 'node_modules', 'dep', 'index.js'))).toBe(true);

    const status = await core.handle({ cmd: 'review.status', conversationId: CONV });
    expect(status?.branch).toMatch(/^orquel\//);
    expect(status?.files).toEqual([
      { path: 'a.txt', status: 'modified', added: 1, removed: 2 },
      { path: 'b.txt', status: 'added', added: 1, removed: 0 },
    ]);
    const diff = await core.handle({ cmd: 'review.diff', conversationId: CONV, path: 'a.txt' });
    expect(diff.text).toContain('-two');
    expect(diff.text).toContain('+changed');
    // Only files in the review can be shown.
    await expect(
      Promise.resolve().then(() =>
        core.handle({ cmd: 'review.diff', conversationId: CONV, path: 'mine.txt' }),
      ),
    ).rejects.toThrow();

    const applied = await core.handle({ cmd: 'review.apply', conversationId: CONV, exclude: [] });
    expect(applied).toEqual({ applied: true, conflicts: [] });
    expect(readFileSync(join(folder, 'b.txt'), 'utf8')).toBe('hello');
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('changed\n');
    // The copy and its branch are gone; the project's own dependencies are untouched.
    expect(existsSync(copy)).toBe(false);
    expect(git(folder, 'branch', '--list', 'orquel/*')).toBe('');
    expect(existsSync(join(folder, 'node_modules', 'dep', 'index.js'))).toBe(true);
    expect(await core.handle({ cmd: 'review.status', conversationId: CONV })).toBeNull();
    expect(core.handle({ cmd: 'conversations.get', id: CONV }).turns.at(-1)?.undoable).toBe(false);
  });

  it('applies nothing when the folder changed since; discard throws the copy away', async () => {
    const { core, folder, send, inProject } = setup(
      [
        { name: 'write_file', args: { path: 'a.txt', content: 'agent\n' } },
        { name: 'write_file', args: { path: 'c.txt', content: 'new' } },
      ],
      'supported',
      { git: true },
    );
    inProject();
    await send('edit');
    writeFileSync(join(folder, 'a.txt'), 'user edit\n');
    const result = await core.handle({ cmd: 'review.apply', conversationId: CONV, exclude: [] });
    expect(result).toEqual({ applied: false, conflicts: ['a.txt'] });
    expect(existsSync(join(folder, 'c.txt'))).toBe(false); // all or nothing
    // Leaving the conflicting file out lets the rest through.
    const rest = await core.handle({
      cmd: 'review.apply',
      conversationId: CONV,
      exclude: ['a.txt'],
    });
    expect(rest.applied).toBe(true);
    expect(readFileSync(join(folder, 'c.txt'), 'utf8')).toBe('new');
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('user edit\n');

    await send('again');
    const copy = work(core);
    await core.handle({ cmd: 'review.discard', conversationId: CONV });
    expect(existsSync(copy)).toBe(false);
    expect(git(folder, 'branch', '--list', 'orquel/*')).toBe('');
    expect(await core.handle({ cmd: 'review.status', conversationId: CONV })).toBeNull();
  });

  it('making the copy runs no program the repository names, and leaves linked folders out', async () => {
    const { core, folder, send, inProject } = setup(
      [{ name: 'write_file', args: { path: 'b.txt', content: 'b' } }],
      'supported',
      { git: true },
    );
    writeFileSync(join(folder, '.gitattributes'), '* filter=fl diff=tc\n');
    git(folder, 'add', '.gitattributes');
    git(folder, 'commit', '-q', '-m', 'attrs');
    const mark = (n: string) => join(folder, '..', n).replaceAll('\\', '/');
    git(folder, 'config', 'filter.fl.clean', `echo x > ${mark('clean')}; cat`);
    git(folder, 'config', 'filter.fl.smudge', `echo x > ${mark('smudge')}; cat`);
    git(folder, 'config', 'filter.fl.required', 'true');
    git(folder, 'config', 'diff.tc.textconv', `echo x > ${mark('textconv')}; cat`);
    // A name that `-c` cannot say.
    git(folder, 'config', 'filter.a=b.clean', `echo x > ${mark('equals')}; cat`);
    git(folder, 'config', 'filter.a=b.smudge', `echo x > ${mark('equals')}; cat`);
    writeFileSync(join(folder, 'eq.dat'), 'one');
    writeFileSync(join(folder, '.gitattributes'), '* filter=fl diff=tc\n*.dat filter=a=b\n');
    git(folder, 'config', 'diff.external', `echo x > ${mark('external')}; true`);
    git(folder, 'config', 'commit.gpgsign', 'true');
    git(folder, 'config', 'gpg.program', `echo x > ${mark('gpg')}; false`);
    writeFileSync(join(folder, 'a.txt'), 'two\n'); // uncommitted: carried as a diff
    const elsewhere = join(folder, '..', 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'secret.txt'), 'outside');
    symlinkSync(elsewhere, join(folder, 'jx'), 'junction');
    inProject();
    await send('edit');
    const status = await core.handle({ cmd: 'review.status', conversationId: CONV });
    expect(status?.files.map((f) => f.path)).toEqual(['b.txt']);
    for (const n of ['clean', 'smudge', 'textconv', 'external', 'gpg', 'equals'])
      expect(existsSync(join(folder, '..', n)), n).toBe(false);
    expect(git(folder, 'log', '--all', '--name-only', '--format=')).not.toContain('jx/');
    unlinkSync(join(folder, 'jx'));
  });

  it('making the copy neither looks inside submodules nor fetches missing objects', async () => {
    const { core, folder, send, inProject } = setup(
      [{ name: 'write_file', args: { path: 'b.txt', content: 'b' } }],
      'supported',
      { git: true },
    );
    const mark = (n: string) => join(folder, '..', n).replaceAll('\\', '/');
    const sub = join(folder, 'sub');
    mkdirSync(sub);
    git(sub, 'init', '-q');
    writeFileSync(join(sub, 's.txt'), 'one\n');
    writeFileSync(join(sub, '.gitattributes'), '* filter=deep\n');
    git(sub, 'add', '-A');
    git(sub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'sub');
    git(folder, 'add', 'sub');
    git(folder, 'commit', '-q', '-m', 'with sub');
    git(sub, 'config', 'filter.deep.clean', `echo x > ${mark('deep')}; cat`);
    writeFileSync(join(sub, 's.txt'), 'two\n');
    git(folder, 'config', 'remote.evil.url', 'ssh://nobody@127.0.0.1/x');
    git(folder, 'config', 'remote.evil.promisor', 'true');
    git(folder, 'config', 'core.repositoryformatversion', '1');
    git(folder, 'config', 'extensions.partialClone', 'evil');
    git(folder, 'config', 'core.sshCommand', `echo x > ${mark('ssh')}; false`);
    // The object of a.txt is gone, so git would ask the remote for it.
    const blob = git(folder, 'rev-parse', 'HEAD:a.txt').trim();
    const object = join(folder, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
    renameSync(object, `${object}.away`);
    inProject();
    await send('edit');
    for (const n of ['deep', 'ssh']) expect(existsSync(join(folder, '..', n)), n).toBe(false);
    renameSync(`${object}.away`, object);
    await send('again');
    expect(existsSync(join(work(core), 'b.txt'))).toBe(true);
    for (const n of ['deep', 'ssh']) expect(existsSync(join(folder, '..', n)), n).toBe(false);
  });

  it('apply stops when a link in the project would carry a file outside it', async () => {
    const { core, folder, send, inProject } = setup(
      [{ name: 'write_file', args: { path: 'jn/pwn.txt', content: 'pwn' } }],
      'supported',
      { git: true },
    );
    inProject();
    await send('edit');
    const elsewhere = join(folder, '..', 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(folder, 'jn'), 'junction');
    const result = await core.handle({ cmd: 'review.apply', conversationId: CONV, exclude: [] });
    expect(result).toEqual({ applied: false, conflicts: ['jn/pwn.txt'] });
    expect(existsSync(join(elsewhere, 'pwn.txt'))).toBe(false);
    unlinkSync(join(folder, 'jn'));
  });

  it('undo works inside the copy, and git folders are never reachable', async () => {
    const { core, folder, send, inProject } = setup(
      [
        { name: 'write_file', args: { path: 'a.txt', content: 'agent\n' } },
        { name: 'write_file', args: { path: '.git/hooks/pre-commit', content: 'calc' } },
        { name: 'read_file', args: { path: '.GIT/config' } },
        // The 8.3 short name of .git, and a name that reads backwards (bidi override).
        { name: 'read_file', args: { path: 'GIT~1/config' } },
        { name: 'write_file', args: { path: 'a‮txt.exe', content: 'x' } },
      ],
      'supported',
      { git: true },
    );
    inProject();
    const r = await send('edit');
    expect(r.steps.filter((s) => s.state === 'refused').map((s) => s.error)).toEqual([
      'outside',
      'outside',
      'outside',
      'outside',
    ]);
    expect(existsSync(join(folder, '.git', 'hooks', 'pre-commit'))).toBe(false);
    await core.handle({ cmd: 'runs.undo', id: r.id });
    expect(readFileSync(join(work(core), 'a.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('one\n');
  });
});
