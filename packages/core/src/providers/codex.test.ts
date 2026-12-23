import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { Spawner } from './cli';
import { codexAdapter, parseCatalog } from './codex';
import type { SendRequest, StreamPart } from './types';

/** A fake Codex: per command, the lines it prints and its exit code. */
function fakeCodex(script: (args: string[]) => { lines: string[]; code?: number } | 'missing') {
  const calls: { args: string[]; stdin: string; env?: Readonly<Record<string, string>> }[] = [];
  const spawner: Spawner = (_bin, args, _cwd, env) => {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    Object.assign(child, {
      stdout,
      stdin,
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
      pid: undefined,
    });
    const call = { args, stdin: '', ...(env ? { env } : {}) };
    calls.push(call);
    stdin.on('data', (c: Buffer) => (call.stdin += c.toString()));
    const out = script(args);
    setTimeout(() => {
      if (out === 'missing') {
        child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
        stdout.end();
        child.emit('close', null);
        return;
      }
      for (const l of out.lines) stdout.write(`${l}\n`);
      stdout.end();
      Object.assign(child, { exitCode: out.code ?? 0 });
      child.emit('close', out.code ?? 0);
    }, 2);
    return child;
  };
  return { spawner, calls };
}

const CATALOG = JSON.stringify({
  models: [
    {
      slug: 'gpt-reserve',
      display_name: 'GPT-Reserve',
      visibility: 'hide',
      context_window: 272000,
    },
    {
      slug: 'gpt-6-luna',
      display_name: 'GPT-6-Luna',
      visibility: 'list',
      context_window: 272000,
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: '--bad' }],
    },
    { slug: '--evil', display_name: 'x', visibility: 'list' },
  ],
});
const req = (over: Partial<SendRequest> = {}): SendRequest => ({
  key: null,
  baseUrl: null,
  model: 'gpt-6-luna',
  info: undefined,
  messages: [{ role: 'user', content: 'hi' }],
  effort: null,
  signal: new AbortController().signal,
  ...over,
});
const collect = async (parts: AsyncIterable<StreamPart>) => {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
};
const ok = [
  '{"type":"thread.started","thread_id":"t"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Let me think."}}',
  '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"4"}}',
  '{"type":"turn.completed","usage":{"input_tokens":11,"output_tokens":3}}',
];

describe('codex cli', () => {
  it('lists the models Codex shows for this sign-in, with context and effort levels', () => {
    const models = parseCatalog(CATALOG);
    expect(models.map((m) => m.id)).toEqual(['gpt-6-luna']);
    expect(models[0]).toMatchObject({
      name: 'GPT-6-Luna',
      contextTokens: 272000,
      efforts: ['low', 'high'],
      reasoning: 'supported',
    });
  });

  it('needs someone signed in before reading the catalog', async () => {
    const out = fakeCodex((args) =>
      args[0] === 'login' ? { lines: ['Not logged in'], code: 1 } : { lines: [CATALOG] },
    );
    await expect(codexAdapter(() => '.', out.spawner).listModels(null)).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    const yes = fakeCodex((args) =>
      args[0] === 'login' ? { lines: ['Logged in using ChatGPT'] } : { lines: [CATALOG] },
    );
    expect((await codexAdapter(() => '.', yes.spawner).listModels(null)).models).toHaveLength(1);
    const none = fakeCodex(() => 'missing');
    await expect(codexAdapter(() => '.', none.spawner).listModels(null)).rejects.toMatchObject({
      info: { kind: 'unavailable' },
    });
  });

  it("gets orquel's tools, with the token out of the command line", async () => {
    const { spawner, calls } = fakeCodex(() => ({ lines: ok }));
    const tools = [{ name: 'read_file', description: 'Reads', parameters: { type: 'object' } }];
    const callTool = () => Promise.resolve('text');
    await collect(codexAdapter(() => '.', spawner).send(req({ tools, callTool })));
    const { args, env } = calls[0] ?? { args: [] as string[] };
    expect(args.some((a) => /^mcp_servers\.orquel\.url="http:\/\/127\.0\.0\.1:/.test(a))).toBe(
      true,
    );
    expect(args).toContain('mcp_servers.orquel.default_tools_approval_mode="approve"');
    expect(args[args.indexOf('shell_tool') - 1]).toBe('--disable'); // its own stay off
    expect(args.at(-1)).toBe('-');
    const token = env?.['ORQUEL_TOOLS_TOKEN'] ?? '';
    expect(token).toHaveLength(64);
    expect(args.join(' ')).not.toContain(token);
  });

  it('answers with every tool off, read-only, nothing saved, the prompt on stdin', async () => {
    const { spawner, calls } = fakeCodex(() => ({ lines: ok }));
    const parts = await collect(codexAdapter(() => '.', spawner).send(req({ effort: 'high' })));
    expect(parts).toEqual([
      { type: 'text', delta: 'Let me think.' },
      { type: 'text', delta: '\n\n4' },
      { type: 'usage', input: 11, output: 3 },
      { type: 'done', stopReason: 'end' },
    ]);
    const { args, stdin } = calls[0] ?? { args: [], stdin: '' };
    expect(args).toEqual(
      expect.arrayContaining([
        'exec',
        '--json',
        '--ephemeral',
        '--ignore-user-config',
        '--sandbox',
        'read-only',
      ]),
    );
    for (const f of ['shell_tool', 'unified_exec', 'computer_use', 'browser_use', 'plugins'])
      expect(args[args.indexOf(f) - 1]).toBe('--disable');
    expect(args.slice(-5)).toEqual([
      '--model',
      'gpt-6-luna',
      '--config',
      'model_reasoning_effort="high"',
      '-',
    ]);
    expect(args).not.toContain('hi');
    expect(stdin).toBe('hi');
  });

  it('never turns a page value into a flag', async () => {
    const { spawner, calls } = fakeCodex(() => ({ lines: ok }));
    const cli = codexAdapter(() => '.', spawner);
    await expect(
      collect(cli.send(req({ model: '--dangerously-bypass-approvals-and-sandbox' }))),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    await collect(cli.send(req({ effort: 'x" --sandbox danger' })));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.join(' ')).not.toContain('danger');
  });

  it('maps the cli errors to the usual kinds', async () => {
    const run = (lines: string[]) =>
      collect(codexAdapter(() => '.', fakeCodex(() => ({ lines })).spawner).send(req()));
    const failed = (message: string) => [
      `{"type":"turn.failed","error":{"message":${JSON.stringify(message)}}}`,
    ];
    await expect(
      run(failed("The 'x' model is not supported when using Codex with a ChatGPT account.")),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    await expect(run(failed("You've hit your usage limit."))).rejects.toMatchObject({
      info: { kind: 'rate_limit' },
    });
    await expect(run(failed('Please log in again.'))).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    await expect(run(['{"type":"turn.started"}'])).rejects.toMatchObject({
      info: { kind: 'server' },
    });
  });
});
