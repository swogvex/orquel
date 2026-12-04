import type { ProviderId } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { arrowFocus } from './keyboard';
import { PROVIDERS, searchText } from './providers';

/**
 * Shown instead of the chat while no account exists: why a key is needed, and the provider list.
 * Local runtimes are looked for once, so "use local models" is offered only when one really runs.
 */
export function NoProviders({ onConnect }: { onConnect: (p: ProviderId) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [query, setQuery] = useState('');
  // Local runtimes found running on this PC (Ollama, LM Studio).
  const [running, setRunning] = useState<ProviderId[]>([]);

  useEffect(() => {
    let live = true;
    for (const p of PROVIDERS.filter((x) => x.local))
      window.orquel.accounts.test({ provider: p.id, key: null, baseUrl: null }).then(
        (r) => live && r.ok && setRunning((ids) => [...ids, p.id]),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, []);
  // Claude Code is the user's plan, not a local model: it gets its own line.
  const firstLocal = PROVIDERS.find((p) => p.id !== 'claude-code' && running.includes(p.id));
  const planReady = running.includes('claude-code');

  const filtered = PROVIDERS.filter((p) => searchText(p, t).includes(query.trim().toLowerCase()));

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
        {firstLocal && (
          <div className="note note-row">
            <span>{t('providers.none.localRunning', { provider: firstLocal.name })}</span>
            <button type="button" className="link" onClick={() => onConnect(firstLocal.id)}>
              {t('providers.none.useLocal')}
            </button>
          </div>
        )}
        {planReady && (
          <div className="note note-row">
            <span>{t('providers.none.planReady')}</span>
            <button type="button" className="link" onClick={() => onConnect('claude-code')}>
              {t('providers.none.usePlan')}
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
                {p.id === 'claude-code'
                  ? t(running.includes(p.id) ? 'providers.none.cliFound' : 'providers.none.cliAt', {
                      family: t(`providers.family.${p.id}`),
                      host: p.keyHost,
                    })
                  : p.local
                    ? t(
                        running.includes(p.id)
                          ? 'providers.none.localFound'
                          : 'providers.none.localHint',
                      )
                    : p.keyNeed === 'optional'
                      ? t('providers.family.custom')
                      : t('providers.none.keyAt', {
                          family: t(`providers.family.${p.id}`),
                          host: p.keyHost,
                        })}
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
