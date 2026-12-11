import {
  ApiError,
  GoogleGenAI,
  type Content,
  type Model,
  type Part,
  type ThinkingLevel,
} from '@google/genai';
import type { ModelInfo } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { withRegistry } from './registry';
import {
  errorFromStatus,
  ProviderError,
  unknownModel,
  type LoopMessage,
  type ProviderAdapter,
  type ToolCall,
} from './types';

/**
 * Tool calls go back as the model's own content (with its thought signatures, which Gemini needs to
 * continue); all results of one turn share one user content.
 */
function toContents(messages: LoopMessage[]): Content[] {
  const out: Content[] = [];
  for (const m of messages) {
    if (m.role === 'calls') out.push(m.raw as Content);
    else if (m.role === 'result') {
      const part: Part = {
        functionResponse: { id: m.call.id, name: m.call.name, response: { output: m.content } },
      };
      const last = out.at(-1);
      if (last?.role === 'user' && last.parts?.every((p) => p.functionResponse))
        last.parts.push(part);
      else out.push({ role: 'user', parts: [part] });
    } else
      out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
  }
  return out;
}

/** Names of Gemini models that do not chat in text (speech, live audio, images, embeddings…). */
const NOT_CHAT = /(embedding|tts|transcribe|live|native-audio|image|imagen|veo|aqa|robotics|lyria)/;

function mapError(error: unknown): unknown {
  if (error instanceof Error && error.name === 'AbortError') return error;
  if (error instanceof ProviderError) return error;
  if (error instanceof ApiError)
    return errorFromStatus(error.status, undefined, undefined, error.message);
  // fetch itself failed: offline, DNS, proxy.
  if (error instanceof TypeError) return ProviderError.of('network');
  return error;
}

/** "models/gemini-3.8-flash" → info; capabilities come from the dated docs registry. */
export function toModelInfo(m: Model): ModelInfo | null {
  const id = (m.name ?? '').replace(/^models\//, '');
  if (!id || id.length > 200 || NOT_CHAT.test(id)) return null;
  if (!(m.supportedActions ?? []).includes('generateContent')) return null;
  const info: ModelInfo = {
    ...unknownModel(id, (m.displayName ?? id).slice(0, 200)),
    contextTokens: m.inputTokenLimit && m.inputTokenLimit > 0 ? m.inputTokenLimit : null,
    maxOutputTokens: m.outputTokenLimit && m.outputTokenLimit > 0 ? m.outputTokenLimit : null,
    reasoning: m.thinking === undefined ? 'unknown' : m.thinking ? 'supported' : 'unsupported',
    // Only models the docs list as current are main (registry); the rest wait behind "show all".
    tier: 'more',
  };
  return withRegistry('google', info);
}

export function googleAdapter(fetchImpl: typeof fetch): ProviderAdapter {
  const client = (key: string | null) => {
    if (!key) throw ProviderError.of('auth');
    return new GoogleGenAI({ apiKey: key, httpOptions: { fetch: fetchImpl, timeout: 60_000 } });
  };

  return {
    async listModels(key, signal) {
      try {
        const pager = await client(key).models.list({
          config: { pageSize: 100, ...(signal ? { abortSignal: signal } : {}) },
        });
        const models: ModelInfo[] = [];
        for await (const m of pager) {
          const info = toModelInfo(m);
          if (info) models.push(info);
        }
        return { models, limits: null };
      } catch (error) {
        throw mapError(error);
      }
    },

    async *send({ key, model, info, messages, effort, signal, tools, system }) {
      const level = effort !== null && info?.efforts.includes(effort) ? effort : null;
      let stream;
      try {
        stream = await client(key).models.generateContentStream({
          model,
          contents: toContents(messages),
          config: {
            abortSignal: signal,
            ...(system ? { systemInstruction: system } : {}),
            ...(tools?.length
              ? {
                  tools: [
                    {
                      functionDeclarations: tools.map((t) => ({
                        name: t.name,
                        description: t.description,
                        parametersJsonSchema: t.parameters,
                      })),
                    },
                  ],
                }
              : {}),
            // Thought summaries are shown as reasoning; the level only when the docs list it.
            ...(info?.reasoning === 'supported'
              ? {
                  thinkingConfig: {
                    includeThoughts: true,
                    ...(level ? { thinkingLevel: level.toUpperCase() as ThinkingLevel } : {}),
                  },
                }
              : {}),
          },
        });
      } catch (error) {
        throw mapError(error);
      }

      let input = 0;
      let output = 0;
      let stopReason = 'end';
      // Every part of the answer, kept to replay it when the model calls tools.
      const parts: Part[] = [];
      const calls: ToolCall[] = [];
      try {
        for await (const chunk of stream) {
          const candidate = chunk.candidates?.[0];
          for (const part of candidate?.content?.parts ?? []) {
            parts.push(part);
            const fn = part.functionCall;
            if (fn?.name)
              calls.push({
                // No id from Gemini: a unique one, so later rounds never reuse an earlier step's.
                id: fn.id ?? `call-${randomUUID()}`,
                name: fn.name,
                args: fn.args ?? {},
              });
            if (!part.text) continue;
            yield part.thought
              ? { type: 'reasoning', delta: part.text }
              : { type: 'text', delta: part.text };
          }
          if (candidate?.finishReason === 'MAX_TOKENS') stopReason = 'max_tokens';
          const usage = chunk.usageMetadata;
          if (usage) {
            input = usage.promptTokenCount ?? input;
            output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) || output;
          }
        }
      } catch (error) {
        throw mapError(error);
      }
      yield { type: 'usage', input, output };
      if (calls.length && stopReason !== 'max_tokens') {
        yield { type: 'calls', raw: { role: 'model', parts } satisfies Content, calls };
        stopReason = 'tool_use';
      }
      yield { type: 'done', stopReason };
    },
  };
}
