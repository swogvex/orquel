import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { acpAdapter, COPILOT } from './acp';
import type { Spawner } from './cli';
import type { SendRequest, StreamPart } from './types';

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

/** A fake ACP agent: answers initialize, session/new and session/prompt like Copilot CLI does. */
function fakeAgent(
  opts: {
    models?: string[];
    chunks?: string[];
    newError?: string;
    missing?: boolean;
    ask?: boolean;
  } = {},
) {
  const calls: { args: string[]; received: Msg[] }[] = [];
  const spawner: Spawner = (_bin, args) => {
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
    const call = { args, received: [] as Msg[] };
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
        if (m.method === 'initialize')
          out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
        else if (m.method === 'session/new')
          out(
            opts.newError
              ? { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: opts.newError } }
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
        else if (m.method === 'session/prompt') {
          if (opts.ask)
            out({
              jsonrpc: '2.0',
              id: 99,
              method: 'session/request_permission',
              params: { sessionId: 's1' },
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
    const { models } = await acpAdapter(COPILOT, () => '.', spawner).listModels(null);
    expect(models.map((m) => [m.id, m.name])).toEqual([
      ['auto', 'AUTO'],
      ['gpt-6-sol', 'GPT-6-SOL'],
    ]);
    expect(models[0]?.tools).toBe('unknown');
  });

  it('streams the answer with every tool off, the model from the list and nothing else', async () => {
    const { spawner, calls } = fakeAgent();
    const parts = await collect(
      acpAdapter(COPILOT, () => '.', spawner).send(req({ model: 'gpt-6-sol' })),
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
    expect(args.slice(-2)).toEqual(['--model', 'gpt-6-sol']);
    const init = received.find((m) => m.method === 'initialize');
    expect(init?.params).toMatchObject({
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    expect(received.find((m) => m.method === 'session/prompt')?.params).toMatchObject({
      prompt: [{ type: 'text', text: 'name?' }],
    });
  });

  it('turns down every permission the agent asks for', async () => {
    const { spawner, calls } = fakeAgent({ ask: true });
    await collect(acpAdapter(COPILOT, () => '.', spawner).send(req()));
    const reply = calls[0]?.received.find((m) => m.id === 99);
    expect(reply?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('never turns a page value into a flag', async () => {
    const { spawner, calls } = fakeAgent();
    await expect(
      collect(acpAdapter(COPILOT, () => '.', spawner).send(req({ model: '--allow-all' }))),
    ).rejects.toMatchObject({
      info: { kind: 'not_found' },
    });
    expect(calls).toHaveLength(0);
  });

  it('maps the cli errors to the usual kinds', async () => {
    const run = (newError: string) =>
      collect(acpAdapter(COPILOT, () => '.', fakeAgent({ newError }).spawner).send(req()));
    await expect(
      run('session construction failed: Model "x" is not available.'),
    ).rejects.toMatchObject({ info: { kind: 'not_found' } });
    await expect(run('No authentication information found')).rejects.toMatchObject({
      info: { kind: 'auth' },
    });
    await expect(run('premium request quota exceeded')).rejects.toMatchObject({
      info: { kind: 'rate_limit' },
    });
    await expect(
      acpAdapter(COPILOT, () => '.', fakeAgent({ missing: true }).spawner).listModels(null),
    ).rejects.toMatchObject({ info: { kind: 'unavailable' } });
  });
});
