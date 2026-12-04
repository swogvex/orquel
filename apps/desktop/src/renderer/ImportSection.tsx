import type { ImportPreview } from '@orquel/ipc-contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Step =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'preview'; preview: ImportPreview }
  | { kind: 'importing'; preview: ImportPreview }
  | { kind: 'done'; imported: number };

/** The core's error code, which travels at the end of the IPC error message. */
const codeOf = (error: unknown) =>
  (['too-big', 'bad-export'] as const).find((c) => String(error).includes(c)) ?? 'failed';

/**
 * Import ChatGPT or Claude history from the export files the user downloaded: pick the file(s), see
 * what is inside, then import. Nothing is written before "import"; conversations already imported
 * are skipped. The files are read on this PC only.
 */
export function ImportSection({ onOpen }: { onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [error, setError] = useState('');

  const choose = () => {
    setError('');
    setStep({ kind: 'reading' });
    window.orquel.imports.choose().then(
      (preview) => setStep(preview ? { kind: 'preview', preview } : { kind: 'idle' }),
      (e: unknown) => {
        setStep({ kind: 'idle' });
        setError(t(`importer.error.${codeOf(e)}`));
      },
    );
  };
  const run = (preview: ImportPreview) => {
    setStep({ kind: 'importing', preview });
    window.orquel.imports.run(preview.id).then(
      (r) => setStep({ kind: 'done', imported: r.imported }),
      () => {
        setStep({ kind: 'preview', preview });
        setError(t('importer.error.failed'));
      },
    );
  };
  const day = (ms: number) =>
    new Date(ms)
      .toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' })
      .replace('.', '')
      .toLowerCase();

  const preview = step.kind === 'preview' || step.kind === 'importing' ? step.preview : null;
  const busy = step.kind === 'reading' || step.kind === 'importing';
  return (
    <section aria-labelledby={`${id}-title`} aria-busy={busy}>
      <div className="section-head">
        <h2 id={`${id}-title`} className="section-title">
          {t('importer.title')}
        </h2>
        <p role="status" className={error ? 'status-line danger' : 'status-line'}>
          {error ||
            (step.kind === 'reading'
              ? t('importer.reading')
              : step.kind === 'importing'
                ? t('importer.importing')
                : step.kind === 'done'
                  ? t('importer.done', { count: step.imported })
                  : '')}
        </p>
      </div>
      <p className="setting-hint import-hint">{t('importer.hint')}</p>

      {preview ? (
        <div className="import-preview">
          <p className="import-source">
            {preview.sources.map((s) => t(`importer.source.${s}`)).join(' + ')}
          </p>
          {preview.conversations > 0 ? (
            <>
              <p>
                {t('importer.counts', {
                  conversations: preview.conversations,
                  messages: preview.messages,
                })}
              </p>
              {preview.from !== null && preview.to !== null && (
                <p className="mute">
                  {t('importer.range', { from: day(preview.from), to: day(preview.to) })}
                </p>
              )}
            </>
          ) : (
            <p>{t('importer.nothingNew')}</p>
          )}
          {preview.alreadyHere > 0 && (
            <p className="mute">{t('importer.alreadyHere', { count: preview.alreadyHere })}</p>
          )}
          <div className="import-actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setStep({ kind: 'idle' })}
            >
              {t(preview.conversations > 0 ? 'common.cancel' : 'common.close')}
            </button>
            {preview.conversations > 0 && (
              <button
                type="button"
                className="button button-primary"
                disabled={busy}
                onClick={() => run(preview)}
              >
                {t('importer.run', { count: preview.conversations })}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="import-actions import-actions-start">
          <button type="button" className="button" disabled={busy} onClick={choose}>
            {t('importer.choose')}
          </button>
          {step.kind === 'done' && step.imported > 0 && (
            <button type="button" className="button" onClick={onOpen}>
              {t('importer.open')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
