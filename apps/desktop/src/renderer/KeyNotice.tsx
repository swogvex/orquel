import type { AccountInfo } from '@orquel/ipc-contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerOf } from './providers';

type Props = {
  accounts: AccountInfo[];
  onNewKey: (accountId: string) => void;
  onSwitch: () => void;
};

/**
 * A provider rejected an account's key (expired, revoked or restricted: the answer does not say
 * which). One line inside the workspace; the other providers keep working. Hidden for this session
 * once dismissed, and gone by itself when the key works again.
 */
export function KeyNotice({ accounts, onNewKey, onSwitch }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const account = accounts.find((a) => a.keyState === 'rejected' && !dismissed.has(a.id));
  if (!account) return null;
  const name = `${providerOf(account.provider).name} · ${account.alias}`;
  return (
    <section className="notice key-notice" aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="notice-title attention">
        <span aria-hidden="true">[!] </span>
        {t('keyNotice.title', { name })}
        <span className="mute key-notice-sub"> · {t('keyNotice.others')}</span>
      </p>
      <div className="key-notice-actions">
        <button type="button" className="button button-small" onClick={() => onNewKey(account.id)}>
          {t('keyNotice.newKey')}
        </button>
        <button type="button" className="button button-small" onClick={onSwitch}>
          {t('keyNotice.switch')}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('keyNotice.dismiss')}
          title={t('keyNotice.dismiss')}
          onClick={() => setDismissed((d) => new Set(d).add(account.id))}
        >
          ×
        </button>
      </div>
    </section>
  );
}
