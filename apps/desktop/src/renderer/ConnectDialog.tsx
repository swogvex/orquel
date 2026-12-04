import type { AccountInfo, ProviderId, TestResult } from '@orquel/ipc-contract';
import { QWEN_REGION_URLS, type QwenRegion } from './providers';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { wrap } from './keyboard';
import { errorText, formatCount, PROVIDERS, providerOf, searchText } from './providers';

type Step = 'provider' | 'key' | 'done';
/** Same rule as the contract's ApiKey (kept here so the page does not ship the schema library). */
const KEY_SHAPE = /^[!-~]{8,512}$/;
/** First check of an address (main and core check it for real): https, or plain http on this PC. */
const URL_SHAPE = /^(https:\/\/[^\s/]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)(\/\S*)?$/;
type Test = { state: 'idle' } | { state: 'testing' } | { state: 'done'; result: TestResult };

type Props = {
  /** Pre-selects a provider and starts at its key step. */
  initialProvider?: ProviderId | undefined;
  accounts: AccountInfo[];
  onConnected: () => void;
  onClose: () => void;
};

/**
 * Connect a provider in three steps: choose, key (tested by listing models), name. Nothing is
 * saved until the last step. Mounted only while open, so every opening starts fresh. A native
 * modal: focus stays inside, Esc closes, focus returns.
 */
