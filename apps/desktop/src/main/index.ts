import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  screen,
  safeStorage,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasEncryptedData } from '@orquel/core/files';
import { pickLanguage } from '@orquel/i18n';
import {
  AccountId,
  BackupId,
  BrowserCommand,
  BrowserShow,
  DownloadAct,
  ChatSendInput,
  CompareInput,
  ConnectInput,
  ConversationId,
  ConversationProjectInput,
  ConversationBrowserInput,
  ActivityQuery,
  AllowlistEntryInput,
  ApprovalAnswerInput,
  UndoInput,
  ProjectIsolateInput,
  ProjectMemoryInput,
  MemoryExcludeInput,
  MemoryFactId,
  MemorySaveInput,
  ArtifactRef,
  ReviewApplyInput,
  ReviewDiffInput,
  ReviewInput,
  ToMain,
  CloseChoice,
  LicenceKey,
  UpdatePlan,
  ConversationListInput,
  ConversationUpdate,
  ArenaStatsInput,
  CapPolicy,
  UsageCapInput,
  BranchInput,
  DraftSave,
  EXTERNAL_LINKS,
  ExportInput,
  KeepInput,
  ExternalLink,
  checkBaseUrl,
  LOCAL_PROVIDERS,
  OPTIONAL_KEY,
  type ProviderId,
  ModelsListInput,
  RenameInput,
  UpdateKeyInput,
  StreamId,
  CliProvider,
  PermissionMode,
  PermissionScope,
  PermissionSetInput,
  ProjectId,
  RecipeId,
  RecipeSaveInput,
  TaskActInput,
  TaskApproveInput,
  TaskCreateInput,
  TaskPlanInput,
  TaskId,
  TestInput,
  type ChatEvent,
  type TestResult,
  GithubUrl,
  McpAddInput,
  McpServerId,
  McpToggleInput,
  SkillCreateInput,
  SkillId,
  SkillInstallInput,
  SkillPick,
  SkillUpdateInput,
  SkillVersionInput,
} from '@orquel/ipc-contract';
import { createBackground, isActive, type Place } from './background';
import { placeFromArgs } from './notify';
import { parseAnswer, verifyHello } from './hello';
import { maskKey, verifyLicence } from './licence';
import { LICENCE_PUBLIC_KEY } from './licence-public-key';
// From the build, not app.getVersion(): that one is Electron's own when main is started by path.
import { version as APP_VERSION } from '../../package.json';
import type { ActivateResult, LicenceStatus } from '../shared/licence';
import type { Access } from '../shared/access';
import { createTrialMark, LAUNCHED } from './trial';
import { UPDATE_PUBLIC_KEY } from './update-public-key';
import { createUpdates } from './updates';
import type { InstallResult } from '../shared/updates';
import { translate } from './i18n';
import { HELLO_RESULTS, type HelloResult } from '../shared/lock';
import { randomUUID } from 'node:crypto';
import { CH } from '../shared/ipc';
import { loadSettings, parsePatch, type Settings, type SettingsPatch } from '../shared/settings';
import { resolveAppPath } from './app-path';
import { createBrowser } from './browser';
import { startCore } from './core';
import { chromiumKeySaved, createSecretStore, databaseKey } from './secrets';
import { readJson, writeJson } from './store';
import { restoreWindowState, savedDetached, type Rect } from './window-state';

// The renderer is served from app:// instead of file://, so page code cannot read arbitrary local files.
const RENDERER_ROOT = join(__dirname, '../renderer');
// Windows reads this file itself (notifications), so it sits outside the asar when packaged.
const ICON = join(__dirname, '../../resources/icon.png').replace(
  'app.asar' + sep,
  'app.asar.unpacked' + sep,
);
const APP_ORIGIN = 'app://orquel';
const MIN = { x: 0, y: 0, width: 960, height: 640 };
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'artifact', privileges: { standard: true, secure: true } },
]);

/**
 * HTML a model wrote, shown in a sandboxed frame: its own scripts and styles run, nothing reaches the
 * network, and it can open, submit or navigate nothing. Its own scheme, so the app's CSP (which
 * a srcdoc frame would inherit, blocking every inline script) does not apply to it.
 */
const ARTIFACT_URL = /^artifact:\/\/view\/([0-9a-f-]{36})\/(\d{1,2})$/i;
const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ');

// With DirectComposition, Windows shows white strips for a frame or two while a window grows during a
// drag-resize; without it the uncovered area takes the window background colour (0 of 80 frames white
// vs 7 of 80 in a drag test, same idle memory/CPU). Revisit if transparency or Mica is ever needed.
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-direct-composition');

const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const trustedOrigins = new Set([APP_ORIGIN, ...(devUrl ? [new URL(devUrl).origin] : [])]);

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
const windowFile = () => join(app.getPath('userData'), 'window-state.json');
const licenceFile = () => join(app.getPath('userData'), 'licence.json');
// Tests sign their own keys; a packaged app only ever trusts the owner's public key.
const licencePublicKey = () =>
  (!app.isPackaged && process.env['ORQUEL_TEST_LICENCE_KEY']) || LICENCE_PUBLIC_KEY;

/** The licence saved on this PC, checked again on every read (an edited file is just "none"). */
function licenceStatus(key: unknown): LicenceStatus {
  const verified = typeof key === 'string' ? verifyLicence(key, licencePublicKey()) : null;
  if (!verified || typeof key !== 'string') return { state: 'none' };
  return {
    state: verified.expired ? 'expired' : 'active',
    ...verified.licence,
    masked: maskKey(key),
  };
}
async function savedLicence(): Promise<LicenceStatus> {
  // A real one is ~250 bytes: anything much bigger is not read at all.
  const size = await stat(licenceFile()).then(
    (s) => s.size,
    () => 0,
  );
  if (size === 0 || size > 4096) return { state: 'none' };
  const saved = await readJson(licenceFile());
  return licenceStatus(
    saved && typeof saved === 'object' ? (saved as { key?: unknown }).key : null,
  );
}
// e2e only (never packaged): free mode as after launch, with the trial's mark in this file.
const testTrial = app.isPackaged ? undefined : process.env['ORQUEL_TEST_TRIAL'];
const GATED = LAUNCHED || testTrial !== undefined;
const trialMark = createTrialMark(testTrial);
let access: Access = { mode: GATED ? 'checking' : 'open', daysLeft: 0 };
/** Checks the licence and the trial again; the core opens or closes what needs a licence. */
async function refreshAccess() {
  if (!GATED) return;
  const { mode, daysLeft, mark } = await core.request({
    cmd: 'licence.sync',
    licensed: (await savedLicence()).state === 'active',
    mark: await trialMark.read(),
  });
  await trialMark.write(mark);
  access = { mode, daysLeft };
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(CH.accessChanged, access);
}
// e2e only (never packaged): updates from a local server, signed with the test's own key.
const testUpdates = app.isPackaged ? undefined : process.env['ORQUEL_TEST_UPDATES'];
let settings: Settings;
let core: ReturnType<typeof startCore>;
let secrets: ReturnType<typeof createSecretStore>;
/** The database key once read (null when unreadable); only compared against, never sent anywhere. */
let dbKeyReady: Promise<string | null> = Promise.resolve(null);
/** Which page started each chat stream, so its output goes back to that page only. */
const streamOwners = new Map<string, WebContents>();
/** The main window; detached conversation windows hang off it and close with it. */
let mainWindow: BrowserWindow | null = null;
/** Conversations open in a window of their own, by conversation id. */
const detached = new Map<string, BrowserWindow>();
/** The quick conversation window (tray › quick conversation), at most one. */
let quickWindow: BrowserWindow | null = null;
/** Tray icon and Windows notifications. */
let background: ReturnType<typeof createBackground> | null = null;
/** In-app updates (settings › updates). */
let updates: ReturnType<typeof createUpdates>;
/** The app lock: every window shows the lock screen; work keeps running underneath. */
let locked = false;
/** One Windows Hello prompt at a time: a second click waits for the first answer. */
let verifying: Promise<HelloResult> | null = null;
/** Set once the person chose to quit (tray, or "stop and close"): no more questions on close. */
let quitting = false;
/** The integrated browser's tabs live in the main window. */
let browser: ReturnType<typeof createBrowser> | null = null;
/** Largest renderer payload main accepts (a whole conversation sent with chat.send). */
const MAX_INPUT_BYTES = 1024 * 1024;

