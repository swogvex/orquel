import { checkBaseUrl, QWEN_REGIONS } from '@orquel/ipc-contract';
import { describe, expect, it } from 'vitest';
import { compatAdapter, mistralModels, openRouterModels } from './compat';
import { googleAdapter } from './google';
import { responsesAdapter } from './openai';
import { ProviderError, type StreamPart } from './types';

// Recorded response shapes from each provider's API reference (checked 2026-12-01). No network.

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
const fakeFetch =
  (route: Route): typeof fetch =>
  async (input, init = {}) =>
    route(new URL(input instanceof Request ? input.url : String(input)), init);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
const collect = async (parts: AsyncIterable<StreamPart>) => {
  const out: StreamPart[] = [];
  for await (const p of parts) out.push(p);
  return out;
};
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof ProviderError ? error.info : String(error);
  }
};
const base = {
  key: 'sk-test-key-123',
  baseUrl: null,
  info: undefined,
  messages: [{ role: 'user' as const, content: 'hola' }],
  effort: null,
  signal: new AbortController().signal,
};

describe('openrouter catalogue', () => {
  const now = 1_800_000_000;
  const model = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id.toUpperCase(),
    created: now - 30 * 24 * 3600,
    context_length: 200_000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    pricing: { prompt: '0.000003', completion: '0.000015' },
    top_provider: { max_completion_tokens: 64_000 },
    supported_parameters: ['tools', 'reasoning'],
    ...extra,
  });

  it('reads capabilities, marks free models and keeps the main list short', () => {
    const models = openRouterModels(
      [
        model('anthropic/claude-sonnet-5-5'),
        model('meta-llama/llama-5-8b:free', { pricing: { prompt: '0', completion: '0' } }),
        model('someone/old-model', { created: now - 3 * 365 * 24 * 3600 }),
        model('somelab/image-only', {
          architecture: { input_modalities: ['text'], output_modalities: ['image'] },
        }),
      ],
      now,
    );
    expect(models.map((m) => [m.id, m.tier, m.free])).toEqual([
      ['anthropic/claude-sonnet-5-5', 'main', false],
      ['meta-llama/llama-5-8b:free', 'main', true],
      ['someone/old-model', 'more', false],
    ]);
    expect(models[0]).toMatchObject({
      imageIn: 'supported',
      files: 'unsupported',
      tools: 'supported',
      reasoning: 'supported',
      efforts: ['low', 'medium', 'high'],
      contextTokens: 200_000,
      maxOutputTokens: 64_000,
      source: 'live',
    });
  });
});

describe('mistral catalogue', () => {
  it('lists chat models only, with "-latest" aliases as main', () => {
    const models = mistralModels([
      {
        id: 'mistral-large-latest',
        capabilities: { completion_chat: true, function_calling: true, vision: true },
        max_context_length: 256_000,
        deprecation: null,
      },
      { id: 'mistral-large-2511', capabilities: { completion_chat: true }, deprecation: null },
      { id: 'mistral-embed', capabilities: { embedding: true } },
      {
        id: 'old-latest',
        capabilities: { completion_chat: true },
        deprecation: '2026-01-01T00:00:00Z',
      },
    ]);
    expect(models.map((m) => [m.id, m.tier])).toEqual([
      ['mistral-large-latest', 'main'],
      ['mistral-large-2511', 'more'],
      ['old-latest', 'more'],
    ]);
    expect(models[0]).toMatchObject({
      imageIn: 'supported',
      tools: 'supported',
      contextTokens: 256_000,
    });
  });
});

