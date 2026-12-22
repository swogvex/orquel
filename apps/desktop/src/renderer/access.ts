import { useEffect, useState } from 'react';
import type { Access } from '../shared/access';

const ASK = 'orquel:licence';
/** Shows the "this needs a licence" dialog of this window (LicenceDialog). */
export const askLicence = () => window.dispatchEvent(new Event(ASK));

/** Calls back when something here, or main refusing a command, needs a licence. */
export function onLicenceAsked(cb: () => void): () => void {
  window.addEventListener(ASK, cb);
  const off = window.orquel.access.onNeeded(cb);
  return () => {
    window.removeEventListener(ASK, cb);
    off();
  };
}

export function useAccess(): Access {
  const [access, setAccess] = useState<Access>({ mode: 'checking', daysLeft: 0 });
  useEffect(() => window.orquel.access.onChange(setAccess), []);
  return access;
}

/**
 * Free mode, and `gate`: runs the action, or in free mode asks for a licence instead. Only so the
 * answer comes before filling in a form: the core refuses on its own.
 */
export function useGate() {
  const free = useAccess().mode === 'free';
  return { free, gate: (act: () => void) => (free ? askLicence() : act()) };
}
