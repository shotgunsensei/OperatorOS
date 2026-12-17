import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',testMatch:'food-stop-stock-desk-component.spec.ts',workers:1,use:{browserName:'chromium',headless:true}});
