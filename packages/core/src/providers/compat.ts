import type { ModelInfo, ProviderId, Support } from '@orquel/ipc-contract';
import OpenAI from 'openai';
import { mapError } from './openai';
import { SNAPSHOT, withRegistry } from './registry';
import {
  limitsFrom,
  parseArgs,
  ProviderError,
  unknownModel,
  type LoopMessage,
  type ProviderAdapter,
  type StreamPart,
} from './types';

/** Ids that name embedding, speech, image or moderation models: they cannot chat. */
const NOT_CHAT =
  /(embed|rerank|tts|whisper|transcri|speech|moderation|ocr|image-gen|dall-e|imagen|sora|video|audio-preview)/i;

type Raw = Record<string, unknown>;
/** OpenAI's header names; providers that do not send them simply report no limits. */
const limits = (headers: Headers) =>
  limitsFrom(headers, 'x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens');
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const yesNo = (v: boolean): Support => (v ? 'supported' : 'unsupported');

/** Plain list: no capabilities reported, dated copies behind "show all". */
function basicModels(provider: ProviderId, raw: Raw[]): ModelInfo[] {
  return raw
    .map((m) => str(m['id']))
    .filter((id) => id && id.length <= 200 && !NOT_CHAT.test(id))
    .map((id) =>
      withRegistry(provider, { ...unknownModel(id), tier: SNAPSHOT.test(id) ? 'more' : 'main' }),
    );
}

/** Labs whose recent models are shown by default on OpenRouter (the rest via search / show all). */
const MAJOR_LABS =
  /^(anthropic|openai|google|x-ai|deepseek|mistralai|qwen|moonshotai|meta-llama|perplexity)\//;
/** "Recent" for the default list: half a year, so the list stays short as labs ship. */
const RECENT_S = 183 * 24 * 3600;

/** OpenRouter prices are USD per token as strings; routers with a variable price send "-1". */
function perMillion(price: Raw): ModelInfo['price'] {
  const input = Number(price['prompt']);
  const output = Number(price['completion']);
  const ok = (n: number) => Number.isFinite(n) && n >= 0;
  return ok(input) && ok(output) && typeof price['prompt'] === 'string'
    ? { input: input * 1_000_000, output: output * 1_000_000 }
    : null;
}

/**
 * OpenRouter reports, per model: modalities, supported parameters, context, output cap and prices.
 * Free = both prices "0" (or the documented ":free" variant). Main = free models plus the major labs'
 * models from the last six months, without routing variants (":batch", ":extended"…); everything else
 * waits behind "show all" and search.
 */
export function openRouterModels(raw: Raw[], now = Date.now() / 1000): ModelInfo[] {
  return raw.flatMap((m) => {
    const id = str(m['id']);
    const arch = (m['architecture'] ?? {}) as Raw;
    if (!id || id.length > 200 || !list(arch['output_modalities']).includes('text')) return [];
    const params = list(m['supported_parameters']);
    const inputs = list(arch['input_modalities']);
    const price = (m['pricing'] ?? {}) as Raw;
    const free = id.endsWith(':free') || (price['prompt'] === '0' && price['completion'] === '0');
    const created = typeof m['created'] === 'number' ? m['created'] : 0;
    const top = (m['top_provider'] ?? {}) as Raw;
    const reasoning = params.includes('reasoning');
    // Image, music or speech generators also answer with text, but they are not chat models.
    const textOnly = list(arch['output_modalities']).every((o) => o === 'text');
    return [
      {
        ...unknownModel(id, str(m['name']).slice(0, 200) || id),
        contextTokens: num(m['context_length']),
        maxOutputTokens: num(top['max_completion_tokens']),
        imageIn: yesNo(inputs.includes('image')),
        files: yesNo(inputs.includes('file')),
        tools: yesNo(params.includes('tools')),
        reasoning: yesNo(reasoning),
        webSearch: params.includes('web_search_options') ? 'supported' : 'unknown',
        // Documented OpenRouter effort values that every reasoning model accepts.
        efforts: reasoning ? ['low', 'medium', 'high'] : [],
        source: 'live',
        free,
        price: perMillion(price),
        tier:
          textOnly &&
          (free || (MAJOR_LABS.test(id) && !id.includes(':') && now - created < RECENT_S))
            ? 'main'
            : 'more',
      },
    ];
  });
}

