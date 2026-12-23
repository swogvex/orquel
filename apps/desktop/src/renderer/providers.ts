import {
  CLI_OFF,
  type AccountInfo,
  type CliProvider,
  type ExternalLink,
  type ProviderErrorInfo,
  type ProviderId,
} from '@orquel/ipc-contract';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useState } from 'react';

interface ProviderMeta {
  id: ProviderId;
  /** Product name, never translated. The family line ("claude", "gpt"…) lives in i18n. */
  name: string;
  tint: string;
  local: boolean;
  /** What the connect dialog asks for. */
  keyNeed: 'required' | 'optional' | 'none';
  /** fixed = the provider's own address; region = Qwen; custom = the user types it. */
  address: 'fixed' | 'region' | 'custom';
  /** Where to get a key (cloud) or the app (local); null = nothing to link (custom endpoint). */
  keyLink: ExternalLink | null;
  keyHost: string;
  /** Where to add credit; null when there is no such page. */
  billingLink: ExternalLink | null;
  /** An external agent (ADR-025): the user's own CLI and plan. `maker` and `plan` are names for copy. */
  cli?: { id: CliProvider; maker: string; plan: string };
}

const cloud = (
  id: ProviderId,
  keyLink: ExternalLink,
  keyHost: string,
  billingLink: ExternalLink | null,
  extra: Partial<ProviderMeta> = {},
): ProviderMeta => ({
  id,
  name: id,
  tint: 'tint-other',
  local: false,
  keyNeed: 'required',
  address: 'fixed',
  keyLink,
  keyHost,
  billingLink,
  ...extra,
});

/** Display order: direct labs, then gateways, then this PC, then any compatible server. */
export const PROVIDERS: readonly ProviderMeta[] = [
  cloud('anthropic', 'anthropic-keys', 'console.anthropic.com', 'anthropic-billing', {
    tint: 'tint-claude',
  }),
  cloud('openai', 'openai-keys', 'platform.openai.com', 'openai-billing', { tint: 'tint-openai' }),
  cloud('google', 'google-keys', 'aistudio.google.com', null, { tint: 'tint-gemini' }),
  cloud('xai', 'xai-console', 'console.x.ai', 'xai-console'),
  cloud('deepseek', 'deepseek-keys', 'platform.deepseek.com', 'deepseek-billing'),
  cloud('mistral', 'mistral-console', 'console.mistral.ai', 'mistral-console'),
  cloud('perplexity', 'perplexity-keys', 'console.perplexity.ai', 'perplexity-keys'),
  cloud('qwen', 'qwen-console', 'modelstudio.console.alibabacloud.com', 'qwen-console', {
    address: 'region',
  }),
  cloud('moonshot', 'moonshot-console', 'platform.kimi.ai', 'moonshot-console'),
  cloud('openrouter', 'openrouter-keys', 'openrouter.ai', 'openrouter-credits'),
  {
    id: 'ollama',
    name: 'ollama',
    tint: 'tint-other',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'ollama-download',
    keyHost: 'ollama.com',
    billingLink: null,
  },
  {
    id: 'lmstudio',
    name: 'lm studio',
    tint: 'tint-other',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'lmstudio-download',
    keyHost: 'lmstudio.ai',
    billingLink: null,
  },
  {
    id: 'claude-code',
    name: 'claude code',
    tint: 'tint-claude',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'claude-code-install',
    keyHost: 'code.claude.com',
    billingLink: null,
    cli: { id: 'claude-code', maker: 'anthropic', plan: 'claude' },
  },
  {
    id: 'copilot',
    name: 'github copilot',
    tint: 'tint-other',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'copilot-install',
    keyHost: 'docs.github.com',
    billingLink: null,
    cli: { id: 'copilot', maker: 'github', plan: 'copilot' },
  },
  {
    id: 'codex',
    name: 'codex',
    tint: 'tint-openai',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'codex-install',
    keyHost: 'learn.chatgpt.com',
    billingLink: null,
    cli: { id: 'codex', maker: 'openai', plan: 'chatgpt' },
  },
  {
    id: 'antigravity',
    name: 'antigravity',
    tint: 'tint-gemini',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'antigravity-install',
    keyHost: 'antigravity.google',
    billingLink: null,
    cli: { id: 'antigravity', maker: 'google', plan: 'google ai' },
  },
  {
    id: 'vibe',
    name: 'mistral vibe',
    tint: 'tint-other',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'vibe-install',
    keyHost: 'docs.mistral.ai',
    billingLink: null,
    cli: { id: 'vibe', maker: 'mistral', plan: 'mistral vibe' },
  },
  {
    id: 'kimi',
    name: 'kimi code',
    tint: 'tint-other',
    local: true,
    keyNeed: 'none',
    address: 'fixed',
    keyLink: 'kimi-install',
    keyHost: 'kimi.com',
    billingLink: null,
    cli: { id: 'kimi', maker: 'moonshot', plan: 'kimi' },
  },
  {
    id: 'custom',
    name: 'openai-compatible',
    tint: 'tint-other',
    local: false,
    keyNeed: 'optional',
    address: 'custom',
    keyLink: null,
    keyHost: '',
    billingLink: null,
  },
];

/** What can be connected: every provider but the plans their terms keep out. */
export const OFFERED = PROVIDERS.filter((p) => !CLI_OFF.includes(p.id));

export type QwenRegion = 'singapore' | 'us' | 'beijing';
/** Same addresses as the contract's QWEN_REGIONS (a test keeps them equal); main checks again. */
export const QWEN_REGION_URLS: Record<QwenRegion, string> = {
  singapore: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  us: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
  beijing: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
};

/** What a provider search matches: its name, its id and its family line in the current language. */
export const searchText = (p: ProviderMeta, t: TFunction) =>
  `${p.name} ${p.id} ${t(`providers.family.${p.id}`)}`.toLowerCase();

export const providerOf = (id: ProviderId) =>
  PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS[0] as (typeof PROVIDERS)[number]);

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };

/** Accounts from the core, with a reload function for after any change. */
export function useAccounts() {
  const [accounts, setAccounts] = useState<Load<AccountInfo[]>>({ state: 'loading' });
  const reload = useCallback(
    () =>
      window.orquel.accounts.list().then(
        (data) => setAccounts({ state: 'ok', data }),
        () => setAccounts({ state: 'error' }),
      ),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  return [accounts, reload] as const;
}

/**
 * The models shown by default: the provider's current ones (tier "main", decided in the core from
 * the API or the dated docs registry). `keep` stays visible (the model in use). None main → all.
 */
export function mainModels<M extends { id: string; tier: 'main' | 'more' }>(
  models: M[],
  keep?: string,
): M[] {
  const main = models.filter((m) => m.tier === 'main' || m.id === keep);
  return main.length ? main : models;
}

/** One short sentence per error kind; the rate-limit one says how long to wait when the API told us. */
export function errorText(t: TFunction, error: ProviderErrorInfo): string {
  const seconds = error.retryAfterMs === null ? null : Math.ceil(error.retryAfterMs / 1000);
  if (error.kind === 'rate_limit' && seconds !== null)
    return t('providers.error.rate_limit_wait', { seconds });
  return t(`providers.error.${error.kind}`);
}

/** Large numbers as the API gave them, made readable: 4000 → "4 000", 2000000 → "2 M". */
export function formatCount(n: number, lang: string): string {
  return new Intl.NumberFormat(lang, { notation: n >= 1_000_000 ? 'compact' : 'standard' }).format(
    n,
  );
}

/** Context sizes as the design writes them: 200k, 1M. */
export function formatTokens(n: number | null): string {
  if (n === null) return '?';
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}
