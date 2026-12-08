import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: string[] };

/**
 * The commands agents may run without asking (one list for every scope). An entry matches a command
 * that starts with it; installs, inline code, the network and consoles are refused by the core.
 */
export function AllowlistEditor() {
  const { t } = useTranslation();
  const id = useId();
  const [list, setList] = useState<Load>({ state: 'loading' });
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState({ text: '', error: false });

  const load = () =>
    window.orquel.allowlist.list().then(
      (data) => setList({ state: 'ok', data }),
      () => setList({ state: 'error' }),
    );
  useEffect(() => void load(), []);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const entry = draft.trim().replace(/\s+/g, ' ');
    if (!entry) return;
    window.orquel.allowlist.add(entry).then(
      (data) => {
        setList({ state: 'ok', data });
        setDraft('');
        setMessage({ text: t('allowlist.added', { entry }), error: false });
      },
      () => setMessage({ text: t('allowlist.refused'), error: true }),
    );
  };
  // The box filters the list as the person types: over a hundred entries stay easy to scan.
  const query = draft.trim().replace(/\s+/g, ' ').toLowerCase();
  const shown = list.state === 'ok' ? list.data.filter((e) => e.toLowerCase().includes(query)) : [];
  const remove = (entry: string) =>
    window.orquel.allowlist.remove(entry).then(
      (data) => {
        setList({ state: 'ok', data });
        setMessage({ text: t('allowlist.removed', { entry }), error: false });
      },
      () => setMessage({ text: t('allowlist.failed'), error: true }),
    );

  return (
    <section className="allowlist" aria-labelledby={`${id}-title`}>
      <div className="section-head">
        <h2 id={`${id}-title`} className="section-title">
          {t('allowlist.title')}
        </h2>
        <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
          {message.text}
        </p>
      </div>
      <p className="setting-hint">{t('allowlist.hint')}</p>
      <form className="allowlist-add" onSubmit={add}>
        <label className="visually-hidden" htmlFor={`${id}-entry`}>
          {t('allowlist.newLabel')}
        </label>
        <input
          id={`${id}-entry`}
          className="field"
          value={draft}
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('allowlist.placeholder')}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="button" disabled={!draft.trim()}>
          {t('allowlist.add')}
        </button>
      </form>
      {list.state === 'loading' && (
        <p className="list-state" aria-busy="true">
          {t('allowlist.loading')}
        </p>
      )}
      {list.state === 'error' && (
        <div className="list-state">
          <p className="danger">{t('allowlist.error')}</p>
          <button type="button" className="button" onClick={() => void load()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {list.state === 'ok' && list.data.length === 0 && (
        <p className="list-state mute">{t('allowlist.empty')}</p>
      )}
      {list.state === 'ok' && list.data.length > 0 && shown.length === 0 && (
        <p className="list-state mute">{t('allowlist.noMatch')}</p>
      )}
      {shown.length > 0 && (
        <ul
          className="allowlist-entries"
          aria-label={t('allowlist.count', { count: shown.length })}
        >
          {shown.map((entry) => (
            <li key={entry} className="allowlist-entry">
              <code className="truncate" title={entry}>
                {entry}
              </code>
              <button
                type="button"
                className="button button-small"
                aria-label={t('allowlist.removeLabel', { entry })}
                onClick={() => void remove(entry)}
              >
                {t('allowlist.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
