import { useId, useState, type ReactNode } from 'react';
import { statusOf } from './AppLock';
import { useTranslation } from 'react-i18next';
import type { Settings, SettingsPatch } from '../shared/settings';
import { arrowFocus } from './keyboard';
import { StorageView } from './StorageView';
import { AboutPage } from './AboutPage';
import { UpdatesPage } from './UpdatesPage';

export const SETTINGS_PAGES = [
  'appearance',
  'providers',
  'permissions',
  'notifications',
  'privacy',
  'storage',
  'updates',
  'about',
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

type Props = {
  settings: Settings;
  update: (patch: SettingsPatch) => void;
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  damaged: boolean;
  locked: boolean;
  /** Settings › providers, built by the app (it owns the accounts and the connect dialog). */
  providers: ReactNode;
  /** Settings › permissions, built by the app (it owns the scope, so projects can open it). */
  permissions: ReactNode;
  /** After an import: go to the conversations. */
  onOpenConversations: () => void;
};

export function SettingsView({
  settings,
  update,
  page,
  onPage,
  damaged,
  locked,
  providers,
  permissions,
  onOpenConversations,
}: Props) {
  const { t } = useTranslation();
  const choice = <K extends keyof Settings>(
    key: K,
    values: Settings[K][],
    label: (v: Settings[K]) => string,
  ) => (
    <Segmented
      label={t(`settings.appearance.${String(key)}.label`)}
      hint={t(`settings.appearance.${String(key)}.hint`)}
      value={settings[key]}
      options={values.map((v) => ({ value: v, label: label(v) }))}
      onChange={(v) => update({ [key]: v } as SettingsPatch)}
    />
  );

  return (
    <div className="settings">
      <nav
        className="context-list"
        aria-label={t('settings.navLabel')}
        onKeyDown={(e) => arrowFocus(e)}
      >
        {SETTINGS_PAGES.map((p) => (
          <button
            key={p}
            type="button"
            className="list-item"
            aria-current={p === page ? 'page' : undefined}
            onClick={() => onPage(p)}
          >
            {t(`settings.${p}.title`)}
          </button>
        ))}
      </nav>
      {/* The key starts each page at its top. */}
      <div key={page} className="settings-page">
        {page === 'storage' ? (
          <StorageView
            damaged={damaged}
            locked={locked}
            onOpenConversations={onOpenConversations}
          />
        ) : page === 'providers' ? (
          providers
        ) : page === 'permissions' ? (
          permissions
        ) : page === 'updates' ? (
          <UpdatesPage settings={settings} update={update} />
        ) : page === 'about' ? (
          <AboutPage />
        ) : page === 'privacy' ? (
          <PrivacyPage settings={settings} update={update} />
        ) : page === 'notifications' ? (
          <div className="settings-column">
            <h1 className="page-title">{t('settings.notifications.title')}</h1>
            <p className="page-subtitle">{t('settings.notifications.subtitle')}</p>
            {(
              ['notifyDone', 'notifyApproval', 'notifyFailed', 'notifyCap', 'notifySound'] as const
            ).map((key) => (
              <Toggle
                key={key}
                label={t(`settings.notifications.${key}.label`)}
                hint={t(`settings.notifications.${key}.hint`)}
                checked={settings[key]}
                onChange={(on) => update({ [key]: on })}
              />
            ))}
          </div>
        ) : (
          <div className="settings-column">
            <h1 className="page-title">{t('settings.appearance.title')}</h1>
            <p className="page-subtitle">{t('settings.appearance.subtitle')}</p>
            {choice('theme', ['night', 'day', 'system'], (v) =>
              t(`settings.appearance.theme.${v}`),
            )}
            {choice('density', ['compact', 'comfortable'], (v) =>
              t(`settings.appearance.density.${v}`),
            )}
            {choice('textSize', [12, 13, 14, 16], String)}
            {choice('motion', ['system', 'reduce', 'full'], (v) =>
              t(`settings.appearance.motion.${v}`),
            )}
            {choice('providerTint', [true, false], (v) => t(v ? 'common.yes' : 'common.no'))}
            {choice('language', ['en', 'es'], (v) => t(`language.${v}`))}
            <ThemePreview />
          </div>
        )}
      </div>
    </div>
  );
}

/** Settings › privacy: the app lock (L01). Turning it on asks Windows Hello once, so it works. */
function PrivacyPage({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: SettingsPatch) => void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'idle' | 'verifying' | 'cancelled' | 'failed' | 'notSetUp'>(
    'idle',
  );
  const enable = () => {
    setStatus('verifying');
    window.orquel.lock.enable().then(
      (result) => setStatus(statusOf(result)),
      () => setStatus('failed'),
    );
  };
  return (
    <div className="settings-column">
      <h1 className="page-title">{t('settings.privacy.title')}</h1>
      <p className="page-subtitle">{t('settings.privacy.subtitle')}</p>
      <Toggle
        label={t('settings.privacy.lock.label')}
        hint={
          status === 'idle'
            ? t('settings.privacy.lock.hint')
            : t(status === 'verifying' ? 'lock.status.verifying' : `lock.status.${status}`)
        }
        checked={settings.lock}
        disabled={status === 'verifying'}
        onChange={(on) => (on ? enable() : update({ lock: false }))}
      />
      <Segmented
        label={t('settings.privacy.minutes.label')}
        hint={t('settings.privacy.minutes.hint')}
        value={settings.lockMinutes}
        options={([5, 15, 30, 60] as const).map((m) => ({
          value: m,
          label: t('settings.privacy.minutes.value', { count: m }),
        }))}
        onChange={(lockMinutes) => update({ lockMinutes })}
      />
      {settings.lock && (
        <div className="setting">
          <div className="setting-text">
            <span className="setting-label">{t('settings.privacy.now.label')}</span>
            <span className="setting-hint">{t('settings.privacy.now.hint')}</span>
          </div>
          <button
            type="button"
            className="button"
            onClick={() => void window.orquel.lock.lockNow()}
          >
            {t('settings.privacy.now.button')}
          </button>
        </div>
      )}
    </div>
  );
}

type Option<V> = { value: V; label: string };

/**
 * An on/off setting drawn as a switch. Chromium has no native `switch` yet: a checkbox with the
 * switch role and its own look (the attribute is kept for when it lands).
 */
export function Toggle(props: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="setting">
      <div className="setting-text">
        <label htmlFor={id} className="setting-label">
          {props.label}
        </label>
        <span id={`${id}-hint`} className="setting-hint">
          {props.hint}
        </span>
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="switch"
        {...{ switch: '' }}
        aria-describedby={`${id}-hint`}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </div>
  );
}

