import { visibleText } from '@orquel/ipc-contract';
import type { ReviewDiff, ReviewFile, ReviewStatus } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { isBackdropClick } from './dialog';
import { arrowFocus } from './keyboard';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };
/** Lines drawn at most: a longer diff says so instead of slowing the dialog down. */
const MAX_LINES = 4_000;
const MARK = { added: 'A', modified: 'M', deleted: 'D' } as const;

type Line = {
  kind: 'hunk' | 'add' | 'del' | 'same';
  old: number | null;
  now: number | null;
  text: string;
};

/** A unified diff as rows with both line numbers; git's file headers are left out. */
export function diffLines(text: string): Line[] {
  const rows: Line[] = [];
  let old = 0;
  let now = 0;
  let inHunk = false;
  for (const line of text.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      old = Number(hunk[1]);
      now = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: 'hunk', old: null, now: null, text: line });
    } else if (!inHunk || line.startsWith('\\')) continue;
    else if (line.startsWith('+'))
      rows.push({ kind: 'add', old: null, now: now++, text: line.slice(1) });
    else if (line.startsWith('-'))
      rows.push({ kind: 'del', old: old++, now: null, text: line.slice(1) });
    else if (line.startsWith(' '))
      rows.push({ kind: 'same', old: old++, now: now++, text: line.slice(1) });
  }
  return rows;
}

/**
 * The chat's changes, waiting in its own worktree: the files on the left (each can be left out), the
 * selected file's diff on the right, each pane with its own scroll. Applying is all or nothing.
 */
