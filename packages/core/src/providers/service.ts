import { lookup, type LookupOptions } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  AccountInfo,
  checkBaseUrl,
  isPrivateIp,
  CliProvider,
  LOCAL_PROVIDERS,
  ApiLimits,
  ModelInfo,
  type ChatEvent,
  type ChatMessage,
  type ToolStep,
  type ProviderErrorInfo,
  type ProviderId,
  type TestResult,
} from '@orquel/ipc-contract';
import { z } from 'zod';
import { recordChoice, type ArenaModel } from '../arena';
import {
  appendTurn,
  compareHistory,
  finishTurn,
  setConversationBrowser,
  setConversationProject,
  startTurn,
  type Answer,
  type ComparedTurn,
} from '../conversations';

/** Compare answers held for `keep` (4 columns, a few rounds). */
const MAX_COMPARED = 16;
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import type { Db } from '../storage/db';
import { anthropicAdapter } from './anthropic';
import { acpAdapter, ANTIGRAVITY, COPILOT, KIMI } from './acp';
import { claudeCodeAdapter } from './claude-code';
import { codexAdapter } from './codex';
import { ollamaAdapter } from './ollama';
import { compatAdapter, mistralModels, openRouterModels } from './compat';
import { costOf, listPrice } from './prices';
import { capBlock, recordUsage } from '../usage';
import { googleAdapter } from './google';
import { openaiAdapter, responsesAdapter } from './openai';
import { ProviderError, type LoopMessage, type ProviderAdapter, type StreamPart } from './types';
import { FILE_TOOLS, FILE_TOOL_NAMES, runTool, type ToolRun } from '../agent/tools';
import { runWebTool, WEB_TOOL_NAMES, WEB_TOOLS, type WebRun } from '../agent/web-tools';
import { activeWorkspace, ensureWorkspace } from '../agent/worktrees';
import { listServers, type McpManager, type Secrets } from '../mcp/manager';
import { runMcpTool, type McpRun } from '../mcp/tools';
import { getProject } from '../projects';
import { memoryFor } from '../memory';
import { resolveSkills } from '../skills';
import type { AnswerContext } from '@orquel/ipc-contract';

/** What agent tools need from the core: approvals, where originals are kept, the recycle bin, and
 *  main's browser tabs. */
export type AgentHost = Pick<ToolRun, 'approvals' | 'dataDir' | 'trash'> &
  Pick<WebRun, 'browse'> & { mcp?: McpManager | undefined };
/** Tool rounds in one answer; a model that keeps calling tools past this is stopped. */
const MAX_TOOL_STEPS = 25;

/** Model lists change rarely; refresh at most hourly unless the user asks. */
const MODELS_TTL_MS = 60 * 60 * 1000;
/** Parallel streams across all panels; more is a bug or a runaway renderer, not a user. */
export const MAX_STREAMS = 8;
const TEST_TIMEOUT_MS = 15_000;
/** Longest answer kept (text + reasoning); an endless stream from a bad server stops here. */
export const MAX_ANSWER_CHARS = 2_000_000;

/** Largest non-streamed answer read (a model list); a bigger one is refused before parsing. */
export const MAX_BODY_BYTES = 20 * 1024 * 1024;

/** Reads at most `limit` bytes of a body, or fails: a bad server cannot fill the core's memory. */
async function capped(res: Response, limit: number): Promise<Response> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > limit)
    throw ProviderError.of('bad_request', res.status, null, 'response too large');
  if (!res.body) return res;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) throw ProviderError.of('bad_request', res.status, null, 'response too large');
    chunks.push(chunk);
  }
  return new Response(new Blob(chunks as BlobPart[]), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

/**
 * Every provider call: never follows redirects (no provider API redirects, and following one could
 * send the key or the conversation to another host, or from https down to http), and non-streamed
 * answers are size-capped. Streams are capped by MAX_ANSWER_CHARS instead.
 */
export const noRedirects =
  (fetchImpl: typeof fetch, limit = MAX_BODY_BYTES): typeof fetch =>
  async (input, init) => {
    const res = await fetchImpl(input, { ...init, redirect: 'error' });
    const type = res.headers.get('content-type') ?? '';
    return /event-stream|ndjson/.test(type) ? res : capped(res, limit);
  };

type Address = { address: string; family: number };
export type LookupAll = (
  host: string,
  done: (error: NodeJS.ErrnoException | null, addresses: Address[]) => void,
) => void;
const lookupAll: LookupAll = (host, done) => lookup(host, { all: true }, done);
const PRIVATE = 'host resolves to a private address';
type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | Address[],
  family?: number,
) => void;

