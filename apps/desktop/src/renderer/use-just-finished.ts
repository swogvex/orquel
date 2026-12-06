import { useCallback, useEffect, useRef, useState } from 'react';
import { OBI_DONE_MS, type LiveState } from './obi-state';
/**
 * Obi's "done": true for OBI_DONE_MS after something that was writing goes quiet without an error.
 * `track(key, activity)` takes every activity report; the set is read synchronously because a short
 * answer starts and ends before the next render.
 */
export function useJustFinished() {
  const [justFinished, setJustFinished] = useState(false);
  const timer = useRef(0);
  const writing = useRef(new Set<string>());
  useEffect(() => () => clearTimeout(timer.current), []);
  const track = useCallback((key: string, a: { state: LiveState } | null) => {
    if (a?.state === 'streaming') writing.current.add(key);
    else if (writing.current.delete(key) && !a) {
      setJustFinished(true);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setJustFinished(false), OBI_DONE_MS);
    }
  }, []);
  return [justFinished, track] as const;
}
