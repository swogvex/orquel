import type {
  ArtifactRef,
  AnswerContext,
  AccountInfo,
  ConversationDetail,
  Project,
  ProviderErrorInfo,
  ReviewStatus,
  StoredTurn,
  ToolStep,
  UndoResult,
} from '@orquel/ipc-contract';
import { findArtifacts, visibleText, titleFrom } from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ApprovalCard } from './ApprovalCard';
import { ChatField } from './ChatField';
import { CopyButton } from './CopyButton';
import { Markdown } from './markdown';
import { ConfirmDialog } from './ConfirmDialog';
import { ReviewDialog } from './ReviewDialog';
import { Obi } from '@orquel/ui/obi';
import { OBI_STATES, obiState, obiStateKey } from '@orquel/ui/obi-state';
import { useJustFinished } from './use-just-finished';
import { readScroll, writeScroll } from './scroll';
import type { ModelChoice } from './ModelPalette';
import { errorText, providerOf } from './providers';
import { useGate } from './access';

type AssistantTurn = {
  role: 'assistant';
  content: string;
  reasoning: string;
  model: string;
  /** The model id, to tell a shared free model apart (":free"). */
  modelId: string;
  provider: AccountInfo['provider'];
  state: 'streaming' | 'done' | 'cancelled' | 'max_tokens' | 'error';
  error?: ProviderErrorInfo | undefined;
  /** Set while this answer is being written. */
  streamId?: string | undefined;
  /** File tool calls in a project, in order, each in its latest state. */
  steps?: ToolStep[] | undefined;
  /** Once saved: its id, and whether its file changes can still be put back. */
  id?: string | undefined;
  undoable?: boolean | undefined;
  /** The skills that shaped it, and how they reached the model. */
  context?: AnswerContext | null | undefined;
};
/** `id` once saved; `branches` lists every version of an edited message (this one included). */
type UserTurn = { role: 'user'; content: string; id?: string; branches?: string[] };
type Turn = UserTurn | AssistantTurn;

/** What a provider is doing right now, for the status bar. null = idle. */
export type Activity = { state: 'waiting' | 'streaming' | 'error'; error?: ProviderErrorInfo };

/** What the chat asks the app to do (things that live outside the panel). */
export type ChatAction = 'pickModel' | 'providers' | 'connect' | 'settings' | 'compare' | 'usage';

/** Slash commands, typed at the start of the message box; the keyboard reaches everything. */
const COMMANDS = [
  'model',
  'effort',
  'new',
  'retry',
  'stop',
  'compare',
  'connect',
  'providers',
  'settings',
] as const;
type Command = (typeof COMMANDS)[number];

const fromStored = (s: StoredTurn): Turn =>
  s.role === 'user'
    ? { role: 'user', content: s.content, id: s.id, branches: s.branches }
    : {
        role: 'assistant',
        content: s.content,
        reasoning: s.reasoning,
        model: s.modelName ?? s.model ?? '',
        modelId: s.model ?? '',
        provider: s.provider ?? 'custom',
        state: s.state,
        error: s.error ?? undefined,
        steps: s.steps,
        id: s.id,
        undoable: s.undoable,
        context: s.context,
      };

/** An answer being written, kept while its conversation is not on screen. */
type Live = { conversationId: string; provider: AccountInfo['provider']; turn: AssistantTurn };

type Props = {
  accounts: AccountInfo[];
  choice: ModelChoice | null;
  /** The conversation on screen; null = a new one, saved with its first message. */
  conversationId: string | null;
  /** The id the new conversation will get; the app gives a fresh one each time it opens one. */
  draftKey: string;
  onAction: (action: ChatAction) => void;
  onActivity: (provider: AccountInfo['provider'], activity: Activity | null) => void;
  /** A conversation was opened, created by its first message (id) or closed for a new one (null). */
  onConversation: (id: string | null) => void;
  /** The model a conversation last used, so the app can pick it again. */
  onChoice: (choice: ConversationDetail['choice']) => void;
  /** The open conversation's title (null: a new one), kept by the app so a rename shows at once. */
  title: string | null;
  onTitle: (title: string | null) => void;
  /** Something was saved (a message, an answer): lists reload. */
  onSaved: () => void;
  /** Which conversations have an answer being written right now. */
  onLive: (ids: ReadonlySet<string>) => void;
  /** Shown instead of the welcome text when no provider is connected. */
  noProviders?: ReactNode;
  /** Hidden while another section is shown; it stays mounted so a running answer is not lost. */
  hidden?: boolean;
  /** Several panels share the window: no living background, a shorter box, no key hints. */
  compact?: boolean;
  /** Extra buttons for the header (close panel). */
  actions?: ReactNode;
  /** Opens an answer's HTML or Markdown block in a tab of its own; no previews without it. */
  onArtifact?: ((ref: ArtifactRef) => void) | undefined;
  /** Opens an address of an answer in the browser; addresses are plain text without it. */
  onLink?: ((url: string) => void) | undefined;
};

