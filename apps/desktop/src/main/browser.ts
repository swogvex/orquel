import { app, session, shell, WebContentsView, type BrowserWindow, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { constants, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { copyFile, link, mkdir, unlink, writeFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { isPrivateIp } from '@orquel/ipc-contract';
import type {
  BrowseElement,
  BrowseRequest,
  BrowserAction,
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
import { devtools, type Ref } from './browser-agent';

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

/** A chat's agent in its tab: numbered elements of its last read, and actions waiting for the user. */
type AgentTab = {
  conversationId: string;
  refs: Map<number, Ref>;
  waiters: Set<(ok: boolean) => void>;
  tools: ReturnType<typeof devtools>;
  /** What the user said yes to for the action running now: sending a form, or a download. */
  allow: 'submit' | 'download' | null;
  /** What the page tried during the action and was stopped (sending data, a download, a window). */
  stopped: Set<string>;
  /** A response came from this computer or its network (a name that changed its address). */
  offside: boolean;
  /** Ends the wait for a page as soon as it turns out to be offside. */
  wake: () => void;
  /** Resolves once responses are watched: nothing loads before. */
  watching: Promise<void>;
};
/** Requests that only read; anything else sends data. */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Errors of an action the core can explain; anything else is "failed". */
const PASSED = new Set(['timeout', 'changed', 'secret', 'not-editable', 'blocked-address']);
type Tab = { state: BrowserTab; view: WebContentsView; agent?: AgentTab };
/** How long an agent's action waits while the user holds its tab. */
const CONTROL_WAIT_MS = 10 * 60_000;
/** Loading a page for an agent, and what a click or Enter may start. */
const LOAD_MS = 30_000;
const SETTLE_MS = 15_000;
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
  /** The agent of a tab while it drives it (not while the user holds the tab). */
  const held = (tab: Tab | undefined) =>
    tab?.agent && !tab.state.agent?.controlled ? tab.agent : undefined;
  /** An agent drives a tab of this profile. */
  const agentIn = (profile: BrowserProfile) =>
    [...agentTabs.values()].some((t) => t.state.profile === profile && held(t));
  /** Each chat's tab. */
  const agentTabs = new Map<string, Tab>();
  // Tests only: the prompt-injection pages are served on this PC. Ignored in packaged builds.
  const allowLocal = !app.isPackaged && process.env['ORQUEL_BROWSER_LOCAL'] === '1';
  const verdicts = new Map<string, { blocked: boolean; at: number }>();
  /**
   * Agent profiles never reach this PC or its network (a router page, Ollama, a dev server): a
   * literal private address, localhost, or a name that resolves to one.
   */
  async function blockedHost(name: string): Promise<boolean> {
    if (allowLocal) return false;
    const h = name.replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost')) return true;
    if (isIP(h)) return isPrivateIp(h);
    const known = verdicts.get(h);
    if (known && Date.now() - known.at < 60_000) return known.blocked;
    const blocked = await lookup(h, { all: true }).then(
      (all) => all.some((a) => isPrivateIp(a.address)),
      () => false,
    );
    if (verdicts.size > 2000) verdicts.clear();
    verdicts.set(h, { blocked, at: Date.now() });
    return blocked;
  }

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
        const tab = d.webContentsId === undefined ? undefined : byContents.get(d.webContentsId);
        const target = hostOf(d.url);
        const page = tab?.state.url ? hostOf(tab.state.url) : null;
        if (d.resourceType !== 'mainFrame' && target && isTracker(trackerList(), target, page)) {
          if (tab) {
            tab.state.blocked++;
            changed();
          }
          return callback({ cancel: true });
        }
        if (profile === 'personal' || !target) return callback({});
        // While an agent drives a tab, its page sends nothing the user did not say yes to (a script
        // submitting a form, a fetch on click); a service worker of that profile neither.
        const a = held(tab);
        if (!READS.has(d.method) && (a ? a.allow !== 'submit' : !tab && agentIn(profile))) {
          a?.stopped.add('sending data');
          return callback({ cancel: true });
        }
        void blockedHost(target).then((blocked) => callback({ cancel: blocked }));
      },
    );
    s.on('will-download', (event, item, contents) => {
      // An agent downloads only what the user said yes to (not a pop-up, a redirect or a script).
      const a = held(byContents.get(contents.id));
      if (a && a.allow !== 'download') {
        a.stopped.add('a download');
        return event.preventDefault();
      }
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
        // An agent's tab keeps working while it is not on screen.
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor('#ffffff');
    // A size before it is first shown, so a page an agent opens off screen lays out like a window.
    view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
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
        agent: null,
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

    // One new tab per click or key press: a page cannot fill the tab list on its own.
    let pressed = 0;
    wc.on('input-event', (_e, input) => {
      if (['mouseDown', 'keyDown', 'rawKeyDown', 'gestureTap'].includes(input.type))
        pressed = Date.now();
    });
    // Links that open a window open a tab of the same profile instead (only web pages).
    // An agent's page opens none (they would be tabs the agent does not drive).
    wc.setWindowOpenHandler(({ url: target }) => {
      const a = held(tab);
      if (a) a.stopped.add('a new window');
      else if (isWeb(target) && Date.now() - pressed < 5_000) {
        pressed = 0;
        open(profile, target);
      }
      return { action: 'deny' };
    });
    // "Leave this page?" never traps an agent on it.
    wc.on('will-prevent-unload', (e) => {
      if (held(tab)) e.preventDefault();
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
      // The numbers of the last read belong to the page that was there.
      tab.agent?.refs.clear();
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
    if (tab.agent) {
      agentTabs.delete(tab.agent.conversationId);
      for (const wake of [...tab.agent.waiters]) wake(false);
    }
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
    else if ((c.type === 'control' || c.type === 'release') && tab.agent && tab.state.agent) {
      tab.state.agent.controlled = c.type === 'control';
      if (c.type === 'release') for (const wake of [...tab.agent.waiters]) wake(true);
    }
    changed();
    return tab.state.id;
  }

  /** Resolves once the user gives the tab back (at once when they do not hold it). */
  function released(tab: Tab): Promise<void> {
    const agent = tab.agent;
    if (!agent || !tab.state.agent?.controlled) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const wake = (ok: boolean) => {
        clearTimeout(timer);
        agent.waiters.delete(wake);
        if (ok) resolve();
        else reject(new Error(tabs.has(tab.state.id) ? 'user-control' : 'no-tab'));
      };
      const timer = setTimeout(() => wake(false), CONTROL_WAIT_MS);
      agent.waiters.add(wake);
    });
  }

  /** Waits for what a click or Enter started to finish loading (or for nothing to start). */
  async function settle(wc: Electron.WebContents) {
    await new Promise((r) => setTimeout(r, 400));
    if (!wc.isDestroyed() && wc.isLoading())
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SETTLE_MS);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
  }

  const where = (tab: Tab) =>
    `Title: ${tab.state.title || '(none)'}\nAddress: ${tab.state.url ?? '(none)'}`;

  /** Opens the chat's tab on its first open_page (or a new one when its profile changed). */
  function agentTab(req: Extract<BrowseRequest, { op: 'open' }>): Tab {
    let tab = agentTabs.get(req.conversationId);
    if (tab && tab.state.profile !== req.profile) {
      close(tab);
      tab = undefined;
    }
    if (tab) return tab;
    const id = open(req.profile, null);
    tab = id === null ? undefined : tabs.get(id);
    if (!tab) throw new Error('failed');
    const a: AgentTab = {
      conversationId: req.conversationId,
      refs: new Map(),
      waiters: new Set(),
      tools: devtools(tab.view.webContents),
      allow: null,
      stopped: new Set(),
      offside: false,
      wake: () => undefined,
      watching: Promise.resolve(),
    };
    tab.agent = a;
    const wc = tab.view.webContents;
    // The address a response really came from: a page on this computer or its network is left at
    // once, whatever its name said when it was checked.
    // DevTools answers once the tab has a page: an empty one first.
    a.watching = wc
      .loadURL('about:blank')
      .catch(() => undefined)
      .then(() =>
        a.tools.watch((ip) => {
          if (allowLocal || !isPrivateIp(ip.replace(/^\[|\]$/g, ''))) return;
          a.offside = true;
          a.refs.clear();
          a.wake();
          // Out of DevTools' own callback: navigating from inside it stalls the message loop.
          setImmediate(() => {
            if (!wc.isDestroyed()) void wc.loadURL('about:blank').catch(() => undefined);
          });
        }),
      )
      .catch(() => undefined);
    tab.state.agent = { conversationId: req.conversationId, controlled: false, actions: [] };
    agentTabs.set(req.conversationId, tab);
    return tab;
  }

  /**
   * One action of a chat's agent, asked by the core after it checked the rules (and the user said
   * yes where needed). Each chat has one tab, in its project's profile or the agents' general one.
   */
  async function agent(
    req: BrowseRequest,
  ): Promise<{ text: string; element: BrowseElement | null }> {
    if (req.op === 'open') {
      const target = hostOf(req.url);
      if (!isWeb(req.url) || !target || (await blockedHost(target)))
        throw new Error('blocked-address');
    }
    const tab = req.op === 'open' ? agentTab(req) : agentTabs.get(req.conversationId);
    const a = tab?.agent;
    if (!tab || !a || !tab.state.agent || tab.view.webContents.isDestroyed())
      throw new Error('no-tab');
    await released(tab);
    const wc = tab.view.webContents;
    if (req.op === 'open') {
      await a.watching;
      a.offside = false;
    } else if (a.offside) throw new Error('blocked-address');
    const ref = req.op === 'open' || req.op === 'read' ? undefined : a.refs.get(req.ref);
    if (req.op === 'inspect') return { text: '', element: ref ? await a.tools.inspect(ref) : null };
    if ((req.op === 'click' || req.op === 'type') && !ref) throw new Error('not-found');

    const label = ref && 'ref' in req ? `#${req.ref} ${ref.role} ${ref.name}`.trim() : '';
    const action: BrowserAction = {
      op: req.op,
      detail: (req.op === 'open' ? req.url : label).slice(0, 300),
      state: 'running',
    };
    const actions = tab.state.agent.actions;
    actions.push(action);
    if (actions.length > 30) actions.shift();
    changed();
    a.stopped.clear();
    a.allow = req.op === 'click' || req.op === 'type' ? req.allow : null;
    try {
      let text: string;
      if (req.op === 'open') {
        const state: BrowserTab = tab.state;
        state.url = req.url;
        state.error = null;
        let failed = false;
        await Promise.race([
          wc.loadURL(req.url).catch(() => (failed = true)),
          new Promise((r) => setTimeout(r, LOAD_MS)),
          new Promise<void>((r) => (a.wake = r)),
        ]);
        text = failed
          ? `The page could not open (${(tab.state as BrowserTab).error?.kind ?? 'error'}).\n${where(tab)}`
          : `Opened.\n${where(tab)}\nUse read_page to see it.`;
        if (a.offside) throw new Error('blocked-address');
      } else if (req.op === 'read') {
        const read = await a.tools.read();
        a.refs = read.refs;
        text = `${where(tab)}\n\n${read.text || '(no text)'}`;
      } else if (req.op === 'click' && ref) {
        await a.tools.click(ref, req.allow);
        await settle(wc);
        text = `Clicked ${label}.\n${where(tab)}`;
      } else if (req.op === 'type' && ref) {
        await a.tools.type(ref, req.text, req.enter);
        // Also without Enter: a page script may send or navigate on input.
        await settle(wc);
        text = `Typed into ${label}${req.enter ? ' and pressed Enter' : ''}.\n${where(tab)}`;
      } else throw new Error('failed');
      if (a.stopped.size)
        text += `\nOrquel stopped what the page tried next (${[...a.stopped].join(', ')}): that needs the user's yes on a control that does it.`;
      action.state = 'done';
      return { text, element: null };
    } catch (error) {
      action.state = 'failed';
      const code = error instanceof Error ? error.message : '';
      throw new Error(PASSED.has(code) ? code : 'failed');
    } finally {
      a.allow = null;
      setTimeout(() => void a.tools.hideHighlight(), 1500);
      changed();
    }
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
    agent,
    state: snapshot,
    /** Whether these web contents are a browser tab (they navigate; app windows never do). */
    owns: (s: Session) => [...sessions.values()].includes(s),
    destroy() {
      for (const tab of [...tabs.values()]) close(tab);
      for (const d of downloads.values()) d.item?.cancel();
    },
  };
}
