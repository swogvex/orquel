import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  screen,
  safeStorage,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasEncryptedData } from '@orquel/core/files';
import { pickLanguage } from '@orquel/i18n';
import { BackupId } from '@orquel/ipc-contract';
import { CH } from '../shared/ipc';
import { loadSettings, parsePatch, type Settings } from '../shared/settings';
import { resolveAppPath } from './app-path';
import { startCore } from './core';
import { chromiumKeySaved, createSecretStore, databaseKey } from './secrets';
import { readJson, writeJson } from './store';
import { restoreWindowState } from './window-state';

// The renderer is served from app:// instead of file://, so page code cannot read arbitrary local files.
const RENDERER_ROOT = join(__dirname, '../renderer');
const APP_ORIGIN = 'app://orquel';
const MIN = { x: 0, y: 0, width: 960, height: 640 };
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// With DirectComposition, Windows shows white strips for a frame or two while a window grows during a
// drag-resize; without it the uncovered area takes the window background colour (0 of 80 frames white
// vs 7 of 80 in a drag test, same idle memory/CPU). Revisit if transparency or Mica is ever needed.
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-direct-composition');

const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const trustedOrigins = new Set([APP_ORIGIN, ...(devUrl ? [new URL(devUrl).origin] : [])]);

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
const windowFile = () => join(app.getPath('userData'), 'window-state.json');
let settings: Settings;
let core: ReturnType<typeof startCore>;

// Night/day --bg, so the window never flashes another colour before the renderer paints.
const backgroundFor = (theme: Settings['theme']) =>
  theme === 'day' || (theme === 'system' && !nativeTheme.shouldUseDarkColors)
    ? '#f4f3ef'
    : '#0b0c0d';

/** Only our own top-level page may use the IPC API (not iframes, not other origins). */
function isTrusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  try {
    const url = new URL(frame.url);
    return trustedOrigins.has(`${url.protocol}//${url.host}`);
  } catch {
    return false;
  }
}

function registerIpc() {
  const onWindow = (channel: string, act: (win: BrowserWindow) => void) =>
    ipcMain.on(channel, (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win && isTrusted(event)) act(win);
    });
  onWindow(CH.minimize, (win) => win.minimize());
  onWindow(CH.toggleMaximize, (win) => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  onWindow(CH.close, (win) => win.close());
  onWindow(CH.maximized, (win) => win.webContents.send(CH.maximized, win.isMaximized()));

  ipcMain.handle(CH.getSettings, (event) => {
    if (!isTrusted(event)) throw new Error('untrusted sender');
    return settings;
  });
  ipcMain.handle(CH.setSettings, async (event, raw: unknown) => {
    if (!isTrusted(event)) throw new Error('untrusted sender');
    const patch = parsePatch(raw);
    if (!patch) throw new Error('invalid settings');
    settings = { ...settings, ...patch };
    await writeJson(settingsFile(), settings);
    if (patch.theme) syncBackground();
    return settings;
  });

  // Commands answered by the core process. Inputs are checked here and again by the contract there.
  const onCore = (channel: string, act: (input: unknown) => Promise<unknown>) =>
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrusted(event)) throw new Error('untrusted sender');
      if (args.length > 1) throw new Error('invalid input');
      return act(args[0]);
    });
  const noInput = (input: unknown) => {
    if (input !== undefined) throw new Error('invalid input');
  };
  onCore(CH.listBackups, (input) => (noInput(input), core.request({ cmd: 'backup.list' })));
  onCore(CH.createBackup, (input) => (noInput(input), core.request({ cmd: 'backup.create' })));
  onCore(
    CH.recoveryStatus,
    (input) => (noInput(input), core.request({ cmd: 'app.recoveryStatus' })),
  );
  onCore(CH.storageSummary, (input) => (noInput(input), core.request({ cmd: 'storage.summary' })));
  // Settings and every open view must reload from the new data: restart cleanly.
  const restart = () =>
    setImmediate(() => {
      app.relaunch();
      app.quit();
    });
  onCore(CH.restoreBackup, async (input) => {
    const id = BackupId.safeParse(input);
    if (!id.success) throw new Error('invalid input');
    await core.request({ cmd: 'backup.restore', id: id.data });
    restart();
  });
  onCore(CH.deleteBackup, async (input) => {
    const id = BackupId.safeParse(input);
    if (!id.success) throw new Error('invalid input');
    await core.request({ cmd: 'backup.delete', id: id.data });
  });
  onCore(CH.startFresh, async (input) => {
    noInput(input);
    await core.request({ cmd: 'app.startFresh' });
    restart();
  });
  // Fixed path built here; the renderer cannot choose what gets opened.
  let lastOpen = 0;
  onCore(CH.openBackupsFolder, async (input) => {
    noInput(input);
    // One Explorer window per click, not one per call: repeats within 2 s are ignored.
    if (Date.now() - lastOpen < 2000) return;
    lastOpen = Date.now();
    const dir = join(app.getPath('userData'), 'backups');
    await mkdir(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error('open failed');
  });
}

