import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

test('private care on a phone separates opening, choosing, consent and revocation', async ({ page }) => {
  const web = resolve(import.meta.dirname, '..');
  const origin = 'http://127.0.0.1:42105';
  const tenantId = '12345678-1000-4000-8000-111111111111';
  const caseId = '11111111-1000-4000-8000-111111111111';
  const rosterId = '22222222-1000-4000-8000-111111111111';
  const recipientId = '33333333-1000-4000-8000-111111111111';
  const assignmentId = '44444444-1000-4000-8000-111111111111';
  const endpoint = '/api/modules/church-ops/industry-operations/private-care';
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const fixture = await build({
    stdin: { resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ChurchPrivateCarePilot} from './src/components/industry/ChurchPrivateCarePilot';
      const scope={tenantId:${JSON.stringify(tenantId)},sessionIdentity:'church-pilot-fixture'};
      createRoot(document.getElementById('root')).render(<ChurchPrivateCarePilot scope={scope} currentScope={()=>scope}/>);
    ` },
    bundle: true, write: false, outfile: 'care-fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' }, nodePaths: [resolve(web, 'node_modules')],
  });
  const mutations: { path: string; data: Record<string, unknown> }[] = [];
  let shareState = 'not-shared';
  let lostShare = false;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({
      contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><main id="root"></main>',
    });
    expect(req.headers()['x-tenant-id']).toBe(tenantId);
    expect(url.search).toBe('');
    const prefix = endpoint + '/' + caseId;
    if (req.method() === 'POST') {
      const data = req.postDataJSON();
      mutations.push({ path: url.pathname, data });
      expect(data.confirmed).toBe(true);
      if (url.pathname === endpoint) return route.fulfill({
        status: 201, json: { receipt: { requestId: data.requestId, caseId, retentionUntil: expiresAt } },
      });
      if (url.pathname === prefix + '/recipient') {
        expect(data).toMatchObject({ caseVersion: 1, rosterId, expectedAssigneeId: recipientId });
        return route.fulfill({ status: 201, json: { receipt: { requestId: data.requestId, recipientId, assignmentId, assignmentVersion: 1 } } });
      }
      expect(url.pathname).toBe(prefix + '/consent');
      expect(data).toMatchObject({ caseVersion: 1, assignmentId, assignmentVersion: 1, expectedAssigneeId: recipientId });
      if (data.action === 'grant') {
        shareState = 'shared';
        if (!lostShare) { lostShare = true; return route.abort('connectionreset'); }
        expect(data).toEqual(mutations[2].data);
      } else {
        expect(data.action).toBe('revoke');
        shareState = 'revoked';
      }
      return route.fulfill({ json: { receipt: { requestId: data.requestId, action: data.action } } });
    }
    if (url.pathname === prefix + '/recipients') return route.fulfill({
      json: { recipients: [{ rosterId, recipientId, caseVersion: 1, displayName: 'Casey Care', availableUntil: expiresAt }] },
    });
    expect(url.pathname).toBe(prefix + '/consent');
    return route.fulfill({ json: { preview: {
      caseVersion: 1, assignmentId, assignmentVersion: 1, expectedAssigneeId: recipientId,
      recipientDisplayName: 'Casey Care', expiresAt, state: shareState,
    } } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await page.addScriptTag({ content: fixture.outputFiles[0].text });
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const status = page.getByRole('status');
  await btn('Start private request').click();
  expect(mutations).toHaveLength(0);
  await btn('Confirm opening privately').click();
  await expect(status).toHaveText('Private request opened. No one else has access.');
  await btn('Find an opted-in recipient').click();
  await page.getByRole('radio', { name: 'Casey Care' }).check();
  expect(mutations).toHaveLength(1);
  await btn('Select without sharing').click();
  await expect(page.getByText('Not shared', { exact: true })).toBeVisible();
  await btn('Review sharing').click();
  expect(mutations).toHaveLength(2);
  await btn('Confirm sharing').click();
  await expect(status).toContainText('Could not confirm');
  await expect(page.getByText('Shared with this person only', { exact: true })).toHaveCount(0);
  await btn('Retry same request').click();
  await expect(page.getByText('Shared with this person only', { exact: true })).toBeVisible();
  await btn('Review revocation').click();
  expect(mutations).toHaveLength(4);
  await btn('Confirm revoke').click();
  await expect(status).toHaveText('Sharing revoked.');
  expect(mutations).toHaveLength(5);
  expect(await page.evaluate(() => ({
    local: localStorage.length, session: sessionStorage.length, url: location.search,
    fits: document.documentElement.scrollWidth <= innerWidth,
  }))).toEqual({ local: 0, session: 0, url: '', fits: true });
});
