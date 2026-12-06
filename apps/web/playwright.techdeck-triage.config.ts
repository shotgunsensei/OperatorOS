import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', testMatch: 'techdeck-triage-component.spec.ts', workers: 1,
  retries: 0, timeout: 45_000, reporter: 'line', outputDir: 'test-results/techdeck-triage',
  use: { headless: true, launchOptions: { executablePath: process.env.OPOS_TEST_CHROMIUM }, screenshot: 'only-on-failure' },
});
