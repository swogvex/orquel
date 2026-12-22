import type { Approval, TaskInfo, TaskState } from '@orquel/ipc-contract';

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
