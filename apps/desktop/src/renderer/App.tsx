import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import { SECTIONS, type Section, type Settings, type SettingsPatch } from '../shared/settings';
import { applySettings, onSystemThemeChange } from './apply-settings';
import type { PermissionScope, RecoveryStatus, ToMain } from '@orquel/ipc-contract';
import { LockedScreen, RecoveryNotice, RecoveryScreen } from './Recovery';
import { SettingsView, type SettingsPage } from './SettingsView';
import { TitleBar } from './TitleBar';
import { TasksView } from './TasksView';
import { PermissionsView } from './PermissionsView';
import { ApprovalsView } from './ApprovalsView';
import { ProjectsView } from './ProjectsView';
import { ExtensionsPage } from './McpView';
import { UsageView } from './UsageView';
import { BrowserPage, BrowserTabs, useBrowser } from './Browser';
import { arrowFocus } from './keyboard';
import type { ProviderId } from '@orquel/ipc-contract';
import { ChatPanel, type Activity, type ChatAction } from './ChatPanel';
import { ArtifactPanel } from './ArtifactPanel';
import { ComparePanel } from './ComparePanel';
import { ConversationList } from './ConversationList';
import { StatusBar } from './StatusBar';
import { KeyNotice } from './KeyNotice';
import { Toasts } from './Toasts';
import { CloseDialog } from './CloseDialog';
import { AppLock, useLocked } from './AppLock';
import { askLicence, useGate } from './access';
import { LicenceDialog } from './LicenceDialog';
import { useUpdates } from './UpdatesPage';
import {
  arrangement,
  MAX_COMPARED_MODELS,
  initialLayout,
  layoutReducer,
  type LayoutAction,
  loadSession,
  saveSession,
  type Tab,
} from './layout';
import { LayoutsMenu } from './LayoutsMenu';
import { Panels, Tabs } from './Workspace';
import { ConnectDialog } from './ConnectDialog';
import { ModelPalette, type ModelChoice } from './ModelPalette';
import { NoProviders } from './NoProviders';
import { useAccounts } from './providers';
import { ProvidersView } from './ProvidersView';

const CHOICE_KEY = 'orquel.model';
/** The last model picked; a per-PC convenience, so a bad or missing value just means "none". */
function loadChoice(): ModelChoice | null {
  try {
    const raw = JSON.parse(
      localStorage.getItem(CHOICE_KEY) ?? 'null',
    ) as Partial<ModelChoice> | null;
    return raw &&
      typeof raw.accountId === 'string' &&
      typeof raw.model === 'string' &&
      typeof raw.name === 'string'
      ? {
          accountId: raw.accountId,
          model: raw.model,
          name: raw.name,
          effort: typeof raw.effort === 'string' ? raw.effort : null,
        }
      : null;
  } catch {
    return null;
  }
}

