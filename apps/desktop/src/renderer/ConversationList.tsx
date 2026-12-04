import type {
  ConversationList as ListResult,
  ConversationSummary,
  ConversationView,
  ProviderId,
} from '@orquel/ipc-contract';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { formatShort } from './format';
import { arrowFocus } from './keyboard';
import { PROVIDERS } from './providers';

const PAGE = 200;

type Props = {
  openId: string | null;
  /** Conversations with an answer being written right now. */
  live: ReadonlySet<string>;
  /** Changes whenever something was saved, so the list reloads. */
  version: number;
  /** Each change focuses the search box (ctrl shift f). */
  searchRequest: number;
  /** Ctrl click or middle click opens it in a new tab. */
  onOpen: (id: string, inNewTab?: boolean) => void;
  /** The open conversation went to the trash or was deleted. */
  onGone: (id: string) => void;
  onTitle: (id: string, title: string) => void;
  /** Whether any conversation exists, in any view: an empty list is not drawn at all. */
  onAny: (any: boolean) => void;
};

/**
 * The contextual list: search, provider filter, pinned and recent conversations, and the archive and
 * trash views. Each row has an actions menu (⋯, right click, or shift f10 / the menu key).
 */
export function ConversationList({
  openId,
  live,
  version,
  searchRequest,
  onOpen,
  onGone,
  onTitle,
  onAny,
}: Props) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [view, setView] = useState<ConversationView>('active');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [provider, setProvider] = useState<ProviderId | null>(null);
  const [result, setResult] = useState<ListResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<ConversationSummary | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ConversationSummary | null>(null);
  const [now, setNow] = useState(() => new Date());
  const search = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** The row whose menu is open: focus goes back to it when the menu closes. */
  const menuSource = useRef<string | null>(null);
  const reportAny = useRef(onAny);
  useEffect(() => {
    reportAny.current = onAny;
  });

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 150);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let current = true;
    window.orquel.conversations.list({ view, query: debounced, limit }).then(
      (r) => {
        if (!current) return;
        setResult(r);
        setFailed(false);
        reportAny.current(r.counts.active + r.counts.archived + r.counts.trash > 0);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [view, debounced, limit, version]);

  // Relative times ("12 min") stay true while the window is open.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (searchRequest) search.current?.focus();
  }, [searchRequest]);

  const items = result?.items ?? [];
  // Filter chips only for providers that answered in this view; one provider needs no filter.
  const present = PROVIDERS.filter((p) => items.some((c) => c.provider === p.id));
  const shown = provider ? items.filter((c) => c.provider === provider) : items;
  const pinned = view === 'active' ? shown.filter((c) => c.pinned) : [];
  const rest = view === 'active' ? shown.filter((c) => !c.pinned) : shown;
  const counts = result?.counts ?? { active: 0, archived: 0, trash: 0 };

  const reload = () =>
    window.orquel.conversations.list({ view, query: debounced, limit }).then(
      (r) => {
        setResult(r);
        setFailed(false);
        reportAny.current(r.counts.active + r.counts.archived + r.counts.trash > 0);
      },
      () => setFailed(true),
    );
  /** Runs an action, then reloads; `gone` tells the app the conversation left the open views. */
  const act = (run: () => Promise<void>, gone?: string) => {
    void run().then(
      () => {
        if (gone) onGone(gone);
        return reload();
      },
      () => setFailed(true),
    );
  };
  const focusRow = (conversationId: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`.conv-item[data-id="${conversationId}"]`)?.focus(),
    );

  const openMenu = (c: ConversationSummary, source: HTMLElement) => {
    menuSource.current = c.id;
    // The items must exist before the menu opens, so the first one can take the focus.
    flushSync(() => setMenuFor(c));
    const el = menu.current;
    if (!el) return;
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover({ source });
    // Keyboard and pointer both land on the first item, so the arrow keys work at once.
    el.querySelector<HTMLButtonElement>('button')?.focus();
  };
  const onRowKey = (e: KeyboardEvent<HTMLElement>, c: ConversationSummary) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      openMenu(c, e.currentTarget);
    } else if (e.key === 'F2' && view !== 'trash') {
      e.preventDefault();
      setRenaming(c.id);
    } else if (e.key === 'Delete' && view !== 'trash') {
      e.preventDefault();
      act(() => window.orquel.conversations.trash(c.id), c.id);
    }
  };
  const onContext = (e: MouseEvent<HTMLElement>, c: ConversationSummary) => {
    e.preventDefault();
    openMenu(c, e.currentTarget);
  };

  const close = () => menu.current?.hidePopover();
  type MenuAction =
    | 'rename'
    | 'pin'
    | 'unpin'
    | 'archive'
    | 'unarchive'
    | 'trash'
    | 'restore'
    | 'delete'
    | 'exportMarkdown'
    | 'exportHtml'
    | 'exportJson';
  const menuActions: MenuAction[] = !menuFor
    ? []
    : view === 'trash'
      ? ['restore', 'delete']
      : [
          'rename',
          ...(view === 'active' ? [menuFor.pinned ? ('unpin' as const) : ('pin' as const)] : []),
          menuFor.archived ? 'unarchive' : 'archive',
          'exportMarkdown',
          'exportHtml',
          'exportJson',
          'trash',
        ];
  const runMenu = (action: MenuAction, c: ConversationSummary) => {
    const api = window.orquel.conversations;
    if (action === 'rename') setRenaming(c.id);
    else if (action === 'delete') setConfirmDelete(c);
    else if (action === 'trash') act(() => api.trash(c.id), c.id);
    else if (action === 'restore') act(() => api.restore(c.id));
    else if (action === 'exportMarkdown' || action === 'exportHtml' || action === 'exportJson') {
      const format = (
        { exportMarkdown: 'markdown', exportHtml: 'html', exportJson: 'json' } as const
      )[action];
      void api.export(c.id, format).catch(() => setFailed(true));
    } else if (action === 'pin' || action === 'unpin')
      act(() => api.update({ id: c.id, pinned: action === 'pin' }));
    else act(() => api.update({ id: c.id, archived: action === 'archive' }));
  };

  const row = (c: ConversationSummary) => (
    <li key={c.id} className="conv-row">
      {renaming === c.id ? (
        <RenameField
          conversation={c}
          onDone={(title) => {
            setRenaming(null);
            focusRow(c.id);
            if (title && title !== c.title)
              act(async () => {
                await window.orquel.conversations.update({ id: c.id, title });
                onTitle(c.id, title);
              });
          }}
        />
      ) : (
        <button
          type="button"
          className="list-item conv-item"
          data-id={c.id}
          aria-current={c.id === openId ? 'page' : undefined}
          onClick={(e) => onOpen(c.id, e.ctrlKey)}
          onAuxClick={(e) => e.button === 1 && onOpen(c.id, true)}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onKeyDown={(e) => onRowKey(e, c)}
          onContextMenu={(e) => onContext(e, c)}
        >
          <span className="conv-title truncate">{c.title}</span>
          {/* The time (or the writing dot) at rest; the actions button covers it on hover or focus. */}
          <span className="conv-meta small" aria-hidden="true">
            {live.has(c.id) ? (
              <span className="live dot-streaming">●</span>
            ) : (
              formatShort(c.trashedAt ?? c.updatedAt, i18n.language, t, now)
            )}
          </span>
          {c.snippet && <span className="conv-snippet mute small">{c.snippet}</span>}
        </button>
      )}
      {renaming !== c.id && (
        <button
          type="button"
          className="conv-more"
          aria-label={t('conversations.actionsFor', { title: c.title })}
          aria-haspopup="menu"
          aria-expanded={menuFor?.id === c.id}
          onClick={(e) => openMenu(c, e.currentTarget)}
        >
          ⋯
        </button>
      )}
    </li>
  );

  const group = (label: string, list: ConversationSummary[]): ReactNode =>
    list.length > 0 && (
      <section className="conv-group" aria-labelledby={`${id}-${label}`}>
        <h2 id={`${id}-${label}`} className="conv-group-title">
          {label}
        </h2>
        <ul className="conv-items">{list.map(row)}</ul>
      </section>
    );

  const empty = result && shown.length === 0;
  return (
    <aside className="context-list conv-list" aria-label={t('conversations.listLabel')}>
      {view !== 'active' && (
        <button type="button" className="conv-back" onClick={() => setView('active')}>
          <span aria-hidden="true">← </span>
          {t('conversations.back')}
        </button>
      )}
      <div className="conv-search">
        <label htmlFor={`${id}-search`} className="visually-hidden">
          {t('conversations.search')}
        </label>
        <input
          ref={search}
          id={`${id}-search`}
          type="search"
          className="field"
          placeholder={t(`conversations.searchIn.${view}`)}
          maxLength={200}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(PAGE);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault();
              setQuery('');
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.currentTarget
                .closest('.conv-list')
                ?.querySelector<HTMLButtonElement>('.conv-item')
                ?.focus();
            }
          }}
        />
      </div>
      {present.length > 1 && (
        <div className="conv-filters" role="group" aria-label={t('conversations.filterLabel')}>
          {[null, ...present.map((p) => p.id)].map((p) => (
            <button
              key={p ?? 'all'}
              type="button"
              className="filter-chip"
              aria-pressed={provider === p}
              onClick={() => setProvider(p)}
            >
              {p ? (PROVIDERS.find((x) => x.id === p)?.name ?? p) : t('conversations.all')}
            </button>
          ))}
        </div>
      )}

      <div className="conv-scroll" onKeyDown={(e) => arrowFocus(e, '.conv-item')}>
        {failed && (
          <p className="conv-note danger" role="alert">
            {t('conversations.failed')}
          </p>
        )}
        {view === 'trash' && !empty && (
          <p className="conv-note mute small">{t('conversations.trashNote')}</p>
        )}
        {group(t('conversations.pinned'), pinned)}
        {group(t(`conversations.group.${view}`), rest)}
        {empty && (
          <p className="conv-note mute">
            {query ? t('conversations.noMatch') : t(`conversations.empty.${view}`)}
          </p>
        )}
        {result && result.total > result.items.length && !provider && (
          <button
            type="button"
            className="conv-more-rows"
            onClick={() => setLimit((l) => l + PAGE)}
          >
            {t('conversations.showMore', { count: result.total - result.items.length })}
          </button>
        )}
      </div>

      {view === 'active' && (counts.archived > 0 || counts.trash > 0) && (
        <nav className="conv-views" aria-label={t('conversations.viewsLabel')}>
          {(['archived', 'trash'] as const)
            .filter((v) => counts[v] > 0)
            .map((v) => (
              <button
                key={v}
                type="button"
                className="conv-view"
                onClick={() => {
                  setView(v);
                  setProvider(null);
                  setLimit(PAGE);
                }}
              >
                {t(`conversations.view.${v}`, { count: counts[v] })}
              </button>
            ))}
        </nav>
      )}

      <div
        ref={menu}
        popover="auto"
        className="menu"
        onToggle={(e) => {
          if (e.newState !== 'closed') return;
          setMenuFor(null);
          // Esc, Tab or a click elsewhere: never leave the focus inside the hidden menu.
          if (menuSource.current && menu.current?.contains(document.activeElement))
            focusRow(menuSource.current);
        }}
      >
        <div
          // Electron 45's Chromium reports focusgroup but does not give menus its roles and keys yet,
          // so both are set here (the documented fallback), for the one engine the app runs on.
          role="menu"
          aria-label={menuFor ? t('conversations.actionsFor', { title: menuFor.title }) : undefined}
          onKeyDown={(e) => {
            arrowFocus(e);
            if (e.key === 'Tab') close();
          }}
        >
          {menuActions.map((action) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              className={action === 'delete' ? 'menu-item danger' : 'menu-item'}
              onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
              onClick={() => {
                const target = menuFor;
                close();
                if (target) runMenu(action, target);
              }}
            >
              {t(`conversations.menu.${action}`)}
            </button>
          ))}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={t('conversations.deleteTitle')}
        confirmLabel={t('conversations.deleteForever')}
        onConfirm={async () => {
          if (!confirmDelete) return;
          await window.orquel.conversations.delete(confirmDelete.id);
          onGone(confirmDelete.id);
          setConfirmDelete(null);
          await reload();
        }}
        onClose={() => setConfirmDelete(null)}
      >
        <p>{t('conversations.deleteBody', { title: confirmDelete?.title ?? '' })}</p>
      </ConfirmDialog>
    </aside>
  );
}

/** Inline rename: Enter or leaving the field saves, Esc cancels. */
function RenameField({
  conversation,
  onDone,
}: {
  conversation: ConversationSummary;
  onDone: (title: string | null) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(conversation.title);
  const done = useRef(false);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      autoFocus
      className="field conv-rename"
      aria-label={t('conversations.renameLabel')}
      maxLength={200}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(value.trim() || null);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={() => finish(value.trim() || null)}
    />
  );
}
