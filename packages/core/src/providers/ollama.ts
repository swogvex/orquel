import type { ModelInfo } from '@orquel/ipc-contract';
import { errorFromStatus, ProviderError, unknownModel, type ProviderAdapter } from './types';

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
    efforts: (show.thinking?.values ?? [])
      .filter((v): v is string => typeof v === 'string')
      .slice(0, 10),
    source: caps.length ? 'live' : 'none',
  };
}

export function ollamaAdapter(fetchImpl: typeof fetch, base = OLLAMA_URL): ProviderAdapter {
  const call = async (path: string, init: RequestInit) => {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, init);
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw error;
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
        models?: { name?: unknown }[];
      };
      const names = (tags.models ?? [])
        .map((m) => m.name)
        .filter((n): n is string => typeof n === 'string' && n.length > 0 && n.length <= 200)
        .slice(0, MAX_MODELS);
      const models = await Promise.all(
        names.map(async (name) => {
          const show = (await (
            await post('/api/show', { model: name }, signal)
          ).json()) as ShowResponse;
          return toModelInfo(name, show);
        }),
      );
      return { models: models.filter((m): m is ModelInfo => m !== null), limits: null };
    },

    async *send({ model, info, messages, effort, signal }) {
      const think = effort !== null && info?.efforts.includes(effort) ? effort : undefined;
      const res = await post('/api/chat', { model, messages, stream: true, think }, signal);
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
            message?: { content?: unknown; thinking?: unknown };
            done?: boolean;
            done_reason?: unknown;
            prompt_eval_count?: unknown;
            eval_count?: unknown;
          };
          // Errors after the stream started arrive as a line of their own.
          if (part.error !== undefined) throw ProviderError.of('server');
          const { content, thinking } = part.message ?? {};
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
            yield {
              type: 'done',
              stopReason: part.done_reason === 'length' ? 'max_tokens' : 'end',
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
