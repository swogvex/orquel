import {
  MAX_PLAN_STEPS,
  type AccountInfo,
  type PlanChoice,
  type PlanStep,
  type Recipe,
} from '@orquel/ipc-contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isBackdropClick } from './dialog';
import { ModelPalette, type ModelChoice } from './ModelPalette';
import { mainModels, providerOf } from './providers';

type Phase = 'idle' | 'planning' | 'failed' | 'approving' | 'approveFailed';

/** Every model the user can hand a step to: the current ones of each account (palette rules). */
async function loadChoices(accounts: AccountInfo[]): Promise<PlanChoice[]> {
  const lists = await Promise.all(
    accounts.map((a) =>
      window.orquel.models.list(a.id).then(
        (models) =>
          mainModels(models).map((m) => ({
            accountId: a.id,
            model: m.id,
            name: `${providerOf(a.provider).name} · ${m.name}`,
          })),
        () => [],
      ),
    ),
  );
  // shortcut: the first 40 are offered to the coordinator; a picker for the list if users ask.
  return lists.flat().slice(0, 40);
}

/** Removing a step drops the links to it and renumbers the ones after it. */
export function removeStep(steps: PlanStep[], at: number): PlanStep[] {
  return steps
    .filter((_, i) => i !== at)
    .map((st) => ({
      ...st,
      dependsOn: st.dependsOn.filter((d) => d !== at).map((d) => (d > at ? d - 1 : d)),
    }));
}

/**
 * The coordinator (P25): a request, the model that plans it, then the proposed steps to edit and
 * approve. Nothing runs before "run plan". A recipe fills the steps without asking the coordinator.
 */
