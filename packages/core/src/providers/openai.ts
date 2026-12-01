import OpenAI from 'openai';
import { withRegistry } from './registry';
import {
  errorFromStatus,
  limitsFrom,
  ProviderError,
  unknownModel,
  type ProviderAdapter,
  type StreamPart,
} from './types';

// shortcut: the Models API does not say which models can chat, so ids of known non-chat families
// are hidden; anything else is listed with unknown capabilities. Revisit if OpenAI adds a type field.
const NOT_CHAT =
  /(embed|tts|whisper|transcribe|dall-e|image|moderation|realtime|audio|sora|live|translate|davinci|babbage|search-preview)/;

const limits = (headers: Headers) =>
  limitsFrom(headers, 'x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens');

function mapError(error: unknown): unknown {
  if (error instanceof OpenAI.APIUserAbortError) return error;
  if (error instanceof OpenAI.APIConnectionTimeoutError) return ProviderError.of('timeout');
  if (error instanceof OpenAI.APIConnectionError) return ProviderError.of('network');
  if (error instanceof OpenAI.APIError && typeof error.status === 'number')
    return errorFromStatus(error.status, error.headers, error.code, error.message);
  // Errors sent inside the stream arrive as an APIError without an HTTP status.
  if (error instanceof OpenAI.APIError) return streamError(error.code ?? null, error.message);
  return error;
}

/** An error sent inside the stream (after HTTP 200): mapped by its code, like an HTTP error. */
function streamError(code: string | null, message: string) {
  const status =
    code === 'insufficient_quota' || code === 'rate_limit_exceeded'
      ? 429
      : code === 'model_not_found'
        ? 404
        : code === 'invalid_prompt' || code === 'context_length_exceeded'
          ? 400
          : 500;
  // Mapped like the matching HTTP error, but no HTTP status is claimed: the request itself got 200.
  const { kind } = errorFromStatus(status, undefined, code, message).info;
  return ProviderError.of(kind, null, null, message);
}

export function openaiAdapter(fetchImpl: typeof fetch): ProviderAdapter {
  const client = (key: string | null, maxRetries: number) => {
    if (!key) throw ProviderError.of('auth');
    return new OpenAI({ apiKey: key, fetch: fetchImpl, maxRetries, timeout: 60_000 });
  };

  return {
    async listModels(key, signal) {
      try {
        const { data: page, response } = await client(key, 0)
          .models.list({ signal })
          .withResponse();
        const models = [];
        for await (const m of page)
          // Only models the docs list as current are main; deprecated ones and variants are "more".
          if (!NOT_CHAT.test(m.id))
            models.push(withRegistry('openai', { ...unknownModel(m.id), tier: 'more' }));
        models.sort((a, b) => a.id.localeCompare(b.id));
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
          .responses.create(
            {
              model,
              input: messages,
              stream: true,
              // Nothing is kept on OpenAI's side; the conversation lives on this PC.
              store: false,
              ...(useEffort
                ? { reasoning: { effort: effort as OpenAI.ReasoningEffort, summary: 'auto' } }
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

      try {
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta')
            yield { type: 'text', delta: event.delta };
          else if (event.type === 'response.reasoning_summary_text.delta')
            yield { type: 'reasoning', delta: event.delta };
          else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
            const usage = event.response.usage;
            if (usage)
              yield { type: 'usage', input: usage.input_tokens, output: usage.output_tokens };
            const reason = event.response.incomplete_details?.reason;
            yield {
              type: 'done',
              stopReason: reason === 'max_output_tokens' ? 'max_tokens' : (reason ?? 'end'),
            };
            return;
          } else if (event.type === 'response.failed' || event.type === 'error') {
            const err = event.type === 'error' ? event : event.response.error;
            throw streamError(err?.code ?? null, err?.message ?? '');
          }
        }
      } catch (error) {
        throw mapError(error);
      }
      yield { type: 'done', stopReason: 'end' };
    },
  };
}
