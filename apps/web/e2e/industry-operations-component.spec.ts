import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(web, 'package.json'));
const { build } = require('esbuild') as typeof import('esbuild');
let js: string, css: string;

const modules = [
  ['church-ops', 'Ready for the next service', 'Service Planning & Volunteer Coverage'],
  ['consignment', 'From rack to settlement', 'Stock queue'],
  ['permit-warranty', 'Get the job to sign-off', 'Project Control Desk'],
  ['food-truck-ops', 'Make the next stop run smoothly', 'Stop schedule'],
  ['hoa-property-management', 'Keep each property moving', 'Maintenance due queue'],
  ['pet-service-manager', 'Know who’s coming next', 'Visit agenda'],
] as const;

test.beforeAll(async () => {
  const fixture = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Experience from './src/components/industry/IndustryExperience';
      import { ModuleAccessProvider } from './src/components/ModuleAccessContext';
      import {brandCssVariables} from './src/lib/brand';
      import './src/app/globals.css';
      const style=document.createElement('style');style.textContent=':root{'+brandCssVariables+'}';document.head.append(style);
      localStorage.setItem('activeTenantId', 'fictional-industry-tenant');
      const slug = location.pathname.split('/').at(-1);
      createRoot(document.getElementById('root')).render(<ModuleAccessProvider accessLevel="manager">
        <Experience slug={slug} Legacy={() => <p>Earlier record fixture</p>} />
      </ModuleAccessProvider>);
    `},
    bundle: true, write: false, outfile: 'industry-fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"test"', 'process.env': '{}' },
    nodePaths: [resolve(web, 'node_modules'), resolve(web, '../../node_modules')],
    alias: { '@': resolve(web, 'src'), react: dirname(require.resolve('react')), 'react-dom': dirname(require.resolve('react-dom')) },
    plugins: [{ name: 'tenant-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@\/components\/TenantProvider$/ }, () => ({ path: 'tenant', namespace: 'fixture' }));
      plugin.onLoad({ filter: /^tenant$/, namespace: 'fixture' }, () => ({
        loader: 'js', contents: 'export const useTenant = () => ({activeTenant:{id:"fictional-industry-tenant",name:"Fictional operations"}})',
      }));
    } }],
  });
  js = fixture.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = fixture.outputFiles.find(file => file.path.endsWith('.css'))!.text;
});

for (const [slug, heading, workArea] of modules) test(slug + ' renders a branded work area at desktop and mobile widths', async ({ page }, info) => {
  const failures: string[] = [];
  page.on('pageerror', err => failures.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'industry.invalid') return route.abort();
    if (/^\/(?:app-logos|app-art)\/[a-z-]+\.svg$/.test(url.pathname)) {
      return route.fulfill({ body: readFileSync(resolve(web, 'public' + url.pathname)), contentType: 'image/svg+xml' });
    }
    if (url.pathname === '/app/apps/' + slug) return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
    });
    if (url.pathname === '/api/modules/' + slug + '/industry-operations' && route.request().method() === 'GET') {
      expect(route.request().headers()['x-tenant-id']).toBe('fictional-industry-tenant');
      return route.fulfill({ json: { records: [], nextCursor: null } });
    }
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('http://industry.invalid/app/apps/' + slug);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: workArea, exact: true })).toBeVisible();
  const main = page.locator('main[data-industry]');
  await expect(main).toHaveAttribute('data-industry', slug);
  await expect.poll(() => main.locator('img').first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const artwork = main.locator('header img[src="/app-art/' + slug + '.svg"]');
  await expect.poll(() => artwork.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const hero = main.locator(':scope > header');
  await expect.poll(() => hero.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(205);
  await page.screenshot({ path: info.outputPath(slug + '-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await expect.poll(() => hero.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(220);
  await page.screenshot({ path: info.outputPath(slug + '-mobile.png'), fullPage: true });
  await page.getByText('Earlier v2 records', { exact: true }).click();
  await expect(page.getByText('Earlier record fixture')).toBeVisible();
  expect(failures).toEqual([]);
});
