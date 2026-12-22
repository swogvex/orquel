import type { Approval, TaskInfo, TaskList } from '@orquel/ipc-contract';
import { Menu, Notification, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { Settings } from '../shared/settings';
import { translate } from './i18n';
import { changes, menuLabel, snapshot, type NotifyEvent, type Seen } from './notify';

export type Place = 'tasks' | 'approvals';

type Deps = {
  icon: string;
  read: () => Promise<{ list: TaskList; approvals: Approval[] }>;
  settings: () => Settings;
  /** While locked the menu and notifications give counts only, never names (defect 18). */
  locked: () => boolean;
  lockNow: () => void;
  /** True when no Orquel window has the focus: only then does Windows show a notification. */
  inBackground: () => boolean;
  open: (place?: Place) => void;
  setPaused: (paused: boolean) => void;
  quick: () => void;
  quit: () => void;
};

/** Work that still holds a queue slot: closing the app interrupts it. */
export const isActive = (task: TaskInfo) =>
  task.state === 'running' || task.state === 'queued' || task.state === 'waiting_approval';

/** Names of running tasks shown in the tray menu; the rest is a count. */
const MENU_TASKS = 5;

/**
 * The tray icon (native menu: decision F) and Windows notifications. Both read the same task and
 * approval lists, again each time the core says they changed.
 */
export function createBackground(deps: Deps) {
  const tray = new Tray(nativeImage.createFromPath(deps.icon).resize({ width: 16, height: 16 }));
  tray.on('click', () => deps.open());
  const t = (key: string, values?: Record<string, string | number>) =>
    translate(deps.settings().language, key, values);
  let state: { list: TaskList; approvals: Approval[] } = {
    list: { paused: false, tasks: [] },
    approvals: [],
  };
  let seen: Seen | null = null;
  // A notification Electron no longer references is collected, and its click is lost.
  const shown = new Set<Notification>();

  const draw = () => {
    const active = state.list.tasks.filter(isActive);
    const pending = state.approvals.filter((a) => a.state === 'pending');
    const status = t('tray.status', { tasks: active.length, approvals: pending.length });
    tray.setToolTip(`orquel · ${status}`);
    const menu: MenuItemConstructorOptions[] = [
      { label: status, enabled: false },
      ...(deps.locked() ? [] : active).slice(0, MENU_TASKS).map((task) => ({
        label: `▶ ${menuLabel(task.title)}`,
        click: () => deps.open('tasks'),
      })),
      ...(!deps.locked() && active.length > MENU_TASKS
        ? [
            {
              label: t('tray.more', { count: active.length - MENU_TASKS }),
              click: () => deps.open('tasks'),
            },
          ]
        : []),
      ...(pending.length
        ? [
            {
              label: `[!] ${t('tray.approvals', { count: pending.length })}`,
              click: () => deps.open('approvals'),
            },
          ]
        : []),
      { type: 'separator' },
      { label: t('tray.open'), click: () => deps.open() },
      {
        label: t(state.list.paused ? 'tray.resumeAll' : 'tray.pauseAll'),
        click: () => deps.setPaused(!state.list.paused),
      },
      ...(deps.locked() ? [] : [{ label: t('tray.quick'), click: deps.quick }]),
      ...(deps.settings().lock && !deps.locked()
        ? [{ label: t('tray.lockNow'), click: deps.lockNow }]
        : []),
      { type: 'separator' },
      { label: t(active.length ? 'tray.quitStops' : 'tray.quit'), click: deps.quit },
    ];
    tray.setContextMenu(Menu.buildFromTemplate(menu));
  };

  const text = (e: NotifyEvent): { title: string; body: string; place: Place } | null => {
    const s = deps.settings();
    if (e.kind === 'approval')
      return s.notifyApproval
        ? {
            title: `[!] ${t('notify.approval.title')}`,
            body: t('notify.approval.body', { model: e.approval.model, what: e.approval.resource }),
            place: 'approvals',
          }
        : null;
    const where = `${e.task.title} · ${e.task.model}`;
    if (e.kind === 'done')
      return s.notifyDone
        ? {
            title: `✓ ${t('notify.done.title')}`,
            body: `${where} · ${t('notify.done.minutes', { count: e.minutes })}`,
            place: 'tasks',
          }
        : null;
    if (e.kind === 'cap')
      return s.notifyCap
        ? {
            title: `[!] ${t('notify.cap.title')}`,
            body: `${where} · ${t('notify.cap.body')}`,
            place: 'tasks',
          }
        : null;
    if (!s.notifyFailed) return null;
    const why = e.task.error ? ` · ${t(`providers.error.${e.task.error.kind}`)}` : '';
    return { title: `× ${t('notify.failed.title')}`, body: `${where}${why}`, place: 'tasks' };
  };

  const notify = (e: NotifyEvent) => {
    const message = text(e);
    if (!message || !deps.inBackground() || !Notification.isSupported()) return;
    // A notification never acts: clicking it opens the place where the person decides (defect 20).
    const n = new Notification({
      title: message.title,
      body: deps.locked() ? t('notify.lockedBody') : message.body,
      silent: !deps.settings().notifySound,
      icon: deps.icon,
    });
    shown.add(n);
    n.on('click', () => deps.open(message.place));
    n.on('close', () => shown.delete(n));
    n.show();
  };

  let reading = false;
  let again = false;
  const refresh = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        const next = await deps.read();
        const events = changes(seen, next.list.tasks, next.approvals);
        seen = snapshot(next.list.tasks, next.approvals);
        state = next;
        draw();
        for (const e of events) notify(e);
      } while (again);
    } catch {
      // The core is starting, recovering or gone: the menu keeps what it last knew.
    } finally {
      reading = false;
    }
  };

  draw();
  void refresh();
  return {
    refresh,
    /** After a language change or a lock change. */
    redraw: draw,
    destroy: () => tray.destroy(),
  };
}
