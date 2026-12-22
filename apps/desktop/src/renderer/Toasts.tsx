import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Notice, Place } from '../shared/notice';

type Shown = Notice & { id: number };

/** At most this many at once; an older one gives way (its news is also in tasks / approvals). */
const MAX_SHOWN = 3;
/** Only "task done" leaves by itself; approvals, failures and caps wait to be dismissed. */
const DONE_MS = 5000;

const modalOpen = () => document.querySelector('dialog:modal') !== null;

/** An approval card is already on screen (in a chat): the notice would only cover it. */
const approvalInView = () =>
  [...document.querySelectorAll('.approval-card')].some((card) => card.checkVisibility());

/**
 * Task and approval notices while the main window has the focus (Windows toasts cover the rest).
 * Bottom-right, in the top layer, never takes the focus; the button only opens the place.
 */
export function Toasts({ here, onOpen }: { here: string; onOpen: (place: Place) => void }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState<Shown[]>([]);
  // A modal makes everything else inert: hold the notices until it closes.
  const [held, setHeld] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const hereRef = useRef(here);
  useEffect(() => {
    hereRef.current = here;
  });

  useEffect(
    () =>
      window.orquel.window.onNotice((notice) => {
        // Already looking at it: the section it opens, or the approval card itself.
        if (notice.place === hereRef.current) return;
        if (notice.kind === 'approval' && approvalInView()) return;
        const id = nextId.current++;
        setShown((list) => [...list, { ...notice, id }].slice(-MAX_SHOWN));
        // Read once, without stealing the focus; the region stays findable for later.
        (document as Document & { ariaNotify?: (text: string) => void }).ariaNotify?.(
          `${notice.title}. ${notice.body}. ${t('toasts.actionsAvailable')}`,
        );
      }),
    [t],
  );

  // The top layer would sit over the lock screen: locking clears them (titles are private).
  useEffect(() => window.orquel.lock.onChange((locked) => locked && setShown([])), []);

  useEffect(() => {
    const check = () => setHeld(modalOpen());
    check();
    // `close` does not bubble; a capturing listener still sees every dialog closing.
    document.addEventListener('close', check, true);
    const opened = new MutationObserver(check);
    opened.observe(document.body, { subtree: true, attributeFilter: ['open'] });
    return () => {
      document.removeEventListener('close', check, true);
      opened.disconnect();
    };
  }, []);

  // The notice can arrive just before its card is drawn, and would then sit on the card's buttons.
  const approvals = shown.some((s) => s.kind === 'approval');
  useEffect(() => {
    if (!approvals) return;
    const drop = () =>
      approvalInView() && setShown((list) => list.filter((s) => s.kind !== 'approval'));
    const cards = new MutationObserver(drop);
    cards.observe(document.body, { childList: true, subtree: true, attributeFilter: ['hidden'] });
    drop();
    return () => cards.disconnect();
  }, [approvals]);

  const visible = shown.length > 0 && !held;
  useEffect(() => {
    const el = region.current;
    if (!el) return;
    if (visible && !el.matches(':popover-open')) el.showPopover();
    else if (!visible && el.matches(':popover-open')) el.hidePopover();
  }, [visible]);

  const dismiss = (id: number) => {
    // Focus inside the closing toast moves to the next one (else it falls back to the page).
    const el = region.current;
    const inside = el?.contains(document.activeElement);
    setShown((list) => list.filter((s) => s.id !== id));
    if (inside)
      requestAnimationFrame(() => el?.querySelector<HTMLElement>('.toast-close')?.focus());
  };

  return (
    <div
      ref={region}
      className="toasts"
      role="region"
      aria-label={t('toasts.region')}
      {...({ popover: 'manual' } as object)}
    >
      {shown.map((s) => (
        <Toast
          key={s.id}
          notice={s}
          onOpen={() => {
            dismiss(s.id);
            onOpen(s.place);
          }}
          onDismiss={() => dismiss(s.id)}
        />
      ))}
    </div>
  );
}

function Toast({
  notice,
  onOpen,
  onDismiss,
}: {
  notice: Notice;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  const timed = notice.kind === 'done';
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });
  useEffect(() => {
    if (!timed || paused) return;
    const timer = setTimeout(() => dismissRef.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [timed, paused]);

  return (
    <section
      className={`toast toast-${notice.kind}`}
      aria-label={notice.title}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={(e) => setPaused(e.currentTarget.contains(document.activeElement))}
      onFocus={() => setPaused(true)}
      onBlur={(e) => setPaused(e.currentTarget.contains(e.relatedTarget as Node | null))}
    >
      <p className="toast-title">{notice.title}</p>
      <p className="toast-body mute">{notice.body}</p>
      <div className="toast-actions">
        <button type="button" className="button button-small" onClick={onOpen}>
          {notice.action}
        </button>
      </div>
      <button
        type="button"
        className="icon-button toast-close"
        aria-label={t('toasts.dismiss')}
        title={t('toasts.dismiss')}
        onClick={onDismiss}
      >
        ×
      </button>
    </section>
  );
}