/**
 * Mistral reports capabilities per model. Main = the "-latest" aliases (Mistral's own way to name the
 * current version) that are not deprecated; dated versions and deprecated ones are "more".
 */
export function mistralModels(raw: Raw[]): ModelInfo[] {
  const chat = raw.filter((m) => ((m['capabilities'] ?? {}) as Raw)['completion_chat'] === true);
  const hasLatest = chat.some((m) => str(m['id']).endsWith('-latest'));
  const seen = new Set<string>();
  return chat.flatMap((m) => {
    const id = str(m['id']);
    if (!id || id.length > 200 || seen.has(id)) return [];
    seen.add(id);
    const caps = (m['capabilities'] ?? {}) as Raw;
    const current = !m['deprecation'] && (!hasLatest || id.endsWith('-latest'));
    return [
      {
        ...unknownModel(id),
        contextTokens: num(m['max_context_length']),
        imageIn: yesNo(caps['vision'] === true),
        tools: yesNo(caps['function_calling'] === true),
        reasoning: yesNo(caps['reasoning'] === true),
        source: 'live',
        tier: current ? 'main' : 'more',
      },
    ];
  });
}

interface CompatConfig {
  provider: ProviderId;
  /** Fixed address, or null = the account's own (Qwen region, custom endpoint). */
  baseURL: string | null;
  /** Runs on this PC: no key, and "nothing listening" means "not running". */
  local?: boolean;
  /** Ask for token usage in the last chunk (documented by the provider). */
  usage?: boolean;
  /** How this provider takes a reasoning effort (only documented levels reach here). */
  effort?: (level: string) => Record<string, unknown>;
  models?: (raw: Raw[]) => ModelInfo[];
  /** When the models list needs no key, this GET path proves the key works (OpenRouter: /key). */
  verifyPath?: string;
}

