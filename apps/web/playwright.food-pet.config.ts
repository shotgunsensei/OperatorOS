import { defineConfig } from '@playwright/test';
import base from './playwright.industry-operations.config';
export default defineConfig({...base,testMatch:'food-pet-daily-workflows.spec.ts',outputDir:'./test-results/food-pet-daily'});