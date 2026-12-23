import { z } from 'zod';

// Single source of truth for commands that cross a process boundary (renderer ↔ main ↔ core).
// Every input is strict: unknown fields are rejected, strings are bounded.

/** Backup ids are folder names we generate: `20261201-142233-daily`. Nothing else can reach the fs. */
export const BackupId = z.string().regex(/^\d{8}-\d{6}-(daily|manual|migration|restore)$/);
export type BackupId = z.infer<typeof BackupId>;

export const BackupReason = z.enum(['daily', 'manual', 'migration', 'restore']);
export type BackupReason = z.infer<typeof BackupReason>;

export const BackupInfo = z.strictObject({
  id: BackupId,
  reason: BackupReason,
  createdAt: z.number().int(),
  schemaVersion: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type BackupInfo = z.infer<typeof BackupInfo>;

/** How the last session ended: clean, crashed but intact, damaged, or locked (key unreadable). */
export const RecoveryStatus = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ok') }),
  z.strictObject({ state: z.literal('recovered') }),
  z.strictObject({ state: z.literal('corrupt'), latestBackup: BackupId.nullable() }),
  // The database key cannot be read (e.g. another Windows user): nothing is opened or changed.
  z.strictObject({ state: z.literal('locked') }),
]);
export type RecoveryStatus = z.infer<typeof RecoveryStatus>;

/** Where the data lives and how much space it takes (bytes). */
export const StorageSummary = z.strictObject({
  dataDir: z.string().max(1024),
  databaseBytes: z.number().int().nonnegative(),
  backupsBytes: z.number().int().nonnegative(),
});
export type StorageSummary = z.infer<typeof StorageSummary>;

// ── Providers ──────────────────────────────────────────────────────────────────────────────────

/** Providers this build can talk to. A new one = new adapter in core + entry here + i18n. */
export const ProviderId = z.enum([
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'mistral',
  'perplexity',
  'qwen',
  'moonshot',
  'openrouter',
  'ollama',
  'lmstudio',
  'claude-code',
  'copilot',
  'codex',
  'antigravity',
  'vibe',
  'kimi',
  'custom',
]);
export type ProviderId = z.infer<typeof ProviderId>;

/** Providers reached through the user's own CLI and plan (ADR-025). */
export const CliProvider = z.enum([
  'claude-code',
  'copilot',
  'codex',
  'antigravity',
  'vibe',
  'kimi',
]);
export type CliProvider = z.infer<typeof CliProvider>;
/**
 * Plans whose terms do not let an app like this run their CLI: never offered nor started. Vibe:
 * Mistral's terms (read 2026-12-23) forbid combining it with a product offered to others.
 */
export const CLI_OFF: readonly ProviderId[] = ['vibe'];

/** Providers that run on this PC and need no key (local models, and every CLI: the user's own plan). */
export const LOCAL_PROVIDERS: readonly ProviderId[] = [
  'ollama',
  'lmstudio',
  ...CliProvider.options,
];
/** Providers whose key may be left empty (a local server or gateway that needs none). */
export const OPTIONAL_KEY: readonly ProviderId[] = ['custom'];

/** Alibaba Model Studio: a key only works in the region where it was created. */
export const QWEN_REGIONS = {
  singapore: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  us: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
  beijing: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
} as const;

/**
 * The address an account talks to, when it is not fixed by the provider: Qwen's region (or the
 * workspace host the console shows) and custom OpenAI-compatible endpoints. Only https, or plain
 * http on this PC — a key must never travel in clear text over a network.
 */
export function checkBaseUrl(provider: ProviderId, url: string | null): boolean {
  if (provider !== 'qwen' && provider !== 'custom') return url === null;
  if (url === null || url.length > 300) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash) return false;
  const local =
    u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (provider === 'qwen')
    return (
      (Object.values(QWEN_REGIONS) as string[]).includes(url) ||
      (u.protocol === 'https:' && u.hostname.endsWith('.aliyuncs.com'))
    );
  // A page could otherwise use a custom endpoint to probe the local network (routers, cloud metadata).
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const loopbackTls = u.protocol === 'https:' && (host === '127.0.0.1' || host === 'localhost');
  return (u.protocol === 'https:' && !isPrivateIp(host)) || local || loopbackTls;
}

/**
 * True for IP addresses on this PC or the local network (loopback, private, link-local, unique
 * local, unspecified). Anything starting with "::" counts, which covers IPv4-mapped IPv6 in both
 * spellings (URL turns ::ffff:10.0.0.1 into ::ffff:a00:1). Expects an IP, not a host name.
 */
export function isPrivateIp(ip: string): boolean {
  return (
    /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
    /^(::|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip)
  );
}

export const BaseUrl = z.string().max(300).nullable();

export const AccountId = z.uuid();
export type AccountId = z.infer<typeof AccountId>;

export const AccountAlias = z.string().trim().min(1).max(40);

/** Printable ASCII without spaces: what every provider key looks like; anything else is a paste error. */
export const ApiKey = z
  .string()
  .min(8)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

/** How sure we are about a capability. `unknown` is shown as "?", never guessed. */
export const Support = z.enum(['supported', 'partial', 'unsupported', 'unknown']);
export type Support = z.infer<typeof Support>;

export const ModelInfo = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  contextTokens: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  imageIn: Support,
  files: Support,
  tools: Support,
  reasoning: Support,
  webSearch: Support,
  /** Effort levels the model accepts, in order; empty = no effort setting. */
  efforts: z.array(z.string().max(16)).max(10),
  /** Where the capabilities come from: the provider's API, our dated registry, or nowhere. */
  source: z.enum(['live', 'registry', 'none']),
  /** When the registry entry was checked against the provider's docs (YYYY-MM-DD), if any. */
  checkedAt: z.string().max(10).nullable(),
  /** `main`: current models, shown by default. `more`: deprecated, dated copies and variants. */
  tier: z.enum(['main', 'more']),
  /** Parameter count as the runtime states it ("270M", "4.0B"); local models only, else null. */
  params: z.string().max(12).nullable(),
  /** true = the provider states it costs nothing (price 0 or a documented free tier); false = paid;
   *  null = not stated. Never guessed. */
  free: z.boolean().nullable(),
  /** List price in USD per 1M tokens for a short request, as the provider states it live
   *  (OpenRouter) or as our dated table has it; null = not stated. Lists cached before it existed
   *  read as null. */
  price: z
    .strictObject({ input: z.number().nonnegative(), output: z.number().nonnegative() })
    .nullable()
    .default(null),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

/**
 * Rate limits exactly as the provider's response headers stated them; null fields were not sent.
 * Providers do not say over which period, so no unit is claimed.
 */
export const ApiLimits = z.strictObject({
  requests: z.number().int().nonnegative().nullable(),
  tokens: z.number().int().nonnegative().nullable(),
  readAt: z.number().int(),
});
export type ApiLimits = z.infer<typeof ApiLimits>;

/** A monthly cap: a cent to a million dollars, in cents. */
export const UsdCap = z
  .number()
  .min(0.01)
  .max(1_000_000)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'whole cents');
export const CapWarn = z.number().int().min(1).max(100);

export const AccountInfo = z.strictObject({
  id: AccountId,
  provider: ProviderId,
  alias: AccountAlias,
  preferred: z.boolean(),
  /** Last 4 characters of the key, for recognising it; null for local providers. */
  keyHint: z.string().max(4).nullable(),
  createdAt: z.number().int(),
  limits: ApiLimits.nullable(),
  /** What the provider said about the key on the last call this session: `rejected` = expired,
   *  revoked or without permission to chat. `unknown` until a call is made. */
  keyState: z.enum(['ok', 'rejected', 'unknown']),
  /** Region or endpoint address for Qwen and custom endpoints; null for everyone else. */
  baseUrl: BaseUrl,
  /** Monthly spend cap in USD (null = none) and the percentage of it that warns first. */
  cap: UsdCap.nullable(),
  capWarn: CapWarn,
});
export type AccountInfo = z.infer<typeof AccountInfo>;

/**
 * Spend per account, computed here from the tokens each answer reported and our dated prices (USD).
 * `unpriced` counts this month's requests nobody states a price for: they are not in `month`.
 */
export const UsageAccount = z.strictObject({
  accountId: AccountId,
  month: z.number().nonnegative(),
  today: z.number().nonnegative(),
  unpriced: z.number().int().nonnegative(),
  /** Requests and tokens this month, priced or not. */
  requests: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  /** Spend per local day, the last 14 days, oldest first (today last). */
  days: z.array(z.number().nonnegative()).length(14),
  /** End-of-month spend at this month's pace so far; null before any spend. */
  projected: z.number().nonnegative().nullable(),
});
export type UsageAccount = z.infer<typeof UsageAccount>;
export const CapPolicy = z.enum(['pause', 'suggest', 'warn']);
export type CapPolicy = z.infer<typeof CapPolicy>;
export const UsageSummary = z.strictObject({
  /** What happens at an account's cap: its work pauses, the same naming another account, or a warning only. */
  capPolicy: CapPolicy,
  month: z.number().nonnegative(),
  today: z.number().nonnegative(),
  tokensToday: z.number().int().nonnegative(),
  accounts: z.array(UsageAccount),
  /** When the price table was checked against the providers' pages (YYYY-MM-DD). */
  pricesCheckedAt: z.string().max(10),
});
export type UsageSummary = z.infer<typeof UsageSummary>;
export const UsageCapInput = z.strictObject({
  accountId: AccountId,
  cap: UsdCap.nullable(),
  capWarn: CapWarn,
});
export type UsageCapInput = z.infer<typeof UsageCapInput>;

