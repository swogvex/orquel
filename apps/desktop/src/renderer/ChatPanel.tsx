import type { AccountInfo, ChatMessage, ProviderErrorInfo } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatField } from './ChatField';
import type { ModelChoice } from './ModelPalette';
import { errorText, providerOf } from './providers';

type Turn =
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      reasoning: string;
      model: string;
      /** The model id, to tell a shared free model apart (":free"). */
      modelId: string;
      provider: AccountInfo['provider'];
      state: 'streaming' | 'done' | 'cancelled' | 'max_tokens' | 'error';
      error?: ProviderErrorInfo | undefined;
    };

/** What a provider is doing right now, for the status bar. null = idle. */
export type Activity = { state: 'waiting' | 'streaming' | 'error'; error?: ProviderErrorInfo };

/** What the chat asks the app to do (things that live outside the panel). */
export type ChatAction = 'pickModel' | 'providers' | 'connect' | 'settings';

/** Slash commands, typed at the start of the message box; the keyboard reaches everything. */
const COMMANDS = [
  'model',
  'effort',
  'new',
  'retry',
  'stop',
  'connect',
  'providers',
  'settings',
] as const;
type Command = (typeof COMMANDS)[number];

type Props = {
  accounts: AccountInfo[];
  choice: ModelChoice | null;
  onAction: (action: ChatAction) => void;
  onActivity: (provider: AccountInfo['provider'], activity: Activity | null) => void;
  /** Hidden while another section is shown; it stays mounted so a running answer is not lost. */
  hidden?: boolean;
};

