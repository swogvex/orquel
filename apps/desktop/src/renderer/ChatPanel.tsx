import type { AccountInfo, ChatMessage, ProviderErrorInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelChoice } from './ModelPalette';
import { errorText, providerOf } from './providers';

type Turn =
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      reasoning: string;
      model: string;
      provider: AccountInfo['provider'];
      state: 'streaming' | 'done' | 'cancelled' | 'max_tokens' | 'error';
      error?: ProviderErrorInfo | undefined;
    };

type Props = {
  accounts: AccountInfo[];
  choice: ModelChoice | null;
  onPickModel: () => void;
};

// shortcut: the conversation lives in memory until conversations are stored (workspace milestone);
// closing the app or pressing "new" clears it.
/** One panel: messages, streaming answer, stop, retry, and the composer. */
export function ChatPanel({ accounts, choice, onPickModel }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [streamId, setStreamId] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // The stream being shown; read inside the event listener, which is registered once.
  const streamIdRef = useRef<string | null>(null);

  const account = accounts.find((a) => a.id === choice?.accountId);
  const usable = choice && account ? choice : null;
  const meta = account ? providerOf(account.provider) : undefined;

  // Stream output for the current stream only; events of other streams are ignored.
  useEffect(
    () =>
      window.orquel.chat.onEvent((event) => {
        if (event.streamId !== streamIdRef.current) return;
        setTurns((ts) => {
          const last = ts.at(-1);
          if (!last || last.role !== 'assistant') return ts;
          const next = { ...last };
          if (event.type === 'text') next.content += event.delta;
          else if (event.type === 'reasoning') next.reasoning += event.delta;
          else if (event.type === 'error') next.error = event.error;
          else if (event.type === 'done')
            next.state =
              event.stopReason === 'error'
                ? 'error'
                : event.stopReason === 'cancelled'
                  ? 'cancelled'
                  : event.stopReason === 'max_tokens'
                    ? 'max_tokens'
                    : 'done';
          return [...ts.slice(0, -1), next];
        });
        if (event.type === 'done') {
          streamIdRef.current = null;
          setStreamId(null);
        }
      }),
    [],
  );

  useEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  /** Sends `history` (ending with the user's turn) and adds an empty answer that fills as it streams. */
  const start = (history: Turn[]) => {
    if (!usable || !account) return;
    const messages: ChatMessage[] = history
      .filter((m) => m.content && (m.role === 'user' || m.state !== 'error'))
      .map((m) => ({ role: m.role, content: m.content }));
    const sid = crypto.randomUUID();
    streamIdRef.current = sid;
    setStreamId(sid);
    setFailure('');
    stick.current = true;
    setTurns([
      ...history,
      {
        role: 'assistant',
        content: '',
        reasoning: '',
        model: usable.name,
        provider: account.provider,
        state: 'streaming',
      },
    ]);
    window.orquel.chat
      .send({
        streamId: sid,
        accountId: usable.accountId,
        model: usable.model,
        messages,
        effort: usable.effort,
      })
      .catch((error: unknown) => {
        streamIdRef.current = null;
        setStreamId(null);
        setTurns(history);
        setFailure(
          t(String(error).includes('key-missing') ? 'chat.keyMissing' : 'chat.sendFailed'),
        );
      });
  };

  const send = () => {
    const text = draft.trim();
    if (!text || streamId || !usable) return;
    setDraft('');
    start([...turns, { role: 'user', content: text }]);
  };

  const retry = () => {
    // Drop the failed answer and ask again with the same history.
    const history = turns.at(-1)?.role === 'assistant' ? turns.slice(0, -1) : turns;
    if (history.at(-1)?.role === 'user') start(history);
  };

  const last = turns.at(-1);
  return (
    <section className="chat" aria-labelledby={`${id}-title`}>
      <header className="chat-head">
        <h1 id={`${id}-title`} className="chat-title">
          {t('chat.newConversation')}
        </h1>
        <div className="chat-tools">
          <button
            type="button"
            className="button button-small chip"
            onClick={onPickModel}
            aria-label={t('chat.pickModel')}
          >
            {usable ? (
              <>
                <span className={meta?.tint}>{usable.name}</span>
                {usable.effort && (
                  <span className="mute">
                    {' · '}
                    {t(`palette.levels.${usable.effort}`, { defaultValue: usable.effort })}
                  </span>
                )}
              </>
            ) : (
              t('chat.noModel')
            )}{' '}
            <span aria-hidden="true">▾</span>
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={!turns.length || streamId !== null}
            onClick={() => setTurns([])}
          >
            {t('chat.new')}
          </button>
        </div>
      </header>

      <div
        ref={log}
        className="chat-log"
        role="log"
        aria-label={t('chat.messages')}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!turns.length && (
          <div className="empty chat-empty">
            <p className="empty-title">
              {usable ? t('chat.emptyTitle', { model: usable.name }) : t('chat.chooseTitle')}
            </p>
            <p className="empty-body">{usable ? t('chat.emptyBody') : t('chat.chooseBody')}</p>
            {!usable && (
              <button type="button" className="button button-primary" onClick={onPickModel}>
                {t('chat.pickModel')}
              </button>
            )}
          </div>
        )}
        {turns.map((turn, i) =>
          turn.role === 'user' ? (
            <article key={i} className="turn turn-user">
              <p className="turn-who mute">{t('chat.you')}</p>
              <p className="turn-text">{turn.content}</p>
            </article>
          ) : (
            <article key={i} className="turn turn-assistant" aria-busy={turn.state === 'streaming'}>
              <p className="turn-who">
                <span className={providerOf(turn.provider).tint}>{turn.model}</span>
                {turn.state === 'streaming' && (
                  <span className="live">
                    {' '}
                    <span aria-hidden="true">▶</span> {t('chat.answering')}
                  </span>
                )}
              </p>
              {turn.reasoning && (
                <details className="reasoning">
                  <summary className="mute">{t('chat.reasoning')}</summary>
                  <p className="turn-text mute">{turn.reasoning}</p>
                </details>
              )}
              {turn.content && <p className="turn-text">{turn.content}</p>}
              {turn.state === 'cancelled' && <p className="mute small">{t('chat.stopped')}</p>}
              {turn.state === 'max_tokens' && (
                <p className="attention small">{t('chat.cutShort')}</p>
              )}
              {turn.state === 'error' && turn.error && (
                <div className="error-box" role="alert">
                  <p className="danger">
                    <span aria-hidden="true">× </span>
                    {errorText(t, turn.error)}
                  </p>
                  <p className="mute">{t(`providers.hint.${turn.error.kind}`)}</p>
                </div>
              )}
            </article>
          ),
        )}
      </div>

      <p role="status" className="chat-status">
        {failure && <span className="danger">{failure}</span>}
        {!failure && last?.role === 'assistant' && last.state === 'error' && (
          <button type="button" className="link" onClick={retry}>
            {t('common.retry')}
          </button>
        )}
      </p>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor={`${id}-draft`} className="visually-hidden">
          {t('chat.message')}
        </label>
        <textarea
          id={`${id}-draft`}
          className="field composer-input"
          rows={3}
          maxLength={200_000}
          placeholder={usable ? t('chat.placeholder') : t('chat.chooseBody')}
          disabled={!usable}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-actions">
          <span className="mute small">{t('chat.keys')}</span>
          {streamId ? (
            <button
              type="button"
              className="button"
              onClick={() => void window.orquel.chat.cancel(streamId)}
            >
              <span aria-hidden="true">■ </span>
              {t('chat.stop')}
            </button>
          ) : (
            <button
              type="submit"
              className="button button-primary"
              disabled={!usable || !draft.trim()}
            >
              {t('chat.send')} <span aria-hidden="true">↵</span>
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