export const ProviderErrorKind = z.enum([
  'auth',
  'credit',
  'entitlement',
  'not_found',
  'rate_limit',
  'timeout',
  'server',
  'network',
  'bad_request',
  'unavailable', // local runtime not running
  'cap', // the account reached its monthly spend cap (Orquel's own, not the provider's)
  'cap_other', // the same, and another account of this provider still has room
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

export const ProviderErrorInfo = z.strictObject({
  kind: ProviderErrorKind,
  status: z.number().int().nullable(),
  retryAfterMs: z.number().int().nonnegative().nullable(),
});
export type ProviderErrorInfo = z.infer<typeof ProviderErrorInfo>;

export const TestResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), models: z.number().int(), limits: ApiLimits.nullable() }),
  z.strictObject({ ok: z.literal(false), error: ProviderErrorInfo }),
]);
export type TestResult = z.infer<typeof TestResult>;

export const ChatMessage = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(200_000),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const StreamId = z.uuid();

export const ConversationId = z.uuid();
export const ConversationTitle = z.string().trim().min(1).max(200);

/**
 * What the renderer asks for; main adds the key before it goes to the core. The core keeps the
 * history: `text` is the new message (the conversation is created on its first one); null asks
 * again for the last message, dropping the answer after it.
 */
export const ChatSendInput = z.strictObject({
  streamId: StreamId,
  conversationId: ConversationId,
  accountId: AccountId,
  model: z.string().min(1).max(200),
  /** The name shown for the model, kept with the answer. */
  modelName: z.string().min(1).max(200),
  effort: z.string().max(16).nullable(),
  text: ChatMessage.shape.content.nullable(),
  /** Editing a past message: `text` becomes a new branch beside this user message. */
  editOf: z.uuid().nullable().optional(),
  /** A new chat's project, picked before its first message (later changes: conversations.setProject). */
  projectId: z.uuid().nullable().optional(),
  /** A new chat's browser switch, set before its first message (later: conversations.setBrowser). */
  browser: z.boolean().optional(),
});
export type ChatSendInput = z.infer<typeof ChatSendInput>;

const TITLE_CHARS = 80;
/** A title from the first message: its first line, cut at a word near TITLE_CHARS. */
export function titleFrom(text: string): string {
  const line = (text.trim().split(/\r?\n/, 1)[0] ?? '').replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_CHARS) return line;
  const cut = line.slice(0, TITLE_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** From a detached conversation window to the main window. */
export const MAX_ARTIFACTS = 20;
/** One artifact: fenced block `index` of a saved answer. */
export const ArtifactRef = z.strictObject({
  messageId: z.uuid(),
  index: z
    .number()
    .int()
    .min(0)
    .max(MAX_ARTIFACTS - 1),
});
export type ArtifactRef = z.infer<typeof ArtifactRef>;

export const ToMain = z.discriminatedUnion('type', [
  /** Back to the main window as a tab (the detached window closes). */
  z.strictObject({ type: z.literal('attach'), conversationId: ConversationId }),
  /** Something that lives in the main window: settings, providers, connect dialog. */
  z.strictObject({
    type: z.literal('action'),
    action: z.enum([
      'providers',
      'settings',
      'connect',
      'compare',
      'usage',
      'tasks',
      'approvals',
      'licence',
    ]),
  }),
  /** An answer's preview, opened as a tab of the main window (a detached window has no tabs). */
  z.strictObject({ type: z.literal('artifact'), ...ArtifactRef.shape }),
]);
export type ToMain = z.infer<typeof ToMain>;

/** The answer to "close with tasks running?": nothing, quit (tasks are interrupted), or hide to the tray. */
export const CloseChoice = z.enum(['cancel', 'stop', 'background']);
export type CloseChoice = z.infer<typeof CloseChoice>;
/** A pasted licence key (main checks its signature; the length cap only stops abuse). */
/** When to install a downloaded update: close now and come back, when Orquel closes, or not. */
export const UpdatePlan = z.enum(['now', 'quit', 'cancel']);
export type UpdatePlan = z.infer<typeof UpdatePlan>;

export const LicenceKey = z.string().max(400);

/** Unsent text of a conversation (or of a new one, by the id it will get); '' deletes it. */
export const DraftSave = z.strictObject({
  key: z.uuid(),
  text: z.string().max(200_000),
});
export type DraftSave = z.infer<typeof DraftSave>;

export const ExportFormat = z.enum(['markdown', 'json', 'html']);
export type ExportFormat = z.infer<typeof ExportFormat>;
export const ExportInput = z.strictObject({ id: ConversationId, format: ExportFormat });
/** Words main puts in an exported file, in the app language (the core has no translations). */
export const ExportLabels = z.strictObject({
  lang: z.enum(['en', 'es']),
  you: z.string().max(200),
  model: z.string().max(200),
  empty: z.string().max(200),
  stopped: z.string().max(200),
  cutShort: z.string().max(200),
  failed: z.string().max(200),
});
export type ExportLabels = z.infer<typeof ExportLabels>;
export const ExportResult = z.strictObject({ filename: z.string(), content: z.string() });
export type ExportResult = z.infer<typeof ExportResult>;
export const BranchInput = z.strictObject({ id: ConversationId, messageId: z.uuid() });

/** Compare: one model's column. Saved nowhere until `keep`. */
export const CompareInput = z.strictObject({
  streamId: StreamId,
  /** The conversation it started from (its history goes along), or null. */
  conversationId: ConversationId.nullable(),
  accountId: AccountId,
  model: z.string().min(1).max(200),
  modelName: z.string().min(1).max(200),
  effort: z.string().max(16).nullable(),
  text: ChatMessage.shape.content,
  /** The columns of one round share it: the arena counts them as compared together. */
  round: z.uuid(),
  blind: z.boolean(),
});
export type CompareInput = z.infer<typeof CompareInput>;
/** Keep a compared answer: into the conversation it came from, or a new one with this id. */
export const KeepInput = z.strictObject({ streamId: StreamId, conversationId: ConversationId });
export type KeepInput = z.infer<typeof KeepInput>;

/** The personal arena: per model, how often its compared answer was the one you kept. */
export const ArenaStats = z.strictObject({
  /** Every recorded choice, and how many of them were blind. */
  choices: z.number().int(),
  blind: z.number().int(),
  rows: z.array(
    z.strictObject({
      provider: z.string(),
      model: z.string(),
      name: z.string(),
      picked: z.number().int(),
      compared: z.number().int(),
    }),
  ),
});
export type ArenaStats = z.infer<typeof ArenaStats>;
export const ArenaStatsInput = z.strictObject({ blindOnly: z.boolean() });

/** What an export holds before anything is written; `id` is passed back to import it. */
export const ImportPreview = z.strictObject({
  id: z.uuid(),
  sources: z.array(z.enum(['chatgpt', 'claude'])),
  /** New conversations (already imported ones are not counted here). */
  conversations: z.number().int(),
  messages: z.number().int(),
  alreadyHere: z.number().int(),
  from: z.number().int().nullable(),
  to: z.number().int().nullable(),
});
export type ImportPreview = z.infer<typeof ImportPreview>;
export const ImportResult = z.strictObject({
  imported: z.number().int(),
  skipped: z.number().int(),
});
export type ImportResult = z.infer<typeof ImportResult>;

export const ConversationView = z.enum(['active', 'archived', 'trash']);
export type ConversationView = z.infer<typeof ConversationView>;

export const ConversationListInput = z.strictObject({
  view: ConversationView,
  /** Words matched against titles and every message (diacritics folded). */
  query: z.string().max(200),
  limit: z.number().int().min(1).max(1000),
});
export type ConversationListInput = z.infer<typeof ConversationListInput>;

export const ConversationSummary = z.strictObject({
  id: ConversationId,
  title: z.string(),
  updatedAt: z.number().int(),
  pinned: z.boolean(),
  archived: z.boolean(),
  trashedAt: z.number().int().nullable(),
  /** Who gave the latest answer, for the provider filter; null before the first answer. */
  provider: ProviderId.nullable(),
  /** With a search: the best matching passage, matched words in [brackets]. */
  snippet: z.string().nullable(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const ConversationList = z.strictObject({
  items: z.array(ConversationSummary),
  /** Every match in this view, also those past `limit`. */
  total: z.number().int(),
  /** How many conversations each view holds, ignoring the search. */
  counts: z.strictObject({
    active: z.number().int(),
    archived: z.number().int(),
    trash: z.number().int(),
  }),
});
export type ConversationList = z.infer<typeof ConversationList>;

/** Tools an API model may call: files in a chat's project, web pages when its browser is on. */
export const ToolName = z.enum([
  'list_files',
  'read_file',
  'write_file',
  'delete_file',
  'run_command',
  'open_page',
  'read_page',
  'click',
  'type_text',
  'mcp_tool',
]);
export type ToolName = z.infer<typeof ToolName>;
/** One tool call as the chat shows it, from asking to its end. */
export const ToolStep = z.strictObject({
  id: z.string().min(1).max(200),
  tool: ToolName,
  /** Inside the project, as the model gave it (already checked when it is not 'refused'); for the
   *  browser, the page address or the element acted on; for MCP, "server › tool". */
  path: z.string().max(1000),
  category: z.enum(['read', 'write', 'delete', 'execute', 'network', 'browse', 'act', 'mcp']),
  state: z.enum(['asking', 'running', 'done', 'refused', 'failed']),
  /** Commands: the line as the user reads it, its output (end kept) and exit code. */
  command: z.string().max(5000).nullable().default(null),
  output: z.string().max(20_000).nullable().default(null),
  exitCode: z.number().int().nullable().default(null),
  /** Whether the card may offer "always" (never for deletes, installs, inline code, network). */
  canAlways: z.boolean().default(false),
  /** While asking: the approval to answer. */
  approvalId: z.uuid().nullable(),
  /** What a write would put in the file (capped), shown as text only. */
  preview: z.string().max(20_000).nullable(),
  /** What decided: a rule's scope, the mode, askAll, untrusted, or the user. */
  rule: z.string().max(32),
  error: z.string().max(64).nullable(),
});
export type ToolStep = z.infer<typeof ToolStep>;

// ── MCP servers ────────────────────────────────────────────────────────────────────────────────

export const McpServerId = z.uuid();
/** An environment variable (stdio) or header (http) name; its value lives in main's secret store. */
export const McpSecretName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** https anywhere; plain http only to this PC. No user:password in the address. */
export const McpUrl = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
      );
    } catch {
      return false;
    }
  });
