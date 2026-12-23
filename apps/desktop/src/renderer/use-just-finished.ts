import { useCallback, useEffect, useRef, useState } from 'react';
import { OBI_DONE_MS } from '@orquel/ui/obi-state';

/** Obi's "done": `finish()` when an answer ends without error; true for OBI_DONE_MS after. */
export function useJustFinished() {
  const [justFinished, setJustFinished] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const finish = useCallback(() => {
    setJustFinished(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setJustFinished(false), OBI_DONE_MS);
  }, []);
  return [justFinished, finish] as const;
}
