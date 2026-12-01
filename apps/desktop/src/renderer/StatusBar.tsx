import type { AccountInfo, ProviderId } from '@orquel/ipc-contract';
import { useTranslation } from 'react-i18next';
import type { Activity } from './ChatPanel';
import { errorText, PROVIDERS } from './providers';

type DotState = 'ready' | 'waiting' | 'streaming' | 'error';

type Props = {
  accounts: AccountInfo[];
  activity: Partial<Record<ProviderId, Activity>>;
  onOpen: () => void;
};

/**
 * One live dot per connected provider. Ready breathes slowly; waiting for the first words pulses in
 * orange; writing pulses in turquoise; a failed call stays red (no motion, it needs attention).
 * Each dot is a button that says why and opens settings › providers.
 */
export function StatusBar({ accounts, activity, onOpen }: Props) {
  const { t } = useTranslation();
  const connected = PROVIDERS.filter((p) => accounts.some((a) => a.provider === p.id));

  return (
    <footer className="statusbar">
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
