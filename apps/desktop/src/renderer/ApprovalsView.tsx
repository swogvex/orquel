import { visibleText } from '@orquel/ipc-contract';
import type {
  ActivityQuery,
  ActivityRow,
  Approval,
  Project,
  ProviderId,
  ToolName,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApprovalCard } from './ApprovalCard';
import { formatWhen } from './format';
import { PROVIDERS, providerOf } from './providers';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };
const ACTIONS: ToolName[] = ['list_files', 'read_file', 'write_file', 'delete_file', 'run_command'];
const DECISIONS = ['free', 'allowed', 'denied', 'blocked'] as const;
const SINCE = { all: null, today: 0, week: 7, month: 30 } as const;
type Since = keyof typeof SINCE;
const DAY = 24 * 60 * 60 * 1000;
const sinceOf = (since: Since): number | null => {
  const days = SINCE[since];
  if (days === null) return null;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return start.getTime() - days * DAY;
};
/** One symbol per outcome, each with a spoken name: done, refused, failed. */
const outcome = (row: ActivityRow): 'done' | 'refused' | 'failed' =>
  row.decision === 'denied' || row.decision === 'blocked'
    ? 'refused'
    : row.result === 'failed'
      ? 'failed'
      : 'done';
const SYMBOL = { done: '✓', refused: '×', failed: '⚠' } as const;

/**
 * Approvals: what waits for a yes (the same card as in the chat), and the log of every agent action
 * with filters. Both panes scroll on their own; below 60rem they become two tabs.
 */
