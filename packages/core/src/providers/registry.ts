import type { ModelInfo, ProviderId } from '@orquel/ipc-contract';

/**
 * Capabilities a provider documents but its API does not report. Each entry was read from the
 * provider's official docs on `checkedAt`; anything not listed stays `unknown`. Never fill gaps from
 * memory: re-read the docs and update the date. `main: true` = listed as a current model in the
 * provider's docs, so it is shown by default (everything else waits behind "show all").
 */
interface RegistryEntry {
  provider: ProviderId;
  /** Matches the model id and its dated snapshots (`gpt-5.5-2026-04-23`), nothing else. */
  match: RegExp;
  checkedAt: string;
  source: string;
  main?: boolean;
  /** For providers without a models endpoint: the id to list (Perplexity). */
  id?: string;
  caps: Partial<Omit<ModelInfo, 'id' | 'name' | 'source' | 'checkedAt' | 'tier'>>;
}

const OPENAI_DOCS = 'https://developers.openai.com/api/docs/models';
const CHECKED = '2026-12-01';
/** Exactly `id` or `id-YYYY-MM-DD`. */
const model = (id: string) => new RegExp(`^${id.replace(/[.]/g, '\\.')}(-\\d{4}-\\d{2}-\\d{2})?$`);

const LONG = {
  contextTokens: 1_050_000,
  maxOutputTokens: 128_000,
  imageIn: 'supported',
  tools: 'supported',
  reasoning: 'supported',
  webSearch: 'supported',
} as const;
const UP_TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'];
const NONE_TO_MAX = ['none', ...UP_TO_MAX];
const NONE_TO_XHIGH = ['none', 'low', 'medium', 'high', 'xhigh'];

const openai = (id: string, caps: RegistryEntry['caps']): RegistryEntry => ({
  provider: 'openai',
  match: model(id),
  checkedAt: CHECKED,
  source: `${OPENAI_DOCS}/${id}`,
  main: true,
  caps,
});

// Gemini: thinking levels per model (aistudio.google.com/docs/thinking) and the free tier
// (aistudio.google.com/docs/pricing), both read 2026-12-01. Not on the free tier = paid.
const gemini = (id: string, efforts: string[], free: boolean | null): RegistryEntry => ({
  provider: 'google',
  match: new RegExp(`^${id.replace(/[.]/g, '\\.')}$`),
  checkedAt: CHECKED,
  source: 'https://aistudio.google.com/docs/thinking',
  main: true,
  caps: { reasoning: 'supported', efforts, free },
});
const MIN_HIGH = ['minimal', 'low', 'medium', 'high'];
const LOW_HIGH = ['low', 'medium', 'high'];
const GEMINI: RegistryEntry[] = [
  gemini('gemini-4-hydrogen', [...LOW_HIGH, 'xhigh'], true),
  gemini('gemini-4-neon', [...LOW_HIGH, 'xhigh'], false),
  gemini('gemini-4-carbon', LOW_HIGH, false),
  gemini('gemini-4-argon', LOW_HIGH, false),
  gemini('gemini-3.8-flash', LOW_HIGH, true),
  gemini('gemini-3.6-flash', MIN_HIGH, true),
  gemini('gemini-3.5-flash-lite', MIN_HIGH, true),
  gemini('gemini-3.1-pro-preview', LOW_HIGH, false),
  gemini('gemini-3.1-flash-lite', MIN_HIGH, true),
  gemini('gemini-3-flash-preview', MIN_HIGH, true),
  // Deprecated (routed to newer models from 2026-12-01): known, but not shown by default.
  { ...gemini('gemini-2.5-flash-lite', LOW_HIGH, true), main: false },
];

// DeepSeek: api-docs.deepseek.com (create chat completion), read 2026-12-01.
const deepseek = (id: string): RegistryEntry => ({
  provider: 'deepseek',
  match: new RegExp(`^${id}$`),
  checkedAt: CHECKED,
  source: 'https://api-docs.deepseek.com/api/create-chat-completion',
  main: true,
  caps: { reasoning: 'supported', efforts: ['none', 'low', 'high', 'max'] },
});
const DEEPSEEK: RegistryEntry[] = [deepseek('deepseek-flash'), deepseek('deepseek-v4-pro')];

