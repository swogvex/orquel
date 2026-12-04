import {
  CoreEvent,
  CoreReply,
  CoreResult,
  type ChatEvent,
  type CoreRequest,
} from '@orquel/ipc-contract';
import { app, MessageChannelMain, utilityProcess } from 'electron';
import { join } from 'node:path';

const TIMEOUT_MS = 30_000;

/**
 * Starts the core utility process for `dataDir` and returns a typed, validated request function.
 * `dbKey` goes over the private message port only (never argv or env); null keeps the core locked.
 * `onChat` receives streamed chat output, already validated.
 */
export function startCore(
  dataDir: string,
  dbKey: Promise<string | null>,
  onChat: (event: ChatEvent) => void,
  onTasksChanged: () => void = () => undefined,
) {
  const child = utilityProcess.fork(join(__dirname, 'core-host.js'), [], {
    serviceName: 'orquel-core',
    // The core's log (stderr) joins main's, so its error causes are visible when diagnosing.
    stdio: ['ignore', 'inherit', 'pipe'],
    // The core needs no secrets or user environment; Windows still needs its system folders.
    env: {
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
  void dbKey.then((key) => child.postMessage({ dataDir, dbKey: key }, [port2]));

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
    if (event.success)
      return event.data.event === 'chat' ? onChat(event.data.data) : onTasksChanged();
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
      const timer = setTimeout(() => settle(id, (p) => p.reject(new Error('timeout'))), TIMEOUT_MS);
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