/**
 * For addresses the user types (custom endpoints, Qwen workspaces): every connection checks the
 * address it is about to use, so a host name that resolves to this PC or the local network is
 * refused, like an IP literal is, even if its DNS answer changes between calls (rebinding).
 * `localhost` stays allowed (plain http there is how local servers are reached).
 */
export function pinnedFetch(resolve: LookupAll = lookupAll): typeof fetch {
  const agent = new Agent({
    connect: {
      lookup: (hostname: string, options: LookupOptions, callback: LookupCallback) =>
        resolve(hostname, (error, addresses) => {
          if (error) return callback(error, []);
          if (hostname !== 'localhost' && addresses.some((a) => isPrivateIp(a.address)))
            return callback(new Error(PRIVATE), []);
          const first = addresses[0];
          if (options.all) return callback(null, addresses);
          if (!first) return callback(new Error('no address'), []);
          return callback(null, first.address, first.family);
        }),
    },
  });
  return async (input, init) => {
    try {
      // undici's fetch, so the agent applies; same API as the global one.
      return (await undiciFetch(
        input as Parameters<typeof undiciFetch>[0],
        { ...init, dispatcher: agent } as Parameters<typeof undiciFetch>[1],
      )) as unknown as Response;
    } catch (error) {
      if (error instanceof Error && (error.cause as Error | undefined)?.message === PRIVATE)
        throw ProviderError.of('bad_request', null, null, PRIVATE);
      throw error;
    }
  };
}

export type Adapters = Record<ProviderId, ProviderAdapter>;

/** A plan that may not be used from here: nothing starts, whatever the page asks. */
const offAdapter: ProviderAdapter = {
  listModels: () => Promise.reject(ProviderError.of('unavailable')),
  // eslint-disable-next-line require-yield
  async *send() {
    throw ProviderError.of('unavailable');
  },
};

export function createAdapters(
  rawFetch: typeof fetch = globalThis.fetch,
  // Tests that pass their own fetch use it for typed addresses too.
  userFetch: typeof fetch = rawFetch === globalThis.fetch ? pinnedFetch() : rawFetch,
): Adapters {
  const fetchImpl = noRedirects(rawFetch);
  const userHosts = noRedirects(userFetch);
  return {
    anthropic: anthropicAdapter(fetchImpl),
    openai: openaiAdapter(fetchImpl),
    google: googleAdapter(fetchImpl),
    xai: responsesAdapter(fetchImpl, { provider: 'xai', baseURL: 'https://api.x.ai/v1' }),
    // Perplexity's Agent API speaks the Responses format on /v1/agent and has no models endpoint.
    perplexity: responsesAdapter(fetchImpl, {
      provider: 'perplexity',
      baseURL: 'https://api.perplexity.ai/v1',
      path: '/agent',
      staticFallback: true,
    }),
    deepseek: compatAdapter(fetchImpl, {
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com',
      usage: true,
      effort: (level) => ({ reasoning_effort: level }),
    }),
    mistral: compatAdapter(fetchImpl, {
      provider: 'mistral',
      baseURL: 'https://api.mistral.ai/v1',
      models: mistralModels,
    }),
    qwen: compatAdapter(userHosts, { provider: 'qwen', baseURL: null, usage: true }),
    moonshot: compatAdapter(fetchImpl, {
      provider: 'moonshot',
      baseURL: 'https://api.moonshot.ai/v1',
      usage: true,
    }),
    openrouter: compatAdapter(fetchImpl, {
      provider: 'openrouter',
      baseURL: 'https://openrouter.ai/api/v1',
      usage: true,
      effort: (level) => ({ reasoning: { effort: level } }),
      models: (raw) => openRouterModels(raw),
      // Its model list is public, so the key is checked on its own endpoint.
      verifyPath: '/key',
    }),
    // Main only passes ORQUEL_OLLAMA_URL in unpackaged builds (tests), always a 127.0.0.1 address.
    ollama: ollamaAdapter(fetchImpl, process.env['ORQUEL_OLLAMA_URL'] || undefined),
    lmstudio: compatAdapter(fetchImpl, {
      provider: 'lmstudio',
      baseURL: 'http://127.0.0.1:1234/v1',
      local: true,
      usage: true,
    }),
    'claude-code': claudeCodeAdapter(),
    copilot: acpAdapter(COPILOT),
    codex: codexAdapter(),
    antigravity: acpAdapter(ANTIGRAVITY),
    // Built (VIBE in acp.ts) and switched off: see CLI_OFF.
    vibe: offAdapter,
    kimi: acpAdapter(KIMI),
    custom: compatAdapter(userHosts, { provider: 'custom', baseURL: null, usage: true }),
  };
}

