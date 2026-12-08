import { app, session, shell, WebContentsView, type BrowserWindow, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { constants, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { copyFile, link, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  BrowserCommand,
  BrowserDownload,
  BrowserKey,
  BrowserProfile,
  BrowserShow,
  BrowserState,
  BrowserTab,
  DownloadAct,
} from '@orquel/ipc-contract';
import {
  hostOf,
  isTracker,
  isWeb,
  loadError,
  numbered,
  parseTrackers,
  safeFileName,
  toUrl,
  zoneIdentifier,
} from './browser-rules';

/** Deluge cap: tabs across every profile. */
export const MAX_TABS = 40;
/** Downloads listed in this session (finished ones beyond this drop off the list). */
const MAX_DOWNLOADS = 50;
/** Downloads running or waiting in quarantine at once: a page cannot fill the disk with them. */
const MAX_WAITING = 20;
/** Shortcuts a web page never gets: the app handles them (palette, tabs, settings…). */
const APP_KEYS = new Set(['k', 't', 'w', 'l', ',', 'tab']);
/** With Shift: search the conversations, and the kill switch that pauses every agent. */
const APP_SHIFT_KEYS = new Set(['f', 'p']);

type Tab = { state: BrowserTab; view: WebContentsView };
type Download = BrowserDownload & {
  file: string;
  url: string;
  kept: string | null;
  item: Electron.DownloadItem | null;
};

type Host = {
  dataDir: string;
  resources: string;
  window: () => BrowserWindow | null;
  send: (state: BrowserState) => void;
  key: (key: BrowserKey) => void;
};

/**
 * The integrated browser: each tab is a WebContentsView of the main window, in its profile's own
 * session (cookies, storage, cache on disk), with no preload, no Node, every permission denied and
 * only http(s) pages. Downloads land in a quarantine folder and only leave it when the user keeps
 * them. Certificate errors are never bypassed (Electron refuses them by default; nothing here
 * handles 'certificate-error').
 */
export function createBrowser(host: Host) {
  const tabs = new Map<number, Tab>();
  /** webContents id → tab, for requests and downloads. */
  const byContents = new Map<number, Tab>();
  const sessions = new Map<BrowserProfile, Session>();
  const downloads = new Map<string, Download>();
  const quarantine = join(host.dataDir, 'quarantine');
  let nextId = 1;
  let shown: Tab | null = null;
  let trackers: Set<string> | null = null;

  // Nothing waits in quarantine from an earlier run: what was not kept then is gone.
  rmSync(quarantine, { recursive: true, force: true });
  mkdirSync(quarantine, { recursive: true });

  const trackerList = () => {
    try {
      trackers ??= parseTrackers(readFileSync(join(host.resources, 'trackers.txt'), 'utf8'));
    } catch {
      trackers = new Set();
    }
    return trackers;
  };

  // Several changes per frame (loading, title, blocked counts) go out as one state message.
  let pending: NodeJS.Timeout | null = null;
  const changed = () => {
    pending ??= setTimeout(() => {
      pending = null;
      host.send(snapshot());
    }, 30);
  };
  const snapshot = (): BrowserState => ({
    tabs: [...tabs.values()].map((t) => ({ ...t.state })),
    downloads: [...downloads.values()].map(({ id, profile, name, state, received, total }) => ({
      id,
      profile,
      name,
      state,
      received,
      total,
    })),
  });

  function profileSession(profile: BrowserProfile): Session {
    const known = sessions.get(profile);
    if (known) return known;
    const s = session.fromPath(join(host.dataDir, 'browser-profiles', profile.replace(':', '-')));
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    // Off as in the app: Chromium would download a dictionary from Google.
    s.setSpellCheckerEnabled(false);
    s.setSpellCheckerLanguages([]);
    // Sites see a plain Chrome, not "Electron" or "orquel" (some refuse unknown browsers).
    s.setUserAgent(s.getUserAgent().replace(/\s(?:orquel|Electron)\/\S+/gi, ''));
    s.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (d, callback) => {
        if (d.resourceType === 'mainFrame') return callback({});
        const tab = d.webContentsId === undefined ? undefined : byContents.get(d.webContentsId);
        const target = hostOf(d.url);
        const page = tab?.state.url ? hostOf(tab.state.url) : null;
        if (target && isTracker(trackerList(), target, page)) {
          if (tab) {
            tab.state.blocked++;
            changed();
          }
          return callback({ cancel: true });
        }
        callback({});
      },
    );
    s.on('will-download', (event, item) => {
      const waiting = [...downloads.values()].filter(
        (d) => d.state === 'progress' || d.state === 'quarantined',
      );
      if (waiting.length >= MAX_WAITING) return event.preventDefault();
      const id = randomUUID();
      // No extension in quarantine: nothing there can be started by a double click.
      const file = join(quarantine, id);
      item.setSavePath(file);
      const d: Download = {
        id,
        profile,
        name: safeFileName(item.getFilename()),
        state: 'progress',
        received: 0,
        total: Math.max(0, item.getTotalBytes()),
        file,
        url: item.getURL(),
        kept: null,
        item,
      };
      downloads.set(id, d);
      trim();
      item.on('updated', () => {
        d.received = item.getReceivedBytes();
        changed();
      });
      item.once('done', (_e, state) => {
        d.item = null;
        d.received = item.getReceivedBytes();
        d.state = state === 'completed' ? 'quarantined' : 'failed';
        if (d.state === 'failed') void unlink(file).catch(() => undefined);
        changed();
      });
      changed();
    });
    sessions.set(profile, s);
    return s;
  }

  /** Oldest finished downloads drop off the list (a kept file stays where it was saved). */
  function trim() {
    for (const d of downloads.values()) {
      if (downloads.size <= MAX_DOWNLOADS) break;
      if (d.state === 'kept' || d.state === 'failed') downloads.delete(d.id);
    }
  }

  function open(profile: BrowserProfile, url: string | null): number | null {
    if (tabs.size >= MAX_TABS) return null;
    const view = new WebContentsView({
      webPreferences: {
        session: profileSession(profile),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        safeDialogs: true,
        navigateOnDragDrop: false,
        autoplayPolicy: 'document-user-activation-required',
      },
    });
    view.setBackgroundColor('#ffffff');
    const wc = view.webContents;
    const tab: Tab = {
      view,
      state: {
        id: nextId++,
        profile,
        url: null,
        title: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        blocked: 0,
        error: null,
        crashed: false,
      },
    };
    tabs.set(tab.state.id, tab);
    byContents.set(wc.id, tab);
    const s = tab.state;
    const sync = () => {
      if (wc.isDestroyed()) return;
      s.canGoBack = wc.navigationHistory.canGoBack();
      s.canGoForward = wc.navigationHistory.canGoForward();
      changed();
    };

    // Links that open a window open a tab of the same profile instead (only web pages).
    wc.setWindowOpenHandler(({ url: target }) => {
      if (isWeb(target)) open(profile, target);
      return { action: 'deny' };
    });
    const guard = (e: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
      if (e.isMainFrame && !isWeb(e.url)) e.preventDefault();
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isSameDocument) return;
      s.error = null;
      s.crashed = false;
      changed();
    });
    wc.on('did-start-loading', () => {
      s.loading = true;
      changed();
    });
    wc.on('did-stop-loading', () => {
      s.loading = false;
      sync();
    });
    const onUrl = (_e: unknown, url: string) => {
      if (isWeb(url)) s.url = url;
      sync();
    };
    // A new document (not a download, which starts a navigation that never commits) brings its own
    // title and its own trackers.
    wc.on('did-navigate', (e, url) => {
      s.title = '';
      s.blocked = 0;
      onUrl(e, url);
    });
    wc.on('did-navigate-in-page', (e, url, isMainFrame) => isMainFrame && onUrl(e, url));
    wc.on('page-title-updated', (_e, title) => {
      s.title = title.slice(0, 300);
      changed();
    });
    wc.on('did-fail-load', (_e, code, _description, url, isMainFrame) => {
      // -3 is a navigation replaced by another one (or stopped): not an error to show.
      if (!isMainFrame || code === -3) return;
      s.error = { kind: loadError(code), code, url: isWeb(url) ? url : (s.url ?? '') };
      // An error page has no title of its own: the tab shows the failed host.
      s.title = '';
      if (isWeb(url)) s.url = url;
      changed();
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      s.crashed = true;
      s.loading = false;
      changed();
    });
    // App shortcuts reach the app even while the page has the focus; reload and history keys work
    // here directly.
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      const ctrl = input.control && !input.meta;
      if (key === 'f5' || (ctrl && key === 'r')) {
        e.preventDefault();
        return run({ type: 'reload', tab: s.id });
      }
      if (input.alt && !ctrl && (key === 'arrowleft' || key === 'arrowright')) {
        e.preventDefault();
        return run({ type: key === 'arrowleft' ? 'back' : 'forward', tab: s.id });
      }
      if (ctrl && (APP_KEYS.has(key) || (input.shift && APP_SHIFT_KEYS.has(key)))) {
        e.preventDefault();
        host.key({ key: input.key, ctrl: true, shift: input.shift, alt: input.alt });
      }
    });
    wc.once('destroyed', () => byContents.delete(wc.id));

    if (url) void wc.loadURL(url).catch(() => undefined);
    changed();
    return s.id;
  }

  function close(tab: Tab) {
    if (shown === tab) show(null);
    tabs.delete(tab.state.id);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    changed();
  }

  function show(request: BrowserShow) {
    const win = host.window();
    const next = request ? (tabs.get(request.tab) ?? null) : null;
    if (shown && shown !== next && win && !win.isDestroyed())
      win.contentView.removeChildView(shown.view);
    shown = next;
    if (!next || !request || !win || win.isDestroyed()) return;
    // The page measures in CSS pixels; views are placed in window pixels.
    const zoom = win.webContents.getZoomFactor();
    const r = request.rect;
    win.contentView.addChildView(next.view);
    next.view.setBounds({
      x: Math.round(r.x * zoom),
      y: Math.round(r.y * zoom),
      width: Math.round(r.width * zoom),
      height: Math.round(r.height * zoom),
    });
  }

  function run(c: BrowserCommand): number | null {
    if (c.type === 'open') return open(c.profile, null);
    const tab = tabs.get(c.tab);
    if (!tab) return null;
    const wc = tab.view.webContents;
    const history = wc.navigationHistory;
    if (c.type === 'navigate') {
      const url = toUrl(c.input);
      if (!url) return null;
      tab.state.url = url;
      tab.state.error = null;
      void wc.loadURL(url).catch(() => undefined);
      wc.focus();
    } else if (c.type === 'back' && history.canGoBack()) history.goBack();
    else if (c.type === 'forward' && history.canGoForward()) history.goForward();
    else if (c.type === 'reload') {
      tab.state.error = null;
      tab.state.crashed = false;
      // After an error or a crash the page on screen is not the address: load the address again.
      if (tab.state.url && (wc.getURL() !== tab.state.url || wc.isCrashed()))
        void wc.loadURL(tab.state.url).catch(() => undefined);
      else wc.reload();
    } else if (c.type === 'stop') wc.stop();
    else if (c.type === 'close') close(tab);
    else if (c.type === 'focus') wc.focus();
    changed();
    return tab.state.id;
  }

  /** Downloads being kept or discarded: a second click does nothing meanwhile. */
  const acting = new Set<string>();
  async function act({ id, action }: DownloadAct) {
    const d = downloads.get(id);
    if (!d || acting.has(id)) return;
    acting.add(id);
    try {
      await actOn(d, action);
    } finally {
      acting.delete(id);
      changed();
    }
  }
  async function actOn(d: Download, action: DownloadAct['action']) {
    const id = d.id;
    if (action === 'cancel') d.item?.cancel();
    else if (action === 'discard' && d.state === 'quarantined') {
      await unlink(d.file).catch(() => undefined);
      downloads.delete(id);
    } else if (action === 'keep' && d.state === 'quarantined') {
      d.kept = await keep(d);
      d.state = 'kept';
    } else if (action === 'show' && d.kept) shell.showItemInFolder(d.kept);
  }

  /** Moves a quarantined file to Downloads under a free name and marks it as from the internet. */
  async function keep(d: Download): Promise<string> {
    const folder = app.getPath('downloads');
    await mkdir(folder, { recursive: true });
    for (let n = 0; n < 1000; n++) {
      const target = join(folder, numbered(d.name, n));
      // Both fail when the name is taken, so nothing of the user's is ever overwritten.
      const placed = await link(d.file, target).then(
        () => true,
        (e: NodeJS.ErrnoException) =>
          e.code === 'EEXIST'
            ? false
            : copyFile(d.file, target, constants.COPYFILE_EXCL).then(
                () => true,
                (e2: NodeJS.ErrnoException) => {
                  if (e2.code === 'EEXIST') return false;
                  throw e2;
                },
              ),
      );
      if (!placed) continue;
      await unlink(d.file).catch(() => undefined);
      if (process.platform === 'win32')
        await writeFile(`${target}:Zone.Identifier`, zoneIdentifier(d.url)).catch(() => undefined);
      return target;
    }
    throw new Error('no free name');
  }

  return {
    run,
    show,
    act,
    state: snapshot,
    /** Whether these web contents are a browser tab (they navigate; app windows never do). */
    owns: (s: Session) => [...sessions.values()].includes(s),
    destroy() {
      for (const tab of [...tabs.values()]) close(tab);
      for (const d of downloads.values()) d.item?.cancel();
    },
  };
}