// Night/day --bg, so the window never flashes another colour before the renderer paints.
const backgroundFor = (theme: Settings['theme']) =>
  theme === 'day' || (theme === 'system' && !nativeTheme.shouldUseDarkColors)
    ? '#f4f3ef'
    : '#0b0c0d';

/** Only our own top-level page may use the IPC API (not iframes, not other origins). */
function isTrusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isAppPage(event.senderFrame);
}

/** Our own page, top level (`URL.origin` is "null" for app://, so the origin is built by hand). */
function isAppPage(frame: WebFrameMain | null | undefined): boolean {
  return !!frame && frame.parent === null && isAppUrl(frame.url);
}

function isAppUrl(address: string | undefined): boolean {
  try {
    const url = new URL(address ?? '');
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
    // Nothing changes behind the lock screen, and the lock is turned on only through lock:enable.
    if (locked || patch.lock === true) throw new Error('locked');
    settings = { ...settings, ...patch };
    await writeJson(settingsFile(), settings);
    if (patch.theme) syncBackground();
    if (patch.language) background?.redraw();
    // Every other window (detached conversations) follows theme, language and text size.
    for (const win of BrowserWindow.getAllWindows())
      if (win.webContents !== event.sender) win.webContents.send(CH.settingsChanged, settings);
    return settings;
  });

  // Commands answered by the core process. Inputs are checked here and again by the contract there.
  const onCore = (
    channel: string,
    act: (input: unknown, sender: WebContents) => Promise<unknown>,
  ) =>
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrusted(event)) throw new Error('untrusted sender');
      if (args.length > 1) throw new Error('invalid input');
      // Behind the lock a page may keep its lists fresh, but it cannot act, open a dialog or a
      // window over the lock, or show the browser (attacker pass 2026-12-22).
      if (locked && !OPEN_WHILE_LOCKED.has(channel)) throw new Error('locked');
      if (locked && channel === CH.browserShow && args[0] !== null) throw new Error('locked');
      return act(args[0], event.sender).catch((error: unknown) => {
        // The page that asked explains it (LicenceDialog), whatever else it shows.
        if (error instanceof Error && error.message === 'licence' && !event.sender.isDestroyed())
          event.sender.send(CH.licenceNeeded);
        throw error;
      });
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
      // This one opens the same version again: an update would close it halfway.
      updates?.cancel();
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
  registerProviderIpc(onCore);
  // A conversation in a window of its own (or the one it already has, focused).
  onCore(CH.detach, async (input) => {
    if (access.mode === 'free') throw new Error('licence');
    await openDetached(parse(ConversationId, input));
  });
  // From a detached window: back to the main window as a tab, or ask it to open a section.
  onCore(CH.toMain, async (input, sender) => {
    const message = parse(ToMain, input);
    const main = showMain();
    if (!main) throw new Error('not-ready');
    main.webContents.send(CH.fromWindow, message);
    if (message.type === 'attach') BrowserWindow.fromWebContents(sender)?.close();
  });
  // The answer to "close with tasks running?" asked by the main window's close handler.
  onCore(CH.closeChoice, async (input, sender) => {
    // Only the main window asks; a conversation window cannot quit the app this way.
    if (sender !== mainWindow?.webContents) throw new Error('not-main-window');
    const choice = parse(CloseChoice, input);
    if (choice === 'cancel') return;
    if (choice === 'background') {
      for (const win of BrowserWindow.getAllWindows()) win.hide();
      return;
    }
    quitting = true;
    app.quit();
  });
  onCore(CH.lockState, async (input) => (noInput(input), locked));
  onCore(CH.lockUnlock, async (input) => {
    noInput(input);
    if (!locked) return 'Verified';
    const result = await hello();
    if (result === 'Verified') setLocked(false);
    return result;
  });
  onCore(CH.lockEnable, async (input) => {
    noInput(input);
    const result = await hello();
    if (result === 'Verified' && !locked) await saveSettings({ lock: true });
    return result;
  });
  onCore(CH.lockNow, async (input) => {
    noInput(input);
    if (settings.lock) setLocked(true);
  });
  onCore(CH.access, async (input) => (noInput(input), access));
  onCore(CH.updates, async (input) => (noInput(input), updates.get()));
  onCore(CH.updatesCheck, async (input) => {
    noInput(input);
    await updates.check();
  });
  onCore(CH.updatesPlan, async (input): Promise<InstallResult> => {
    const plan = parse(UpdatePlan, input);
    if (plan !== 'now') {
      updates.plan(plan === 'quit' ? 'quit' : null);
      return 'ok';
    }
    const tasks = await core
      .request({ cmd: 'tasks.list' })
      .then((list) => list.tasks.filter(isActive).length)
      .catch(() => 0);
    if (tasks > 0 || streamOwners.size > 0) return 'busy';
    if (updates.plan('restart')) app.quit();
    return 'ok';
  });
  onCore(CH.about, async (input) => {
    noInput(input);
    return {
      version: APP_VERSION,
      ready: licencePublicKey() !== '',
      licence: await savedLicence(),
    };
  });
  onCore(CH.licenceActivate, async (input): Promise<ActivateResult> => {
    const key = parse(LicenceKey, input);
    if (locked) throw new Error('locked');
    if (!licencePublicKey()) return { ok: false, error: 'notReady' };
    const verified = verifyLicence(key, licencePublicKey());
    if (!verified) return { ok: false, error: 'invalid' };
    // An expired key is not kept: it would replace one that may still work.
    if (verified.expired) return { ok: false, error: 'expired' };
    // The error never carries the data folder's path to the page.
    await writeJson(licenceFile(), {
      key: key.trim(),
      activatedAt: new Date().toISOString(),
    }).catch(() => {
      throw new Error('save-failed');
    });
    // The key is saved: a failed check here is tried again later, it does not refuse the key.
    await refreshAccess().catch((e: unknown) => console.error('licence check', e));
    return { ok: true, licence: licenceStatus(key) };
  });
  onCore(CH.listConversations, async (input) =>
    core.request({ cmd: 'conversations.list', ...parse(ConversationListInput, input) }),
  );
  onCore(CH.getConversation, async (input) =>
    core.request({ cmd: 'conversations.get', id: parse(ConversationId, input) }),
  );
  onCore(CH.branchConversation, async (input) => {
    await core.request({ cmd: 'conversations.branch', ...parse(BranchInput, input) });
  });
  // The core writes the file's text; the user picks where it goes (nothing is written otherwise).
  onCore(CH.exportConversation, async (input, sender) => {
    const request = parse(ExportInput, input);
    const lang = settings.language;
    const word = (key: string) => translate(lang, `exportFile.${key}`);
    const { filename, content } = await core.request({
      cmd: 'conversations.export',
      ...request,
      labels: {
        lang,
        you: word('you'),
        model: word('model'),
        empty: word('empty'),
        stopped: word('stopped'),
        cutShort: word('cutShort'),
        failed: word('failed'),
      },
    });
    const win = BrowserWindow.fromWebContents(sender);
    const filters = {
      markdown: [{ name: 'Markdown', extensions: ['md'] }],
      json: [{ name: 'JSON', extensions: ['json'] }],
      html: [{ name: 'HTML', extensions: ['html'] }],
    }[request.format];
    const options = { defaultPath: join(app.getPath('documents'), filename), filters };
    const choice = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return false;
    await writeFile(choice.filePath, content, 'utf8');
    return true;
  });
  onCore(CH.getDraft, async (input) =>
    core.request({ cmd: 'drafts.get', key: parse(ConversationId, input) }),
  );
  onCore(CH.saveDraft, async (input) => {
    await core.request({ cmd: 'drafts.save', ...parse(DraftSave, input) });
  });
  onCore(CH.updateConversation, async (input) => {
    await core.request({ cmd: 'conversations.update', ...parse(ConversationUpdate, input) });
  });
  for (const [channel, cmd] of [
    [CH.trashConversation, 'conversations.trash'],
    [CH.restoreConversation, 'conversations.restore'],
    [CH.deleteConversation, 'conversations.delete'],
  ] as const)
    onCore(channel, async (input) => {
      await core.request({ cmd, id: parse(ConversationId, input) });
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

/** Parses renderer input with a contract schema; anything else is rejected before it reaches core. */
function parse<T>(
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  input: unknown,
): T {
  if (input !== undefined && JSON.stringify(input).length > MAX_INPUT_BYTES)
    throw new Error('invalid input');
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error('invalid input');
  return parsed.data;
}

const secretId = (accountId: string) => `account:${accountId}`;
const isLocal = (provider: ProviderId) => LOCAL_PROVIDERS.includes(provider);
/** Local providers take no key; a custom endpoint may or may not need one; the rest always do. */
const keyFits = (provider: ProviderId, key: string | null) =>
  isLocal(provider) ? key === null : OPTIONAL_KEY.includes(provider) || key !== null;

/** Values of an MCP server's secrets live in the store under their position, never in the core. */
const mcpSecretId = (serverId: string, i: number) => `mcp:${serverId}:${i}`;
async function mcpSecrets(serverId: string, names: readonly string[]) {
  const found = await Promise.all(
    names.map(async (name, i) => ({ name, value: await secrets.get(mcpSecretId(serverId, i)) })),
  );
  return found.filter((s): s is { name: string; value: string } => Boolean(s.value));
}
/** What an answer may need to start the enabled servers that are not running yet. */
async function mcpSecretsToSend() {
  const servers = await core.request({ cmd: 'mcp.list' });
  return Promise.all(
    servers
      .filter((s) => s.enabled && s.status !== 'running' && s.secrets.length)
      .map(async (s) => ({ id: s.id, secrets: await mcpSecrets(s.id, s.secrets) })),
  );
}

/** The saved key of an account; null for local providers. Keys never go to the renderer. */
async function keyFor(accountId: string): Promise<string | null> {
  const account = (await core.request({ cmd: 'accounts.list' })).find((a) => a.id === accountId);
  if (!account) throw new Error('not-found');
  if (isLocal(account.provider)) return null;
  // A custom endpoint saved without a key (no hint) needs none.
  if (OPTIONAL_KEY.includes(account.provider) && account.keyHint === null) return null;
  const key = await secrets.get(secretId(accountId));
  // Missing or no longer readable (another Windows user): the UI asks for the key again.
  if (!key) throw new Error('key-missing');
  // Entries are bound to their names, but a file still in format 1 is not: never let the database
  // key leave as an API key, even if someone copied its sealed value into an account's slot.
  if (key === (await dbKeyReady)) throw new Error('key-missing');
  return key;
}

function registerProviderIpc(
  onCore: (channel: string, act: (input: unknown, sender: WebContents) => Promise<unknown>) => void,
) {
  onCore(CH.listAccounts, (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'accounts.list' });
  });
  onCore(CH.testAccount, async (input): Promise<TestResult> => {
    const target = parse(TestInput, input);
    if ('provider' in target) {
      if (!keyFits(target.provider, target.key) || !checkBaseUrl(target.provider, target.baseUrl))
        throw new Error('invalid input');
      return core.request({ cmd: 'accounts.test', ...target, accountId: null });
    }
    const account = (await core.request({ cmd: 'accounts.list' })).find(
      (a) => a.id === target.accountId,
    );
    if (!account) throw new Error('not-found');
    let key: string | null;
    try {
      key = await keyFor(account.id);
    } catch {
      return { ok: false, error: { kind: 'auth', status: null, retryAfterMs: null } };
    }
    return core.request({
      cmd: 'accounts.test',
      provider: account.provider,
      key,
      baseUrl: account.baseUrl,
      accountId: account.id,
    });
  });
  onCore(CH.connectAccount, async (input) => {
    const { provider, alias, key, preferred, baseUrl } = parse(ConnectInput, input);
    if (!keyFits(provider, key) || !checkBaseUrl(provider, baseUrl))
      throw new Error('invalid input');
    const id = randomUUID();
    if (key) await secrets.set(secretId(id), key);
    try {
      return await core.request({
        cmd: 'accounts.add',
        id,
        provider,
        alias,
        keyHint: key ? key.slice(-4) : null,
        preferred,
        baseUrl,
      });
    } catch (error) {
      await secrets.delete(secretId(id)).catch(() => undefined);
      throw error;
    }
  });
  onCore(CH.updateKey, async (input) => {
    const { id, key } = parse(UpdateKeyInput, input);
    const account = (await core.request({ cmd: 'accounts.list' })).find((a) => a.id === id);
    if (!account || isLocal(account.provider)) throw new Error('invalid input');
    await secrets.set(secretId(id), key);
    await core.request({ cmd: 'accounts.keyChanged', id, keyHint: key.slice(-4) });
  });
  onCore(CH.renameAccount, async (input) => {
    await core.request({ cmd: 'accounts.rename', ...parse(RenameInput, input) });
  });
  onCore(CH.setPreferredAccount, async (input) => {
    await core.request({ cmd: 'accounts.setPreferred', id: parse(AccountId, input) });
  });
  onCore(CH.disconnectAccount, async (input) => {
    const id = parse(AccountId, input);
    await core.request({ cmd: 'accounts.remove', id });
    await secrets.delete(secretId(id));
  });
  onCore(CH.listModels, async (input) => {
    const { accountId, refresh } = parse(ModelsListInput, input);
    return core.request({ cmd: 'models.list', accountId, key: await keyFor(accountId), refresh });
  });
  onCore(CH.chatSend, async (input, sender) => {
    const req = parse(ChatSendInput, input);
    const key = await keyFor(req.accountId);
    const mcp = await mcpSecretsToSend();
    streamOwners.set(req.streamId, sender);
    try {
      await core.request({ cmd: 'chat.send', ...req, key, mcp });
    } catch (error) {
      streamOwners.delete(req.streamId);
      throw error;
    }
  });
  onCore(CH.chatCompare, async (input, sender) => {
    const req = parse(CompareInput, input);
    const key = await keyFor(req.accountId);
    streamOwners.set(req.streamId, sender);
    try {
      await core.request({ cmd: 'chat.compare', ...req, key });
    } catch (error) {
      streamOwners.delete(req.streamId);
      throw error;
    }
  });
  // The user picks the files in the native dialog; the page never names a path.
  onCore(CH.importChoose, async (input, sender) => {
    if (input !== undefined) throw new Error('invalid input');
    const win = BrowserWindow.fromWebContents(sender);
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'ChatGPT / Claude export', extensions: ['zip', 'json'] }],
    };
    const choice = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (choice.canceled || !choice.filePaths.length) return null;
    return core.request({ cmd: 'import.preview', paths: choice.filePaths.slice(0, 16) });
  });
  onCore(CH.importRun, async (input) =>
    core.request({ cmd: 'import.run', id: parse(ConversationId, input) }),
  );
  onCore(CH.arenaStats, async (input) =>
    core.request({ cmd: 'arena.stats', ...parse(ArenaStatsInput, input) }),
  );
  onCore(CH.arenaClear, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    await core.request({ cmd: 'arena.clear' });
  });
  onCore(CH.usageSummary, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'usage.summary' });
  });
  onCore(CH.usageSetPolicy, async (input) => {
    await core.request({ cmd: 'usage.setPolicy', policy: parse(CapPolicy, input) });
  });
  onCore(CH.usageSetCap, async (input) => {
    await core.request({ cmd: 'usage.setCap', ...parse(UsageCapInput, input) });
  });
  // As for conversation exports: the core writes the text, the user picks where it goes.
  onCore(CH.usageExportCsv, async (input, sender) => {
    if (input !== undefined) throw new Error('invalid input');
    const { filename, content } = await core.request({ cmd: 'usage.exportCsv' });
    const win = BrowserWindow.fromWebContents(sender);
    const options = {
      defaultPath: join(app.getPath('documents'), filename),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    };
    const choice = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return false;
    await writeFile(choice.filePath, content, 'utf8');
    return true;
  });
  onCore(CH.keepAnswer, async (input) => {
    await core.request({ cmd: 'conversations.keep', ...parse(KeepInput, input) });
  });
  onCore(CH.chatCancel, async (input) => {
    await core.request({ cmd: 'chat.cancel', streamId: parse(StreamId, input) });
  });
  // Fixed pages only, opened in the default browser; the renderer never sends a URL.
  onCore(CH.openLink, async (input) => {
    await shell.openExternal(EXTERNAL_LINKS[parse(ExternalLink, input)]);
  });
  // Starts the CLI's own sign-in window; takes nothing from the page.
  // Tasks: main adds the account's key, as for chat; the page never holds one.
  onCore(CH.tasksList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'tasks.list' });
  });
  onCore(CH.tasksGet, async (input) =>
    core.request({ cmd: 'tasks.get', id: parse(TaskId, input) }),
  );
  onCore(CH.tasksCreate, async (input) => {
    const req = parse(TaskCreateInput, input);
    return core.request({ cmd: 'tasks.create', ...req, key: await keyFor(req.accountId) });
  });
  onCore(CH.tasksAct, async (input) => {
    const { id, action } = parse(TaskActInput, input);
    let key: string | null = null;
    if (action === 'resume' || action === 'restart') {
      const { accountId } = await core.request({ cmd: 'tasks.get', id });
      if (accountId) key = await keyFor(accountId);
    }
    await core.request({ cmd: 'tasks.act', id, action, key });
  });
  onCore(CH.tasksPlan, async (input) => {
    const req = parse(TaskPlanInput, input);
    return core.request({
      cmd: 'tasks.plan',
      ...req,
      key: await keyFor(req.coordinator.accountId),
    });
  });
  onCore(CH.tasksApprove, async (input) => {
    const req = parse(TaskApproveInput, input);
    const ids = new Set([req.coordinator.accountId, ...req.steps.map((st) => st.accountId)]);
    const keys: Record<string, string | null> = {};
    for (const id of ids) keys[id] = await keyFor(id);
    return core.request({ cmd: 'tasks.approve', ...req, keys });
  });
  onCore(CH.recipesList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'recipes.list' });
  });
  onCore(CH.recipesSave, async (input) =>
    core.request({ cmd: 'recipes.save', ...parse(RecipeSaveInput, input) }),
  );
  onCore(CH.recipesDelete, async (input) => {
    await core.request({ cmd: 'recipes.delete', id: parse(RecipeId, input) });
  });
  onCore(CH.tasksPauseAll, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    await core.request({ cmd: 'tasks.pauseAll' });
  });
  onCore(CH.tasksResumeAll, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    await core.request({ cmd: 'tasks.resumeAll' });
  });
  onCore(CH.cliSignIn, async (input) => {
    const provider = parse(CliProvider, input);
    await core.request({ cmd: 'cli.signIn', provider });
  });
  onCore(CH.projectsList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'projects.list' });
  });
  // The user picks the folder in the native dialog; the page never names a path.
  onCore(CH.projectsChoose, async (input, sender) => {
    if (input !== undefined) throw new Error('invalid input');
    const win = BrowserWindow.fromWebContents(sender);
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] };
    const choice = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const path = choice.filePaths[0];
    if (choice.canceled || !path) return null;
    return core.request({ cmd: 'projects.add', path });
  });
  onCore(CH.projectsRemove, async (input) => {
    await core.request({ cmd: 'projects.remove', id: parse(ProjectId, input) });
  });
  onCore(CH.permissionsGet, async (input) =>
    core.request({ cmd: 'permissions.get', scope: parse(PermissionScope, input) }),
  );
  onCore(CH.permissionsSet, async (input) =>
    core.request({ cmd: 'permissions.set', input: parse(PermissionSetInput, input) }),
  );
  onCore(CH.permissionsSetMode, async (input) => {
    await core.request({ cmd: 'permissions.setMode', mode: parse(PermissionMode, input) });
  });
  onCore(CH.conversationsSetProject, async (input) => {
    const { id, projectId } = parse(ConversationProjectInput, input);
    await core.request({ cmd: 'conversations.setProject', id, projectId });
  });
  onCore(CH.conversationsSetBrowser, async (input) => {
    const { id, browser } = parse(ConversationBrowserInput, input);
    await core.request({ cmd: 'conversations.setBrowser', id, browser });
  });
  onCore(CH.approvalsAnswer, async (input) => {
    const { id, answer } = parse(ApprovalAnswerInput, input);
    await core.request({ cmd: 'approvals.answer', id, answer });
  });
  onCore(CH.approvalsList, async () => core.request({ cmd: 'approvals.list' }));
  onCore(CH.activityList, async (input) =>
    core.request({ cmd: 'activity.list', query: parse(ActivityQuery, input) }),
  );
  onCore(CH.allowlistList, async () => core.request({ cmd: 'allowlist.list' }));
  onCore(CH.allowlistAdd, async (input) =>
    core.request({ cmd: 'allowlist.add', ...parse(AllowlistEntryInput, input) }),
  );
  onCore(CH.allowlistRemove, async (input) =>
    core.request({ cmd: 'allowlist.remove', ...parse(AllowlistEntryInput, input) }),
  );
  // Skills. Files are picked in the native dialog and downloads go to GitHub only (the core
  // builds the address): the page never names a path or a host.
  onCore(CH.skillsList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'skills.list' });
  });
  onCore(CH.skillsGet, async (input) =>
    core.request({ cmd: 'skills.get', id: parse(SkillId, input) }),
  );
  onCore(CH.skillsVersion, async (input) =>
    core.request({ cmd: 'skills.version', ...parse(SkillVersionInput, input) }),
  );
  onCore(CH.skillsCreate, async (input) =>
    core.request({ cmd: 'skills.create', ...parse(SkillCreateInput, input) }),
  );
  onCore(CH.skillsUpdate, async (input) =>
    core.request({ cmd: 'skills.update', ...parse(SkillUpdateInput, input) }),
  );
  onCore(CH.skillsRestore, async (input) =>
    core.request({ cmd: 'skills.restore', ...parse(SkillVersionInput, input) }),
  );
  onCore(CH.skillsDelete, async (input) => {
    await core.request({ cmd: 'skills.delete', id: parse(SkillId, input) });
  });
  onCore(CH.skillsExport, async (input, sender) => {
    const { filename, content } = await core.request({
      cmd: 'skills.export',
      id: parse(SkillId, input),
    });
    const win = BrowserWindow.fromWebContents(sender);
    const options = {
      defaultPath: join(app.getPath('documents'), filename),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    };
    const choice = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return false;
    await writeFile(choice.filePath, content, 'utf8');
    return true;
  });
  onCore(CH.skillsChoose, async (input, sender) => {
    const kind = parse(SkillPick, input);
    const win = BrowserWindow.fromWebContents(sender);
    const options: Electron.OpenDialogOptions =
      kind === 'folder'
        ? { properties: ['openDirectory'] }
        : {
            properties: ['openFile'],
            filters:
              kind === 'zip'
                ? [{ name: 'Zip', extensions: ['zip'] }]
                : [{ name: 'SKILL.md', extensions: ['md'] }],
          };
    const choice = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const path = choice.filePaths[0];
    if (choice.canceled || !path) return null;
    return core.request({ cmd: 'skills.preview', source: { kind: 'path', path } });
  });
  onCore(CH.skillsFromGithub, async (input) =>
    core.request({
      cmd: 'skills.preview',
      source: { kind: 'github', url: parse(GithubUrl, input) },
    }),
  );
  onCore(CH.skillsInstall, async (input) =>
    core.request({ cmd: 'skills.install', ...parse(SkillInstallInput, input) }),
  );
  onCore(CH.mcpList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'mcp.list' });
  });
  const confirmProgram = async (
    command: string,
    args: readonly string[],
    variables: readonly string[],
  ) => {
    // One token per line, with anything that could move or hide text written out.
    const line = [command, ...args]
      .map((a) =>
        JSON.stringify(a).replace(
          /[\p{Cf}\p{Zl}\p{Zp}]/gu,
          (c) => `\\u${c.charCodeAt(0).toString(16)}`,
        ),
      )
      .join('\n');
    const word = (key: string) => translate(settings.language, `mcp.confirm.${key}`);
    const options = {
      type: 'warning' as const,
      title: 'orquel',
      message: word('message'),
      // Too long to read whole: say so, so nobody agrees to a part they did not see.
      detail: `${line.length > 2_000 ? `${line.slice(0, 2_000)}…\n\n${word('cut')}` : line}${variables.length ? `\n\n${word('variables')} ${variables.join(', ')}` : ''}\n\n${word('detail')}`,
      buttons: [word('add'), word('cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const { response } = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return response === 0;
  };
  onCore(CH.mcpAdd, async (input) => {
    const { server, secrets: values } = parse(McpAddInput, input);
    const names = [...new Set(values.map((s) => s.name))];
    // A program that runs as the user: Windows' own dialog asks, which no page can answer or hide.
    if (server.transport === 'stdio' && !(await confirmProgram(server.command, server.args, names)))
      return null;
    const added = await core.request({ cmd: 'mcp.add', server, secrets: names });
    try {
      for (const [i, name] of added.secrets.entries()) {
        const value = values.find((s) => s.name === name)?.value;
        if (value) await secrets.set(mcpSecretId(added.id, i), value);
      }
    } catch (error) {
      // No server whose secrets could not be kept safely.
      await core.request({ cmd: 'mcp.remove', id: added.id });
      throw error;
    }
    return added;
  });
  onCore(CH.mcpRemove, async (input) => {
    const id = parse(McpServerId, input);
    const server = (await core.request({ cmd: 'mcp.list' })).find((s) => s.id === id);
    await core.request({ cmd: 'mcp.remove', id });
    for (const i of server?.secrets.keys() ?? []) await secrets.delete(mcpSecretId(id, i));
  });
  onCore(CH.mcpToggle, async (input) =>
    core.request({ cmd: 'mcp.toggle', ...parse(McpToggleInput, input) }),
  );
  onCore(CH.mcpTest, async (input) => {
    const id = parse(McpServerId, input);
    const server = (await core.request({ cmd: 'mcp.list' })).find((s) => s.id === id);
    if (!server) throw new Error('not-found');
    return core.request({ cmd: 'mcp.test', id, secrets: await mcpSecrets(id, server.secrets) });
  });
  onCore(CH.runsUndo, async (input) =>
    core.request({ cmd: 'runs.undo', id: parse(UndoInput, input).id }),
  );
  onCore(CH.projectsSetIsolate, async (input) =>
    core.request({ cmd: 'projects.setIsolate', ...parse(ProjectIsolateInput, input) }),
  );
  onCore(CH.projectsSetMemory, async (input) =>
    core.request({ cmd: 'projects.setMemory', ...parse(ProjectMemoryInput, input) }),
  );
  onCore(CH.memoryList, async (input) => {
    if (input !== undefined) throw new Error('invalid input');
    return core.request({ cmd: 'memory.list' });
  });
  onCore(CH.memorySave, async (input) =>
    core.request({ cmd: 'memory.save', ...parse(MemorySaveInput, input) }),
  );
  onCore(CH.memoryDelete, async (input) =>
    core.request({ cmd: 'memory.delete', id: parse(MemoryFactId, input) }),
  );
  onCore(CH.memorySetExcluded, async (input) =>
    core.request({ cmd: 'memory.setExcluded', ...parse(MemoryExcludeInput, input) }),
  );
  onCore(CH.artifactGet, async (input) =>
    core.request({ cmd: 'artifact.get', ...parse(ArtifactRef, input) }),
  );
  onCore(CH.reviewStatus, async (input) =>
    core.request({ cmd: 'review.status', ...parse(ReviewInput, input) }),
  );
  onCore(CH.reviewDiff, async (input) =>
    core.request({ cmd: 'review.diff', ...parse(ReviewDiffInput, input) }),
  );
  onCore(CH.reviewApply, async (input) =>
    core.request({ cmd: 'review.apply', ...parse(ReviewApplyInput, input) }),
  );
  onCore(CH.reviewDiscard, async (input) => {
    await core.request({ cmd: 'review.discard', ...parse(ReviewInput, input) });
  });
  // The browser answers from main, and only to the main window (where its tabs are).
  const onBrowser = (
    channel: string,
    act: (b: NonNullable<typeof browser>, input: unknown) => unknown,
  ) =>
    onCore(channel, async (input, sender) => {
      if (!browser || sender !== mainWindow?.webContents) throw new Error('not-ready');
      return act(browser, input);
    });
  onBrowser(CH.browserRun, (b, input) => b.run(parse(BrowserCommand, input)));
  onBrowser(CH.browserShow, (b, input) => b.show(parse(BrowserShow, input)));
  onBrowser(CH.browserDownload, (b, input) => b.act(parse(DownloadAct, input)));
  onBrowser(CH.browserGetState, (b, input) => {
    if (input !== undefined) throw new Error('invalid input');
    return b.state();
  });
}

/** A page that crashed (or reloaded) no longer reads its streams: stop them in the core. */
function cancelStreamsOf(owner: WebContents) {
  for (const [streamId, wc] of streamOwners)
    if (wc === owner) {
      streamOwners.delete(streamId);
      void core.request({ cmd: 'chat.cancel', streamId }).catch(() => undefined);
    }
}

/** Every window shows tasks and the approvals count (rail, status bar), so each one hears of a change. */
function broadcastChange(what: 'tasks-changed' | 'approvals-changed') {
  const channel = what === 'tasks-changed' ? CH.tasksChanged : CH.approvalsChanged;
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(channel);
  void background?.refresh();
}

/** Locks or unlocks every window; the tray and notifications stop naming things while locked. */
function setLocked(next: boolean) {
  if (locked === next) return;
  locked = next;
  // Main hides the browser view itself; the page's own hide is not relied on.
  if (locked) browser?.show(null);
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    // The taskbar and Alt+Tab show the window title: a conversation's name must not leak there.
    win.setTitle(locked ? 'orquel' : win.webContents.getTitle());
    win.webContents.send(CH.lockChanged, locked);
  }
  background?.redraw();
}

/** IPC a locked page may still use: reads, saving a draft, stopping and pausing, the lock itself. */
const OPEN_WHILE_LOCKED = new Set<string>([
  CH.getSettings,
  CH.updates,
  CH.recoveryStatus,
  CH.storageSummary,
  CH.listBackups,
  CH.listAccounts,
  CH.listModels,
  CH.arenaStats,
  CH.usageSummary,
  CH.listConversations,
  CH.getConversation,
  CH.getDraft,
  CH.saveDraft,
  CH.chatCancel,
  CH.tasksList,
  CH.tasksGet,
  CH.tasksPauseAll,
  CH.recipesList,
  CH.projectsList,
  CH.permissionsGet,
  CH.approvalsList,
  CH.activityList,
  CH.memoryList,
  CH.artifactGet,
  CH.reviewStatus,
  CH.allowlistList,
  CH.skillsList,
  CH.mcpList,
  CH.closeChoice,
  CH.lockState,
  CH.lockUnlock,
  CH.lockEnable,
  CH.lockNow,
  CH.about,
  CH.access,
  CH.browserGetState,
  CH.browserShow, // hiding only (checked in onCore)
]);

function hello() {
  // e2e only (never packaged): Windows Hello can't be driven by a test, so its answer is given.
  const fake = process.env['ORQUEL_TEST_HELLO'];
  if (!app.isPackaged && fake !== undefined)
    return Promise.resolve(parseAnswer(fake, HELLO_RESULTS));
  verifying ??= verifyHello(translate(settings.language, 'lock.prompt')).finally(() => {
    verifying = null;
  });
  return verifying;
}

/** Saves a settings change made by main itself and tells every window. */
async function saveSettings(patch: SettingsPatch) {
  settings = { ...settings, ...patch };
  await writeJson(settingsFile(), settings);
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(CH.settingsChanged, settings);
}

/** The main window, shown and focused (from the tray it may be hidden or minimized). */
function showMain(place?: Place) {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return null;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (place) win.webContents.send(CH.fromWindow, { type: 'action', action: place });
  return win;
}

/** A new conversation in a small window of its own, with the model used last. */
async function openQuick() {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.show();
    quickWindow.focus();
    return;
  }
  const win = await createWindow({ conversationId: null });
  quickWindow = win;
  win.on('closed', () => {
    if (quickWindow === win) quickWindow = null;
  });
}

