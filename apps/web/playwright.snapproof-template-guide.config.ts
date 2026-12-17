import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e', testMatch: 'snapproof-template-guide-component.spec.ts',
  workers: 1, retries: 0, timeout: 18_000, reporter: 'line',
  outputDir: 'test-results/snapproof-template-guide',
  use: { headless: true, launchOptions: { executablePath: process.env.OPOS_TEST_CHROMIUM } },
});