/** Any thrown value as a ProviderErrorInfo; details never leave the core. */
export function toErrorInfo(error: unknown): ProviderErrorInfo {
  if (error instanceof ProviderError) return error.info;
  return { kind: 'server', status: null, retryAfterMs: null };
}

const isAbort = (error: unknown, signal: AbortSignal) =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

interface AccountRow {
  id: string;
  provider: string;
  alias: string;
  preferred: number;
  key_hint: string | null;
  created_at: number;
  limits: string | null;
  base_url: string | null;
  cap: number | null;
  cap_warn: number;
}

const parseJson = <T>(schema: z.ZodType<T>, raw: string | null): T | null => {
  if (raw === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

/**
 * Accounts, model lists and streaming chat. Keys are never stored here: main passes the key with
 * each call that needs one, and it is dropped when the call ends.
 */
export class ProviderService {
  /** Free mode: answers get no tools and no skills (access.ts). */
  free = false;
  private readonly streams = new Map<string, AbortController>();
  /** Finished compare answers, by stream id, until kept or pushed out. */
  private readonly compared = new Map<
    string,
    Answer & ComparedTurn & { round: string; blind: boolean }
  >();
  /** The models of each compare round, in order, for the arena (only the latest rounds). */
  private readonly rounds = new Map<string, ArenaModel[]>();
  /** Key verdicts from this session's calls; a restart starts from `unknown` again. */
  private readonly keyStates = new Map<string, 'ok' | 'rejected'>();

  constructor(
    private readonly db: () => Db,
    private readonly emit: (event: ChatEvent) => void,
    private readonly adapters: Adapters = createAdapters(),
    /** What file tools need; without it chats never get tools. */
    private readonly agent?: AgentHost,
  ) {}

  listAccounts(): AccountInfo[] {
    const rows = this.db()
      .prepare('SELECT * FROM accounts ORDER BY provider, created_at')
      .all() as AccountRow[];
    // A row edited outside the app is skipped instead of breaking the whole list.
    return rows.flatMap((r) => {
      const parsed = AccountInfo.safeParse({
        id: r.id,
        provider: r.provider,
        alias: r.alias,
        preferred: r.preferred === 1,
        keyHint: r.key_hint,
        createdAt: r.created_at,
        limits: parseJson(ApiLimits, r.limits),
        keyState: this.keyStates.get(r.id) ?? 'unknown',
        baseUrl: r.base_url,
        cap: r.cap,
        capWarn: r.cap_warn,
      });
      return parsed.success ? [parsed.data] : [];
    });
  }

  addAccount(input: {
    id: string;
    provider: ProviderId;
    alias: string;
    keyHint: string | null;
    preferred: boolean;
    baseUrl: string | null;
  }): AccountInfo {
    // Checked again here: the address decides where the key is sent.
    if (!checkBaseUrl(input.provider, input.baseUrl)) throw new CoreError('failed');
    const db = this.db();
    const now = Date.now();
    db.transaction(() => {
      // The first account of a provider is its preferred one.
      const first = !db.prepare('SELECT 1 FROM accounts WHERE provider = ?').get(input.provider);
      const preferred = input.preferred || first;
      if (preferred)
        db.prepare('UPDATE accounts SET preferred = 0 WHERE provider = ?').run(input.provider);
      db.prepare(
        'INSERT INTO accounts (id, provider, alias, preferred, key_hint, created_at, base_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        input.id,
        input.provider,
        input.alias,
        preferred ? 1 : 0,
        input.keyHint,
        now,
        input.baseUrl,
      );
      logActivity(db, {
        kind: 'account.connected',
        actor: 'user',
        summary: `Connected ${input.provider}`,
        data: { accountId: input.id },
      });
    })();
    return this.account(input.id);
  }

  /** Main saved a new key for the account: show its hint and forget the old key's verdict. */
  keyChanged(id: string, keyHint: string): void {
    this.account(id);
    const db = this.db();
    db.prepare('UPDATE accounts SET key_hint = ? WHERE id = ?').run(keyHint, id);
    this.keyStates.delete(id);
    logActivity(db, {
      kind: 'account.keyChanged',
      actor: 'user',
      summary: 'Replaced an API key',
      data: { accountId: id },
    });
  }

  renameAccount(id: string, alias: string): void {
    this.account(id);
    this.db().prepare('UPDATE accounts SET alias = ? WHERE id = ?').run(alias, id);
  }

  setPreferred(id: string): void {
    const { provider } = this.account(id);
    const db = this.db();
    db.transaction(() => {
      db.prepare('UPDATE accounts SET preferred = (id = ?) WHERE provider = ?').run(id, provider);
    })();
  }

  /** Removes the account and its cached models. Conversations are not touched. */
  removeAccount(id: string): void {
    const { provider } = this.account(id);
    const db = this.db();
    db.transaction(() => {
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      // Keep one preferred account per provider when others remain.
      db.prepare(
        `UPDATE accounts SET preferred = 1 WHERE id = (
           SELECT id FROM accounts WHERE provider = ? ORDER BY created_at LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM accounts WHERE provider = ? AND preferred = 1)`,
      ).run(provider, provider);
      logActivity(db, {
        kind: 'account.disconnected',
        actor: 'user',
        summary: `Disconnected ${provider}`,
        data: { accountId: id },
      });
    })();
  }

  /** Lists models with this key; nothing is saved unless `accountId` names a saved account. */
  async test(
    provider: ProviderId,
    key: string | null,
    baseUrl: string | null,
    accountId: string | null,
  ): Promise<TestResult> {
    const url = accountId ? this.account(accountId).baseUrl : baseUrl;
    if (!checkBaseUrl(provider, url))
      return { ok: false, error: { kind: 'bad_request', status: null, retryAfterMs: null } };
    try {
      const { models, limits } = await this.adapters[provider].listModels(
        key,
        AbortSignal.timeout(TEST_TIMEOUT_MS),
        url,
      );
      if (accountId) {
        this.saveModels(accountId, models);
        if (limits) this.saveLimits(accountId, limits);
        this.keyStates.set(accountId, 'ok');
      }
      return { ok: true, models: models.length, limits };
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError')
        return { ok: false, error: { kind: 'timeout', status: null, retryAfterMs: null } };
      const info = toErrorInfo(error);
      // The cause goes to the core's log (stderr) only, as for chat; never the key.
      // A local app that is simply not running is the normal case, not worth a log line.
      if (error instanceof ProviderError && info.kind !== 'unavailable')
        console.error('test failed', provider, info.kind, info.status, error.detail);
      if (accountId) this.noteKey(accountId, info);
      return { ok: false, error: info };
    }
  }

  /** Cached list when fresh; otherwise asks the provider (and falls back to the cache if it fails). */
  async listModels(accountId: string, key: string | null, refresh: boolean): Promise<ModelInfo[]> {
    const { provider, baseUrl } = this.account(accountId);
    const cached = this.cachedModels(accountId);
    // Local runtimes answer instantly and change when the user installs a model: always ask them.
    // A CLI (the user's plan) takes seconds to start and its list rarely changes: cached like the cloud.
    const cli = (CliProvider.options as readonly string[]).includes(provider);
    const live = refresh || (LOCAL_PROVIDERS.includes(provider) && !cli);
    // Prices from our table are added on the way out, so a newer table applies to cached lists too.
    const priced = (models: ModelInfo[]) =>
      models.map((m) => ({ ...m, price: listPrice(provider, m) }));
    if (cached && !live && Date.now() - cached.fetchedAt < MODELS_TTL_MS)
      return priced(cached.models);
    try {
      const { models, limits } = await this.adapters[provider].listModels(key, undefined, baseUrl);
      this.saveModels(accountId, models);
      if (limits) this.saveLimits(accountId, limits);
      return priced(models);
    } catch (error) {
      if (cached) return priced(cached.models);
      throw error;
    }
  }

  /**
   * Saves the message (or drops the answer to retry), then streams the answer in the background and
   * returns at once. The answer is saved when the stream ends, however it ends. Every stream ends
   * with exactly one `done` event, after an `error` event when it failed.
   */
  send(input: {
    streamId: string;
    conversationId: string;
    accountId: string;
    key: string | null;
    model: string;
    modelName: string;
    effort: string | null;
    text: string | null;
    editOf?: string | null | undefined;
    projectId?: string | null | undefined;
    browser?: boolean | undefined;
    /** Secret values of MCP servers, from main's store. */
    mcp?: { id: string; secrets: Secrets }[] | undefined;
  }): void {
    const { provider, baseUrl } = this.account(input.accountId);
    if (this.streams.has(input.streamId) || this.streams.size >= MAX_STREAMS)
      throw new CoreError('busy');
    if (input.projectId && !getProject(this.db(), input.projectId))
      throw new CoreError('not-found');
    const { answerId, history } = startTurn(this.db(), { ...input, provider });
    if (input.projectId !== undefined)
      setConversationProject(this.db(), input.conversationId, input.projectId);
    if (input.browser !== undefined && !this.free)
      setConversationBrowser(this.db(), input.conversationId, input.browser);
    const controller = new AbortController();
    this.streams.set(input.streamId, controller);
    const info = this.cachedModels(input.accountId)?.models.find((m) => m.id === input.model);
    const steps = new Map<string, ToolStep>();
    const finish = (answer: Answer) =>
      finishTurn(this.db(), answerId, { ...answer, steps: [...steps.values()] });
    // File tools only in a chat that works in a project, browser tools only in one with the browser
    // on, and both only with a model that reports tool use.
    const { project_id: projectId, browser } = (this.db()
      .prepare('SELECT project_id, browser FROM conversations WHERE id = ?')
      .get(input.conversationId) ?? { project_id: null, browser: 0 }) as {
      project_id: string | null;
      browser: number;
    };
    const project = projectId ? getProject(this.db(), projectId) : null;
    const agent = this.free ? undefined : this.agent;
    const tools: ToolRun | undefined =
      project && agent && info?.tools === 'supported'
        ? {
            ...agent,
            db: this.db(),
            provider,
            model: input.model,
            // A chat that already has a worktree keeps working in it, reads included.
            project: activeWorkspace(this.db(), input.conversationId, project) ?? project,
            isolate: () => ensureWorkspace(this.db(), agent.dataDir, input.conversationId, project),
            conversationId: input.conversationId,
            // Undo puts back what one answer changed, so its changes are kept under its id.
            runId: answerId,
            signal: controller.signal,
            untrusted: false,
            wrote: false,
            onStep: (step) => {
              // The last state of each call is kept with the answer.
              steps.set(step.id, step);
              this.emit({ streamId: input.streamId, type: 'tool', step });
            },
          }
        : undefined;
    const web: WebRun | undefined =
      browser === 1 && agent && info?.tools === 'supported'
        ? {
            db: this.db(),
            approvals: agent.approvals,
            browse: agent.browse,
            provider,
            model: input.model,
            projectId: project?.id ?? null,
            conversationId: input.conversationId,
            runId: answerId,
            signal: controller.signal,
            // One answer: page text read by the browser makes file actions ask too, and back.
            flags: tools ?? { untrusted: false },
            onStep: (step) => {
              steps.set(step.id, step);
              this.emit({ streamId: input.streamId, type: 'tool', step });
            },
          }
        : undefined;
    // MCP: the shared registry, in any chat whose model reports tool use; servers start on first use.
    const servers = agent?.mcp && info?.tools === 'supported' ? listServers(this.db()) : [];
    const mcp =
      agent?.mcp && servers.some((s) => s.enabled)
        ? {
            manager: agent.mcp,
            servers: servers.map((row) => ({
              row,
              secrets: input.mcp?.find((m) => m.id === row.id)?.secrets ?? [],
            })),
            run: {
              db: this.db(),
              approvals: agent.approvals,
              manager: agent.mcp,
              provider,
              model: input.model,
              projectId: project?.id ?? null,
              conversationId: input.conversationId,
              runId: answerId,
              signal: controller.signal,
              flags: tools ?? web?.flags ?? { untrusted: false },
              onStep: (step: ToolStep) => {
                steps.set(step.id, step);
                this.emit({ streamId: input.streamId, type: 'tool', step });
              },
            },
          }
        : undefined;
    const skills = this.skills({
      provider,
      accountId: input.accountId,
      model: input.model,
      projectId: project?.id ?? null,
      conversationId: input.conversationId,
      tools: Boolean(tools || web || mcp),
    });
    void this.run(
      provider,
      { ...input, baseUrl, history, finish, tools, web, mcp, ...skills },
      info,
      controller.signal,
    ).finally(() => this.streams.delete(input.streamId));
  }

  /**
   * The user's skills for one answer (none without the agent host: it knows the data folder), then
   * the memory when the chat's project turned it on.
   */
  private skills(ctx: {
    provider: ProviderId;
    accountId: string;
    model: string;
    projectId: string | null;
    conversationId: string | null;
    tools: boolean;
  }): { system?: string | undefined; context?: AnswerContext | null } {
    const inPrompt = (CliProvider.options as readonly string[]).includes(ctx.provider);
    const skills =
      this.agent && !this.free
        ? resolveSkills(this.db(), this.agent.dataDir, { ...ctx, inPrompt })
        : { system: undefined, context: null };
    const memory = memoryFor(this.db(), ctx.projectId, ctx.provider);
    if (!memory.context) return skills;
    const system = [skills.system, memory.section].filter(Boolean).join('\n\n') || undefined;
    const context = skills.context ?? { skills: [], system: inPrompt ? 'prompt' : 'field' };
    return { system, context: { ...context, memory: memory.context } };
  }

  /**
   * Compare: the same message to one model, with the history of the conversation it comes from
   * (if any), saved nowhere. The finished answer is held here so `keep` can save it; the page never
   * sends the text back.
   */
  compare(input: {
    streamId: string;
    conversationId: string | null;
    accountId: string;
    key: string | null;
    model: string;
    modelName: string;
    effort: string | null;
    text: string;
    round: string;
    blind: boolean;
  }): void {
    const { provider, baseUrl } = this.account(input.accountId);
    if (this.streams.has(input.streamId) || this.streams.size >= MAX_STREAMS)
      throw new CoreError('busy');
    const history = [
      ...compareHistory(this.db(), input.conversationId),
      { role: 'user' as const, content: input.text },
    ];
    const members = this.rounds.get(input.round) ?? [];
    this.rounds.delete(input.round); // re-inserted last: the newest rounds are kept
    this.rounds.set(input.round, [
      ...members,
      { provider, model: input.model, name: input.modelName },
    ]);
    for (const old of [...this.rounds.keys()].slice(0, -MAX_COMPARED)) this.rounds.delete(old);
    const controller = new AbortController();
    this.streams.set(input.streamId, controller);
    const info = this.cachedModels(input.accountId)?.models.find((m) => m.id === input.model);
    const finish = (answer: Answer) => {
      // Only what a turn needs: never the key.
      const { text, accountId, model, modelName, effort, round, blind } = input;
      this.compared.set(input.streamId, {
        ...answer,
        round,
        blind,
        text,
        accountId,
        provider,
        model,
        modelName,
        effort,
      });
      // Only the latest few are kept: older ones can no longer be kept.
      for (const old of [...this.compared.keys()].slice(0, -MAX_COMPARED))
        this.compared.delete(old);
    };
    // Each column gets the skills its own model would get in that chat.
    const { system } = this.skills({
      provider,
      accountId: input.accountId,
      model: input.model,
      projectId: null,
      conversationId: input.conversationId,
      tools: false,
    });
    void this.run(
      provider,
      { ...input, baseUrl, history, finish, system },
      info,
      controller.signal,
    ).finally(() => this.streams.delete(input.streamId));
  }

  /** Saves a compared answer (and its question) into a conversation, new or existing. */
  keep(streamId: string, conversationId: string): void {
    const answer = this.compared.get(streamId);
    if (!answer || (answer.state !== 'done' && answer.state !== 'max_tokens'))
      throw new CoreError('not-found');
    const chosen = { provider: answer.provider, model: answer.model, name: answer.modelName };
    const candidates = this.rounds.get(answer.round) ?? [chosen];
    appendTurn(this.db(), conversationId, answer);
    // Only real comparisons count: a round with one model says nothing about preference.
    if (candidates.length > 1) recordChoice(this.db(), { chosen, candidates, blind: answer.blind });
    this.compared.delete(streamId);
    this.rounds.delete(answer.round);
  }

  cancel(streamId: string): void {
    this.streams.get(streamId)?.abort();
  }

  /** Stops every stream (shutdown). */
  cancelAll(): void {
    for (const controller of this.streams.values()) controller.abort();
  }

  private async run(
    provider: ProviderId,
    input: {
      streamId: string;
      accountId: string;
      key: string | null;
      model: string;
      effort: string | null;
      baseUrl: string | null;
      history: ChatMessage[];
      finish: (answer: Answer) => void;
      tools?: ToolRun | undefined;
      web?: WebRun | undefined;
      mcp?:
        | {
            manager: McpManager;
            servers: Parameters<McpManager['offer']>[0];
            run: Omit<McpRun, 'offer'>;
          }
        | undefined;
      system?: string | undefined;
      context?: AnswerContext | null | undefined;
    },
    info: ModelInfo | undefined,
    signal: AbortSignal,
  ) {
    const { streamId } = input;
    if (input.context) this.emit({ streamId, type: 'context', context: input.context });
    let stopReason = 'end';
    let content = '';
    let reasoning = '';
    let failure: ProviderErrorInfo | null = null;
    let history: LoopMessage[] = input.history;
    try {
      // The account's own monthly cap, checked before anything is sent (policy in usage settings).
      const capped = capBlock(this.db(), input.accountId);
      if (capped) throw ProviderError.of(capped);
      // Servers start here, off the send path; one that fails simply offers no tools.
      const offered = input.mcp
        ? await input.mcp.manager.offer(
            input.mcp.servers,
            new Set([...FILE_TOOL_NAMES, ...WEB_TOOL_NAMES]),
          )
        : undefined;
      const mcp: McpRun | undefined =
        input.mcp && offered?.specs.length ? { ...input.mcp.run, offer: offered } : undefined;
      const specs = [
        ...(input.tools ? FILE_TOOLS : []),
        ...(input.web ? WEB_TOOLS : []),
        ...(mcp ? mcp.offer.specs : []),
      ];
      // One request per step: when the model stops to call tools, they run and it is asked again.
      for (let step = 0; ; step++) {
        let asked: Extract<StreamPart, { type: 'calls' }> | null = null;
        const parts = this.adapters[provider].send({
          key: input.key,
          baseUrl: input.baseUrl,
          model: input.model,
          info,
          messages: history,
          effort: input.effort,
          signal,
          system: input.system,
          ...(specs.length ? { tools: specs } : {}),
        });
        for await (const part of parts) {
          if (signal.aborted) break;
          if (part.type === 'text' || part.type === 'reasoning') {
            if (content.length + reasoning.length + part.delta.length > MAX_ANSWER_CHARS) {
              stopReason = 'max_tokens';
              break;
            }
            if (part.type === 'text') content += part.delta;
            else reasoning += part.delta;
          }
          if (part.type === 'limits') this.saveLimits(input.accountId, part.limits);
          else if (part.type === 'done') stopReason = part.stopReason;
          else if (part.type === 'calls') asked = part;
          else {
            if (part.type === 'usage')
              this.saveUsage(provider, input.accountId, input.model, info, part);
            this.emit({ streamId, ...part });
          }
        }
        if (signal.aborted || !asked || !specs.length || stopReason === 'max_tokens') break;
        if (step >= MAX_TOOL_STEPS) {
          stopReason = 'max_tokens';
          break;
        }
        history = [...history, { role: 'calls', raw: asked.raw, calls: asked.calls }];
        for (const call of asked.calls) {
          if (signal.aborted) break;
          const web = (WEB_TOOL_NAMES as readonly string[]).includes(call.name);
          const file = (FILE_TOOL_NAMES as readonly string[]).includes(call.name);
          const content =
            web && input.web
              ? await runWebTool(input.web, call)
              : mcp?.offer.tools.has(call.name)
                ? await runMcpTool(mcp, call)
                : input.tools && (file || !web)
                  ? await runTool(input.tools, call)
                  : 'error: that tool is not available in this chat';
          history.push({ role: 'result', call, content });
        }
        // Words after the tools start a new paragraph.
        if (content && !content.endsWith('\n')) {
          content += '\n\n';
          this.emit({ streamId, type: 'text', delta: '\n\n' });
        }
      }
      if (stopReason === 'tool_use') stopReason = 'end';
      if (signal.aborted) stopReason = 'cancelled';
      else if (stopReason !== 'max_tokens') this.keyStates.set(input.accountId, 'ok');
    } catch (error) {
      if (isAbort(error, signal)) stopReason = 'cancelled';
      else {
        // The cause goes to the core's log (stderr) only: never the key or the conversation.
        if (error instanceof ProviderError)
          console.error('chat failed', provider, error.info.kind, error.info.status, error.detail);
        else console.error('chat failed', provider, error);
        stopReason = 'error';
        failure = toErrorInfo(error);
        this.noteKey(input.accountId, failure);
        this.emit({ streamId, type: 'error', error: failure });
      }
    }
    try {
      input.finish({
        content,
        reasoning,
        state:
          stopReason === 'error' || stopReason === 'cancelled' || stopReason === 'max_tokens'
            ? stopReason
            : 'done',
        error: failure,
        context: input.context ?? null,
      });
    } catch (error) {
      // Closed database (shutdown): the start-up tidy marks the answer stopped.
      console.error('answer not saved', error);
    }
    this.emit({ streamId, type: 'done', stopReason });
  }

  /**
   * One answer for a task step: the same adapter, cap and limit bookkeeping as chat, but nothing is
   * streamed to a page or saved as a message. Throws a ProviderError (or AbortError) when it fails.
   */
  async generate(input: {
    accountId: string;
    key: string | null;
    model: string;
    effort: string | null;
    messages: ChatMessage[];
    signal: AbortSignal;
    /** Task steps follow the user's skills; the coordinator's plan prompt must not (strict format). */
    skills?: boolean;
  }): Promise<{ content: string; input: number; output: number; stopReason: string }> {
    const { provider, baseUrl } = this.account(input.accountId);
    const info = this.cachedModels(input.accountId)?.models.find((m) => m.id === input.model);
    const { system } = input.skills
      ? this.skills({
          provider,
          accountId: input.accountId,
          model: input.model,
          projectId: null,
          conversationId: null,
          tools: false,
        })
      : { system: undefined };
    let content = '';
    let usage = { input: 0, output: 0 };
    let stopReason = 'end';
    const capped = capBlock(this.db(), input.accountId);
    if (capped) throw ProviderError.of(capped);
    try {
      for await (const part of this.adapters[provider].send({ ...input, baseUrl, info, system })) {
        if (input.signal.aborted) break;
        if (part.type === 'text') {
          if (content.length + part.delta.length > MAX_ANSWER_CHARS) {
            stopReason = 'max_tokens';
            break;
          }
          content += part.delta;
        } else if (part.type === 'usage') {
          usage = { input: part.input, output: part.output };
          this.saveUsage(provider, input.accountId, input.model, info, part);
        } else if (part.type === 'limits') this.saveLimits(input.accountId, part.limits);
        else if (part.type === 'done') stopReason = part.stopReason;
      }
    } catch (error) {
      if (error instanceof ProviderError) {
        console.error(
          'task step failed',
          provider,
          error.info.kind,
          error.info.status,
          error.detail,
        );
        this.noteKey(input.accountId, error.info);
      }
      throw error;
    }
    if (input.signal.aborted) throw new DOMException('aborted', 'AbortError');
    this.keyStates.set(input.accountId, 'ok');
    return { content, ...usage, stopReason };
  }

  /** An auth or permission answer means the key itself is the problem (expired, revoked, restricted). */
  private noteKey(accountId: string, error: ProviderErrorInfo) {
    if (error.kind === 'auth' || error.kind === 'entitlement')
      this.keyStates.set(accountId, 'rejected');
  }

  private account(id: string): AccountInfo {
    const found = this.listAccounts().find((a) => a.id === id);
    if (!found) throw new CoreError('not-found');
    return found;
  }

  private cachedModels(accountId: string) {
    const row = this.db()
      .prepare('SELECT fetched_at, models FROM models_cache WHERE account_id = ?')
      .get(accountId) as { fetched_at: number; models: string } | undefined;
    const models = row && parseJson(z.array(ModelInfo), row.models);
    return row && models ? { fetchedAt: row.fetched_at, models } : null;
  }

  private saveModels(accountId: string, models: ModelInfo[]) {
    this.db()
      .prepare(
        'INSERT OR REPLACE INTO models_cache (account_id, fetched_at, models) VALUES (?, ?, ?)',
      )
      .run(accountId, Date.now(), JSON.stringify(models));
  }

  /** One request's tokens and list-price cost; a failure to write never breaks the answer. */
  private saveUsage(
    provider: ProviderId,
    accountId: string,
    model: string,
    info: ModelInfo | undefined,
    tokens: { input: number; output: number },
  ) {
    try {
      const cost = costOf(provider, model, tokens, info?.price);
      recordUsage(this.db(), { accountId, model, ...tokens, cost });
    } catch (error) {
      console.error('usage not saved', error);
    }
  }

  private saveLimits(accountId: string, limits: ApiLimits) {
    this.db()
      .prepare('UPDATE accounts SET limits = ? WHERE id = ?')
      .run(JSON.stringify(limits), accountId);
  }
}