/** The conversation open before tabs existed: it becomes the first tab once. */
function loadOpen(): string | null {
  try {
    const id = localStorage.getItem('orquel.conversation');
    localStorage.removeItem('orquel.conversation');
    return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}
const remember = (c: ModelChoice) => {
  try {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
  } catch {
    // Not remembered across restarts; the choice still applies now.
  }
};

/** Width of the conversation list column (styles.css .workspace). */
const LIST_WIDTH = 264;

const GLYPH: Record<Section, string> = {
  conversations: '[c]',
  projects: '[p]',
  tasks: '[t]',
  browser: '[w]',
  files: '[f]',
  skills: '[s]',
  usage: '[$]',
  approvals: '[!]',
  settings: '[⚙]',
};
const BOTTOM: Section[] = ['approvals', 'settings'];

export function App({ initial }: { initial: Settings }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(initial);
  const appLocked = useLocked(initial.lock);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('appearance');
  const [providerAccount, setProviderAccount] = useState<string>();
  const [permissionScope, setPermissionScope] = useState<PermissionScope>({ kind: 'global' });
  const [recovery, setRecovery] = useState<RecoveryStatus['state']>('ok');
  // One real count of what waits for a yes, for the rail (P06 #9).
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    const read = () =>
      window.orquel.approvals.list().then(
        (all) => setWaiting(all.filter((a) => a.state === 'pending').length),
        () => undefined,
      );
    read();
    return window.orquel.approvals.onChanged(() => void read());
  }, []);
  const [accounts, reloadAccounts] = useAccounts();
  const browser = useBrowser();
  // Shortcuts pressed while a web page had the focus arrive from main as if pressed here.
  useEffect(
    () =>
      window.orquel.browser.onKey((k) =>
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: k.key,
            ctrlKey: k.ctrl,
            shiftKey: k.shift,
            altKey: k.alt,
            cancelable: true,
          }),
        ),
      ),
    [],
  );
  const [connect, setConnect] = useState<{ open: boolean; provider?: ProviderId | undefined }>({
    open: false,
  });
  // Each request opens the palette (a counter, not a flag: Esc then Ctrl K fast must reopen it).
  const [paletteRequest, setPaletteRequest] = useState(0);
  const openPalette = () => setPaletteRequest((n) => n + 1);
  const { free, gate } = useGate();
  const updates = useUpdates();
  const [layout, change] = useReducer(
    layoutReducer,
    null,
    () => loadSession() ?? initialLayout(loadChoice(), loadOpen()),
  );
  /** Every layout change; in free mode a second panel asks for a licence instead. */
  const dispatch = (a: LayoutAction) => {
    const more = a.type === 'split' || (a.type === 'applyTemplate' && a.template.panels.length > 1);
    if (free && more) askLicence();
    else change(a);
  };
  // Free mode with several panels open (a session from the trial): one stays, as tabs the rest.
  useEffect(() => {
    if (free) change({ type: 'onePanel' });
  }, [free]);
  useEffect(() => saveSession(layout), [layout]);
  const focusedTab = layout.tabs.find((tab) => tab.id === layout.panels[layout.focused]);
  const choice = focusedTab?.choice ?? null;
  // What each tab is doing, merged per provider for the status bar (writing beats waiting beats
  // failed), and which conversations are being written, for the list and the tabs.
  const [activities, setActivities] = useState<
    Record<string, Partial<Record<ProviderId, Activity>>>
  >({});
  const [liveByTab, setLiveByTab] = useState<Record<string, ReadonlySet<string>>>({});
  const tabIds = new Set(layout.tabs.map((tab) => tab.id));
  const activity = useMemo(() => {
    const rank = { streaming: 3, waiting: 2, error: 1 } as const;
    const merged: Partial<Record<ProviderId, Activity>> = {};
    for (const [tabId, perTab] of Object.entries(activities)) {
      if (!layout.tabs.some((tab) => tab.id === tabId)) continue;
      for (const [provider, a] of Object.entries(perTab) as [ProviderId, Activity][]) {
        const now = merged[provider];
        if (!now || rank[a.state] > rank[now.state]) merged[provider] = a;
      }
    }
    return merged;
  }, [activities, layout.tabs]);
  // Month spend for the status bar: re-read when answers finish and when the section changes.
  const busy = Object.values(activity).some((a) => a.state !== 'error');
  const [monthSpend, setMonthSpend] = useState<number | null>(null);
  useEffect(() => {
    if (busy) return;
    let alive = true;
    // A failed answer may have marked a key as rejected: the workspace notice reads it from here.
    void reloadAccounts();
    window.orquel.usage.summary().then(
      (s) => alive && setMonthSpend(s.month),
      () => alive && setMonthSpend(null),
    );
    return () => {
      alive = false;
    };
  }, [busy, settings.section, reloadAccounts]);
  const live = useMemo(
    () =>
      new Set(
        Object.entries(liveByTab)
          .filter(([tabId]) => tabIds.has(tabId))
          .flatMap(([, ids]) => [...ids]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tabIds is derived from layout.tabs
    [liveByTab, layout.tabs],
  );
  const accountList = accounts.state === 'ok' ? accounts.data : [];
  const [listVersion, setListVersion] = useState(0);
  const [searchRequest, setSearchRequest] = useState(0);
  // Whether any conversation is stored (any view); null until the core answers.
  const [hasConversations, setHasConversations] = useState<boolean | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  // Stable, so the observer is set up once per mount, not on every render.
  const measureWorkspace = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setWorkspaceWidth(entry?.contentRect.width ?? 0),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Checked again each time the conversations open: an import elsewhere may have added some.
  useEffect(() => {
    if (settings.section !== 'conversations') return;
    window.orquel.conversations.list({ view: 'active', query: '', limit: 1 }).then(
      (r) => {
        setHasConversations(r.counts.active + r.counts.archived + r.counts.trash > 0);
        setListVersion((n) => n + 1);
      },
      () => setHasConversations((h) => h ?? false),
    );
  }, [settings.section]);

  useEffect(() => {
    // If the core cannot answer, the storage page shows its own error state.
    window.orquel.app.recoveryStatus().then(
      (s) => setRecovery(s.state),
      () => undefined,
    );
  }, []);

  // Settings changed in a detached conversation window apply here too.
  useEffect(() => window.orquel.settings.onChange(setSettings), []);

  useEffect(() => {
    applySettings(settings);
    void i18n.changeLanguage(settings.language);
    return onSystemThemeChange(() => applySettings(settings));
  }, [settings]);

  const update = (patch: SettingsPatch) => {
    setSettings((s) => ({ ...s, ...patch })); // optimistic: changes apply at once
    window.orquel.settings
      .set(patch)
      .then(setSettings, () => window.orquel.settings.get().then(setSettings));
  };

  const section = settings.section;
  const locked = recovery === 'locked';
  const damaged = recovery === 'corrupt' || locked;

  const closeTab = (id: string) => dispatch({ type: 'closeTab', id, choice: loadChoice() });
  const newTab = () => {
    update({ section: 'conversations' });
    dispatch({ type: 'newTab', choice: choice ?? loadChoice() });
  };

  // Ctrl K opens the model palette from anywhere once a provider is connected.
  const canPick = accountList.length > 0 && !damaged;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const ctrl = e.ctrlKey && !e.altKey;
      const inWorkspace = section === 'conversations' && !damaged;
      // In the browser, Ctrl T opens a web page tab instead (Browser.tsx).
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === 't' && !damaged && section !== 'browser') {
        e.preventDefault();
        newTab();
      } else if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'w' && inWorkspace) {
        e.preventDefault();
        if (focusedTab) closeTab(focusedTab.id);
      } else if (ctrl && e.key === 'Tab' && inWorkspace) {
        e.preventDefault();
        dispatch({ type: 'cycleTab', step: e.shiftKey ? -1 : 1 });
      } else if (ctrl && !e.shiftKey && e.key === '\\' && inWorkspace) {
        // Ctrl \ opens one more panel beside the others (up to four).
        e.preventDefault();
        dispatch({ type: 'split', choice });
      } else if (ctrl && !e.shiftKey && e.key === '.' && inWorkspace) {
        // Ctrl . toggles focus mode: no rail and no list, only the panels.
        e.preventDefault();
        dispatch({ type: 'toggleFocus' });
      } else if (ctrl && !e.shiftKey && /^[1-4]$/.test(e.key) && inWorkspace) {
        e.preventDefault();
        dispatch({ type: 'focusPanel', index: Number(e.key) - 1 });
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && canPick) {
        e.preventDefault();
        openPalette();
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        // Ctrl Shift F searches the conversations (Ctrl K stays the model palette).
        e.preventDefault();
        update({ section: 'conversations' });
        setSearchRequest((n) => n + 1);
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p' && !damaged) {
        // Ctrl Shift P: the kill switch. Pauses every task from anywhere in the app.
        e.preventDefault();
        void window.orquel.tasks.pauseAll();
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ',') {
        // Ctrl , opens settings, as in most desktop apps.
        e.preventDefault();
        update({ section: 'settings' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const choose = (c: ModelChoice) => {
    // In a compare tab the palette adds a model to the columns instead.
    const cmp = focusedTab?.compare;
    if (focusedTab && cmp) {
      const same = (m: ModelChoice) => m.accountId === c.accountId && m.model === c.model;
      if (!cmp.models.some(same) && cmp.models.length < MAX_COMPARED_MODELS)
        dispatch({
          type: 'setCompare',
          tabId: focusedTab.id,
          compare: { ...cmp, models: [...cmp.models, c] },
        });
      return;
    }
    if (focusedTab) dispatch({ type: 'setChoice', tabId: focusedTab.id, choice: c });
    remember(c);
    if (section !== 'conversations') update({ section: 'conversations' });
  };
  /** Opening a conversation picks its last model again, when that account is still connected. */
  const resume = (
    tab: Tab,
    c: { accountId: string; model: string; modelName: string; effort: string | null } | null,
  ) => {
    if (!c || !accountList.some((a) => a.id === c.accountId)) return;
    const next = { accountId: c.accountId, model: c.model, name: c.modelName, effort: c.effort };
    if (JSON.stringify(next) !== JSON.stringify(tab.choice))
      dispatch({ type: 'setChoice', tabId: tab.id, choice: next });
  };
  const openConnect = (provider?: ProviderId) => setConnect({ open: true, provider });
  const openChat = (id: string) => {
    dispatch({ type: 'open', conversationId: id, inNewTab: false });
    update({ section: 'conversations' });
  };
  const openLinkNow = useRef<(url: string) => void>(() => {});
  useEffect(() => {
    openLinkNow.current = (url) => {
      // The tab first: the browser page opens an empty one when it finds none.
      void browser.open(url).then(() => update({ section: 'browser' }));
    };
  });
  // One function for the whole session, so answers already drawn are not drawn again.
  const openLink = useCallback((url: string) => openLinkNow.current(url), []);
  const openCompare = () =>
    gate(() => {
      update({ section: 'conversations' });
      dispatch({
        type: 'openCompare',
        source: focusedTab?.compare ? null : (focusedTab?.conversationId ?? null),
        choice: focusedTab?.choice ?? loadChoice(),
      });
    });
  const openLicence = () => {
    setSettingsPage('about');
    update({ section: 'settings' });
  };
  const onChatAction = (action: ChatAction) => {
    if (action === 'pickModel') openPalette();
    else if (action === 'compare') openCompare();
    else if (action === 'connect') openConnect();
    else if (action === 'usage') update({ section: 'usage' });
    else {
      setSettingsPage(action === 'providers' ? 'providers' : 'appearance');
      update({ section: 'settings' });
    }
  };

  // Detached windows send their conversation back as a tab, or ask for settings / providers here.
  const fromWindow = useRef<(m: ToMain) => void>(() => undefined);
  useEffect(() => {
    fromWindow.current = (m) => {
      if (m.type === 'attach') {
        update({ section: 'conversations' });
        dispatch({ type: 'open', conversationId: m.conversationId, inNewTab: true });
      } else if (m.type === 'artifact') {
        update({ section: 'conversations' });
        dispatch({ type: 'openArtifact', artifact: { messageId: m.messageId, index: m.index } });
      } else if (m.action === 'tasks' || m.action === 'approvals') update({ section: m.action });
      else if (m.action === 'licence') openLicence();
      else onChatAction(m.action);
    };
  });
  useEffect(() => window.orquel.window.onFromWindow((m) => fromWindow.current(m)), []);

  const providersPage = damaged ? (
    <p className="empty-body">{t('providers.unavailable')}</p>
  ) : accounts.state === 'error' ? (
    <p className="danger">{t('providers.loadFailed')}</p>
  ) : accounts.state === 'loading' ? (
    <Preparing />
  ) : accountList.length ? (
    <ProvidersView
      accounts={accountList}
      reload={reloadAccounts}
      onConnect={openConnect}
      selected={providerAccount}
      onSelect={setProviderAccount}
    />
  ) : (
    <NoProviders onConnect={openConnect} />
  );
  const permissionsPage = damaged ? (
    <p className="empty-body">{t('permissions.unavailable')}</p>
  ) : (
    <PermissionsView
      scope={permissionScope}
      onScope={setPermissionScope}
      providers={accountList.map((a) => a.provider)}
    />
  );
  // Damaged: the screen covers everything but storage, where backups are restored. Locked: it covers
  // everything but settings, so language and theme still work and storage lists the backups.
  const showRecoveryScreen = locked
    ? section !== 'settings'
    : damaged && !(section === 'settings' && settingsPage === 'storage');
  // The workspace (list + chat) shows once a provider is connected or a conversation exists.
  const workspace =
    !damaged && accounts.state === 'ok' && (accountList.length > 0 || hasConversations === true);
  const several = layout.panels.length > 1;
  // Panels narrower than ~360 px fold the list away; the "list" button brings it back.
  const panelsWidth = workspaceWidth - LIST_WIDTH;
  const narrow = several && panelsWidth / arrangement(layout.panels.length, panelsWidth).cols < 360;
  const showList = hasConversations === true && !layout.focus && (!narrow || listOpen);
  const inWorkspace = section === 'conversations' && workspace;
  const inBrowser = section === 'browser' && !damaged;
  const closePanel = (index: number) =>
    several && (
      <button
        type="button"
        className="button button-small"
        aria-label={t('panels.close', { n: index + 1 })}
        title={t('panels.closeHint')}
        onClick={() => dispatch({ type: 'closePanel', index })}
      >
        ×
      </button>
    );
  const setActivity = (tabId: string, provider: ProviderId, a: Activity | null) =>
    setActivities((all) => {
      const others = Object.entries(all[tabId] ?? {}).filter(([p]) => p !== provider);
      return { ...all, [tabId]: Object.fromEntries(a ? [...others, [provider, a]] : others) };
    });
  const chat = (tab: Tab, shown: boolean, index: number) =>
    tab.artifact ? (
      <ArtifactPanel
        artifact={tab.artifact}
        hidden={section !== 'conversations' || !shown}
        actions={closePanel(index)}
        onTitle={(title) =>
          tab.title !== title && dispatch({ type: 'setTitle', tabId: tab.id, title })
        }
      />
    ) : tab.compare ? (
      <ComparePanel
        compare={tab.compare}
        accounts={accountList}
        onCompare={(compare) => dispatch({ type: 'setCompare', tabId: tab.id, compare })}
        onAddModel={openPalette}
        onActivity={(provider, a) => setActivity(tab.id, provider, a)}
        onKept={(conversationId, choice) => {
          dispatch({ type: 'kept', tabId: tab.id, conversationId, choice });
          setHasConversations(true);
          setListVersion((n) => n + 1);
        }}
        hidden={section !== 'conversations' || !shown}
        actions={closePanel(index)}
      />
    ) : (
      <ChatPanel
        accounts={accountList}
        choice={tab.choice}
        conversationId={tab.conversationId}
        draftKey={tab.draftKey}
        title={tab.title}
        onAction={onChatAction}
        onActivity={(provider, a) => setActivity(tab.id, provider, a)}
        onConversation={(id) =>
          dispatch({ type: 'setConversation', tabId: tab.id, conversationId: id })
        }
        onChoice={(c) => resume(tab, c)}
        onTitle={(title) =>
          tab.title !== title && dispatch({ type: 'setTitle', tabId: tab.id, title })
        }
        onSaved={() => {
          setHasConversations(true);
          setListVersion((n) => n + 1);
        }}
        onLive={(ids) => setLiveByTab((all) => ({ ...all, [tab.id]: ids }))}
        noProviders={accountList.length ? undefined : <NoProviders onConnect={openConnect} />}
        hidden={section !== 'conversations' || !shown}
        compact={several}
        onArtifact={(artifact) => dispatch({ type: 'openArtifact', artifact })}
        onLink={openLink}
        actions={
          <>
            {tab.conversationId && (
              <button
                type="button"
                className="button button-small"
                aria-label={t('panels.detach')}
                title={t(live.has(tab.conversationId) ? 'panels.detachBusy' : 'panels.detachHint')}
                disabled={live.has(tab.conversationId)}
                onClick={() => {
                  const id = tab.conversationId;
                  if (id)
                    void window.orquel.window.detach(id).then(
                      () => dispatch({ type: 'closeTab', id: tab.id, choice: tab.choice }),
                      () => undefined,
                    );
                }}
              >
                ↗
              </button>
            )}
            {closePanel(index)}
          </>
        }
      />
    );
  return (
    <>
      {appLocked && <AppLock minutes={settings.lockMinutes} />}
      <div
        className="shell"
        data-focus-mode={(inWorkspace && layout.focus) || undefined}
        inert={appLocked}
        data-locked={appLocked || undefined}
      >
        <TitleBar
          tools={
            inWorkspace && (
              <div className="titlebar-tools">
                <button
                  type="button"
                  className="title-tool"
                  title={t('compare.openHint')}
                  onClick={openCompare}
                >
                  {t('compare.open')}
                </button>
                <LayoutsMenu layout={layout} dispatch={dispatch} />
                {narrow && hasConversations && !layout.focus && (
                  <button
                    type="button"
                    className="title-tool"
                    aria-pressed={listOpen}
                    title={t('panels.listHint')}
                    onClick={() => setListOpen((o) => !o)}
                  >
                    {t('panels.list')}
                  </button>
                )}
                <button
                  type="button"
                  className="title-tool"
                  title={t('panels.splitHint')}
                  disabled={layout.panels.length >= 4}
                  onClick={() => dispatch({ type: 'split', choice })}
                >
                  {t('panels.split')}
                </button>
                <button
                  type="button"
                  className="title-tool"
                  aria-pressed={layout.focus}
                  title={t('panels.focusHint')}
                  onClick={() => dispatch({ type: 'toggleFocus' })}
                >
                  {t('panels.focus')}
                </button>
              </div>
            )
          }
          trail={
            inWorkspace || inBrowser
              ? []
              : [
                  t(`section.${section}`),
                  ...(section === 'settings' ? [t(`settings.${settingsPage}.title`)] : []),
                ]
          }
        >
          {inWorkspace && (
            <Tabs
              layout={layout}
              dispatch={dispatch}
              live={live}
              onNew={newTab}
              onClose={closeTab}
            />
          )}
          {inBrowser && <BrowserTabs model={browser} />}
        </TitleBar>
        <Rail current={section} waiting={waiting} onSelect={(s) => update({ section: s })} />
        <main className="main" aria-label={t(`section.${section}`)}>
          {recovery === 'recovered' && <RecoveryNotice onDismiss={() => setRecovery('ok')} />}
          {section === 'conversations' && workspace && !showRecoveryScreen && (
            <KeyNotice
              accounts={accountList}
              onNewKey={(accountId) => {
                setProviderAccount(accountId);
                setSettingsPage('providers');
                update({ section: 'settings' });
              }}
              onSwitch={openPalette}
            />
          )}
          {showRecoveryScreen && locked ? (
            <LockedScreen />
          ) : showRecoveryScreen ? (
            <RecoveryScreen
              onSeeAll={() => {
                setSettingsPage('storage');
                update({ section: 'settings' });
              }}
            />
          ) : section === 'settings' ? (
            <SettingsView
              settings={settings}
              update={update}
              page={settingsPage}
              onPage={setSettingsPage}
              damaged={damaged}
              locked={locked}
              providers={providersPage}
              permissions={permissionsPage}
              onOpenConversations={() => {
                setHasConversations(true);
                setListVersion((n) => n + 1);
                update({ section: 'conversations' });
              }}
            />
          ) : section === 'projects' && !damaged ? (
            <div className="settings-page">
              <ProjectsView
                onPermissions={(p) => {
                  setPermissionScope({ kind: 'project', id: p.id });
                  setSettingsPage('permissions');
                  update({ section: 'settings' });
                }}
              />
            </div>
          ) : section === 'approvals' && !damaged ? (
            <div className="settings-page">
              <ApprovalsView onOpenConversation={openChat} />
            </div>
          ) : section === 'skills' && !damaged ? (
            <div className="settings-page">
              <ExtensionsPage accounts={accountList} />
            </div>
          ) : section === 'tasks' && !damaged ? (
            <div className="settings-page">
              <TasksView accounts={accountList} />
            </div>
          ) : inBrowser ? (
            <BrowserPage model={browser} onOpenChat={openChat} />
          ) : section === 'usage' ? (
            <div className="settings-page usage-page">
              <UsageView
                onCompare={openCompare}
                priceHints={settings.priceHints}
                onPriceHints={(priceHints) => update({ priceHints })}
                onOpenAccount={(accountId) => {
                  // The usage page may have just changed its cap: show the account as it is now.
                  void reloadAccounts();
                  setProviderAccount(accountId);
                  setSettingsPage('providers');
                  update({ section: 'settings' });
                }}
              />
            </div>
          ) : section === 'conversations' && workspace ? null : section === 'conversations' &&
            accounts.state === 'ok' &&
            hasConversations !== null ? (
            <NoProviders onConnect={openConnect} />
          ) : section === 'conversations' && accounts.state !== 'error' ? (
            <Preparing />
          ) : (
            <EmptySection section={section} />
          )}
          {/* Always mounted once it is shown: a running answer survives switching sections. */}
          {workspace && (
            <div
              ref={measureWorkspace}
              className={showList ? 'workspace' : 'workspace workspace-single'}
              hidden={section !== 'conversations'}
            >
              {showList && (
                <ConversationList
                  openId={focusedTab?.conversationId ?? null}
                  live={live}
                  version={listVersion}
                  searchRequest={searchRequest}
                  onOpen={(id, inNewTab) =>
                    dispatch({ type: 'open', conversationId: id, inNewTab })
                  }
                  onGone={(id) => dispatch({ type: 'gone', conversationId: id })}
                  onTitle={(id, title) => dispatch({ type: 'renamed', conversationId: id, title })}
                  onAny={setHasConversations}
                />
              )}
              <Panels
                layout={layout}
                dispatch={dispatch}
                render={chat}
                onDropTab={(id, panel) => {
                  if (layout.panels.includes(id) || layout.panels.length < 4)
                    dispatch({ type: 'split', id, choice });
                  else if (panel !== null) {
                    dispatch({ type: 'focusPanel', index: panel });
                    dispatch({ type: 'selectTab', id });
                  }
                }}
              />
            </div>
          )}
        </main>
        <StatusBar
          accounts={accountList}
          activity={activity}
          spend={monthSpend}
          onOpen={() => onChatAction('providers')}
          onOpenUsage={() => onChatAction('usage')}
          updateReady={
            updates?.state === 'ready' && !updates.onQuit ? updates.next?.version : undefined
          }
          onOpenUpdates={() => {
            setSettingsPage('updates');
            update({ section: 'settings' });
          }}
        />
        {/* Main asks before closing while tasks run (the tray keeps them going if chosen). */}
        <CloseDialog />
        <LicenceDialog onKey={openLicence} />
        <Toasts
          here={section}
          onOpen={(place) =>
            place === 'usage' ? onChatAction('usage') : update({ section: place })
          }
        />
        {connect.open && (
          <ConnectDialog
            initialProvider={connect.provider}
            accounts={accountList}
            onConnected={() => void reloadAccounts()}
            onClose={() => setConnect({ open: false })}
          />
        )}
        <ModelPalette
          openRequest={paletteRequest}
          accounts={accountList}
          current={choice}
          onChoose={choose}
        />
      </div>
    </>
  );
}

function Rail({
  current,
  waiting,
  onSelect,
}: {
  current: Section;
  /** Agent actions waiting for a yes, shown on [!]. */
  waiting: number;
  onSelect: (s: Section) => void;
}) {
  const { t } = useTranslation();

  const button = (s: Section) => (
    <button
      key={s}
      type="button"
      className="rail-button"
      aria-label={
        s === 'approvals' && waiting
          ? t('approvals.railLabel', { count: waiting })
          : t(`section.${s}`)
      }
      aria-current={s === current ? 'page' : undefined}
      title={t(`section.${s}`)}
      data-waiting={(s === 'approvals' && waiting) || undefined}
      onClick={() => onSelect(s)}
    >
      {GLYPH[s]}
      {s === 'approvals' && waiting > 0 && (
        <span className="rail-count" aria-hidden="true">
          {waiting > 9 ? '9+' : waiting}
        </span>
      )}
    </button>
  );

  return (
    <nav className="rail" aria-label={t('rail.label')} onKeyDown={(e) => arrowFocus(e)}>
      <div className="rail-group">{SECTIONS.filter((s) => !BOTTOM.includes(s)).map(button)}</div>
      <div className="rail-group">{BOTTOM.map(button)}</div>
    </nav>
  );
}

/** First start waits a few seconds for Windows to keep the encryption key safe: say so. */
function Preparing() {
  const { t } = useTranslation();
  return (
    <section className="empty" aria-busy="true">
      <p className="empty-title" role="status">
        <span aria-hidden="true" className="live dot-waiting">
          ●
        </span>{' '}
        {t('app.preparing')}
      </p>
      <p className="empty-body">{t('app.preparingBody')}</p>
    </section>
  );
}

function EmptySection({ section }: { section: Section }) {
  const { t } = useTranslation();
  return (
    <section className="empty" aria-labelledby="empty-title">
      <p className="empty-glyph" aria-hidden="true">
        {GLYPH[section]}
      </p>
      <h1 id="empty-title" className="empty-title">
        {t(`section.${section}`)}
      </h1>
      <p className="empty-body">{t('empty.notYet')}</p>
    </section>
  );
}
