import type { ArenaStats } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { PROVIDERS } from './providers';
import { SpendSection } from './SpendSection';

/**
 * Usage and spend: each account's spend this month (local estimate from list prices) against its
 * cap, then the personal arena: which model's answer you kept when comparing, out of how many
 * comparisons it took part in, with all choices or the blind ones only.
 */
export function UsageView({
  onCompare,
  onOpenAccount,
  priceHints,
  onPriceHints,
}: {
  onCompare: () => void;
  onOpenAccount: (accountId: string) => void;
  priceHints: boolean;
  onPriceHints: (on: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [blindOnly, setBlindOnly] = useState(false);
  const [stats, setStats] = useState<ArenaStats | 'loading' | 'error'>('loading');
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState('');

  const load = (blind = blindOnly) => {
    window.orquel.arena.stats(blind).then(setStats, () => setStats('error'));
  };
  useEffect(() => {
    let current = true;
    window.orquel.arena.stats(blindOnly).then(
      (s) => current && setStats(s),
      () => current && setStats('error'),
    );
    return () => {
      current = false;
    };
  }, [blindOnly]);

  const ready = typeof stats === 'object' ? stats : null;
  const percent = (picked: number, compared: number) => Math.round((picked / compared) * 100);
  const number = (n: number) => n.toLocaleString(i18n.language);

  return (
    <div className="settings-column settings-column-wide">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('usage.title')}</h1>
          <p className="page-subtitle">{t('usage.subtitle')}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="button" onClick={onCompare}>
            {t('usage.compare')}
          </button>
        </div>
      </header>

      <div className="usage-spend">
        <SpendSection
          onOpenAccount={onOpenAccount}
          priceHints={priceHints}
          onPriceHints={onPriceHints}
        />
      </div>

      <div className="page-grid">
        <section aria-labelledby={`${id}-arena`}>
          <div className="section-head">
            <h2 id={`${id}-arena`} className="section-title">
              {t('usage.arena.title')}
            </h2>
            <div
              role="radiogroup"
              className="segmented segmented-small"
              aria-label={t('usage.arena.filter')}
            >
              {([false, true] as const).map((value) => (
                <label key={String(value)} className="segment">
                  <input
                    type="radio"
                    name={`${id}-filter`}
                    checked={blindOnly === value}
                    onChange={() => setBlindOnly(value)}
                  />
                  <span>{t(value ? 'usage.arena.blindOnly' : 'usage.arena.all')}</span>
                </label>
              ))}
            </div>
          </div>
          <p className="setting-hint arena-hint">{t('usage.arena.hint')}</p>

          {stats === 'loading' ? (
            <p className="list-state" aria-busy="true">
              {t('usage.arena.loading')}
            </p>
          ) : stats === 'error' ? (
            <div className="list-state">
              <p className="danger">{t('usage.arena.error')}</p>
              <button type="button" className="button" onClick={() => load()}>
                {t('common.retry')}
              </button>
            </div>
          ) : stats.rows.length === 0 ? (
            <div className="list-state">
              <p>
                {t(blindOnly && stats.choices > 0 ? 'usage.arena.noBlind' : 'usage.arena.empty')}
              </p>
            </div>
          ) : (
            <div className="table-scroll models-scroll arena-scroll">
              <table className="models-table arena-table">
                <caption className="visually-hidden">{t('usage.arena.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('usage.arena.col.model')}</th>
                    <th scope="col" className="num">
                      {t('usage.arena.col.kept')}
                    </th>
                    <th scope="col" className="num">
                      {t('usage.arena.col.compared')}
                    </th>
                    <th scope="col" className="num">
                      {t('usage.arena.col.rate')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stats.rows.map((row) => {
                    // A provider this version does not know shows its id, never another's name.
                    const meta = PROVIDERS.find((p) => p.id === row.provider);
                    const rate = percent(row.picked, row.compared);
                    return (
                      <tr key={`${row.provider}/${row.model}`}>
                        <th scope="row" className="arena-model" title={row.model}>
                          <span className={meta?.tint}>{meta?.name ?? row.provider}</span>
                          <span className="mute" aria-hidden="true">
                            {' · '}
                          </span>
                          <span className="visually-hidden">, </span>
                          {row.name}
                        </th>
                        <td className="num">{number(row.picked)}</td>
                        <td className="num">{number(row.compared)}</td>
                        <td className="num">
                          <span className="rate">
                            <span className="rate-bar" aria-hidden="true">
                              <span style={{ inlineSize: `${rate}%` }} />
                            </span>
                            <span className="rate-value">
                              {t('usage.arena.percent', { value: rate })}
                            </span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="page-side">
          <section aria-labelledby={`${id}-summary`}>
            <div className="section-head">
              <h2 id={`${id}-summary`} className="section-title">
                {t('usage.summary.title')}
              </h2>
            </div>
            <dl className="facts">
              <div className="fact">
                <dt>{t('usage.summary.choices')}</dt>
                <dd className="num">{ready ? number(ready.choices) : '…'}</dd>
              </div>
              <div className="fact">
                <dt>{t('usage.summary.blind')}</dt>
                <dd className="num">{ready ? number(ready.blind) : '…'}</dd>
              </div>
              <div className="fact">
                <dt>{t('usage.summary.models')}</dt>
                <dd className="num">{ready ? number(ready.rows.length) : '…'}</dd>
              </div>
            </dl>
          </section>
          <section aria-labelledby={`${id}-manage`}>
            <div className="section-head">
              <h2 id={`${id}-manage`} className="section-title">
                {t('usage.manage.title')}
              </h2>
              <p role="status" className="status-line">
                {message}
              </p>
            </div>
            <p className="setting-hint">{t('usage.manage.hint')}</p>
            <button
              type="button"
              className="button arena-clear"
              disabled={!ready || ready.choices === 0}
              onClick={() => setClearing(true)}
            >
              {t('usage.manage.clear')}
            </button>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={clearing}
        title={t('usage.manage.confirmTitle')}
        confirmLabel={t('usage.manage.clear')}
        onConfirm={async () => {
          await window.orquel.arena.clear();
          setClearing(false);
          setMessage(t('usage.manage.cleared'));
          load();
        }}
        onClose={() => setClearing(false)}
      >
        <p>{t('usage.manage.confirmBody', { count: ready?.choices ?? 0 })}</p>
      </ConfirmDialog>
    </div>
  );
}
