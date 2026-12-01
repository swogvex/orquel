import { Core, CoreError } from '@orquel/core';
import { CoreEnvelope, CoreInit } from '@orquel/ipc-contract';

// Entry of the core utility process: owns the database and answers main over one MessagePort.
// No Electron APIs here beyond the parent port; all requests are validated against the contract.
const HOUR = 60 * 60 * 1000;

process.parentPort.once('message', (event) => {
  const init = CoreInit.safeParse(event.data);
  const port = event.ports[0];
  if (!init.success || !port) process.exit(1);

  const core = new Core(init.data.dataDir);
  let fatal: string | undefined;
  try {
    core.start();
  } catch (error) {
    // shortcut: details go to stderr only; route to the rotating log file when logs/ lands.
    console.error('core start failed', error);
    fatal = error instanceof CoreError ? error.code : 'failed';
  }
  const daily = setInterval(() => {
    try {
      core.dailyBackup();
    } catch (error) {
      console.error('daily backup failed', error);
    }
  }, HOUR);

  port.on('message', ({ data }) => {
    const envelope = CoreEnvelope.safeParse(data);
    if (!envelope.success) return;
    const { id, request } = envelope.data;
    try {
      if (fatal && request.cmd !== 'shutdown') throw new CoreError(fatal as CoreError['code']);
      const result = core.handle(request);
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