export const McpServerInput = z.discriminatedUnion('transport', [
  z.strictObject({
    transport: z.literal('stdio'),
    name: z.string().trim().min(1).max(64),
    /** A program name on PATH or a full path; arguments go one by one, never through a shell. */
    command: z.string().trim().min(1).max(1000),
    args: z.array(z.string().max(4000)).max(64),
  }),
  z.strictObject({
    transport: z.literal('http'),
    name: z.string().trim().min(1).max(64),
    url: McpUrl,
  }),
]);
export type McpServerInput = z.infer<typeof McpServerInput>;
export const McpSecret = z.strictObject({
  name: McpSecretName,
  value: z.string().min(1).max(10_000),
});
/** From the page: the server and its secret values, which main keeps and the core never stores. */
export const McpAddInput = z.strictObject({
  server: McpServerInput,
  secrets: z.array(McpSecret).max(16),
});
export type McpAddInput = z.infer<typeof McpAddInput>;
export const McpToggleInput = z.strictObject({ id: McpServerId, enabled: z.boolean() });
export const McpStatus = z.enum(['stopped', 'starting', 'running', 'failed']);
export const McpServerInfo = z.strictObject({
  id: McpServerId,
  name: z.string(),
  transport: z.enum(['stdio', 'http']),
  command: z.string().nullable(),
  args: z.array(z.string()),
  url: z.string().nullable(),
  secrets: z.array(z.string()),
  enabled: z.boolean(),
  status: McpStatus,
  /** Why it is down: a short code the page explains. */
  error: z.string().max(64).nullable(),
  /** As the server describes them: untrusted text, shown as text only. */
  tools: z
    .array(z.strictObject({ name: z.string().max(200), description: z.string().max(1000) }))
    .max(200),
});
export type McpServerInfo = z.infer<typeof McpServerInfo>;
/** Main to core: the secret values of the servers an answer may start. */
const McpSecrets = z.array(
  z.strictObject({ id: McpServerId, secrets: z.array(McpSecret).max(16) }),
);

// ── Skills ─────────────────────────────────────────────────────────────────────────────────────

