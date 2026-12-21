import type { AccountInfo, UsageAccount, UsageSummary } from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CapDialog } from './CapDialog';
import { Segmented } from './SettingsView';
import { LimitsText } from './ConnectDialog';
import { formatUsd, formatWhen } from './format';
import { formatTokens, providerOf, useAccounts } from './providers';

type Pace = 'cli' | 'free' | 'none' | 'reached' | 'warn' | 'fast' | 'ok';

/** Where an account stands this month; only real numbers decide it, never a guess. */
export function paceOf(account: AccountInfo, usage: UsageAccount | undefined): Pace {
  const meta = providerOf(account.provider);
  if (meta.cli) return 'cli';
  if (meta.local) return 'free';
  if (account.cap === null) return 'none';
  const month = usage?.month ?? 0;
  if (month >= account.cap) return 'reached';
  if (month >= (account.cap * account.capWarn) / 100) return 'warn';
  if ((usage?.projected ?? 0) > account.cap) return 'fast';
  return 'ok';
}

/** Spend per account: this month against its cap, the last 14 days, the pace and the API limits. */
export function SpendSection({
  onOpenAccount,
  priceHints,
  onPriceHints,
}: {
  onOpenAccount: (id: string) => void;
  priceHints: boolean;
  onPriceHints: (on: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [accounts, reloadAccounts] = useAccounts();
  const [summary, setSummary] = useState<UsageSummary | 'loading' | 'error'>('loading');
  const [capFor, setCapFor] = useState<AccountInfo | null>(null);
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    window.orquel.usage.summary().then(setSummary, () => setSummary('error'));
  }, []);
  useEffect(load, [load]);

  const usd = (n: number) => formatUsd(n, i18n.language);
  const ready = typeof summary === 'object' ? summary : null;
  const list = accounts.state === 'ok' ? accounts.data : [];

  const exportCsv = () => {
    setMessage('');
    window.orquel.usage.exportCsv().then(
      (saved) => saved && setMessage(t('usage.spend.exported')),
      () => setMessage(t('usage.spend.exportFailed')),
    );
  };

  return (
    <section className="spend" aria-labelledby={`${id}-title`}>
      <div className="section-head">
        <h2 id={`${id}-title`} className="section-title">
          {t('usage.spend.title')}
        </h2>
        <p role="status" className="status-line">
          {message}
        </p>
        <button
          type="button"
          className="button button-small section-tools"
          disabled={!ready}
          onClick={exportCsv}
        >
          {t('usage.spend.export')}
        </button>
      </div>
      <p className="setting-hint spend-hint">
        {t('usage.spend.hint', { date: ready?.pricesCheckedAt ?? '…' })}
      </p>

      <dl className="fact-cards spend-totals">
        <div className="fact-card">
          <dt className="mute">{t('usage.spend.month')}</dt>
          <dd className="spend-total">{ready ? usd(ready.month) : '…'}</dd>
        </div>
        <div className="fact-card">
          <dt className="mute">{t('usage.spend.today')}</dt>
          <dd className="spend-total">{ready ? usd(ready.today) : '…'}</dd>
        </div>
        <div className="fact-card">
          <dt className="mute">{t('usage.spend.tokensToday')}</dt>
          <dd className="spend-total">{ready ? formatTokens(ready.tokensToday) : '…'}</dd>
        </div>
      </dl>

      {summary === 'error' || accounts.state === 'error' ? (
        <div className="list-state">
          <p className="danger">{t('usage.spend.error')}</p>
          <button
            type="button"
            className="button"
            onClick={() => {
              load();
              void reloadAccounts();
            }}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : !ready || accounts.state === 'loading' ? (
        <p className="list-state" aria-busy="true">
          {t('usage.arena.loading')}
        </p>
      ) : list.length === 0 ? (
        <p className="list-state">{t('usage.spend.noAccounts')}</p>
      ) : (
        <ul className="spend-cards">
          {list.map((account) => (
            <SpendCard
              key={account.id}
              account={account}
              usage={ready.accounts.find((u) => u.accountId === account.id)}
              onCap={() => setCapFor(account)}
              onPreferred={() =>
                void window.orquel.accounts.setPreferred(account.id).then(reloadAccounts)
              }
              onOpen={() => onOpenAccount(account.id)}
              usd={usd}
              lang={i18n.language}
            />
          ))}
        </ul>
      )}

      {ready && list.length > 0 && (
        <div className="spend-policy">
          <Segmented
            label={t('usage.policy.label')}
            hint={t(`usage.policy.hint.${ready.capPolicy}`)}
            value={ready.capPolicy}
            options={(['pause', 'suggest', 'warn'] as const).map((p) => ({
              value: p,
              label: t(`usage.policy.${p}`),
            }))}
            onChange={(policy) => {
              setSummary({ ...ready, capPolicy: policy });
              window.orquel.usage.setPolicy(policy).catch(() => {
                setMessage(t('usage.policy.failed'));
                load();
              });
            }}
          />
          <Segmented
            label={t('usage.priceHints.label')}
            hint={t('usage.priceHints.hint')}
            value={priceHints ? 'on' : 'off'}
            options={(['on', 'off'] as const).map((v) => ({
              value: v,
              label: t(v === 'on' ? 'common.yes' : 'common.no'),
            }))}
            onChange={(v) => onPriceHints(v === 'on')}
          />
        </div>
      )}

      <CapDialog
        key={capFor?.id ?? ''}
        account={capFor}
        onClose={() => setCapFor(null)}
        onSaved={() => {
          void reloadAccounts();
          load();
          setMessage(t('usage.cap.saved'));
        }}
      />
    </section>
  );
}

function SpendCard({
  account,
  usage,
  onCap,
  onPreferred,
  onOpen,
  usd,
  lang,
}: {
  account: AccountInfo;
  usage: UsageAccount | undefined;
  onCap: () => void;
  onPreferred: () => void;
  onOpen: () => void;
  usd: (n: number) => string;
  lang: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const meta = providerOf(account.provider);
  const pace = paceOf(account, usage);
  const month = usage?.month ?? 0;
  const days = usage?.days ?? Array<number>(14).fill(0);
  const top = Math.max(...days);
  const paid = pace !== 'cli' && pace !== 'free';
  const level =
    pace === 'reached' ? 'danger' : pace === 'warn' || pace === 'fast' ? 'attention' : 'live';

  return (
    <li className="spend-card" aria-labelledby={`${id}-name`}>
      <div className="spend-row">
        <h3
          id={`${id}-name`}
          className="spend-name truncate"
          title={`${meta.name} · ${account.alias}`}
        >
          <span className={meta.tint}>{meta.name}</span> · {account.alias}
        </h3>
        <span
          className={`spend-pace nowrap ${pace === 'reached' ? 'danger' : pace === 'warn' || pace === 'fast' ? 'attention' : pace === 'ok' ? 'live' : 'mute'}`}
        >
          {pace === 'ok' && <span aria-hidden="true">● </span>}
          {(pace === 'warn' || pace === 'fast' || pace === 'reached') && (
            <span aria-hidden="true">[!] </span>
          )}
          {t(`usage.pace.${pace}`, {
            percent: account.cap ? Math.floor((month / account.cap) * 100) : 0,
          })}
        </span>
      </div>

      {/* One pattern for every fact: label at the start, value at the end, on a shared grid. */}
      <dl className="spend-list">
        <div className="spend-item">
          <dt>{t(pace === 'cli' ? 'usage.spend.tokensMonth' : 'usage.spend.monthLocal')}</dt>
          <dd className="spend-amount num">
            {pace === 'cli' ? (
              formatTokens(usage?.tokens ?? 0)
            ) : (
              <>
                <strong>{usd(month)}</strong>
                {account.cap !== null && <span className="mute"> / {usd(account.cap)}</span>}
              </>
            )}
          </dd>
        </div>
        <div className="spend-item spend-item-wide">
          {paid && account.cap !== null ? (
            <dd>
              <meter
                className={`spend-meter spend-meter-${level}`}
                min={0}
                max={account.cap}
                value={Math.min(month, account.cap)}
                aria-label={t('usage.spend.meter', { spent: usd(month), cap: usd(account.cap) })}
              />
            </dd>
          ) : (
            <dd className="small mute">
              {pace === 'cli'
                ? t('usage.spend.cliNote', { name: meta.name })
                : pace === 'free'
                  ? t('usage.spend.freeNote')
                  : t('usage.spend.noCapNote')}
            </dd>
          )}
        </div>
        {paid && (
          <div className="spend-item">
            <dt>{t('usage.spend.projected')}</dt>
            <dd className="num">
              {usage?.projected != null ? usd(usage.projected) : t('usage.spend.noPace')}
            </dd>
          </div>
        )}
        <div className="spend-item">
          <dt>{t('usage.spend.days')}</dt>
          <dd>
            <span
              className="spark"
              role="img"
              aria-label={t('usage.spend.daysLabel', {
                total: usd(days.reduce((a, b) => a + b, 0)),
                top: usd(top),
              })}
            >
              {days.map((d, i) => (
                <span
                  key={i}
                  className={d > 0 ? 'spark-bar' : 'spark-bar spark-empty'}
                  style={{
                    blockSize: top > 0 && d > 0 ? `${Math.max(12, (d / top) * 100)}%` : undefined,
                  }}
                />
              ))}
            </span>
          </dd>
        </div>
        {!meta.local && (
          <div className="spend-item">
            <dt>{t('usage.spend.limits')}</dt>
            <dd>
              {account.limits ? (
                <>
                  <LimitsText limits={account.limits} />
                  <span className="small mute spend-sub">
                    {t('providers.detail.readAt', {
                      when: formatWhen(account.limits.readAt, lang, t),
                    })}
                  </span>
                </>
              ) : (
                <span className="mute">{t('providers.limits.unknownShort')}</span>
              )}
            </dd>
          </div>
        )}
        <div className="spend-item">
          <dt>{t('usage.spend.requestsLabel')}</dt>
          <dd className="num">
            {usage?.requests ?? 0}
            {(usage?.unpriced ?? 0) > 0 && (
              <span className="small mute spend-sub">
                {t('usage.spend.unpriced', { count: usage?.unpriced ?? 0 })}
              </span>
            )}
          </dd>
        </div>
      </dl>

      <div className="spend-actions">
        {account.preferred ? (
          <span className="small mute nowrap">{t('providers.detail.preferred')}</span>
        ) : (
          <button type="button" className="button button-small" onClick={onPreferred}>
            {t('providers.detail.makePreferred')}
          </button>
        )}
        {paid && (
          <button type="button" className="button button-small" onClick={onCap}>
            {t(account.cap === null ? 'usage.cap.set' : 'usage.cap.change')}
          </button>
        )}
        <button type="button" className="link small spend-open" onClick={onOpen}>
          {t('usage.spend.openAccount')}
        </button>
      </div>
    </li>
  );
}
