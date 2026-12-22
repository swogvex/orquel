import type { CloseChoice } from '@orquel/ipc-contract';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';

/**
 * Closing the main window with tasks running (P12): keep them in the background (tray icon), stop
 * them and close (they come back as interrupted, ready to resume), or cancel. Cancel has the focus:
 * it is the choice that changes nothing.
 */
export function CloseDialog({ active, onClose }: { active: number; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const choice = useRef<CloseChoice>('cancel');
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (active > 0 && !dialog?.open) {
      dialog?.showModal();
      // showModal would focus the × first; cancel is the safe choice.
      cancel.current?.focus();
    }
  }, [active]);

  const pick = (c: CloseChoice) => {
    choice.current = c;
    ref.current?.close();
  };

  return (
    <dialog
      ref={ref}
      className="dialog close-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onClick={(e) => isBackdropClick(e) && pick('cancel')}
      onClose={() => {
        void window.orquel.window.closeChoice(choice.current);
        choice.current = 'cancel';
        onClose();
      }}
    >
      <div className="dialog-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {t('closeAsk.title', { count: active })}
        </h1>
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.close')}
          onClick={() => pick('cancel')}
        >
          ×
        </button>
      </div>
      <p id={`${id}-body`} className="dialog-body">
        {t('closeAsk.body')}
      </p>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="button" onClick={() => pick('cancel')}>
          {t('common.cancel')}
        </button>
        <button type="button" className="button" onClick={() => pick('stop')}>
          {t('closeAsk.stop')}
        </button>
        <button type="button" className="button button-primary" onClick={() => pick('background')}>
          {t('closeAsk.background')}
        </button>
      </div>
    </dialog>
  );
}
