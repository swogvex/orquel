import type { Approval, TaskInfo, TaskState } from '@orquel/ipc-contract';
import { PLACES, type Place } from '../shared/notice';

/** What main last saw, to tell what changed since. */
export type Seen = { tasks: Map<string, TaskState>; approvals: Set<string> };

export type NotifyEvent =
  | { kind: 'done'; task: TaskInfo; minutes: number }
  | { kind: 'failed'; task: TaskInfo }
  | { kind: 'cap'; task: TaskInfo }
  | { kind: 'approval'; approval: Approval };

/** Only work that ran this long earns a "done" notification: short tasks are watched anyway. */
export const DONE_AFTER_MS = 60_000;

const ENDED: readonly TaskState[] = ['done', 'failed', 'cancelled', 'paused'];

export function snapshot(tasks: TaskInfo[], approvals: Approval[]): Seen {
  return {
    tasks: new Map(tasks.map((t) => [t.id, t.state])),
    approvals: new Set(approvals.filter((a) => a.state === 'pending').map((a) => a.id)),
  };
}

/** Changes worth a notification since `prev`. The first look (prev null) only takes note. */
export function changes(prev: Seen | null, tasks: TaskInfo[], approvals: Approval[]) {
  const events: NotifyEvent[] = [];
  if (!prev) return events;
  for (const task of tasks) {
    const before = prev.tasks.get(task.id);
    if (before === undefined || before === task.state || ENDED.includes(before)) continue;
    const ran =
      task.finishedAt !== null && task.startedAt !== null ? task.finishedAt - task.startedAt : 0;
    if (task.state === 'done' && ran >= DONE_AFTER_MS)
      events.push({ kind: 'done', task, minutes: Math.round(ran / 60_000) });
    else if (task.state === 'failed') events.push({ kind: 'failed', task });
    else if (
      task.state === 'paused' &&
      (task.error?.kind === 'cap' || task.error?.kind === 'cap_other')
    )
      events.push({ kind: 'cap', task });
  }
  for (const approval of approvals)
    if (approval.state === 'pending' && !prev.approvals.has(approval.id))
      events.push({ kind: 'approval', approval });
  return events;
}

/** A task title as a menu label: "&" would underline the next letter on Windows; long ones are cut. */
export const menuLabel = (title: string) =>
  (title.length > 60 ? `${title.slice(0, 59)}…` : title).replaceAll('&', '&&');

/**
 * The place in an `orquel://open/<place>` link from Windows (a notification button), or null.
 * Anything else on the command line, or any other orquel:// link, is ignored.
 */
export function placeFromArgs(argv: readonly string[]): Place | null {
  // Exactly the links Orquel writes (an optional trailing slash): no parsing, so "..", queries
  // or look-alike hosts never match.
  for (const arg of argv) {
    const place = PLACES.find((p) => new RegExp(`^orquel://open/${p}/?$`, 'i').test(arg));
    if (place) return place;
  }
  return null;
}

const xml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] ?? c,
  );

/**
 * A Windows toast with one button. Body and button both open `orquel://open/<place>` (protocol
 * activation: Windows starts Orquel with the link, and the running copy takes it). The button
 * only opens the place where the person decides; a toast never acts (defect 20). Every text is
 * escaped: task titles and model names come from people and models.
 */
export function toastXml(toast: {
  title: string;
  body: string;
  place: Place;
  action: string;
  silent: boolean;
  icon: string;
}): string {
  const link = `orquel://open/${toast.place}`;
  return [
    `<toast launch="${link}" activationType="protocol">`,
    '<visual><binding template="ToastGeneric">',
    `<text>${xml(toast.title)}</text>`,
    `<text>${xml(toast.body)}</text>`,
    `<image placement="appLogoOverride" src="${xml(toast.icon)}"/>`,
    '</binding></visual>',
    `<actions><action content="${xml(toast.action)}" arguments="${link}" activationType="protocol"/></actions>`,
    toast.silent ? '<audio silent="true"/>' : '',
    '</toast>',
  ].join('');
}