describe('chat completions adapter', () => {
  it('streams reasoning_content, text, the stop reason and usage, and sends the effort', async () => {
    let body: Record<string, unknown> = {};
    const adapter = compatAdapter(
      fakeFetch(async (url, init) => {
        expect(url.href).toBe('https://api.deepseek.com/chat/completions');
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return sse([
          {
            id: '1',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'm',
            choices: [{ index: 0, delta: { reasoning_content: 'hmm' }, finish_reason: null }],
          },
          {
            id: '1',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'm',
            choices: [{ index: 0, delta: { content: 'Hola' }, finish_reason: null }],
          },
          {
            id: '1',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'm',
            choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
          },
          {
            id: '1',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'm',
            choices: [],
            usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
          },
        ]);
      }),
      {
        provider: 'deepseek',
        baseURL: 'https://api.deepseek.com',
        usage: true,
        effort: (level) => ({ reasoning_effort: level }),
      },
    );
    const info = {
      id: 'deepseek-flash',
      name: 'deepseek-flash',
      contextTokens: null,
      maxOutputTokens: null,
      imageIn: 'unknown' as const,
      files: 'unknown' as const,
      tools: 'unknown' as const,
      reasoning: 'supported' as const,
      webSearch: 'unknown' as const,
      efforts: ['none', 'low', 'high', 'max'],
      source: 'registry' as const,
      checkedAt: '2026-12-01',
      tier: 'main' as const,
      params: null,
      free: null,
      price: null,
    };
    const parts = await collect(
      adapter.send({ ...base, model: 'deepseek-flash', info, effort: 'high' }),
    );
    expect(body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: 'high',
    });
    expect(parts).toEqual([
      { type: 'reasoning', delta: 'hmm' },
      { type: 'text', delta: 'Hola' },
      { type: 'usage', input: 9, output: 4 },
      { type: 'done', stopReason: 'max_tokens' },
    ]);
  });

  it('reads the request and token limits when the provider sends them, none otherwise', async () => {
    const limited = { 'x-ratelimit-limit-requests': '500', 'x-ratelimit-limit-tokens': '30000' };
    const adapter = compatAdapter(
      fakeFetch((url) => {
        const res =
          url.pathname === '/models'
            ? json({ object: 'list', data: [{ id: 'grok-5', object: 'model' }] })
            : sse([{ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }]);
        for (const [k, v] of Object.entries(limited)) res.headers.set(k, v);
        return res;
      }),
      { provider: 'xai', baseURL: 'https://api.x.ai/v1' },
    );
    expect((await adapter.listModels('xai-test-key')).limits).toMatchObject({
      requests: 500,
      tokens: 30_000,
    });
    const parts = await collect(adapter.send({ ...base, model: 'grok-5' }));
    expect(parts[0]).toMatchObject({ type: 'limits', limits: { requests: 500, tokens: 30_000 } });

    const plain = compatAdapter(
      fakeFetch(() => json({ object: 'list', data: [{ id: 'deepseek-flash' }] })),
      { provider: 'deepseek', baseURL: 'https://api.deepseek.com' },
    );
    expect((await plain.listModels('sk-test')).limits).toBeNull();
  });

  it('reads 402 insufficient balance as no credit', async () => {
    const adapter = compatAdapter(
      fakeFetch(() =>
        json({ error: { message: 'Insufficient Balance', type: 'unknown_error' } }, 402),
      ),
      { provider: 'deepseek', baseURL: 'https://api.deepseek.com' },
    );
    expect(
      await failure(collect(adapter.send({ ...base, model: 'deepseek-flash' }))),
    ).toMatchObject({
      kind: 'credit',
    });
  });

  it('says "unavailable" when a local server is not running, and uses the account address', async () => {
    const lmstudio = compatAdapter(
      fakeFetch(() => Promise.reject(new TypeError('fetch failed'))),
      { provider: 'lmstudio', baseURL: 'http://127.0.0.1:1234/v1', local: true },
    );
    expect(await failure(lmstudio.listModels(null))).toMatchObject({ kind: 'unavailable' });

    const seen: string[] = [];
    const custom = compatAdapter(
      fakeFetch((url) => {
        seen.push(url.href);
        return json({
          object: 'list',
          data: [{ id: 'my-model', object: 'model' }, { id: 'nomic-embed' }],
        });
      }),
      { provider: 'custom', baseURL: null },
    );
    const { models } = await custom.listModels(null, undefined, 'http://127.0.0.1:8080/v1');
    expect(seen).toEqual(['http://127.0.0.1:8080/v1/models']);
    expect(models.map((m) => m.id)).toEqual(['my-model']);
  });
});