export function ReviewDialog({
  conversationId,
  onClose,
  onDone,
}: {
  conversationId: string;
  /** The dialog closed (Esc, ×, backdrop, or after applying or discarding): unmount it. */
  onClose: () => void;
  /** Applied (with the count) or discarded: the chat has no changes waiting any more. */
  onDone: (outcome: { applied: number } | { discarded: true }) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [status, setStatus] = useState<Load<ReviewStatus | null>>({ state: 'loading' });
  const [picked, setPicked] = useState<string | null>(null);
  const [left, setLeft] = useState<Set<string>>(new Set());
  // Each diff remembers its file, so a new selection reads as loading until its own arrives.
  const [diffOf, setDiffOf] = useState<{ path: string; load: Load<ReviewDiff> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: '', error: false });
  const [conflicts, setConflicts] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);

  // Mounted only while open: it opens itself and reads the changes once.
  useEffect(() => {
    let current = true;
    if (!ref.current?.open) ref.current?.showModal(); // StrictMode mounts twice
    window.orquel.review.status(conversationId).then(
      (data) => current && setStatus({ state: 'ok', data }),
      () => current && setStatus({ state: 'error' }),
    );
    return () => {
      current = false;
    };
  }, [conversationId]);

  // The focus lands on the first file once the list is there (showModal put it on × meanwhile).
  useEffect(() => {
    if (status.state === 'ok') list.current?.querySelector('button')?.focus();
  }, [status.state]);

  const firstFile = status.state === 'ok' ? (status.data?.files[0]?.path ?? null) : null;
  const selected = picked ?? firstFile;
  useEffect(() => {
    if (!selected) return;
    let current = true;
    window.orquel.review.diff(conversationId, selected).then(
      (data) => current && setDiffOf({ path: selected, load: { state: 'ok', data } }),
      () => current && setDiffOf({ path: selected, load: { state: 'error' } }),
    );
    return () => {
      current = false;
    };
  }, [conversationId, selected]);
  const diff: Load<ReviewDiff> = diffOf?.path === selected ? diffOf.load : { state: 'loading' };

  const files: ReviewFile[] = status.state === 'ok' ? (status.data?.files ?? []) : [];
  const chosen = files.filter((f) => !left.has(f.path)).length;
  const toggle = (path: string, include: boolean) =>
    setLeft((all) => {
      const next = new Set(all);
      if (include) next.delete(path);
      else next.add(path);
      return next;
    });

  const apply = () => {
    setBusy(true);
    setMessage({ text: t('review.applying'), error: false });
    window.orquel.review
      .apply(conversationId, [...left])
      .then(
        (result) => {
          if (result.applied) {
            onDone({ applied: chosen });
            ref.current?.close();
            return;
          }
          setConflicts(new Set(result.conflicts));
          setMessage({
            text: t('review.conflicts', { count: result.conflicts.length }),
            error: true,
          });
        },
        () => setMessage({ text: t('review.failed'), error: true }),
      )
      .finally(() => setBusy(false));
  };
  const discard = () =>
    window.orquel.review.discard(conversationId).then(() => {
      setConfirm(false);
      onDone({ discarded: true });
      ref.current?.close();
    });

  const lines = diff.state === 'ok' ? diffLines(diff.data.text) : [];
  const footer = message.text
    ? message.text
    : files.length
      ? `${t('review.selected', { count: chosen, total: files.length })}${chosen < files.length ? ` ${t('review.leftOut')}` : ''}`
      : '';

  return (
    <dialog
      ref={ref}
      className="dialog review-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => busy && e.preventDefault()}
      onClick={(e) => isBackdropClick(e) && !busy && ref.current?.close()}
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-top review-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {t('review.title')}
        </h1>
        {status.state === 'ok' && status.data && (
          <p className="review-branch mute small truncate" title={status.data.branch}>
            {t('review.branch', { branch: status.data.branch })}
          </p>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.close')}
          title={t('common.close')}
          disabled={busy}
          onClick={() => ref.current?.close()}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div className="review-panes">
        <section className="review-files" aria-labelledby={`${id}-files`}>
          {/* The pane's head: what the list is and how much changed, above its own scroll. */}
          <h2 id={`${id}-files`} className="review-files-head small">
            <span className="mute">{t('review.files')}</span>
            {files.length > 0 && (
              <span className="num nowrap">
                <span className="live">+{files.reduce((n, f) => n + (f.added ?? 0), 0)}</span>{' '}
                <span className="danger">−{files.reduce((n, f) => n + (f.removed ?? 0), 0)}</span>
              </span>
            )}
          </h2>
          {status.state === 'loading' && (
            <p className="list-state" aria-busy="true">
              {t('review.loading')}
            </p>
          )}
          {status.state === 'error' && <p className="list-state danger">{t('review.error')}</p>}
          {status.state === 'ok' && files.length === 0 && (
            <p className="list-state mute">{t('review.empty')}</p>
          )}
          {files.length > 0 && (
            <ul ref={list} className="review-list" onKeyDown={(e) => arrowFocus(e, '.review-file')}>
              {files.map((f) => (
                <li
                  key={f.path}
                  className="review-row"
                  data-selected={f.path === selected || undefined}
                  data-left={left.has(f.path) || undefined}
                >
                  <input
                    type="checkbox"
                    checked={!left.has(f.path)}
                    disabled={busy}
                    aria-label={t('review.include', { path: f.path })}
                    onChange={(e) => toggle(f.path, e.target.checked)}
                  />
                  <button
                    type="button"
                    className="review-file"
                    aria-current={f.path === selected || undefined}
                    title={visibleText(f.path)}
                    onClick={() => setPicked(f.path)}
                  >
                    <span
                      className="review-mark"
                      data-status={f.status}
                      title={t(`review.status.${f.status}`)}
                    >
                      <span aria-hidden="true">{MARK[f.status]}</span>
                      <span className="visually-hidden">{t(`review.status.${f.status}`)}</span>
                    </span>
                    {/* The name first; its folder under it, muted (long paths stay readable). */}
                    <span className="review-path">
                      <span className="truncate">
                        {visibleText(f.path.split('/').at(-1) ?? '')}
                      </span>
                      {f.path.includes('/') && (
                        <span className="review-dir mute small truncate">
                          {visibleText(f.path.split('/').slice(0, -1).join('/'))}
                        </span>
                      )}
                    </span>
                    {conflicts.has(f.path) ? (
                      <span className="review-conflict danger small nowrap">
                        {t('review.conflict')}
                      </span>
                    ) : (
                      <span className="review-count num small nowrap">
                        {f.added === null ? (
                          <span className="mute">bin</span>
                        ) : (
                          <>
                            <span className="live">+{f.added}</span>{' '}
                            <span className="danger">−{f.removed}</span>
                          </>
                        )}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {status.state === 'ok' && status.data?.truncated && (
            <p className="review-more mute small">{t('review.more')}</p>
          )}
        </section>

        <section
          className="review-diff"
          aria-label={selected ? t('review.diffLabel', { path: selected }) : t('review.files')}
          // A long line or diff scrolls here, and the keyboard can scroll it too.
          tabIndex={0}
        >
          {selected && diff.state === 'loading' && (
            <p className="list-state" aria-busy="true">
              {t('review.diffLoading')}
            </p>
          )}
          {selected && diff.state === 'error' && (
            <p className="list-state danger">{t('review.diffError')}</p>
          )}
          {diff.state === 'ok' && diff.data.binary && (
            <p className="list-state mute">{t('review.binary')}</p>
          )}
          {diff.state === 'ok' && !diff.data.binary && (
            <>
              {(diff.data.truncated || lines.length > MAX_LINES) && (
                <p className="review-cut attention small">{t('review.cut')}</p>
              )}
              <div className="diff" role="presentation">
                {lines.slice(0, MAX_LINES).map((l, i) => (
                  <div key={i} className="diff-line" data-kind={l.kind}>
                    <span className="diff-num" aria-hidden="true">
                      {l.old ?? ''}
                    </span>
                    <span className="diff-num" aria-hidden="true">
                      {l.now ?? ''}
                    </span>
                    <span className="diff-sign" aria-hidden="true">
                      {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}
                    </span>
                    <code className="diff-text">
                      {l.kind === 'add' && <span className="visually-hidden">+ </span>}
                      {l.kind === 'del' && <span className="visually-hidden">− </span>}
                      {l.text}
                    </code>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      <div className="dialog-actions review-actions">
        <p role="status" className={message.error ? 'dialog-status danger' : 'dialog-status'}>
          {footer}
        </p>
        <button
          type="button"
          className="button review-button"
          disabled={busy || status.state !== 'ok' || !status.data}
          onClick={() => setConfirm(true)}
        >
          {t('review.discard')}
        </button>
        <button
          type="button"
          className="button button-primary review-button"
          disabled={busy || chosen === 0}
          onClick={apply}
        >
          {t('review.apply')}
        </button>
      </div>

      <ConfirmDialog
        open={confirm}
        title={t('review.discardTitle')}
        confirmLabel={t('review.discardConfirm')}
        onConfirm={discard}
        onClose={() => setConfirm(false)}
      >
        <p>{t('review.discardBody')}</p>
      </ConfirmDialog>
    </dialog>
  );
}