/** One panel: messages, streaming answers, stop, retry, slash commands and the composer. */
export function ChatPanel({
  accounts,
  choice,
  conversationId,
  draftKey,
  onAction,
  onActivity,
  onConversation,
  onChoice,
  title,
  onTitle,
  onSaved,
  onLive,
  noProviders,
  hidden = false,
  compact = false,
  actions,
  onArtifact,
  onLink,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  // What is on screen, tagged with the conversation it belongs to: switching never shows the turns
  // of another one, and nothing has to be cleared by hand.
  const [screen, setScreen] = useState<{ key: string; turns: Turn[]; failure: string }>({
    key: '',
    turns: [],
    failure: '',
  });
  // Drafts by conversation: switching never loses what was typed.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  // Stream id → conversation id of every answer being written (a copy of `live` for drawing).
  const [writing, setWriting] = useState<ReadonlyMap<string, string>>(new Map());
  const key = conversationId ?? draftKey;
  const keyRef = useRef(key);
  // Project folders, and the one each conversation (or new chat) works in.
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectOf, setProjectOf] = useState<Record<string, string | null>>({});
  // Whether each conversation's model may use the browser (its own tab): on in a new chat, so a link
  // can be pasted and read; a saved one keeps what it had.
  const [browserOf, setBrowserOf] = useState<Record<string, boolean>>({});
  // The chat's changes waiting in its own worktree (git projects), and the review dialog.
  const [review, setReview] = useState<{
    key: string;
    status: ReviewStatus | null;
    notice: string;
  }>({ key: '', status: null, notice: '' });
  const [reviewing, setReviewing] = useState(false);
  const refreshReview = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    refreshReview.current = (id) => {
      if (id !== conversationId) return;
      window.orquel.review.status(id).then(
        (status) => setReview((r) => ({ key: id, status, notice: status ? '' : r.notice })),
        () => {},
      );
    };
  }, [conversationId]);
  const projectId = projectOf[key] ?? null;
  const project = projects.find((p) => p.id === projectId);
  // Read when the chat or its project changes; the notice of the last apply stays with its chat.
  useEffect(() => {
    if (conversationId && projectId) refreshReview.current(conversationId);
  }, [conversationId, projectId]);
  const shownReview = review.key === conversationId && projectId ? review : null;
  const reviewFiles = shownReview?.status?.files.length ?? 0;
  const reviewAdded = shownReview?.status?.files.reduce((n, f) => n + (f.added ?? 0), 0) ?? 0;
  const reviewRemoved = shownReview?.status?.files.reduce((n, f) => n + (f.removed ?? 0), 0) ?? 0;
  const reviewNotice = shownReview?.notice ?? '';
  // Read again whenever the panel shows: folders may have been added in projects meanwhile.
  useEffect(() => {
    if (!hidden) window.orquel.projects.list().then(setProjects, () => undefined);
  }, [hidden]);
  const chooseProject = (next: string | null) => {
    const before = projectOf[key] ?? null;
    setProjectOf((all) => ({ ...all, [key]: next }));
    // A new chat keeps it until its first message; a saved one changes now.
    if (conversationId)
      window.orquel.conversations
        .setProject(conversationId, next)
        .catch(() => setProjectOf((all) => ({ ...all, [key]: before })));
  };
  // Free mode: the model gets no browser and no files, so the switch reads off and asks.
  const { free, gate } = useGate();
  const browserOn = !free && (browserOf[key] ?? conversationId === null);
  const toggleBrowser = () => {
    const next = !browserOn;
    setBrowserOf((all) => ({ ...all, [key]: next }));
    if (conversationId)
      window.orquel.conversations
        .setBrowser(conversationId, next)
        .catch(() => setBrowserOf((all) => ({ ...all, [key]: !next })));
  };
  // Answers being written, by stream id; the event listener reads and updates them.
  const live = useRef(new Map<string, Live>());
  // The id this panel just created: its turns are already on screen, so it is not loaded again.
  const created = useRef<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  // Where the reader left each conversation (null = at the latest message): kept here for tab
  // switches (a hidden panel loses its scroll position) and on disk for the next start.
  const lastTop = useRef(new Map<string, number | null>());
  const restoreTo = useRef<number | null>(null);
  const scrollSave = useRef<number | undefined>(undefined);
  // The latest callbacks, read by listeners registered once.
  const callbacks = useRef({ onActivity, onSaved, onLive, onTitle, onChoice, onConversation });
  useEffect(() => {
    keyRef.current = key;
    callbacks.current = { onActivity, onSaved, onLive, onTitle, onChoice, onConversation };
  });

  const turns = screen.key === key ? screen.turns : [];
  const failure = screen.key === key ? screen.failure : '';
  // A saved conversation whose messages have not arrived yet: no welcome text in between.
  const loading = conversationId !== null && screen.key !== key;
  const draft = drafts[key] ?? '';
  // Drafts are saved in the encrypted database half a second after typing stops, and at once when
  // the panel goes away or the window closes, so they survive a restart.
  const unsaved = useRef(new Map<string, string>());
  const saveTimer = useRef<number | undefined>(undefined);
  const flushDrafts = useRef(() => {
    for (const [k, text] of unsaved.current)
      void window.orquel.drafts.save({ key: k, text }).catch(() => undefined);
    unsaved.current.clear();
  });
  const keepDraft = (k: string, text: string) => {
    setDrafts((d) => ({ ...d, [k]: text }));
    unsaved.current.set(k, text);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => flushDrafts.current(), 500);
  };
  const setDraft = (text: string) => keepDraft(key, text);
  const account = accounts.find((a) => a.id === choice?.accountId);
  const usable = choice && account ? choice : null;
  const meta = account ? providerOf(account.provider) : undefined;
  const streamId = [...writing].find(([, c]) => c === key)?.[0] ?? null;
  // The model in use cannot use tools: said before a link or a file is asked of it. Read again after
  // each answer, which may be what showed it.
  const [chatOnly, setChatOnly] = useState<string | null>(null);
  const picked = usable ? `${usable.accountId}:${usable.model}` : null;
  useEffect(() => {
    if (!usable || !picked || streamId) return;
    let stale = false;
    window.orquel.models.list(usable.accountId).then(
      (models) => {
        const lacks = models.find((m) => m.id === usable.model)?.tools === 'unsupported';
        if (!stale) setChatOnly(lacks ? picked : null);
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `picked` stands for the choice
  }, [picked, streamId]);
  // Obi beside the composer speaks for the conversation on screen.
  const [justFinished, finish] = useJustFinished();
  const answer = turns.findLast((turn) => turn.role === 'assistant');
  const obi = obiState({
    live: streamId
      ? [answer?.content || answer?.reasoning ? 'streaming' : 'waiting']
      : answer?.state === 'error'
        ? ['error']
        : [],
    approvals: answer?.steps?.filter((st) => st.state === 'asking').length ?? 0,
    justFinished,
    composing: false,
  });

  const liveChanged = () => {
    const map = new Map([...live.current].map(([sid, l]) => [sid, l.conversationId]));
    setWriting(map);
    callbacks.current.onLive(new Set(map.values()));
  };
  /** Changes the turns of `conversation`, only if it is still the one on screen. */
  const updateTurns = (conversation: string, change: (ts: Turn[]) => Turn[], failure = '') =>
    setScreen((sc) =>
      sc.key === conversation ? { key: conversation, turns: change(sc.turns), failure } : sc,
    );

  // Open a saved conversation; an answer still being written is merged in.
  useEffect(() => {
    stick.current = true;
    if (conversationId === null) return;
    if (created.current === conversationId) {
      created.current = null;
      return;
    }
    let stale = false;
    window.orquel.conversations.get(conversationId).then(
      (detail) => {
        if (stale) return;
        const active = [...live.current].find(([, l]) => l.conversationId === conversationId);
        const loaded = detail.turns.map(fromStored);
        if (active && loaded.at(-1)?.role === 'assistant')
          loaded[loaded.length - 1] = { ...active[1].turn, streamId: active[0] };
        const saved = lastTop.current.has(conversationId)
          ? (lastTop.current.get(conversationId) ?? null)
          : readScroll(conversationId);
        restoreTo.current = saved;
        stick.current = saved === null;
        setScreen({ key: conversationId, turns: loaded, failure: '' });
        setProjectOf((all) => ({ ...all, [conversationId]: detail.projectId }));
        setBrowserOf((all) => ({ ...all, [conversationId]: detail.browser }));
        callbacks.current.onTitle(detail.title);
        callbacks.current.onChoice(detail.choice);
      },
      // Gone (deleted elsewhere) or unreadable: start a new one instead of showing an error page.
      () => !stale && callbacks.current.onConversation(null),
    );
    return () => {
      stale = true;
    };
  }, [conversationId]);

  // A draft from an earlier session comes back the first time its conversation is shown.
  useEffect(() => {
    if (key in drafts) return;
    let stale = false;
    window.orquel.drafts.get(key).then(
      (text) => !stale && setDrafts((d) => (key in d ? d : { ...d, [key]: text ?? '' })),
      () => undefined,
    );
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per conversation key
  }, [key]);
  useEffect(() => {
    const flush = () => flushDrafts.current();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  // Closing the tab stops what it is still writing; the core saves the answer as stopped.
  useEffect(
    () => () => {
      for (const [sid, l] of live.current) {
        void window.orquel.chat.cancel(sid);
        callbacks.current.onActivity(l.provider, null);
      }
    },
    [],
  );

  // Stream output: every live answer is followed; only the one on screen is drawn.
  useEffect(
    () =>
      window.orquel.chat.onEvent((event) => {
        const entry = live.current.get(event.streamId);
        if (!entry) return;
        const { onActivity: report } = callbacks.current;
        const next = { ...entry.turn };
        // A change by the agent (or its end) may add files to review.
        if (
          (event.type === 'tool' &&
            event.step.state === 'done' &&
            event.step.category !== 'read') ||
          event.type === 'done'
        )
          refreshReview.current(entry.conversationId);
        if (event.type === 'text') next.content += event.delta;
        else if (event.type === 'reasoning') next.reasoning += event.delta;
        else if (event.type === 'error') next.error = event.error;
        else if (event.type === 'context') next.context = event.context;
        else if (event.type === 'tool') {
          const others = (next.steps ?? []).filter((st) => st.id !== event.step.id);
          const at = (next.steps ?? []).findIndex((st) => st.id === event.step.id);
          next.steps = at < 0 ? [...others, event.step] : others.toSpliced(at, 0, event.step);
        } else if (event.type === 'done')
          next.state =
            event.stopReason === 'error'
              ? 'error'
              : event.stopReason === 'cancelled'
                ? 'cancelled'
                : event.stopReason === 'max_tokens'
                  ? 'max_tokens'
                  : 'done';
        entry.turn = next;
        if (event.type === 'text' || event.type === 'reasoning')
          report(entry.provider, { state: 'streaming' });
        else if (event.type === 'error')
          report(entry.provider, { state: 'error', error: event.error });
        updateTurns(entry.conversationId, (ts) =>
          ts.map((turn) =>
            turn.role === 'assistant' && turn.streamId === event.streamId
              ? { ...next, streamId: event.type === 'done' ? undefined : event.streamId }
              : turn,
          ),
        );
        if (event.type === 'done') {
          live.current.delete(event.streamId);
          // Read it back: saved ids and versions (for editing) replace what was drawn live.
          const done = entry.conversationId;
          window.orquel.conversations.get(done).then(
            (detail) => {
              if ([...live.current.values()].some((l) => l.conversationId === done)) return;
              setScreen((sc) =>
                sc.key === done ? { ...sc, turns: detail.turns.map(fromStored) } : sc,
              );
            },
            () => undefined,
          );
          // The provider is idle only when none of its answers is still being written.
          const busy = [...live.current.values()].some((l) => l.provider === entry.provider);
          if (event.stopReason !== 'error' && !busy) report(entry.provider, null);
          if (event.stopReason !== 'error' && event.stopReason !== 'cancelled') finish();
          liveChanged();
          callbacks.current.onSaved();
        }
      }),
    [finish],
  );

  useEffect(() => {
    const el = log.current;
    if (!el) return;
    if (restoreTo.current !== null && screen.key === conversationId) {
      el.scrollTop = restoreTo.current;
      restoreTo.current = null;
    } else if (stick.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when what is on screen changes
  }, [screen]);

  // Shown again (another tab was on this panel): back to where the reader was.
  useEffect(() => {
    const el = log.current;
    if (hidden || !el) return;
    const top = lastTop.current.get(key);
    if (top !== undefined && top !== null) el.scrollTop = top;
    else if (stick.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the panel is shown again
  }, [hidden]);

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

  /**
   * Saves `text` as the next message (null: asks again for the last one) and adds an empty answer
   * that fills as it streams. `history` is what stays on screen before the new answer.
   */
  const start = (history: Turn[], text: string | null, editOf: string | null = null) => {
    if (!usable || !account) return;
    const sid = crypto.randomUUID();
    const conversation = key;
    const isNew = conversationId === null;
    const turn: AssistantTurn = {
      role: 'assistant',
      content: '',
      reasoning: '',
      model: usable.name,
      modelId: usable.model,
      provider: account.provider,
      state: 'streaming',
    };
    live.current.set(sid, { conversationId: conversation, provider: account.provider, turn });
    liveChanged();
    onActivity(account.provider, { state: 'waiting' });
    stick.current = true;
    const before = turns;
    // From here the chat is a saved one: it keeps what the switch showed.
    if (isNew) setBrowserOf((all) => ({ ...all, [conversation]: browserOn }));
    setScreen({ key: conversation, turns: [...history, { ...turn, streamId: sid }], failure: '' });
    window.orquel.chat
      .send({
        streamId: sid,
        conversationId: conversation,
        accountId: usable.accountId,
        model: usable.model,
        modelName: usable.name,
        effort: usable.effort,
        text,
        editOf,
        // A new chat's project goes with its first message (it does not exist before).
        ...(isNew && projectOf[conversation] ? { projectId: projectOf[conversation] } : {}),
        ...(isNew && !free ? { browser: browserOn } : {}),
      })
      .then(
        () => {
          // The first message created it: it becomes the open conversation (unless the user
          // already moved on to another one).
          if (isNew && keyRef.current === conversation) {
            created.current = conversation;
            if (text) callbacks.current.onTitle(titleFrom(text));
            callbacks.current.onConversation(conversation);
          }
          callbacks.current.onSaved();
        },
        (error: unknown) => {
          live.current.delete(sid);
          liveChanged();
          const busy = [...live.current.values()].some((l) => l.provider === account.provider);
          if (!busy) callbacks.current.onActivity(account.provider, null);
          updateTurns(
            conversation,
            () => before,
            t(String(error).includes('key-missing') ? 'chat.keyMissing' : 'chat.sendFailed'),
          );
          if (text) keepDraft(conversation, text);
        },
      );
  };

  const retry = () => {
    // Drop the failed answer and ask again with the same history.
    const history = turns.at(-1)?.role === 'assistant' ? turns.slice(0, -1) : turns;
    if (history.at(-1)?.role === 'user' && !streamId) start(history, null);
  };
  const stop = () => {
    if (streamId) void window.orquel.chat.cancel(streamId);
  };
  const startNew = () => {
    if (conversationId === null && !turns.length) return;
    onConversation(null);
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
    else if (command === 'new') startNew();
    else if (command === 'retry') retry();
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
    start([...turns, { role: 'user', content: text }], text);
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
        {/* An empty new conversation shows no title: only the model chip, until the first message. */}
        <h1
          id={`${id}-title`}
          className={title || turns.length ? 'chat-title truncate' : 'visually-hidden'}
        >
          {title ?? t('chat.newConversation')}
        </h1>
        <div className="chat-tools">
          {projects.length > 0 && (
            <label
              className="chat-project"
              title={project && free ? t('chat.project.free') : project?.path}
            >
              <span className="visually-hidden">{t('chat.project.label')}</span>
              <select
                className="field"
                value={project ? project.id : ''}
                onChange={(e) => chooseProject(e.target.value || null)}
              >
                <button type="button">{project ? project.name : t('chat.project.none')}</button>
                <option value="">{t('chat.project.none')}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="button button-small chat-browser"
            aria-pressed={browserOn}
            aria-label={t('chat.browser.name')}
            title={t(browserOn ? 'chat.browser.hintOn' : 'chat.browser.hintOff')}
            onClick={() => gate(toggleBrowser)}
          >
            <span className="chat-browser-dot" aria-hidden="true" />
            <span className="chat-browser-label">{t('chat.browser.label')}</span>
            {/* The rail's sign for the browser, where the word does not fit. */}
            <span className="chat-browser-sign" aria-hidden="true">
              [w]
            </span>
          </button>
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
          {(conversationId !== null || turns.length > 0) && (
            <button type="button" className="button button-small chat-new" onClick={startNew}>
              {t('chat.new')}
            </button>
          )}
          {actions}
        </div>
      </header>

      {/* The field lives behind the log; with messages, a plain lane keeps them easy to read. */}
      <div className="chat-stage">
        {!compact && <ChatField active={!hidden} />}
        <div
          ref={log}
          className={turns.length ? 'chat-log has-turns' : 'chat-log'}
          role="log"
          aria-label={t('chat.messages')}
          tabIndex={0}
          onScroll={(e) => {
            const el = e.currentTarget;
            // A hidden panel has no height: its scroll events say nothing about the reader.
            if (el.clientHeight === 0) return;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            const top = stick.current ? null : el.scrollTop;
            lastTop.current.set(key, top);
            const id = conversationId;
            if (!id) return;
            window.clearTimeout(scrollSave.current);
            scrollSave.current = window.setTimeout(() => writeScroll(id, top), 300);
          }}
        >
          {!turns.length && !loading && !usable && noProviders}
          {!turns.length && !loading && (usable || !noProviders) && (
            <div className="empty chat-empty">
              <Obi state="idle" size={72} />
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
              <UserMessage
                key={i}
                turn={turn}
                busy={streamId !== null || !usable}
                onSwitch={(messageId) => {
                  const id = conversationId;
                  if (!id) return;
                  void window.orquel.conversations
                    .branch(id, messageId)
                    .then(() => window.orquel.conversations.get(id))
                    .then(
                      (detail) =>
                        setScreen((sc) =>
                          sc.key === id ? { ...sc, turns: detail.turns.map(fromStored) } : sc,
                        ),
                      () => undefined,
                    );
                }}
                onEdit={(text) => {
                  if (!turn.id) return;
                  start([...turns.slice(0, i), { role: 'user', content: text }], text, turn.id);
                }}
              />
            ) : (
              <article
                key={i}
                className="turn turn-assistant"
                aria-busy={turn.state === 'streaming'}
              >
                <div className="turn-head">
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
                  {turn.content && turn.state !== 'streaming' && (
                    <CopyButton text={turn.content} label={t('copy.answer')} />
                  )}
                </div>
                {turn.context && turn.context.skills.length > 0 && (
                  <AnswerSkills context={turn.context} />
                )}
                {turn.context?.memory && <AnswerMemory memory={turn.context.memory} />}
                {turn.reasoning && (
                  <details className="reasoning">
                    <summary className="mute">{t('chat.reasoning')}</summary>
                    <p className="turn-text mute">{turn.reasoning}</p>
                  </details>
                )}
                {turn.steps && turn.steps.length > 0 && (
                  <ToolSteps steps={turn.steps} projectName={project?.name ?? null} />
                )}
                {turn.undoable && turn.id && !turn.streamId && <UndoChanges answerId={turn.id} />}
                {turn.content && (
                  <div className="md">
                    <Markdown source={turn.content} onLink={onLink} />
                  </div>
                )}
                {onArtifact && turn.id && turn.state === 'done' && !turn.streamId && (
                  <Artifacts text={turn.content} messageId={turn.id} onOpen={onArtifact} />
                )}
                {turn.state === 'done' && !turn.content && !turn.streamId && (
                  <p className="mute small">{t('chat.emptyAnswer')}</p>
                )}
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
            placeholder={
              usable
                ? t(compact ? 'chat.placeholderShort' : 'chat.placeholder')
                : t('chat.chooseBody')
            }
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
        <div className="composer-status">
          <span className="composer-obi" data-state={obi}>
            <Obi state={obi} size={18} />
            {/* Every label sits in the same cell and only the current one shows, so the slot is as
                wide as the longest and the key hints beside it never move. */}
            <span className="composer-obi-text small">
              {OBI_STATES.map((s) => (
                <span key={s} data-on={s === obi || undefined}>
                  {t(obiStateKey(s))}
                </span>
              ))}
            </span>
          </span>
          {reviewFiles > 0 && conversationId ? (
            <span className="review-bar small">
              <span className="nowrap">{t('review.bar', { count: reviewFiles })}</span>
              <span className="num nowrap" aria-hidden="true">
                <span className="live">+{reviewAdded}</span>{' '}
                <span className="danger">−{reviewRemoved}</span>
              </span>
              <button
                type="button"
                className="button button-small"
                aria-label={t('review.openLabel')}
                onClick={() => setReviewing(true)}
              >
                {t('review.open')}
              </button>
            </span>
          ) : reviewNotice ? (
            <p className="composer-hint live small">{reviewNotice}</p>
          ) : picked && chatOnly === picked ? (
            <p className="composer-hint attention small truncate" title={t('chat.chatOnly')}>
              {t('chat.chatOnly')}
            </p>
          ) : (
            !compact && (
              <p className="composer-hint mute small">
                {t(streamId ? 'chat.keysStreaming' : 'chat.keys')}
              </p>
            )
          )}
        </div>
      </form>
      {conversationId && reviewing && (
        <ReviewDialog
          conversationId={conversationId}
          onClose={() => setReviewing(false)}
          onDone={(outcome) => {
            // Undo of the answers that changed the copy is gone with it: read which still can.
            window.orquel.conversations.get(conversationId).then(
              (detail) => {
                const can = new Set(detail.turns.filter((d) => d.undoable).map((d) => d.id));
                updateTurns(conversationId, (ts) =>
                  ts.map((x) =>
                    x.role === 'assistant' && x.undoable && x.id && !can.has(x.id)
                      ? { ...x, undoable: false }
                      : x,
                  ),
                );
              },
              () => {},
            );
            setReview({
              key: conversationId,
              status: null,
              notice:
                'applied' in outcome
                  ? t('review.applied', { count: outcome.applied })
                  : t('review.discarded'),
            });
          }}
        />
      )}
    </section>
  );
}

/**
 * One of your messages: "edit" sends a new version beside it (the old one stays), and ‹ n/m ›
 * moves between the versions of a message that was edited.
 */
function UserMessage({
  turn,
  busy,
  onSwitch,
  onEdit,
}: {
  turn: UserTurn;
  /** An answer is being written (or no model): no new version now. */
  busy: boolean;
  onSwitch: (messageId: string) => void;
  onEdit: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing !== null) box.current?.focus();
  }, [editing !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const versions = turn.branches ?? [];
  const at = turn.id ? versions.indexOf(turn.id) : -1;
  const submit = () => {
    const text = editing?.trim();
    if (!text || busy) return;
    setEditing(null);
    onEdit(text);
  };
  return (
    <article className="turn turn-user">
      <div className="turn-head">
        <p className="turn-who mute">{t('chat.you')}</p>
        {versions.length > 1 && at >= 0 && (
          <span className="branch-nav">
            <button
              type="button"
              className="branch-step"
              aria-label={t('chat.prevVersion')}
              disabled={at === 0 || busy}
              onClick={() => onSwitch(versions[at - 1] ?? '')}
            >
              ‹
            </button>
            <span aria-label={t('chat.version', { n: at + 1, count: versions.length })}>
              {at + 1}/{versions.length}
            </span>
            <button
              type="button"
              className="branch-step"
              aria-label={t('chat.nextVersion')}
              disabled={at === versions.length - 1 || busy}
              onClick={() => onSwitch(versions[at + 1] ?? '')}
            >
              ›
            </button>
          </span>
        )}
        {turn.id && editing === null && (
          <button
            type="button"
            className="turn-action"
            disabled={busy}
            aria-label={t('chat.editLabel')}
            onClick={() => setEditing(turn.content)}
          >
            {t('chat.edit')}
          </button>
        )}
      </div>
      {editing === null ? (
        <p className="turn-text">{turn.content}</p>
      ) : (
        <form
          className="turn-edit"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={box}
            className="field turn-edit-input"
            aria-label={t('chat.editLabel')}
            maxLength={200_000}
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(null);
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="turn-edit-actions">
            <p className="mute small">{t('chat.editHint')}</p>
            <button type="button" className="button button-small" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="button button-small button-primary"
              disabled={busy || !editing.trim()}
            >
              {t('chat.editSend')}
            </button>
          </div>
        </form>
      )}
    </article>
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
  const capped = error.kind === 'cap' || error.kind === 'cap_other';
  // Retrying cannot help a bad key, an empty account, a missing model or a reached cap.
  const retryHelps = !keyIssue && !capped && error.kind !== 'credit' && error.kind !== 'not_found';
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
        {(error.kind === 'not_found' || busy || error.kind === 'cap_other') &&
          button(t('chat.pickModel'), () => onAction('pickModel'))}
        {capped && button(t('chat.openUsage'), () => onAction('usage'))}
      </div>
    </div>
  );
}

/** What the model did in the project, one line per call; a call waiting for a yes shows its card. */
/** Puts back every file one answer changed, after a confirmation (later edits would be lost). */
function UndoChanges({ answerId }: { answerId: string }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<UndoResult | null>(null);
  return (
    <div className="undo-changes">
      {done ? (
        <p role="status" className="mute small">
          {t('undo.done', { count: done.restored + done.removed })}
        </p>
      ) : (
        <button type="button" className="button button-small" onClick={() => setAsking(true)}>
          {t('undo.button')}
        </button>
      )}
      <ConfirmDialog
        open={asking}
        title={t('undo.title')}
        confirmLabel={t('undo.confirm')}
        onConfirm={() =>
          window.orquel.runs.undo(answerId).then((result) => {
            setDone(result);
            setAsking(false);
          })
        }
        onClose={() => setAsking(false)}
      >
        <p className="mute">{t('undo.body')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** Why a call failed or was refused: in words where known, else a failure's bare code. */
const whyStep = (step: ToolStep, t: TFunction) => {
  if (!step.error || (step.state !== 'failed' && step.state !== 'refused')) return '';
  const why = t(`tool.error.${step.error}`, {
    defaultValue: step.state === 'failed' ? step.error : '',
  });
  return why ? ` · ${why}` : '';
};

const shownPath = (step: ToolStep) =>
  visibleText(step.command ?? step.path) || (step.tool === 'read_page' ? '' : '.');

/** Which skills reached this answer and why (applied, replaced by a more specific one, text only). */
function AnswerSkills({ context }: { context: AnswerContext }) {
  const { t } = useTranslation();
  const used = context.skills.filter((s) => s.state === 'applied' || s.state === 'text-only');
  return (
    <details className="reasoning answer-skills">
      <summary className="mute">
        {t('skills.inChat.summary', {
          count: used.length,
          names: used.map((s) => s.name).join(', '),
        })}
      </summary>
      <ul className="answer-skill-list">
        {context.skills.map((s) => (
          <li key={s.id} className={used.includes(s) ? undefined : 'mute'}>
            <span>{s.name}</span>
            <span className="mute">
              {' · '}
              {t(`skills.scope.${s.scope}`)} · {t(`skills.inChat.${s.state}`, { by: s.by ?? '' })}
            </span>
          </li>
        ))}
      </ul>
      {context.system === 'prompt' && <p className="mute small">{t('skills.inChat.inPrompt')}</p>}
    </details>
  );
}

/** The memory as it reached this answer: the facts sent then, or that this provider never gets it. */
function AnswerMemory({ memory }: { memory: NonNullable<AnswerContext['memory']> }) {
  const { t } = useTranslation();
  if (memory.state === 'excluded')
    return <p className="mute small answer-memory">{t('memory.inChat.excluded')}</p>;
  return (
    <details className="reasoning answer-skills answer-memory">
      <summary className="mute">
        {t('memory.inChat.summary', { count: memory.facts.length })}
      </summary>
      <ul className="answer-skill-list">
        {memory.facts.map((fact, i) => (
          <li key={i}>{fact}</li>
        ))}
      </ul>
    </details>
  );
}

/** One button per HTML or Markdown block of a finished answer; each opens in a tab of its own. */
function Artifacts({
  text,
  messageId,
  onOpen,
}: {
  text: string;
  messageId: string;
  onOpen: (ref: ArtifactRef) => void;
}) {
  const { t } = useTranslation();
  const found = findArtifacts(text);
  if (!found.length) return null;
  return (
    <ul className="answer-artifacts" aria-label={t('artifact.listLabel')}>
      {found.map((a, index) => {
        const name = a.title || t(`artifact.kind.${a.kind}`, { n: index + 1 });
        return (
          <li key={index}>
            <button
              type="button"
              className="button button-small artifact-open"
              aria-label={t('artifact.openLabel', { name })}
              title={name}
              onClick={() => onOpen({ messageId, index })}
            >
              <span aria-hidden="true">▸ </span>
              <span className="truncate">{name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ToolSteps({ steps, projectName }: { steps: ToolStep[]; projectName: string | null }) {
  const { t } = useTranslation();
  const GLYPH = { asking: '?', running: '▸', done: '✓', refused: '×', failed: '!' } as const;
  return (
    <ol className="tool-steps" aria-label={t('tool.title')}>
      {steps.map((step) => (
        <li key={step.id} className="tool-step" data-state={step.state}>
          <span aria-hidden="true" className="tool-glyph">
            {GLYPH[step.state]}
          </span>
          <span className="tool-what">{t(`tool.name.${step.tool}`)}</span>
          {/* "." is the project's root; read_page names nothing (it reads the chat's tab). */}
          <span className="tool-path truncate" title={shownPath(step)}>
            {shownPath(step)}
          </span>
          <span className="tool-state">
            {t(`tool.state.${step.state}`)}
            {whyStep(step, t)}
            {step.exitCode !== null && step.exitCode !== 0
              ? ` · ${t('tool.exitCode', { code: step.exitCode })}`
              : ''}
          </span>
          {step.output !== null && (
            <details className="tool-output">
              <summary className="mute small">{t('tool.output')}</summary>
              <pre tabIndex={0} aria-label={t('tool.output')}>
                {step.output || t('tool.noOutput')}
              </pre>
            </details>
          )}
          {step.state === 'asking' && step.approvalId && (
            <ApprovalCard
              approvalId={step.approvalId}
              action={step.tool}
              path={step.command ?? step.path}
              category={step.category}
              canAlways={step.canAlways}
              rule={step.rule}
              preview={step.preview}
              projectName={projectName}
            />
          )}
        </li>
      ))}
    </ol>
  );
}
