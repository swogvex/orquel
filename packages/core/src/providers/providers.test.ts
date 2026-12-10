import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEvent } from '@orquel/ipc-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from '../core';
import { anthropicAdapter } from './anthropic';
import { ollamaAdapter } from './ollama';
import { openaiAdapter } from './openai';
import { createAdapters, MAX_ANSWER_CHARS, MAX_STREAMS, noRedirects, pinnedFetch } from './service';
import { ProviderError, unknownModel, type StreamPart } from './types';

// Recorded response shapes from each provider's API reference (checked 2026-12-01). No network.

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
const fakeFetch =
  (route: Route): typeof fetch =>
  async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return route(url, init);
  };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const sse = (events: { event?: string; data: unknown }[], headers: Record<string, string> = {}) =>
  new Response(
    events
      .map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream', ...headers } },
  );
const ndjson = (lines: unknown[]) =>
  new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', {
    headers: { 'content-type': 'application/x-ndjson' },
  });

const collect = async (parts: AsyncIterable<StreamPart>) => {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
};
const kindOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof ProviderError ? error.info : String(error);
  }
};
const signal = () => new AbortController().signal;
const msgs = [{ role: 'user' as const, content: 'hola' }];
const CONV = '0b5f6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

const cap = (supported: boolean) => ({ supported });
const claudeModel = (id: string, lifecycle = 'active') => ({
  id,
  type: 'model',
  display_name: id.toUpperCase(),
  created_at: '2026-01-01T00:00:00Z',
  deprecated_at: null,
  retires_at: null,
  lifecycle,
  line: null,
  max_input_tokens: 200_000,
  max_tokens: 64_000,
  capabilities: {
    batch: cap(true),
    citations: cap(true),
    code_execution: cap(true),
    context_management: {},
    effort: {
      supported: true,
      low: cap(true),
      medium: cap(true),
      high: cap(true),
      xhigh: null,
      max: cap(false),
    },
    image_input: cap(true),
    pdf_input: cap(false),
    server_tools: { supported: true, code_execution: cap(true), web_search: cap(true) },
    structured_outputs: cap(true),
    thinking: { supported: true, types: { adaptive: cap(true) } },
  },
});

