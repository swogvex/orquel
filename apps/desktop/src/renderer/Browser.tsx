import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  BrowserDownload,
  BrowserProfile,
  BrowserState,
  BrowserTab,
  Project,
} from '@orquel/ipc-contract';
import { formatBytes } from './format';
import { useLocked } from './AppLock';
import { tabStripKeys } from './keyboard';

const PROFILE_KEY = 'orquel.browserProfile';
const isProfile = (v: unknown): v is BrowserProfile =>
  typeof v === 'string' && /^(personal|agent|project:[0-9a-f-]{36})$/.test(v);

/** Browser state from main plus what this window chooses: the profile on screen and its tab. */
export function useBrowser() {
  const [state, setState] = useState<BrowserState>({ tabs: [], downloads: [] });
  const [profile, setProfileState] = useState<BrowserProfile>(() => {
    const saved = localStorage.getItem(PROFILE_KEY);
    return isProfile(saved) ? saved : 'personal';
  });
  const [chosen, setChosen] = useState<Partial<Record<BrowserProfile, number>>>({});
  const known = useRef(new Set<number>());

  useEffect(() => {
    let live = true;
    window.orquel.browser.state().then(
      (s) => {
        if (live) setState(s);
      },
      () => undefined,
    );
    const off = window.orquel.browser.onState(setState);
    return () => {
      live = false;
      off();
    };
  }, []);

  // A tab that appears (the + button, or a link that opens a window) comes to the front.
  useEffect(() => {
    const fresh = state.tabs.filter((tab) => !known.current.has(tab.id));
    known.current = new Set(state.tabs.map((tab) => tab.id));
    const last = fresh.at(-1);
    if (last) setChosen((c) => ({ ...c, [last.profile]: last.id }));
  }, [state.tabs]);

  const tabs = useMemo(
    () => state.tabs.filter((tab) => tab.profile === profile),
    [state.tabs, profile],
  );
  // The chosen tab, or once it closed the last one of the profile.
  const active = tabs.find((tab) => tab.id === chosen[profile]) ?? tabs.at(-1) ?? null;

  const setProfile = (p: BrowserProfile) => {
    setProfileState(p);
    try {
      localStorage.setItem(PROFILE_KEY, p);
    } catch {
      // only not remembered across restarts
    }
  };
  const select = (id: number) => setChosen((c) => ({ ...c, [profile]: id }));
  const [full, setFull] = useState(false);
  /** The new tab's id (on `url`, or empty), or null when the profile is full or it failed. */
  const open = (url?: string) =>
    window.orquel.browser.run({ type: 'open', profile }).then(
      (id) => {
        setFull(id === null);
        if (id !== null && url)
          void window.orquel.browser.run({ type: 'navigate', tab: id, input: url });
        return id;
      },
      () => {
        setFull(true);
        return null;
      },
    );
  const close = (id: number) => {
    // The neighbour on the right takes its place, as in other browsers (or the one on the left).
    const i = tabs.findIndex((tab) => tab.id === id);
    const next = tabs[i + 1] ?? tabs[i - 1];
    if (next && active?.id === id) select(next.id);
    setFull(false);
    void window.orquel.browser.run({ type: 'close', tab: id });
  };
  const cycle = (step: number) => {
    if (!active || tabs.length < 2) return;
    const i = tabs.indexOf(active);
    const next = tabs[(i + step + tabs.length) % tabs.length];
    if (next) select(next.id);
  };
  return {
    state,
    profile,
    setProfile,
    tabs,
    active,
    select,
    open,
    close,
    cycle,
    full,
  };
}
export type BrowserModel = ReturnType<typeof useBrowser>;

/** The title a tab shows: the page title, else its host, else "new tab". */
function tabTitle(tab: BrowserTab, untitled: string): string {
  if (tab.title) return tab.title;
  if (!tab.url) return untitled;
  try {
    return new URL(tab.url).host;
  } catch {
    return tab.url;
  }
}

