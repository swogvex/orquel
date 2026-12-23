// Pure: no React, no timers, so it is unit-tested without a DOM.
export const OBI_STATES = [
  'idle',
  'listening',
  'thinking',
  'streaming',
  'done',
  'approval',
  'error',
] as const;
export type ObiState = (typeof OBI_STATES)[number];

/** How long Obi stays happy after an answer ends without error. */
export const OBI_DONE_MS = 2500;

/** Same values as ChatPanel's Activity['state'] (waiting = sent, no words yet). */
export type LiveState = 'waiting' | 'streaming' | 'error';

export type ObiInputs = {
  /** Live state of every panel or provider Obi speaks for (one entry each). */
  live: readonly LiveState[];
  /** Approvals waiting in the inbox that this Obi covers (all of them for the status bar). */
  approvals: number;
  /** An answer ended without error less than OBI_DONE_MS ago. */
  justFinished: boolean;
  /** The composer has focus and text in it (only for the Obi next to that composer). */
  composing: boolean;
};

/**
 * One state for one Obi. Order = what the person most needs to know first:
 * something waits for their yes > something failed > words are arriving > a model is thinking >
 * an answer just ended > they are typing > nothing happens.
 */
export function obiState(i: ObiInputs): ObiState {
  if (i.approvals > 0) return 'approval';
  if (i.live.includes('error')) return 'error';
  if (i.live.includes('streaming')) return 'streaming';
  if (i.live.includes('waiting')) return 'thinking';
  if (i.justFinished) return 'done';
  if (i.composing) return 'listening';
  return 'idle';
}

/** i18n key for the visible state text next to Obi (packages/i18n: mascot.state.*). */
export const obiStateKey = (s: ObiState) => `mascot.state.${s}` as const;