// shortcut: the conversation lives in memory until conversations are stored (workspace milestone);
// closing the app or pressing "new" clears it.
/** One panel: messages, streaming answer, stop, retry, slash commands and the composer. */
export function ChatPanel({ accounts, choice, onAction, onActivity, hidden = false }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [streamId, setStreamId] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  // The stream being shown; read inside the event listener, which is registered once.
  const streamIdRef = useRef<string | null>(null);
  // Who answers the current stream, and the latest callback (the listener is registered once).
  const streamProvider = useRef<AccountInfo['provider'] | null>(null);
  const report = useRef(onActivity);
  useEffect(() => {
    report.current = onActivity;
  });

  const account = accounts.find((a) => a.id === choice?.accountId);
  const usable = choice && account ? choice : null;
  const meta = account ? providerOf(account.provider) : undefined;

  // Stream output for the current stream only; events of other streams are ignored.
  useEffect(
    () =>
      window.orquel.chat.onEvent((event) => {
        if (event.streamId !== streamIdRef.current) return;
        const p = streamProvider.current;
        if (p && (event.type === 'text' || event.type === 'reasoning'))
          report.current(p, { state: 'streaming' });
        else if (p && event.type === 'error')
          report.current(p, { state: 'error', error: event.error });
        else if (p && event.type === 'done' && event.stopReason !== 'error')
          report.current(p, null);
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

  // Resizing the window keeps the latest message in view when the reader was at the bottom.
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    const keep = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    keep.observe(el);
    return () => keep.disconnect();
  }, []);

  /** Sends `history` (ending with the user's turn) and adds an empty answer that fills as it streams. */
  const start = (history: Turn[]) => {
    if (!usable || !account) return;
    const messages: ChatMessage[] = history
      .filter((m) => m.content && (m.role === 'user' || m.state !== 'error'))
      .map((m) => ({ role: m.role, content: m.content }));
    const sid = crypto.randomUUID();
    streamIdRef.current = sid;
    streamProvider.current = account.provider;
    onActivity(account.provider, { state: 'waiting' });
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
        modelId: usable.model,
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
        onActivity(account.provider, null);
        setTurns(history);
        setFailure(
          t(String(error).includes('key-missing') ? 'chat.keyMissing' : 'chat.sendFailed'),
        );
      });
  };

  const retry = () => {
    // Drop the failed answer and ask again with the same history.
    const history = turns.at(-1)?.role === 'assistant' ? turns.slice(0, -1) : turns;
    if (history.at(-1)?.role === 'user' && !streamId) start(history);
  };
  const stop = () => {
    if (streamId) void window.orquel.chat.cancel(streamId);
  };

  // The command menu shows while the box holds only "/" plus letters.
  const slash = /^\/([a-z]*)$/i.exec(draft.trim());
  const matches = slash ? COMMANDS.filter((c) => c.startsWith((slash[1] ?? '').toLowerCase())) : [];
  const menuOpen = !menuClosed && matches.length > 0;
  const menuAt = Math.min(menuIndex, matches.length - 1);

  const run = (command: Command) => {
    setDraft('');
    setMenuIndex(0);
    if (command === 'model' || command === 'effort') onAction('pickModel');
    else if (command === 'new') {
      if (!streamId) setTurns([]);
    } else if (command === 'retry') retry();
    else if (command === 'stop') stop();
    else onAction(command);
  };

  const send = () => {
    const text = draft.trim();
    // "/name" typed in full runs the command even with the menu closed.
    const typed = /^\/([a-z]+)$/i.exec(text)?.[1]?.toLowerCase();
    if (typed && (COMMANDS as readonly string[]).includes(typed)) return run(typed as Command);
    if (!text || streamId || !usable) return;
    setDraft('');
    start([...turns, { role: 'user', content: text }]);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move !== undefined) {
        e.preventDefault();
        setMenuIndex((menuAt + move + matches.length) % matches.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const command = matches[menuAt];
        if (command) run(command);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuClosed(true);
        return;
      }
    }
    if (e.key === 'Escape' && streamId) {
      e.preventDefault();
      stop();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <section className="chat" aria-labelledby={`${id}-title`} hidden={hidden}>
      <header className="chat-head">
        <h1 id={`${id}-title`} className="chat-title">
          {t('chat.newConversation')}
        </h1>
        <div className="chat-tools">
          <button
            type="button"
            className="button button-small chip"
            onClick={() => onAction('pickModel')}
            aria-label={`${t('chat.pickModel')}: ${usable?.name ?? t('chat.noModel')}`}
          >
            <span className="truncate">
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
              )}
            </span>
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

      {/* The field lives behind the log; with messages, a plain lane keeps them easy to read. */}
      <div className="chat-stage">
        <ChatField active={!hidden} />
        <div
          ref={log}
          className={turns.length ? 'chat-log has-turns' : 'chat-log'}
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
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => onAction('pickModel')}
                >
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
              <article
                key={i}
                className="turn turn-assistant"
                aria-busy={turn.state === 'streaming'}
              >
                <p className="turn-who">
                  <span className={providerOf(turn.provider).tint}>{turn.model}</span>
                  {turn.state === 'streaming' && (
                    <span className="live">
                      {' '}
                      <span aria-hidden="true">▶</span>{' '}
                      {t(turn.reasoning && !turn.content ? 'chat.thinking' : 'chat.answering')}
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
                  <ErrorBox
                    error={turn.error}
                    freeModel={turn.modelId.endsWith(':free') || turn.modelId === 'openrouter/free'}
                    provider={turn.provider}
                    onAction={onAction}
                    hasLocal={accounts.some((a) => providerOf(a.provider).local)}
                    onRetry={i === turns.length - 1 && !streamId ? retry : null}
                  />
                )}
              </article>
            ),
          )}
        </div>
      </div>

      {/* One line kept even when empty, so the composer never jumps when a message appears. */}
      <p role="status" className="chat-status danger">
        {failure}
      </p>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="composer-box">
          {menuOpen && (
            <ul
              id={`${id}-commands`}
              role="listbox"
              className="command-menu"
              aria-label={t('chat.commands')}
            >
              {matches.map((c, i) => (
                <li
                  key={c}
                  id={`${id}-cmd-${c}`}
                  role="option"
                  aria-selected={i === menuAt}
                  className="command-row"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(c)}
                >
                  <span className="command-name">/{c}</span>
                  <span className="mute truncate">{t(`chat.command.${c}`)}</span>
                </li>
              ))}
            </ul>
          )}
          <label htmlFor={`${id}-draft`} className="visually-hidden">
            {t('chat.message')}
          </label>
          <textarea
            ref={box}
            id={`${id}-draft`}
            className="field composer-input"
            rows={1}
            maxLength={200_000}
            placeholder={usable ? t('chat.placeholder') : t('chat.chooseBody')}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? `${id}-commands` : undefined}
            aria-activedescendant={menuOpen ? `${id}-cmd-${matches[menuAt]}` : undefined}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setMenuClosed(false);
              setMenuIndex(0);
            }}
            onKeyDown={onKeyDown}
          />
          {/* Beside the box, bottom-aligned, so a growing message never moves it sideways. */}
          {streamId ? (
            <button type="button" className="button composer-button" onClick={stop}>
              <span aria-hidden="true">■ </span>
              {t('chat.stop')}
            </button>
          ) : (
            <button
              type="submit"
              className="button button-primary composer-button"
              disabled={!usable || !draft.trim() || menuOpen}
            >
              {t('chat.send')} <span aria-hidden="true">↵</span>
            </button>
          )}
        </div>
        <p className="composer-hint mute small">
          {t(streamId ? 'chat.keysStreaming' : 'chat.keys')}
        </p>
      </form>
    </section>
  );
}

