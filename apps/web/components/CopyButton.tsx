'use client';

import { useEffect, useState } from 'react';

/** Copies `text`; it reads "copied" for two seconds, at the same width. */
export function CopyButton({
  text,
  label,
  words,
}: {
  text: string;
  /** What it copies, for screen readers. */
  label?: string;
  words: { copy: string; copied: string; failed: string };
}) {
  // The time makes a second click start the two seconds again.
  const [state, setState] = useState<{ result: 'copied' | 'failed'; at: number } | null>(null);
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(null), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const report = (result: 'copied' | 'failed') => setState({ result, at: Date.now() });
  const longest = Math.max(...Object.values(words).map((w) => w.length));
  return (
    <>
      <button
        type="button"
        className="button button-small"
        style={{ minInlineSize: `calc(${longest}ch + 1.5rem)` }}
        aria-label={label}
        data-result={state?.result}
        onClick={() =>
          // The clipboard is missing on plain http.
          (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
            () => report('copied'),
            () => report('failed'),
          )
        }
      >
        {words[state?.result ?? 'copy']}
      </button>
      <span className="visually-hidden" role="status">
        {state ? words[state.result] : ''}
      </span>
    </>
  );
}
