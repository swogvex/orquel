/** Where a notice can take you; an `orquel://open/<place>` link names one of these. */
export const PLACES = ['tasks', 'approvals', 'usage'] as const;
export type Place = (typeof PLACES)[number];

/** One notice, already in the person's language; drawn by Windows or inside the app. */
export type Notice = {
  kind: 'done' | 'failed' | 'approval' | 'cap';
  title: string;
  body: string;
  place: Place;
  /** The button: it opens the place, it never decides anything (defect 20). */
  action: string;
};