describe('anthropic adapter', () => {
  it('lists live capabilities, hides retired models and reads limit headers', async () => {
    const adapter = anthropicAdapter(
      fakeFetch((url) => {
        expect(url.pathname).toBe('/v1/models');
        return json(
          {
            data: [claudeModel('claude-a'), claudeModel('claude-old', 'retired')],
            has_more: false,
            first_id: 'claude-a',
            last_id: 'claude-old',
          },
          200,
          { 'anthropic-ratelimit-requests-limit': '4000' },
        );
      }),
    );
    const { models, limits } = await adapter.listModels('sk-ant-test-key');
    expect(models.map((m) => m.id)).toEqual(['claude-a']);
    expect(models[0]?.tier).toBe('main');
    expect(models[0]).toMatchObject({
      name: 'CLAUDE-A',
      contextTokens: 200_000,
      imageIn: 'supported',
      files: 'unsupported',
      webSearch: 'supported',
      reasoning: 'supported',
      tools: 'supported', // from the dated registry
      efforts: ['low', 'medium', 'high'],
      source: 'live',
      checkedAt: '2026-12-01',
    });
    expect(limits).toMatchObject({ requests: 4000, tokens: null });
  });

  it('streams text, thinking, usage and the stop reason', async () => {
    let body: Record<string, unknown> = {};
    const adapter = anthropicAdapter(
      fakeFetch(async (_url, init) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return sse([
          {
            event: 'message_start',
            data: {
              type: 'message_start',
              message: {
                id: 'msg_1',
                type: 'message',
                role: 'assistant',
                content: [],
                model: 'claude-a',
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 12, output_tokens: 1 },
              },
            },
          },
          {
            event: 'content_block_delta',
            data: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'thinking_delta', thinking: 'hmm' },
            },
          },
          {
            event: 'content_block_delta',
            data: {
              type: 'content_block_delta',
              index: 1,
              delta: { type: 'text_delta', text: 'Ho' },
            },
          },
          {
            event: 'content_block_delta',
            data: {
              type: 'content_block_delta',
              index: 1,
              delta: { type: 'text_delta', text: 'la' },
            },
          },
          {
            event: 'message_delta',
            data: {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 5 },
            },
          },
          { event: 'message_stop', data: { type: 'message_stop' } },
        ]);
      }),
    );
    const parts = await collect(
      adapter.send({
        key: 'sk-ant-test-key',
        baseUrl: null,
        model: 'claude-a',
        info: { ...unknownModel('claude-a'), efforts: ['high'], maxOutputTokens: 1000 },
        messages: msgs,
        effort: 'high',
        signal: signal(),
      }),
    );
    expect(body).toMatchObject({
      max_tokens: 1000,
      output_config: { effort: 'high' },
      thinking: { type: 'adaptive' },
    });
    expect(parts).toEqual([
      { type: 'reasoning', delta: 'hmm' },
      { type: 'text', delta: 'Ho' },
      { type: 'text', delta: 'la' },
      { type: 'usage', input: 12, output: 5 },
      { type: 'done', stopReason: 'end' },
    ]);
  });

  it('reads the 400 "credit balance is too low" answer as no credit', async () => {
    const adapter = anthropicAdapter(
      fakeFetch(() =>
        json(
          {
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'Your credit balance is too low to access the Anthropic API.',
            },
          },
          400,
        ),
      ),
    );
    const parts = collect(
      adapter.send({
        key: 'sk-ant-test-key',
        baseUrl: null,
        model: 'claude-a',
        info: undefined,
        messages: msgs,
        effort: null,
        signal: signal(),
      }),
    );
    expect(await kindOf(parts)).toMatchObject({ kind: 'credit', status: 400 });
  });

  it('maps HTTP errors to kinds, with retry-after', async () => {
    const failing = (status: number, headers: Record<string, string> = {}) =>
      anthropicAdapter(
        fakeFetch(() =>
          json({ type: 'error', error: { type: 'x', message: 'no' } }, status, headers),
        ),
      ).listModels('sk-ant-test-key');
    expect(await kindOf(failing(401))).toMatchObject({ kind: 'auth', status: 401 });
    expect(await kindOf(failing(402))).toMatchObject({ kind: 'credit' });
    expect(await kindOf(failing(403))).toMatchObject({ kind: 'entitlement' });
    expect(await kindOf(failing(429, { 'retry-after': '2' }))).toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 2000,
    });
    expect(await kindOf(failing(529))).toMatchObject({ kind: 'server' });
    const offline = anthropicAdapter(
      fakeFetch(() => Promise.reject(new TypeError('fetch failed'))),
    );
    expect(await kindOf(offline.listModels('sk-ant-test-key'))).toMatchObject({ kind: 'network' });
    expect(await kindOf(anthropicAdapter(fetch).listModels(null))).toMatchObject({ kind: 'auth' });
  });
});

