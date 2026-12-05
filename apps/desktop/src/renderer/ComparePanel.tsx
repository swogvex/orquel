import type { AccountInfo, ProviderErrorInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Activity } from './ChatPanel';
import { MAX_COMPARED_MODELS, type Compare } from './layout';
import type { ModelChoice } from './ModelPalette';
import { errorText, providerOf } from './providers';

type State = 'waiting' | 'streaming' | 'done' | 'cancelled' | 'max_tokens' | 'error';
type Column = {
  streamId: string;
  choice: ModelChoice;
  provider: AccountInfo['provider'];
  content: string;
  state: State;
  error?: ProviderErrorInfo | undefined;
  started: number;
  ms: number | null;
  tokens: number | null;
};

const LETTERS = ['A', 'B', 'C', 'D'];
/** Fisher–Yates: every order equally likely (sorting with a random comparator is not). */
export function shuffled<T>(list: readonly T[]): T[] {
  const out = Array.from(list);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
const stateOf = (stopReason: string): State =>
  stopReason === 'error' || stopReason === 'cancelled' || stopReason === 'max_tokens'
    ? stopReason
    : 'done';

type Props = {
  compare: Compare;
  accounts: AccountInfo[];
  onCompare: (next: Compare) => void;
  /** "add model" opens the palette; the app adds what is chosen. */
  onAddModel: () => void;
  onActivity: (provider: AccountInfo['provider'], activity: Activity | null) => void;
  /** An answer was kept: the tab becomes that conversation, with that model. */
  onKept: (conversationId: string, choice: ModelChoice) => void;
  hidden?: boolean;
  /** Extra header buttons (close panel). */
  actions?: ReactNode;
};

/**
 * The same message to 2–4 models side by side: time, cost (only when known) and tokens per column.
 * Nothing is saved until "keep this answer", which adds the question and that answer to the
 * conversation it started from (or a new one). Blind mode hides the names and shuffles the order.
 */
export function ComparePanel({
  compare,
  accounts,
  onCompare,
  onAddModel,
  onActivity,
  onKept,
  hidden = false,
  actions,
}: Props) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [round, setRound] = useState<{ question: string; columns: Column[] } | null>(null);
  const [failure, setFailure] = useState('');
  const report = useRef(onActivity);
  const roundRef = useRef(round);
  useEffect(() => {
    report.current = onActivity;
    roundRef.current = round;
  });

  const usable = compare.models.filter((m) => accounts.some((a) => a.id === m.accountId));
  const running = round?.columns.some((c) => c.state === 'waiting' || c.state === 'streaming');

  useEffect(
    () =>
      window.orquel.chat.onEvent((event) => {
        const col = roundRef.current?.columns.find((c) => c.streamId === event.streamId);
        if (!col) return;
        // The status bar first (outside the state update, which stays pure).
        if (event.type === 'text') report.current(col.provider, { state: 'streaming' });
        else if (event.type === 'error')
          report.current(col.provider, { state: 'error', error: event.error });
        else if (event.type === 'done' && event.stopReason !== 'error') {
          const busy = roundRef.current?.columns.some(
            (c) =>
              c.streamId !== col.streamId &&
              c.provider === col.provider &&
              (c.state === 'waiting' || c.state === 'streaming'),
          );
          if (!busy) report.current(col.provider, null);
        }
        setRound(
          (r) =>
            r && {
              ...r,
              columns: r.columns.map((c) => {
                if (c.streamId !== event.streamId) return c;
                if (event.type === 'text')
                  return { ...c, content: c.content + event.delta, state: 'streaming' as const };
                // Only a count the provider reported; 0 means it said nothing.
                if (event.type === 'usage')
                  return event.output > 0 ? { ...c, tokens: event.output } : c;
                if (event.type === 'error') return { ...c, error: event.error };
                if (event.type === 'done')
                  return { ...c, state: stateOf(event.stopReason), ms: Date.now() - c.started };
                return c;
              }),
            },
        );
      }),
    [],
  );

  // Closing the tab stops what it is still writing.
  useEffect(
    () => () => {
      for (const c of roundRef.current?.columns ?? [])
        if (c.state === 'waiting' || c.state === 'streaming') {
          void window.orquel.chat.cancel(c.streamId);
          report.current(c.provider, null);
        }
    },
    [],
  );

  const run = () => {
    const question = draft.trim();
    if (!question || running || usable.length < 2) return;
    // Blind: a shuffled order, so the position says nothing about the model either.
    const order = compare.blind ? shuffled(usable) : usable;
    const columns: Column[] = order.map((choice) => ({
      streamId: crypto.randomUUID(),
      choice,
      provider: accounts.find((a) => a.id === choice.accountId)?.provider ?? 'custom',
      content: '',
      state: 'waiting',
      started: Date.now(),
      ms: null,
      tokens: null,
    }));
    const roundId = crypto.randomUUID();
    setRound({ question, columns });
    setFailure('');
    setDraft('');
    for (const col of columns) {
      report.current(col.provider, { state: 'waiting' });
      window.orquel.chat
        .compare({
          streamId: col.streamId,
          conversationId: compare.source,
          accountId: col.choice.accountId,
          model: col.choice.model,
          modelName: col.choice.name,
          effort: col.choice.effort,
          text: question,
          round: roundId,
          blind: compare.blind,
        })
        .catch(() => {
          report.current(col.provider, null);
          setRound(
            (r) =>
              r && {
                ...r,
                columns: r.columns.map((c) =>
                  c.streamId === col.streamId ? { ...c, state: 'error' as const } : c,
                ),
              },
          );
          setFailure(t('chat.sendFailed'));
        });
    }
  };
  const stopAll = () => {
    for (const c of round?.columns ?? [])
      if (c.state === 'waiting' || c.state === 'streaming')
        void window.orquel.chat.cancel(c.streamId);
  };
  const keep = (col: Column) => {
    const conversationId = compare.source ?? crypto.randomUUID();
    window.orquel.conversations.keep({ streamId: col.streamId, conversationId }).then(
      () => onKept(conversationId, col.choice),
      () => setFailure(t('compare.keepFailed')),
    );
  };

  const label = (choice: ModelChoice, i: number) =>
    compare.blind && round ? t('compare.model', { letter: LETTERS[i] ?? '?' }) : choice.name;
  const seconds = (ms: number) =>
    `${(ms / 1000).toLocaleString(i18n.language, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s`;
  const shown: { choice: ModelChoice; col: Column | null }[] = round
    ? round.columns.map((col) => ({ choice: col.choice, col }))
    : compare.models.map((choice) => ({ choice, col: null }));

  return (
    <section className="chat compare" aria-labelledby={`${id}-title`} hidden={hidden}>
      <header className="chat-head">
        {/* The note rides in the header so the answers start higher; it truncates before the tools. */}
        <h1 id={`${id}-title`} className="chat-title truncate">
          {t('compare.title')}
          <span className="compare-note mute small">
            {' · '}
            {t('compare.note', { count: compare.models.length })}
          </span>
        </h1>
        <div className="chat-tools">
          <button
            type="button"
            className="button button-small"
            disabled={compare.models.length >= MAX_COMPARED_MODELS || !!running}
            onClick={onAddModel}
          >
            {t('compare.addModel')}
          </button>
          <button
            type="button"
            className="button button-small"
            aria-pressed={compare.blind}
            disabled={!!running}
            title={t('compare.blindHint')}
            onClick={() => onCompare({ ...compare, blind: !compare.blind })}
          >
            {t('compare.blind')}
          </button>
          {actions}
        </div>
      </header>

      <div className="compare-body">
        {round && (
          <p className="compare-question" title={round.question}>
            <span className="mute">{t('chat.you')} › </span>
            {round.question}
          </p>
        )}
        <div className="compare-grid" data-count={shown.length}>
          {shown.map(({ choice, col }, i) => {
            const name = label(choice, i);
            const tint =
              compare.blind && round
                ? ''
                : providerOf(
                    col?.provider ??
                      accounts.find((a) => a.id === choice.accountId)?.provider ??
                      'custom',
                  ).tint;
            const local = providerOf(col?.provider ?? 'custom').local;
            return (
              <article
                key={col?.streamId ?? `${choice.accountId}/${choice.model}`}
                className="compare-col"
                aria-label={name}
              >
                <header className="compare-col-head">
                  <span className={`truncate ${tint ?? ''}`}>{name}</span>
                  <span className="compare-metrics mute small">
                    {col?.ms != null ? seconds(col.ms) : '—'}
                    <span aria-hidden="true"> · </span>
                    {/* Blind: the cost would tell a local model from a cloud one. */}
                    {!col || (compare.blind && round)
                      ? '—'
                      : local
                        ? t('compare.free')
                        : t('compare.costUnknown')}
                    {col?.tokens != null && (
                      <>
                        <span aria-hidden="true"> · </span>
                        {t('compare.tokens', { count: col.tokens })}
                      </>
                    )}
                  </span>
                  <span className="compare-state small" aria-live="polite">
                    {col
                      ? col.state === 'error'
                        ? t('compare.state.error')
                        : t(`compare.state.${col.state}`)
                      : ''}
                  </span>
                  {!round && (
                    <button
                      type="button"
                      className="icon-button compare-remove"
                      aria-label={t('compare.remove', { name })}
                      onClick={() =>
                        onCompare({
                          ...compare,
                          models: compare.models.filter((m) => m !== choice),
                        })
                      }
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  )}
                </header>
                <div className="compare-text" tabIndex={0}>
                  {col?.content ||
                    (col?.state === 'error' && col.error ? (
                      <span className="danger">{errorText(t, col.error)}</span>
                    ) : (
                      <span className="mute">{t(col ? 'chat.answering' : 'compare.waiting')}</span>
                    ))}
                </div>
                <footer className="compare-col-foot">
                  <button
                    type="button"
                    className="button button-small"
                    disabled={!col || (col.state !== 'done' && col.state !== 'max_tokens')}
                    onClick={() => col && keep(col)}
                  >
                    {t('compare.keep')}
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      </div>

      <p role="status" className="chat-status danger">
        {failure}
      </p>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="composer-box">
          <label htmlFor={`${id}-question`} className="visually-hidden">
            {t('compare.question')}
          </label>
          <textarea
            id={`${id}-question`}
            className="field composer-input"
            rows={1}
            maxLength={200_000}
            placeholder={usable.length < 2 ? t('compare.needTwo') : t('compare.placeholder')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && running) {
                e.preventDefault();
                stopAll();
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                run();
              }
            }}
          />
          {running ? (
            <button type="button" className="button composer-button" onClick={stopAll}>
              <span aria-hidden="true">■ </span>
              {t('chat.stop')}
            </button>
          ) : (
            <button
              type="submit"
              className="button button-primary composer-button"
              disabled={usable.length < 2 || !draft.trim()}
            >
              {t('compare.run')} <span aria-hidden="true">↵</span>
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
