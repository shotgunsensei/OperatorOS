import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// Component-only fixture: every request is routed in Chromium; there is no
// linked app, Postgres server, real customer or payment provider.
const system='/usr/bin/chromium';
export default defineConfig({
  testDir:'./e2e', testMatch:'food-stop-register-ledger-component.spec.ts', workers:1, retries:0,
  timeout:30_000, expect:{timeout:7_000}, reporter:'line', outputDir:'test-results/stop-ledger',
  use:{browserName:'chromium',viewport:{width:390,height:844},serviceWorkers:'block',
    launchOptions:{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH??(existsSync(system)?system:undefined),args:['--no-proxy-server']}},
});
