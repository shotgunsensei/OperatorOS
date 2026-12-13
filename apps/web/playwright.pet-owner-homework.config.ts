import {defineConfig} from '@playwright/test';
import base from './playwright.industry-operations.config';
export default defineConfig({...base,testMatch:'pet-owner-homework.spec.ts',outputDir:'./test-results/pet-owner-homework'});