function forwardChat(event: ChatEvent) {
  const owner = streamOwners.get(event.streamId);
  if (event.type === 'done') streamOwners.delete(event.streamId);
  if (owner && !owner.isDestroyed()) owner.send(CH.chatEvent, event);
}

const syncBackground = () => {
  for (const win of BrowserWindow.getAllWindows())
    win.setBackgroundColor(backgroundFor(settings.theme));
};

/** Opens (or focuses) the window of one conversation; `bounds` when restored from the last session. */
async function openDetached(conversationId: string, bounds?: Rect) {
  const open = detached.get(conversationId);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const win = await createWindow({ conversationId, bounds });
  detached.set(conversationId, win);
  win.on('closed', () => detached.delete(conversationId));
}

async function createWindow(detach?: {
  /** null: the quick conversation window (a new conversation). */
  conversationId: string | null;
  bounds?: Rect | undefined;
}) {
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const state = detach
    ? restoreWindowState(detach.bounds ?? {}, workAreas, MIN)
    : restoreWindowState(await readJson(windowFile()), workAreas, MIN);
  const win = new BrowserWindow({
    width: detach ? 760 : 1280,
    height: 800,
    ...state.bounds,
    minWidth: MIN.width,
    minHeight: MIN.height,
    show: false,
    titleBarStyle: 'hidden', // own title bar; Windows keeps resize borders, snapping and Win+Z
    backgroundColor: backgroundFor(settings.theme),
    icon: ICON,
    title: 'orquel',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // No spellchecker (see the session setup: it would download a dictionary from Google).
      spellcheck: false,
    },
  });
  // Dev: the process id is electron.exe (so toasts work), which made the taskbar show Electron's
  // icon; a separate window id keeps the window's own icon there.
  if (process.platform === 'win32' && !app.isPackaged) win.setAppDetails({ appId: 'orquel.dev' });
  if (state.maximized && !detach) win.maximize();
  win.once('ready-to-show', () => win.show());
  // Windows is signing out or shutting down: never hold it up with the close question.
  // While locked the title stays "orquel" (see setLocked).
  win.on('page-title-updated', (event) => {
    if (locked) event.preventDefault();
  });
  win.on('session-end', () => {
    quitting = true;
    updates?.cancel();
  });
  // If the page dies (e.g. out of memory), its answers are stopped and the window comes back.
  win.webContents.on('render-process-gone', (_e, details) => {
    cancelStreamsOf(win.webContents);
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload();
  });

  const sendMaximized = () => win.webContents.send(CH.maximized, win.isMaximized());
  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);

  if (detach) {
    // A closed conversation window stops what it was writing (saved as stopped).
    win.on('close', () => cancelStreamsOf(win.webContents));
  } else {
    mainWindow = win;
    browser = createBrowser({
      dataDir: app.getPath('userData'),
      resources: join(__dirname, '../../resources'),
      window: () => mainWindow,
      send: (state) => !win.isDestroyed() && win.webContents.send(CH.browserState, state),
      key: (key) => {
        if (win.isDestroyed()) return;
        // Keys typed right after Ctrl T or Ctrl L must reach the app, not the page left behind.
        win.webContents.focus();
        win.webContents.send(CH.browserKey, key);
      },
    });
    win.on('closed', () => {
      browser?.destroy();
      browser = null;
    });
    // Save the window state (and the conversations open in their own windows, which come back at
    // the next start) before it is destroyed; the async write would not survive the quit otherwise.
    let saved = false;
    let asked = false;
    win.on('close', (event) => {
      if (saved) return;
      event.preventDefault();
      // Tasks still running: the page asks keep in background / stop and close / cancel (P12).
      if (!quitting && !asked) {
        void core
          ?.request({ cmd: 'tasks.list' })
          .then((list) => list.tasks.filter(isActive).length)
          .catch(() => 0)
          .then((active) => {
            if (win.isDestroyed()) return;
            if (active > 0) win.webContents.send(CH.closeAsk, active);
            else {
              asked = true;
              win.close();
            }
          });
        return;
      }
      const bounds = win.getNormalBounds();
      const windows = [...detached]
        .filter(([, w]) => !w.isDestroyed())
        .map(([conversationId, w]) => ({ conversationId, ...w.getNormalBounds() }));
      void writeJson(windowFile(), { ...bounds, maximized: win.isMaximized(), detached: windows })
        .catch(() => undefined)
        .finally(() => {
          saved = true;
          // The main window takes its conversation windows (and the quick one) with it.
          for (const w of detached.values()) if (!w.isDestroyed()) w.close();
          if (quickWindow && !quickWindow.isDestroyed()) quickWindow.close();
          win.close();
        });
    });
  }

  const page = detach
    ? detach.conversationId
      ? `#detached=${detach.conversationId}`
      : '#quick'
    : '';
  if (devUrl) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
    void win.loadURL(devUrl + page);
  } else void win.loadURL(`${APP_ORIGIN}/index.html${page}`);
  return win;
}

