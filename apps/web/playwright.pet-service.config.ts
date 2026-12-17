import { defineConfig } from '@playwright/test';
import base from './playwright.industry-operations.config';
export default defineConfig({...base,testMatch:'pet-service-workflows.spec.ts',outputDir:'./test-results/pet-service'});