/** The profile's tabs in the title bar, built like the conversation tabs (same look and keys). */
export function BrowserTabs({ model }: { model: BrowserModel }) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const { tabs, active } = model;

  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.closest('.tab')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active?.id, tabs.length]);

  return (
    <div className="tabs">
      <div
        ref={strip}
        className="tab-strip"
        role="tablist"
        aria-label={t('browser.tabs')}
        onKeyDown={(e) => tabStripKeys(e, (id) => model.close(Number(id)))}
      >
        {tabs.map((tab) => {
          const selected = tab.id === active?.id;
          const title = tabTitle(tab, t('browser.untitled'));
          return (
            <div
              key={tab.id}
              role="presentation"
              className="tab"
              data-selected={selected || undefined}
            >
              <button
                type="button"
                role="tab"
                className="tab-button"
                data-tab={tab.id}
                aria-selected={selected}
                aria-controls="browser-page"
                tabIndex={selected ? 0 : -1}
                title={[title, tab.url, tab.agent && t('browser.agent.tabHint')]
                  .filter(Boolean)
                  .join('\n')}
                aria-description={t('tabs.keys')}
                onClick={() => model.select(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) model.close(tab.id);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
              >
                <span
                  aria-hidden="true"
                  className={tab.loading ? 'tab-dot live dot-streaming' : 'tab-dot'}
                >
                  {tab.loading || selected ? '●' : '○'}
                </span>
                {tab.agent && (
                  <span className="tab-agent" aria-hidden="true">
                    {t('browser.agent.open')}
                  </span>
                )}
                <span className="truncate">{title}</span>
                {tab.loading && <span className="visually-hidden">{t('browser.loading')}</span>}
              </button>
              <span
                aria-hidden="true"
                className="tab-close"
                title={t('tabs.closeHint')}
                onClick={() => model.close(tab.id)}
              >
                ×
              </span>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="tab-new"
        aria-label={t('browser.newTab')}
        title={t('browser.newTabHint')}
        onClick={() => void model.open()}
      >
        +
      </button>
    </div>
  );
}

const profileName = (p: BrowserProfile, projects: readonly Project[], t: TFunction) => {
  if (p === 'personal') return t('browser.profiles.personal');
  if (p === 'agent') return t('browser.profiles.agent');
  const project = projects.find((x) => `project:${x.id}` === p);
  return project
    ? t('browser.profiles.project', { name: project.name })
    : t('browser.profiles.gone');
};

/** True while a modal dialog or a popover of the app is open: the native page would cover it. */
const overlayOpen = () => document.querySelector('dialog[open], :popover-open') !== null;

/**
 * The browser section: toolbar, the area where main places the tab's page (a native view over this
 * window), the states drawn by the app when there is no page to show, and the downloads column.
 */
export function BrowserPage({
  model,
  onOpenChat,
}: {
  model: BrowserModel;
  onOpenChat: (conversationId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { active, profile, state } = model;
  const slot = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [overlay, setOverlay] = useState(overlayOpen);
  // What is being typed in the address bar, for the tab it was typed in (switching tabs drops it).
  const [typed, setTyped] = useState<{ tab: number; text: string } | null>(null);
  // -1: typed with no tab open yet (right after Ctrl T in an empty profile).
  const here = active?.id ?? -1;
  const draft = typed && typed.tab === here ? typed.text : null;
  const setDraft = (text: string | null) => setTyped(text === null ? null : { tab: here, text });
  // Ctrl T: the tab whose address bar holds what is typed until the new tab arrives.
  const carry = useRef<number | null>(null);
  const opening = useRef<Promise<number | null> | null>(null);
  // One side column at a time: the downloads, or what the agent of the tab on screen did.
  const [side, setSide] = useState<'downloads' | 'agent' | null>(null);
  const seenDownloads = useRef(state.downloads.length);
  const agent = active?.agent ?? null;

  useEffect(() => {
    window.orquel.projects.list().then(setProjects, () => undefined);
  }, []);

  // A new download opens the column, so the user sees it is waiting.
  useEffect(() => {
    if (state.downloads.length > seenDownloads.current) setSide('downloads');
    seenDownloads.current = state.downloads.length;
  }, [state.downloads.length]);

  // On a tab change: an agent's tab opens its column where there is room beside the page, and the
  // column closes on a tab without an agent.
  const tabKey = `${active?.id ?? ''}:${agent ? 1 : 0}`;
  const [seenTab, setSeenTab] = useState(tabKey);
  if (seenTab !== tabKey) {
    setSeenTab(tabKey);
    if (agent && window.innerWidth >= 1100) setSide('agent');
    else if (!agent && side === 'agent') setSide(null);
  }

  // Dialogs and popovers of the app hide the page while they are open.
  useEffect(() => {
    const check = () => setOverlay(overlayOpen());
    document.addEventListener('toggle', check, true);
    document.addEventListener('close', check, true);
    return () => {
      document.removeEventListener('toggle', check, true);
      document.removeEventListener('close', check, true);
    };
  }, []);

  // The page is a native view drawn over the window: the lock screen must hide it too.
  const locked = useLocked(false);
  const pageVisible = !!active?.url && !active.error && !active.crashed && !overlay && !locked;
  const place = useCallback(() => {
    const el = slot.current;
    if (!el || !pageVisible || !active) return void window.orquel.browser.show(null);
    const r = el.getBoundingClientRect();
    void window.orquel.browser.show({
      tab: active.id,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    });
  }, [pageVisible, active]);

  useEffect(() => {
    place();
    const el = slot.current;
    const observer = new ResizeObserver(place);
    if (el) observer.observe(el);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [place]);
  // Leaving the section hides every page.
  useEffect(() => () => void window.orquel.browser.show(null), []);

  // A new tab puts the cursor in the address bar.
  // Before the next keystroke can land: a plain effect let one in, keyed to the new tab, and dropped it.
  useLayoutEffect(() => {
    if (active && !active.url) {
      const from = carry.current;
      carry.current = null;
      setTyped((t) => (t && t.tab === from ? { tab: active.id, text: t.text } : null));
      address.current?.focus();
    }
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- on tab change only

  // Browser keys while the app (not the page) has the focus; pages hand theirs over through main.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        // Typing starts at once; the new tab takes it over when it arrives.
        carry.current = here;
        address.current?.focus();
        address.current?.select();
        opening.current = model.open();
      } else if (key === 'w' && !e.shiftKey && active) {
        e.preventDefault();
        model.close(active.id);
      } else if (key === 'l' && !e.shiftKey) {
        e.preventDefault();
        address.current?.focus();
        address.current?.select();
      } else if (key === 'tab') {
        e.preventDefault();
        model.cycle(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const run = (type: 'back' | 'forward' | 'reload' | 'stop') =>
    active && void window.orquel.browser.run({ type, tab: active.id });
  const insecure = active?.url?.startsWith('http://') ?? false;
  const waiting = state.downloads.filter((d) => d.state === 'quarantined').length;
  const profiles: BrowserProfile[] = [
    'personal',
    'agent',
    ...projects.map((p) => `project:${p.id}` as BrowserProfile),
  ];
  // A profile whose project was removed still shows while it has tabs.
  for (const tab of state.tabs) if (!profiles.includes(tab.profile)) profiles.push(tab.profile);

  return (
    <div className="browser">
      <div className="browser-bar">
        <div className="browser-nav">
          <button
            type="button"
            className="browser-icon"
            aria-label={t('browser.back')}
            title={t('browser.back')}
            disabled={!active?.canGoBack}
            onClick={() => run('back')}
          >
            ←
          </button>
          <button
            type="button"
            className="browser-icon"
            aria-label={t('browser.forward')}
            title={t('browser.forward')}
            disabled={!active?.canGoForward}
            onClick={() => run('forward')}
          >
            →
          </button>
          {active?.loading ? (
            <button
              type="button"
              className="browser-icon"
              aria-label={t('browser.stop')}
              title={t('browser.stop')}
              onClick={() => run('stop')}
            >
              ×
            </button>
          ) : (
            <button
              type="button"
              className="browser-icon"
              aria-label={t('browser.reload')}
              title={t('browser.reload')}
              disabled={!active?.url}
              onClick={() => run('reload')}
            >
              ⟳
            </button>
          )}
        </div>
        <form
          className="browser-address"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const input = (draft ?? '').trim();
            if (!input) return;
            // Enter before the Ctrl T tab arrived: the address is for that tab, not this one. With
            // no tab at all, it opens one.
            const next = carry.current !== null ? opening.current : active ? null : model.open();
            setDraft(null);
            carry.current = null;
            void (next ?? Promise.resolve<number | null>(here)).then((tab) => {
              if (tab !== null) void window.orquel.browser.run({ type: 'navigate', tab, input });
            });
          }}
        >
          {insecure && (
            <span className="browser-insecure" title={t('browser.notSecureHint')}>
              {t('browser.notSecure')}
            </span>
          )}
          <input
            ref={address}
            className="field field-bare"
            aria-label={t('browser.address')}
            title={t('browser.addressHint')}
            placeholder={t('browser.address')}
            spellCheck={false}
            autoComplete="off"
            value={draft ?? active?.url ?? ''}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && draft !== null) {
                // Esc gives back the page's address, then hands the focus to the page.
                e.preventDefault();
                setDraft(null);
                requestAnimationFrame(() => address.current?.select());
              } else if (e.key === 'Escape' && active?.url) {
                void window.orquel.browser.run({ type: 'focus', tab: active.id });
              }
            }}
          />
          {pageVisible && (
            <span className="browser-blocked" title={t('browser.blockedHint')}>
              {t('browser.blocked', { count: active?.blocked ?? 0 })}
            </span>
          )}
        </form>
        {agent && (
          <button
            type="button"
            className="button button-small browser-side-toggle"
            aria-pressed={side === 'agent'}
            aria-controls={side === 'agent' ? 'browser-agent' : undefined}
            title={t('browser.agent.openHint')}
            onClick={() => setSide((s) => (s === 'agent' ? null : 'agent'))}
          >
            <span
              aria-hidden="true"
              className={agent.controlled ? 'tab-dot' : 'tab-dot live dot-streaming'}
            >
              ●
            </span>
            {t('browser.agent.open')}
          </button>
        )}
        <button
          type="button"
          className="button button-small browser-side-toggle"
          aria-pressed={side === 'downloads'}
          aria-controls={side === 'downloads' ? 'browser-downloads' : undefined}
          title={t('browser.downloads.openHint')}
          onClick={() => setSide((s) => (s === 'downloads' ? null : 'downloads'))}
        >
          {t('browser.downloads.open')}
          {waiting > 0 && (
            <>
              <span className="browser-count" aria-hidden="true">
                · {waiting}
              </span>
              <span className="visually-hidden">
                {t('browser.downloads.count', { count: waiting })}
              </span>
            </>
          )}
        </button>
        <label className="browser-profile" title={t('browser.profileHint')}>
          <span className="field-label">{t('browser.profile')}</span>
          <select
            className="field"
            value={profile}
            onChange={(e) => {
              const p = e.target.value;
              if (isProfile(p)) model.setProfile(p);
            }}
          >
            <button type="button">{profileName(profile, projects, t)}</button>
            {profiles.map((p) => (
              <option key={p} value={p}>
                {profileName(p, projects, t)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="browser-body">
        <div ref={slot} id="browser-page" className="browser-slot" aria-live="polite">
          {!pageVisible && (
            <SlotState
              model={model}
              title={profileName(profile, projects, t)}
              projectName={projects.find((p) => `project:${p.id}` === profile)?.name ?? ''}
              overlay={overlay}
            />
          )}
        </div>
        {side === 'downloads' && (
          <Downloads
            downloads={state.downloads}
            current={profile}
            name={(p) => profileName(p, projects, t)}
            lang={i18n.language}
            onClose={() => setSide(null)}
          />
        )}
        {side === 'agent' && active && agent && (
          <AgentPanel
            tab={active.id}
            agent={agent}
            onOpenChat={() => onOpenChat(agent.conversationId)}
            onClose={() => setSide(null)}
          />
        )}
      </div>
    </div>
  );
}

/** What the page area shows when no web page is on screen. */
function SlotState({
  model,
  title,
  projectName,
  overlay,
}: {
  model: BrowserModel;
  /** The profile's name, as the empty state's title. */
  title: string;
  projectName: string;
  overlay: boolean;
}) {
  const { t } = useTranslation();
  const { active, profile } = model;
  // A dialog is open over a page: the page is only hidden for that moment.
  if (overlay && active?.url && !active.error && !active.crashed) return null;
  if (!active) {
    const kind = profile === 'personal' ? 'personal' : profile === 'agent' ? 'agent' : 'project';
    return (
      <section className="empty browser-state">
        <p className="empty-glyph" aria-hidden="true">
          [w]
        </p>
        <h1 className="empty-title">{title}</h1>
        <p className="empty-body">{t(`browser.empty.${kind}`, { name: projectName })}</p>
        <button type="button" className="button button-primary" onClick={() => void model.open()}>
          {t('browser.empty.open')}
        </button>
        <p className="browser-keys" aria-hidden="true">
          ctrl t
        </p>
        {model.full && <p className="danger">{t('browser.tooFull')}</p>}
      </section>
    );
  }
  const retry = () => void window.orquel.browser.run({ type: 'reload', tab: active.id });
  if (active.crashed)
    return (
      <section className="empty browser-state" role="alert">
        <h1 className="empty-title">{t('browser.crashed.title')}</h1>
        <p className="empty-body">{t('browser.crashed.body')}</p>
        <button type="button" className="button" onClick={retry}>
          {t('browser.crashed.reload')}
        </button>
      </section>
    );
  if (active.error)
    return (
      <section className="empty browser-state" role="alert">
        <h1 className="empty-title">{t(`browser.error.${active.error.kind}.title`)}</h1>
        <p className="empty-body">
          {t(`browser.error.${active.error.kind}.body`, { code: active.error.code })}
        </p>
        <p className="browser-error-url truncate" title={active.error.url}>
          {active.error.url}
        </p>
        <button type="button" className="button" onClick={retry}>
          {t('browser.error.retry')}
        </button>
      </section>
    );
  return (
    <section className="empty browser-state">
      <p className="empty-glyph" aria-hidden="true">
        [w]
      </p>
      <h1 className="empty-title">{t('browser.start.title')}</h1>
      <p className="empty-body">{t('browser.start.body')}</p>
    </section>
  );
}

/**
 * What a chat's agent does in the tab on screen, newest first, and the hand-over: taking control
 * pauses the agent (its next action waits) until the tab is given back.
 */
function AgentPanel({
  tab,
  agent,
  onOpenChat,
  onClose,
}: {
  tab: number;
  agent: NonNullable<BrowserTab['agent']>;
  onOpenChat: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const hand = (type: 'control' | 'release') => void window.orquel.browser.run({ type, tab });
  return (
    <aside id="browser-agent" className="browser-side" aria-labelledby="browser-agent-title">
      <div className="browser-side-head">
        <h2 id="browser-agent-title" className="section-title">
          {t('browser.agent.title')}
        </h2>
        <button
          type="button"
          className="browser-icon"
          aria-label={t('browser.agent.close')}
          title={t('browser.agent.close')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <p className="browser-side-note">{t('browser.agent.note')}</p>
      <div className="browser-agent-hand">
        {agent.controlled ? (
          <>
            <p className="browser-agent-held" role="status">
              {t('browser.agent.controlled')}
            </p>
            <button type="button" className="button" onClick={() => hand('release')}>
              {t('browser.agent.release')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button"
            title={t('browser.agent.controlHint')}
            onClick={() => hand('control')}
          >
            {t('browser.agent.control')}
          </button>
        )}
        <button type="button" className="link" onClick={onOpenChat}>
          {t('browser.agent.openChat')}
        </button>
      </div>
      <h3 className="browser-agent-subtitle">{t('browser.agent.actions')}</h3>
      {agent.actions.length === 0 ? (
        <p className="browser-side-note">{t('browser.agent.none')}</p>
      ) : (
        <ol className="browser-agent-actions" reversed>
          {agent.actions.toReversed().map((a, i) => (
            <li key={agent.actions.length - i} className="browser-agent-action">
              <span className="browser-agent-op">
                {t(`browser.agent.op.${a.op}`)}
                {a.state !== 'done' && (
                  <span className={a.state === 'failed' ? 'danger' : 'live'}>
                    {' · '}
                    {t(`browser.agent.state.${a.state}`)}
                  </span>
                )}
              </span>
              <span className="browser-agent-detail truncate" title={a.detail}>
                {a.detail}
              </span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

function Downloads({
  downloads,
  current,
  name,
  lang,
  onClose,
}: {
  downloads: BrowserDownload[];
  current: BrowserProfile;
  name: (p: BrowserProfile) => string;
  lang: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const act = (id: string, action: 'keep' | 'discard' | 'cancel' | 'show') =>
    void window.orquel.browser.download({ id, action }).catch(() => undefined);
  const size = (n: number) => formatBytes(n, lang);
  return (
    <aside
      id="browser-downloads"
      className="browser-side"
      aria-labelledby="browser-downloads-title"
    >
      <div className="browser-side-head">
        <h2 id="browser-downloads-title" className="section-title">
          {t('browser.downloads.title')}
        </h2>
        <button
          type="button"
          className="browser-icon"
          aria-label={t('browser.downloads.close')}
          title={t('browser.downloads.close')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <p className="browser-side-note">{t('browser.downloads.note')}</p>
      {downloads.length === 0 ? (
        <p className="browser-side-note">{t('browser.downloads.none')}</p>
      ) : (
        <ul className="browser-downloads">
          {downloads.toReversed().map((d) => (
            <li key={d.id} className="browser-download">
              <span className="browser-download-name truncate" title={d.name}>
                {d.name}
              </span>
              <span className="browser-download-meta">
                {d.state === 'progress'
                  ? d.total
                    ? t('browser.downloads.progressOf', {
                        done: size(d.received),
                        total: size(d.total),
                      })
                    : t('browser.downloads.progress', { done: size(d.received) })
                  : d.state === 'quarantined'
                    ? t('browser.downloads.quarantined', { size: size(d.received) })
                    : t(`browser.downloads.${d.state}`)}
                {d.profile !== current &&
                  ` · ${t('browser.downloads.fromProfile', { profile: name(d.profile) })}`}
              </span>
              <span className="browser-download-actions">
                {d.state === 'progress' && (
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => act(d.id, 'cancel')}
                  >
                    {t('browser.downloads.cancel')}
                  </button>
                )}
                {d.state === 'quarantined' && (
                  <>
                    <button
                      type="button"
                      className="button button-small"
                      aria-label={t('browser.downloads.keepLabel', { name: d.name })}
                      onClick={() => act(d.id, 'keep')}
                    >
                      {t('browser.downloads.keep')}
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      aria-label={t('browser.downloads.discardLabel', { name: d.name })}
                      onClick={() => act(d.id, 'discard')}
                    >
                      {t('browser.downloads.discard')}
                    </button>
                  </>
                )}
                {d.state === 'kept' && (
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => act(d.id, 'show')}
                  >
                    {t('browser.downloads.show')}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="browser-side-note browser-side-foot">{t('browser.downloads.leftBehind')}</p>
    </aside>
  );
}
