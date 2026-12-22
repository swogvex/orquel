import type { AccountInfo, TaskInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerOf } from './providers';

/** Tasks on this account held up by the key: queued or paused until it works again. */
const WAITING = new Set<TaskInfo['state']>(['queued', 'paused', 'interrupted', 'resumable']);

/** The task list, kept current while a notice shows. */
function useTasks(watch: boolean) {
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  useEffect(() => {
    if (!watch) return;
    let live = true;
    const read = () =>
      void window.orquel.tasks.list().then(
        (list) => live && setTasks(list.tasks),
        () => undefined,
      );
    read();
    const off = window.orquel.tasks.onChanged(read);
    return () => {
      live = false;
      off();
    };
  }, [watch]);
  return tasks;
}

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
  const tasks = useTasks(account !== undefined);
  if (!account) return null;
  const mine = tasks.filter((task) => task.accountId === account.id);
  const failed = mine.filter(
    (task) => task.state === 'failed' && task.error?.kind === 'auth',
  ).length;
  const waiting = mine.filter((task) => WAITING.has(task.state)).length;
  const counts = [
    failed > 0 ? t('keyNotice.failed', { count: failed }) : null,
    waiting > 0 ? t('keyNotice.waiting', { count: waiting }) : null,
  ].filter((c) => c !== null);
  const name = `${providerOf(account.provider).name} · ${account.alias}`;
  return (
    <section className="notice key-notice" aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="notice-title attention">
        <span aria-hidden="true">[!] </span>
        {t('keyNotice.title', { name })}
        <span className="mute key-notice-sub"> · {t('keyNotice.others')}</span>
        {counts.length > 0 && <span className="key-notice-counts"> · {counts.join(' · ')}</span>}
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
