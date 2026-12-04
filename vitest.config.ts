import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Core tests open real encrypted databases with fsync on every commit; on a busy CI runner one
    // can take several seconds without anything being wrong.
    testTimeout: 20_000,
  },
});
