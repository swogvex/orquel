import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from './claude-code';
import { cliEnv, toPrompt, type Spawner } from './cli';
import { ProviderError, type SendRequest, type StreamPart } from './types';

/** A fake CLI: records its arguments and stdin, then prints `lines` (or fails to start). */
function fakeCli(
  script: (args: string[]) => string[] | 'missing',
  calls: { args: string[]; stdin: string; env?: Readonly<Record<string, string>> }[] = [],
) {
  const spawner: Spawner = (_bin, args, _cwd, env) => {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, {
      stdout,
      stdin,
      stderr,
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
        child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
        stdout.end();
        child.emit('close', null);
        return;
      }
      for (const line of out) stdout.write(`${line}\n`);
      stdout.end();
      Object.assign(child, { exitCode: 0 });
      child.emit('close', 0);
    }, 5);
    return child;
  };
  return { spawner, calls };
}

const delta = (text: string) =>
  JSON.stringify({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
  });
const result = (extra: object = {}) =>
  JSON.stringify({
    type: 'result',
    is_error: false,
    stop_reason: 'end_turn',
    usage: { input_tokens: 3, output_tokens: 2 },
    ...extra,
  });

const req = (over: Partial<SendRequest> = {}): SendRequest => ({
  key: null,
  baseUrl: null,
  model: 'sonnet',
  info: undefined,
  messages: [{ role: 'user', content: 'hi' }],
  effort: null,
  signal: new AbortController().signal,
  ...over,
});

async function collect(parts: AsyncIterable<StreamPart>) {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
}