const syncBackground = () => {
  for (const win of BrowserWindow.getAllWindows())
    win.setBackgroundColor(backgroundFor(settings.theme));
};

async function createWindow() {
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const state = restoreWindowState(await readJson(windowFile()), workAreas, MIN);
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...state.bounds,
    minWidth: MIN.width,
    minHeight: MIN.height,
    show: false,
    titleBarStyle: 'hidden', // own title bar; Windows keeps resize borders, snapping and Win+Z
    backgroundColor: backgroundFor(settings.theme),
    icon: join(__dirname, '../../resources/icon.png'),
    title: 'orquel',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  const sendMaximized = () => win.webContents.send(CH.maximized, win.isMaximized());
  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);

  // Save the window state before it is destroyed; the async write would not survive the quit otherwise.
  let saved = false;
  win.on('close', (event) => {
    if (saved) return;
    event.preventDefault();
    const bounds = win.getNormalBounds();
    void writeJson(windowFile(), { ...bounds, maximized: win.isMaximized() })
      .catch(() => undefined)
      .finally(() => {
        saved = true;
        win.close();
      });
  });

  if (devUrl) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
    void win.loadURL(devUrl);
  } else void win.loadURL(`${APP_ORIGIN}/index.html`);
}

// Privileged windows never navigate away or open new windows; external links come later behind an allow list.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// One instance per data folder: two cores on one database would race and fake a crash recovery.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

// No default File/Edit/View menu; Chromium still handles copy, paste and undo in text fields.
Menu.setApplicationMenu(null);

void app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle('app', (request) => {
    const file = resolveAppPath(RENDERER_ROOT, new URL(request.url).pathname);
    // Missing files answer 404 like path escapes do, instead of a generic network error.
    return file
      ? net.fetch(pathToFileURL(file).toString()).catch(() => new Response(null, { status: 404 }))
      : new Response(null, { status: 404 });
  });

  settings = loadSettings(await readJson(settingsFile()), pickLanguage(app.getLocale()));
  const userData = app.getPath('userData');
  const secrets = createSecretStore(join(userData, 'secrets.json'), safeStorage);
  // Not awaited: the window opens at once; on first run storage waits until the key is safe on disk.
  const dbKey = databaseKey(secrets, {
    hasEncryptedData: hasEncryptedData(userData),
    durable: () => chromiumKeySaved(userData),
  }).catch((error: unknown) => {
    console.error('database key unavailable', error);
    return null;
  });
  core = startCore(userData, dbKey);
  registerIpc();
  // The "system" theme follows Windows; keep the resize background in step with it.
  nativeTheme.on('updated', syncBackground);
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

// Let the core close the database and clear its crash marker before the app exits.
let coreStopped = false;
app.on('before-quit', (event) => {
  if (coreStopped || !core?.isAlive()) return;
  event.preventDefault();
  const stop = core.request({ cmd: 'shutdown' }).catch(() => undefined);
  const deadline = new Promise((r) => setTimeout(r, 3000));
  void Promise.race([stop, deadline]).finally(() => {
    coreStopped = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
