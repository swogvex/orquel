import { describe, expect, it } from 'vitest';
import { OBI_STATES, obiState, type ObiInputs } from './obi-state';

const base: ObiInputs = { live: [], approvals: 0, justFinished: false, composing: false };

describe('obiState', () => {
  it('is idle when nothing happens', () => {
    expect(obiState(base)).toBe('idle');
  });
  it('listens while the person types', () => {
    expect(obiState({ ...base, composing: true })).toBe('listening');
  });
  it('thinks while a model has not written yet, streams once words arrive', () => {
    expect(obiState({ ...base, live: ['waiting'] })).toBe('thinking');
    expect(obiState({ ...base, live: ['waiting', 'streaming'] })).toBe('streaming');
  });
  it('is happy right after an answer, unless something else is live', () => {
    expect(obiState({ ...base, justFinished: true, composing: true })).toBe('done');
    expect(obiState({ ...base, justFinished: true, live: ['waiting'] })).toBe('thinking');
  });
  it('shows an error over work in progress', () => {
    expect(obiState({ ...base, live: ['streaming', 'error'] })).toBe('error');
  });
  it('puts a pending approval above everything', () => {
    expect(obiState({ ...base, approvals: 1, live: ['error', 'streaming'] })).toBe('approval');
  });
  it('only returns known states', () => {
    for (const approvals of [0, 2])
      for (const live of [[], ['waiting'], ['streaming'], ['error']] as const)
        for (const justFinished of [false, true])
          for (const composing of [false, true])
            expect(OBI_STATES).toContain(obiState({ live, approvals, justFinished, composing }));
  });
});