export const SkillScope = z.enum([
  'global',
  'provider',
  'account',
  'model',
  'project',
  'conversation',
]);
export type SkillScope = z.infer<typeof SkillScope>;
/** When two skills of the same name apply, the first scope here wins (Orquel's safety rules are above all). */
export const SKILL_PRECEDENCE: readonly SkillScope[] = [
  'conversation',
  'project',
  'model',
  'account',
  'provider',
  'global',
];
export const SkillKind = z.enum(['instruction', 'tool', 'workflow']);
export type SkillKind = z.infer<typeof SkillKind>;
export const SkillSource = z.enum(['new', 'file', 'folder', 'zip', 'github']);
export type SkillSource = z.infer<typeof SkillSource>;
export const SkillId = z.uuid();
/** A whole SKILL.md, frontmatter included. */
export const MAX_SKILL_CHARS = 100_000;
export const SkillBody = z.string().min(1).max(MAX_SKILL_CHARS);
/** Where a skill applies: `target` is '' for global, else the provider, account, model, project or conversation id. */
export const SkillPlace = z.strictObject({
  scope: SkillScope,
  target: z.string().max(200),
});
export type SkillPlace = z.infer<typeof SkillPlace>;
export const SkillInfo = z.strictObject({
  id: SkillId,
  name: z.string(),
  description: z.string(),
  ...SkillPlace.shape,
  /** What `target` is called now (account alias, project or chat title); null when it is gone. */
  targetName: z.string().nullable(),
  kind: SkillKind,
  enabled: z.boolean(),
  version: z.number().int(),
  source: SkillSource,
  /** The GitHub address or file name it came from. */
  origin: z.string().nullable(),
  updatedAt: z.number().int(),
  /** Files it came with besides SKILL.md, and how many of them are scripts. */
  files: z.array(z.string()),
  scripts: z.number().int(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;
export const SkillDetail = z.strictObject({
  ...SkillInfo.shape,
  body: z.string(),
  versions: z.array(z.strictObject({ version: z.number().int(), createdAt: z.number().int() })),
});
export type SkillDetail = z.infer<typeof SkillDetail>;
export const SkillCreateInput = z.strictObject({ body: SkillBody, ...SkillPlace.shape });
export type SkillCreateInput = z.infer<typeof SkillCreateInput>;
export const SkillUpdateInput = z.strictObject({
  id: SkillId,
  body: SkillBody.optional(),
  place: SkillPlace.optional(),
  enabled: z.boolean().optional(),
});
export type SkillUpdateInput = z.infer<typeof SkillUpdateInput>;
export const SkillVersionInput = z.strictObject({ id: SkillId, version: z.number().int().min(1) });
/** Why a SKILL.md cannot be used. */
export const SkillProblem = z.enum([
  'no-frontmatter',
  'no-name',
  'long-name',
  'no-description',
  'long-description',
  'bad-scope',
  'bad-kind',
  'too-big',
]);
export type SkillProblem = z.infer<typeof SkillProblem>;
export interface ParsedSkill {
  name: string;
  description: string;
  kind: SkillKind;
  scope: SkillScope | null;
  /** The text after the frontmatter: what the model reads. */
  instructions: string;
  problem: SkillProblem | null;
}

/**
 * Reads the frontmatter of a SKILL.md: `key: value` lines, quoted or not, and `>` / `|` blocks.
 * shortcut: a YAML subset (no nested maps or lists), enough for Agent Skills; a YAML parser if needed.
 */
export function parseSkill(text: string): ParsedSkill {
  const empty = { name: '', description: '', kind: 'instruction' as const, scope: null };
  if (text.length > MAX_SKILL_CHARS) return { ...empty, instructions: '', problem: 'too-big' };
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { ...empty, instructions: text.trim(), problem: 'no-frontmatter' };
  const fields = new Map<string, string>();
  const lines = (match[1] ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const field = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(lines[i] ?? '');
    if (!field) continue;
    let value = (field[2] ?? '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s|$)/.test(lines[i + 1] ?? ''))
        block.push((lines[++i] ?? '').trim());
      value = block.join(value.startsWith('>') ? ' ' : '\n').trim();
    } else if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    fields.set((field[1] ?? '').toLowerCase(), value);
  }
  const name = (fields.get('name') ?? '').replace(/\s+/g, ' ').trim();
  const description = (fields.get('description') ?? '').trim();
  const kind = SkillKind.safeParse(fields.get('kind') ?? 'instruction');
  const scope = fields.has('scope') ? SkillScope.safeParse(fields.get('scope')) : null;
  const instructions = text.slice(match[0].length).trim();
  const problem: SkillProblem | null = !name
    ? 'no-name'
    : name.length > 64
      ? 'long-name'
      : !description
        ? 'no-description'
        : description.length > 1024
          ? 'long-description'
          : !kind.success
            ? 'bad-kind'
            : scope && !scope.success
              ? 'bad-scope'
              : null;
  return {
    name: name.slice(0, 64),
    description: description.slice(0, 1024),
    kind: kind.data ?? 'instruction',
    scope: scope?.data ?? null,
    instructions,
    problem,
  };
}

export const SkillCandidate = z.strictObject({
  /** Folder inside the source ('' at its top). */
  dir: z.string(),
  name: z.string(),
  description: z.string(),
  kind: SkillKind,
  /** The scope its frontmatter suggests. */
  scope: SkillScope.nullable(),
  body: z.string(),
  files: z.array(z.string()),
  scripts: z.array(z.string()),
  problem: SkillProblem.nullable(),
});
export type SkillCandidate = z.infer<typeof SkillCandidate>;
export const SkillPreview = z.strictObject({
  id: z.uuid(),
  source: SkillSource,
  origin: z.string(),
  candidates: z.array(SkillCandidate),
});
export type SkillPreview = z.infer<typeof SkillPreview>;
/** A public repository, or a folder of one (`/tree/<branch>/<path>`). */
export const GithubUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\/tree\/[^\s?#]+)?\/?$/);
/** What the native picker opens to install skills. */
export const SkillPick = z.enum(['file', 'folder', 'zip']);
export type SkillPick = z.infer<typeof SkillPick>;
export const SkillInstallInput = z.strictObject({
  id: z.uuid(),
  index: z.number().int().min(0).max(49),
  ...SkillPlace.shape,
  enabled: z.boolean(),
});
export type SkillInstallInput = z.infer<typeof SkillInstallInput>;
/** One skill as it reached an answer: applied, set aside by a more specific one, or text only. */
export const ContextSkill = z.strictObject({
  id: SkillId,
  name: z.string(),
  scope: SkillScope,
  /** left-out: past the size cap for one answer (the broadest skills go first). */
  state: z.enum(['applied', 'overridden', 'text-only', 'left-out']),
  /** The skill that won, when this one was overridden. */
  by: z.string().nullable(),
});
export type ContextSkill = z.infer<typeof ContextSkill>;
// ── Memory ──────────────────────────────────────────────────────────────────────────────────────

export const MAX_MEMORY_FACTS = 200;
export const MAX_MEMORY_FACT = 500;
/** All the facts of one answer together; the memory section never grows past this. */
export const MAX_MEMORY_CHARS = 8192;
export const MemoryFactId = z.uuid();
export const MemoryFactText = z.string().trim().min(1).max(MAX_MEMORY_FACT);
export const MemoryFact = z.strictObject({
  id: MemoryFactId,
  text: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type MemoryFact = z.infer<typeof MemoryFact>;
/** The facts, newest first, and the providers that never get them. */
export const MemoryView = z.strictObject({
  facts: z.array(MemoryFact).max(MAX_MEMORY_FACTS),
  excluded: z.array(ProviderId),
});
export type MemoryView = z.infer<typeof MemoryView>;
/** No id: a new fact. */
export const MemorySaveInput = z.strictObject({
  id: MemoryFactId.optional(),
  text: MemoryFactText,
});
export type MemorySaveInput = z.infer<typeof MemorySaveInput>;
export const MemoryExcludeInput = z.strictObject({ provider: ProviderId, excluded: z.boolean() });
export type MemoryExcludeInput = z.infer<typeof MemoryExcludeInput>;
/** Memory as it reached an answer: the facts sent (as they were then), or not sent to this provider. */
export const ContextMemory = z.strictObject({
  state: z.enum(['sent', 'excluded']),
  facts: z.array(z.string().max(MAX_MEMORY_FACT)).max(MAX_MEMORY_FACTS),
});
export type ContextMemory = z.infer<typeof ContextMemory>;

/** What shaped an answer, shown with it. `system`: how the instructions reached the model. */
export const AnswerContext = z.strictObject({
  skills: z.array(ContextSkill).max(500),
  system: z.enum(['field', 'prompt']),
  memory: ContextMemory.nullable().default(null),
});
export type AnswerContext = z.infer<typeof AnswerContext>;

export const StoredTurn = z.strictObject({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  reasoning: z.string(),
  model: z.string().nullable(),
  modelName: z.string().nullable(),
  provider: ProviderId.nullable(),
  /** 'streaming' only while the answer is being written; a crash leaves it 'cancelled'. */
  state: z.enum(['streaming', 'done', 'cancelled', 'max_tokens', 'error']),
  error: ProviderErrorInfo.nullable(),
  /** A user message with other versions (edits): all of them in order, this one included. */
  branches: z.array(z.uuid()),
  /** An answer in a project: what its model did with the file tools, as each call ended. */
  steps: z.array(ToolStep).max(500),
  /** Its file changes can still be put back (a copy of each original is kept). */
  undoable: z.boolean(),
  /** Skills that shaped the answer (null: none, or saved before skills existed). */
  context: AnswerContext.nullable().default(null),
});
export type StoredTurn = z.infer<typeof StoredTurn>;

export const ConversationDetail = z.strictObject({
  ...ConversationSummary.shape,
  /** The model it last talked to, picked again when it is opened. */
  choice: z
    .strictObject({
      accountId: AccountId,
      model: z.string(),
      modelName: z.string(),
      effort: z.string().nullable(),
    })
    .nullable(),
  turns: z.array(StoredTurn),
  /** The project folder its model may work in (with file tools); null = chat only. */
  projectId: z.uuid().nullable(),
  /** Its model may open and use web pages (browser tools). */
  browser: z.boolean(),
});
export type ConversationDetail = z.infer<typeof ConversationDetail>;

export const ConversationUpdate = z.strictObject({
  id: ConversationId,
  title: ConversationTitle.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type ConversationUpdate = z.infer<typeof ConversationUpdate>;

export const ChatEvent = z.discriminatedUnion('type', [
  z.strictObject({ streamId: StreamId, type: z.literal('text'), delta: z.string() }),
  z.strictObject({ streamId: StreamId, type: z.literal('reasoning'), delta: z.string() }),
  z.strictObject({
    streamId: StreamId,
    type: z.literal('usage'),
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
  }),
  z.strictObject({ streamId: StreamId, type: z.literal('error'), error: ProviderErrorInfo }),
  z.strictObject({ streamId: StreamId, type: z.literal('tool'), step: ToolStep }),
  z.strictObject({ streamId: StreamId, type: z.literal('context'), context: AnswerContext }),
  z.strictObject({
    streamId: StreamId,
    type: z.literal('done'),
    /** 'end' (finished), 'max_tokens', 'cancelled', 'error' or the provider's own reason. */
    stopReason: z.string().max(64),
  }),
]);
export type ChatEvent = z.infer<typeof ChatEvent>;

// ── Tasks ──────────────────────────────────────────────────────────────────────────────────────

export const TaskState = z.enum([
  'queued',
  'running',
  'waiting_approval',
  'paused',
  'interrupted',
  'resumable',
  'failed',
  'done',
  'cancelled',
]);
export type TaskState = z.infer<typeof TaskState>;

/** How many tasks of one provider run at once. One CLI install = one person's plan; a local model = this PC. */
export const queueLimit = (provider: ProviderId): number =>
  LOCAL_PROVIDERS.includes(provider) ? 1 : 3;

export const TaskId = z.uuid();
/** A title shows as a name: control and bidi/format characters (‮gnp.exe) are dropped, not shown. */
export const plainTitle = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (/\s/.test(c) ? ' ' : '')).trim();
/** A path or command as it really is: control and format characters shown as \u{…}, never applied. */
export const visibleText = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`);
export const TaskTitle = z.string().overwrite(plainTitle).min(1).max(120);
export const TaskPrompt = z.string().trim().min(1).max(200_000);

export const TaskStepInfo = z.strictObject({
  seq: z.number().int().positive(),
  kind: z.string(),
  state: z.enum(['running', 'done', 'failed', 'cancelled', 'interrupted']),
  sideEffects: z.boolean(),
  startedAt: z.number().int(),
  finishedAt: z.number().int().nullable(),
});
export type TaskStepInfo = z.infer<typeof TaskStepInfo>;

/** A path a task holds while it runs: relative, no "..", no drive or leading slash. */
export const LockPath = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^(?![\\/])(?![a-z]:)(?!.*(^|[\\/])\.\.([\\/]|$))[^\0<>|"?*]+$/i)
  // Each segment: letters of any script, ASCII digits and a few signs only (no %VAR%, ~, $, ":" streams,
  // control or bidi characters); not ending in "." or " " (Windows drops them: a.txt. is a.txt); not
  // dots only; not a Windows device name, whatever follows it (CON, nul .txt, COM1.md, CONIN$…).
  .refine(
    (path) =>
      path
        .split(/[\\/]/)
        .every(
          (part) =>
            /^[\p{L}0-9 _\-.()[\]@+,=&']+$/u.test(part) &&
            !/[. ]$/.test(part) &&
            !/^\.+$/.test(part) &&
            !/^(con|prn|aux|nul|com\d|lpt\d|conin|conout|clock)$/i.test(
              part.split('.')[0]?.trim() ?? '',
            ),
        ),
    { message: 'a path inside the project' },
  );

/** How two lock paths are compared: no case, either slash, no trailing slash (Windows paths). */
export const lockKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** One step of a coordinator plan or recipe: who does what, after which earlier steps. */
export const PlanStep = z.strictObject({
  title: TaskTitle,
  prompt: TaskPrompt,
  accountId: AccountId,
  model: z.string().min(1).max(200),
  effort: z.string().max(32).nullable(),
  /** Indexes of earlier steps in the same plan, each once. */
  dependsOn: z
    .array(z.number().int().nonnegative())
    .max(8)
    .refine((deps) => new Set(deps).size === deps.length, { message: 'each step once' }),
  files: z.array(LockPath).max(20),
});
export type PlanStep = z.infer<typeof PlanStep>;
export const MAX_PLAN_STEPS = 8;
export const PlanSteps = z
  .array(PlanStep)
  .min(1)
  .max(MAX_PLAN_STEPS)
  .refine((steps) => steps.every((st, i) => st.dependsOn.every((d) => d < i)), {
    message: 'a step can only depend on earlier steps',
  });

/** A model the coordinator may hand a step to (the page lists what the user has). */
export const PlanChoice = z.strictObject({
  accountId: AccountId,
  model: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
});
export type PlanChoice = z.infer<typeof PlanChoice>;
export const PlanRequest = z.string().trim().min(1).max(20_000);
export const Coordinator = z.strictObject({
  accountId: AccountId,
  model: z.string().min(1).max(200),
  effort: z.string().max(32).nullable(),
});
export type Coordinator = z.infer<typeof Coordinator>;
/** Renderer inputs; main adds the keys. */
export const TaskPlanInput = z.strictObject({
  request: PlanRequest,
  coordinator: Coordinator,
  choices: z.array(PlanChoice).min(1).max(40),
});
export type TaskPlanInput = z.infer<typeof TaskPlanInput>;
export const TaskApproveInput = z.strictObject({
  request: PlanRequest,
  coordinator: Coordinator,
  steps: PlanSteps,
});
export type TaskApproveInput = z.infer<typeof TaskApproveInput>;

export const RecipeId = z.uuid();
export const Recipe = z.strictObject({
  id: RecipeId,
  name: z.string(),
  steps: z.array(PlanStep),
  createdAt: z.number().int(),
});
export type Recipe = z.infer<typeof Recipe>;
export const RecipeSaveInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  steps: PlanSteps,
});
export type RecipeSaveInput = z.infer<typeof RecipeSaveInput>;

/** A folder the user added; agents may only work inside one. `path` is the real (canonical) path. */
export const ProjectId = z.uuid();
export const Project = z.strictObject({
  id: ProjectId,
  name: z.string(),
  path: z.string(),
  createdAt: z.number().int(),
  /** In a git repo, each chat writes in its own worktree and the user reviews before applying. */
  isolate: z.boolean(),
  /** Its chats send the user's memory (off by default). */
  memory: z.boolean(),
});
export type Project = z.infer<typeof Project>;
export const ProjectIsolateInput = z.strictObject({ id: ProjectId, isolate: z.boolean() });
export const ProjectMemoryInput = z.strictObject({ id: ProjectId, memory: z.boolean() });

// ── Artifacts ───────────────────────────────────────────────────────────────────────────────────

export const ArtifactKind = z.enum(['html', 'markdown']);
export type ArtifactKind = z.infer<typeof ArtifactKind>;
export const Artifact = z.strictObject({
  kind: ArtifactKind,
  title: z.string(),
  source: z.string(),
});
export type Artifact = z.infer<typeof Artifact>;

const FENCE = /^(`{3,}|~{3,})[ \t]*(html|markdown|md)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/gim;
/**
 * The HTML and Markdown fenced blocks of an answer, in order (at most MAX_ARTIFACTS). The title is
 * the HTML <title> or the first Markdown heading, else empty. Shared by the page and the core.
 */
export function findArtifacts(text: string): Artifact[] {
  const out: Artifact[] = [];
  for (const m of text.matchAll(FENCE)) {
    const kind = m[2]?.toLowerCase() === 'html' ? 'html' : 'markdown';
    const source = m[3] ?? '';
    if (!source.trim()) continue;
    const title =
      kind === 'html'
        ? (/<title[^>]*>([^<]{1,200})<\/title>/i.exec(source)?.[1] ?? '')
        : (/^#{1,6}[ \t]+(.{1,200})$/m.exec(source)?.[1] ?? '');
    out.push({ kind, title: title.trim(), source });
    if (out.length >= MAX_ARTIFACTS) break;
  }
  return out;
}

/** askAll: everything asks; askSensitive: the defaults below; autonomous: writes in projects free. */
export const PermissionMode = z.enum(['askAll', 'askSensitive', 'autonomous']);
export type PermissionMode = z.infer<typeof PermissionMode>;
/** browse: open and read web pages; act: click and type in them (sending a form always asks). */
export const PermissionCategory = z.enum([
  'read',
  'write',
  'delete',
  'execute',
  'network',
  'browse',
  'act',
  'mcp',
]);
export type PermissionCategory = z.infer<typeof PermissionCategory>;
/** allowlist: commands on the allow list run free, the rest ask (execute only). */
export const PermissionValue = z.enum(['free', 'ask', 'blocked', 'allowlist']);
export type PermissionValue = z.infer<typeof PermissionValue>;
/**
 * The values each category may take. Safety rules live here: deleting is never free (it always asks
 * or is blocked), and agent network access can only ask or be blocked.
 */
export const PERMISSION_CHOICES: Record<PermissionCategory, readonly PermissionValue[]> = {
  read: ['free', 'ask', 'blocked'],
  write: ['free', 'ask', 'blocked'],
  delete: ['ask', 'blocked'],
  execute: ['allowlist', 'ask', 'blocked'],
  network: ['ask', 'blocked'],
  browse: ['free', 'ask', 'blocked'],
  act: ['free', 'ask', 'blocked'],
  mcp: ['free', 'ask', 'blocked'],
};
export const PermissionScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('provider'), id: ProviderId }),
  z.strictObject({ kind: z.literal('project'), id: ProjectId }),
]);
export type PermissionScope = z.infer<typeof PermissionScope>;
export const PermissionRow = z.strictObject({
  category: PermissionCategory,
  value: PermissionValue,
  /** Where the value comes from: the mode's default, or a rule at that scope. */
  from: z.enum(['mode', 'global', 'provider', 'project']),
});
export type PermissionRow = z.infer<typeof PermissionRow>;
export const PermissionView = z.strictObject({
  mode: PermissionMode,
  rows: z.array(PermissionRow),
});
export type PermissionView = z.infer<typeof PermissionView>;
/** `value: null` removes the rule, so the scope inherits again. */
export const PermissionSetInput = z
  .strictObject({
    scope: PermissionScope,
    category: PermissionCategory,
    value: PermissionValue.nullable(),
  })
  .refine((r) => r.value === null || PERMISSION_CHOICES[r.category].includes(r.value), {
    message: 'value not allowed for this category',
  });
export type PermissionSetInput = z.infer<typeof PermissionSetInput>;

export const TaskInfo = z.strictObject({
  id: TaskId,
  title: z.string(),
  accountId: z.string().nullable(),
  provider: ProviderId,
  model: z.string(),
  effort: z.string().nullable(),
  state: TaskState,
  error: ProviderErrorInfo.nullable(),
  /** Only in tasks.get: the list leaves the answer out. */
  prompt: z.string().nullable(),
  result: z.string().nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  attempts: z.number().int().nonnegative(),
  retryAt: z.number().int().nullable(),
  /** Steps that finished before the app stopped, for the recovery card. */
  stepsDone: z.number().int().nonnegative(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  finishedAt: z.number().int().nullable(),
  /** Tasks this one waits for; their results are added to its prompt. */
  dependsOn: z.array(TaskId),
  /** Paths it holds while it runs: two tasks never hold the same one at once. */
  resources: z.array(z.string()),
  /** Shared by the tasks of one approved plan (or recipe run); null for a single task. */
  planId: z.string().nullable(),
  /** The coordinator's last task of a plan: it combines the others' results. */
  final: z.boolean(),
  /** Only in tasks.get: every attempt, in order (the replay timeline). */
  steps: z.array(TaskStepInfo).nullable(),
});
export type TaskInfo = z.infer<typeof TaskInfo>;

export const TaskList = z.strictObject({ paused: z.boolean(), tasks: z.array(TaskInfo) });
export type TaskList = z.infer<typeof TaskList>;

export const TaskAction = z.enum(['cancel', 'resume', 'restart', 'discard']);
export type TaskAction = z.infer<typeof TaskAction>;

/** Renderer input; main adds the account's key before it reaches the core. */
export const TaskCreateInput = z.strictObject({
  title: TaskTitle,
  prompt: TaskPrompt,
  accountId: AccountId,
  model: z.string().min(1).max(200),
  effort: z.string().max(32).nullable(),
});
export type TaskCreateInput = z.infer<typeof TaskCreateInput>;
export const TaskActInput = z.strictObject({ id: TaskId, action: TaskAction });
export type TaskActInput = z.infer<typeof TaskActInput>;

/** Renderer inputs for account commands (main checks them, then adds or strips the key). */
export const ConnectInput = z.strictObject({
  provider: ProviderId,
  alias: AccountAlias,
  key: ApiKey.nullable(),
  preferred: z.boolean(),
  baseUrl: BaseUrl,
});
export type ConnectInput = z.infer<typeof ConnectInput>;
export const TestInput = z.union([
  z.strictObject({ provider: ProviderId, key: ApiKey.nullable(), baseUrl: BaseUrl }),
  z.strictObject({ accountId: AccountId }),
]);
export type TestInput = z.infer<typeof TestInput>;
export const RenameInput = z.strictObject({ id: AccountId, alias: AccountAlias });
/** Replace an account's key (expired or rotated) without losing the account. */
export const UpdateKeyInput = z.strictObject({ id: AccountId, key: ApiKey });
export const ModelsListInput = z.strictObject({ accountId: AccountId, refresh: z.boolean() });

/** Fixed external pages the app may open in the browser; the renderer never sends a URL. */
export const EXTERNAL_LINKS = {
  'claude-code-install': 'https://code.claude.com/docs/en/setup',
  'codex-install': 'https://learn.chatgpt.com/docs/cli',
  'antigravity-install': 'https://antigravity.google/docs/cli',
  'vibe-install': 'https://docs.mistral.ai/mistral-vibe/introduction',
  'kimi-install': 'https://www.kimi.com/code/docs/en/',
  'copilot-install':
    'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
  'anthropic-keys': 'https://console.anthropic.com/settings/keys',
  'anthropic-billing': 'https://console.anthropic.com/settings/billing',
  'openai-keys': 'https://platform.openai.com/api-keys',
  'openai-billing': 'https://platform.openai.com/settings/organization/billing/overview',
  'google-keys': 'https://aistudio.google.com/apikey',
  'xai-console': 'https://console.x.ai',
  'deepseek-keys': 'https://platform.deepseek.com/api_keys',
  'deepseek-billing': 'https://platform.deepseek.com/top_up',
  'mistral-console': 'https://console.mistral.ai',
  'perplexity-keys': 'https://console.perplexity.ai',
  'qwen-console': 'https://modelstudio.console.alibabacloud.com',
  'moonshot-console': 'https://platform.kimi.ai',
  'openrouter-keys': 'https://openrouter.ai/keys',
  'openrouter-credits': 'https://openrouter.ai/settings/credits',
  'openrouter-models': 'https://openrouter.ai/models',
  'ollama-download': 'https://ollama.com/download',
  'ollama-models': 'https://ollama.com/search',
  'lmstudio-download': 'https://lmstudio.ai/download',
} as const;
export const ExternalLink = z.enum(
  Object.keys(EXTERNAL_LINKS) as [keyof typeof EXTERNAL_LINKS, ...(keyof typeof EXTERNAL_LINKS)[]],
);
export type ExternalLink = z.infer<typeof ExternalLink>;

/** Requests main sends to the core process, with the result type each one answers with. */
export const ConversationProjectInput = z.strictObject({
  id: ConversationId,
  projectId: ProjectId.nullable(),
});
export const ConversationBrowserInput = z.strictObject({
  id: ConversationId,
  browser: z.boolean(),
});
export const ApprovalAnswerInput = z.strictObject({
  id: z.uuid(),
  answer: z.enum(['once', 'always', 'deny']),
});
/** An agent action that waited (or waits) for the user. */
export const Approval = z.strictObject({
  id: z.uuid(),
  createdAt: z.number(),
  provider: ProviderId,
  model: z.string(),
  /** null: a browser action outside any project. */
  projectId: z.string().nullable(),
  conversationId: z.string().nullable(),
  taskId: z.string().nullable(),
  /** The answer (or task step) that asked. */
  runId: z.string(),
  category: PermissionCategory,
  action: z.string(),
  resource: z.string(),
  preview: z.string().nullable(),
  rule: z.string(),
  untrusted: z.boolean(),
  alwaysEntry: z.string().nullable(),
  state: z.enum(['pending', 'allowed', 'denied', 'expired']),
  decidedAt: z.number().nullable(),
});
export type Approval = z.infer<typeof Approval>;
export const AgentDecision = z.enum(['free', 'allowed', 'denied', 'blocked']);
/** What the activity page shows: agent actions only, newest first. */
export const ActivityQuery = z.strictObject({
  provider: ProviderId.nullable(),
  action: ToolName.nullable(),
  decision: AgentDecision.nullable(),
  /** Only entries at or after this time (ms). */
  since: z.number().int().min(0).nullable(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;
export const ActivityRow = z.strictObject({
  id: z.number().int(),
  at: z.number(),
  provider: z.string(),
  model: z.string().nullable(),
  action: z.string(),
  resource: z.string().nullable(),
  rule: z.string().nullable(),
  decision: AgentDecision.nullable(),
  result: z.enum(['ok', 'failed']).nullable(),
  projectId: z.string().nullable(),
  conversationId: z.string().nullable(),
});
export type ActivityRow = z.infer<typeof ActivityRow>;
/** A command the allow list lets run free: program name and its first arguments. */
export const AllowlistEntryInput = z.strictObject({ entry: z.string().min(1).max(200) });
export const UndoInput = z.strictObject({ id: z.uuid() });
export const UndoResult = z.strictObject({ restored: z.number().int(), removed: z.number().int() });
export type UndoResult = z.infer<typeof UndoResult>;

/** A chat's changes waiting in its own worktree, for review. Paths are relative to the project. */
export const ReviewFile = z.strictObject({
  path: z.string(),
  status: z.enum(['added', 'modified', 'deleted']),
  /** Line counts; null for a binary file. */
  added: z.number().int().nullable(),
  removed: z.number().int().nullable(),
});
export type ReviewFile = z.infer<typeof ReviewFile>;
export const ReviewStatus = z.strictObject({
  branch: z.string(),
  files: z.array(ReviewFile),
  /** More files changed than are listed. */
  truncated: z.boolean(),
});
export type ReviewStatus = z.infer<typeof ReviewStatus>;
export const ReviewInput = z.strictObject({ conversationId: ConversationId });
export const ReviewDiffInput = z.strictObject({
  conversationId: ConversationId,
  path: z.string().min(1).max(1000),
});
export const ReviewDiff = z.strictObject({
  text: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
});
export type ReviewDiff = z.infer<typeof ReviewDiff>;
export const ReviewApplyInput = z.strictObject({
  conversationId: ConversationId,
  /** Files left out: they are discarded with the worktree. */
  exclude: z.array(z.string().min(1).max(1000)).max(500),
});
export const ReviewApplyResult = z.strictObject({
  applied: z.boolean(),
  /** Files that changed in the project since, so nothing was applied. */
  conflicts: z.array(z.string()),
});
export type ReviewApplyResult = z.infer<typeof ReviewApplyResult>;

/** When the trial began and the latest moment seen (ms); kept in the database and by main. */
export const TrialMark = z.strictObject({
  started: z.number().int().positive(),
  seen: z.number().int().positive(),
});
export type TrialMark = z.infer<typeof TrialMark>;
export const AccessState = z.strictObject({
  mode: z.enum(['licence', 'trial', 'free']),
  daysLeft: z.number().int().min(0),
  mark: TrialMark,
});
export type AccessState = z.infer<typeof AccessState>;

export const CoreRequest = z.discriminatedUnion('cmd', [
  /** Main only: whether a licence is active, and main's copy of the trial. */
  z.strictObject({
    cmd: z.literal('licence.sync'),
    licensed: z.boolean(),
    mark: TrialMark.nullable(),
  }),
  z.strictObject({ cmd: z.literal('accounts.list') }),
  z.strictObject({
    cmd: z.literal('accounts.test'),
    provider: ProviderId,
    key: ApiKey.nullable(),
    baseUrl: BaseUrl,
    /** When testing a saved account: its limits are updated with what the API said. */
    accountId: AccountId.nullable(),
  }),
  z.strictObject({
    cmd: z.literal('accounts.add'),
    id: AccountId,
    provider: ProviderId,
    alias: AccountAlias,
    keyHint: z.string().max(4).nullable(),
    preferred: z.boolean(),
    baseUrl: BaseUrl,
  }),
  z.strictObject({ cmd: z.literal('accounts.rename'), id: AccountId, alias: AccountAlias }),
  z.strictObject({
    cmd: z.literal('accounts.keyChanged'),
    id: AccountId,
    keyHint: z.string().max(4),
  }),
  z.strictObject({ cmd: z.literal('accounts.setPreferred'), id: AccountId }),
  z.strictObject({ cmd: z.literal('accounts.remove'), id: AccountId }),
  z.strictObject({
    cmd: z.literal('models.list'),
    accountId: AccountId,
    key: ApiKey.nullable(),
    refresh: z.boolean(),
  }),
  z.strictObject({
    cmd: z.literal('chat.send'),
    ...ChatSendInput.shape,
    key: ApiKey.nullable(),
    mcp: McpSecrets.optional(),
  }),
  z.strictObject({ cmd: z.literal('chat.cancel'), streamId: StreamId }),
  z.strictObject({ cmd: z.literal('chat.compare'), ...CompareInput.shape, key: ApiKey.nullable() }),
  z.strictObject({ cmd: z.literal('conversations.keep'), ...KeepInput.shape }),
  z.strictObject({ cmd: z.literal('arena.stats'), ...ArenaStatsInput.shape }),
  z.strictObject({ cmd: z.literal('usage.summary') }),
  z.strictObject({ cmd: z.literal('usage.setCap'), ...UsageCapInput.shape }),
  z.strictObject({ cmd: z.literal('usage.exportCsv') }),
  z.strictObject({ cmd: z.literal('usage.setPolicy'), policy: CapPolicy }),
  z.strictObject({ cmd: z.literal('arena.clear') }),
  /** Paths come from the native open dialog in main, never from the page. */
  z.strictObject({
    cmd: z.literal('import.preview'),
    paths: z.array(z.string().min(1).max(1024)).min(1).max(16),
  }),
  z.strictObject({ cmd: z.literal('import.run'), id: z.uuid() }),
  z.strictObject({ cmd: z.literal('conversations.list'), ...ConversationListInput.shape }),
  z.strictObject({ cmd: z.literal('conversations.get'), id: ConversationId }),
  z.strictObject({ cmd: z.literal('conversations.update'), ...ConversationUpdate.shape }),
  z.strictObject({ cmd: z.literal('conversations.trash'), id: ConversationId }),
  z.strictObject({ cmd: z.literal('conversations.restore'), id: ConversationId }),
  z.strictObject({ cmd: z.literal('conversations.delete'), id: ConversationId }),
  z.strictObject({ cmd: z.literal('drafts.get'), key: z.uuid() }),
  z.strictObject({ cmd: z.literal('conversations.branch'), ...BranchInput.shape }),
  z.strictObject({
    cmd: z.literal('conversations.export'),
    ...ExportInput.shape,
    labels: ExportLabels.optional(),
  }),
  z.strictObject({ cmd: z.literal('drafts.save'), ...DraftSave.shape }),
  z.strictObject({ cmd: z.literal('backup.list') }),
  z.strictObject({ cmd: z.literal('backup.create') }),
  z.strictObject({ cmd: z.literal('backup.beforeUpdate') }),
  z.strictObject({ cmd: z.literal('backup.restore'), id: BackupId }),
  z.strictObject({ cmd: z.literal('backup.delete'), id: BackupId }),
  z.strictObject({ cmd: z.literal('app.recoveryStatus') }),
  z.strictObject({ cmd: z.literal('app.startFresh') }),
  z.strictObject({ cmd: z.literal('storage.summary') }),
  /** Opens Claude Code's own sign-in in a console window; Orquel never sees the login. */
  z.strictObject({ cmd: z.literal('cli.signIn'), provider: CliProvider }),
  z.strictObject({ cmd: z.literal('tasks.list') }),
  z.strictObject({ cmd: z.literal('tasks.get'), id: TaskId }),
  z.strictObject({
    cmd: z.literal('tasks.create'),
    ...TaskCreateInput.shape,
    key: ApiKey.nullable(),
  }),
  /** `key` only for resume/restart (main adds it); cancel and discard need none. */
  z.strictObject({
    cmd: z.literal('tasks.act'),
    id: TaskId,
    action: TaskAction,
    key: ApiKey.nullable(),
  }),
  z.strictObject({
    cmd: z.literal('tasks.plan'),
    ...TaskPlanInput.shape,
    key: ApiKey.nullable(),
  }),
  z.strictObject({
    cmd: z.literal('tasks.approve'),
    ...TaskApproveInput.shape,
    /** Each account's key, by account id, added by main (null for keyless accounts). */
    keys: z.record(AccountId, ApiKey.nullable()),
  }),
  z.strictObject({ cmd: z.literal('recipes.list') }),
  z.strictObject({ cmd: z.literal('recipes.save'), ...RecipeSaveInput.shape }),
  z.strictObject({ cmd: z.literal('recipes.delete'), id: RecipeId }),
  z.strictObject({ cmd: z.literal('tasks.pauseAll') }),
  z.strictObject({ cmd: z.literal('tasks.resumeAll') }),
  z.strictObject({ cmd: z.literal('projects.list') }),
  /** The path comes from the native folder dialog in main, never from the page. */
  z.strictObject({ cmd: z.literal('projects.add'), path: z.string().min(1).max(1024) }),
  z.strictObject({ cmd: z.literal('projects.remove'), id: ProjectId }),
  z.strictObject({ cmd: z.literal('projects.setIsolate'), ...ProjectIsolateInput.shape }),
  z.strictObject({ cmd: z.literal('projects.setMemory'), ...ProjectMemoryInput.shape }),
  z.strictObject({ cmd: z.literal('memory.list') }),
  z.strictObject({ cmd: z.literal('memory.save'), ...MemorySaveInput.shape }),
  z.strictObject({ cmd: z.literal('memory.delete'), id: MemoryFactId }),
  z.strictObject({ cmd: z.literal('memory.setExcluded'), ...MemoryExcludeInput.shape }),
  z.strictObject({ cmd: z.literal('artifact.get'), ...ArtifactRef.shape }),
  z.strictObject({ cmd: z.literal('permissions.get'), scope: PermissionScope }),
  z.strictObject({ cmd: z.literal('permissions.set'), input: PermissionSetInput }),
  z.strictObject({ cmd: z.literal('permissions.setMode'), mode: PermissionMode }),
  z.strictObject({ cmd: z.literal('conversations.setProject'), ...ConversationProjectInput.shape }),
  z.strictObject({ cmd: z.literal('conversations.setBrowser'), ...ConversationBrowserInput.shape }),
  z.strictObject({ cmd: z.literal('approvals.answer'), ...ApprovalAnswerInput.shape }),
  z.strictObject({ cmd: z.literal('approvals.list') }),
  z.strictObject({ cmd: z.literal('allowlist.list') }),
  z.strictObject({ cmd: z.literal('allowlist.add'), ...AllowlistEntryInput.shape }),
  z.strictObject({ cmd: z.literal('allowlist.remove'), ...AllowlistEntryInput.shape }),
  z.strictObject({ cmd: z.literal('activity.list'), query: ActivityQuery }),
  /** Puts back the files an answer changed; `id` is the answer's message id. */
  z.strictObject({ cmd: z.literal('runs.undo'), ...UndoInput.shape }),
  z.strictObject({ cmd: z.literal('review.status'), ...ReviewInput.shape }),
  z.strictObject({ cmd: z.literal('review.diff'), ...ReviewDiffInput.shape }),
  z.strictObject({ cmd: z.literal('review.apply'), ...ReviewApplyInput.shape }),
  z.strictObject({ cmd: z.literal('review.discard'), ...ReviewInput.shape }),
  z.strictObject({ cmd: z.literal('skills.list') }),
  z.strictObject({ cmd: z.literal('skills.get'), id: SkillId }),
  z.strictObject({ cmd: z.literal('skills.version'), ...SkillVersionInput.shape }),
  z.strictObject({ cmd: z.literal('skills.create'), ...SkillCreateInput.shape }),
  z.strictObject({ cmd: z.literal('skills.update'), ...SkillUpdateInput.shape }),
  z.strictObject({ cmd: z.literal('skills.restore'), ...SkillVersionInput.shape }),
  z.strictObject({ cmd: z.literal('skills.delete'), id: SkillId }),
  z.strictObject({ cmd: z.literal('skills.export'), id: SkillId }),
  z.strictObject({
    cmd: z.literal('skills.preview'),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('path'), path: z.string().min(1).max(1024) }),
      z.strictObject({ kind: z.literal('github'), url: GithubUrl }),
    ]),
  }),
  z.strictObject({ cmd: z.literal('skills.install'), ...SkillInstallInput.shape }),
  z.strictObject({ cmd: z.literal('mcp.list') }),
  z.strictObject({
    cmd: z.literal('mcp.add'),
    server: McpServerInput,
    secrets: z.array(McpSecretName).max(16),
  }),
  z.strictObject({ cmd: z.literal('mcp.remove'), id: McpServerId }),
  z.strictObject({ cmd: z.literal('mcp.toggle'), ...McpToggleInput.shape }),
  z.strictObject({
    cmd: z.literal('mcp.test'),
    id: McpServerId,
    secrets: z.array(McpSecret).max(16),
  }),
  z.strictObject({ cmd: z.literal('shutdown') }),
]);
export type CoreRequest = z.infer<typeof CoreRequest>;

export const CoreResult = {
  'accounts.list': z.array(AccountInfo),
  'accounts.test': TestResult,
  'accounts.add': AccountInfo,
  'accounts.rename': z.null(),
  'accounts.keyChanged': z.null(),
  'accounts.setPreferred': z.null(),
  'accounts.remove': z.null(),
  'models.list': z.array(ModelInfo),
  'chat.send': z.null(),
  'chat.cancel': z.null(),
  'tasks.list': TaskList,
  'tasks.get': TaskInfo,
  'tasks.create': TaskInfo,
  'tasks.act': z.null(),
  'tasks.plan': z.array(PlanStep),
  'tasks.approve': z.strictObject({ planId: z.string() }),
  'recipes.list': z.array(Recipe),
  'recipes.save': Recipe,
  'recipes.delete': z.null(),
  'tasks.pauseAll': z.null(),
  'tasks.resumeAll': z.null(),
  'projects.list': z.array(Project),
  'projects.add': Project,
  'projects.remove': z.null(),
  'projects.setIsolate': Project,
  'projects.setMemory': Project,
  'memory.list': MemoryView,
  'memory.save': MemoryFact,
  'memory.delete': z.null(),
  'memory.setExcluded': MemoryView,
  'artifact.get': Artifact,
  'permissions.get': PermissionView,
  'permissions.set': PermissionView,
  'permissions.setMode': z.null(),
  'conversations.setProject': z.null(),
  'conversations.setBrowser': z.null(),
  'approvals.answer': z.null(),
  'approvals.list': z.array(Approval),
  'allowlist.list': z.array(z.string()),
  'allowlist.add': z.array(z.string()),
  'allowlist.remove': z.array(z.string()),
  'activity.list': z.array(ActivityRow),
  'runs.undo': UndoResult,
  'review.status': ReviewStatus.nullable(),
  'review.diff': ReviewDiff,
  'review.apply': ReviewApplyResult,
  'review.discard': z.null(),
  'cli.signIn': z.null(),
  'chat.compare': z.null(),
  'conversations.keep': z.null(),
  'arena.stats': ArenaStats,
  'usage.summary': UsageSummary,
  'usage.setCap': z.null(),
  'usage.exportCsv': ExportResult,
  'usage.setPolicy': z.null(),
  'arena.clear': z.null(),
  'import.preview': ImportPreview,
  'import.run': ImportResult,
  'conversations.list': ConversationList,
  'conversations.get': ConversationDetail,
  'conversations.update': z.null(),
  'conversations.trash': z.null(),
  'conversations.restore': z.null(),
  'conversations.delete': z.null(),
  'drafts.get': z.string().nullable(),
  'conversations.branch': z.null(),
  'conversations.export': ExportResult,
  'drafts.save': z.null(),
  'backup.list': z.array(BackupInfo),
  'backup.create': BackupInfo,
  'backup.beforeUpdate': z.null(),
  'backup.restore': z.null(),
  'backup.delete': z.null(),
  'licence.sync': AccessState,
  'app.recoveryStatus': RecoveryStatus,
  'app.startFresh': z.null(),
  'storage.summary': StorageSummary,
  'skills.list': z.array(SkillInfo),
  'skills.get': SkillDetail,
  'skills.version': z.string(),
  'skills.create': SkillInfo,
  'skills.update': SkillInfo,
  'skills.restore': SkillInfo,
  'skills.delete': z.null(),
  'skills.export': ExportResult,
  'skills.preview': SkillPreview,
  'skills.install': SkillInfo,
  'mcp.list': z.array(McpServerInfo),
  'mcp.add': McpServerInfo,
  'mcp.remove': z.null(),
  'mcp.toggle': McpServerInfo,
  'mcp.test': McpServerInfo,
  shutdown: z.null(),
} satisfies Record<CoreRequest['cmd'], z.ZodType>;
export type CoreResult<C extends CoreRequest['cmd']> = z.infer<(typeof CoreResult)[C]>;

/** Envelopes on the main ↔ core MessagePort. Errors carry a code only; details stay in core logs. */
export const CoreEnvelope = z.strictObject({ id: z.number().int(), request: CoreRequest });
export const CoreReply = z.union([
  z.strictObject({ id: z.number().int(), ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ id: z.number().int(), ok: z.literal(false), error: z.string().max(64) }),
]);
/** Unrequested messages from the core: streamed chat output. */
/** Something about the tasks changed; the page asks for the list again. */
export const TasksChanged = z.strictObject({
  type: z.enum(['tasks-changed', 'approvals-changed']),
});
export type TasksChanged = z.infer<typeof TasksChanged>;

/** Cookie jars: the user's own, one per project for agents, and one for agents without a project. */
export const BrowserProfile = z.union([
  z.enum(['personal', 'agent']),
  z.string().regex(/^project:[0-9a-f-]{36}$/),
]);
export type BrowserProfile = z.infer<typeof BrowserProfile>;

export const CoreEvent = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('chat'), data: ChatEvent }),
  z.strictObject({ event: z.literal('tasks'), data: TasksChanged }),
  // The core asks main to send a file to the recycle bin (only main can); main answers TrashDone.
  z.strictObject({
    event: z.literal('trash'),
    data: z.strictObject({ id: z.uuid(), path: z.string().min(3).max(4096) }),
  }),
  // An agent's browser action: only main has the pages; main answers BrowseDone.
  z.strictObject({
    event: z.literal('browse'),
    data: z.strictObject({ id: z.uuid(), request: z.lazy(() => BrowseRequest) }),
  }),
]);
export const TrashDone = z.strictObject({ trashed: z.uuid(), ok: z.boolean() });

