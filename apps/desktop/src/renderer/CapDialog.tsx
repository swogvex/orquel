import type { AccountInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { providerOf } from './providers';

/** Text typed in either decimal style ("12.50" or "12,50") as a whole-cent amount, or null. */
export function parseAmount(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 0.01 && n <= 1_000_000 ? n : null;
}

/**
 * An account's monthly spend cap in USD and the share of it that warns first. Saving with the
 * amount left empty removes the cap. Render it with `key={account?.id}`.
 */
export function CapDialog({
  account,
  onClose,
  onSaved,
}: {
  account: AccountInfo | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  // Mounted per account (`key`), so the fields start from it and a reload never wipes them.
  const [amount, setAmount] = useState(() =>
    account?.cap == null
      ? ''
      : account.cap.toLocaleString(i18n.language, { minimumFractionDigits: 2, useGrouping: false }),
  );
  const [warn, setWarn] = useState(() => String(account?.capWarn ?? 80));
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [typed, setTyped] = useState(false);
  const open = account !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!open) return dialog?.close();
    if (!dialog?.open) dialog?.showModal();
    // showModal moves focus to the first button: put it in the amount once open.
    requestAnimationFrame(() => amountRef.current?.select());
  }, [open]);

  const cap = amount.trim() === '' ? null : parseAmount(amount);
  const warnAt = /^\d{1,3}$/.test(warn.trim()) ? Number(warn) : NaN;
  const amountBad = amount.trim() !== '' && cap === null;
  const warnBad = !(warnAt >= 1 && warnAt <= 100);

  const save = () => {
    if (!account || amountBad || warnBad) return;
    setState('busy');
    window.orquel.usage.setCap({ accountId: account.id, cap, capWarn: warnAt }).then(
      () => {
        onSaved();
        ref.current?.close();
      },
      () => setState('failed'),
    );
  };

  const meta = account && providerOf(account.provider);
  return (
    <dialog
      ref={ref}
      className="dialog cap-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => state === 'busy' && e.preventDefault()}
      onClick={(e) => isBackdropClick(e) && !typed && state !== 'busy' && ref.current?.close()}
      onClose={() => onClose()}
    >
      <div className="dialog-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {t('usage.cap.title')}
        </h1>
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => ref.current?.close()}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {account && meta && (
        <form
          className="dialog-body"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <p className="mute">
            <span className={meta.tint}>{meta.name}</span> · {account.alias}
          </p>
          {/* Two short fields side by side, label above each; the unit sits inside the box, so
              both boxes share their top, bottom and height. */}
          <div className="cap-fields">
            <div className="cap-field">
              <label className="field-label" htmlFor={`${id}-amount`}>
                {t('usage.cap.amount')}
              </label>
              <span className="cap-input">
                <span aria-hidden="true" className="mute">
                  $
                </span>
                <input
                  ref={amountRef}
                  id={`${id}-amount`}
                  className="field field-bare"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={t('usage.cap.none')}
                  aria-invalid={amountBad}
                  aria-describedby={`${id}-amount-hint`}
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setTyped(true);
                  }}
                />
              </span>
            </div>
            <div className="cap-field">
              <label className="field-label" htmlFor={`${id}-warn`}>
                {t('usage.cap.warn')}
              </label>
              <span className="cap-input">
                <input
                  id={`${id}-warn`}
                  className="field field-bare"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={warnBad}
                  aria-describedby={`${id}-amount-hint`}
                  value={warn}
                  onChange={(e) => {
                    setWarn(e.target.value);
                    setTyped(true);
                  }}
                />
                <span aria-hidden="true" className="mute">
                  %
                </span>
              </span>
            </div>
          </div>
          <p
            id={`${id}-amount-hint`}
            className={amountBad || warnBad ? 'small danger' : 'small mute'}
          >
            {amountBad
              ? t('usage.cap.amountBad')
              : warnBad
                ? t('usage.cap.warnBad')
                : t('usage.cap.hint')}
          </p>
          <div className="dialog-actions">
            <p
              role="status"
              className={state === 'failed' ? 'dialog-status danger' : 'dialog-status'}
            >
              {state === 'failed' && t('usage.cap.failed')}
            </p>
            <button
              type="button"
              className="button"
              disabled={state === 'busy'}
              onClick={() => ref.current?.close()}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="button button-primary"
              disabled={state === 'busy' || amountBad || warnBad}
            >
              {t(cap === null && account.cap !== null ? 'usage.cap.remove' : 'usage.cap.save')}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
