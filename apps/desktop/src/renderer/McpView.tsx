import {
  McpAddInput,
  McpSecretName,
  McpUrl,
  type AccountInfo,
  type McpServerInfo,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { arrowFocus } from './keyboard';
import { askLicence, useGate } from './access';
import { MemoryView } from './MemoryView';
import { Modal, SkillsView } from './SkillsView';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };
const PROBLEMS = ['duplicate', 'too-many', 'not-found', 'encryption'] as const;
const problemOf = (error: unknown) => PROBLEMS.find((c) => String(error).includes(c)) ?? 'failed';

/** The line a server runs, as the user reads it: tokens with spaces or quotes are quoted. */
export const commandLine = (command: string, args: readonly string[]) =>
  [command, ...args]
    .map((a) => (/[\s"]/.test(a) || a === '' ? `"${a.replaceAll('"', '\\"')}"` : a))
    .join(' ');

const EXTENSION_TABS = ['skills', 'mcp', 'memory'] as const;
type ExtensionTab = (typeof EXTENSION_TABS)[number];

/** [s] skills, MCP and memory, as tabs of one section. */
export function ExtensionsPage({ accounts }: { accounts: AccountInfo[] }) {
  const { t } = useTranslation();
  const id = useId();
  const [tab, setTab] = useState<ExtensionTab>('skills');
  const { free } = useGate();
  return (
    <>
      <div
        className="page-tabs"
        role="tablist"
        aria-label={t('section.skills')}
        onKeyDown={(e) => {
          const at = EXTENSION_TABS.indexOf(tab);
          const last = EXTENSION_TABS.length - 1;
          const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: last }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          const next = EXTENSION_TABS[(to + EXTENSION_TABS.length) % EXTENSION_TABS.length] ?? tab;
          setTab(next);
          e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
        }}
      >
        {EXTENSION_TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            data-tab={name}
            id={`${id}-tab-${name}`}
            aria-controls={`${id}-${name}`}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            className="page-tab"
            onClick={() => setTab(name)}
          >
            {t(`extensions.tab.${name}`)}
          </button>
        ))}
      </div>
      {free && tab !== 'memory' && (
        <p className="free-note" role="note">
          {t('extensions.free')}{' '}
          <button type="button" className="link" onClick={askLicence}>
            {t('licence.why')}
          </button>
        </p>
      )}
      <div role="tabpanel" id={`${id}-${tab}`} aria-labelledby={`${id}-tab-${tab}`}>
        {tab === 'skills' ? (
          <SkillsView accounts={accounts} />
        ) : tab === 'mcp' ? (
          <McpView />
        ) : (
          <MemoryView />
        )}
      </div>
    </>
  );
}

/**
 * MCP servers: programs on this PC or remote services that give models tools. One list for every
 * tool-capable chat; a server starts the first time a chat (or "start and list tools") needs it.
 */