/** An element of a page as the agent may act on it: its number in the last read_page. */
const ElementRef = z.number().int().min(1).max(10_000);
/**
 * What an agent asks of its chat's tab. Each chat has one tab, in the profile of its project (or the
 * agents' general profile); main opens it on the first open_page.
 */
const BrowseAllow = z.enum(['submit', 'download']).nullable();
export const BrowseRequest = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('open'),
    conversationId: ConversationId,
    profile: BrowserProfile,
    url: z.string().min(1).max(4096),
  }),
  z.strictObject({ op: z.literal('read'), conversationId: ConversationId }),
  /** What an element is, before acting on it (the core decides whether to ask). */
  z.strictObject({ op: z.literal('inspect'), conversationId: ConversationId, ref: ElementRef }),
  /** allow: what the user said yes to for this action (anything else the page tries is stopped). */
  z.strictObject({
    op: z.literal('click'),
    conversationId: ConversationId,
    ref: ElementRef,
    allow: BrowseAllow,
  }),
  z.strictObject({
    op: z.literal('type'),
    conversationId: ConversationId,
    ref: ElementRef,
    text: z.string().max(10_000),
    enter: z.boolean(),
    allow: BrowseAllow,
  }),
]);
export type BrowseRequest = z.infer<typeof BrowseRequest>;
export const BrowseElement = z.strictObject({
  role: z.string().max(64),
  name: z.string().max(300),
  /** Sends a form (a submit control): always asks. */
  submit: z.boolean(),
  /** Starts a download (a link with `download`): always asks. */
  download: z.boolean(),
  /** A password, card or one-time code field: agents never type there. */
  secret: z.boolean(),
  /** Text can be typed into it. */
  editable: z.boolean(),
});
export type BrowseElement = z.infer<typeof BrowseElement>;
export const BrowseDone = z.strictObject({
  browsed: z.uuid(),
  ok: z.boolean(),
  /** What the model reads back (page text, the result of an action). */
  text: z.string().max(80_000),
  element: BrowseElement.nullable(),
  /** ok false: a short code (blocked-address, no-tab, gone, user-control, timeout, failed). */
  error: z.string().max(64).nullable(),
});
export type BrowseDone = z.infer<typeof BrowseDone>;