export function ApprovalsView({
  onOpenConversation,
}: {
  onOpenConversation: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [approvals, setApprovals] = useState<Load<Approval[]>>({ state: 'loading' });
  const [rows, setRows] = useState<Load<ActivityRow[]>>({ state: 'loading' });
  const [projects, setProjects] = useState<Project[]>([]);
  const [tab, setTab] = useState<'waiting' | 'log'>('waiting');
  const [filter, setFilter] = useState<{
    provider: ProviderId | null;
    action: ToolName | null;
    decision: ActivityQuery['decision'];
    since: Since;
  }>({ provider: null, action: null, decision: null, since: 'all' });
  // Cards seen waiting here, so one that stops waiting (its chat was stopped) can say so.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());

  const loadApprovals = useCallback(() => {
    window.orquel.approvals.list().then(
      (data) => {
        const pending = data.filter((a) => a.state === 'pending').map((a) => a.id);
        if (pending.length) setSeen((old) => new Set([...old, ...pending]));
        setApprovals({ state: 'ok', data });
      },
      () => setApprovals({ state: 'error' }),
    );
  }, []);
  const loadRows = useCallback(() => {
    const { since, ...rest } = filter;
    window.orquel.activity.list({ ...rest, since: sinceOf(since) }).then(
      (data) => setRows({ state: 'ok', data }),
      () => setRows({ state: 'error' }),
    );
  }, [filter]);
  useEffect(() => {
    loadApprovals();
    window.orquel.projects.list().then(setProjects, () => undefined);
    return window.orquel.approvals.onChanged(loadApprovals);
  }, [loadApprovals]);
  // The log grows as approvals are answered and actions run.
  useEffect(() => {
    loadRows();
    return window.orquel.approvals.onChanged(loadRows);
  }, [loadRows]);

  const projectName = (pid: string | null) => projects.find((p) => p.id === pid)?.name ?? null;
  const list = approvals.state === 'ok' ? approvals.data : [];
  const waiting = list.filter((a) => a.state === 'pending');
  const stopped = list.filter((a) => a.state === 'expired' && seen.has(a.id));
  const showWaiting = waiting.length > 0 || stopped.length > 0;

  return (
    <div className="approvals-page" data-tab={showWaiting ? tab : 'log'}>
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('approvals.title')}</h1>
          <p className="page-subtitle">
            {approvals.state === 'ok' && waiting.length === 0
              ? t('approvals.nothingWaits')
              : t('approvals.subtitle')}
          </p>
        </div>
      </header>
      {approvals.state === 'error' && (
        <div className="list-state">
          <p className="danger">{t('approvals.error')}</p>
          <button type="button" className="button" onClick={loadApprovals}>
            {t('common.retry')}
          </button>
        </div>
      )}

      {showWaiting && (
        <div className="approvals-tabs" role="tablist" aria-label={t('approvals.title')}>
          {(['waiting', 'log'] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-tab-${name}`}
              aria-controls={`${id}-${name}`}
              aria-selected={tab === name}
              className="approvals-tab"
              onClick={() => setTab(name)}
            >
              {name === 'waiting'
                ? t('approvals.waiting', { count: waiting.length })
                : t('approvals.log')}
            </button>
          ))}
        </div>
      )}

      <div className="approvals-panes">
        {showWaiting && (
          <section
            id={`${id}-waiting`}
            className="approvals-pane approvals-waiting"
            aria-label={t('approvals.waiting', { count: waiting.length })}
          >
            {stopped.map((a) => (
              <p key={a.id} className="approval-stopped mute small" role="status">
                {t('approvals.stopped', {
                  action: t(`tool.name.${a.action}`),
                  path: visibleText(a.resource),
                })}
              </p>
            ))}
            {waiting.map((a, i) => (
              <ApprovalCard
                key={a.id}
                approvalId={a.id}
                action={a.action}
                path={a.resource}
                category={a.category}
                canAlways={
                  a.alwaysEntry !== null || a.category === 'read' || a.category === 'write'
                }
                rule={a.rule}
                preview={a.preview}
                projectName={projectName(a.projectId)}
                focus={i === 0}
              >
                <p className="approval-who small">
                  <span>{providerOf(a.provider).name}</span>
                  <span className="mute">{a.model}</span>
                  <span className="mute">{projectName(a.projectId) ?? '—'}</span>
                  <span className="mute nowrap">{formatWhen(a.createdAt, i18n.language, t)}</span>
                  {a.conversationId && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => a.conversationId && onOpenConversation(a.conversationId)}
                    >
                      {t('approvals.openChat')}
                    </button>
                  )}
                </p>
              </ApprovalCard>
            ))}
          </section>
        )}

        <section
          id={`${id}-log`}
          className="approvals-pane approvals-log"
          aria-labelledby={`${id}-log-title`}
        >
          <div className="section-head">
            <h2 id={`${id}-log-title`} className="section-title">
              {t('approvals.log')}
            </h2>
          </div>
          <div className="activity-filters">
            <Pick
              label={t('activity.filter.agent')}
              value={filter.provider}
              options={PROVIDERS.map((p) => [p.id, p.name] as const)}
              onChange={(provider) => setFilter((f) => ({ ...f, provider }))}
            />
            <Pick
              label={t('activity.filter.action')}
              value={filter.action}
              options={ACTIONS.map((a) => [a, t(`tool.name.${a}`)] as const)}
              onChange={(action) => setFilter((f) => ({ ...f, action }))}
            />
            <Pick
              label={t('activity.filter.decision')}
              value={filter.decision}
              options={DECISIONS.map((d) => [d, t(`activity.decision.${d}`)] as const)}
              onChange={(decision) => setFilter((f) => ({ ...f, decision }))}
            />
            <Pick
              label={t('activity.filter.since')}
              value={filter.since === 'all' ? null : filter.since}
              all={t('activity.since.all')}
              options={(['today', 'week', 'month'] as const).map(
                (s) => [s, t(`activity.since.${s}`)] as const,
              )}
              onChange={(since) => setFilter((f) => ({ ...f, since: since ?? 'all' }))}
            />
          </div>
          {rows.state === 'loading' && (
            <p className="list-state" aria-busy="true">
              {t('activity.loading')}
            </p>
          )}
          {rows.state === 'error' && (
            <div className="list-state">
              <p className="danger">{t('activity.error')}</p>
              <button type="button" className="button" onClick={loadRows}>
                {t('common.retry')}
              </button>
            </div>
          )}
          {rows.state === 'ok' && rows.data.length === 0 && (
            <p className="list-state mute">{t('activity.empty')}</p>
          )}
          {rows.state === 'ok' && rows.data.length > 0 && (
            <div className="activity-table">
              <p className="activity-head mute small" aria-hidden="true">
                <span>{t('activity.col.result')}</span>
                <span>{t('activity.col.when')}</span>
                <span>{t('activity.col.agent')}</span>
                <span>{t('activity.col.action')}</span>
                <span>{t('activity.col.resource')}</span>
                <span>{t('activity.col.rule')}</span>
              </p>
              <ol className="activity-rows">
                {rows.data.map((row) => {
                  const end = outcome(row);
                  const agent = `${providerOf(row.provider as ProviderId).name}`;
                  return (
                    <li key={row.id} className="activity-row" data-outcome={end}>
                      <details>
                        <summary>
                          <span className="activity-outcome">
                            <span aria-hidden="true">{SYMBOL[end]}</span>
                            <span className="visually-hidden">{t(`activity.outcome.${end}`)}</span>
                          </span>
                          <span className="mute nowrap">
                            {formatWhen(row.at, i18n.language, t)}
                          </span>
                          <span className="truncate" title={agent}>
                            {agent}
                          </span>
                          <span>{t(`tool.name.${row.action}`, { defaultValue: row.action })}</span>
                          <span className="truncate" title={visibleText(row.resource ?? '') || '.'}>
                            {visibleText(row.resource ?? '') || '.'}
                          </span>
                          <span className="mute truncate">
                            {row.rule
                              ? t(`activity.rule.${row.rule}`, { defaultValue: row.rule })
                              : '—'}
                          </span>
                        </summary>
                        <dl className="activity-detail small">
                          <dt>{t('activity.col.resource')}</dt>
                          <dd>{visibleText(row.resource ?? '') || '.'}</dd>
                          <dt>{t('activity.detail.model')}</dt>
                          <dd>{row.model ?? '—'}</dd>
                          <dt>{t('activity.detail.project')}</dt>
                          <dd>{projectName(row.projectId) ?? '—'}</dd>
                          <dt>{t('activity.col.result')}</dt>
                          <dd>
                            {t(`activity.outcome.${end}`)}
                            {row.decision ? ` · ${t(`activity.decision.${row.decision}`)}` : ''}
                          </dd>
                          {row.conversationId && (
                            <>
                              <dt>{t('activity.detail.chat')}</dt>
                              <dd>
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() =>
                                    row.conversationId && onOpenConversation(row.conversationId)
                                  }
                                >
                                  {t('approvals.openChat')}
                                </button>
                              </dd>
                            </>
                          )}
                        </dl>
                      </details>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** One filter: "all" or one value. */
function Pick<V extends string>({
  label,
  value,
  options,
  all,
  onChange,
}: {
  label: string;
  value: V | null;
  options: readonly (readonly [V, string])[];
  all?: string;
  onChange: (v: V | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="activity-filter">
      <span className="mute small">{label}</span>
      <select
        className="field"
        value={value ?? ''}
        onChange={(e) => onChange((e.target.value || null) as V | null)}
      >
        <option value="">{all ?? t('activity.filter.all')}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
