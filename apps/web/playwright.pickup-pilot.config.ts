import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// Standalone component fixture only: no database, app server, SSO or vendor is contacted.
const systemChromium='/usr/bin/chromium';
const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH??(existsSync(systemChromium)?systemChromium:undefined);
export default defineConfig({
  testDir:'./e2e',
  testMatch:'food-pickup-display-component.spec.ts',
  workers:1,
  retries:0,
  timeout:30_000,
  expect:{timeout:7_000},
  reporter:'line',
  outputDir:'test-results/pickup-pilot',
  use:{
    browserName:'chromium',
    viewport:{width:390,height:844},
    serviceWorkers:'block',
    launchOptions:{executablePath,args:['--no-proxy-server']},
  },
});