describe('openai adapter', () => {
  it('lists chat models only, with registry capabilities where documented', async () => {
    const adapter = openaiAdapter(
      fakeFetch(() =>
        json(
          {
            object: 'list',
            data: ['gpt-6-luna', 'text-embedding-3-large', 'gpt-realtime-2.1', 'gpt-x'].map(
              (id) => ({ id, object: 'model', created: 1, owned_by: 'openai' }),
            ),
          },
          200,
          { 'x-ratelimit-limit-requests': '500', 'x-ratelimit-limit-tokens': '30000' },
        ),
      ),
    );
    const { models, limits } = await adapter.listModels('sk-test-key-123');
    expect(models.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-x']);
    // Current per the docs → shown by default; anything undocumented waits behind "show all".
    expect(models.map((m) => m.tier)).toEqual(['main', 'more']);
    expect(models[0]).toMatchObject({
      source: 'registry',
      imageIn: 'supported',
      efforts: expect.arrayContaining(['none', 'max']),
    });
    expect(models[1]).toMatchObject({ source: 'none', imageIn: 'unknown', efforts: [] });
    expect(limits).toMatchObject({ requests: 500, tokens: 30000 });
  });

  it('streams the Responses API without storing on OpenAI', async () => {
    let body: Record<string, unknown> = {};
    const adapter = openaiAdapter(
      fakeFetch(async (url, init) => {
        expect(url.pathname).toBe('/v1/responses');
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return sse([
          {
            event: 'response.output_text.delta',
            data: { type: 'response.output_text.delta', delta: 'Hi', sequence_number: 1 },
          },
          {
            event: 'response.completed',
            data: {
              type: 'response.completed',
              sequence_number: 2,
              response: {
                status: 'completed',
                incomplete_details: null,
                usage: { input_tokens: 3, output_tokens: 2 },
              },
            },
          },
        ]);
      }),
    );
    const parts = await collect(
      adapter.send({
        key: 'sk-test-key-123',
        baseUrl: null,
        model: 'gpt-x',
        info: undefined,
        messages: msgs,
        effort: 'high',
        signal: signal(),
      }),
    );
    expect(body).toMatchObject({ store: false, stream: true });
    expect(body).not.toHaveProperty('reasoning'); // effort not documented for this model
    expect(parts).toEqual([
      { type: 'text', delta: 'Hi' },
      { type: 'usage', input: 3, output: 2 },
      { type: 'done', stopReason: 'end' },
    ]);
  });

  it('tells "no credit" apart from "slow down" on 429', async () => {
    const failing = (code: string) =>
      openaiAdapter(
        fakeFetch(() => json({ error: { message: 'x', type: code, code } }, 429)),
      ).listModels('sk-test-key-123');
    expect(await kindOf(failing('insufficient_quota'))).toMatchObject({ kind: 'credit' });
    expect(await kindOf(failing('rate_limit_exceeded'))).toMatchObject({ kind: 'rate_limit' });
  });

  it('reads "no credit" and "restricted key" from errors sent inside the stream or as 401', async () => {
    // Real answer seen with an account without balance: HTTP 200, then an error event.
    const noCredit = openaiAdapter(
      fakeFetch(() =>
        sse([
          {
            event: 'error',
            data: {
              type: 'error',
              code: 'insufficient_quota',
              message: 'You have no credits remaining.',
              param: null,
              sequence_number: 1,
            },
          },
        ]),
      ),
    );
    const send = (a: ReturnType<typeof openaiAdapter>) =>
      collect(
        a.send({
          key: 'sk-test-key-123',
          baseUrl: null,
          model: 'gpt-x',
          info: undefined,
          messages: msgs,
          effort: null,
          signal: signal(),
        }),
      );
    expect(await kindOf(send(noCredit))).toMatchObject({ kind: 'credit' });
    const restricted = openaiAdapter(
      fakeFetch(() =>
        json(
          {
            error: {
              message:
                'You have insufficient permissions for this operation. Missing scopes: api.responses.write.',
              type: 'invalid_request_error',
              code: null,
            },
          },
          401,
        ),
      ),
    );
    expect(await kindOf(send(restricted))).toMatchObject({ kind: 'entitlement', status: 401 });
  });
});

describe('ollama adapter', () => {
  const ollama = (chat: () => Response) =>
    ollamaAdapter(
      fakeFetch((url, init) => {
        if (url.pathname === '/api/tags')
          return json({ models: [{ name: 'qwen3:14b' }, { name: 'nomic-embed' }] });
        if (url.pathname === '/api/show') {
          const { model } = JSON.parse(String(init.body)) as { model: string };
          return json(
            model === 'nomic-embed'
              ? { capabilities: ['embedding'] }
              : {
                  capabilities: ['completion', 'tools', 'thinking'],
                  model_info: { 'qwen3.context_length': 40960 },
                  thinking: { values: [false, true] },
                },
          );
        }
        return chat();
      }),
    );

  it('lists chat models with live capabilities and skips embedding models', async () => {
    const { models } = await ollama(() => json({})).listModels(null);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: 'qwen3:14b',
      contextTokens: 40960,
      tools: 'supported',
      imageIn: 'unsupported',
      reasoning: 'supported',
      // Boolean thinking values only switch reasoning off/on.
      efforts: ['off', 'on'],
      source: 'live',
    });
  });

  it('streams NDJSON and reports errors sent mid-stream', async () => {
    const ok = await collect(
      ollama(() =>
        ndjson([
          { message: { role: 'assistant', content: '', thinking: 'mm' }, done: false },
          { message: { role: 'assistant', content: 'Hola' }, done: false },
          {
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 7,
            eval_count: 2,
          },
        ]),
      ).send({
        key: null,
        baseUrl: null,
        model: 'qwen3:14b',
        info: undefined,
        messages: msgs,
        effort: null,
        signal: signal(),
      }),
    );
    expect(ok).toEqual([
      { type: 'reasoning', delta: 'mm' },
      { type: 'text', delta: 'Hola' },
      { type: 'usage', input: 7, output: 2 },
      { type: 'done', stopReason: 'end' },
    ]);
    const broken = collect(
      ollama(() => ndjson([{ message: { content: 'a' }, done: false }, { error: 'boom' }])).send({
        key: null,
        baseUrl: null,
        model: 'm',
        info: undefined,
        messages: msgs,
        effort: null,
        signal: signal(),
      }),
    );
    expect(await kindOf(broken)).toMatchObject({ kind: 'server' });
    const cut = collect(
      ollama(() => ndjson([{ message: { content: 'a' }, done: false }])).send({
        key: null,
        baseUrl: null,
        model: 'm',
        info: undefined,
        messages: msgs,
        effort: null,
        signal: signal(),
      }),
    );
    expect(await kindOf(cut)).toMatchObject({ kind: 'network' });
  });

  it('refuses an endless line instead of filling memory', async () => {
    const endless = collect(
      ollama(() => new Response('x'.repeat(1024 * 1024 + 10))).send({
        key: null,
        baseUrl: null,
        model: 'm',
        info: undefined,
        messages: msgs,
        effort: null,
        signal: signal(),
      }),
    );
    expect(await kindOf(endless)).toMatchObject({ kind: 'server' });
  });

  it('says "unavailable" when nothing listens on the port', async () => {
    const down = ollamaAdapter(fakeFetch(() => Promise.reject(new TypeError('ECONNREFUSED'))));
    expect(await kindOf(down.listModels(null))).toMatchObject({ kind: 'unavailable' });
  });
});

