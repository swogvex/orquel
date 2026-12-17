import type { Artifact, ArtifactRef } from '@orquel/ipc-contract';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown } from './markdown';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ok'; artifact: Artifact };

/**
 * One HTML or Markdown block of a saved answer, in a tab of its own. HTML runs in a sandboxed frame
 * served from artifact:// with no network (main sets its CSP); Markdown is drawn by our own reader.
 */
export function ArtifactPanel({
  artifact: ref,
  hidden,
  actions,
  onTitle,
}: {
  artifact: ArtifactRef;
  hidden: boolean;
  actions?: ReactNode;
  onTitle: (title: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const { messageId, index } = ref;

  useEffect(() => {
    // A tab's artifact never changes, so the first state (loading) is the only one before this.
    let alive = true;
    window.orquel.artifacts.get({ messageId, index }).then(
      (artifact) => alive && setLoad({ state: 'ok', artifact }),
      () => alive && setLoad({ state: 'error' }),
    );
    return () => {
      alive = false;
    };
  }, [messageId, index]);

  const artifact = load.state === 'ok' ? load.artifact : null;
  const title = artifact
    ? artifact.title || t(`artifact.kind.${artifact.kind}`, { n: index + 1 })
    : t('artifact.title');
  useEffect(() => {
    onTitle(title);
  }, [title, onTitle]);

  // "copied" for a moment, then the button reads "copy source" again; same width either way.
  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), 2000);
    return () => clearTimeout(timer);
  }, [copy]);
  const copySource = () => {
    if (!artifact) return;
    navigator.clipboard.writeText(artifact.source).then(
      () => setCopy('copied'),
      () => setCopy('failed'),
    );
  };

  return (
    <section className="chat artifact" aria-labelledby={`${id}-title`} hidden={hidden}>
      <header className="chat-head">
        <h1 id={`${id}-title`} className="chat-title truncate" title={title}>
          {title}
          {artifact && (
            <span className="mute small">
              {' · '}
              {t(`artifact.kindShort.${artifact.kind}`)}
            </span>
          )}
        </h1>
        <div className="chat-tools">
          <span className="visually-hidden" role="status">
            {copy === 'idle' ? '' : t(`artifact.${copy}`)}
          </span>
          <button
            type="button"
            className="button button-small artifact-copy"
            disabled={!artifact}
            onClick={copySource}
          >
            {copy === 'idle' ? t('artifact.copy') : t(`artifact.${copy}`)}
          </button>
          {actions}
        </div>
      </header>
      <div className="artifact-body">
        {load.state === 'loading' && (
          <p className="list-state" aria-busy="true">
            {t('artifact.loading')}
          </p>
        )}
        {load.state === 'error' && (
          <div className="list-state">
            <p className="danger">{t('artifact.error')}</p>
          </div>
        )}
        {artifact?.kind === 'html' && (
          <>
            <p className="artifact-note mute small">{t('artifact.noNetwork')}</p>
            <iframe
              className="artifact-frame"
              title={title}
              // Opaque origin: its scripts run, but it cannot reach the app, popups, forms or downloads.
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              src={`artifact://view/${messageId}/${index}`}
            />
          </>
        )}
        {artifact?.kind === 'markdown' && (
          <div className="artifact-markdown" tabIndex={0} aria-label={title}>
            <div className="md">
              <Markdown source={artifact.source} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
