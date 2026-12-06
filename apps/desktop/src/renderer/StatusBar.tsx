import type { AccountInfo, ProviderId } from '@orquel/ipc-contract';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Activity } from './ChatPanel';
import { Obi } from './Obi';
import { OBI_STATES, obiState, obiStateKey } from './obi-state';
import { errorText, PROVIDERS } from './providers';

type DotState = 'ready' | 'waiting' | 'streaming' | 'error';

type Props = {
  accounts: AccountInfo[];
  activity: Partial<Record<ProviderId, Activity>>;
  onOpen: () => void;
  /** An answer ended without error a moment ago (Obi is happy for OBI_DONE_MS). */
  justFinished: boolean;
};

/**
 * One live dot per connected provider. Ready breathes slowly; waiting for the first words pulses in
 * orange; writing pulses in turquoise; a failed call stays red (no motion, it needs attention).
 * Each dot is a button that says why and opens settings › providers.
 * All dots share one rhythm: every animation is pinned to the document clock (3.2 s breath = two
 * 1.6 s pulses), so dots added later or changing state never drift apart.
 */
export function StatusBar({ accounts, activity, onOpen, justFinished }: Props) {
  const { t } = useTranslation();
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    for (const dot of bar.current?.querySelectorAll('.dot') ?? [])
      for (const a of dot.getAnimations()) a.startTime = 0;
  });
  const connected = PROVIDERS.filter((p) => accounts.some((a) => a.provider === p.id));
  // shortcut: approvals is 0 until the approvals inbox exists (M6 PR 2).
  const obi = obiState({
    live: Object.values(activity).map((a) => a.state),
    approvals: 0,
    justFinished,
    composing: false,
  });

  return (
    <footer ref={bar} className="statusbar">
      <span className="status-item status-obi">
        <Obi state={obi} size={18} />
        {/* Every label sits in the same cell and only the current one shows, so the slot is as wide
            as the longest and the provider dots never move when the state changes. */}
        <span className="status-obi-text">
          {OBI_STATES.map((s) => (
            <span key={s} data-on={s === obi || undefined}>
              {t(obiStateKey(s))}
            </span>
          ))}
        </span>
      </span>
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
    </footer>
  );
}
