import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { shippedPackages } from '../../scripts/notices.mjs';

// The dev server injects inline scripts/styles (HMR); the strict CSP stays in every build.
const devCsp = (): Plugin => ({
  name: 'orquel-dev-csp',
  apply: 'serve',
  transformIndexHtml: (html) =>
    html
      .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
      .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"),
});

export default defineConfig({
  // Workspace packages ship TypeScript sources, so main bundles them instead of requiring them
  // (intl-messageformat too: it is ESM only).
  // core-host is the entry of the core utility process (database, backups); it ships next to main.
  main: {
    plugins: [shippedPackages('main')],
    build: {
      minify: true,
      externalizeDeps: {
        exclude: [
          '@orquel/i18n',
          '@orquel/core',
          '@orquel/ipc-contract',
          'zod',
          'intl-messageformat',
        ],
      },
      rollupOptions: {
        input: { index: 'src/main/index.ts', 'core-host': 'src/core-host/index.ts' },
      },
    },
  },
  preload: { plugins: [shippedPackages('preload')], build: { minify: true } },
  renderer: {
    plugins: [react(), devCsp(), shippedPackages('renderer')],
    // The CSS stays as written: the minifier rejects the scrollbar of a list's panel, and a file
    // read from disk gains nothing from being smaller.
    build: { minify: true, cssMinify: false },
  },
});