// Privileged windows never navigate away or open new windows; external links come later behind an allow list.
app.on('web-contents-created', (_event, contents) => {
  // Browser tabs navigate: their own guards (browser.ts) allow web pages only.
  if (browser?.owns(contents.session)) return;
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => {
    // The one frame load allowed: the app opening an artifact; an artifact cannot move itself on.
    // Started by the app's own page: an artifact is a subframe, so it can never start one itself.
    const opening =
      !event.isMainFrame && ARTIFACT_URL.test(event.url) && isAppPage(event.initiator);
    if (!opening) event.preventDefault();
  });
  // App windows and previews only (see the proxy below); the browser panel's profiles keep WebRTC.
  if (contents.session === session.defaultSession)
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// A site asking for a client certificate gets none (Electron would hand over the first one silently).
app.on('select-client-certificate', (event, _contents, _url, _list, callback) => {
  event.preventDefault();
  callback();
});

// One instance per data folder: two cores on one database would race and fake a crash recovery.
if (!app.requestSingleInstanceLock()) app.exit(0);
// A second start (or a notification button: Windows starts Orquel with its orquel:// link) only
// brings this window forward, at the linked place when the link is one of ours.
app.on('second-instance', (_event, argv) => {
  showMain(placeFromArgs(argv) ?? undefined);
});

// Windows groups notifications by this id; unpackaged builds use the Electron binary's own.
if (process.platform === 'win32')
  app.setAppUserModelId(app.isPackaged ? 'com.orquel.app' : process.execPath);

// orquel:// links (notification buttons) start or focus this app; per user, no admin rights.
// Dev registers electron.exe with the app folder; tests (no dev server) never touch the registry.
const appDir = process.argv.slice(1).find((arg) => !arg.startsWith('-'));
// After "--" nothing in a link can be read as a switch.
if (app.isPackaged) app.setAsDefaultProtocolClient('orquel', process.execPath, ['--']);
else if (devUrl && appDir)
  app.setAsDefaultProtocolClient('orquel', process.execPath, [resolve(appDir), '--']);

// No default File/Edit/View menu; Chromium still handles copy, paste and undo in text fields.
Menu.setApplicationMenu(null);

void app.whenReady().then(async () => {
  // Everything is refused but writing to the clipboard from the app's own page (copy buttons);
  // never from a frame inside it (an artifact) or any other origin.
  const appClipboard = (permission: string, url: string | undefined, mainFrame: boolean) =>
    permission === 'clipboard-sanitized-write' && mainFrame && isAppUrl(url);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(appClipboard(permission, details.requestingUrl, details.isMainFrame)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    appClipboard(permission, details.requestingUrl, details.isMainFrame),
  );
  // No spellchecker: with any language set, Chromium downloads its dictionary from Google at the
  // first start even when spellchecking is off (found by the M4 robustness pass).
  session.defaultSession.setSpellCheckerEnabled(false);
  session.defaultSession.setSpellCheckerLanguages([]);
  // The app's own pages never use the network, but WebRTC ignores CSP: a preview's ICE (STUN/TURN)
  // could reach any host. Non-proxied UDP is off (each window) and the proxy leads nowhere, so it can't.
  // In dev only (never packaged), loopback keeps Chromium's implicit bypass so the dev server loads:
  // a "localhost:5173" rule next to <-loopback> stopped matching (seen 2026-12-22: black dev window).
  await session.defaultSession.setProxy({
    proxyRules: 'http://0.0.0.0:9',
    proxyBypassRules: devUrl ? '' : '<-loopback>',
  });
  protocol.handle('app', (request) => {
    const file = resolveAppPath(RENDERER_ROOT, new URL(request.url).pathname);
    // Missing files answer 404 like path escapes do, instead of a generic network error.
    return file
      ? net.fetch(pathToFileURL(file).toString()).catch(() => new Response(null, { status: 404 }))
      : new Response(null, { status: 404 });
  });

  protocol.handle('artifact', async (request) => {
    const m = ARTIFACT_URL.exec(request.url);
    const ref = m && ArtifactRef.safeParse({ messageId: m[1], index: Number(m[2]) }).data;
    const artifact = ref
      ? await core.request({ cmd: 'artifact.get', ...ref }).catch(() => null)
      : null;
    if (artifact?.kind !== 'html') return new Response(null, { status: 404 });
    return new Response(artifact.source, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': ARTIFACT_CSP,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  });

  settings = loadSettings(await readJson(settingsFile()), pickLanguage(app.getLocale()));
  // With the lock on, Orquel starts locked, locks after the chosen idle time and when Windows locks.
  locked = settings.lock;
  setInterval(() => {
    if (settings.lock && powerMonitor.getSystemIdleTime() >= settings.lockMinutes * 60)
      setLocked(true);
  }, 30_000).unref();
  powerMonitor.on('lock-screen', () => settings.lock && setLocked(true));
  const userData = app.getPath('userData');
  secrets = createSecretStore(join(userData, 'secrets.json'), safeStorage);
  // Not awaited: the window opens at once; on first run storage waits until the key is safe on disk.
  const store = secrets;
  const dbKey = store
    .upgrade()
    .then(() =>
      databaseKey(store, {
        hasEncryptedData: hasEncryptedData(userData),
        durable: () => chromiumKeySaved(userData),
      }),
    )
    .catch((error: unknown) => {
      console.error('database key unavailable', error);
      return null;
    });
  dbKeyReady = dbKey;
  core = startCore(userData, dbKey, GATED, forwardChat, broadcastChange, async (request) => {
    // The core already checked the rules; the tabs live in the main window.
    if (!browser) throw new Error('no-tab');
    return browser.agent(request);
  });
  updates = createUpdates({
    version: APP_VERSION,
    // A development build has no installer to replace it: updates are off.
    publicKey: app.isPackaged
      ? UPDATE_PUBLIC_KEY
      : ((testUpdates && process.env['ORQUEL_TEST_UPDATE_KEY']) ?? ''),
    testConfig: testUpdates,
    auto: () => settings.autoUpdate,
    changed: (state) => {
      for (const win of BrowserWindow.getAllWindows())
        if (!win.isDestroyed()) win.webContents.send(CH.updatesChanged, state);
    },
  });
  registerIpc();
  // The "system" theme follows Windows; keep the resize background in step with it.
  nativeTheme.on('updated', syncBackground);
  await createWindow();
  // Started by a notification button while closed: open its place once the page is up.
  const startPlace = placeFromArgs(process.argv);
  if (startPlace) mainWindow?.once('ready-to-show', () => showMain(startPlace));
  background = createBackground({
    icon: ICON,
    read: async () => {
      const [list, approvals] = await Promise.all([
        core.request({ cmd: 'tasks.list' }),
        core.request({ cmd: 'approvals.list' }),
      ]);
      return { list, approvals };
    },
    settings: () => settings,
    locked: () => locked,
    lockNow: () => setLocked(true),
    inBackground: () => BrowserWindow.getFocusedWindow() === null,
    inApp: (notice) => {
      const win = mainWindow;
      if (!win || win.isDestroyed() || !win.isFocused()) return false;
      win.webContents.send(CH.notice, notice);
      return true;
    },
    open: (place) => void showMain(place),
    setPaused: (paused) =>
      void core
        .request({ cmd: paused ? 'tasks.pauseAll' : 'tasks.resumeAll' })
        .then(() => broadcastChange('tasks-changed'))
        .catch(() => undefined),
    quick: () => void openQuick().catch(() => undefined),
    quit: () => {
      quitting = true;
      app.quit();
    },
  });
  const windows = savedDetached(await readJson(windowFile()));
  // A failed check leaves the core closed to what needs a licence; the next one tries again.
  const check = () => refreshAccess().catch((e: unknown) => console.error('licence check', e));
  if (GATED) setInterval(() => void check(), 60 * 60_000).unref();
  await check();
  // Conversation windows open when the app last closed come back (not in free mode).
  if (access.mode !== 'free')
    for (const w of windows) void openDetached(w.conversationId, w).catch(() => undefined);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

// Let the core close the database and clear its crash marker before the app exits.
let coreStopped = false;
let stopping = false;
app.on('before-quit', (event) => {
  // Quitting was decided (tray, "stop and close", the system): windows close without asking.
  quitting = true;
  const update = updates?.planned();
  if (coreStopped || (!core?.isAlive() && !update)) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  const prepared = async () => {
    if (!update) return true;
    if (core.isAlive()) await core.request({ cmd: 'backup.beforeUpdate' });
    return updates.stillGood();
  };
  const stop = async () => {
    const ok = await prepared().catch(() => false);
    if (core.isAlive()) await core.request({ cmd: 'shutdown' }).catch(() => undefined);
    return ok;
  };
  // A backup of a big database takes longer than a plain close.
  const deadline = new Promise<false>((r) => setTimeout(() => r(false), update ? 60_000 : 3000));
  void Promise.race([stop(), deadline]).then((ok) => {
    // Without its backup, or with a changed file, nothing is installed: the same version opens again.
    if (update && !ok) {
      updates.cancel();
      if (update === 'restart') app.relaunch();
    }
    coreStopped = true;
    app.quit();
  });
});
// Everything is closed by now, the database included.
app.on('quit', () => updates?.run());

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