describe('provider service (through the core)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const KEY = 'a'.repeat(64);
  const ids = {
    a: '00000000-0000-4000-8000-000000000001',
    b: '00000000-0000-4000-8000-000000000002',
  };
  const stream = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  /** A core whose ollama adapter streams `chunks` (or waits until aborted when null). */
  function setup(chunks: string[] | null = ['a', 'b']) {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-prov-'));
    dirs.push(dir);
    const events: ChatEvent[] = [];
    const adapters = createAdapters(fakeFetch(() => json({}, 500)));
    adapters.ollama = {
      listModels: async () => ({ models: [], limits: null }),
      async *send({ signal: s }) {
        if (chunks === null) {
          await new Promise((_, reject) =>
            s.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            ),
          );
        }
        for (const delta of chunks ?? []) yield { type: 'text', delta };
        yield { type: 'done', stopReason: 'end' };
      },
    };
    const core = new Core(dir, KEY, undefined, (e) => events.push(e), adapters);
    core.start();
    return { core, events };
  }
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  };

  it('keeps one preferred account per provider and never stores keys', () => {
    const { core } = setup();
    core.handle({
      cmd: 'accounts.add',
      id: ids.a,
      provider: 'openai',
      alias: 'work',
      keyHint: '3f9a',
      preferred: false,
      baseUrl: null,
    });
    core.handle({
      cmd: 'accounts.add',
      id: ids.b,
      provider: 'openai',
      alias: 'home',
      keyHint: '0000',
      preferred: true,
      baseUrl: null,
    });
    let list = core.handle({ cmd: 'accounts.list' });
    expect(list.map((a) => [a.alias, a.preferred])).toEqual([
      ['work', false],
      ['home', true],
    ]);
    core.handle({ cmd: 'accounts.remove', id: ids.b });
    list = core.handle({ cmd: 'accounts.list' });
    expect(list).toEqual([
      expect.objectContaining({ alias: 'work', preferred: true, keyHint: '3f9a' }),
    ]);
    expect(() => core.handle({ cmd: 'accounts.rename', id: ids.b, alias: 'x' })).toThrow(
      'not-found',
    );
    core.close();
  });

  it('marks a key rejected after an auth answer and forgets it when the key changes', async () => {
    const { core } = setup();
    core.handle({
      cmd: 'accounts.add',
      id: ids.a,
      provider: 'openai',
      alias: 'w',
      keyHint: '1111',
      preferred: true,
      baseUrl: null,
    });
    expect(core.handle({ cmd: 'accounts.list' })[0]?.keyState).toBe('unknown');
    // The fake fetch answers 500 for everything; an auth failure comes from a missing key.
    await core.handle({
      cmd: 'accounts.test',
      provider: 'openai',
      key: null,
      baseUrl: null,
      accountId: ids.a,
    });
    expect(core.handle({ cmd: 'accounts.list' })[0]?.keyState).toBe('rejected');
    core.handle({ cmd: 'accounts.keyChanged', id: ids.a, keyHint: '2222' });
    expect(core.handle({ cmd: 'accounts.list' })[0]).toMatchObject({
      keyState: 'unknown',
      keyHint: '2222',
    });
    core.close();
  });

  it('a test with a new key saves nothing and reports the error kind', async () => {
    const { core } = setup();
    const result = await core.handle({
      cmd: 'accounts.test',
      provider: 'openai',
      key: 'sk-test-key-123',
      baseUrl: null,
      accountId: null,
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'server', status: 500, retryAfterMs: null },
    });
    expect(core.handle({ cmd: 'accounts.list' })).toEqual([]);
    core.close();
  });

  it('stops an endless answer at the size cap, as "cut short"', async () => {
    const { core, events } = setup([]);
    const big = 'x'.repeat(100_000);
    (core as unknown as { providers: { adapters: Record<string, unknown> } }).providers.adapters[
      'ollama'
    ] = {
      listModels: async () => ({ models: [], limits: null }),
      async *send() {
        for (;;) yield { type: 'text', delta: big };
      },
    };
    core.handle({
      cmd: 'accounts.add',
      id: ids.a,
      provider: 'ollama',
      alias: 'l',
      keyHint: null,
      preferred: true,
      baseUrl: null,
    });
    core.handle({
      cmd: 'chat.send',
      streamId: stream(5),
      accountId: ids.a,
      key: null,
      model: 'm',
      conversationId: CONV,
      modelName: 'm',
      text: 'hola',
      effort: null,
    });
    await until(() => events.some((e) => e.type === 'done'));
    const text = events.filter((e) => e.type === 'text').length * big.length;
    expect(text).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'max_tokens' });
    core.close();
  });

  it('refuses a non-streamed answer bigger than the cap, streams pass through', async () => {
    const big = noRedirects(
      async () =>
        new Response('x'.repeat(2000), { headers: { 'content-type': 'application/json' } }),
      1000,
    );
    expect(await kindOf(big('https://example.test/v1/models'))).toMatchObject({
      kind: 'bad_request',
    });
    const declared = noRedirects(
      async () =>
        new Response('{}', {
          headers: { 'content-type': 'application/json', 'content-length': '999999999' },
        }),
      1000,
    );
    expect(await kindOf(declared('https://example.test/v1/models'))).toMatchObject({
      kind: 'bad_request',
    });
    const stream = await noRedirects(
      async () =>
        new Response('x'.repeat(2000), { headers: { 'content-type': 'text/event-stream' } }),
      1000,
    )('https://example.test/v1/chat');
    expect((await stream.text()).length).toBe(2000);
    const small = await noRedirects(
      async () => json({ ok: 1 }),
      1000,
    )('https://example.test/v1/models');
    expect(await small.json()).toEqual({ ok: 1 });
  });

  it('never follows redirects on provider calls', async () => {
    let seen: RequestInit | undefined;
    await noRedirects(async (_input, init) => {
      seen = init;
      return json({});
    })('https://example.test/v1/models', { method: 'GET' });
    expect(seen).toMatchObject({ method: 'GET', redirect: 'error' });
  });

  it('refuses typed host names that resolve to this PC or the local network, at connect time', async () => {
    const server = createServer((_req, res) => res.writeHead(200).end('{"ok":1}'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    let calls = 0;
    // A rebinding name: public on the first answer, the local network on the next.
    const dns: Record<string, string[][]> = {
      'rebind.example': [['203.0.113.7'], ['192.168.1.1']],
      'mapped.example': [['::ffff:10.0.0.1']],
      'meta.example': [['169.254.169.254']],
      localhost: [['127.0.0.1']],
    };
    const guarded = pinnedFetch((host, done) => {
      const answers = dns[host];
      const answer =
        answers?.[Math.min(host === 'rebind.example' ? calls++ : 0, answers.length - 1)];
      if (!answer) return done(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), []);
      done(
        null,
        answer.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      );
    });
    try {
      calls = 1; // the connection sees the local answer
      for (const host of ['rebind.example', 'mapped.example', 'meta.example'])
        await expect(guarded(`http://${host}:${port}/v1/models`)).rejects.toMatchObject({
          info: { kind: 'bad_request' },
        });
      expect((await guarded(`http://localhost:${port}/v1/models`)).status).toBe(200);
      await expect(guarded(`http://unknown.example:${port}/v1/models`)).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it('streams with one done event, cancels, and caps parallel streams', async () => {
    const { core, events } = setup();
    core.handle({
      cmd: 'accounts.add',
      id: ids.a,
      provider: 'ollama',
      alias: 'local',
      keyHint: null,
      preferred: true,
      baseUrl: null,
    });
    const send = (streamId: string) =>
      core.handle({
        cmd: 'chat.send',
        streamId,
        accountId: ids.a,
        key: null,
        model: 'm',
        conversationId: CONV,
        modelName: 'm',
        text: 'hola',
        effort: null,
      });
    send(stream(1));
    await until(() => events.some((e) => e.type === 'done'));
    expect(events.map((e) => e.type)).toEqual(['text', 'text', 'done']);

    const slow = setup(null);
    slow.core.handle({
      cmd: 'accounts.add',
      id: ids.a,
      provider: 'ollama',
      alias: 'local',
      keyHint: null,
      preferred: true,
      baseUrl: null,
    });
    const sendSlow = (streamId: string) =>
      slow.core.handle({
        cmd: 'chat.send',
        streamId,
        accountId: ids.a,
        key: null,
        model: 'm',
        conversationId: CONV,
        modelName: 'm',
        text: 'hola',
        effort: null,
      });
    for (let i = 0; i < MAX_STREAMS; i++) sendSlow(stream(10 + i));
    expect(() => sendSlow(stream(99))).toThrow('busy');
    slow.core.handle({ cmd: 'chat.cancel', streamId: stream(10) });
    await until(() => slow.events.some((e) => e.type === 'done'));
    expect(slow.events).toEqual([{ streamId: stream(10), type: 'done', stopReason: 'cancelled' }]);
    slow.core.close();
    core.close();
  });
});

describe('system instructions', () => {
  it('reach each API in its own field (Anthropic system, Responses instructions, Gemini systemInstruction, chat system message)', async () => {
    const bodies: Record<string, unknown>[] = [];
    const capture = fakeFetch(async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return json({ error: { message: 'stop here' } }, 400);
    });
    const req = {
      key: 'k',
      baseUrl: null,
      model: 'm',
      info: undefined,
      messages: msgs,
      effort: null,
      signal: signal(),
      system: 'Be brief.',
    };
    const adapters = createAdapters(capture, capture);
    for (const id of ['anthropic', 'openai', 'google', 'deepseek', 'ollama'] as const)
      await kindOf(collect(adapters[id].send(req)));
    const [anthropic, openai, google, compat, ollama] = bodies;
    expect(anthropic?.['system']).toBe('Be brief.');
    expect(openai?.['instructions']).toBe('Be brief.');
    expect(JSON.stringify(google?.['systemInstruction'])).toContain('Be brief.');
    expect((compat?.['messages'] as unknown[])[0]).toEqual({
      role: 'system',
      content: 'Be brief.',
    });
    expect((ollama?.['messages'] as unknown[])[0]).toEqual({
      role: 'system',
      content: 'Be brief.',
    });
  });
});
