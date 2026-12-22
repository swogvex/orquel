import type { AccountInfo, ModelInfo, ProviderId, Support } from '@orquel/ipc-contract';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { LimitsText } from './ConnectDialog';
import { arrowFocus } from './keyboard';
import { formatUsd, formatWhen } from './format';
import { CapDialog } from './CapDialog';
import { errorText, formatTokens, mainModels, PROVIDERS, providerOf } from './providers';

const GLYPH: Record<Support, string> = {
  supported: '✓',
  partial: '~',
  unsupported: '–',
  unknown: '?',
};

/** A capability mark with its meaning for screen readers. */
export function Cap({ value }: { value: Support }) {
  const { t } = useTranslation();
  return (
    <>
      <span aria-hidden="true" className={value === 'supported' ? 'live' : 'mute'}>
        {GLYPH[value]}
      </span>
      <span className="visually-hidden">{t(`providers.support.${value}`)}</span>
    </>
  );
}

export const CAP_COLUMNS = ['imageIn', 'files', 'tools', 'reasoning', 'webSearch'] as const;

type Props = {
  accounts: AccountInfo[];
  reload: () => Promise<void>;
  onConnect: (p?: ProviderId) => void;
  /** The account shown; undefined = the first one. Kept by the app so other pages can open one. */
  selected: string | undefined;
  onSelect: (id: string) => void;
};

/** Settings › providers: accounts grouped by provider, and the selected one's key, limits and models. */
export function ProvidersView({
  accounts,
  reload,
  onConnect,
  selected,
  onSelect: setSelected,
}: Props) {
  const { t } = useTranslation();
  const current = accounts.find((a) => a.id === selected) ?? accounts[0];
  const providers = new Set(accounts.map((a) => a.provider)).size;

  return (
    <div className="settings-column settings-column-wide">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('providers.title')}</h1>
          <p className="page-subtitle">
            {t('providers.counts', { providers, accounts: accounts.length })}
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="button button-primary" onClick={() => onConnect()}>
            <span aria-hidden="true">+ </span>
            {t('providers.connectProvider')}
          </button>
        </div>
      </header>

      <div className="providers-grid">
        <nav
          className="account-list"
          aria-label={t('providers.accountsLabel')}
          onKeyDown={(e) => arrowFocus(e)}
        >
          {PROVIDERS.filter((p) => accounts.some((a) => a.provider === p.id)).map((p) => (
            <div key={p.id} className="account-group">
              <p className={`account-group-name ${p.tint}`}>{p.name}</p>
              {accounts
                .filter((a) => a.provider === p.id)
                .map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className="list-item account-item"
                    aria-current={a.id === current?.id ? 'true' : undefined}
                    onClick={() => setSelected(a.id)}
                  >
                    <span className="truncate">{a.alias}</span>
                    {a.keyState === 'rejected' ? (
                      <span className="attention small nowrap">
                        {t('providers.keyRejectedShort')}
                      </span>
                    ) : (
                      a.preferred && (
                        <span className="mute small nowrap">{t('providers.preferredShort')}</span>
                      )
                    )}
                  </button>
                ))}
            </div>
          ))}
        </nav>
        {current && <AccountDetail key={current.id} account={current} reload={reload} />}
      </div>
    </div>
  );
}