describe('claude code cli', () => {
  it('lists the documented aliases only when someone is signed in', async () => {
    const yes = claudeCodeAdapter(
      () => '.',
      fakeCli(() => ['{"loggedIn":true,"email":"x@y"}']).spawner,
    );
    expect((await yes.listModels(null)).models.map((m) => m.id)).toEqual([
      'sonnet',
      'opus',
      'fable',
    ]);
    const no = claudeCodeAdapter(() => '.', fakeCli(() => ['{"loggedIn":false}']).spawner);
    await expect(no.listModels(null)).rejects.toMatchObject({ info: { kind: 'auth' } });
    const missing = claudeCodeAdapter(() => '.', fakeCli(() => 'missing').spawner);
    await expect(missing.listModels(null)).rejects.toMatchObject({ info: { kind: 'unavailable' } });
  });

  it('streams text, usage and done, with every tool off and the prompt on stdin', async () => {
    const { spawner, calls } = fakeCli(() => [
      '{"type":"system","subtype":"init"}',
      'not json, a warning',
      delta('4'),
      delta('2'),
      result(),
    ]);
    const parts = await collect(
      claudeCodeAdapter(() => '.', spawner).send(req({ effort: 'high' })),
    );
    expect(parts).toEqual([
      { type: 'text', delta: '4' },
      { type: 'text', delta: '2' },
      { type: 'usage', input: 3, output: 2 },
      { type: 'done', stopReason: 'end' },
    ]);
    const { args, stdin } = calls[0] ?? { args: [], stdin: '' };
    expect(args).toEqual(
      expect.arrayContaining([
        '-p',
        '--tools',
        '',
        '--no-session-persistence',
        '--safe-mode',
        '--strict-mcp-config',
      ]),
    );
    expect(args.slice(-5)).toEqual(['--model', 'sonnet', '--effort', 'high', '--safe-mode']);
    expect(args).not.toContain('--mcp-config');
    expect(args).not.toContain('hi'); // never on the command line
    expect(stdin).toBe('hi');
  });

  it("gets orquel's tools and nothing else, with the token out of the command line", async () => {
    const { spawner, calls } = fakeCli(() => [result()]);
    const tools = [{ name: 'read_file', description: 'Reads', parameters: { type: 'object' } }];
    const callTool = () => Promise.resolve('text');
    await collect(claudeCodeAdapter(() => '.', spawner).send(req({ tools, callTool })));
    const { args, env } = calls[0] ?? { args: [] as string[] };
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after('--tools')).toBe(''); // its own stay off
    expect(args).toContain('--strict-mcp-config');
    expect(after('--setting-sources')).toBe('');
    expect(after('--allowedTools')).toBe('mcp__orquel');
    expect(args).not.toContain('--safe-mode'); // it would refuse our server
    const config = after('--mcp-config') ?? '';
    const server = (JSON.parse(config) as { mcpServers: Record<string, { url: string }> })
      .mcpServers['orquel'];
    expect(server?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const token = env?.['ORQUEL_TOOLS_TOKEN'] ?? '';
    expect(token).toHaveLength(64);
    expect(args.join(' ')).not.toContain(token);
    // The server is gone with the answer.
    await expect(fetch(server?.url ?? '')).rejects.toThrow();
  });

  it('never turns a page value into a flag', async () => {
    const { spawner, calls } = fakeCli(() => [result()]);
    const cli = claudeCodeAdapter(() => '.', spawner);
    await expect(
      collect(cli.send(req({ model: '--dangerously-skip-permissions' }))),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    await collect(cli.send(req({ effort: '--chrome' })));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).not.toContain('--chrome');
    expect(calls[0]?.args).not.toContain('--effort');
  });

  it('maps the cli errors to the usual kinds', async () => {
    const run = (lines: string[]) =>
      collect(claudeCodeAdapter(() => '.', fakeCli(() => lines).spawner).send(req()));
    await expect(
      run(['{"type":"assistant","error":"model_not_found","api_error_status":404}']),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    await expect(
      run(['{"type":"assistant","error":"authentication_failed","api_error_status":401}']),
    ).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    const resetsAt = Math.round(Date.now() / 1000) + 60;
    const limit = await run([
      `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":${resetsAt}}}`,
    ]).catch((e: unknown) => e);
    expect(limit).toBeInstanceOf(ProviderError);
    expect((limit as ProviderError).info.kind).toBe('rate_limit');
    expect((limit as ProviderError).info.retryAfterMs).toBeGreaterThan(50_000);
    // Stopped without a result line: not a silent empty answer.
    await expect(run([delta('half')])).rejects.toMatchObject({ info: { kind: 'server' } });
    await expect(
      collect(claudeCodeAdapter(() => '.', fakeCli(() => 'missing').spawner).send(req())),
    ).rejects.toMatchObject({ info: { kind: 'unavailable' } });
  });

  it('runs one answer at a time per install', async () => {
    let running = 0;
    let most = 0;
    const { spawner } = fakeCli(() => {
      most = Math.max(most, ++running);
      setTimeout(() => running--, 4);
      return [result()];
    });
    const cli = claudeCodeAdapter(() => '.', spawner);
    await Promise.all([
      collect(cli.send(req())),
      collect(cli.send(req())),
      collect(cli.send(req())),
    ]);
    expect(most).toBe(1);
  });

  it('a cancelled wait never starts the cli', async () => {
    const { spawner, calls } = fakeCli(() => [result()]);
    const cli = claudeCodeAdapter(() => '.', spawner);
    const stop = new AbortController();
    const first = collect(cli.send(req()));
    const second = collect(cli.send(req({ signal: stop.signal })));
    stop.abort();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
  });
});

describe('cli environment and prompt', () => {
  it('drops variables that would switch billing or leak orquel settings', () => {
    const env = cliEnv({
      PATH: 'p',
      ANTHROPIC_API_KEY: 'k',
      anthropic_auth_token: 't',
      ANTHROPIC_BASE_URL: 'u',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ELECTRON_RUN_AS_NODE: '1',
      ORQUEL_OLLAMA_URL: 'x',
      USERPROFILE: 'h',
    });
    expect(env).toEqual({ PATH: 'p', USERPROFILE: 'h' });
  });

  it('sends one message as is and a longer chat as a transcript', () => {
    expect(toPrompt([{ role: 'user', content: 'hi' }])).toBe('hi');
    const p = toPrompt([
      { role: 'user', content: 'I am Ana' },
      { role: 'assistant', content: 'Hi Ana' },
      { role: 'user', content: 'name?' },
    ]);
    expect(p).toContain('User: I am Ana\n\nAssistant: Hi Ana\n\nUser: name?');
  });

  it('puts the instructions first, as a CLI has no system field of ours', () => {
    const p = toPrompt([{ role: 'user', content: 'hi' }], 'Be brief.');
    expect(p.startsWith('Instructions for this chat:\n\nBe brief.')).toBe(true);
    expect(p.endsWith('hi')).toBe(true);
  });
});
