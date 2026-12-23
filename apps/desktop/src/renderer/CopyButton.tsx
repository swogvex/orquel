import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Copies `text`; it reads "copied" for a moment, then "copy" again, at the same width. */
export function CopyButton({
  text,
  label,
  className = '',
}: {
  text: string;
  /** What it copies, for screen readers. */
  label: string;
  className?: string;
}) {
  const { t } = useTranslation();
  // A number so a second click starts the two seconds again.
  const [state, setState] = useState<{ result: 'copied' | 'failed'; at: number } | null>(null);
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(null), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const report = (result: 'copied' | 'failed') => setState({ result, at: Date.now() });
  return (
    <>
      <button
        type="button"
        className={`turn-action copy-button ${className}`}
        data-reported={state ? true : undefined}
        aria-label={label}
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => report('copied'),
            () => report('failed'),
          )
        }
      >
        {t(state ? `copy.${state.result}` : 'copy.copy')}
      </button>
      <span className="visually-hidden" role="status">
        {state ? t(`copy.${state.result}`) : ''}
      </span>
    </>
  );
}