/** Providers that speak Chat Completions: DeepSeek, Mistral, Qwen, Kimi, OpenRouter, local servers. */
export function compatAdapter(fetchImpl: typeof fetch, cfg: CompatConfig): ProviderAdapter {
  const client = (key: string | null, baseUrl: string | null | undefined, maxRetries: number) => {
    const baseURL = cfg.baseURL ?? baseUrl;
    if (!baseURL) throw ProviderError.of('bad_request');
    // Local servers and custom endpoints may need no key; the SDK still wants one to send.
    if (!key && !cfg.local && cfg.baseURL !== null) throw ProviderError.of('auth');
    return new OpenAI({
      apiKey: key ?? 'none',
      baseURL,
      fetch: fetchImpl,
      maxRetries,
      timeout: 60_000,
    });
  };
  const fail = (error: unknown) => {
    const mapped = mapError(error);
    // On this PC, "cannot connect" means the app is not running.
    if (cfg.local && mapped instanceof ProviderError && mapped.info.kind === 'network')
      return ProviderError.of('unavailable');
    return mapped;
  };

  return {
    async listModels(key, signal, baseUrl) {
      try {
        const api = client(key, baseUrl, 0);
        if (cfg.verifyPath) await api.get(cfg.verifyPath, { signal: signal ?? null });
        const { data: page, response } = await api.models.list({ signal }).withResponse();
        const raw: Raw[] = [];
        for await (const m of page) raw.push(m as unknown as Raw);
        const models = (cfg.models ?? ((r) => basicModels(cfg.provider, r)))(raw.slice(0, 2000));
        models.sort((a, b) => a.id.localeCompare(b.id));
        return { models, limits: limits(response.headers) };
      } catch (error) {
        throw fail(error);
      }
    },

    async *send({ key, baseUrl, model, info, messages, effort, signal, tools, system }) {
      const useEffort =
        effort !== null && cfg.effort !== undefined && (info?.efforts.includes(effort) ?? false);
      let stream;
      try {
        const res = await client(key, baseUrl, 2)
          .chat.completions.create(
            {
              model,
              messages: [
                ...(system ? [{ role: 'system' as const, content: system }] : []),
                ...toChat(messages),
              ],
              stream: true,
              ...(tools?.length
                ? {
                    tools: tools.map((t) => ({
                      type: 'function' as const,
                      function: {
                        name: t.name,
                        description: t.description,
                        parameters: t.parameters,
                      },
                    })),
                  }
                : {}),
              ...(cfg.usage ? { stream_options: { include_usage: true } } : {}),
              ...(useEffort && cfg.effort ? cfg.effort(effort) : {}),
            },
            { signal },
          )
          .withResponse();
        stream = res.data;
        const l = limits(res.response.headers);
        if (l) yield { type: 'limits', limits: l } satisfies StreamPart;
      } catch (error) {
        throw fail(error);
      }

      let stopReason = 'end';
      let usage: { input: number; output: number } | null = null;
      // Kept to replay the model's turn when it calls tools.
      let said = '';
      let reasoningContent = '';
      const pending: { id: string; name: string; args: string }[] = [];
      try {
        for await (const chunk of stream) {
          const choice = chunk.choices[0];
          // Reasoning arrives under different names: reasoning_content (DeepSeek, Qwen, Kimi),
          // reasoning (OpenRouter) or reasoning_details[] (OpenRouter, structured).
          const delta = (choice?.delta ?? {}) as Raw;
          const thought =
            str(delta['reasoning_content']) ||
            str(delta['reasoning']) ||
            (Array.isArray(delta['reasoning_details'])
              ? (delta['reasoning_details'] as Raw[])
                  .map((d) => str(d['text']) || str(d['summary']))
                  .join('')
              : '');
          if (thought) yield { type: 'reasoning', delta: thought };
          reasoningContent += str(delta['reasoning_content']);
          const text = str(delta['content']);
          if (text) yield { type: 'text', delta: text };
          said += text;
          // Each call arrives in pieces, keyed by its index: id and name first, then the arguments.
          for (const piece of Array.isArray(delta['tool_calls'])
            ? (delta['tool_calls'] as Raw[])
            : []) {
            const i = Number(piece['index'] ?? pending.length);
            if (!Number.isInteger(i) || i < 0 || i > 64) continue;
            const fn = (piece['function'] ?? {}) as Raw;
            const call = (pending[i] ??= { id: '', name: '', args: '' });
            call.id ||= str(piece['id']);
            call.name ||= str(fn['name']);
            call.args += str(fn['arguments']);
          }
          if (choice?.finish_reason)
            stopReason =
              choice.finish_reason === 'length'
                ? 'max_tokens'
                : choice.finish_reason === 'tool_calls'
                  ? 'tool_use'
                  : 'end';
          if (chunk.usage)
            usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens };
        }
      } catch (error) {
        throw fail(error);
      }
      if (usage) yield { type: 'usage', ...usage };
      const calls = pending.filter(Boolean);
      // Some servers (LM Studio, gateways) end a tool call with "stop".
      if (calls.length && stopReason !== 'max_tokens') {
        const raw = {
          role: 'assistant',
          content: said || null,
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: c.args },
          })),
          // DeepSeek, Qwen and Kimi want their reasoning back in the same answer's tool loop.
          ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
        };
        yield {
          type: 'calls',
          raw,
          calls: calls.map((c) => ({ id: c.id, name: c.name, args: parseArgs(c.args) })),
        };
      }
      yield { type: 'done', stopReason };
    },
  };
}

type ChatParam = OpenAI.Chat.ChatCompletionMessageParam;
/** Tool calls go back as the model's own message, each result as a `tool` message. */
function toChat(messages: LoopMessage[]): ChatParam[] {
  return messages.map((m): ChatParam =>
    m.role === 'calls'
      ? (m.raw as ChatParam)
      : m.role === 'result'
        ? { role: 'tool', tool_call_id: m.call.id, content: m.content }
        : m,
  );
}
