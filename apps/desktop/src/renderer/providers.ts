import type {
  AccountInfo,
  ExternalLink,
  ProviderErrorInfo,
  ProviderId,
} from '@orquel/ipc-contract';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useState } from 'react';

/** Display order and what the UI needs per provider. Names are product names, never translated. */
export const PROVIDERS: readonly {
  id: ProviderId;
  name: string;
  family: string;
  tint: string;
  local: boolean;
  keyLink: ExternalLink;
  keyHost: string;
  /** Where to add credit (cloud) or find models (local). */
  billingLink: ExternalLink | null;
}[] = [
  {
    id: 'anthropic',
    name: 'anthropic',
    family: 'claude',
    tint: 'tint-claude',
    local: false,
    keyLink: 'anthropic-keys',
    keyHost: 'console.anthropic.com',
    billingLink: 'anthropic-billing',
  },
  {
    id: 'openai',
    name: 'openai',
    family: 'gpt',
    tint: 'tint-openai',
    local: false,
    keyLink: 'openai-keys',
    keyHost: 'platform.openai.com',
    billingLink: 'openai-billing',
  },
  {
    id: 'ollama',
    name: 'ollama',
    family: 'llama, qwen, gemma…',
    tint: 'tint-other',
    local: true,
    keyLink: 'ollama-download',
    keyHost: 'ollama.com',
    billingLink: null,
  },
];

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
