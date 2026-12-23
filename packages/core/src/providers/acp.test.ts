import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { acpAdapter, ANTIGRAVITY, COPILOT, VIBE } from './acp';
import type { Spawner } from './cli';
import type { SendRequest, StreamPart } from './types';

/** Answers run in folders of their own under this one; none must be left behind. */
const base = mkdtempSync(join(tmpdir(), 'orquel-acp-test-'));
const cwd = () => base;
afterAll(async () => {
  // Folders go once the CLI has exited (here: after the 3 s limit, as the fake never exits).
  for (let i = 0; i < 50 && readdirSync(base).length; i++)
    await new Promise((r) => setTimeout(r, 100));
  expect(readdirSync(base)).toEqual([]);
}, 10_000);

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

/** A fake ACP agent: answers initialize, session/new and session/prompt like Copilot CLI does. */
function fakeAgent(
  opts: {
    models?: string[];
    chunks?: string[];
    newError?: string;
    code?: number;
    missing?: boolean;
    ask?: boolean;
    /** Permission requests to make, by tool name and kind. */
    asks?: { name: string; kind: string }[];
    /** Like Mistral Vibe: models and modes as config options, starting in an auto-edit mode. */
    vibe?: boolean;
    /** The agent refuses to change mode. */
    refuseMode?: boolean;
    /** The agent never answers initialize (a CLI stuck at start). */
    hang?: boolean;
  } = {},
) {
  const calls: {
    args: string[];
    env: Readonly<Record<string, string>> | undefined;
    received: Msg[];
  }[] = [];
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
    const call = { args, env, received: [] as Msg[] };
    calls.push(call);
    if (opts.missing) {
      setTimeout(() => {
        child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
        stdout.end();
      }, 1);
      return child;
    }
    const out = (m: unknown) => stdout.write(JSON.stringify(m) + '\n');
    let buf = '';
    stdin.on('data', (c: Buffer) => {
      buf += c.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)) as Msg;
        buf = buf.slice(i + 1);
        call.received.push(m);
        if (m.method === 'initialize' && opts.hang) continue;
        if (m.method === 'initialize')
          out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
        else if (m.method === 'session/new')
          out(
            opts.newError
              ? {
                  jsonrpc: '2.0',
                  id: m.id,
                  error: { code: opts.code ?? -32603, message: opts.newError },
                }
              : opts.vibe
                ? {
                    jsonrpc: '2.0',
                    id: m.id,
                    result: {
                      sessionId: 's1',
                      modes: { currentModeId: 'accept-edits' },
                      configOptions: [
                        {
                          id: 'mode',
                          category: 'mode',
                          currentValue: 'accept-edits',
                          options: [{ value: 'ask' }],
                        },
                        {
                          id: 'model',
                          category: 'model',
                          currentValue: 'large',
                          options: [
                            { value: 'large', name: 'Large' },
                            { value: 'medium', name: 'Medium' },
                          ],
                        },
                        {
                          id: 'thinking',
                          category: 'thought_level',
                          currentValue: 'high',
                          options: [{ value: 'low' }, { value: 'high' }],
                        },
                      ],
                    },
                  }
                : {
                    jsonrpc: '2.0',
                    id: m.id,
                    result: {
                      sessionId: 's1',
                      models: {
                        availableModels: (opts.models ?? ['auto']).map((id) => ({
                          modelId: id,
                          name: id.toUpperCase(),
                        })),
                      },
                    },
                  },
          );
        else if (m.method === 'session/set_mode' && opts.refuseMode)
          out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
        else if (
          m.method === 'session/set_model' ||
          m.method === 'session/set_mode' ||
          m.method === 'session/set_config_option'
        )
          out({ jsonrpc: '2.0', id: m.id, result: {} });
        else if (m.method === 'session/prompt') {
          if (opts.ask)
            out({
              jsonrpc: '2.0',
              id: 99,
              method: 'session/request_permission',
              params: { sessionId: 's1' },
            });
          for (const [i, toolCall] of (opts.asks ?? []).entries())
            out({
              jsonrpc: '2.0',
              id: 100 + i,
              method: 'session/request_permission',
              params: {
                sessionId: 's1',
                toolCall,
                options: [
                  { optionId: 'always', kind: 'allow_always' },
                  { optionId: 'yes', kind: 'allow_once' },
                  { optionId: 'no', kind: 'reject_once' },
                ],
              },
            });
          for (const text of opts.chunks ?? ['An', 'a'])
            out({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
              },
            });
          out({
            jsonrpc: '2.0',
            id: m.id,
            result: { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 1 } },
          });
        }
      }
    });
    return child;
  };
  return { spawner, calls };
}

