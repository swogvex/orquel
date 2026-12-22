import type { AccountInfo, ProviderId } from '@orquel/ipc-contract';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Activity } from './ChatPanel';
import { formatUsd } from './format';
import { errorText, PROVIDERS } from './providers';

type DotState = 'ready' | 'waiting' | 'streaming' | 'error';

type Props = {
  accounts: AccountInfo[];
  activity: Partial<Record<ProviderId, Activity>>;
  /** Spend this month in USD, estimated on this pc; null while unknown, absent in other windows. */
  spend?: number | null;
  onOpen: () => void;
  onOpenUsage?: () => void;
  /** A newer version is downloaded and waits for a choice. */
  updateReady?: string | undefined;
  onOpenUpdates?: () => void;
};

/**
 * One live dot per connected provider. Ready breathes slowly; waiting for the first words pulses in
 * orange; writing pulses in turquoise; a failed call stays red (no motion, it needs attention).
 * Each dot is a button that says why and opens settings › providers.
 * All dots share one rhythm: every animation is pinned to the document clock (3.2 s breath = two
 * 1.6 s pulses), so dots added later or changing state never drift apart.
 */
export function StatusBar({
  accounts,
  activity,
  spend,
  onOpen,
  onOpenUsage,
  updateReady,
  onOpenUpdates,
}: Props) {
  const { t, i18n } = useTranslation();
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    for (const dot of bar.current?.querySelectorAll('.dot') ?? [])
      for (const a of dot.getAnimations()) a.startTime = 0;
  });
  const connected = PROVIDERS.filter((p) => accounts.some((a) => a.provider === p.id));

  return (
    <footer ref={bar} className="statusbar">
      {connected.length ? (
        connected.map((p) => {
          const now = activity[p.id];
          const rejected = accounts.some((a) => a.provider === p.id && a.keyState === 'rejected');
          const state: DotState = now?.state ?? (rejected ? 'error' : 'ready');
          const detail =
            state === 'error'
              ? now?.error
                ? errorText(t, now.error)
                : t('status.keyRejected')
              : t(`status.${state}`);
          return (
            <button
              key={p.id}
              type="button"
              className="status-item status-button"
              title={`${p.name} · ${detail}`}
              aria-label={`${p.name}: ${detail}`}
              onClick={onOpen}
            >
              <span aria-hidden="true" className={`dot dot-${state}`}>
                ●
              </span>
              <span className={p.tint}>{p.name}</span>
            </button>
          );
        })
      ) : (
        <span className="status-item">
          <span aria-hidden="true">○</span> {t('status.noProviders')}
        </span>
      )}
      {updateReady && (
        <button
          type="button"
          className="status-item status-button status-update"
          onClick={onOpenUpdates}
        >
          <span aria-hidden="true">↑</span> {t('status.update', { version: updateReady })}
        </button>
      )}
      {spend != null && onOpenUsage && accounts.length > 0 && (
        <button
          type="button"
          className="status-item status-button status-spend"
          title={t('status.spendHint')}
          onClick={onOpenUsage}
        >
          {t('status.spend', { amount: formatUsd(spend, i18n.language) })}
        </button>
      )}
    </footer>
  );
}
