import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', testMatch: 'industry-operations-component.spec.ts',
  timeout: 20000, workers: 1, retries: 0, outputDir: './test-results/industry-operations',
  reporter: 'list', use: { browserName: 'chromium', channel: 'chromium', headless: true,
    launchOptions: { args: ['--disable-background-networking'], executablePath: process.env.OPOS_TEST_CHROMIUM } },
});
