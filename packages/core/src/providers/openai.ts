import type { ModelInfo, ProviderId } from '@orquel/ipc-contract';
import OpenAI from 'openai';
import { staticModels, withRegistry } from './registry';
import {
  errorFromStatus,
  limitsFrom,
  parseArgs,
  ProviderError,
  unknownModel,
  type LoopMessage,
  type ProviderAdapter,
  type StreamPart,
  type ToolCall,
} from './types';

type Item = OpenAI.Responses.ResponseInputItem;

/** Tool calls go back as the model's own output items, each result as a function_call_output. */
function toInput(messages: LoopMessage[]): Item[] {
  return messages.flatMap((m): Item[] =>
    m.role === 'calls'
      ? (m.raw as Item[])
      : m.role === 'result'
        ? [{ type: 'function_call_output', call_id: m.call.id, output: m.content }]
        : [m],
  );
}

/**
 * The output items to replay after tool calls. Ids are dropped (with store off nothing is kept on
 * the provider's side to point at).
 * shortcut: reasoning items are dropped too, so the model does not see its earlier reasoning in the
 * same answer; replay them with include: ['reasoning.encrypted_content'] if tool loops get worse.
 */
function replayable(output: readonly OpenAI.Responses.ResponseOutputItem[]): Item[] {
  return output.flatMap((item): Item[] => {
    if (item.type === 'function_call')
      return [
        {
          type: 'function_call',
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        },
      ];
    if (item.type === 'message')
      return [
        {
          role: 'assistant',
          content: item.content.flatMap((c) => (c.type === 'output_text' ? [c.text] : [])).join(''),
        },
      ];
    return [];
  });
}

// shortcut: the Models API does not say which models can chat, so ids of known non-chat families
// are hidden; anything else is listed with unknown capabilities. Revisit if OpenAI adds a type field.
const NOT_CHAT =
  /(embed|tts|whisper|transcribe|dall-e|image|moderation|realtime|audio|sora|live|translate|davinci|babbage|search-preview|imagine|video)/;

const limits = (headers: Headers) =>
  limitsFrom(headers, 'x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens');

/** SDK errors (shared by every OpenAI-SDK adapter) → ProviderError; aborts pass through. */
export function mapError(error: unknown): unknown {
  if (error instanceof OpenAI.APIUserAbortError) return error;
  // Our own refusals (size cap, redirects) arrive wrapped as a connection error: keep the reason.
  if (error instanceof OpenAI.APIConnectionError && error.cause instanceof ProviderError)
    return error.cause;
  if (error instanceof OpenAI.APIConnectionTimeoutError) return ProviderError.of('timeout');
  if (error instanceof OpenAI.APIConnectionError) return ProviderError.of('network');
  if (error instanceof OpenAI.APIError && typeof error.status === 'number')
    return errorFromStatus(error.status, error.headers, error.code, error.message);
  // Errors sent inside the stream arrive as an APIError without an HTTP status.
  if (error instanceof OpenAI.APIError) return streamError(error.code ?? null, error.message);
  return error;
}

/** An error sent inside the stream (after HTTP 200): mapped by its code, like an HTTP error. */
export function streamError(code: string | null, message: string) {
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

interface ResponsesConfig {
  provider: ProviderId;
  /** Omitted = OpenAI's own API. */
  baseURL?: string;
  /** Some providers serve the Responses format on another path (Perplexity: /agent). */
  path?: string;
  /** OpenAI keeps responses unless told not to; others do not take the field. */
  storeFalse?: boolean;
  /** The models endpoint may be missing (404): then the dated list from the provider's docs. */
  staticFallback?: boolean;
}

/**
 * Providers that speak the Responses API (OpenAI, xAI, Perplexity's Agent API): streaming text,
 * reasoning summaries, usage and in-stream errors. Effort is sent only for documented levels.
 */
export function responsesAdapter(fetchImpl: typeof fetch, cfg: ResponsesConfig): ProviderAdapter {
  // shortcut: the SDK always posts to /responses; for a provider on another path the request URL
  // is rewritten here. Replace with the SDK's own option if it ever gets one.
  const routed: typeof fetch = cfg.path
    ? (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        return fetchImpl(url.replace(/\/responses(?=$|\?)/, cfg.path ?? '/responses'), init);
      }
    : fetchImpl;
  const client = (key: string | null, maxRetries: number) => {
    if (!key) throw ProviderError.of('auth');
    return new OpenAI({
      apiKey: key,
      fetch: routed,
      maxRetries,
      timeout: 60_000,
      ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
    });
  };

  return {
    async listModels(key, signal) {
      try {
        const { data: page, response } = await client(key, 0)
          .models.list({ signal })
          .withResponse();
        const models: ModelInfo[] = [];
        for await (const m of page)
          // Only models the docs list as current are main; deprecated ones and variants are "more".
          if (!NOT_CHAT.test(m.id))
            models.push(withRegistry(cfg.provider, { ...unknownModel(m.id), tier: 'more' }));
        models.sort((a, b) => a.id.localeCompare(b.id));
        return { models, limits: limits(response.headers) };
      } catch (error) {
        const mapped = mapError(error);
        // The key was accepted but there is no list here: use the documented one.
        if (
          cfg.staticFallback &&
          mapped instanceof ProviderError &&
          mapped.info.kind === 'not_found'
        )
          return { models: staticModels(cfg.provider), limits: null };
        throw mapped;
      }
    },

    async *send({ key, model, info, messages, effort, signal, tools, system }) {
      const useEffort = effort !== null && (info?.efforts.includes(effort) ?? false);
      let stream;
      try {
        const res = await client(key, 2)
          .responses.create(
            {
              model,
              input: toInput(messages),
              ...(system ? { instructions: system } : {}),
              stream: true,
              ...(tools?.length
                ? {
                    tools: tools.map((t) => ({
                      type: 'function' as const,
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                      strict: false,
                    })),
                  }
                : {}),
              // Nothing is kept on OpenAI's side; the conversation lives on this PC.
              ...(cfg.storeFalse ? { store: false } : {}),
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
            // A malformed event without output means no calls, never a crash.
            const output = event.response.output ?? [];
            const calls: ToolCall[] = output.flatMap((item) =>
              item.type === 'function_call'
                ? [{ id: item.call_id, name: item.name, args: parseArgs(item.arguments) }]
                : [],
            );
            if (calls.length && !reason) {
              yield { type: 'calls', raw: replayable(output), calls };
              yield { type: 'done', stopReason: 'tool_use' };
              return;
            }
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

export const openaiAdapter = (fetchImpl: typeof fetch) =>
  responsesAdapter(fetchImpl, { provider: 'openai', storeFalse: true });
