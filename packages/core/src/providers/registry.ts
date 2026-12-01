import type { ModelInfo, ProviderId } from '@orquel/ipc-contract';

/**
 * Capabilities a provider documents but its API does not report. Each entry was read from the
 * provider's official docs on `checkedAt`; anything not listed stays `unknown`. Never fill gaps from
 * memory: re-read the docs and update the date.
 */
interface RegistryEntry {
  provider: ProviderId;
  /** Matches the model id, including dated snapshots (`gpt-6-luna-2026-10-01`). */
  match: RegExp;
  checkedAt: string;
  source: string;
  caps: Partial<Omit<ModelInfo, 'id' | 'name' | 'source' | 'checkedAt'>>;
}

const OPENAI_DOCS = 'https://developers.openai.com/api/docs/models';
const GPT6 = {
  contextTokens: 1_050_000,
  maxOutputTokens: 128_000,
  imageIn: 'supported',
  tools: 'supported',
  reasoning: 'supported',
  webSearch: 'supported',
} as const;

export const REGISTRY: readonly RegistryEntry[] = [
  {
    provider: 'openai',
    match: /^gpt-6\.2-(astra|sol)(-|$)/,
    checkedAt: '2026-12-01',
    source: OPENAI_DOCS,
    caps: { ...GPT6, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  },
  {
    provider: 'openai',
    match: /^gpt-6(\.1-terra|-luna)(-|$)/,
    checkedAt: '2026-12-01',
    source: OPENAI_DOCS,
    caps: { ...GPT6, efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
  },
  {
    // The Models API reports images, PDFs, effort and web search live, but not tool use; the tool
    // use page lists every current Claude model with its tool-use token cost.
    provider: 'anthropic',
    match: /^claude-/,
    checkedAt: '2026-12-01',
    source: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview',
    caps: { tools: 'supported' },
  },
];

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
  return merged;
}
