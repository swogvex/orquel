import type {
  ApiLimits,
  ChatMessage,
  ModelInfo,
  ProviderErrorInfo,
  ProviderErrorKind,
} from '@orquel/ipc-contract';

/** What an adapter streams back; the service tags each part with the stream id. */
export type StreamPart =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'usage'; input: number; output: number }
  | { type: 'limits'; limits: ApiLimits }
  | { type: 'done'; stopReason: string };

export interface SendRequest {
  key: string | null;
  model: string;
  /** Cached info for `model`, when we have it (max output, effort levels). */
  info: ModelInfo | undefined;
  messages: ChatMessage[];
  effort: string | null;
  signal: AbortSignal;
}

/**
 * One provider. Shared operations only; nothing is simulated: a capability the provider does not
 * report or document is `unknown`.
 */
export interface ProviderAdapter {
  listModels(key: string | null, signal?: AbortSignal): Promise<ModelList>;
  send(req: SendRequest): AsyncIterable<StreamPart>;
}

export interface ModelList {
  models: ModelInfo[];
  limits: ApiLimits | null;
}

/** A failed provider call, already mapped to a kind the UI can explain. Carries no key or body. */
export class ProviderError extends Error {
  constructor(readonly info: ProviderErrorInfo) {
    super(info.kind);
  }
  static of(
    kind: ProviderErrorKind,
    status: number | null = null,
    retryAfterMs: number | null = null,
  ) {
    return new ProviderError({ kind, status, retryAfterMs });
  }
}

type HeaderBag = Pick<Headers, 'get'> | undefined;

/** Maps an HTTP status (plus the provider's error code, if any) to an error kind. */
export function errorFromStatus(status: number, headers?: HeaderBag, code?: unknown) {
  const kind: ProviderErrorKind =
    status === 401
      ? 'auth'
      : status === 402
        ? 'credit'
        : status === 403
          ? 'entitlement'
          : status === 404
            ? 'not_found'
            : status === 408
              ? 'timeout'
              : status === 429
                ? // OpenAI answers 429 both for "slow down" and for "no credit left".
                  code === 'insufficient_quota'
                  ? 'credit'
                  : 'rate_limit'
                : status >= 500
                  ? 'server'
                  : 'bad_request';
  return ProviderError.of(kind, status, retryAfter(headers));
}

function retryAfter(headers: HeaderBag): number | null {
  const ms = Number(headers?.get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return Math.round(ms);
  const s = Number(headers?.get('retry-after'));
  return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : null;
}

/** Reads two numeric limit headers; null when the provider sent neither. */
export function limitsFrom(
  headers: HeaderBag,
  requestsHeader: string,
  tokensHeader: string,
  now = Date.now(),
): ApiLimits | null {
  const read = (name: string) => {
    const raw = headers?.get(name);
    const n = raw == null || raw === '' ? NaN : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  const requests = read(requestsHeader);
  const tokens = read(tokensHeader);
  return requests === null && tokens === null ? null : { requests, tokens, readAt: now };
}

/** A ModelInfo with every capability unknown; adapters fill in what they really know. */
export function unknownModel(id: string, name = id): ModelInfo {
  return {
    id,
    name,
    contextTokens: null,
    maxOutputTokens: null,
    imageIn: 'unknown',
    files: 'unknown',
    tools: 'unknown',
    reasoning: 'unknown',
    webSearch: 'unknown',
    efforts: [],
    source: 'none',
    checkedAt: null,
  };
}
