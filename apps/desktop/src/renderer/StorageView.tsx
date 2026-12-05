import type { BackupInfo, StorageSummary } from '@orquel/ipc-contract';
import { Fragment, useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, RestoreDialog } from './ConfirmDialog';
import { ImportSection } from './ImportSection';
import { formatBytes, formatWhen } from './format';

/** A path that may wrap only after its backslashes. */
export const Path = ({ path }: { path: string }) =>
  path.split('\\').map((part, i) => (
    <Fragment key={i}>
      {i > 0 && '\\'}
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };

/**
 * Settings › storage and backups: real sizes, the backup list, restore, a manual backup and deleting
 * manual backups. `locked`: the database key is unreadable, so only the list and sizes are shown.
 */
export function StorageView({
  damaged,
  locked,
  onOpenConversations,
}: {
  damaged: boolean;
  locked: boolean;
  /** After an import: go to the conversations. */
  onOpenConversations: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const id = useId();
  const [backups, setBackups] = useState<Load<BackupInfo[]>>({ state: 'loading' });
  const [summary, setSummary] = useState<StorageSummary>();
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState({ text: '', error: false });
  const [toRestore, setToRestore] = useState<BackupInfo>();
  const [toDelete, setToDelete] = useState<BackupInfo>();

  const load = useCallback(() => {
    window.orquel.backup.list().then(
      (data) => setBackups({ state: 'ok', data }),
      () => setBackups({ state: 'error' }),
    );
    window.orquel.storage.summary().then(setSummary, () => setSummary(undefined));
  }, []);
  useEffect(load, [load]);

  const create = () => {
    setCreating(true);
    setMessage({ text: '', error: false });
    window.orquel.backup
      .create()
      .then(
        () => setMessage({ text: t('settings.storage.created'), error: false }),
        (error: unknown) =>
          setMessage({
            text: t(
              String(error).includes('too-soon')
                ? 'settings.storage.tooSoon'
                : 'settings.storage.createFailed',
            ),
            error: true,
          }),
      )
      .finally(() => {
        setCreating(false);
        load();
      });
  };
  const openFolder = () =>
    window.orquel.backup
      .openFolder()
      .catch(() => setMessage({ text: t('settings.storage.openError'), error: true }));

  const remove = (backup: BackupInfo) =>
    window.orquel.backup.delete(backup.id).then(() => {
      setToDelete(undefined);
      setMessage({ text: t('settings.storage.deleted'), error: false });
      load();
    });

  const total = summary ? summary.databaseBytes + summary.backupsBytes : undefined;
  const backupsDir = summary ? `${summary.dataDir}\\backups` : undefined;

  return (
    <div className="settings-column settings-column-wide">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('settings.storage.title')}</h1>
          <p className="page-subtitle path">
            {summary && total !== undefined ? (
              <>
                {t('settings.storage.subtitle', { size: formatBytes(total, lang) })}{' '}
                <Path path={summary.dataDir} />
              </>
            ) : (
              t('settings.storage.subtitleLoading')
            )}
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="button" onClick={openFolder}>
            {t('settings.storage.openFolder')}
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={create}
            disabled={creating || damaged}
            aria-describedby={damaged ? `${id}-disabled` : undefined}
          >
            {creating ? t('settings.storage.creating') : t('settings.storage.create')}
          </button>
        </div>
      </header>
      {damaged && (
        <p id={`${id}-disabled`} className="setting-hint">
          {t('settings.storage.createDisabled')}
        </p>
      )}

      <div className="page-grid">
        <div className="page-main">
          <section aria-labelledby={`${id}-list`}>
            <div className="section-head">
              <h2 id={`${id}-list`} className="section-title">
                {t('settings.storage.listTitle')}
              </h2>
              <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
                {message.text}
              </p>
            </div>
            {backups.state === 'loading' && (
              <p className="list-state" aria-busy="true">
                {t('settings.storage.loading')}
              </p>
            )}
            {backups.state === 'error' && (
              <div className="list-state">
                <p className="danger">{t('settings.storage.error')}</p>
                <button type="button" className="button" onClick={load}>
                  {t('common.retry')}
                </button>
              </div>
            )}
            {backups.state === 'ok' && backups.data.length === 0 && (
              <p className="list-state mute">{t('settings.storage.empty')}</p>
            )}
            {backups.state === 'ok' && backups.data.length > 0 && (
              <ul className="backup-list">
                {backups.data.map((b) => {
                  const when = formatWhen(b.createdAt, lang, t);
                  return (
                    <li key={b.id} className="backup-row">
                      <span className="backup-when">{when}</span>
                      <span className="backup-reason">
                        {t(`settings.storage.reason.${b.reason}`)}
                      </span>
                      <span className="backup-size num">{formatBytes(b.bytes, lang)}</span>
                      {!locked && (
                        <span className="backup-actions">
                          {b.reason === 'manual' && (
                            <button
                              type="button"
                              className="button button-small"
                              aria-label={t('settings.storage.deleteLabel', { when })}
                              onClick={() => setToDelete(b)}
                            >
                              {t('settings.storage.delete')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="button button-small"
                            aria-label={t('settings.storage.restoreLabel', { when })}
                            onClick={() => setToRestore(b)}
                          >
                            {t('settings.storage.restore')}
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="note">
              <p className="live">
                <span aria-hidden="true">✓ </span>
                {t('settings.storage.secretsNote')}
              </p>
              <p className="mute">{t('settings.storage.secretsNoteBody')}</p>
            </div>
          </section>
          {!damaged && !locked && <ImportSection onOpen={onOpenConversations} />}
        </div>

        <div className="page-side">
          <section aria-labelledby={`${id}-auto`}>
            <div className="section-head">
              <h2 id={`${id}-auto`} className="section-title">
                {t('settings.storage.autoTitle')}
              </h2>
            </div>
            <dl className="facts">
              <div className="fact">
                <dt>{t('settings.storage.frequency')}</dt>
                <dd>{t('settings.storage.frequencyValue')}</dd>
              </div>
              <div className="fact">
                <dt>{t('settings.storage.keep')}</dt>
                <dd>{t('settings.storage.keepValue')}</dd>
              </div>
              <div className="fact">
                <dt>{t('settings.storage.folder')}</dt>
                <dd className="path">{backupsDir ? <Path path={backupsDir} /> : '…'}</dd>
              </div>
            </dl>
            <span className="setting-hint">{t('settings.storage.keepHint')}</span>
          </section>
          <section aria-labelledby={`${id}-disk`}>
            <div className="section-head">
              <h2 id={`${id}-disk`} className="section-title">
                {t('settings.storage.diskTitle')}
              </h2>
            </div>
            <dl className="facts">
              <div className="fact">
                <dt>{t('settings.storage.database')}</dt>
                <dd className="num">{summary ? formatBytes(summary.databaseBytes, lang) : '…'}</dd>
              </div>
              <div className="fact">
                <dt>{t('settings.storage.backups')}</dt>
                <dd className="num">{summary ? formatBytes(summary.backupsBytes, lang) : '…'}</dd>
              </div>
              <div className="fact fact-total">
                <dt>{t('settings.storage.total')}</dt>
                <dd className="num">{total !== undefined ? formatBytes(total, lang) : '…'}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
      <RestoreDialog backup={toRestore} onClose={() => setToRestore(undefined)} />
      <ConfirmDialog
        open={toDelete !== undefined}
        title={t('settings.storage.deleteDialog.title')}
        confirmLabel={t('settings.storage.deleteDialog.confirm')}
        onConfirm={() => (toDelete ? remove(toDelete) : Promise.resolve())}
        onClose={() => setToDelete(undefined)}
      >
        {toDelete && (
          <dl className="facts">
            <div className="fact">
              <dt>{t('recovery.dialog.when')}</dt>
              <dd>{formatWhen(toDelete.createdAt, lang, t)}</dd>
            </div>
            <div className="fact">
              <dt>{t('recovery.dialog.size')}</dt>
              <dd className="num">{formatBytes(toDelete.bytes, lang)}</dd>
            </div>
          </dl>
        )}
        <p>{t('settings.storage.deleteDialog.body')}</p>
      </ConfirmDialog>
    </div>
  );
}
