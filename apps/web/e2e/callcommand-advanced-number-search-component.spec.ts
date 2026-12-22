import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('advanced CallCommand never reuses approval after the filter, number path, or offer changes', async ({ page }) => {
  const web = resolve(import.meta.dirname, '..');
  const origin = 'http://127.0.0.1:42087';
  const product = '/api/modules/callcommand-ai/product';
  const commercial = product + '/commercial';
  const code = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Workspace from './src/components/module-shells/CallCommandCommercialWorkspace';
      localStorage.setItem('activeTenantId','callcommand-number-fixture');
      createRoot(document.getElementById('root')!).render(
        <Workspace view="setup" allowWrite={true} hrefFor={path=>path}/>
      );
    ` },
    bundle: true, write: false, outfile: 'advanced-number.js', platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"test"', 'process.env': '{}' },
    alias: { '@': resolve(web, 'src') }, nodePaths: [resolve(web, 'node_modules'), resolve(web, '../../node_modules')],
    plugins: [{ name: 'no-navigation', setup(plugin) {
      plugin.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next', namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useRouter=()=>({push(){}});' }));
    } }],
  });
  const purchases: Record<string, unknown>[] = [];
  let refreshOffer = false;
  let releaseSearch: (() => void) | undefined;
  let delaySearch = false;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (url.pathname === product + '/workspace') return route.fulfill({ json: {
      channels: [], profiles: [], targets: [], flows: [], rules: [], calls: [], tickets: [], leads: [],
      tasks: [], sessions: [], actionRuns: [], analytics: {}, usage: [], providers: {},
    } });
    if (url.pathname === commercial + '/workspace') return route.fulfill({ json: { capabilities: { canAdmin: true, canWrite: true } } });
    if (url.pathname === commercial + '/setup') return route.fulfill({ json: { order: null } });
    if (url.pathname === commercial + '/numbers/search' && req.method() === 'POST') {
      if (delaySearch) await new Promise<void>(resolve => { releaseSearch = resolve; });
      const area = req.postDataJSON().areaCode || '910';
      return route.fulfill({ json: { numbers: [{
        phoneE164: '+1' + area + '555' + (refreshOffer ? '0102' : '0101'),
        numberType: 'local', capabilities: { voice: true }, cost: { monthlyAmount: refreshOffer ? 2 : 1, currency: 'USD' },
      }] } });
    }
    if (url.pathname === commercial + '/numbers/provision' && req.method() === 'POST') {
      purchases.push(req.postDataJSON()); refreshOffer = true;
      return route.fulfill({ status: 409, json: { code: 'CALLCOMMAND_NUMBER_INVENTORY_CHANGED', refreshSearch: true } });
    }
    throw Error('Unexpected test request ' + req.method() + ' ' + url.pathname);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await page.addScriptTag({ content: code.outputFiles[0].text });
  await page.getByText('Advanced setup, existing numbers, and custom routing', { exact: true }).click();
  const search = page.getByRole('button', { name: 'Search current inventory' });
  const area = page.getByLabel('Area code', { exact: true });
  const approval = page.getByRole('checkbox', { name: /I authorize this Twilio purchase/ });
  const first = page.getByRole('button', { name: 'Choose and provision +19105550101' });
  await area.fill('910'); await search.click(); await approval.check(); await expect(first).toBeEnabled();
  await area.fill('919');
  await expect(first).toHaveCount(0); await expect(approval).toHaveCount(0);
  await area.fill('910');
  delaySearch = true; await search.click();
  await expect(area).toBeDisabled();
  await expect(page.getByRole('button', { name: /Forward Existing/ })).toBeDisabled();
  await expect.poll(() => !!releaseSearch).toBe(true);
  delaySearch = false; releaseSearch?.();
  await approval.check();
  await page.getByRole('button', { name: /Forward Existing/ }).click();
  await expect(approval).toHaveCount(0);
  await page.getByRole('button', { name: /Get New Number/ }).click();
  await expect(first).toHaveCount(0);
  await search.click(); await approval.check(); await first.click();
  const replacement = page.getByRole('button', { name: 'Choose and provision +19105550102' });
  await expect(replacement).toBeVisible();
  await expect(replacement).toBeDisabled();
  await expect(approval).not.toBeChecked();
  expect(purchases).toHaveLength(1);
  expect(purchases[0]).toMatchObject({ phone: '+19105550101', areaCode: '910', confirmRecurringProviderCharge: true });
});
