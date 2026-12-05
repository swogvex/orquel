import {
  queueLimit,
  type AccountInfo,
  type ProviderId,
  type TaskInfo,
  type TaskList,
  type TaskState,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { arrowFocus } from './keyboard';
import { ModelPalette, type ModelChoice } from './ModelPalette';
import { PlanDialog } from './PlanDialog';
import { formatWhen } from './format';
import { errorText, providerOf } from './providers';

type Filter = 'all' | 'running' | 'you' | 'failed';
const FILTERS: Filter[] = ['all', 'running', 'you', 'failed'];
const NEEDS_YOU: TaskState[] = ['waiting_approval', 'paused', 'resumable', 'interrupted'];
const matches = (f: Filter, s: TaskState) =>
  f === 'all' ||
  (f === 'running' && (s === 'running' || s === 'queued')) ||
  (f === 'you' && NEEDS_YOU.includes(s)) ||
  (f === 'failed' && s === 'failed');

/** Glyph + colour class per state: the word is always shown too, colour never carries it alone. */
const LOOK: Record<TaskState, [string, string]> = {
  queued: ['○', 'mute'],
  running: ['▸', 'live'],
  waiting_approval: ['[!]', 'attention'],
  paused: ['‖', 'attention'],
  interrupted: ['◐', 'attention'],
  resumable: ['◐', 'attention'],
  failed: ['×', 'danger'],
  done: ['✓', 'mute'],
  cancelled: ['–', 'mute'],
};

/** Seconds left until a back-off ends, refreshed every second while one is pending. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function TasksView({ accounts }: { accounts: AccountInfo[] }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [list, setList] = useState<TaskList | 'loading' | 'error'>('loading');
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  // A new task, empty or prefilled from one that failed ("try another model": offered, never automatic).
  const [creating, setCreating] = useState<{ title: string; prompt: string } | null>(null);
  const [planning, setPlanning] = useState(false);

  const load = useCallback(() => {
    window.orquel.tasks.list().then(setList, () => setList('error'));
  }, []);
  useEffect(() => {
    load();
    // Changes arrive in bursts (start, step, finish): one reload per frame is plenty.
    let frame = 0;
    const off = window.orquel.tasks.onChanged(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(load);
    });
    return () => {
      off();
      cancelAnimationFrame(frame);
    };
  }, [load]);

  const ready = typeof list === 'object' ? list : null;
  const tasks = useMemo(() => ready?.tasks ?? [], [ready]);
  const now = useNow(tasks.some((task) => task.retryAt !== null && task.state === 'queued'));
  const shown = tasks.filter((task) => matches(filter, task.state));
  const running = tasks.filter((task) => task.state === 'running').length;
  const current = tasks.find((task) => task.id === selected) ?? null;

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const stateText = (task: TaskInfo) => {
    if (task.state === 'queued') {
      const waiting = task.dependsOn.filter((d) => byId.get(d)?.state !== 'done').length;
      if (waiting) return t('tasks.state.waitsFor', { count: waiting });
      const held = new Set(
        tasks.filter((x) => x.state === 'running').flatMap((x) => x.resources.map(lockKey)),
      );
      if (task.resources.some((r) => held.has(lockKey(r)))) return t('tasks.state.locked');
    }
    if (task.state === 'cancelled' && task.dependsOn.some((d) => byId.get(d)?.state !== 'done'))
      return t('tasks.state.skipped');
    if (task.state === 'queued' && task.retryAt !== null && task.retryAt > now)
      return t('tasks.state.retry', { seconds: Math.ceil((task.retryAt - now) / 1000) });
    if (task.state === 'failed' && task.error)
      return `${t('tasks.state.failed')} · ${errorText(t, task.error)}`;
    return t(`tasks.state.${task.state}`);
  };

  return (
    <div className="settings-column settings-column-wide tasks-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('tasks.title')}</h1>
          <p className="page-subtitle">{t('tasks.subtitle', { count: tasks.length, running })}</p>
        </div>
        <div className="page-actions">
          {ready?.paused ? (
            <button
              type="button"
              className="button"
              onClick={() => void window.orquel.tasks.resumeAll()}
            >
              {t('tasks.resumeAll')}
            </button>
          ) : (
            <button
              type="button"
              className="button button-danger nowrap"
              aria-keyshortcuts="Control+Shift+P"
              onClick={() => void window.orquel.tasks.pauseAll()}
            >
              {t('tasks.pauseAll')} <span className="kbd-inline">· ctrl shift p</span>
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={accounts.length === 0}
            onClick={() => setPlanning(true)}
          >
            + {t('tasks.plan.button')}
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={accounts.length === 0}
            onClick={() => setCreating({ title: '', prompt: '' })}
          >
            + {t('tasks.new')}
          </button>
        </div>
      </header>

      {ready?.paused && (
        <p className="note tasks-paused" role="status">
          {t('tasks.pausedNote')}
        </p>
      )}

      <div className="page-grid">
        <section className="page-main" aria-labelledby={`${id}-list`}>
          <h2 id={`${id}-list`} className="visually-hidden">
            {t('tasks.title')}
          </h2>
          <div
            role="radiogroup"
            className="segmented segmented-small"
            aria-label={t('tasks.filter')}
          >
            {FILTERS.map((f) => (
              <label key={f} className="segment">
                <input
                  type="radio"
                  name={`${id}-filter`}
                  checked={filter === f}
                  onChange={() => setFilter(f)}
                />
                <span className="nowrap">
                  {t(`tasks.filters.${f}`)}{' '}
                  <span className="mute">
                    {tasks.filter((task) => matches(f, task.state)).length}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {list === 'loading' ? (
            <p className="list-state" aria-busy="true">
              {t('tasks.loading')}
            </p>
          ) : list === 'error' ? (
            <div className="list-state">
              <p className="danger">{t('tasks.error')}</p>
              <button type="button" className="button" onClick={load}>
                {t('common.retry')}
              </button>
            </div>
          ) : shown.length === 0 ? (
            <div className="list-state">
              <p>{t(tasks.length ? 'tasks.emptyFilter' : 'tasks.empty')}</p>
            </div>
          ) : (
            <div className="table-scroll models-scroll tasks-scroll">
              <table className="models-table tasks-table">
                <caption className="visually-hidden">{t('tasks.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('tasks.col.task')}</th>
                    <th scope="col">{t('tasks.col.agent')}</th>
                    <th scope="col">{t('tasks.col.state')}</th>
                    <th scope="col" className="num" title={t('tasks.col.tokensHint')}>
                      {t('tasks.col.tokens')}
                    </th>
                  </tr>
                </thead>
                <tbody onKeyDown={(e) => arrowFocus(e)}>
                  {shown.map((task) => {
                    const [glyph, tone] = LOOK[task.state];
                    const meta = providerOf(task.provider);
                    return (
                      <tr key={task.id} aria-selected={task.id === selected} className="task-row">
                        <th scope="row" className="task-name">
                          <button
                            type="button"
                            className="row-button"
                            onClick={() => setSelected(task.id === selected ? null : task.id)}
                            aria-expanded={task.id === selected}
                            title={task.title}
                          >
                            <span className={`task-glyph ${tone}`} aria-hidden="true">
                              {glyph}
                            </span>
                            <span className="truncate">{task.title}</span>
                          </button>
                        </th>
                        <td className="nowrap">
                          <span className={meta.tint}>{meta.name}</span>
                          <span className="mute"> · {task.model}</span>
                        </td>
                        <td className={`nowrap ${tone}`} title={stateText(task)}>
                          {stateText(task)}
                        </td>
                        <td className="num">
                          {task.outputTokens === null
                            ? '—'
                            : t('tasks.tokens', {
                                input: (task.inputTokens ?? 0).toLocaleString(i18n.language),
                                output: task.outputTokens.toLocaleString(i18n.language),
                              })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {current && (
            <TaskCard
              key={current.id}
              task={current}
              stateText={stateText(current)}
              titleOf={(taskId) => byId.get(taskId)?.title ?? taskId}
              onRetryElsewhere={(full) =>
                setCreating({ title: full.title, prompt: full.prompt ?? '' })
              }
            />
          )}
        </section>

        <div className="page-side">
          <Plans tasks={tasks} onSelect={setSelected} />
          <Queues tasks={tasks} accounts={accounts} paused={ready?.paused ?? false} now={now} />
        </div>
      </div>

      {creating && (
        <NewTask
          accounts={accounts}
          initial={creating}
          onClose={() => setCreating(null)}
          onCreated={setSelected}
        />
      )}
      {planning && <PlanDialog accounts={accounts} onClose={() => setPlanning(false)} />}
    </div>
  );
}

/** The selected task: what was asked, what came back, and what can be done with it. */
function TaskCard({
  task,
  stateText,
  titleOf,
  onRetryElsewhere,
}: {
  task: TaskInfo;
  stateText: string;
  titleOf: (id: string) => string;
  onRetryElsewhere: (full: TaskInfo) => void;
}) {
  const { t, i18n } = useTranslation();
  const [full, setFull] = useState<TaskInfo | null>(null);
  useEffect(() => {
    window.orquel.tasks.get(task.id).then(setFull, () => setFull(null));
  }, [task.id, task.state]);
  const act = (action: 'cancel' | 'resume' | 'restart' | 'discard') =>
    void window.orquel.tasks.act({ id: task.id, action });
  const stopped =
    task.state === 'resumable' || task.state === 'interrupted' || task.state === 'paused';
  const live = task.state === 'running' || task.state === 'queued';
  const finished = task.state === 'done' || task.state === 'failed' || task.state === 'cancelled';

  return (
    <section className="task-card" aria-label={task.title}>
      <div className="task-card-head">
        <h3 className="section-title truncate" title={task.title}>
          {task.title} · <span className={LOOK[task.state][1]}>{stateText}</span>
        </h3>
      </div>
      {stopped && (
        <p className="mute">
          {t(task.state === 'interrupted' ? 'tasks.card.interrupted' : 'tasks.card.resumable', {
            count: task.stepsDone,
          })}
        </p>
      )}
      {task.dependsOn.length > 0 && (
        <p className="mute small">
          {t('tasks.card.after', { tasks: task.dependsOn.map(titleOf).join(', ') })}
        </p>
      )}
      {full?.prompt && (
        <div className="task-text">
          <p className="field-label">{t('tasks.card.prompt')}</p>
          <p className="task-pre">{full.prompt}</p>
        </div>
      )}
      {full?.result && (
        <div className="task-text">
          <p className="field-label">{t('tasks.card.result')}</p>
          <p className="task-pre task-result">{full.result}</p>
        </div>
      )}
      {full?.steps && full.steps.length > 0 && (
        <details className="task-steps">
          <summary>{t('tasks.card.steps', { count: full.steps.length })}</summary>
          <ol>
            {full.steps.map((st) => (
              <li key={st.seq} className="task-step">
                <span
                  className={`task-glyph ${st.state === 'done' ? 'mute' : st.state === 'failed' ? 'danger' : 'attention'}`}
                  aria-hidden="true"
                >
                  {st.state === 'done'
                    ? '✓'
                    : st.state === 'failed'
                      ? '×'
                      : st.state === 'running'
                        ? '▸'
                        : '–'}
                </span>
                <span>
                  {t('tasks.card.step', { n: st.seq })} · {t(`tasks.stepState.${st.state}`)}
                </span>
                <span className="mute small nowrap">
                  {formatWhen(st.startedAt, i18n.language, t)}
                  {st.finishedAt !== null &&
                    ` · ${t('tasks.card.took', { seconds: Math.max(0, Math.round((st.finishedAt - st.startedAt) / 100) / 10) })}`}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="task-actions">
        {stopped && (
          <>
            <button type="button" className="button button-primary" onClick={() => act('resume')}>
              {t('tasks.card.resume')}
            </button>
            <button type="button" className="button" onClick={() => act('restart')}>
              {t('tasks.card.restart')}
            </button>
            <button type="button" className="button" onClick={() => act('discard')}>
              {t('tasks.card.discard')}
            </button>
          </>
        )}
        {live && (
          <button type="button" className="button button-danger" onClick={() => act('cancel')}>
            {t('tasks.card.cancel')}
          </button>
        )}
        {finished && (
          <button type="button" className="button" onClick={() => act('restart')}>
            {t('tasks.card.again')}
          </button>
        )}
        {(task.state === 'failed' || task.state === 'cancelled') && full?.prompt && (
          <button type="button" className="button" onClick={() => onRetryElsewhere(full)}>
            {t('tasks.card.elsewhere')}
          </button>
        )}
      </div>
    </section>
  );
}

/** Lock names compare without case or slash style, as the engine does. */
const lockKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * Coordinator plans (P05's right column): each plan's steps in order, the step it waits for named
 * in words instead of drawn connectors, and the final answer last. Only the latest few plans.
 */
function Plans({ tasks, onSelect }: { tasks: TaskInfo[]; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const plans = new Map<string, TaskInfo[]>();
  // The list comes newest first; a plan's tasks are listed oldest first.
  for (const task of [...tasks].reverse())
    if (task.planId) plans.set(task.planId, [...(plans.get(task.planId) ?? []), task]);
  const latest = [...plans.values()].reverse().slice(0, 3);
  if (!latest.length) return null;
  return (
    <section className="plans" aria-labelledby={`${id}-plans`}>
      <h2 id={`${id}-plans`} className="section-title">
        {t('tasks.plan.tree')}
      </h2>
      {latest.map((plan) => {
        const final = plan.at(-1);
        const steps = plan.slice(0, -1);
        const number = new Map(steps.map((st, i) => [st.id, i + 1]));
        return (
          <ol key={final?.id} className="plan-tree" aria-label={final?.title}>
            {plan.map((task) => {
              const [glyph, tone] = LOOK[task.state];
              const isFinal = task === final;
              return (
                <li key={task.id} className={isFinal ? 'plan-tree-final' : undefined}>
                  <button
                    type="button"
                    className="row-button"
                    onClick={() => onSelect(task.id)}
                    title={task.title}
                  >
                    <span className={`task-glyph ${tone}`} aria-hidden="true">
                      {glyph}
                    </span>
                    <span className="truncate">
                      {isFinal
                        ? t('tasks.plan.finalShort')
                        : `#${number.get(task.id)} ${task.title}`}
                    </span>
                    {!isFinal && task.dependsOn.length > 0 && (
                      <span className="mute small nowrap">
                        {t('tasks.plan.afterShort', {
                          steps: task.dependsOn.map((d) => `#${number.get(d) ?? '?'}`).join(', '),
                        })}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        );
      })}
    </section>
  );
}

/** One queue per provider: how many run of how many may, and why one waits. */
function Queues({
  tasks,
  accounts,
  paused,
  now,
}: {
  tasks: TaskInfo[];
  accounts: AccountInfo[];
  paused: boolean;
  now: number;
}) {
  const { t } = useTranslation();
  const id = useId();
  const providers = [
    ...new Set<ProviderId>([...accounts.map((a) => a.provider), ...tasks.map((x) => x.provider)]),
  ];
  return (
    <aside aria-labelledby={`${id}-queues`}>
      <section className="queues">
        <h2 id={`${id}-queues`} className="section-title">
          {t('tasks.queues.title')}
        </h2>
        {providers.length === 0 ? (
          <p className="mute">{t('tasks.queues.none')}</p>
        ) : (
          <ul className="queue-list">
            {providers.map((provider) => {
              const meta = providerOf(provider);
              const mine = tasks.filter((x) => x.provider === provider);
              const busy = mine.filter((x) => x.state === 'running').length;
              const limit = queueLimit(provider);
              const waits = mine
                .filter((x) => x.state === 'queued' && x.retryAt !== null && x.retryAt > now)
                .map((x) => x.retryAt ?? 0);
              const rejected = accounts.some(
                (a) => a.provider === provider && a.keyState === 'rejected',
              );
              const [text, tone] = paused
                ? [t('tasks.queues.paused'), 'attention']
                : rejected
                  ? [t('tasks.queues.rejected'), 'danger']
                  : waits.length
                    ? [
                        t('tasks.queues.limit', {
                          seconds: Math.ceil((Math.min(...waits) - now) / 1000),
                        }),
                        'attention',
                      ]
                    : busy
                      ? [t('tasks.queues.ok'), 'live']
                      : [t('tasks.queues.free'), 'mute'];
              return (
                <li key={provider} className="queue-row">
                  <span className={`${meta.tint} truncate`}>{meta.name}</span>
                  <span
                    className="queue-bar"
                    role="meter"
                    aria-label={t('tasks.queues.meter', { provider: meta.name })}
                    aria-valuemin={0}
                    aria-valuemax={limit}
                    aria-valuenow={busy}
                  >
                    <span style={{ inlineSize: `${(busy / limit) * 100}%` }} />
                  </span>
                  <span className="num nowrap">
                    {busy} / {limit}
                  </span>
                  <span className={`queue-state ${tone}`}>{text}</span>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mute small">{t('tasks.queues.note')}</p>
      </section>
    </aside>
  );
}

/** A new task: a title, what to do, and which model does it (chosen with the model palette). */
function NewTask({
  accounts,
  initial,
  onClose,
  onCreated,
}: {
  accounts: AccountInfo[];
  initial: { title: string; prompt: string };
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(initial.title);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [palette, setPalette] = useState(0);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    // Once the dialog has placed its own focus (its first button, ×), move it to the first field.
    const frame = requestAnimationFrame(() => nameRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const typed = title.trim() !== '' || prompt.trim() !== '';
  const ok = title.trim() !== '' && prompt.trim() !== '' && choice !== null;

  const create = () => {
    if (!ok || !choice) return;
    setState('busy');
    window.orquel.tasks
      .create({
        title: title.trim(),
        prompt: prompt.trim(),
        accountId: choice.accountId,
        model: choice.model,
        effort: choice.effort,
      })
      .then(
        (task) => {
          onCreated(task.id);
          ref.current?.close();
        },
        () => setState('failed'),
      );
  };

  return (
    <dialog
      ref={ref}
      className="dialog task-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(e) => e.target === e.currentTarget && state === 'busy' && e.preventDefault()}
      // Never on a backdrop click once something was typed: it would be lost.
      onClick={(e) => isBackdropClick(e) && !typed && state !== 'busy' && ref.current?.close()}
      // The model palette is a dialog inside this one; React hands its close event up the tree too.
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {t(initial.prompt ? 'tasks.dialog.elsewhereTitle' : 'tasks.dialog.title')}
        </h1>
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
      <form
        className="task-form"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <label className="field-label" htmlFor={`${id}-name`}>
          {t('tasks.dialog.name')}
        </label>
        <input
          id={`${id}-name`}
          className="field"
          maxLength={120}
          ref={nameRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <label className="field-label" htmlFor={`${id}-prompt`}>
          {t('tasks.dialog.prompt')}
        </label>
        <textarea
          id={`${id}-prompt`}
          className="field task-prompt"
          maxLength={200_000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <p className="field-label">{t('tasks.dialog.model')}</p>
        <button
          type="button"
          className="button task-model"
          onClick={() => setPalette((n) => n + 1)}
        >
          {choice ? (
            <>
              <span
                className={
                  providerOf(accounts.find((a) => a.id === choice.accountId)?.provider ?? 'custom')
                    .tint
                }
              >
                {choice.name}
              </span>
              {choice.effort && <span className="mute"> · {choice.effort}</span>}
            </>
          ) : (
            t('tasks.dialog.pick')
          )}{' '}
          <span aria-hidden="true">▾</span>
        </button>
        <div className="dialog-actions">
          <p role="status" className="dialog-status danger">
            {state === 'failed' && t('tasks.dialog.failed')}
          </p>
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="button button-primary"
            disabled={!ok || state === 'busy'}
          >
            {t('tasks.dialog.create')}
          </button>
        </div>
      </form>
      <ModelPalette
        openRequest={palette}
        accounts={accounts}
        current={choice}
        onChoose={setChoice}
      />
    </dialog>
  );
}
