/**
 * What this copy may do. `open`: before launch, nothing is held back. `checking`: the first moments
 * of a start. `free`: one chat with any model; the rest needs a licence (core/src/access.ts).
 */
export type Access = {
  mode: 'open' | 'checking' | 'licence' | 'trial' | 'free';
  daysLeft: number;
};
