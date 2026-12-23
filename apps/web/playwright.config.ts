import { defineConfig } from '@playwright/test';

// Against the built site (`pnpm build:web` first), in the Edge that every Windows PC already has.
const PORT = 3112;
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: '../../test-results/web',
  timeout: 45_000,
  fullyParallel: true,
  workers: 3,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, channel: 'msedge' },
  webServer: {
    command: `pnpm exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
  },
});
