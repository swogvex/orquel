import type { Project } from '@orquel/ipc-contract';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { formatWhen } from './format';
import { arrowFocus } from './keyboard';
import { Path } from './StorageView';

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ok'; data: T };
/** Codes the core gives when a folder cannot be a project. */
const REFUSALS = ['bad-folder', 'overlap', 'too-many'] as const;

/**
 * Projects: the folders agents may work in. Outside them agents touch nothing. Removing a project only
 * makes Orquel forget it (and its rules); the folder stays on disk.
 */
export function ProjectsView({ onPermissions }: { onPermissions: (project: Project) => void }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [projects, setProjects] = useState<Load<Project[]>>({ state: 'loading' });
  const [message, setMessage] = useState({ text: '', error: false });
  const [adding, setAdding] = useState(false);
  const [toRemove, setToRemove] = useState<Project>();

  const load = useCallback(() => {
    window.orquel.projects.list().then(
      (data) => setProjects({ state: 'ok', data }),
      () => setProjects({ state: 'error' }),
    );
  }, []);
  useEffect(load, [load]);

  const add = () => {
    setAdding(true);
    setMessage({ text: '', error: false });
    window.orquel.projects
      .choose()
      .then(
        (project) =>
          project &&
          setMessage({ text: t('projects.added', { name: project.name }), error: false }),
        (error: unknown) => {
          const code = REFUSALS.find((c) => String(error).includes(c));
          setMessage({ text: t(`projects.refused.${code ?? 'failed'}`), error: true });
        },
      )
      .finally(() => {
        setAdding(false);
        load();
      });
  };
  const remove = (project: Project) =>
    window.orquel.projects.remove(project.id).then(() => {
      setToRemove(undefined);
      setMessage({ text: t('projects.removed', { name: project.name }), error: false });
      load();
    });

  const put = (saved: Project) =>
    setProjects((all) =>
      all.state === 'ok'
        ? { state: 'ok', data: all.data.map((p) => (p.id === saved.id ? saved : p)) }
        : all,
    );
  // The box follows the click at once; a save that fails puts it back.
  const setSwitch = (project: Project, key: 'isolate' | 'memory', on: boolean) => {
    put({ ...project, [key]: on });
    const saving =
      key === 'isolate'
        ? window.orquel.projects.setIsolate(project.id, on)
        : window.orquel.projects.setMemory(project.id, on);
    saving.then(
      (saved) => {
        put(saved);
        setMessage({
          text: t(`projects.${key}${on ? 'On' : 'Off'}`, { name: saved.name }),
          error: false,
        });
      },
      () => {
        put(project);
        setMessage({ text: t(`projects.${key}Failed`), error: true });
      },
    );
  };

  return (
    <div className="settings-column settings-column-wide">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">{t('projects.title')}</h1>
          <p className="page-subtitle">{t('projects.subtitle')}</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={add}
            disabled={adding || projects.state !== 'ok'}
          >
            {adding ? t('projects.adding') : t('projects.add')}
          </button>
        </div>
      </header>

      <section aria-labelledby={`${id}-list`} className="projects-section">
        <div className="section-head">
          <h2 id={`${id}-list`} className="section-title">
            {t('projects.listTitle')}
          </h2>
          <p role="status" className={message.error ? 'status-line danger' : 'status-line'}>
            {message.text}
          </p>
        </div>
        {projects.state === 'loading' && (
          <p className="list-state" aria-busy="true">
            {t('projects.loading')}
          </p>
        )}
        {projects.state === 'error' && (
          <div className="list-state">
            <p className="danger">{t('projects.error')}</p>
            <button type="button" className="button" onClick={load}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {projects.state === 'ok' && projects.data.length === 0 && (
          <p className="list-state mute">{t('projects.empty')}</p>
        )}
        {projects.state === 'ok' && projects.data.length > 0 && (
          <ul className="project-list" onKeyDown={(e) => arrowFocus(e)}>
            {projects.data.map((p) => (
              <li key={p.id} className="project-row">
                <span className="project-name">{p.name}</span>
                <span className="project-path mute path">
                  <Path path={p.path} />
                </span>
                <span className="project-when mute nowrap">
                  {formatWhen(p.createdAt, i18n.language, t)}
                </span>
                <label className="check project-isolate nowrap">
                  <input
                    type="checkbox"
                    checked={p.isolate}
                    aria-label={t('projects.isolateLabel', { name: p.name })}
                    onChange={(e) => setSwitch(p, 'isolate', e.target.checked)}
                  />
                  {t('projects.isolate')}
                </label>
                <label className="check project-isolate nowrap">
                  <input
                    type="checkbox"
                    checked={p.memory}
                    aria-label={t('projects.memoryLabel', { name: p.name })}
                    onChange={(e) => setSwitch(p, 'memory', e.target.checked)}
                  />
                  {t('projects.memory')}
                </label>
                <span className="project-actions">
                  <button
                    type="button"
                    className="button button-small"
                    aria-label={t('projects.permissionsLabel', { name: p.name })}
                    onClick={() => onPermissions(p)}
                  >
                    {t('projects.permissions')}
                  </button>
                  <button
                    type="button"
                    className="button button-small"
                    aria-label={t('projects.removeLabel', { name: p.name })}
                    onClick={() => setToRemove(p)}
                  >
                    {t('projects.remove')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="note">
          <p className="live">
            <span aria-hidden="true">✓ </span>
            {t('projects.note.title')}
          </p>
          <p className="mute">{t('projects.note.body')}</p>
          <p className="mute">{t('projects.noteIsolate')}</p>
          <p className="mute">{t('projects.noteMemory')}</p>
        </div>
      </section>

      <ConfirmDialog
        open={toRemove !== undefined}
        title={t('projects.removeDialog.title', { name: toRemove?.name ?? '' })}
        confirmLabel={t('projects.removeDialog.confirm')}
        onConfirm={() => (toRemove ? remove(toRemove) : Promise.resolve())}
        onClose={() => setToRemove(undefined)}
      >
        {toRemove && (
          <p className="path">
            <Path path={toRemove.path} />
          </p>
        )}
        <p>{t('projects.removeDialog.body')}</p>
      </ConfirmDialog>
    </div>
  );
}