/** First message main sends to the core: where its data lives. */
/** `dbKey` is null when main could not read the database key; the core then stays locked. */
export const CoreInit = z.strictObject({
  dataDir: z.string().min(1).max(1024),
  dbKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  /** From launch on: what needs a licence is refused until licence.sync says otherwise. */
  gated: z.boolean(),
});

// ── integrated browser (main process only; pages never reach the core) ──

export const BrowserTabId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const BrowserRect = z.strictObject({
  x: z.number().finite().min(0).max(20_000),
  y: z.number().finite().min(0).max(20_000),
  width: z.number().finite().min(0).max(20_000),
  height: z.number().finite().min(0).max(20_000),
});
/** Which tab the page area shows and where; null hides every page (other section, a dialog open). */
export const BrowserShow = z.strictObject({ tab: BrowserTabId, rect: BrowserRect }).nullable();
export type BrowserShow = z.infer<typeof BrowserShow>;
export const BrowserCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), profile: BrowserProfile }),
  z.strictObject({ type: z.literal('navigate'), tab: BrowserTabId, input: z.string().max(4096) }),
  z.strictObject({
    // control: the user takes an agent's tab (its next actions wait); release gives it back.
    type: z.enum(['back', 'forward', 'reload', 'stop', 'close', 'focus', 'control', 'release']),
    tab: BrowserTabId,
  }),
]);
export type BrowserCommand = z.infer<typeof BrowserCommand>;
export const DownloadAct = z.strictObject({
  id: z.uuid(),
  action: z.enum(['keep', 'discard', 'cancel', 'show']),
});
export type DownloadAct = z.infer<typeof DownloadAct>;