export function PlanDialog({
  accounts,
  onClose,
}: {
  accounts: AccountInfo[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const requestRef = useRef<HTMLTextAreaElement>(null);
  const [request, setRequest] = useState('');
  const [coordinator, setCoordinator] = useState<ModelChoice | null>(null);
  const [steps, setSteps] = useState<PlanStep[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>('idle');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [recipeName, setRecipeName] = useState('');
  const [saved, setSaved] = useState<'idle' | 'saved' | 'failed'>('idle');
  // Which model button opened the palette: -1 = the coordinator, n = step n.
  const [picking, setPicking] = useState<{ for: number; n: number }>({ for: -1, n: 0 });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    const frame = requestAnimationFrame(() => requestRef.current?.focus());
    window.orquel.recipes.list().then(setRecipes, () => setRecipes([]));
    return () => cancelAnimationFrame(frame);
  }, []);

  const modelName = (st: { accountId: string; model: string }) =>
    names[`${st.accountId}/${st.model}`] ??
    `${providerOf(accounts.find((a) => a.id === st.accountId)?.provider ?? 'custom').name} · ${st.model}`;
  const typed = request.trim() !== '' || steps.length > 0;
  const busy = phase === 'planning' || phase === 'approving';

  const propose = async () => {
    if (!coordinator || !request.trim()) return;
    setPhase('planning');
    try {
      const choices = await loadChoices(accounts);
      setNames(Object.fromEntries(choices.map((c) => [`${c.accountId}/${c.model}`, c.name])));
      const plan = await window.orquel.tasks.plan({
        request: request.trim(),
        coordinator: {
          accountId: coordinator.accountId,
          model: coordinator.model,
          effort: coordinator.effort,
        },
        choices,
      });
      setSteps(plan);
      setPhase('idle');
    } catch {
      setPhase('failed');
    }
  };

  const approve = () => {
    if (!coordinator || !steps.length) return;
    setPhase('approving');
    window.orquel.tasks
      .approve({
        request: request.trim(),
        coordinator: {
          accountId: coordinator.accountId,
          model: coordinator.model,
          effort: coordinator.effort,
        },
        steps,
      })
      .then(
        () => ref.current?.close(),
        () => setPhase('approveFailed'),
      );
  };

  const saveRecipe = () => {
    if (!recipeName.trim() || !steps.length) return;
    window.orquel.recipes.save({ name: recipeName.trim(), steps }).then(
      (r) => {
        setRecipes((list) => [...list, r].sort((a, b) => a.name.localeCompare(b.name)));
        setSaved('saved');
      },
      () => setSaved('failed'),
    );
  };

  const edit = (i: number, patch: Partial<PlanStep>) =>
    setSteps((list) => list.map((st, j) => (j === i ? { ...st, ...patch } : st)));

  const chosen = (c: ModelChoice) => {
    setNames((n) => ({ ...n, [`${c.accountId}/${c.model}`]: c.name }));
    if (picking.for < 0) setCoordinator(c);
    else edit(picking.for, { accountId: c.accountId, model: c.model, effort: c.effort });
  };
  const pick = (at: number) => setPicking((p) => ({ for: at, n: p.n + 1 }));
  const status =
    phase === 'planning'
      ? t('tasks.plan.planning')
      : phase === 'failed'
        ? t('tasks.plan.planFailed')
        : phase === 'approveFailed'
          ? t('tasks.dialog.failed')
          : saved === 'saved'
            ? t('tasks.plan.saved')
            : saved === 'failed'
              ? t('tasks.plan.saveFailed')
              : '';

  return (
    <dialog
      ref={ref}
      className="dialog plan-dialog"
      aria-labelledby={`${id}-title`}
      aria-busy={busy}
      onCancel={(e) => e.target === e.currentTarget && busy && e.preventDefault()}
      onClick={(e) => isBackdropClick(e) && !typed && !busy && ref.current?.close()}
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {t('tasks.plan.title')}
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

      <div className="plan-form">
        <label className="field-label" htmlFor={`${id}-request`}>
          {t('tasks.plan.request')}
        </label>
        <textarea
          id={`${id}-request`}
          ref={requestRef}
          className="field task-prompt"
          maxLength={20_000}
          value={request}
          onChange={(e) => setRequest(e.target.value)}
        />
        <div className="plan-row">
          <span className="field-label">{t('tasks.plan.coordinator')}</span>
          <button type="button" className="button" onClick={() => pick(-1)}>
            {coordinator ? coordinator.name : t('tasks.dialog.pick')}{' '}
            <span aria-hidden="true">▾</span>
          </button>
          <button
            type="button"
            className="button"
            disabled={!coordinator || !request.trim() || busy}
            onClick={() => void propose()}
          >
            {t(steps.length ? 'tasks.plan.again' : 'tasks.plan.propose')}
          </button>
          {recipes.length > 0 && (
            <label className="plan-recipe">
              <span className="field-label">{t('tasks.plan.recipe')}</span>
              <select
                className="field"
                value=""
                onChange={(e) => {
                  const r = recipes.find((x) => x.id === e.target.value);
                  if (r) setSteps(r.steps);
                }}
              >
                <option value="">{t('tasks.plan.recipePick')}</option>
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {steps.length > 0 && (
          <ol className="plan-steps">
            {steps.map((st, i) => (
              <li key={i} className="plan-step">
                <div className="plan-step-head">
                  <span className="mute num">#{i + 1}</span>
                  <input
                    className="field"
                    aria-label={t('tasks.plan.stepTitle', { n: i + 1 })}
                    maxLength={120}
                    value={st.title}
                    onChange={(e) => edit(i, { title: e.target.value })}
                  />
                  <button type="button" className="button button-small" onClick={() => pick(i)}>
                    {modelName(st)} <span aria-hidden="true">▾</span>
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('tasks.plan.remove', { n: i + 1 })}
                    title={t('tasks.plan.remove', { n: i + 1 })}
                    onClick={() => setSteps((list) => removeStep(list, i))}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>
                <textarea
                  className="field plan-step-prompt"
                  aria-label={t('tasks.plan.stepPrompt', { n: i + 1 })}
                  maxLength={200_000}
                  value={st.prompt}
                  onChange={(e) => edit(i, { prompt: e.target.value })}
                />
                {(st.dependsOn.length > 0 || st.files.length > 0) && (
                  <p className="mute small">
                    {st.dependsOn.length > 0 &&
                      t('tasks.plan.after', {
                        steps: st.dependsOn.map((d) => `#${d + 1}`).join(', '),
                      })}
                    {st.dependsOn.length > 0 && st.files.length > 0 && ' · '}
                    {st.files.length > 0 && t('tasks.plan.files', { files: st.files.join(', ') })}
                  </p>
                )}
              </li>
            ))}
            <li className="plan-step plan-final mute">
              {t('tasks.plan.final', { name: coordinator?.name ?? '—' })}
            </li>
          </ol>
        )}

        {steps.length > 0 && (
          <div className="plan-row">
            <input
              className="field plan-recipe-name"
              aria-label={t('tasks.plan.recipeName')}
              placeholder={t('tasks.plan.recipeName')}
              maxLength={80}
              value={recipeName}
              onChange={(e) => {
                setRecipeName(e.target.value);
                setSaved('idle');
              }}
            />
            <button
              type="button"
              className="button"
              disabled={!recipeName.trim()}
              onClick={saveRecipe}
            >
              {t('tasks.plan.save')}
            </button>
          </div>
        )}
      </div>

      <div className="dialog-actions">
        <p
          role="status"
          className={`dialog-status ${phase === 'failed' || phase === 'approveFailed' || saved === 'failed' ? 'danger' : 'mute'}`}
        >
          {status}
        </p>
        <button type="button" className="button" onClick={() => ref.current?.close()}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={
            !coordinator ||
            !request.trim() ||
            steps.length === 0 ||
            steps.length > MAX_PLAN_STEPS ||
            steps.some((st) => !st.title.trim() || !st.prompt.trim()) ||
            busy
          }
          onClick={approve}
        >
          {t('tasks.plan.run')}
        </button>
      </div>
      <ModelPalette
        openRequest={picking.n}
        accounts={accounts}
        current={picking.for < 0 ? coordinator : null}
        onChoose={chosen}
      />
    </dialog>
  );
}
