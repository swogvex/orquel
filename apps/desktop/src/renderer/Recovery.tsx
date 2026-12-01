import type { BackupInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, RestoreDialog } from './ConfirmDialog';
import { formatWhen } from './format';

/** Newest backup, loaded once; undefined while loading or when the list cannot be read. */
function useLatestBackup(filter: (b: BackupInfo) => boolean = () => true) {
  const [latest, setLatest] = useState<BackupInfo | null>();
  useEffect(() => {
    window.orquel.backup.list().then(
      (list) => setLatest(list.find(filter) ?? null),
      () => setLatest(null),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount
  }, []);
  return latest;
}

/** After a crash with intact data: a non-blocking notice with only facts we checked. */
export function RecoveryNotice({ onDismiss }: { onDismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const latest = useLatestBackup((b) => b.reason === 'daily');
  return (
    <section className="notice" aria-labelledby={`${id}-title`}>
      <div className="notice-text">
        <h2 id={`${id}-title`} className="notice-title attention">
          <span aria-hidden="true">[!] </span>
          {t('recovery.noticeTitle')}
        </h2>
        <ul className="checks">
          <li>
            <span className="live" aria-hidden="true">
              ✓
            </span>{' '}
            {t('recovery.noticeChecked')}
          </li>
          {latest && (
            <li>
              <span className="live" aria-hidden="true">
                ✓
              </span>{' '}
              {t('recovery.noticeBackup', { when: formatWhen(latest.createdAt, i18n.language, t) })}
            </li>
          )}
        </ul>
      </div>
      <button type="button" className="button" onClick={onDismiss}>
        {t('recovery.dismiss')}
      </button>
    </section>
  );
}

/** Damaged database: blocks the workspace and offers the latest backup, or a fresh start. */
export function RecoveryScreen({ onSeeAll }: { onSeeAll: () => void }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const latest = useLatestBackup();
  const [restoring, setRestoring] = useState<BackupInfo>();
  const [fresh, setFresh] = useState(false);

  return (
    <section
      className="empty recovery"
      aria-labelledby={`${id}-title`}
      aria-busy={latest === undefined}
    >
      <p className="empty-glyph attention" aria-hidden="true">
        [!]
      </p>
      <h1 id={`${id}-title`} className="empty-title">
        {t('recovery.corruptTitle')}
      </h1>
      <p className="empty-body">{t('recovery.corruptBody')}</p>
      {latest && (
        <div className="recovery-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => setRestoring(latest)}
          >
            {t('recovery.restoreLatest', { when: formatWhen(latest.createdAt, i18n.language, t) })}
          </button>
          <button type="button" className="button" onClick={onSeeAll}>
            {t('recovery.seeAll')}
          </button>
        </div>
      )}
      {latest === null && (
        <>
          <p className="empty-body">{t('recovery.noBackup')}</p>
          <div className="recovery-actions">
            <button type="button" className="button button-primary" onClick={() => setFresh(true)}>
              {t('recovery.startFresh')}
            </button>
          </div>
        </>
      )}
      <RestoreDialog backup={restoring} onClose={() => setRestoring(undefined)} />
      <ConfirmDialog
        open={fresh}
        title={t('recovery.dialog.freshTitle')}
        confirmLabel={t('recovery.dialog.confirmFresh')}
        onConfirm={() => window.orquel.app.startFresh()}
        onClose={() => setFresh(false)}
      >
        <p>{t('recovery.dialog.freshBody')}</p>
      </ConfirmDialog>
    </section>
  );
}

/** The database key cannot be read by this Windows user: nothing is opened, changed or offered. */
export function LockedScreen() {
  const { t } = useTranslation();
  const id = useId();
  return (
    <section className="empty recovery" aria-labelledby={`${id}-title`}>
      <p className="empty-glyph attention" aria-hidden="true">
        [!]
      </p>
      <h1 id={`${id}-title`} className="empty-title">
        {t('recovery.lockedTitle')}
      </h1>
      <p className="empty-body">{t('recovery.lockedBody')}</p>
    </section>
  );
}
