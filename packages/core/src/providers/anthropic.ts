import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo, Support } from '@orquel/ipc-contract';
import { withRegistry } from './registry';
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

/** Tool calls go back as the model's own blocks; all results of one turn share one user message. */
function toMessages(messages: LoopMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    if (m.role === 'calls')
      out.push({ role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] });
    else if (m.role === 'result') {
      const block: Anthropic.ToolResultBlockParam = {
        type: 'tool_result',
        tool_use_id: m.call.id,
        content: m.content,
      };
      const last = out.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else out.push(m);
  }
  return out;
}

type Block = Record<string, unknown> & { type: string };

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

    async *send({ key, model, info, messages, effort, signal, tools, system }) {
      const useEffort = effort !== null && (info?.efforts.includes(effort) ?? false);
      let stream;
      try {
        const res = await client(key, 2)
          .messages.create(
            {
              model,
              max_tokens: info?.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
              messages: toMessages(messages),
              ...(system ? { system } : {}),
              stream: true,
              ...(tools?.length
                ? {
                    tools: tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      input_schema: t.parameters as Anthropic.Tool.InputSchema,
                    })),
                  }
                : {}),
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
      // The answer's blocks, rebuilt from the stream: replayed as is when the model calls tools.
      const blocks: Block[] = [];
      const json: string[] = [];
      try {
        for await (const event of stream) {
          if (event.type === 'message_start') input = event.message.usage.input_tokens;
          else if (event.type === 'content_block_start') {
            blocks[event.index] = { ...(event.content_block as unknown as Block) };
            json[event.index] = '';
          } else if (event.type === 'content_block_delta') {
            const block = blocks[event.index];
            const d = event.delta;
            if (d.type === 'text_delta') {
              if (block) block['text'] = `${String(block['text'] ?? '')}${d.text}`;
              yield { type: 'text', delta: d.text };
            } else if (d.type === 'thinking_delta') {
              if (block) block['thinking'] = `${String(block['thinking'] ?? '')}${d.thinking}`;
              yield { type: 'reasoning', delta: d.thinking };
            } else if (d.type === 'signature_delta' && block)
              block['signature'] = `${String(block['signature'] ?? '')}${d.signature}`;
            else if (d.type === 'input_json_delta') json[event.index] += d.partial_json;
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
      if (stopReason === 'tool_use') {
        const raw = blocks.flatMap((b, i): Block[] => {
          if (!b) return [];
          if (b.type !== 'tool_use') return [b];
          // Text and citations stay; the parsed input replaces the empty one the start carried.
          const input = parseArgs(json[i] ?? '') ?? {};
          return [{ type: 'tool_use', id: b['id'], name: b['name'], input }];
        });
        const calls: ToolCall[] = raw
          .filter((b) => b.type === 'tool_use')
          .map((b) => ({ id: String(b['id']), name: String(b['name']), args: b['input'] }));
        yield { type: 'calls', raw, calls };
      }
      yield { type: 'done', stopReason };
    },
  };
}
