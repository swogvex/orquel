import { defineConfig } from '@playwright/test';

// End-to-end tests drive the built desktop app (`pnpm build` first) through Playwright's Electron support.
export default defineConfig({
  testDir: 'apps/desktop/e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: 'test-results',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
});
