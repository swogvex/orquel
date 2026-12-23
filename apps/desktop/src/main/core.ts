import {
  type BrowseElement,
  type BrowseRequest,
  CoreEvent,
  CoreReply,
  CoreResult,
  type ChatEvent,
  type CoreRequest,
} from '@orquel/ipc-contract';
import { app, MessageChannelMain, shell, utilityProcess } from 'electron';
import { isAbsolute, join } from 'node:path';

const TIMEOUT_MS = 30_000;

/**
 * The user's variables the provider CLIs (ADR-025) need: where their profile, settings and programs
 * are, and the proxy if the user set one. Nothing else of the user's environment reaches the core.
 */
export const CLI_ENV = [
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'USERDOMAIN',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'SystemDrive',
  'windir',
  'ComSpec',
  'PATH',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  // Each CLI's own settings folder, when the user moved it.
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'COPILOT_HOME',
  'VIBE_HOME',
  'KIMI_CODE_HOME',
] as const;

/**
 * Starts the core utility process for `dataDir` and returns a typed, validated request function.
 * `dbKey` goes over the private message port only (never argv or env); null keeps the core locked.
 * `onChat` receives streamed chat output, already validated.
 */
export function startCore(
  dataDir: string,
  dbKey: Promise<string | null>,
  /** From launch on: the core refuses what needs a licence until licence.sync. */
  gated: boolean,
  onChat: (event: ChatEvent) => void,
  onChanged: (what: 'tasks-changed' | 'approvals-changed') => void = () => undefined,
  /** An agent's browser action; resolves with what the model reads, rejects with a short code. */
  onBrowse: (
    request: BrowseRequest,
  ) => Promise<{ text: string; element: BrowseElement | null }> = () =>
    Promise.reject(new Error('no-tab')),
) {
  const child = utilityProcess.fork(join(__dirname, 'core-host.js'), [], {
    serviceName: 'orquel-core',
    // The core's log (stderr) joins main's, so its error causes are visible when diagnosing.
    // Never 'inherit': opened from the Start menu there is no output to inherit, and Chromium aborts.
    stdio: ['ignore', 'ignore', 'pipe'],
    // The core gets no secrets: only Windows' own folders and the named user variables the provider
    // CLIs it starts need to find their sign-in and settings (Antigravity and Vibe stop without them).
    env: {
      ...Object.fromEntries(
        CLI_ENV.flatMap((name) => {
          const value = process.env[name];
          return value === undefined ? [] : [[name, value]];
        }),
      ),
      SystemRoot: process.env['SystemRoot'] ?? '',
      TEMP: process.env['TEMP'] ?? '',
      TMP: process.env['TMP'] ?? '',
      // Tests only: a fake Ollama on another local port. Ignored in packaged builds.
      ...(!app.isPackaged &&
      /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(process.env['ORQUEL_OLLAMA_URL'] ?? '')
        ? { ORQUEL_OLLAMA_URL: process.env['ORQUEL_OLLAMA_URL'] }
        : {}),
    },
  });
  child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[core] ${chunk.toString()}`));
  const { port1, port2 } = new MessageChannelMain();
  // Requests sent before the key is ready wait in the port's queue.
  void dbKey.then((key) => child.postMessage({ dataDir, dbKey: key, gated }, [port2]));

  let nextId = 1;
  let alive = true;
  const pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }
  >();
  const settle = (id: number, fn: (p: NonNullable<ReturnType<typeof pending.get>>) => void) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    fn(p);
  };

  port1.on('message', ({ data }) => {
    const event = CoreEvent.safeParse(data);
    if (event.success) {
      const e = event.data;
      if (e.event === 'trash') {
        // The core checked the path is inside a project; the recycle bin keeps it recoverable.
        const reply = (ok: boolean) => port1.postMessage({ trashed: e.data.id, ok });
        if (!isAbsolute(e.data.path)) return reply(false);
        return void shell.trashItem(e.data.path).then(
          () => reply(true),
          () => reply(false),
        );
      }
      if (e.event === 'browse') {
        const id = e.data.id;
        return void onBrowse(e.data.request).then(
          ({ text, element }) =>
            port1.postMessage({ browsed: id, ok: true, text, element, error: null }),
          (error: unknown) =>
            port1.postMessage({
              browsed: id,
              ok: false,
              text: '',
              element: null,
              error: (error instanceof Error ? error.message : 'failed').slice(0, 64),
            }),
        );
      }
      return e.event === 'chat' ? onChat(e.data) : onChanged(e.data.type);
    }
    const reply = CoreReply.safeParse(data);
    if (!reply.success) return;
    const r = reply.data;
    settle(r.id, (p) => (r.ok ? p.resolve(r.result) : p.reject(new Error(r.error))));
  });
  port1.start();
  // shortcut: no automatic restart if the core dies; requests fail with 'core-exited' until relaunch.
  child.once('exit', () => {
    alive = false;
    for (const id of [...pending.keys()]) settle(id, (p) => p.reject(new Error('core-exited')));
  });

  function request<C extends CoreRequest['cmd']>(
    req: CoreRequest & { cmd: C },
  ): Promise<CoreResult<C>> {
    if (!alive) return Promise.reject(new Error('core-exited'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      // A coordinator plan is a whole model answer (CLIs take tens of seconds); the core caps it at 180 s.
      const limit = req.cmd === 'tasks.plan' ? 190_000 : TIMEOUT_MS;
      const timer = setTimeout(() => settle(id, (p) => p.reject(new Error('timeout'))), limit);
      pending.set(id, {
        resolve: (v) => {
          const parsed = CoreResult[req.cmd].safeParse(v);
          if (parsed.success) resolve(parsed.data as CoreResult<C>);
          else reject(new Error('bad-reply'));
        },
        reject,
        timer,
      });
      port1.postMessage({ id, request: req });
    });
  }

  return { request, isAlive: () => alive };
}
