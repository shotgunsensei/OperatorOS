import {defineConfig} from '@playwright/test';
import base from './playwright.industry-operations.config';
export default defineConfig({...base,testMatch:'pet-parent-pilot.spec.ts',outputDir:'./test-results/pet-parent-pilot'});
