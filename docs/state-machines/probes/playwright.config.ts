import { defineConfig } from '@playwright/test';

// Opt-in observation probes; run from the project root after npm run build.
// Keep separate from regression tests: several assertions describe known bugs.
export default defineConfig({ testDir: '.', testMatch: '*.spec.ts', workers: 1, use: { headless: true } });
