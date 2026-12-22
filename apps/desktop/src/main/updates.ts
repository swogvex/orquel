import { NsisUpdater } from 'electron-updater';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Updates } from '../shared/updates';
import { verifyUpdate } from './update-signature';

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** GitHub and where it keeps release files; a redirect anywhere else is dropped. */
const isGithub = (url: string) => {
  const { protocol, hostname } = new URL(url);
  return (
    protocol === 'https:' &&
    (hostname === 'github.com' || hostname.endsWith('.githubusercontent.com'))
  );
};

type Deps = {
  version: string;
  publicKey: string;
  /** e2e only: an update config (yml) that points at a local server. */
  testConfig: string | undefined;
  auto: () => boolean;
  changed: (updates: Updates) => void;
};

/**
 * In-app updates (docs/ai/26): look on GitHub, check the owner's signature, download, and install
 * when the person says so. electron-updater finds and downloads; it checks the file against the
 * SHA-512 that the signature covers. Nothing about the person is sent.
 */
export function createUpdates({ version, publicKey, testConfig, auto, changed }: Deps) {
  let state: Updates = {
    version,
    state: publicKey ? 'idle' : 'off',
    next: null,
    percent: 0,
    checkedAt: null,
    onQuit: false,
  };
  const set = (patch: Partial<Updates>) => changed((state = { ...state, ...patch }));
  /** Installs once the app has fully closed: `restart` opens the new version afterwards. */
  let plan: 'restart' | 'quit' | null = null;
  let file: { path: string; sha512: string } | null = null;

  const updater = new NsisUpdater();
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  updater.isUserWithinRollout = () => true;
  // Every failure also rejects the call that caused it; an unheard 'error' event would throw.
  updater.on('error', () => undefined);
  updater.on('download-progress', ({ percent }) => {
    // Whole steps only: it is drawn as a number.
    if (Math.floor(percent) !== state.percent) set({ percent: Math.floor(percent) });
  });
  // It makes an id for this PC, keeps it in the data folder and sends it with every request.
  Object.assign(updater, { stagingUserIdPromise: { value: Promise.resolve('') } });
  const { netSession } = updater;
  // A new session starts with the spellchecker on, which downloads a dictionary from Google.
  netSession.setSpellCheckerEnabled(false);
  netSession.setSpellCheckerLanguages([]);
  const { webRequest } = netSession;
  webRequest.onBeforeSendHeaders(({ requestHeaders }, done) => {
    const kept = Object.entries(requestHeaders).filter(
      ([name]) => name.toLowerCase() !== 'x-user-staging-id',
    );
    done({ requestHeaders: Object.fromEntries(kept) });
  });
  if (testConfig) {
    updater.forceDevUpdateConfig = true;
    updater.updateConfigPath = testConfig;
  } else webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !isGithub(url) }));

  const check = async () => {
    // One at a time, and a downloaded version waits for the person: the next start looks again.
    if (!['idle', 'current', 'unreachable', 'untrusted'].includes(state.state)) return;
    set({ state: 'checking', next: null });
    try {
      const found = await updater.checkForUpdates();
      set({ checkedAt: Date.now() });
      if (!found?.isUpdateAvailable) return set({ state: 'current' });
      const next = verifyUpdate(found.updateInfo, publicKey);
      if (!next) return set({ state: 'untrusted' });
      set({
        state: 'downloading',
        percent: 0,
        next: { version: next.version, notes: next.notes },
      });
      const [path] = await updater.downloadUpdate();
      if (!path) throw new Error('no file');
      file = { path, sha512: next.sha512 };
      set({ state: 'ready' });
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS')
        return set({ state: 'current', checkedAt: Date.now() });
      console.error('update check', code ?? 'failed');
      set({ state: code === 'ERR_CHECKSUM_MISMATCH' ? 'untrusted' : 'unreachable', next: null });
    }
  };

  if (publicKey) {
    const scheduled = () => auto() && void check();
    setTimeout(scheduled, FIRST_CHECK_MS).unref();
    setInterval(scheduled, CHECK_EVERY_MS).unref();
  }

  return {
    get: () => state,
    check,
    /** Chooses when to install; the caller closes the app for `restart`. */
    plan(next: typeof plan) {
      if (state.state !== 'ready') return false;
      plan = next;
      set({ onQuit: next === 'quit', state: next === 'restart' ? 'closing' : 'ready' });
      return true;
    },
    planned: () => plan,
    /** Another restart, or Windows shutting down: not the moment to install. */
    cancel() {
      plan = null;
    },
    /** Just before closing: the file may have waited for hours, so it is checked again. */
    async stillGood() {
      if (!file) return false;
      const hash = createHash('sha512');
      await pipeline(createReadStream(file.path), hash);
      return hash.digest('base64') === file.sha512;
    },
    /**
     * Call when everything is closed ('quit'): the installer gives a running app about a second and
     * then kills it, which must not happen while the database is closing.
     */
    run() {
      if (plan) updater.quitAndInstall(true, plan === 'restart');
    },
  };
}
