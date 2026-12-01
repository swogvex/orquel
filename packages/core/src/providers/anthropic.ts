import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo, Support } from '@orquel/ipc-contract';
import { withRegistry } from './registry';
import {
  errorFromStatus,
  limitsFrom,
  ProviderError,
  unknownModel,
  type ProviderAdapter,
  type StreamPart,
} from './types';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** Used only when the Models API did not say how long an answer may be. */
const DEFAULT_MAX_TOKENS = 8192;

const limits = (headers: Headers) =>
  limitsFrom(headers, 'anthropic-ratelimit-requests-limit', 'anthropic-ratelimit-tokens-limit');

const yesNo = (cap: { supported: boolean } | null | undefined): Support =>
  cap ? (cap.supported ? 'supported' : 'unsupported') : 'unknown';

/** Model info from the Models API, which reports capabilities live. */
export function toModelInfo(m: Anthropic.ModelInfo): ModelInfo {
  const caps = m.capabilities;
  const info: ModelInfo = {
    ...unknownModel(m.id, m.display_name || m.id),
    contextTokens: m.max_input_tokens,
    maxOutputTokens: m.max_tokens,
    // Deprecated models still answer but are closed to new users: behind "show all".
    tier: m.lifecycle === 'active' ? 'main' : 'more',
  };
  if (caps) {
    info.source = 'live';
    info.imageIn = yesNo(caps.image_input);
    info.files = yesNo(caps.pdf_input);
    info.webSearch = yesNo(caps.server_tools?.web_search);
    info.reasoning =
      caps.thinking?.supported || caps.effort?.supported ? 'supported' : 'unsupported';
    info.efforts = caps.effort?.supported
      ? EFFORTS.filter((level) => caps.effort[level]?.supported)
      : [];
  }
  return withRegistry('anthropic', info);
}

/** Turns SDK errors into ProviderError; aborts pass through untouched. */
function mapError(error: unknown): unknown {
  if (error instanceof Anthropic.APIUserAbortError) return error;
  if (error instanceof Anthropic.APIConnectionError && error.cause instanceof ProviderError)
    return error.cause;
  if (error instanceof Anthropic.APIConnectionTimeoutError) return ProviderError.of('timeout');
  if (error instanceof Anthropic.APIConnectionError) return ProviderError.of('network');
  if (error instanceof Anthropic.APIError && typeof error.status === 'number')
    return errorFromStatus(error.status, error.headers, undefined, error.message);
  // Errors sent inside the stream (e.g. overloaded) arrive without an HTTP status.
  if (error instanceof Anthropic.APIError)
    return errorFromStatus(
      /overloaded/i.test(error.message) ? 529 : 500,
      undefined,
      undefined,
      error.message,
    );
  return error;
}

export function anthropicAdapter(fetchImpl: typeof fetch): ProviderAdapter {
  const client = (key: string | null, maxRetries: number) => {
    if (!key) throw ProviderError.of('auth');
    return new Anthropic({ apiKey: key, fetch: fetchImpl, maxRetries, timeout: 60_000 });
  };

  return {
    async listModels(key, signal) {
      try {
        const { data: page, response } = await client(key, 0)
          .models.list({ limit: 100 }, { signal })
          .withResponse();
        const models: ModelInfo[] = [];
        for await (const m of page) if (m.lifecycle !== 'retired') models.push(toModelInfo(m));
        return { models, limits: limits(response.headers) };
      } catch (error) {
        throw mapError(error);
      }
    },

    async *send({ key, model, info, messages, effort, signal }) {
      const useEffort = effort !== null && (info?.efforts.includes(effort) ?? false);
      let stream;
      try {
        const res = await client(key, 2)
          .messages.create(
            {
              model,
              max_tokens: info?.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
              messages,
              stream: true,
              // The model decides how much to think; effort sets how hard it tries.
              ...(useEffort
                ? {
                    thinking: { type: 'adaptive', display: 'summarized' },
                    output_config: { effort: effort as (typeof EFFORTS)[number] },
                  }
                : {}),
            },
            { signal },
          )
          .withResponse();
        stream = res.data;
        const l = limits(res.response.headers);
        if (l) yield { type: 'limits', limits: l } satisfies StreamPart;
      } catch (error) {
        throw mapError(error);
      }

      let input = 0;
      let output = 0;
      let stopReason = 'end';
      try {
        for await (const event of stream) {
          if (event.type === 'message_start') input = event.message.usage.input_tokens;
          else if (event.type === 'content_block_delta') {
            if (event.delta.type === 'text_delta') yield { type: 'text', delta: event.delta.text };
            else if (event.delta.type === 'thinking_delta')
              yield { type: 'reasoning', delta: event.delta.thinking };
          } else if (event.type === 'message_delta') {
            output = event.usage.output_tokens;
            if (event.delta.stop_reason)
              stopReason = event.delta.stop_reason === 'end_turn' ? 'end' : event.delta.stop_reason;
          }
        }
      } catch (error) {
        throw mapError(error);
      }
      yield { type: 'usage', input, output };
      yield { type: 'done', stopReason };
    },
  };
}
