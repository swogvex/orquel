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
    try {
      localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
    } catch {
      // Not remembered across restarts; the choice still applies now.
    }
    if (section !== 'conversations') update({ section: 'conversations' });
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
  return (
    <div className="shell">
      <TitleBar
        trail={[
          t(`section.${section}`),
          ...(section === 'settings' ? [t(`settings.${settingsPage}.title`)] : []),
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
        ) : section === 'conversations' && accounts.state === 'ok' ? (
          !accountList.length && <NoProviders onConnect={openConnect} />
        ) : section === 'conversations' && accounts.state === 'loading' ? (
          <Preparing />
        ) : (
          <EmptySection section={section} />
        )}
        {/* Always mounted once a provider exists: a running answer survives switching sections. */}
        {accountList.length > 0 && !showRecoveryScreen && (
          <ChatPanel
            accounts={accountList}
            choice={choice}
            onAction={onChatAction}
            onActivity={onActivity}
            hidden={section !== 'conversations'}
          />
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