export function ConnectDialog({ initialProvider, accounts, onConnected, onClose }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const startsLocal = initialProvider !== undefined && providerOf(initialProvider).local;
  const [step, setStep] = useState<Step>(initialProvider ? 'key' : 'provider');
  const [provider, setProvider] = useState<ProviderId>(initialProvider ?? 'anthropic');
  const [query, setQuery] = useState('');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState<Test>({ state: startsLocal ? 'testing' : 'idle' });
  const localAlias = (p: ProviderId) =>
    t(p === 'claude-code' ? 'providers.cli.alias' : 'providers.connect.localAlias');
  const [alias, setAlias] = useState(
    startsLocal && initialProvider ? localAlias(initialProvider) : '',
  );
  const [preferred, setPreferred] = useState(true);
  const [saving, setSaving] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [region, setRegion] = useState<QwenRegion | 'workspace'>('singapore');
  const [workspaceUrl, setWorkspaceUrl] = useState('');
  const [endpoint, setEndpoint] = useState('');
  // A test answered after "back" or close belongs to a previous attempt: ignore it.
  const attempt = useRef(0);

  const meta = providerOf(provider);
  const hasOthers = accounts.some((a) => a.provider === provider);

  const reset = (to: Step, p: ProviderId = provider) => {
    attempt.current++;
    setStep(to);
    setProvider(p);
    setKey('');
    setShowKey(false);
    setTest({ state: 'idle' });
    setAlias(providerOf(p).local ? localAlias(p) : '');
    setPreferred(true);
    setSaving('idle');
    setEndpoint('');
  };

  // Where this account talks to: Qwen's region (or workspace host), a custom endpoint, or fixed.
  const baseUrl =
    meta.address === 'region'
      ? region === 'workspace'
        ? workspaceUrl.trim()
        : QWEN_REGION_URLS[region]
      : meta.address === 'custom'
        ? endpoint.trim()
        : null;
  const urlOk = baseUrl === null || URL_SHAPE.test(baseUrl);
  const keyValue = key.trim() || null;
  // An optional key may stay empty; a typed key always needs the right shape.
  const keyOk = meta.keyNeed === 'optional' && !key.trim() ? true : KEY_SHAPE.test(key.trim());

  /** Asks the core to list models with this key; only the latest attempt's answer is used. */
  const request = (p: ProviderId, k: string | null, url: string | null = null) => {
    const mine = ++attempt.current;
    window.orquel.accounts
      .test({ provider: p, key: k, baseUrl: url })
      .catch((): TestResult => ({
        ok: false,
        error: { kind: 'server', status: null, retryAfterMs: null },
      }))
      .then((result) => {
        if (attempt.current !== mine) return;
        setTest({ state: 'done', result });
        if (result.ok) setStep('done');
      });
  };
  const runTest = (p: ProviderId, k: string | null, url: string | null = null) => {
    setTest({ state: 'testing' });
    request(p, k, url);
  };

  useEffect(() => {
    ref.current?.showModal();
    // showModal focuses the first control (the × button); start in the first field instead.
    ref.current?.querySelector<HTMLElement>('.connect-form input')?.focus();
    if (initialProvider && providerOf(initialProvider).local) request(initialProvider, null);
    // Once, when mounted (opened).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const next = () => {
    if (step === 'provider') {
      reset('key');
      if (meta.local) runTest(provider, null);
    } else if (step === 'key' && !meta.local && keyOk && urlOk)
      runTest(provider, keyValue, baseUrl);
  };

  const save = (then: 'close' | 'another') => {
    const name = alias.trim() || t('providers.connect.defaultAlias');
    setSaving('busy');
    window.orquel.accounts
      .connect({ provider, alias: name, key: meta.local ? null : keyValue, preferred, baseUrl })
      .then(
        () => {
          onConnected();
          if (then === 'close') ref.current?.close();
          else reset('provider');
        },
        () => setSaving('failed'),
      );
  };

  const filtered = PROVIDERS.filter((p) => searchText(p, t).includes(query.trim().toLowerCase()));
  const result = test.state === 'done' ? test.result : undefined;
  const stepNo = { provider: 1, key: 2, done: 3 }[step];
  const failed = result && !result.ok ? result.error : undefined;

  return (
    <dialog
      ref={ref}
      className="dialog connect"
      aria-labelledby={`${id}-title`}
      onClose={() => {
        attempt.current++;
        onClose();
      }}
      // A click outside closes it, unless a key has been typed (it would be lost by accident).
      onClick={(e) => isBackdropClick(e) && !key.trim() && !endpoint.trim() && ref.current?.close()}
    >
      <form
        className="connect-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'done') save('close');
          else next();
        }}
      >
        <div className="dialog-top">
          <p className="connect-step mute">
            {t('providers.connect.step', { n: stepNo, total: 3 })} ·{' '}
            {t(`providers.connect.stepName.${step}`)}
          </p>
          <button
            type="button"
            className="icon-button"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={() => ref.current?.close()}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        {step === 'provider' && (
          <>
            <h1 id={`${id}-title`} className="dialog-title">
              {t('providers.connect.whoTitle')}
            </h1>
            <input
              className="field"
              type="search"
              aria-label={t('providers.search')}
              aria-describedby={`${id}-keys`}
              placeholder={t('providers.search')}
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                // Keep a visible choice selected while filtering.
                const next = PROVIDERS.filter((p) =>
                  searchText(p, t).includes(e.target.value.trim().toLowerCase()),
                );
                if (next.length && !next.some((p) => p.id === provider))
                  setProvider(next[0]?.id ?? provider);
              }}
              onKeyDown={(e) => {
                const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
                if (step === undefined || !filtered.length) return;
                e.preventDefault();
                const i = filtered.findIndex((p) => p.id === provider);
                setProvider(filtered[wrap(i, step, filtered.length)]?.id ?? provider);
              }}
            />
            <fieldset className="choice-list">
              <legend className="visually-hidden">{t('providers.connect.whoTitle')}</legend>
              {filtered.map((p) => (
                <label key={p.id} className="choice">
                  <input
                    type="radio"
                    name={`${id}-provider`}
                    checked={provider === p.id}
                    onChange={() => setProvider(p.id)}
                  />
                  <span className={p.tint}>{p.name}</span>
                  <span className="mute choice-note">
                    {p.local ? t('providers.local') : t(`providers.family.${p.id}`)}
                  </span>
                </label>
              ))}
              {!filtered.length && <p className="mute">{t('providers.noMatch')}</p>}
            </fieldset>
            <p id={`${id}-keys`} className="mute small">
              {t('providers.connect.keys')}
            </p>
          </>
        )}

        {step === 'key' && !meta.local && (
          <>
            <h1 id={`${id}-title`} className="dialog-title">
              {meta.address === 'custom'
                ? t('providers.connect.customTitle')
                : t('providers.connect.keyTitle', { provider: meta.name })}
            </h1>
            {meta.address === 'region' && (
              <fieldset className="region-list">
                <legend className="field-label">{t('providers.connect.region')}</legend>
                {(['singapore', 'us', 'beijing', 'workspace'] as const).map((r) => (
                  <label key={r} className="choice choice-compact">
                    <input
                      type="radio"
                      name={`${id}-region`}
                      checked={region === r}
                      onChange={() => setRegion(r)}
                    />
                    <span>{t(`providers.connect.regions.${r}`)}</span>
                  </label>
                ))}
                {region === 'workspace' && (
                  <input
                    className="field"
                    type="url"
                    aria-label={t('providers.connect.workspaceUrl')}
                    placeholder="https://….aliyuncs.com/compatible-mode/v1"
                    spellCheck={false}
                    value={workspaceUrl}
                    aria-invalid={workspaceUrl && !urlOk ? true : undefined}
                    onChange={(e) => setWorkspaceUrl(e.target.value)}
                  />
                )}
                <p className="mute small">{t('providers.connect.regionHint')}</p>
              </fieldset>
            )}
            {meta.address === 'custom' && (
              <>
                <label className="field-label" htmlFor={`${id}-url`}>
                  {t('providers.connect.endpoint')}
                </label>
                <input
                  id={`${id}-url`}
                  className="field"
                  type="url"
                  placeholder="https://api.example.com/v1 · http://127.0.0.1:8080/v1"
                  spellCheck={false}
                  autoFocus
                  value={endpoint}
                  aria-invalid={endpoint && !urlOk ? true : undefined}
                  aria-describedby={`${id}-url-hint`}
                  onChange={(e) => {
                    setEndpoint(e.target.value);
                    if (test.state === 'done') setTest({ state: 'idle' });
                  }}
                />
                <p id={`${id}-url-hint`} className="mute small">
                  {t('providers.connect.endpointHint')}
                </p>
              </>
            )}
            <label className="field-label" htmlFor={`${id}-key`}>
              {t(
                meta.keyNeed === 'optional'
                  ? 'providers.connect.keyOptional'
                  : 'providers.connect.keyLabel',
              )}
            </label>
            <div className={failed ? 'key-field invalid' : 'key-field'}>
              <input
                id={`${id}-key`}
                className="field"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                autoFocus={meta.address !== 'custom'}
                value={key}
                aria-invalid={failed ? true : undefined}
                aria-describedby={`${id}-checks`}
                onChange={(e) => {
                  setKey(e.target.value);
                  if (test.state === 'done') setTest({ state: 'idle' });
                }}
              />
              <button
                type="button"
                className="button button-small"
                aria-pressed={showKey}
                onClick={() => setShowKey((v) => !v)}
              >
                {t(showKey ? 'providers.connect.hideKey' : 'providers.connect.showKey')}
              </button>
            </div>
            <ul id={`${id}-checks`} className="checks" aria-live="polite">
              <li className={keyOk ? '' : 'mute'}>
                <span className={keyOk ? 'live' : ''} aria-hidden="true">
                  {keyOk ? '✓' : '○'}
                </span>{' '}
                {t(keyOk ? 'providers.connect.formatOk' : 'providers.connect.formatWaiting')}
              </li>
              {test.state === 'testing' && (
                <li>
                  <span className="live" aria-hidden="true">
                    ▶
                  </span>{' '}
                  {t('providers.connect.testing')}
                </li>
              )}
            </ul>
            {failed && (
              <div className="error-box" role="alert">
                <p className="danger">
                  <span aria-hidden="true">× </span>
                  {errorText(t, failed)}
                  {failed.status !== null && ` (${failed.status})`}
                </p>
                <p className="mute">{t(`providers.hint.${failed.kind}`)}</p>
              </div>
            )}
            {meta.keyLink ? (
              <p className="mute">
                {t('providers.connect.getKey')}{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => meta.keyLink && void window.orquel.links.open(meta.keyLink)}
                >
                  {meta.keyHost}
                </button>
                . {t('providers.connect.keyPrivacy')}
              </p>
            ) : (
              <p className="mute">{t('providers.connect.customPrivacy')}</p>
            )}
          </>
        )}

        {step === 'key' && meta.local && (
          <>
            <h1 id={`${id}-title`} className="dialog-title">
              {t('providers.connect.localTitle', { provider: meta.name })}
            </h1>
            <p role="status" className={failed ? 'danger' : 'mute'}>
              {test.state === 'testing' &&
                t('providers.connect.detecting', { provider: meta.name })}
              {failed && errorText(t, failed)}
            </p>
            {failed && provider === 'claude-code' && failed.kind === 'auth' ? (
              <p className="mute">
                {t('providers.cli.signInHint')}{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => void window.orquel.cli.signIn()}
                >
                  {t('providers.cli.signIn')}
                </button>
              </p>
            ) : (
              failed && (
                <p className="mute">
                  {t(
                    provider === 'claude-code' && failed.kind === 'unavailable'
                      ? 'providers.cli.installHint'
                      : `providers.hint.${failed.kind}`,
                  )}{' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => meta.keyLink && void window.orquel.links.open(meta.keyLink)}
                  >
                    {meta.keyHost}
                  </button>
                </p>
              )
            )}
            {provider === 'claude-code' && <p className="mute">{t('providers.cli.planNote')}</p>}
          </>
        )}

        {step === 'done' && result?.ok && (
          <>
            <h1 id={`${id}-title`} className="dialog-title">
              {t('providers.connect.doneTitle', { provider: meta.name })}
            </h1>
            <p>
              <span className="live" aria-hidden="true">
                ✓{' '}
              </span>
              {t('providers.models', { count: result.models })}
              {' · '}
              {result.limits ? (
                <LimitsText limits={result.limits} />
              ) : provider === 'claude-code' ? (
                <span className="mute">{t('providers.cli.limits')}</span>
              ) : (
                <span className="mute">{t('providers.limits.unknown')}</span>
              )}
            </p>
            <label className="field-label" htmlFor={`${id}-alias`}>
              {t('providers.connect.aliasLabel')}
            </label>
            <input
              id={`${id}-alias`}
              className="field"
              maxLength={40}
              autoFocus
              placeholder={t('providers.connect.defaultAlias')}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
            {hasOthers && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={preferred}
                  onChange={(e) => setPreferred(e.target.checked)}
                />
                {t('providers.connect.preferred', { provider: meta.name })}
              </label>
            )}
            {meta.local && result.models === 0 && (
              <div className="error-box attention-box">
                <p className="attention">
                  {t('providers.connect.noLocalModels', { provider: meta.name })}
                </p>
                {provider === 'ollama' ? (
                  <>
                    <p className="mute">
                      {t('providers.connect.pullHint')}{' '}
                      <code className="code">ollama pull qwen3:4b</code>
                    </p>
                    <p>
                      <button
                        type="button"
                        className="link"
                        onClick={() => void window.orquel.links.open('ollama-models')}
                      >
                        {t('providers.connect.browseModels')}
                      </button>
                    </p>
                  </>
                ) : (
                  <p className="mute">{t('providers.connect.lmstudioHint')}</p>
                )}
              </div>
            )}
            {!meta.local && (
              <p className="mute">
                {t('providers.connect.stored')} {t('providers.connect.balanceNote')}
              </p>
            )}
            {provider === 'claude-code' && <p className="mute">{t('providers.cli.planNote')}</p>}
          </>
        )}

        <div className="dialog-actions">
          <p role="status" className="dialog-status danger">
            {saving === 'failed' && t('providers.connect.saveFailed')}
          </p>
          {step === 'provider' ? (
            <button type="button" className="button" onClick={() => ref.current?.close()}>
              {t('common.cancel')}
            </button>
          ) : step === 'key' ? (
            <button
              type="button"
              className="button"
              onClick={() => (initialProvider ? ref.current?.close() : reset('provider'))}
            >
              {t(initialProvider ? 'common.cancel' : 'providers.connect.back')}
            </button>
          ) : (
            <button
              type="button"
              className="button"
              disabled={saving === 'busy'}
              onClick={() => save('another')}
            >
              {t('providers.connect.another')}
            </button>
          )}
          {step === 'key' && meta.local ? (
            <button
              type="button"
              className="button button-primary"
              aria-busy={test.state === 'testing'}
              disabled={test.state === 'testing'}
              onClick={() => runTest(provider, null)}
            >
              {t(test.state === 'testing' ? 'providers.connect.testingShort' : 'common.retry')}
            </button>
          ) : (
            <button
              type="submit"
              className="button button-primary"
              aria-busy={test.state === 'testing' || saving === 'busy'}
              disabled={
                (step === 'provider' && !filtered.some((p) => p.id === provider)) ||
                (step === 'key' && (!keyOk || !urlOk || test.state === 'testing')) ||
                saving === 'busy'
              }
            >
              {step === 'done'
                ? t('providers.connect.start')
                : step === 'key'
                  ? t(
                      test.state === 'testing'
                        ? 'providers.connect.testingShort'
                        : failed
                          ? 'common.retry'
                          : 'providers.connect.test',
                    )
                  : t('providers.connect.next')}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

export function LimitsText({ limits }: { limits: NonNullable<AccountInfo['limits']> }) {
  const { t, i18n } = useTranslation();
  const parts = [
    limits.requests !== null &&
      t('providers.limits.requests', { n: formatCount(limits.requests, i18n.language) }),
    limits.tokens !== null &&
      t('providers.limits.tokens', { n: formatCount(limits.tokens, i18n.language) }),
  ].filter(Boolean);
  return (
    <span>
      {parts.join(' · ')} <span className="mute">{t('providers.limits.fromApi')}</span>
    </span>
  );
}