/** A labelled radio group drawn as joined segments; native radios give arrow keys and screen-reader roles. */
export function Segmented<V extends string | number | boolean>(props: {
  label: string;
  hint: string;
  value: V;
  options: Option<V>[];
  onChange: (v: V) => void;
  /** After the control, on the same row (e.g. a reset button). */
  aside?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="setting">
      <div className="setting-text">
        <span id={`${id}-label`} className="setting-label">
          {props.label}
        </span>
        <span id={`${id}-hint`} className="setting-hint">
          {props.hint}
        </span>
      </div>
      <div
        role="radiogroup"
        className="segmented"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
      >
        {props.options.map((o) => (
          <label key={String(o.value)} className="segment">
            <input
              type="radio"
              name={id}
              checked={o.value === props.value}
              onChange={() => props.onChange(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {props.aside}
    </div>
  );
}

function ThemePreview() {
  const { t } = useTranslation();
  return (
    <section className="preview" aria-label={t('settings.appearance.preview.label')}>
      {(['night', 'day'] as const).map((theme) => (
        <div key={theme} className="preview-half" data-theme={theme}>
          <p className="preview-caption">{t(`settings.appearance.preview.${theme}`)}</p>
          <p className="preview-line">
            <span className="tint-claude">claude</span> <span aria-hidden="true">›</span>{' '}
            <span className="live">▶</span> {t('settings.appearance.preview.sample')}
          </p>
        </div>
      ))}
    </section>
  );
}
