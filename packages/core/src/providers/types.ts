import type {
  ApiLimits,
  ChatMessage,
  ModelInfo,
  ProviderErrorInfo,
  ProviderErrorKind,
} from '@orquel/ipc-contract';

/** A tool the model may call; `parameters` is a JSON Schema object. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
/** One tool call the model asked for; `args` is untrusted until the tool validates it. */
export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}
/**
 * A conversation during a tool loop: plain messages, the model's own turn that asked for tools
 * (`raw` is that provider's message, replayed as is: thinking signatures, reasoning items) and the
 * result of each call.
 */
export type LoopMessage =
  | ChatMessage
  | { role: 'calls'; raw: unknown; calls: ToolCall[] }
  | { role: 'result'; call: ToolCall; content: string };

/** What an adapter streams back; the service tags each part with the stream id. */
export type StreamPart =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'usage'; input: number; output: number }
  | { type: 'limits'; limits: ApiLimits }
  /** The model stopped to call tools: run them, append `calls` and the results, and send again. */
  | { type: 'calls'; raw: unknown; calls: ToolCall[] }
  | { type: 'done'; stopReason: string };

/** Parses a tool call's JSON arguments; anything unreadable becomes null for the tool to refuse. */
export function parseArgs(json: string): unknown {
  try {
    return JSON.parse(json || '{}') as unknown;
  } catch {
    return null;
  }
}

export interface SendRequest {
  key: string | null;
  /** The account's own address (Qwen region, custom endpoint); null = the provider's fixed one. */
  baseUrl: string | null;
  model: string;
  /** Cached info for `model`, when we have it (max output, effort levels). */
  info: ModelInfo | undefined;
  messages: LoopMessage[];
  effort: string | null;
  signal: AbortSignal;
  /** What this chat may use: files with a project, pages with the browser, the user's MCP servers. */
  tools?: ToolSpec[];
  /** Runs one of `tools` with every rule and approval, for a CLI that keeps its own tool loop. */
  callTool?: (call: ToolCall) => Promise<string>;
  /** Orquel's own lines, the user's skills and memory; a CLI gets them at the top of its prompt. */
  system?: string | undefined;
}

/**
 * One provider. Shared operations only; nothing is simulated: a capability the provider does not
 * report or document is `unknown`.
 */
export interface ProviderAdapter {
  listModels(key: string | null, signal?: AbortSignal, baseUrl?: string | null): Promise<ModelList>;
  send(req: SendRequest): AsyncIterable<StreamPart>;
}

export interface ModelList {
  models: ModelInfo[];
  limits: ApiLimits | null;
}

/**
 * A failed provider call, already mapped to a kind the UI can explain. `detail` is the provider's own
 * message, kept in the core for its log only (it never crosses to the page). Carries no key.
 */
export class ProviderError extends Error {
  constructor(
    readonly info: ProviderErrorInfo,
    readonly detail = '',
  ) {
    super(info.kind);
  }
  static of(
    kind: ProviderErrorKind,
    status: number | null = null,
    retryAfterMs: number | null = null,
    detail = '',
  ) {
    return new ProviderError({ kind, status, retryAfterMs }, detail.slice(0, 300));
  }
}

/** Error codes some providers send with a 400/429 that mean "no credit" rather than a bad request. */
const CREDIT = /insufficient_quota|credit balance|no credits|billing/i;

type HeaderBag = Pick<Headers, 'get'> | undefined;

/** Maps an HTTP status (plus the provider's error code and message, if any) to an error kind. */
export function errorFromStatus(status: number, headers?: HeaderBag, code?: unknown, detail = '') {
  // Anthropic answers 400 with "credit balance is too low"; OpenAI 429 with insufficient_quota.
  // Gemini and xAI answer a wrong key with 400 ("API key not valid", "Incorrect API key").
  if (
    status === 400 &&
    /api[ _-]?key[ _-]?(not valid|invalid)|incorrect api key|invalid api key/i.test(detail)
  )
    return ProviderError.of('auth', status, null, detail);
  // Restricted or read-only keys (e.g. OpenAI "Missing scopes") can list models but not chat.
  if ((status === 401 || status === 403) && /insufficient permissions|missing scope/i.test(detail))
    return ProviderError.of('entitlement', status, null, detail);
  if (
    (status === 400 || status === 429 || status === 500) &&
    CREDIT.test(`${String(code ?? '')} ${detail}`)
  )
    return ProviderError.of('credit', status, null, detail);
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
                ? 'rate_limit'
                : status >= 500
                  ? 'server'
                  : 'bad_request';
  return ProviderError.of(kind, status, retryAfter(headers), detail);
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
    tier: 'main',
    params: null,
    free: null,
    price: null,
  };
}
