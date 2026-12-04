import { Core, CoreError, listBackups, storageBytes } from '@orquel/core';
import { CoreEnvelope, CoreInit, type ChatEvent, type CoreRequest } from '@orquel/ipc-contract';

// Entry of the core utility process: owns the database and answers main over one MessagePort.
// No Electron APIs here beyond the parent port; all requests are validated against the contract.
const HOUR = 60 * 60 * 1000;

/** Answers while the database key is unreadable: status, the backup list and sizes, shutdown. */
function locked(dataDir: string, cmd: CoreRequest['cmd']) {
  if (cmd === 'app.recoveryStatus') return { state: 'locked' };
  if (cmd === 'backup.list') return listBackups(dataDir);
  if (cmd === 'storage.summary') return { dataDir, ...storageBytes(dataDir) };
  if (cmd === 'shutdown') return null;
  throw new CoreError('not-ready');
}

// shortcut: the bundler may make main load this file too (to keep module order); outside the
// utility process there is no parent port, so nothing starts. Revisit if rolldown can split it.
process.parentPort?.once('message', (event) => {
  const init = CoreInit.safeParse(event.data);
  const port = event.ports[0];
  if (!init.success || !port) process.exit(1);

  const { dataDir, dbKey } = init.data;
  // Without its key the database is never opened, so nothing can be damaged or replaced by mistake.
  // Streamed chat output goes to main on the same port, as unrequested events.
  const emit = (data: ChatEvent) => port?.postMessage({ event: 'chat', data });
  const tasksChanged = () => port?.postMessage({ event: 'tasks', data: { type: 'tasks-changed' } });
  const core = dbKey
    ? new Core(dataDir, dbKey, undefined, emit, undefined, tasksChanged)
    : undefined;
  let fatal: string | undefined;
  try {
    core?.start();
  } catch (error) {
    // shortcut: details go to stderr only; route to the rotating log file when logs/ lands.
    console.error('core start failed', error);
    fatal = error instanceof CoreError ? error.code : 'failed';
  }
  const daily = setInterval(() => {
    try {
      core?.dailyBackup();
    } catch (error) {
      console.error('daily backup failed', error);
    }
  }, HOUR);

  port.on('message', async ({ data }) => {
    const envelope = CoreEnvelope.safeParse(data);
    if (!envelope.success) return;
    const { id, request } = envelope.data;
    try {
      if (fatal && request.cmd !== 'shutdown') throw new CoreError(fatal as CoreError['code']);
      const result = await (core ? core.handle(request) : locked(dataDir, request.cmd));
      port.postMessage({ id, ok: true, result });
    } catch (error) {
      if (!(error instanceof CoreError)) console.error(`${request.cmd} failed`, error);
      port.postMessage({
        id,
        ok: false,
        error: error instanceof CoreError ? error.code : 'failed',
      });
    }
    if (request.cmd === 'shutdown') {
      clearInterval(daily);
      port.close();
      process.exit(0);
    }
  });
  port.start();
});
