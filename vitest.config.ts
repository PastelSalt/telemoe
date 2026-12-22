import { defineConfig } from 'vitest/config';

export default defineConfig({
  // PGlite is slow to start on small machines.
  test: { include: ['tests/**/*.test.ts'], hookTimeout: 60_000, testTimeout: 60_000, maxWorkers: 2 },
});
