import { AllowlistEditor } from './AllowlistEditor';
import {
  PERMISSION_CHOICES,
  type PermissionMode,
  type PermissionRow,
  type PermissionScope,
  type PermissionView,
  type Project,
  type ProviderId,
} from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerOf } from './providers';
import { Segmented } from './SettingsView';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };

const MODES: PermissionMode[] = ['askAll', 'askSensitive', 'autonomous'];
const scopeKey = (s: PermissionScope) => (s.kind === 'global' ? 'global' : `${s.kind}:${s.id}`);

/**
 * Settings › permissions: one manager for every model. Pick a scope (global, a provider you use, a
 * project), then each category's rule; a rule set here can be reset so the scope inherits again.
 */
export function PermissionsView({
  scope,
  onScope,
  providers,
}: {
  scope: PermissionScope;
  onScope: (scope: PermissionScope) => void;
  /** Providers of the connected accounts. */
  providers: ProviderId[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const [projects, setProjects] = useState<Project[]>([]);
  const [view, setView] = useState<Load<PermissionView>>({ state: 'loading' });
  const [message, setMessage] = useState('');

  const load = useCallback(() => {
    window.orquel.permissions.get(scope).then(
      (data) => setView({ state: 'ok', data }),
      // The project was removed meanwhile: back to global.
      (error: unknown) =>
        String(error).includes('not-found')
          ? onScope({ kind: 'global' })
          : setView({ state: 'error' }),
    );
  }, [scope, onScope]);
  useEffect(load, [load]);
  useEffect(() => {
    window.orquel.projects.list().then(setProjects, () => setProjects([]));
  }, []);

  const set = (category: PermissionRow['category'], value: PermissionRow['value'] | null) => {
    setMessage('');
    window.orquel.permissions.set({ scope, category, value }).then(
      (data) => setView({ state: 'ok', data }),
      () => setMessage(t('permissions.saveFailed')),
    );
  };
  const setMode = (mode: PermissionMode) => {
    setMessage('');
    window.orquel.permissions
      .setMode(mode)
      .then(load, () => setMessage(t('permissions.saveFailed')));
  };

  const scopes: { key: string; scope: PermissionScope; label: string; group: string }[] = [
    { key: 'global', scope: { kind: 'global' }, label: t('permissions.scope.global'), group: '' },
    ...[...new Set(providers)].map((p) => ({
      key: `provider:${p}`,
      scope: { kind: 'provider', id: p } as const,
      label: providerOf(p).name,
      group: 'provider',
    })),
    ...projects.map((p) => ({
      key: `project:${p.id}`,
      scope: { kind: 'project', id: p.id } as const,
      label: p.name,
      group: 'project',
    })),
  ];
  const groups = ['provider', 'project'] as const;
  const current = scopes.find((s) => s.key === scopeKey(scope));
  const project = scope.kind === 'project' ? projects.find((p) => p.id === scope.id) : undefined;
  const parent = scope.kind === 'global' ? 'mode' : 'global';

  return (
    <div className="settings-column settings-column-wide permission-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('permissions.title')}</h1>
          <p className="page-subtitle">{t('permissions.subtitle')}</p>
        </div>
      </header>

      <div className="setting">
        <div className="setting-text">
          <label htmlFor={`${id}-scope`} className="setting-label">
            {t('permissions.scope.label')}
          </label>
          <span className="setting-hint path">
            {project ? project.path : t(`permissions.scope.hint.${scope.kind}`)}
          </span>
        </div>
        <select
          id={`${id}-scope`}
          className="field"
          value={current?.key ?? 'global'}
          onChange={(e) => {
            const next = scopes.find((s) => s.key === e.target.value);
            if (next) onScope(next.scope);
          }}
        >
          <option value="global">{t('permissions.scope.global')}</option>
          {groups.map(
            (g) =>
              scopes.some((s) => s.group === g) && (
                <optgroup key={g} label={t(`permissions.scope.group.${g}`)}>
                  {scopes
                    .filter((s) => s.group === g)
                    .map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                </optgroup>
              ),
          )}
        </select>
      </div>

      {view.state === 'ok' && scope.kind === 'global' && (
        <Segmented
          label={t('permissions.mode.label')}
          hint={t(`permissions.mode.hint.${view.data.mode}`)}
          value={view.data.mode}
          options={MODES.map((m) => ({ value: m, label: t(`permissions.mode.${m}`) }))}
          onChange={setMode}
        />
      )}

      <section aria-labelledby={`${id}-rules`} className="permission-rules">
        <div className="section-head">
          <h2 id={`${id}-rules`} className="section-title">
            {t('permissions.rulesTitle')}
          </h2>
          <p role="status" className="status-line danger">
            {message}
          </p>
        </div>
        {view.state === 'loading' && (
          <p className="list-state" aria-busy="true">
            {t('permissions.loading')}
          </p>
        )}
        {view.state === 'error' && (
          <div className="list-state">
            <p className="danger">{t('permissions.error')}</p>
            <button type="button" className="button" onClick={load}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {view.state === 'ok' && (
          <>
            {view.data.mode === 'askAll' && (
              <p className="setting-hint permission-mode-note">{t('permissions.askAllNote')}</p>
            )}
            {view.data.rows.map((row) => {
              const own = row.from === scope.kind;
              return (
                <Segmented
                  key={row.category}
                  label={t(`permissions.category.${row.category}.label`)}
                  hint={`${t(`permissions.category.${row.category}.hint`)} · ${t(
                    own ? 'permissions.from.here' : `permissions.from.${row.from}`,
                  )}`}
                  value={row.value}
                  options={PERMISSION_CHOICES[row.category].map((v) => ({
                    value: v,
                    label: t(`permissions.value.${v}`),
                  }))}
                  onChange={(v) => set(row.category, v)}
                  aside={
                    <button
                      type="button"
                      // Keeps its place when there is nothing to reset, so the rows never shift.
                      className="button button-small permission-reset"
                      data-idle={own ? undefined : ''}
                      aria-label={t('permissions.resetLabel', {
                        category: t(`permissions.category.${row.category}.label`),
                        parent: t(`permissions.from.${parent}`),
                      })}
                      onClick={() => set(row.category, null)}
                    >
                      {t('permissions.reset')}
                    </button>
                  }
                />
              );
            })}
          </>
        )}
        <AllowlistEditor />
        <div className="note">
          <p className="danger">
            <span aria-hidden="true">× </span>
            {t('permissions.never.title')}
          </p>
          <p className="mute">{t('permissions.never.body')}</p>
        </div>
      </section>
    </div>
  );
}
