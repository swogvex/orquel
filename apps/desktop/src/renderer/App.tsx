import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import { SECTIONS, type Section, type Settings, type SettingsPatch } from '../shared/settings';
import { applySettings, onSystemThemeChange } from './apply-settings';
import type { RecoveryStatus } from '@orquel/ipc-contract';
import { LockedScreen, RecoveryNotice, RecoveryScreen } from './Recovery';
import { SettingsView, type SettingsPage } from './SettingsView';
import { TitleBar } from './TitleBar';
import { arrowFocus } from './keyboard';
import type { ProviderId } from '@orquel/ipc-contract';
import { ChatPanel, type Activity, type ChatAction } from './ChatPanel';
import { ConversationList } from './ConversationList';
import { StatusBar } from './StatusBar';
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

const OPEN_KEY = 'orquel.conversation';
/** The conversation open when the app last closed; per PC, like the model choice. */
function loadOpen(): string | null {
  try {
    return localStorage.getItem(OPEN_KEY);
  } catch {
    return null;
  }
}
function saveOpen(id: string | null) {
  try {
    if (id) localStorage.setItem(OPEN_KEY, id);
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // Not remembered across restarts; nothing else depends on it.
  }
}
const remember = (c: ModelChoice) => {
  try {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
  } catch {
    // Not remembered across restarts; the choice still applies now.
  }
};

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
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('appearance');
  const [recovery, setRecovery] = useState<RecoveryStatus['state']>('ok');
  const [accounts, reloadAccounts] = useAccounts();
  const [connect, setConnect] = useState<{ open: boolean; provider?: ProviderId | undefined }>({
    open: false,
  });
  // Each request opens the palette (a counter, not a flag: Esc then Ctrl K fast must reopen it).
  const [paletteRequest, setPaletteRequest] = useState(0);
  const openPalette = () => setPaletteRequest((n) => n + 1);
  const [choice, setChoice] = useState<ModelChoice | null>(loadChoice);
  const [activity, setActivity] = useState<Partial<Record<ProviderId, Activity>>>({});
  const onActivity = (provider: ProviderId, a: Activity | null) =>
    setActivity((all) =>
      a
        ? { ...all, [provider]: a }
        : Object.fromEntries(Object.entries(all).filter(([key]) => key !== provider)),
    );
  const accountList = accounts.state === 'ok' ? accounts.data : [];
  const [openId, setOpenId] = useState<string | null>(loadOpen);
  const [openTitle, setOpenTitle] = useState<string | null>(null);
  const [listVersion, setListVersion] = useState(0);
  const [live, setLive] = useState<ReadonlySet<string>>(new Set());
  const [searchRequest, setSearchRequest] = useState(0);
  // Whether any conversation is stored (any view); null until the core answers.
  const [hasConversations, setHasConversations] = useState<boolean | null>(null);
  // The id a new conversation will get; a fresh one each time a new conversation starts.
  const [draftKey, setDraftKey] = useState(() => crypto.randomUUID());
  const open = (id: string | null) => {
    setOpenId(id);
    saveOpen(id);
    if (id === null) {
      setDraftKey(crypto.randomUUID());
      setOpenTitle(null);
    }
  };

  useEffect(() => {
    window.orquel.conversations.list({ view: 'active', query: '', limit: 1 }).then(
      (r) => setHasConversations(r.counts.active + r.counts.archived + r.counts.trash > 0),
      () => setHasConversations(false),
    );
  }, []);

  useEffect(() => {
    // If the core cannot answer, the storage page shows its own error state.
    window.orquel.app.recoveryStatus().then(
      (s) => setRecovery(s.state),
      () => undefined,
    );
  }, []);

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

  // Ctrl K opens the model palette from anywhere once a provider is connected.
  const canPick = accountList.length > 0 && !damaged;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && canPick) {
        e.preventDefault();
        openPalette();
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        // Ctrl Shift F searches the conversations (Ctrl K stays the model palette).
        e.preventDefault();
        update({ section: 'conversations' });
        setSearchRequest((n) => n + 1);
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ',') {
        // Ctrl , opens settings, as in most desktop apps.
        e.preventDefault();
        update({ section: 'settings' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canPick]);

  const choose = (c: ModelChoice) => {
    setChoice(c);
    remember(c);
    if (section !== 'conversations') update({ section: 'conversations' });
  };
  /** Opening a conversation picks its last model again, when that account is still connected. */
  const resume = (
    c: { accountId: string; model: string; modelName: string; effort: string | null } | null,
  ) => {
    if (!c || !accountList.some((a) => a.id === c.accountId)) return;
    const next = { accountId: c.accountId, model: c.model, name: c.modelName, effort: c.effort };
    setChoice(next);
    remember(next);
  };
  const openConnect = (provider?: ProviderId) => setConnect({ open: true, provider });
  const onChatAction = (action: ChatAction) => {
    if (action === 'pickModel') openPalette();
    else if (action === 'connect') openConnect();
    else {
      setSettingsPage(action === 'providers' ? 'providers' : 'appearance');
      update({ section: 'settings' });
    }
  };

  const providersPage = damaged ? (
    <p className="empty-body">{t('providers.unavailable')}</p>
  ) : accounts.state === 'error' ? (
    <p className="danger">{t('providers.loadFailed')}</p>
  ) : accounts.state === 'loading' ? (
    <Preparing />
  ) : accountList.length ? (
    <ProvidersView accounts={accountList} reload={reloadAccounts} onConnect={openConnect} />
  ) : (
    <NoProviders onConnect={openConnect} />
  );
  // Damaged: the screen covers everything but storage, where backups are restored. Locked: it covers
  // everything but settings, so language and theme still work and storage lists the backups.
  const showRecoveryScreen = locked
    ? section !== 'settings'
    : damaged && !(section === 'settings' && settingsPage === 'storage');
  // The workspace (list + chat) shows once a provider is connected or a conversation exists.
  const workspace =
    !damaged && accounts.state === 'ok' && (accountList.length > 0 || hasConversations === true);
  return (
    <div className="shell">
      <TitleBar
        trail={[
          t(`section.${section}`),
          ...(section === 'settings' ? [t(`settings.${settingsPage}.title`)] : []),
          ...(section === 'conversations' && openTitle ? [openTitle] : []),
        ]}
      />
      <Rail current={section} onSelect={(s) => update({ section: s })} />
      <main className="main" aria-label={t(`section.${section}`)}>
        {recovery === 'recovered' && <RecoveryNotice onDismiss={() => setRecovery('ok')} />}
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
          />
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
            className={hasConversations ? 'workspace' : 'workspace workspace-single'}
            hidden={section !== 'conversations'}
          >
            {hasConversations && (
              <ConversationList
                openId={openId}
                live={live}
                version={listVersion}
                searchRequest={searchRequest}
                onOpen={open}
                onGone={(id) => id === openId && open(null)}
                onTitle={(id, title) => id === openId && setOpenTitle(title)}
                onAny={setHasConversations}
              />
            )}
            <ChatPanel
              accounts={accountList}
              choice={choice}
              conversationId={openId}
              draftKey={draftKey}
              title={openTitle}
              onAction={onChatAction}
              onActivity={onActivity}
              onConversation={open}
              onChoice={resume}
              onTitle={setOpenTitle}
              onSaved={() => {
                setHasConversations(true);
                setListVersion((n) => n + 1);
              }}
              onLive={setLive}
              noProviders={accountList.length ? undefined : <NoProviders onConnect={openConnect} />}
              hidden={section !== 'conversations'}
            />
          </div>
        )}
      </main>
      <StatusBar
        accounts={accountList}
        activity={activity}
        onOpen={() => onChatAction('providers')}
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
  );
}

function Rail({ current, onSelect }: { current: Section; onSelect: (s: Section) => void }) {
  const { t } = useTranslation();

  const button = (s: Section) => (
    <button
      key={s}
      type="button"
      className="rail-button"
      aria-label={t(`section.${s}`)}
      aria-current={s === current ? 'page' : undefined}
      title={t(`section.${s}`)}
      onClick={() => onSelect(s)}
    >
      {GLYPH[s]}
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
