import type { BackupInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { formatBytes, formatWhen } from './format';

type Props = {
  open: boolean;
  title: string;
  confirmLabel: string;
  /** Resolves when done (the caller closes the dialog or the app restarts); rejects to show the failure. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
};

/** Native modal: the browser gives focus containment, Esc, inert page and focus return. */
export function ConfirmDialog({ open, title, confirmLabel, onConfirm, onClose, children }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  const close = () => {
    setState('idle');
    onClose();
  };
  const confirm = () => {
    setState('busy');
    onConfirm().catch(() => setState('failed'));
  };

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => state === 'busy' && e.preventDefault()}
      // A click outside counts as "cancel" (never while the action runs).
      onClick={(e) => isBackdropClick(e) && state !== 'busy' && close()}
      // The event comes a frame late: by then the dialog may be open again for something else.
      onClose={() => !ref.current?.open && close()}
    >
      <h1 id={`${id}-title`} className="dialog-title">
        {title}
      </h1>
      <div className="dialog-body">{children}</div>
      {/* The message shares the buttons' row: nothing moves when it appears, and no empty line. */}
      <div className="dialog-actions">
        <p role="status" className={state === 'failed' ? 'dialog-status danger' : 'dialog-status'}>
          {state === 'busy' && t('recovery.dialog.working')}
          {state === 'failed' && t('recovery.dialog.failed')}
        </p>
        <button
          type="button"
          className="button"
          autoFocus
          disabled={state === 'busy'}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={state === 'busy'}
          onClick={confirm}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** Shows what a backup holds before replacing the current data with it. */
export function RestoreDialog({
  backup,
  onClose,
}: {
  backup: BackupInfo | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <ConfirmDialog
      open={backup !== undefined}
      title={t('recovery.dialog.restoreTitle')}
      confirmLabel={t('recovery.dialog.confirmRestore')}
      onConfirm={() => (backup ? window.orquel.backup.restore(backup.id) : Promise.resolve())}
      onClose={onClose}
    >
      {backup && (
        <dl className="facts">
          <div className="fact">
            <dt>{t('recovery.dialog.when')}</dt>
            <dd>{formatWhen(backup.createdAt, i18n.language, t)}</dd>
          </div>
          <div className="fact">
            <dt>{t('recovery.dialog.reason')}</dt>
            <dd>{t(`settings.storage.reason.${backup.reason}`)}</dd>
          </div>
          <div className="fact">
            <dt>{t('recovery.dialog.size')}</dt>
            <dd className="num">{formatBytes(backup.bytes, i18n.language)}</dd>
          </div>
        </dl>
      )}
      <ul className="checks">
        <li>
          <span className="live" aria-hidden="true">
            ✓
          </span>{' '}
          {t('recovery.dialog.includes')}
        </li>
        <li>
          <span className="live" aria-hidden="true">
            ✓
          </span>{' '}
          {t('recovery.dialog.safety')}
        </li>
        <li>
          <span className="mute" aria-hidden="true">
            ·
          </span>{' '}
          {t('recovery.dialog.restart')}
        </li>
      </ul>
    </ConfirmDialog>
  );
}
