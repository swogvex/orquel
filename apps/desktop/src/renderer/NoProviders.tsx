import type { ProviderId } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { arrowFocus } from './keyboard';
import { PROVIDERS } from './providers';

/**
 * Shown instead of the chat while no account exists: why a key is needed, and the provider list.
 * Ollama is looked for once, so "use local models" is offered only when it is really running.
 */
export function NoProviders({ onConnect }: { onConnect: (p: ProviderId) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [query, setQuery] = useState('');
  const [ollama, setOllama] = useState<'checking' | 'found' | 'absent'>('checking');

  useEffect(() => {
    let live = true;
    window.orquel.accounts.test({ provider: 'ollama', key: null }).then(
      (r) => live && setOllama(r.ok ? 'found' : 'absent'),
      () => live && setOllama('absent'),
    );
    return () => {
      live = false;
    };
  }, []);

  const filtered = PROVIDERS.filter((p) =>
    `${p.name} ${p.family}`.includes(query.trim().toLowerCase()),
  );

  return (
    <div className="no-providers">
      <section className="no-providers-intro" aria-labelledby={`${id}-title`}>
        <p className="attention">
          <span aria-hidden="true">○ </span>
          {t('providers.none.status')}
        </p>
        <h1 id={`${id}-title`} className="hero-title">
          {t('providers.none.title')}
        </h1>
        <p className="mute">{t('providers.none.body')}</p>
        {ollama === 'found' && (
          <div className="note note-row">
            <span>{t('providers.none.ollamaFound')}</span>
            <button type="button" className="link" onClick={() => onConnect('ollama')}>
              {t('providers.none.useLocal')}
            </button>
          </div>
        )}
        <p className="mute small">{t('providers.none.noAccount')}</p>
      </section>

      <section className="no-providers-list" aria-labelledby={`${id}-list`}>
        <h2 id={`${id}-list`} className="section-title">
          {t('providers.none.listTitle')}
        </h2>
        <input
          className="field"
          type="search"
          aria-label={t('providers.search')}
          placeholder={t('providers.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // ↓ goes from the search box into the list of providers.
            if (e.key !== 'ArrowDown') return;
            e.preventDefault();
            document.querySelector<HTMLButtonElement>('.provider-rows button')?.focus();
          }}
        />
        <ul className="provider-rows" onKeyDown={(e) => arrowFocus(e)}>
          {filtered.map((p) => (
            <li key={p.id} className="provider-row">
              <span className={p.tint}>{p.name}</span>
              <span className="mute provider-row-note">
                {p.local
                  ? t(ollama === 'found' ? 'providers.none.localFound' : 'providers.none.localHint')
                  : t('providers.none.keyAt', { family: p.family, host: p.keyHost })}
              </span>
              <button
                type="button"
                className="button button-small"
                aria-label={t('providers.connectTo', { provider: p.name })}
                onClick={() => onConnect(p.id)}
              >
                {t('providers.connectShort')} <span aria-hidden="true">▸</span>
              </button>
            </li>
          ))}
          {!filtered.length && <li className="mute provider-row">{t('providers.noMatch')}</li>}
        </ul>
        <p className="mute small">{t('providers.none.more')}</p>
      </section>
    </div>
  );
}
