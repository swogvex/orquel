import type { ModelInfo } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import {
  errorFromStatus,
  ProviderError,
  unknownModel,
  type ProviderAdapter,
  type ToolCall,
} from './types';

/** Ollama's default address. 127.0.0.1, not "localhost": that can resolve to ::1 where it is not listening. */
export const OLLAMA_URL = 'http://127.0.0.1:11434';
/** Cap on models whose details are read, so a huge local library cannot stall the list. */
const MAX_MODELS = 200;
/** Longest NDJSON line accepted; anything on the port could answer, so memory stays bounded. */
const MAX_LINE = 1024 * 1024;

interface ShowResponse {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
  thinking?: { values?: unknown[] };
}

/** Model info from /api/show, which reports capabilities live. */
export function toModelInfo(name: string, show: ShowResponse): ModelInfo | null {
  const caps = show.capabilities ?? [];
  // Embedding-only models cannot chat.
  if (caps.length && !caps.includes('completion')) return null;
  const has = (c: string) =>
    caps.length ? (caps.includes(c) ? 'supported' : 'unsupported') : 'unknown';
  const context = Object.entries(show.model_info ?? {}).find(([k]) =>
    k.endsWith('.context_length'),
  )?.[1];
  return {
    ...unknownModel(name),
    contextTokens:
      Number.isInteger(context) && (context as number) > 0 ? (context as number) : null,
    imageIn: has('vision'),
    tools: has('tools'),
    reasoning: has('thinking'),
    // Ollama takes no files and has no search of its own.
    files: 'unsupported',
    webSearch: 'unsupported',
    efforts: thinkLevels(show.thinking?.values ?? []),
    source: caps.length ? 'live' : 'none',
  };
}

/**
 * Ollama's `think` values: strings are levels ("low"…); booleans only switch reasoning off/on,
 * shown as the levels "off" and "on".
 */
function thinkLevels(values: unknown[]): string[] {
  const levels = values.filter((v): v is string => typeof v === 'string').slice(0, 10);
  if (levels.length) return levels;
  return values.includes(false) && values.includes(true) ? ['off', 'on'] : [];
}

export function ollamaAdapter(fetchImpl: typeof fetch, base = OLLAMA_URL): ProviderAdapter {
  const call = async (path: string, init: RequestInit) => {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, init);
    } catch (error) {
      if ((error as Error).name === 'AbortError' || error instanceof ProviderError) throw error;
      // Nothing listening: Ollama is not installed or not running.
      throw ProviderError.of('unavailable');
    }
    if (!res.ok) throw errorFromStatus(res.status, res.headers);
    return res;
  };
  const post = (path: string, body: unknown, signal?: AbortSignal) =>
    call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? null,
    });

  return {
    async listModels(_key, signal) {
      const tags = (await (await call('/api/tags', { signal: signal ?? null })).json()) as {
        models?: { name?: unknown; details?: { parameter_size?: unknown } }[];
      };
      const listed = (tags.models ?? [])
        .filter(
          (m): m is { name: string; details?: { parameter_size?: unknown } } =>
            typeof m.name === 'string' && m.name.length > 0 && m.name.length <= 200,
        )
        .slice(0, MAX_MODELS);
      const models = await Promise.all(
        listed.map(async ({ name, details }) => {
          const show = (await (
            await post('/api/show', { model: name }, signal)
          ).json()) as ShowResponse;
          const info = toModelInfo(name, show);
          const size = details?.parameter_size;
          return info && typeof size === 'string' && size.length <= 12
            ? { ...info, params: size }
            : info;
        }),
      );
      return { models: models.filter((m): m is ModelInfo => m !== null), limits: null };
    },

    async *send({ model, info, messages, effort, signal, tools, system }) {
      const level = effort !== null && info?.efforts.includes(effort) ? effort : undefined;
      const think = level === 'off' ? false : level === 'on' ? true : level;
      const res = await post(
        '/api/chat',
        {
          model,
          // Tool calls go back as the model's own message, each result as a `tool` message.
          messages: [
            ...(system ? [{ role: 'system', content: system }] : []),
            ...messages.map((m) =>
              m.role === 'calls'
                ? m.raw
                : m.role === 'result'
                  ? { role: 'tool', content: m.content, tool_name: m.call.name }
                  : m,
            ),
          ],
          stream: true,
          think,
          ...(tools?.length
            ? {
                tools: tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
        },
        signal,
      );
      let said = '';
      const calls: ToolCall[] = [];
      const rawCalls: unknown[] = [];
      if (!res.body) throw ProviderError.of('server');
      const decoder = new TextDecoder();
      let buffer = '';
      let done = false;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        if (buffer.length > MAX_LINE && !buffer.includes('\n')) throw ProviderError.of('server');
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const part = JSON.parse(line) as {
            error?: unknown;
            message?: { content?: unknown; thinking?: unknown; tool_calls?: unknown };
            done?: boolean;
            done_reason?: unknown;
            prompt_eval_count?: unknown;
            eval_count?: unknown;
          };
          // Errors after the stream started arrive as a line of their own.
          if (part.error !== undefined) throw ProviderError.of('server');
          const { content, thinking, tool_calls } = part.message ?? {};
          for (const tc of Array.isArray(tool_calls)
            ? (tool_calls as unknown[]).slice(0, 64)
            : []) {
            const fn = (tc as { function?: { name?: unknown; arguments?: unknown } }).function;
            if (typeof fn?.name !== 'string') continue;
            rawCalls.push(tc);
            // Ollama gives no ids: unique ones, so later rounds never reuse an earlier step's.
            calls.push({ id: `call-${randomUUID()}`, name: fn.name, args: fn.arguments ?? {} });
          }
          if (typeof content === 'string') said += content;
          if (typeof thinking === 'string' && thinking)
            yield { type: 'reasoning', delta: thinking };
          if (typeof content === 'string' && content) yield { type: 'text', delta: content };
          if (part.done) {
            const count = (v: unknown) => (Number.isInteger(v) ? (v as number) : 0);
            yield {
              type: 'usage',
              input: count(part.prompt_eval_count),
              output: count(part.eval_count),
            };
            if (calls.length && part.done_reason !== 'length')
              yield {
                type: 'calls',
                raw: { role: 'assistant', content: said, tool_calls: rawCalls },
                calls,
              };
            yield {
              type: 'done',
              stopReason:
                part.done_reason === 'length' ? 'max_tokens' : calls.length ? 'tool_use' : 'end',
            };
            done = true;
          }
        }
      }
      // The connection closed before Ollama said it was finished.
      if (!done) throw ProviderError.of('network');
    },
  };
}
