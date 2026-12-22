import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HelloResult } from '../shared/lock';
import { TitleBar } from './TitleBar';

/** Whether this window is behind the lock screen; `initial` avoids a flash of content at start. */
export function useLocked(initial: boolean) {
  const [locked, setLocked] = useState(initial);
  useEffect(() => window.orquel.lock.onChange(setLocked), []);
  return locked;
}

type Status = 'idle' | 'verifying' | 'cancelled' | 'failed' | 'notSetUp';

/** Windows Hello's answer → what the lock screen says (L01 states, defect 17). */
export function statusOf(result: HelloResult): Status {
  if (result === 'Verified') return 'idle';
  if (result === 'Canceled') return 'cancelled';
  if (
    result === 'NotConfiguredForUser' ||
    result === 'DeviceNotPresent' ||
    result === 'DisabledByPolicy'
  )
    return 'notSetUp';
  return 'failed';
}

/**
 * L01: covers the whole window while Orquel is locked. One unlock button (Windows Hello: face,
 * fingerprint or PIN), counts of what keeps running, never its names or content.
 */
export function AppLock({ minutes }: { minutes: number }) {
  const { t } = useTranslation();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [counts, setCounts] = useState({ tasks: 0, approvals: 0 });

  // The app's shortcuts (Ctrl K, Ctrl T…) listen on the window: behind the lock they must not fire.
  // Default actions (Tab, Enter on the button) still work.
  useEffect(() => {
    const swallow = (e: KeyboardEvent) => e.stopImmediatePropagation();
    window.addEventListener('keydown', swallow, true);
    return () => window.removeEventListener('keydown', swallow, true);
  }, []);

  useEffect(() => {
    // Open dialogs and popovers live in the top layer, above any z-index: they close with the lock.
    for (const d of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) d.close();
    for (const p of document.querySelectorAll<HTMLElement>(':popover-open')) p.hidePopover();
    button.current?.focus();
    const read = () =>
      Promise.all([window.orquel.tasks.list(), window.orquel.approvals.list()]).then(
        ([list, approvals]) =>
          setCounts({
            tasks: list.tasks.filter((x) =>
              ['running', 'queued', 'waiting_approval'].includes(x.state),
            ).length,
            approvals: approvals.filter((a) => a.state === 'pending').length,
          }),
        () => undefined,
      );
    void read();
    const offTasks = window.orquel.tasks.onChanged(() => void read());
    const offApprovals = window.orquel.approvals.onChanged(() => void read());
    return () => {
      offTasks();
      offApprovals();
    };
  }, []);

  const unlock = () => {
    setStatus('verifying');
    window.orquel.lock.unlock().then(
      (result) => setStatus(statusOf(result)),
      () => setStatus('failed'),
    );
  };

  return (
    <div className="app-lock">
      <TitleBar trail={[]} />
      <section className="empty app-lock-body" aria-labelledby={`${id}-title`}>
        <p className="empty-glyph" aria-hidden="true">
          [ ]
        </p>
        <h1 id={`${id}-title`} className="empty-title">
          {t('lock.title')}
        </h1>
        <button
          ref={button}
          type="button"
          className="button button-primary"
          disabled={status === 'verifying'}
          onClick={unlock}
        >
          {t('lock.unlock')}
        </button>
        {/* One line, always there: the answer appears without moving anything. */}
        <p
          role="status"
          className={status === 'idle' || status === 'verifying' ? 'small mute' : 'small attention'}
        >
          {status === 'idle' ? '\u00a0' : t(`lock.status.${status}`)}
        </p>
        <ul className="app-lock-counts small">
          <li>
            <span className="live" aria-hidden="true">
              ▶{' '}
            </span>
            {t('lock.tasks', { count: counts.tasks })}
          </li>
          {counts.approvals > 0 && (
            <li>
              <span className="attention" aria-hidden="true">
                [!]{' '}
              </span>
              {t('lock.approvals', { count: counts.approvals })}
            </li>
          )}
        </ul>
        <p className="small mute">{t('lock.footer', { minutes })}</p>
      </section>
    </div>
  );
}
