import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAccess } from './access';
import type { About, ActivateResult, LicenceStatus } from '../shared/licence';

type Message = 'idle' | 'checking' | 'empty' | Extract<ActivateResult, { ok: false }>['error'];

/**
 * Settings › about (L04 in the beta): the version and the licence on this PC. The key is checked
 * offline in main. From launch on it also says what is left of the trial, or that this is free mode.
 */
export function AboutPage() {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [about, setAbout] = useState<About | null>(null);
  const [key, setKey] = useState('');
  const [message, setMessage] = useState<Message>('idle');
  const [done, setDone] = useState<LicenceStatus | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // After a refused key, focus goes back to the field so its error is read with it.
  const refuse = (m: Message) => {
    setMessage(m);
    field.current?.focus();
  };

  useEffect(() => {
    let live = true;
    void window.orquel.about.get().then((a) => live && setAbout(a));
    return () => {
      live = false;
    };
  }, []);

  const date = (day: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      Date.parse(`${day}T00:00:00Z`),
    );
  const kindOf = (licence: LicenceStatus) =>
    licence.state === 'none' ? '' : t(`settings.about.licence.kind.${licence.kind}`);

  const activate = (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return refuse('empty');
    setMessage('checking');
    setDone(null);
    window.orquel.about.activate(key).then(
      (result) => {
        if (!result.ok) return refuse(result.error);
        setMessage('idle');
        setDone(result.licence);
        setKey('');
        setAbout((a) => a && { ...a, licence: result.licence });
      },
      () => refuse('invalid'),
    );
  };

  const access = useAccess();
  // From launch on, without a working key: the trial or free mode, and what that means.
  const unpaid = access.mode === 'trial' || access.mode === 'free' ? access.mode : null;
  const licence = about?.licence;
  const bad = message === 'invalid' || message === 'expired' || message === 'empty';
  const status =
    done && done.state !== 'none'
      ? t('settings.about.key.done', { kind: kindOf(done) })
      : message === 'idle'
        ? ''
        : message === 'checking'
          ? t('settings.about.key.checking')
          : t(`settings.about.key.${message}`);

  return (
    <div className="settings-column">
      <h1 className="page-title">{t('settings.about.title')}</h1>
      <p className="page-subtitle">{t('settings.about.subtitle')}</p>

      <div className="setting">
        <span className="setting-label">{t('settings.about.version.label')}</span>
        <span className="setting-value">
          {about ? t('settings.about.version.beta', { version: about.version }) : ''}
        </span>
      </div>

      <div className="setting">
        <div className="setting-text">
          <span className="setting-label">{t('settings.about.licence.label')}</span>
          <span className="setting-hint">
            {!licence
              ? ''
              : licence.state !== 'active' && unpaid
                ? t(`settings.about.licence.${unpaid}Hint`)
                : licence.state === 'none'
                  ? t('settings.about.licence.noneHint')
                  : licence.state === 'expired'
                    ? t('settings.about.licence.expiredHint')
                    : [
                        licence.masked,
                        t('settings.about.licence.issued', { date: date(licence.issued) }),
                        licence.expires
                          ? t('settings.about.licence.until', { date: date(licence.expires) })
                          : t('settings.about.licence.forever'),
                      ].map((part, i) => (
                        // Each fact on one piece: lines break between them, never inside a date.
                        <Fragment key={part}>
                          {i > 0 && ' · '}
                          <span className="nowrap">{part}</span>
                        </Fragment>
                      ))}
          </span>
        </div>
        <span className="setting-value" data-state={licence?.state}>
          {!licence
            ? ''
            : licence.state === 'none'
              ? unpaid
                ? t(`settings.about.licence.${unpaid}`, { count: access.daysLeft })
                : t('settings.about.licence.none')
              : licence.state === 'expired'
                ? t('settings.about.licence.expired', { date: date(licence.expires ?? '') })
                : t('settings.about.licence.active', { kind: kindOf(licence) })}
        </span>
      </div>

      <form className="licence-form" onSubmit={activate} noValidate>
        <div className="setting-text">
          <label className="setting-label" htmlFor={`${id}-key`}>
            {t('settings.about.key.label')}
          </label>
          <span id={`${id}-hint`} className="setting-hint">
            {t('settings.about.key.hint')}
          </span>
        </div>
        <textarea
          ref={field}
          id={`${id}-key`}
          className="field licence-key"
          rows={3}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={400}
          placeholder="ORQL-…"
          aria-invalid={bad ? true : undefined}
          aria-describedby={`${id}-hint ${id}-status`}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            if (message !== 'checking') setMessage('idle');
            setDone(null);
          }}
          // No line breaks in a key: Enter activates (not while an IME composes).
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) activate(e);
          }}
        />
        <p
          id={`${id}-status`}
          className="licence-status"
          role="status"
          data-tone={done ? 'ok' : bad ? 'bad' : undefined}
        >
          {about && !about.ready ? t('settings.about.key.notReady') : status}
        </p>
        <div className="licence-actions">
          <button
            type="submit"
            className="button button-primary"
            disabled={!about?.ready || message === 'checking'}
          >
            {t('settings.about.key.activate')}
          </button>
        </div>
        <p className="setting-hint">{t('settings.about.offline')}</p>
      </form>
    </div>
  );
}
