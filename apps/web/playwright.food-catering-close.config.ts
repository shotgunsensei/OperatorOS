import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',testMatch:'food-catering-prep-close-component.spec.ts',workers:1,use:{browserName:'chromium',headless:true}});
