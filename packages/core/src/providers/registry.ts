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
  return merged;
}