export function McpView() {
  const { free, gate } = useGate();
  const { t } = useTranslation();
  const id = useId();
  const [servers, setServers] = useState<Load<McpServerInfo[]>>({ state: 'loading' });
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState({ text: '', error: false });
  const [adding, setAdding] = useState(false);
  const [toRemove, setToRemove] = useState<McpServerInfo | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = useCallback(() => {
    window.orquel.mcp.list().then(
      (data) => {
        setServers({ state: 'ok', data });
        setSelected((s) => (s && data.some((x) => x.id === s) ? s : (data[0]?.id ?? null)));
      },
      () => setServers({ state: 'error' }),
    );
  }, []);
  useEffect(load, [load]);

  const all = servers.state === 'ok' ? servers.data : [];
  const current = all.find((s) => s.id === selected) ?? null;
  const say = (text: string, error = false) => setMessage({ text, error });
  const replace = (info: McpServerInfo) =>
    setServers((s) =>
      s.state === 'ok'
        ? { state: 'ok', data: s.data.map((x) => (x.id === info.id ? info : x)) }
        : s,
    );
  const test = (server: McpServerInfo) => {
    if (free) return askLicence();
    setTesting(server.id);
    say(t('mcp.starting', { name: server.name }));
    window.orquel.mcp
      .test(server.id)
      .then(
        (info) => {
          replace(info);
          if (info.status === 'running')
            say(t('mcp.started', { name: info.name, count: info.tools.length }));
          else
            say(
              t('mcp.down', {
                name: info.name,
                why: t(`mcp.error.${info.error ?? 'failed'}`, {
                  defaultValue: t('mcp.error.failed'),
                }),
              }),
              true,
            );
        },
        () => say(t('mcp.problem.failed'), true),
      )
      .finally(() => setTesting(null));
  };

  return (
    <div className="settings-column settings-column-wide skills-page mcp-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('mcp.title')}</h1>
          <p className="page-subtitle">{t('mcp.subtitle')}</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => gate(() => setAdding(true))}
          >
            + {t('mcp.add')}
          </button>
        </div>
      </header>

      <div className="page-grid">
        <section className="page-main skills-main" aria-labelledby={`${id}-list`}>
          <div className="section-head">
            <h2 id={`${id}-list`} className="section-title">
              {t('mcp.listTitle')}
            </h2>
            <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
              {message.text}
            </p>
          </div>
          {servers.state === 'loading' ? (
            <p className="list-state" aria-busy="true">
              {t('mcp.loading')}
            </p>
          ) : servers.state === 'error' ? (
            <div className="list-state">
              <p className="danger">{t('mcp.error')}</p>
              <button type="button" className="button" onClick={load}>
                {t('common.retry')}
              </button>
            </div>
          ) : all.length === 0 ? (
            <div className="list-state">
              <p>{t('mcp.empty')}</p>
            </div>
          ) : (
            <ul className="skill-list" onKeyDown={(e) => arrowFocus(e)}>
              {all.map((s) => (
                <li key={s.id} className="skill-row" aria-current={s.id === selected || undefined}>
                  <button
                    type="button"
                    className="row-button skill-row-button"
                    aria-pressed={s.id === selected}
                    onClick={() => setSelected(s.id)}
                  >
                    <StatusText server={s} />
                    <span className="skill-name">
                      <span className="skill-title">{s.name}</span>
                      <span className="mute small skill-desc path">
                        {s.transport === 'stdio'
                          ? commandLine(s.command ?? '', s.args)
                          : (s.url ?? '')}
                      </span>
                    </span>
                    <span className="skill-place mute small">
                      {t(`mcp.transport.${s.transport}`)}
                      {s.status === 'running' && (
                        <span> · {t('mcp.toolCount', { count: s.tools.length })}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mute small skills-precedence">{t('mcp.permissionNote')}</p>
        </section>

        <div className="page-side">
          {current ? (
            <ServerCard
              key={current.id}
              server={current}
              testing={testing === current.id}
              onTest={() => test(current)}
              onToggle={() => {
                if (free && !current.enabled) return askLicence();
                window.orquel.mcp.toggle(current.id, !current.enabled).then(
                  (info) => {
                    replace(info);
                    say(t(info.enabled ? 'mcp.turnedOn' : 'mcp.turnedOff', { name: info.name }));
                  },
                  () => say(t('mcp.problem.failed'), true),
                );
              }}
              onRemove={() => setToRemove(current)}
            />
          ) : (
            servers.state === 'ok' && (
              <section className="skill-card" aria-label={t('mcp.start.title')}>
                <h2 className="section-title">{t('mcp.start.title')}</h2>
                <p className="mute">{t('mcp.start.body')}</p>
                <p className="mute small">{t('mcp.start.safety')}</p>
              </section>
            )
          )}
        </div>
      </div>

      {adding && (
        <AddServerDialog
          onClose={() => setAdding(false)}
          onAdded={(info) => {
            say(t('mcp.added', { name: info.name }));
            setSelected(info.id);
            load();
          }}
        />
      )}
      <ConfirmDialog
        open={toRemove !== null}
        title={t('mcp.removeDialog.title', { name: toRemove?.name ?? '' })}
        confirmLabel={t('mcp.removeDialog.confirm')}
        onConfirm={() =>
          toRemove
            ? window.orquel.mcp.remove(toRemove.id).then(() => {
                say(t('mcp.removed', { name: toRemove.name }));
                setToRemove(null);
                load();
              })
            : Promise.resolve()
        }
        onClose={() => setToRemove(null)}
      >
        <p>{t('mcp.removeDialog.body')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** Running, starting, stopped, off or down: in words, coloured only as a second cue. */
function StatusText({ server }: { server: McpServerInfo }) {
  const { t } = useTranslation();
  const state = server.enabled ? server.status : 'off';
  const tone =
    state === 'running'
      ? 'live'
      : state === 'failed'
        ? 'danger'
        : state === 'starting'
          ? 'attention'
          : 'mute';
  return <span className={`skill-state ${tone}`}>{t(`mcp.status.${state}`)}</span>;
}

/** The selected server: how it runs, its secrets by name, why it is down, and its tools. */
function ServerCard({
  server,
  testing,
  onTest,
  onToggle,
  onRemove,
}: {
  server: McpServerInfo;
  testing: boolean;
  onTest: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="skill-card" aria-labelledby={`mcp-${server.id}`}>
      <div className="skill-card-head">
        <h2 id={`mcp-${server.id}`} className="section-title truncate" title={server.name}>
          {server.name}
        </h2>
        <StatusText server={server} />
      </div>
      <div className="task-actions">
        <button
          type="button"
          className="button button-small"
          disabled={!server.enabled || testing}
          onClick={onTest}
        >
          {testing ? t('mcp.testing') : t(server.status === 'running' ? 'mcp.check' : 'mcp.test')}
        </button>
        <button type="button" className="button button-small" onClick={onToggle}>
          {t(server.enabled ? 'mcp.turnOff' : 'mcp.turnOn')}
        </button>
        <button type="button" className="button button-small button-danger" onClick={onRemove}>
          {t('mcp.remove')}
        </button>
      </div>
      {server.enabled && server.status === 'failed' && (
        <p className="danger small" role="note">
          {t('mcp.downBecause', {
            why: t(`mcp.error.${server.error ?? 'failed'}`, {
              defaultValue: t('mcp.error.failed'),
            }),
          })}
        </p>
      )}
      <dl className="skill-facts">
        <div className="fact">
          <dt>{t('mcp.fact.runs')}</dt>
          <dd>{t(`mcp.transport.${server.transport}`)}</dd>
        </div>
        <div className="fact">
          <dt>{t('mcp.fact.secrets')}</dt>
          <dd className="path">
            {server.secrets.length ? server.secrets.join(', ') : t('mcp.fact.noSecrets')}
          </dd>
        </div>
      </dl>
      <pre
        className="skill-body mcp-command"
        tabIndex={0}
        aria-label={t(`mcp.fact.${server.transport}`)}
      >
        {server.transport === 'stdio'
          ? commandLine(server.command ?? '', server.args)
          : (server.url ?? '')}
      </pre>
      {server.secrets.length > 0 && <p className="mute small">{t('mcp.secretsKept')}</p>}
      <h3 className="mcp-tools-title small">
        {server.status === 'running'
          ? t('mcp.toolsTitle', { count: server.tools.length })
          : t('mcp.toolsUnknown')}
      </h3>
      {server.status === 'running' && server.tools.length > 0 && (
        <>
          <p className="mute small">{t('mcp.toolsUntrusted')}</p>
          <ul
            className="mcp-tools"
            tabIndex={0}
            aria-label={t('mcp.toolsTitle', { count: server.tools.length })}
          >
            {server.tools.map((tool) => (
              <li key={tool.name}>
                <span className="path">{tool.name}</span>
                {tool.description && (
                  <span className="mute small mcp-tool-desc">{tool.description}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

interface SecretRow {
  key: number;
  name: string;
  value: string;
}

/** Add a server: how it runs (shown in full before anything runs) and the secrets it needs. */
function AddServerDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (info: McpServerInfo) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [secrets, setSecrets] = useState<SecretRow[]>([]);
  const [state, setState] = useState<'idle' | 'busy' | { problem: string }>('idle');
  const argList = args.split('\n').filter((a) => a.trim() !== '');
  const input = {
    server:
      transport === 'stdio'
        ? { transport, name, command, args: argList }
        : { transport, name, url: url.trim() },
    secrets: secrets.map(({ name: n, value }) => ({ name: n.trim(), value })),
  };
  const valid = McpAddInput.safeParse(input).success;
  const urlBad = transport === 'http' && url.trim() !== '' && !McpUrl.safeParse(url.trim()).success;
  const typed = name !== '' || command !== '' || args !== '' || url !== '' || secrets.length > 0;
  const add = (close: () => void) => {
    setState('busy');
    window.orquel.mcp.add(McpAddInput.parse(input)).then(
      (info) => {
        if (!info) return setState('idle'); // the user said no in Windows' dialog
        onAdded(info);
        close();
      },
      (error: unknown) => setState({ problem: problemOf(error) }),
    );
  };
  return (
    <Modal
      title={t('mcp.addDialog.title')}
      className="skill-dialog"
      guard={typed || state === 'busy'}
      onClose={onClose}
    >
      {(close) => (
        <form
          className="task-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && state !== 'busy') add(close);
          }}
        >
          <div className="mcp-name-row">
            <label className="field-label" htmlFor={`${id}-name`}>
              {t('mcp.addDialog.name')}
            </label>
            <input
              id={`${id}-name`}
              className="field"
              maxLength={64}
              value={name}
              placeholder={t('mcp.addDialog.namePlaceholder')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="skills-filters" role="radiogroup" aria-label={t('mcp.addDialog.how')}>
            {(['stdio', 'http'] as const).map((k) => (
              <label key={k} className="skills-filter">
                <input
                  type="radio"
                  name={`${id}-transport`}
                  checked={transport === k}
                  onChange={() => setTransport(k)}
                />
                <span className="nowrap">{t(`mcp.transport.${k}`)}</span>
              </label>
            ))}
          </div>
          {transport === 'stdio' ? (
            <>
              <label className="field-label" htmlFor={`${id}-command`}>
                {t('mcp.addDialog.command')}
              </label>
              <input
                id={`${id}-command`}
                className="field path"
                spellCheck={false}
                maxLength={1000}
                value={command}
                placeholder="npx"
                onChange={(e) => setCommand(e.target.value)}
              />
              <label className="field-label" htmlFor={`${id}-args`}>
                {t('mcp.addDialog.args')}
              </label>
              <textarea
                id={`${id}-args`}
                className="field path mcp-args"
                spellCheck={false}
                value={args}
                placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\notes'}
                aria-describedby={`${id}-line`}
                onChange={(e) => setArgs(e.target.value)}
              />
              <div id={`${id}-line`} className="mcp-will-run">
                <span className="mute small">{t('mcp.addDialog.willRun')}</span>
                <code className="path">
                  {command.trim() ? commandLine(command.trim(), argList) : '—'}
                </code>
              </div>
            </>
          ) : (
            <>
              <label className="field-label" htmlFor={`${id}-url`}>
                {t('mcp.addDialog.url')}
              </label>
              <input
                id={`${id}-url`}
                className="field path"
                type="url"
                inputMode="url"
                spellCheck={false}
                maxLength={2000}
                value={url}
                placeholder="https://mcp.example.com/mcp"
                aria-invalid={urlBad}
                aria-describedby={`${id}-url-hint`}
                onChange={(e) => setUrl(e.target.value)}
              />
              <p id={`${id}-url-hint`} className={urlBad ? 'small attention' : 'small mute'}>
                {t('mcp.addDialog.urlHint')}
              </p>
            </>
          )}

          <fieldset className="mcp-secrets">
            <legend className="field-label">
              {t(transport === 'stdio' ? 'mcp.addDialog.variables' : 'mcp.addDialog.headers')}
            </legend>
            {secrets.map((s, i) => {
              const nameBad =
                s.name.trim() !== '' && !McpSecretName.safeParse(s.name.trim()).success;
              const set = (patch: Partial<SecretRow>) =>
                setSecrets((rows) => rows.map((r) => (r.key === s.key ? { ...r, ...patch } : r)));
              return (
                <div key={s.key} className="mcp-secret-row">
                  <input
                    className="field path"
                    spellCheck={false}
                    maxLength={64}
                    aria-label={t('mcp.addDialog.secretName', { n: i + 1 })}
                    aria-invalid={nameBad}
                    placeholder={transport === 'stdio' ? 'GITHUB_TOKEN' : 'Authorization'}
                    value={s.name}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                  <input
                    className="field"
                    type="password"
                    autoComplete="off"
                    maxLength={10_000}
                    aria-label={t('mcp.addDialog.secretValue', { n: i + 1 })}
                    value={s.value}
                    onChange={(e) => set({ value: e.target.value })}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('mcp.addDialog.secretRemove', { n: i + 1 })}
                    title={t('mcp.addDialog.secretRemove', { n: i + 1 })}
                    onClick={() => setSecrets((rows) => rows.filter((r) => r.key !== s.key))}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>
              );
            })}
            <div className="mcp-secret-add">
              <button
                type="button"
                className="button button-small"
                disabled={secrets.length >= 16}
                onClick={() =>
                  setSecrets((rows) => [...rows, { key: Date.now(), name: '', value: '' }])
                }
              >
                +{' '}
                {t(transport === 'stdio' ? 'mcp.addDialog.addVariable' : 'mcp.addDialog.addHeader')}
              </button>
              <span className="mute small">{t('mcp.addDialog.secretsNote')}</span>
            </div>
          </fieldset>

          <div className="dialog-actions">
            <p role="status" className="dialog-status danger">
              {typeof state === 'object' && t(`mcp.problem.${state.problem}`)}
            </p>
            <button type="button" className="button" onClick={close}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="button button-primary"
              disabled={!valid || state === 'busy'}
            >
              {t('mcp.addDialog.confirm')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