function AccountDetail({ account, reload }: { account: AccountInfo; reload: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const meta = providerOf(account.provider);
  const [models, setModels] = useState<
    { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: ModelInfo[] }
  >({ state: 'loading' });
  const [status, setStatus] = useState({ text: '', error: false });
  const [testing, setTesting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [alias, setAlias] = useState(account.alias);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [changingKey, setChangingKey] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [editingCap, setEditingCap] = useState(false);

  const loadModels = (refresh: boolean) =>
    window.orquel.models.list(account.id, refresh).then(
      (data) => setModels({ state: 'ok', data }),
      () => setModels({ state: 'error' }),
    );
  useEffect(() => {
    void loadModels(false);
    // loadModels only depends on the account, which is this component's key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const testNow = () => {
    setTesting(true);
    setStatus({ text: '', error: false });
    window.orquel.accounts
      .test({ accountId: account.id })
      .then(
        (r) =>
          r.ok
            ? setStatus({
                text: `${t('providers.detail.testOk', { count: r.models })}${meta.local ? '' : ` · ${t('providers.detail.balanceNote')}`}`,
                error: false,
              })
            : setStatus({ text: errorText(t, r.error), error: true }),
        () => setStatus({ text: t('providers.error.server'), error: true }),
      )
      .finally(() => {
        setTesting(false);
        void reload();
        void loadModels(false);
      });
  };

  const rename = () => {
    const name = alias.trim();
    if (!name || name === account.alias) return setRenaming(false);
    window.orquel.accounts.rename(account.id, name).then(
      () => {
        setRenaming(false);
        void reload();
      },
      () => setStatus({ text: t('providers.detail.renameFailed'), error: true }),
    );
  };

  /** Tests the new key first; only a key the provider accepts replaces the saved one. */
  const replaceKey = () => {
    const key = newKey.trim();
    if (!key) return;
    setSavingKey(true);
    setStatus({ text: '', error: false });
    window.orquel.accounts
      .test({ provider: account.provider, key, baseUrl: account.baseUrl })
      .then(async (r) => {
        if (!r.ok) return setStatus({ text: errorText(t, r.error), error: true });
        await window.orquel.accounts.updateKey(account.id, key);
        setChangingKey(false);
        setNewKey('');
        setStatus({ text: t('providers.detail.keyReplaced'), error: false });
        void reload();
        void loadModels(true);
      })
      .catch(() => setStatus({ text: t('providers.connect.saveFailed'), error: true }))
      .finally(() => setSavingKey(false));
  };

  const allModels = models.state === 'ok' ? models.data : [];
  const liveModels = showAll ? allModels : mainModels(allModels);
  const hiddenCount = allModels.length - liveModels.length;
  const registryDate = allModels.find((m) => m.checkedAt)?.checkedAt;
  const anyLive = allModels.some((m) => m.source === 'live');

  return (
    <section className="account-detail" aria-labelledby={`${id}-title`}>
      <div className="page-head">
        <div className="page-head-text">
          <h2 id={`${id}-title`} className="detail-title">
            <span className={meta.tint}>{meta.name}</span> · {account.alias}
          </h2>
          <p className="page-subtitle">
            {account.preferred && `${t('providers.detail.preferred')} · `}
            {t('providers.detail.connected', {
              when: formatWhen(account.createdAt, i18n.language, t),
            })}
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button"
            aria-busy={testing}
            disabled={testing}
            onClick={testNow}
          >
            {t(testing ? 'providers.connect.testingShort' : 'providers.detail.test')}
          </button>
          {!account.preferred && (
            <button
              type="button"
              className="button"
              onClick={() => void window.orquel.accounts.setPreferred(account.id).then(reload)}
            >
              {t('providers.detail.makePreferred')}
            </button>
          )}
          {!meta.local && (
            <button
              type="button"
              className="button"
              aria-expanded={changingKey}
              onClick={() => setChangingKey((v) => !v)}
            >
              {t('providers.detail.changeKey')}
            </button>
          )}
          <button
            type="button"
            className="button"
            aria-expanded={renaming}
            onClick={() => setRenaming((v) => !v)}
          >
            {t('providers.detail.rename')}
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => setConfirmDisconnect(true)}
          >
            {t('providers.detail.disconnect')}
          </button>
        </div>
      </div>
      <p role="status" className={status.error ? 'status-line danger' : 'status-line'}>
        {status.text}
      </p>

      {account.keyState === 'rejected' && (
        <div className="error-box" role="alert">
          <p className="attention">{t('providers.detail.keyRejected')}</p>
          <p className="mute">{t('providers.detail.keyRejectedHint')}</p>
        </div>
      )}

      {changingKey && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            replaceKey();
          }}
        >
          <label className="field-label" htmlFor={`${id}-key`}>
            {t('providers.detail.newKey')}
          </label>
          <input
            id={`${id}-key`}
            className="field"
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
          />
          <button
            type="submit"
            className="button button-primary"
            aria-busy={savingKey}
            disabled={savingKey || newKey.trim().length < 8}
          >
            {t(savingKey ? 'providers.connect.testingShort' : 'providers.detail.testAndSave')}
          </button>
        </form>
      )}

      {renaming && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
        >
          <label className="field-label" htmlFor={`${id}-alias`}>
            {t('providers.connect.aliasLabel')}
          </label>
          <input
            id={`${id}-alias`}
            className="field"
            maxLength={40}
            autoFocus
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
          />
          <button type="submit" className="button button-primary">
            {t('providers.detail.save')}
          </button>
        </form>
      )}

      {meta.local ? (
        <dl className="fact-cards">
          <div className="fact-card">
            <dt className="mute">{t('providers.detail.where')}</dt>
            <dd>{t('providers.detail.localWhere')}</dd>
            <dd className="mute small">
              {meta.cli
                ? t('providers.cli.where', { name: meta.name })
                : t('providers.detail.localNote')}
            </dd>
          </div>
          {meta.cli && (
            <div className="fact-card">
              <dt className="mute">{t('providers.detail.limits')}</dt>
              <dd>{t('providers.cli.limits')}</dd>
              <dd className="mute small">{t('providers.cli.planNote')}</dd>
            </div>
          )}
        </dl>
      ) : (
        <dl className="fact-cards">
          <div className="fact-card">
            <dt className="mute">{t('providers.detail.key')}</dt>
            <dd>{account.keyHint ? `••••${account.keyHint}` : t('providers.detail.noKey')}</dd>
            <dd className="mute small">
              {account.keyHint
                ? t('providers.detail.keyStored')
                : t('providers.detail.noKeyNeeded')}
            </dd>
          </div>
          {account.baseUrl && (
            <div className="fact-card">
              <dt className="mute">{t('providers.detail.address')}</dt>
              <dd className="address">
                {/* Breaks only after "/" or ":", never inside a host or a port number. */}
                {account.baseUrl.split(/(?<=[/:])/).map((part, i) => (
                  <span key={i}>
                    {part}
                    <wbr />
                  </span>
                ))}
              </dd>
              <dd className="mute small">{t('providers.detail.addressNote')}</dd>
            </div>
          )}
          <div className="fact-card">
            <dt className="mute">{t('providers.detail.limits')}</dt>
            <dd>
              {account.limits ? (
                <LimitsText limits={account.limits} />
              ) : (
                t('providers.limits.unknownShort')
              )}
            </dd>
            <dd className="mute small">
              {account.limits
                ? t('providers.detail.readAt', {
                    when: formatWhen(account.limits.readAt, i18n.language, t),
                  })
                : t('providers.limits.unknown')}
            </dd>
          </div>
          <div className="fact-card">
            <dt className="mute">{t('usage.cap.card')}</dt>
            <dd>
              {account.cap === null
                ? t('usage.cap.noneShort')
                : t('usage.cap.perMonth', { amount: formatUsd(account.cap, i18n.language) })}
            </dd>
            <dd className="mute small">
              {account.cap !== null && `${t('usage.cap.warnAt', { percent: account.capWarn })} · `}
              <button type="button" className="link" onClick={() => setEditingCap(true)}>
                {t(account.cap === null ? 'usage.cap.set' : 'usage.cap.change')}
              </button>
            </dd>
          </div>
        </dl>
      )}
      <CapDialog
        key={editingCap ? account.id : ''}
        account={editingCap ? account : null}
        onClose={() => setEditingCap(false)}
        onSaved={() => void reload()}
      />

      <div className="section-head">
        <h3 className="section-title">{t('providers.detail.models')}</h3>
        <span className="section-tools">
          {(hiddenCount > 0 || showAll) && (
            <button
              type="button"
              className="button button-small"
              aria-pressed={showAll}
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? t('palette.showMain') : t('palette.showAll', { count: hiddenCount })}
            </button>
          )}
        </span>
        <span className="mute small source-note">
          {anyLive && t('providers.detail.sourceLive')}
          {anyLive && registryDate && ' · '}
          {registryDate && t('providers.detail.sourceRegistry', { date: registryDate })}
        </span>
      </div>
      {models.state === 'loading' && <p className="mute">{t('providers.detail.loadingModels')}</p>}
      {models.state === 'error' && (
        <p className="danger">
          {t('providers.detail.modelsFailed')}{' '}
          <button type="button" className="link" onClick={() => void loadModels(true)}>
            {t('common.retry')}
          </button>
        </p>
      )}
      {models.state === 'ok' && !allModels.length && (
        <p className="mute">
          {meta.local ? t('palette.noLocalModels') : t('providers.detail.noModels')}
        </p>
      )}
      {liveModels.length > 0 && (
        // Its own scroll block with a fixed header, so a long list never pushes the page.
        <div
          className="table-scroll models-scroll"
          tabIndex={0}
          aria-label={t('providers.detail.models')}
        >
          <table className="models-table">
            <thead>
              <tr>
                <th scope="col">{t('providers.col.model')}</th>
                <th scope="col" className="num">
                  {t('providers.col.context')}
                </th>
                {CAP_COLUMNS.map((c) => (
                  <th key={c} scope="col" className="cap">
                    {/* Short label like the palette, so the table fits; the full name is in the tooltip. */}
                    <abbr title={t(`providers.col.${c}`)} aria-label={t(`providers.col.${c}`)}>
                      {t(`palette.capShort.${c}`)}
                    </abbr>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {liveModels.map((m) => (
                <tr key={m.id}>
                  <th scope="row" title={m.id}>
                    {m.name}
                    {m.free && <span className="tag">{t('palette.free')}</span>}
                  </th>
                  <td className="num">{formatTokens(m.contextTokens)}</td>
                  {CAP_COLUMNS.map((c) => (
                    <td key={c} className="cap">
                      <Cap value={m[c]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Legend />

      <ConfirmDialog
        open={confirmDisconnect}
        title={t('providers.disconnect.title', { name: `${meta.name} · ${account.alias}` })}
        confirmLabel={t('providers.detail.disconnect')}
        onConfirm={() =>
          window.orquel.accounts.disconnect(account.id).then(() => {
            setConfirmDisconnect(false);
            void reload();
          })
        }
        onClose={() => setConfirmDisconnect(false)}
      >
        <p>{t('providers.disconnect.body')}</p>
      </ConfirmDialog>
    </section>
  );
}

export function Legend() {
  const { t } = useTranslation();
  return (
    <p className="legend mute small">
      {(Object.keys(GLYPH) as Support[]).map((s) => (
        <span key={s}>
          <span aria-hidden="true">{GLYPH[s]}</span> {t(`providers.support.${s}`)}
        </span>
      ))}
    </p>
  );
}