/** The real cause, what to do about it, and the buttons that go straight there (one row). */
function ErrorBox({
  error,
  provider,
  onAction,
  onRetry,
  hasLocal,
  freeModel,
}: {
  error: ProviderErrorInfo;
  provider: AccountInfo['provider'];
  onAction: (action: ChatAction) => void;
  /** Only on the last answer: asking again makes sense there. */
  onRetry: (() => void) | null;
  /** A local runtime is connected: offer it as the free way out of "no credit". */
  hasLocal: boolean;
  /** A shared free model (OpenRouter ":free"): busy often, and the fix is another free model. */
  freeModel: boolean;
}) {
  const { t } = useTranslation();
  const meta = providerOf(provider);
  const button = (label: string, act: () => void) => (
    <button type="button" className="button button-small" onClick={act}>
      {label}
    </button>
  );
  const keyIssue = error.kind === 'auth' || error.kind === 'entitlement';
  // Busy (429) or overloaded (503): another model usually answers right away.
  const busy = error.kind === 'rate_limit' || error.kind === 'server';
  // Retrying cannot help a bad key, an empty account or a missing model.
  const retryHelps = !keyIssue && error.kind !== 'credit' && error.kind !== 'not_found';
  return (
    <div className="error-box" role="alert">
      <p className="danger">
        <span aria-hidden="true">× </span>
        {errorText(t, error)}
      </p>
      <p className="mute">
        {freeModel && error.kind === 'rate_limit'
          ? t('chat.freeBusy')
          : t(`providers.hint.${error.kind}`)}
      </p>
      <div className="error-actions">
        {onRetry && retryHelps && button(t('common.retry'), onRetry)}
        {keyIssue && button(t('chat.fixKey'), () => onAction('providers'))}
        {error.kind === 'credit' &&
          hasLocal &&
          button(t('chat.useLocal'), () => onAction('pickModel'))}
        {error.kind === 'credit' &&
          meta.billingLink &&
          button(t('chat.addCredit', { host: meta.keyHost }), () => {
            if (meta.billingLink) void window.orquel.links.open(meta.billingLink);
          })}
        {(error.kind === 'not_found' || busy) &&
          button(t('chat.pickModel'), () => onAction('pickModel'))}
      </div>
    </div>
  );
}