// Perplexity: no models endpoint; the Agent API's model list (docs.perplexity.ai, 2026-12-01).
// Sonar searches the web by design; the other models are reached through Perplexity's own billing.
const perplexity = (id: string, caps: RegistryEntry['caps'] = {}): RegistryEntry => ({
  provider: 'perplexity',
  id,
  match: new RegExp(`^${id.replace(/[./]/g, '\\$&')}$`),
  checkedAt: CHECKED,
  source: 'https://docs.perplexity.ai/getting-started/models',
  main: true,
  caps,
});
const PERPLEXITY: RegistryEntry[] = [
  perplexity('perplexity/sonar', { webSearch: 'supported' }),
  ...[
    'anthropic/claude-opus-5-5',
    'anthropic/claude-sonnet-5-5',
    'anthropic/claude-haiku-5-5',
    'anthropic/claude-fable-5-2',
    'openai/gpt-6.2-sol',
    'openai/gpt-6.2-astra',
    'openai/gpt-6-luna',
    'openai/gpt-5.5',
    'google/gemini-4-neon',
    'google/gemini-3.8-flash',
    'xai/grok-4.7',
    'perplexity/kimi-k3',
    'perplexity/glm-5.3',
    'perplexity/deepseek-v4-pro-0813',
  ].map((id) => perplexity(id)),
];

export const REGISTRY: readonly RegistryEntry[] = [
  openai('gpt-6.2-astra', { ...LONG, efforts: UP_TO_MAX }),
  openai('gpt-6.2-sol', { ...LONG, efforts: UP_TO_MAX }),
  openai('gpt-6.1-terra', { ...LONG, efforts: NONE_TO_MAX }),
  // Listed as current; its page gives no specifications yet.
  openai('gpt-6.1-sol', {}),
  openai('gpt-6-astra', { ...LONG, efforts: UP_TO_MAX }),
  openai('gpt-6-sol', { ...LONG, efforts: NONE_TO_MAX }),
  openai('gpt-6-luna', { ...LONG, efforts: NONE_TO_MAX }),
  openai('gpt-5.6-luna', { ...LONG, efforts: NONE_TO_MAX }),
  openai('gpt-5.5', { ...LONG, files: 'supported', efforts: NONE_TO_XHIGH }),
  openai('gpt-5.5-pro', {}),
  openai('gpt-5.4', { ...LONG, files: 'supported', efforts: NONE_TO_XHIGH }),
  openai('gpt-5.4-mini', {
    ...LONG,
    contextTokens: 400_000,
    files: 'supported',
    efforts: NONE_TO_XHIGH,
  }),
  ...GEMINI,
  ...DEEPSEEK,
  ...PERPLEXITY,
  {
    // The Models API reports images, PDFs, effort and web search live, but not tool use; the tool
    // use page lists every current Claude model with its tool-use token cost.
    provider: 'anthropic',
    match: /^claude-/,
    checkedAt: CHECKED,
    source: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview',
    caps: { tools: 'supported' },
  },
];

/** Dated copies of a model (`gpt-4o-2024-08-06`, `…-20250514`, `…-0613`) next to their alias. */
export const SNAPSHOT = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/;

/** The documented model list of a provider that has no models endpoint. */
export function staticModels(provider: ProviderId): ModelInfo[] {
  return REGISTRY.filter((e) => e.provider === provider && e.id).map((e) =>
    withRegistry(provider, {
      id: e.id ?? '',
      name: e.id ?? '',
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
    }),
  );
}

/** Applies the first matching registry entry. Live values win over the registry. */
export function withRegistry(provider: ProviderId, model: ModelInfo): ModelInfo {
  const entry = REGISTRY.find((e) => e.provider === provider && e.match.test(model.id));
  if (!entry) return model;
  const merged: ModelInfo = { ...model, checkedAt: entry.checkedAt };
  for (const [key, value] of Object.entries(entry.caps) as [keyof typeof entry.caps, unknown][]) {
    const live = model[key];
    const isEmpty = live === null || live === 'unknown' || (Array.isArray(live) && !live.length);
    if (isEmpty) (merged as Record<string, unknown>)[key] = value;
  }
  merged.source = model.source === 'live' ? 'live' : 'registry';
  // A dated snapshot of a main model stays behind "show all": the alias is the one to use.
  if (entry.main) merged.tier = SNAPSHOT.test(model.id) ? 'more' : 'main';
  else if (entry.main === false) merged.tier = 'more';
  return merged;
}