describe('responses adapter on another path (Perplexity Agent API)', () => {
  it('posts to /v1/agent and lists the documented models without a models endpoint', async () => {
    const urls: string[] = [];
    const adapter = responsesAdapter(
      fakeFetch((url) => {
        urls.push(url.pathname);
        // Accepted key, but no list on this path: the documented list is used.
        if (url.pathname === '/v1/models') return json({ error: { message: 'not found' } }, 404);
        return new Response(
          [
            { type: 'response.output_text.delta', delta: 'Hi', sequence_number: 1 },
            {
              type: 'response.completed',
              sequence_number: 2,
              response: {
                status: 'completed',
                incomplete_details: null,
                usage: { input_tokens: 2, output_tokens: 1 },
              },
            },
          ]
            .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }),
      {
        provider: 'perplexity',
        baseURL: 'https://api.perplexity.ai/v1',
        path: '/agent',
        staticFallback: true,
      },
    );
    const { models } = await adapter.listModels('pplx-test-key');
    expect(models.map((m) => m.id)).toContain('perplexity/sonar');
    expect(models.find((m) => m.id === 'perplexity/sonar')).toMatchObject({
      webSearch: 'supported',
      tier: 'main',
    });
    const parts = await collect(adapter.send({ ...base, model: 'perplexity/sonar' }));
    expect(urls).toEqual(['/v1/models', '/v1/agent']);
    expect(parts.at(-1)).toEqual({ type: 'done', stopReason: 'end' });
  });
});

describe('gemini adapter', () => {
  it('lists text models with documented levels and free tier, and streams thoughts apart', async () => {
    let request: Record<string, unknown> = {};
    const adapter = googleAdapter(
      fakeFetch(async (url, init) => {
        if (url.pathname.endsWith('/models'))
          return json({
            models: [
              {
                name: 'models/gemini-3.8-flash',
                displayName: 'Gemini 3.8 Flash',
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
                supportedGenerationMethods: ['generateContent', 'countTokens'],
                thinking: true,
              },
              { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
              {
                name: 'models/gemini-old-exp',
                displayName: 'Old',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          });
        request = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          [
            {
              candidates: [
                { content: { role: 'model', parts: [{ text: 'thinking…', thought: true }] } },
              ],
            },
            {
              candidates: [
                { content: { role: 'model', parts: [{ text: 'Hola' }] }, finishReason: 'STOP' },
              ],
              usageMetadata: {
                promptTokenCount: 5,
                candidatesTokenCount: 2,
                thoughtsTokenCount: 3,
              },
            },
          ]
            .map((e) => `data: ${JSON.stringify(e)}\n\n`)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }),
    );
    const { models } = await adapter.listModels('AIza-test-key');
    expect(models.map((m) => [m.id, m.tier, m.free])).toEqual([
      ['gemini-3.8-flash', 'main', true],
      ['gemini-old-exp', 'more', null],
    ]);
    expect(models[0]).toMatchObject({
      efforts: ['low', 'medium', 'high'],
      contextTokens: 1048576,
      reasoning: 'supported',
    });
    const parts = await collect(
      adapter.send({
        ...base,
        key: 'AIza-test-key',
        model: 'gemini-3.8-flash',
        info: models[0],
        effort: 'high',
      }),
    );
    expect(request).toMatchObject({
      generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } },
    });
    expect(parts).toEqual([
      { type: 'reasoning', delta: 'thinking…' },
      { type: 'text', delta: 'Hola' },
      { type: 'usage', input: 5, output: 5 },
      { type: 'done', stopReason: 'end' },
    ]);
  });
});

describe('wrong keys are recognised even where the list is public or the answer is 400', () => {
  it('openrouter checks the key on /key; gemini and xai say 400 "key not valid"', async () => {
    const openrouter = compatAdapter(
      fakeFetch((url) =>
        url.pathname.endsWith('/key')
          ? json({ error: { message: 'Invalid API key', code: 401 } }, 401)
          : json({ data: [] }),
      ),
      { provider: 'openrouter', baseURL: 'https://openrouter.ai/api/v1', verifyPath: '/key' },
    );
    expect(await failure(openrouter.listModels('sk-or-bad-key'))).toMatchObject({ kind: 'auth' });
    const gemini = googleAdapter(
      fakeFetch(() =>
        json(
          {
            error: {
              code: 400,
              message: 'API key not valid. Please pass a valid API key.',
              status: 'INVALID_ARGUMENT',
            },
          },
          400,
        ),
      ),
    );
    expect(await failure(gemini.listModels('AIza-bad'))).toMatchObject({
      kind: 'auth',
      status: 400,
    });
  });
});

describe('account addresses', () => {
  it('only lets keys travel over https, or plain http on this PC', () => {
    expect(checkBaseUrl('openai', null)).toBe(true);
    expect(checkBaseUrl('openai', 'https://evil.example/v1')).toBe(false);
    expect(checkBaseUrl('qwen', QWEN_REGIONS.singapore)).toBe(true);
    expect(
      checkBaseUrl('qwen', 'https://ws-123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'),
    ).toBe(true);
    expect(checkBaseUrl('qwen', 'https://aliyuncs.com.evil.example/v1')).toBe(false);
    expect(checkBaseUrl('custom', 'https://api.groq.com/openai/v1')).toBe(true);
    expect(checkBaseUrl('custom', 'http://127.0.0.1:8080/v1')).toBe(true);
    expect(checkBaseUrl('custom', 'http://192.168.1.10:8080/v1')).toBe(false);
    expect(checkBaseUrl('custom', 'https://user:pass@host/v1')).toBe(false);
    expect(checkBaseUrl('custom', null)).toBe(false);
    // https to the local network or cloud metadata is refused; https on this PC is fine.
    for (const bad of [
      'https://169.254.169.254/v1',
      'https://10.0.0.5/v1',
      'https://192.168.1.2/v1',
      'https://172.20.0.1/v1',
      'https://[fd00::1]/v1',
    ])
      expect(checkBaseUrl('custom', bad)).toBe(false);
    expect(checkBaseUrl('custom', 'https://127.0.0.1:8443/v1')).toBe(true);
  });
});
