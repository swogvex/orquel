import type { UpdatePlan } from '@orquel/ipc-contract';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Settings, SettingsPatch } from '../shared/settings';
import type { Updates } from '../shared/updates';
import { formatWhen } from './format';
import { Markdown } from './markdown';
import { Toggle } from './SettingsView';

export function useUpdates(): Updates | null {
  const [updates, setUpdates] = useState<Updates | null>(null);
  useEffect(() => window.orquel.updates.onChange(setUpdates), []);
  return updates;
}

/** Settings › updates: what this PC has, what is new, and when to install it. */
export function UpdatesPage({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: SettingsPatch) => void;
}) {
  const { t, i18n } = useTranslation();
  const updates = useUpdates();
  const [busy, setBusy] = useState(false);
  const plan = (choice: UpdatePlan) =>
    window.orquel.updates.plan(choice).then(
      (result) => setBusy(result === 'busy'),
      () => setBusy(false),
    );

  const state = updates?.state ?? 'idle';
  const version = updates?.next?.version ?? '';
  const waiting = state === 'ready' || state === 'closing';
  const hint =
    state === 'ready' && busy ? 'busy' : state === 'ready' && updates?.onQuit ? 'onQuit' : state;

  return (
    <div className="settings-column">
      <h1 className="page-title">{t('settings.updates.title')}</h1>
      <p className="page-subtitle">{t('settings.updates.subtitle')}</p>

      <div className="setting">
        <span className="setting-label">{t('settings.updates.version.label')}</span>
        <span className="setting-value">
          {updates ? t('settings.about.version.beta', { version: updates.version }) : ''}
        </span>
      </div>

      <div className="setting update-row">
        <div className="setting-text">
          <span className="setting-label" role="status">
            {updates ? t(`settings.updates.state.${state}`, { version }) : ''}
          </span>
          <span
            className={state === 'untrusted' ? 'setting-hint danger' : 'setting-hint'}
            // The percentage changes too often to be read out.
            role={state === 'downloading' ? undefined : 'status'}
          >
            {updates
              ? t(`settings.updates.hint.${hint}`, {
                  percent: updates.percent,
                  when: updates.checkedAt ? formatWhen(updates.checkedAt, i18n.language, t) : '',
                })
              : ''}
          </span>
        </div>
        <div className="update-actions">
          {waiting ? (
            <>
              <button
                type="button"
                className="button"
                disabled={state === 'closing'}
                onClick={() => void plan(updates?.onQuit ? 'cancel' : 'quit')}
              >
                {t(updates?.onQuit ? 'settings.updates.cancel' : 'settings.updates.quit')}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={state === 'closing'}
                onClick={() => void plan('now')}
              >
                {t('settings.updates.now')}
              </button>
            </>
          ) : (
            state !== 'off' && (
              <button
                // Never reused as "when I close": a second Enter here would choose to install.
                key="check"
                type="button"
                className="button"
                disabled={!updates || state === 'checking' || state === 'downloading'}
                onClick={() => void window.orquel.updates.check()}
              >
                {t('settings.updates.check')}
              </button>
            )
          )}
        </div>
      </div>

      <Toggle
        label={t('settings.updates.auto.label')}
        hint={t('settings.updates.auto.hint')}
        checked={settings.autoUpdate}
        disabled={state === 'off'}
        onChange={(autoUpdate) => update({ autoUpdate })}
      />

      <p className="setting-hint update-privacy">{t('settings.updates.privacy')}</p>

      {updates?.next && (
        <section className="update-notes" aria-labelledby="update-notes">
          <h2 id="update-notes" className="section-title">
            {t('settings.updates.notes', { version })}
          </h2>
          <div className="md">
            <Markdown source={updates.next.notes[i18n.language === 'es' ? 'es' : 'en']} />
          </div>
        </section>
      )}
    </div>
  );
}