const req = (over: Partial<SendRequest> = {}): SendRequest => ({
  key: null,
  baseUrl: null,
  model: 'auto',
  info: undefined,
  messages: [{ role: 'user', content: 'name?' }],
  effort: null,
  signal: new AbortController().signal,
  ...over,
});
const collect = async (parts: AsyncIterable<StreamPart>) => {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
};

describe('acp agent (copilot)', () => {
  it('lists the models the user plan allows, once each', async () => {
    const { spawner } = fakeAgent({ models: ['auto', 'auto', 'gpt-6-sol', '--bad flag'] });
    const { models } = await acpAdapter(COPILOT, cwd, spawner).listModels(null);
    expect(models.map((m) => [m.id, m.name])).toEqual([
      ['auto', 'AUTO'],
      ['gpt-6-sol', 'GPT-6-SOL'],
    ]);
    expect(models[0]?.tools).toBe('unknown');
  });

  it('streams the answer with every tool off, the model from the list and nothing else', async () => {
    const { spawner, calls } = fakeAgent();
    const parts = await collect(
      acpAdapter(COPILOT, cwd, spawner).send(req({ model: 'gpt-6-sol' })),
    );
    expect(parts).toEqual([
      { type: 'text', delta: 'An' },
      { type: 'text', delta: 'a' },
      { type: 'usage', input: 7, output: 1 },
      { type: 'done', stopReason: 'end' },
    ]);
    const { args, received } = calls[0] ?? { args: [], received: [] };
    expect(args).toEqual(
      expect.arrayContaining(['--acp', '--available-tools', '--disable-builtin-mcps']),
    );
    // Its own tools are denied outright: an empty tool list alone still let it read files.
    for (const kind of ['shell', 'write', 'read', 'url', 'memory'])
      expect(args).toContain(`--deny-tool=${kind}`);
    expect(args).toContain('--disallow-temp-dir');
    expect(args.slice(-2)).toEqual(['--model', 'gpt-6-sol']);
    const init = received.find((m) => m.method === 'initialize');
    expect(init?.params).toMatchObject({
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    expect(received.find((m) => m.method === 'session/prompt')?.params).toMatchObject({
      prompt: [{ type: 'text', text: 'name?' }],
    });
  });

  const tools = [{ name: 'read_file', description: 'Reads', parameters: { type: 'object' } }];
  const callTool = () => Promise.resolve('text');

  it("offers orquel's tools and allows only those, once each time", async () => {
    const asks = [
      { name: 'mcp_orquel_read_file', kind: 'other' },
      { name: 'run_command', kind: 'execute' },
      { name: 'mcp_orquel_read_file', kind: 'execute' },
      { name: 'mcp_orquel_other', kind: 'other' },
    ];
    const { spawner, calls } = fakeAgent({ asks });
    await collect(acpAdapter(ANTIGRAVITY, cwd, spawner).send(req({ tools, callTool })));
    const received = calls[0]?.received ?? [];
    expect(received.find((m) => m.method === 'session/new')?.params).toMatchObject({
      mcpServers: [{ type: 'http', name: 'orquel', headers: [{ name: 'Authorization' }] }],
    });
    const chosen = asks.map(
      (_, i) =>
        (received.find((m) => m.id === 100 + i)?.result as { outcome: { optionId: string } })
          .outcome.optionId,
    );
    expect(chosen).toEqual(['yes', 'no', 'no', 'no']);

    // Without tools in the chat nothing is allowed, whatever it is called.
    const plain = fakeAgent({ asks });
    await collect(acpAdapter(ANTIGRAVITY, cwd, plain.spawner).send(req()));
    expect(plain.calls[0]?.received.find((m) => m.id === 100)?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'no' },
    });
  });

  it("copilot sees only orquel's tools; its own stay denied", async () => {
    const { spawner, calls } = fakeAgent();
    await collect(acpAdapter(COPILOT, cwd, spawner).send(req({ tools, callTool })));
    const args = calls[0]?.args ?? [];
    expect(args).toContain('--available-tools=orquel-read_file');
    expect(args).toContain('--allow-tool=orquel');
    expect(args).toContain('--deny-tool=shell');
  });

  it('turns down every permission the agent asks for', async () => {
    const { spawner, calls } = fakeAgent({ ask: true });
    await collect(acpAdapter(COPILOT, cwd, spawner).send(req()));
    const reply = calls[0]?.received.find((m) => m.id === 99);
    expect(reply?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('never turns a page value into a flag', async () => {
    const { spawner, calls } = fakeAgent();
    await expect(
      collect(acpAdapter(COPILOT, cwd, spawner).send(req({ model: '--allow-all' }))),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    expect(calls).toHaveLength(0);
  });

  it('maps the cli errors to the usual kinds', async () => {
    const run = (newError: string) =>
      collect(acpAdapter(COPILOT, cwd, fakeAgent({ newError }).spawner).send(req()));
    await expect(
      run('session construction failed: Model "x" is not available.'),
    ).rejects.toMatchObject({ info: { kind: 'not_found' } });
    await expect(run('No authentication information found')).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    await expect(
      run(
        'Authentication required: Your current subscription does not have access to Kimi Code right now.',
      ),
    ).rejects.toMatchObject({ info: { kind: 'entitlement' } });
    await expect(run('premium request quota exceeded')).rejects.toMatchObject({
      info: { kind: 'rate_limit' },
    });
    await expect(
      acpAdapter(COPILOT, cwd, fakeAgent({ missing: true }).spawner).listModels(null),
    ).rejects.toMatchObject({ info: { kind: 'unavailable' } });
  });

  it('signed out is "auth" whatever the wording, and a model is set over acp when there is no flag', async () => {
    const run = (newError: string) =>
      collect(acpAdapter(COPILOT, cwd, fakeAgent({ newError, code: -32000 }).spawner).send(req()));
    await expect(run('Authentication required')).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    const { spawner, calls } = fakeAgent();
    await collect(acpAdapter(ANTIGRAVITY, cwd, spawner).send(req({ model: 'gemini-pro' })));
    const { args, received } = calls[0] ?? { args: [], received: [] };
    expect(args).not.toContain('--model');
    expect(received.find((m) => m.method === 'session/set_model')?.params).toMatchObject({
      modelId: 'gemini-pro',
    });
  });

  it('vibe-style agents: models from config options, ask mode first, model and effort by config', async () => {
    const list = fakeAgent({ vibe: true });
    const { models } = await acpAdapter(VIBE, cwd, list.spawner).listModels(null);
    expect(models.map((m) => [m.id, m.name, m.efforts])).toEqual([
      ['large', 'Large', ['low', 'high']],
      ['medium', 'Medium', ['low', 'high']],
    ]);
    const { spawner, calls } = fakeAgent({ vibe: true });
    await collect(acpAdapter(VIBE, cwd, spawner).send(req({ model: 'medium', effort: 'low' })));
    expect(calls[0]?.env).toEqual({ VIBE_DISABLED_TOOLS: '["*"]', VIBE_OUTSIDE_WORKDIR: 'deny' });
    const sent = (calls[0]?.received ?? []).map((m) => [m.method, m.params]);
    const order = sent.map(([method]) => method);
    expect(order.indexOf('session/set_mode')).toBeLessThan(order.indexOf('session/prompt'));
    expect(sent).toContainEqual(['session/set_mode', { sessionId: 's1', modeId: 'ask' }]);
    expect(sent).toContainEqual([
      'session/set_config_option',
      { sessionId: 's1', configId: 'model', value: 'medium' },
    ]);
    expect(sent).toContainEqual([
      'session/set_config_option',
      { sessionId: 's1', configId: 'thinking', value: 'low' },
    ]);
  });

  it('sends nothing when the agent will not switch to asking before tools', async () => {
    const { spawner, calls } = fakeAgent({ vibe: true, refuseMode: true });
    await expect(
      collect(acpAdapter(VIBE, cwd, spawner).send(req({ model: 'large' }))),
    ).rejects.toMatchObject({
      info: { kind: 'server' },
    });
    expect(calls[0]?.received.some((m) => m.method === 'session/prompt')).toBe(false);
  });

  it('stop or pause while the CLI is still starting ends the answer at once', async () => {
    const { spawner, calls } = fakeAgent({ hang: true });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    const t0 = performance.now();
    await expect(
      collect(acpAdapter(COPILOT, cwd, spawner).send(req({ signal: stop.signal }))),
    ).resolves.toEqual([]);
    expect(performance.now() - t0).toBeLessThan(2000); // not the 60 s setup limit
    expect(calls[0]?.received.map((m) => m.method)).toEqual(['initialize']);
  });

  it('a model the agent does not offer is refused before the prompt', async () => {
    const { spawner, calls } = fakeAgent({ vibe: true });
    await expect(
      collect(acpAdapter(VIBE, cwd, spawner).send(req({ model: 'unknown-x' }))),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    expect(calls[0]?.received.some((m) => m.method === 'session/prompt')).toBe(false);
  });
});
