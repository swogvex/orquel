import {
  parseSkill,
  SKILL_PRECEDENCE,
  type AccountInfo,
  type SkillDetail,
  type SkillInfo,
  type SkillPick,
  type SkillPlace,
  type SkillPreview,
  type SkillScope,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { isBackdropClick } from './dialog';
import { formatWhen } from './format';
import { arrowFocus } from './keyboard';
import { useGate } from './access';
import { providerOf } from './providers';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };
const FILTERS = ['all', ...SKILL_PRECEDENCE.toReversed()] as const;
type Filter = (typeof FILTERS)[number];
/** Codes the core answers with, each explained in words. */
const PROBLEMS = [
  'bad-skill',
  'duplicate',
  'not-found',
  'too-big',
  'too-many',
  'outside',
  'no-skill',
  'bad-url',
] as const;
const problemOf = (error: unknown) => PROBLEMS.find((c) => String(error).includes(c)) ?? 'failed';
const TEMPLATE = '---\nname: \ndescription: \nkind: instruction\n---\n\n';

/**
 * Skills (P07): reusable instructions, tools and workflows in the SKILL.md format, each applied at one
 * scope. The list shows where each applies; the side shows the selected one, why it applies, and its
 * SKILL.md.
 */
export function SkillsView({ accounts }: { accounts: AccountInfo[] }) {
  const { gate } = useGate();
  const { t } = useTranslation();
  const id = useId();
  const [skills, setSkills] = useState<Load<SkillInfo[]>>({ state: 'loading' });
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState({ text: '', error: false });
  const [editing, setEditing] = useState<SkillDetail | 'new' | null>(null);
  const [installing, setInstalling] = useState(false);
  const [history, setHistory] = useState<SkillDetail | null>(null);
  const [toRemove, setToRemove] = useState<SkillInfo | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(() => {
    window.orquel.skills.list().then(
      (data) => {
        setSkills({ state: 'ok', data });
        setSelected((s) => (s && data.some((x) => x.id === s) ? s : (data[0]?.id ?? null)));
      },
      () => setSkills({ state: 'error' }),
    );
  }, []);
  useEffect(load, [load]);

  const all = skills.state === 'ok' ? skills.data : [];
  const shown = filter === 'all' ? all : all.filter((s) => s.scope === filter);
  const current = all.find((s) => s.id === selected) ?? null;
  const say = (text: string, error = false) => setMessage({ text, error });
  const saved = (skill: SkillInfo, key: string) => {
    say(t(key, { name: skill.name }));
    setSelected(skill.id);
    setVersion((n) => n + 1);
    load();
  };

  return (
    <div className="settings-column settings-column-wide skills-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('skills.title')}</h1>
          <p className="page-subtitle">{t('skills.subtitle')}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="button" onClick={() => gate(() => setInstalling(true))}>
            {t('skills.install.button')}
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => gate(() => setEditing('new'))}
          >
            + {t('skills.new')}
          </button>
        </div>
      </header>

      <div className="page-grid">
        <section className="page-main skills-main" aria-labelledby={`${id}-list`}>
          <div className="section-head">
            <h2 id={`${id}-list`} className="section-title">
              {t('skills.listTitle')}
            </h2>
            <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
              {message.text}
            </p>
          </div>
          <div className="skills-filters" role="radiogroup" aria-label={t('skills.filter')}>
            {FILTERS.map((f) => (
              <label key={f} className="skills-filter">
                <input
                  type="radio"
                  name={`${id}-filter`}
                  checked={filter === f}
                  onChange={() => setFilter(f)}
                />
                <span className="nowrap">
                  {f === 'all' ? t('skills.all') : t(`skills.scope.${f}`)}{' '}
                  <span className="mute">
                    {f === 'all' ? all.length : all.filter((s) => s.scope === f).length}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <p className="mute small skills-precedence">{t('skills.precedence')}</p>

          {skills.state === 'loading' ? (
            <p className="list-state" aria-busy="true">
              {t('skills.loading')}
            </p>
          ) : skills.state === 'error' ? (
            <div className="list-state">
              <p className="danger">{t('skills.error')}</p>
              <button type="button" className="button" onClick={load}>
                {t('common.retry')}
              </button>
            </div>
          ) : shown.length === 0 ? (
            <div className="list-state">
              <p>{all.length ? t('skills.emptyFilter') : t('skills.empty')}</p>
            </div>
          ) : (
            <ul className="skill-list" onKeyDown={(e) => arrowFocus(e)}>
              {shown.map((s) => (
                <li key={s.id} className="skill-row" aria-current={s.id === selected || undefined}>
                  <button
                    type="button"
                    className="row-button skill-row-button"
                    aria-pressed={s.id === selected}
                    onClick={() => setSelected(s.id)}
                  >
                    <span className={s.enabled ? 'skill-state live' : 'skill-state mute'}>
                      <span aria-hidden="true">{s.enabled ? '✓' : '○'} </span>
                      {t(s.enabled ? 'skills.on' : 'skills.off')}
                    </span>
                    <span className="skill-name">
                      <span className="skill-title">{s.name}</span>
                      <span className="mute small skill-desc">{s.description}</span>
                    </span>
                    <span className="skill-place mute small">
                      <PlaceText skill={s} />
                      <span> · {t(`skills.kind.${s.kind}`)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="page-side">
          {current ? (
            <SkillCard
              key={`${current.id}-${version}`}
              skill={current}
              onEdit={setEditing}
              onHistory={setHistory}
              onToggle={() =>
                window.orquel.skills.update({ id: current.id, enabled: !current.enabled }).then(
                  (s) => saved(s, s.enabled ? 'skills.turnedOn' : 'skills.turnedOff'),
                  () => say(t('skills.problem.failed'), true),
                )
              }
              onExport={() =>
                window.orquel.skills.export(current.id).then(
                  (done) => done && say(t('skills.exported', { name: current.name })),
                  () => say(t('skills.problem.failed'), true),
                )
              }
              onRemove={() => setToRemove(current)}
            />
          ) : (
            skills.state === 'ok' &&
            all.length === 0 && (
              <section className="skill-card" aria-label={t('skills.start.title')}>
                <h2 className="section-title">{t('skills.start.title')}</h2>
                <p className="mute">{t('skills.start.body')}</p>
              </section>
            )
          )}
        </div>
      </div>

      {editing && (
        <SkillEditor
          skill={editing === 'new' ? null : editing}
          accounts={accounts}
          onClose={() => setEditing(null)}
          onSaved={(s) => saved(s, editing === 'new' ? 'skills.created' : 'skills.savedVersion')}
        />
      )}
      {installing && (
        <InstallDialog
          accounts={accounts}
          onClose={() => setInstalling(false)}
          onInstalled={(s) => saved(s, 'skills.installed')}
        />
      )}
      {history && (
        <HistoryDialog
          skill={history}
          onClose={() => setHistory(null)}
          onRestored={(s) => saved(s, 'skills.restored')}
        />
      )}
      <ConfirmDialog
        open={toRemove !== null}
        title={t('skills.removeDialog.title', { name: toRemove?.name ?? '' })}
        confirmLabel={t('skills.removeDialog.confirm')}
        onConfirm={() =>
          toRemove
            ? window.orquel.skills.remove(toRemove.id).then(() => {
                say(t('skills.removed', { name: toRemove.name }));
                setToRemove(null);
                load();
              })
            : Promise.resolve()
        }
        onClose={() => setToRemove(null)}
      >
        <p>{t('skills.removeDialog.body')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** "account · work" — the scope in words and what it applies to, by the name the user knows. */
function PlaceText({ skill }: { skill: SkillInfo }) {
  const { t } = useTranslation();
  const name =
    skill.scope === 'provider'
      ? providerOf(skill.target as AccountInfo['provider']).name
      : skill.targetName;
  return (
    <span>
      {t(`skills.scope.${skill.scope}`)}
      {skill.scope !== 'global' &&
        (name === null ? (
          <span className="attention"> · {t('skills.targetGone')}</span>
        ) : (
          <span> · {name}</span>
        ))}
    </span>
  );
}

/** The selected skill: where it applies and why, what it brings, its SKILL.md, and its actions. */
function SkillCard({
  skill,
  onEdit,
  onHistory,
  onToggle,
  onExport,
  onRemove,
}: {
  skill: SkillInfo;
  onEdit: (detail: SkillDetail) => void;
  onHistory: (detail: SkillDetail) => void;
  onToggle: () => void;
  onExport: () => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [detail, setDetail] = useState<Load<SkillDetail>>({ state: 'loading' });
  useEffect(() => {
    window.orquel.skills.get(skill.id).then(
      (data) => setDetail({ state: 'ok', data }),
      () => setDetail({ state: 'error' }),
    );
  }, [skill.id]);
  const ready = detail.state === 'ok' ? detail.data : null;

  return (
    <section className="skill-card" aria-labelledby={`skill-${skill.id}`}>
      <div className="skill-card-head">
        <h2 id={`skill-${skill.id}`} className="section-title truncate" title={skill.name}>
          {skill.name}
        </h2>
        <span className="mute small nowrap">
          {t('skills.versionShort', { version: skill.version })}
        </span>
      </div>
      <div className="task-actions">
        <button
          type="button"
          className="button button-small"
          disabled={!ready}
          onClick={() => ready && onEdit(ready)}
        >
          {t('skills.edit')}
        </button>
        <button
          type="button"
          className="button button-small"
          disabled={!ready}
          onClick={() => ready && onHistory(ready)}
        >
          {t('skills.history.button')}
        </button>
        <button type="button" className="button button-small" onClick={onToggle}>
          {t(skill.enabled ? 'skills.turnOff' : 'skills.turnOn')}
        </button>
        <button type="button" className="button button-small" onClick={onExport}>
          {t('skills.export')}
        </button>
        <button type="button" className="button button-small button-danger" onClick={onRemove}>
          {t('skills.remove')}
        </button>
      </div>
      <dl className="skill-facts">
        <div className="fact">
          <dt>{t('skills.fact.state')}</dt>
          <dd className={skill.enabled ? 'live' : 'mute'}>
            {t(skill.enabled ? 'skills.on' : 'skills.off')}
          </dd>
        </div>
        <div className="fact">
          <dt>{t('skills.fact.appliesTo')}</dt>
          <dd>
            <PlaceText skill={skill} />
          </dd>
        </div>
        <div className="fact">
          <dt>{t('skills.fact.kind')}</dt>
          <dd>{t(`skills.kind.${skill.kind}`)}</dd>
        </div>
        <div className="fact">
          <dt>{t('skills.fact.source')}</dt>
          <dd className="truncate" title={skill.origin ?? undefined}>
            {t(`skills.source.${skill.source}`)}
            {skill.origin && <span className="mute"> · {skill.origin}</span>}
          </dd>
        </div>
        <div className="fact">
          <dt>{t('skills.fact.changed')}</dt>
          <dd>{formatWhen(skill.updatedAt, i18n.language, t)}</dd>
        </div>
      </dl>
      <p className="mute small">{t(`skills.why.${skill.scope}`)}</p>
      {skill.kind === 'tool' && <p className="mute small">{t('skills.toolsNote')}</p>}
      {skill.files.length > 0 && (
        <details className="skill-files">
          <summary className="mute small">
            {t('skills.files', { count: skill.files.length })}
            {skill.scripts > 0 && ` · ${t('skills.scripts', { count: skill.scripts })}`}
          </summary>
          <ul className="mute small">
            {skill.files.map((f) => (
              <li key={f} className="path">
                {f}
              </li>
            ))}
          </ul>
        </details>
      )}
      {skill.scripts > 0 && <p className="attention small">{t('skills.scriptsNote')}</p>}
      {detail.state === 'error' && <p className="danger">{t('skills.detailError')}</p>}
      {ready && (
        <pre className="skill-body" tabIndex={0} aria-label={t('skills.bodyLabel')}>
          {ready.body}
        </pre>
      )}
    </section>
  );
}

/** A modal that closes with Esc, × and a click outside (not while busy or with unsaved typing). */
export function Modal({
  title,
  className,
  guard,
  onClose,
  children,
}: {
  title: string;
  className?: string;
  /** True while closing would lose typing or stop an action. */
  guard: boolean;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (dialog && !dialog.open) {
      dialog.showModal();
      // showModal focuses the first button (×): the first field gets it instead.
      requestAnimationFrame(() =>
        dialog.querySelector<HTMLElement>('input:not([type=radio]), textarea, select')?.focus(),
      );
    }
  }, [dialog]);
  const close = () => dialog?.close();
  return (
    <dialog
      ref={setDialog}
      className={`dialog ${className ?? ''}`}
      aria-labelledby={`${id}-title`}
      onClick={(e) => isBackdropClick(e) && !guard && close()}
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-top">
        <h1 id={`${id}-title`} className="dialog-title">
          {title}
        </h1>
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={close}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {children(close)}
    </dialog>
  );
}

/** Where a skill applies: the scope, then what in it (none for global). */
function PlacePicker({
  place,
  accounts,
  onChange,
}: {
  place: SkillPlace;
  accounts: AccountInfo[];
  onChange: (place: SkillPlace) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const options = useTargets(place.scope, accounts);
  const models = place.scope === 'model';
  return (
    <div className="skill-place-picker">
      <label className="field-label" htmlFor={`${id}-scope`}>
        {t('skills.place.scope')}
      </label>
      <label className="field-label" htmlFor={`${id}-target`}>
        {place.scope === 'global' ? '' : t(`skills.place.target.${place.scope}`)}
      </label>
      <select
        id={`${id}-scope`}
        className="field"
        value={place.scope}
        onChange={(e) => {
          const scope = e.target.value as SkillScope;
          onChange({ scope, target: '' });
        }}
      >
        {SKILL_PRECEDENCE.toReversed().map((s) => (
          <option key={s} value={s}>
            {t(`skills.scope.${s}`)}
          </option>
        ))}
      </select>
      {place.scope === 'global' ? (
        <p className="mute small skill-place-all">{t('skills.place.everywhere')}</p>
      ) : models ? (
        <>
          <input
            id={`${id}-target`}
            className="field"
            list={`${id}-models`}
            maxLength={200}
            spellCheck={false}
            placeholder={t('skills.place.modelHint')}
            value={place.target}
            onChange={(e) => onChange({ ...place, target: e.target.value.trim() })}
          />
          <datalist id={`${id}-models`}>
            {options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </datalist>
        </>
      ) : (
        <select
          id={`${id}-target`}
          className="field"
          value={place.target}
          disabled={!options?.length}
          onChange={(e) => onChange({ ...place, target: e.target.value })}
        >
          <option value="">
            {options === null
              ? t('skills.place.loading')
              : options.length
                ? t('skills.place.pick')
                : t(`skills.place.none.${place.scope}`)}
          </option>
          {options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

type Option = { value: string; label: string };
/** The things a scope can point at, as the user names them; null while loading. */
function useTargets(scope: SkillScope, accounts: AccountInfo[]): Option[] | null {
  // Accounts and providers are known already; projects, chats and models are asked for.
  const known: Option[] | null =
    scope === 'global'
      ? []
      : scope === 'provider'
        ? [...new Set(accounts.map((a) => a.provider))].map((p) => ({
            value: p,
            label: providerOf(p).name,
          }))
        : scope === 'account'
          ? accounts.map((a) => ({
              value: a.id,
              label: `${a.alias} · ${providerOf(a.provider).name}`,
            }))
          : null;
  const [asked, setAsked] = useState<{ scope: SkillScope; options: Option[] } | null>(null);
  const ask = known === null;
  useEffect(() => {
    if (!ask) return;
    let alive = true;
    const request: Promise<Option[]> =
      scope === 'project'
        ? window.orquel.projects
            .list()
            .then((ps) => ps.map((p) => ({ value: p.id, label: p.name })))
        : scope === 'conversation'
          ? window.orquel.conversations
              .list({ view: 'active', query: '', limit: 200 })
              .then((l) => l.items.map((c) => ({ value: c.id, label: c.title })))
          : Promise.all(accounts.map((a) => window.orquel.models.list(a.id).catch(() => []))).then(
              (lists) => {
                const seen = new Map<string, string>();
                for (const m of lists.flat()) seen.set(m.id, m.name);
                return [...seen].map(([value, label]) => ({ value, label }));
              },
            );
    const set = (options: Option[]) => alive && setAsked({ scope, options });
    request.then(set, () => set([]));
    return () => {
      alive = false;
    };
  }, [ask, scope, accounts]);
  return known ?? (asked?.scope === scope ? asked.options : null);
}

/** New skill or edit: the place and the whole SKILL.md, checked as it is typed. */
function SkillEditor({
  skill,
  accounts,
  onClose,
  onSaved,
}: {
  skill: SkillDetail | null;
  accounts: AccountInfo[];
  onClose: () => void;
  onSaved: (skill: SkillInfo) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [place, setPlace] = useState<SkillPlace>(
    skill ? { scope: skill.scope, target: skill.target } : { scope: 'global', target: '' },
  );
  const [body, setBody] = useState(skill?.body ?? TEMPLATE);
  const [state, setState] = useState<'idle' | 'busy' | { problem: string }>('idle');
  const parsed = parseSkill(body);
  const placed = place.scope === 'global' || place.target !== '';
  const typed = body !== (skill?.body ?? TEMPLATE);
  const save = (close: () => void) => {
    setState('busy');
    const done = skill
      ? window.orquel.skills.update({ id: skill.id, body, place })
      : window.orquel.skills.create({ body, ...place });
    done.then(
      (s) => {
        onSaved(s);
        close();
      },
      (error: unknown) => setState({ problem: problemOf(error) }),
    );
  };
  return (
    <Modal
      title={
        skill ? t('skills.editor.editTitle', { name: skill.name }) : t('skills.editor.newTitle')
      }
      className="skill-dialog"
      guard={typed || state === 'busy'}
      onClose={onClose}
    >
      {(close) => (
        <form
          className="task-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!parsed.problem && placed) save(close);
          }}
        >
          <PlacePicker place={place} accounts={accounts} onChange={setPlace} />
          <label className="field-label" htmlFor={`${id}-body`}>
            {t('skills.editor.body')}
          </label>
          <textarea
            id={`${id}-body`}
            className="field skill-editor"
            spellCheck={false}
            maxLength={100_000}
            value={body}
            aria-invalid={typed && parsed.problem !== null}
            aria-describedby={`${id}-check`}
            onChange={(e) => setBody(e.target.value)}
          />
          <p
            id={`${id}-check`}
            className={typed && parsed.problem ? 'small attention' : 'small mute'}
          >
            {parsed.problem
              ? t(`skills.parse.${parsed.problem}`)
              : t('skills.editor.reads', {
                  name: parsed.name,
                  kind: t(`skills.kind.${parsed.kind}`),
                })}
          </p>
          <div className="dialog-actions">
            <p role="status" className="dialog-status danger">
              {typeof state === 'object' && t(`skills.problem.${state.problem}`)}
            </p>
            <button type="button" className="button" onClick={close}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="button button-primary"
              disabled={parsed.problem !== null || !placed || state === 'busy'}
            >
              {skill ? t('skills.editor.save') : t('skills.editor.create')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Install: pick a source, read everything it holds, then choose one skill and where it applies. */
function InstallDialog({
  accounts,
  onClose,
  onInstalled,
}: {
  accounts: AccountInfo[];
  onClose: () => void;
  onInstalled: (skill: SkillInfo) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [source, setSource] = useState<SkillPick | 'github'>('file');
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [index, setIndex] = useState(0);
  const [place, setPlace] = useState<SkillPlace>({ scope: 'global', target: '' });
  const [enabled, setEnabled] = useState(true);
  const [state, setState] = useState<'idle' | 'reading' | 'busy' | { problem: string }>('idle');
  const candidate = preview?.candidates[index];
  const pickCandidate = (p: SkillPreview, i: number) => {
    setIndex(i);
    // The scope its frontmatter suggests; global needs no target, others are picked here.
    const scope = p.candidates[i]?.scope ?? 'global';
    setPlace({ scope, target: '' });
  };
  const read = () => {
    setState('reading');
    const ask =
      source === 'github'
        ? window.orquel.skills.fromGithub(url.trim())
        : window.orquel.skills.choose(source);
    ask.then(
      (p) => {
        setState('idle');
        if (!p) return;
        setPreview(p);
        const first = p.candidates.findIndex((c) => c.problem === null);
        pickCandidate(p, first < 0 ? 0 : first);
      },
      (error: unknown) => setState({ problem: problemOf(error) }),
    );
  };
  const install = (close: () => void) => {
    if (!preview) return;
    setState('busy');
    window.orquel.skills.install({ id: preview.id, index, ...place, enabled }).then(
      (s) => {
        onInstalled(s);
        close();
      },
      (error: unknown) => setState({ problem: problemOf(error) }),
    );
  };
  const githubOk = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/.test(url.trim());
  const placed = place.scope === 'global' || place.target !== '';

  return (
    <Modal
      title={t('skills.install.title')}
      className="skill-dialog"
      guard={state === 'busy' || state === 'reading'}
      onClose={onClose}
    >
      {(close) => (
        <div className="task-form">
          <div className="skills-filters" role="radiogroup" aria-label={t('skills.install.from')}>
            {(['file', 'folder', 'zip', 'github'] as const).map((s) => (
              <label key={s} className="skills-filter">
                <input
                  type="radio"
                  name={`${id}-source`}
                  checked={source === s}
                  onChange={() => {
                    setSource(s);
                    setPreview(null);
                    setState('idle');
                  }}
                />
                <span className="nowrap">{t(`skills.install.source.${s}`)}</span>
              </label>
            ))}
          </div>
          <div className="skill-source-row">
            {source === 'github' ? (
              <input
                className="field"
                type="url"
                inputMode="url"
                spellCheck={false}
                maxLength={500}
                aria-label={t('skills.install.urlLabel')}
                placeholder="https://github.com/owner/repo"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && githubOk && read()}
              />
            ) : (
              <p className="mute small">{t(`skills.install.hint.${source}`)}</p>
            )}
            <button
              type="button"
              className="button"
              disabled={state === 'reading' || (source === 'github' && !githubOk)}
              onClick={read}
            >
              {state === 'reading'
                ? t('skills.install.reading')
                : source === 'github'
                  ? t('skills.install.download')
                  : t('skills.install.choose')}
            </button>
          </div>

          {preview && (
            <>
              {preview.candidates.length > 1 && (
                <>
                  <label className="field-label" htmlFor={`${id}-which`}>
                    {t('skills.install.which', { count: preview.candidates.length })}
                  </label>
                  <select
                    id={`${id}-which`}
                    className="field"
                    value={index}
                    onChange={(e) => pickCandidate(preview, Number(e.target.value))}
                  >
                    {preview.candidates.map((c, i) => (
                      <option key={c.dir || i} value={i}>
                        {c.name || c.dir || t('skills.install.unnamed')}
                        {c.problem ? ` — ${t('skills.install.cannot')}` : ''}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {candidate && (
                <section className="skill-preview" aria-label={t('skills.install.previewLabel')}>
                  <p>
                    <strong>{candidate.name || t('skills.install.unnamed')}</strong>
                    <span className="mute"> · {t(`skills.kind.${candidate.kind}`)}</span>
                  </p>
                  {candidate.description && <p className="mute small">{candidate.description}</p>}
                  {candidate.problem && (
                    <p className="attention small">{t(`skills.parse.${candidate.problem}`)}</p>
                  )}
                  {candidate.files.length > 0 && (
                    <p className="mute small">
                      {t('skills.files', { count: candidate.files.length })}
                      {candidate.scripts.length > 0 &&
                        ` · ${t('skills.scripts', { count: candidate.scripts.length })}`}
                    </p>
                  )}
                  {candidate.scripts.length > 0 && (
                    <p className="attention small">{t('skills.scriptsNote')}</p>
                  )}
                  <pre className="skill-body" tabIndex={0} aria-label={t('skills.bodyLabel')}>
                    {candidate.body}
                  </pre>
                </section>
              )}
              {candidate && !candidate.problem && (
                <>
                  <PlacePicker place={place} accounts={accounts} onChange={setPlace} />
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                    />
                    {t('skills.install.turnOn')}
                  </label>
                </>
              )}
            </>
          )}
          <div className="dialog-actions">
            <p role="status" className="dialog-status danger">
              {typeof state === 'object' && t(`skills.problem.${state.problem}`)}
            </p>
            <button type="button" className="button" onClick={close}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={!candidate || candidate.problem !== null || !placed || state === 'busy'}
              onClick={() => install(close)}
            >
              {t('skills.install.confirm')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Every saved version, newest first; an older one can be read and saved again as the newest. */
function HistoryDialog({
  skill,
  onClose,
  onRestored,
}: {
  skill: SkillDetail;
  onClose: () => void;
  onRestored: (skill: SkillInfo) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [version, setVersion] = useState(skill.version);
  const [older, setOlder] = useState<{ version: number; body: Load<string> } | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const current = version === skill.version;
  useEffect(() => {
    if (current) return;
    let alive = true;
    window.orquel.skills.version(skill.id, version).then(
      (data) => alive && setOlder({ version, body: { state: 'ok', data } }),
      () => alive && setOlder({ version, body: { state: 'error' } }),
    );
    return () => {
      alive = false;
    };
  }, [current, version, skill.id]);
  const body: Load<string> = current
    ? { state: 'ok', data: skill.body }
    : older?.version === version
      ? older.body
      : { state: 'loading' };
  return (
    <Modal
      title={t('skills.history.title', { name: skill.name })}
      className="skill-dialog"
      guard={state === 'busy'}
      onClose={onClose}
    >
      {(close) => (
        <div className="skill-history">
          <div
            className="skill-versions"
            role="radiogroup"
            aria-label={t('skills.history.versions')}
          >
            {skill.versions.map((v) => (
              <label key={v.version} className="skill-version">
                <input
                  type="radio"
                  name={`${id}-version`}
                  checked={version === v.version}
                  onChange={() => setVersion(v.version)}
                />
                <span className="nowrap">
                  {t('skills.versionShort', { version: v.version })}
                  {v.version === skill.version && (
                    <span className="mute"> · {t('skills.history.current')}</span>
                  )}
                </span>
                <span className="mute small nowrap">
                  {formatWhen(v.createdAt, i18n.language, t)}
                </span>
              </label>
            ))}
          </div>
          <pre
            className="skill-body"
            tabIndex={0}
            aria-label={t('skills.bodyLabel')}
            aria-busy={body.state === 'loading'}
          >
            {body.state === 'ok'
              ? body.data
              : body.state === 'error'
                ? t('skills.detailError')
                : ''}
          </pre>
          <div className="dialog-actions">
            <p role="status" className="dialog-status danger">
              {state === 'failed' && t('skills.problem.failed')}
            </p>
            <button type="button" className="button" onClick={close}>
              {t('common.close')}
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={version === skill.version || state === 'busy'}
              onClick={() => {
                setState('busy');
                window.orquel.skills.restore(skill.id, version).then(
                  (s) => {
                    onRestored(s);
                    close();
                  },
                  () => setState('failed'),
                );
              }}
            >
              {t('skills.history.restore', { version })}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
