export type Decision = 'allowed' | 'denied' | null;
export type DemoState = {
  /** Lines each model has written so far. */
  claude: { before: number; after: number };
  gemini: number;
  gpt: number;
  asking: boolean;
  answered: boolean;
  phase: 'idle' | 'running' | 'waiting' | 'done';
  percent: number;
};

/**
 * What the demo shows `tick` steps after Run. Claude stops to ask at 3; `decidedAt` is the tick of
 * the answer. Gemini never waits for it (its own queue) and GPT starts only after Claude ends.
 */
export function demoAt(tick: number, decidedAt: number | null): DemoState {
  const upTo = (n: number, max: number) => Math.max(0, Math.min(n, max));
  const since = decidedAt === null ? -1 : tick - decidedAt;
  const before = upTo(tick, 2);
  const gemini = upTo(Math.floor((tick + 1) / 2), 3);
  const after = upTo(since + 1, 2);
  const gpt = upTo(since - 1, 3);
  const asking = tick >= 3 && decidedAt === null;
  const answered = since >= 5 && gemini === 3;
  const phase = answered ? 'done' : asking ? 'waiting' : tick > 0 ? 'running' : 'idle';
  const percent = Math.round(((before + after + gemini + gpt + Number(answered)) / 11) * 100);
  return { claude: { before, after }, gemini, gpt, asking, answered, phase, percent };
}

/** Nothing will change until the visitor does something, so the clock can stop. */
export const demoIsStill = (s: DemoState) =>
  s.phase === 'idle' || s.phase === 'done' || (s.asking && s.gemini === 3);
