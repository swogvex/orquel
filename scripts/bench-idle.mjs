// Idle budget bench (22-quality.md): launches the built app, lets it settle, then reports memory per
// process and CPU over a sample. Budget metric: private bytes summed over all processes (working set
// counts shared Chromium DLLs once per process, so an empty Electron window alone is ~290 MB).
// Usage: `pnpm build && pnpm bench`. Extra Chromium switches for experiments: BENCH_ARGS="--flag ...".
import { _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../apps/desktop/out/main/index.js', import.meta.url));
const SETTLE_MS = 10_000;
const SAMPLE_MS = 10_000;
const BUDGET_PRIVATE_MB = 300;
const BUDGET_CPU = 1;

const app = await electron.launch({
  args: [
    MAIN,
    `--user-data-dir=${mkdtempSync(join(tmpdir(), 'orquel-bench-'))}`,
    ...(process.env.BENCH_ARGS?.split(' ').filter(Boolean) ?? []),
  ],
});
const page = await app.firstWindow();
await page.locator('.shell').waitFor();
await page.waitForTimeout(SETTLE_MS);

const metrics = () =>
  app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({
      type: m.type,
      workingMB: Math.round(m.memory.workingSetSize / 1024),
      privateMB: Math.round((m.memory.privateBytes ?? 0) / 1024),
      cpu: Number(m.cpu.percentCPUUsage.toFixed(2)),
    })),
  );
await metrics(); // primes the CPU counters
await page.waitForTimeout(SAMPLE_MS);
const rows = await metrics();
await app.close();

const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
const privateMB = sum('privateMB');
const cpu = sum('cpu');
console.table(rows);
console.log(
  `private ${privateMB} MB (budget ${BUDGET_PRIVATE_MB}) · working set ${sum('workingMB')} MB (info) · CPU ${cpu.toFixed(2)} % (budget ${BUDGET_CPU})`,
);
if (privateMB > BUDGET_PRIVATE_MB || cpu > BUDGET_CPU) {
  console.error('over budget');
  process.exit(1);
}