export type BrowserLoadError =
  'offline' | 'dns' | 'certificate' | 'refused' | 'timeout' | 'stopped' | 'other';
export type BrowserTab = {
  id: number;
  profile: BrowserProfile;
  /** null until the tab opens a page (a new tab). */
  url: string | null;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Trackers blocked on the page on screen. */
  blocked: number;
  error: { kind: BrowserLoadError; code: number; url: string } | null;
  crashed: boolean;
  /** A chat's agent works in this tab: what it did (newest last) and whether the user holds it. */
  agent: {
    conversationId: string;
    controlled: boolean;
    actions: BrowserAction[];
  } | null;
};
export type BrowserAction = {
  op: 'open' | 'read' | 'click' | 'type';
  /** The address opened, or the element acted on. */
  detail: string;
  state: 'running' | 'done' | 'failed';
};
export type BrowserDownload = {
  id: string;
  profile: BrowserProfile;
  name: string;
  state: 'progress' | 'quarantined' | 'kept' | 'failed';
  received: number;
  /** 0 when the site did not say. */
  total: number;
};
export type BrowserState = { tabs: BrowserTab[]; downloads: BrowserDownload[] };
/** A shortcut pressed while a web page had the focus, handed to the app. */
export type BrowserKey = { key: string; ctrl: boolean; shift: boolean; alt: boolean };
