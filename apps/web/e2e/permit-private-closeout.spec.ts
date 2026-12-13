import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '..');
const require = createRequire(resolve(web, 'package.json'));
const { build } = require('esbuild') as typeof import('esbuild');

test('permit manager re-reviews changed evidence and downloads the unchanged earlier manifest', async ({ page }) => {
  const origin = 'http://127.0.0.1:41887';
  const tenant = 'closeout-test-tenant';
  const project = 'closeout-test-project';
  const api = '/api/modules/permit-warranty/projects/' + project + '/closeout-packets';
  const previousManifest = '{"packetSerial":1,"reference":"SYN-ORIGINAL-RECEIPT"}';
  const previousDigest = createHash('sha256').update(previousManifest).digest('hex');
  const previous = { id:'packet-one', digest:previousDigest, serial:1, attestedAt:'2026-12-09T12:00:00Z', previousDigest:null };
  const latest = { id:'packet-two', digest:'f'.repeat(64), serial:2, attestedAt:'2026-12-10T12:00:00Z', previousDigest };
  let reviewed = 0;
  let confirmed = 0;
  let conflict = true;
  let saved = false;
  const bundle = await build({
    stdin:{ resolveDir:web, loader:'tsx', contents:`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ConstructionPrivateCloseout } from './src/components/industry/ConstructionPrivateCloseout';
      localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<ConstructionPrivateCloseout tenantId={${JSON.stringify(tenant)}}
        projectId={${JSON.stringify(project)}} canAttest={true}/>);
    ` },
    alias:{ '@':resolve(web,'src'), react:dirname(require.resolve('react')), 'react-dom':dirname(require.resolve('react-dom')) },
    bundle:true, write:false, format:'iife', platform:'browser', jsx:'automatic',
    outfile:'closeout-fixture.js', nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const req = route.request();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'});
    if (!url.pathname.startsWith(api)) return route.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if (url.pathname === api + '/applicability') {
      return route.fulfill({json:{state:saved?'matches':'changed',projectChanged:false,changes:[],latest:saved?latest:previous}});
    }
    if (url.pathname === api + '/review') {
      reviewed++;
      return route.fulfill({json:{expectedVersion:1,sourceSha256:(conflict?'a':'b').repeat(64),
        expectedPreviousSha256:previous.digest,reconciliation:{state:'changed',projectChanged:false,changes:[
          {id:'ref-one',title:'Updated evidence',entryKind:'closeout',kind:'changed',beforeSha256:'a'.repeat(64),afterSha256:'b'.repeat(64)},
        ]},projectTitle:'Fictional permit closeout',entries:[{id:'ref-one',kind:'closeout',title:conflict?'Original handoff':'Revised handoff',rowVersion:reviewed}]}});
    }
    if (url.pathname === api && req.method() === 'POST') {
      const command = req.postDataJSON();
      expect(Object.keys(command).sort()).toEqual(['expectedPreviousSha256','expectedSourceSha256','expectedVersion','requestId']);
      expect(command.expectedVersion).toBe(1);
      expect(command.expectedPreviousSha256).toBe(previous.digest);
      expect(command.expectedSourceSha256).toBe((conflict?'a':'b').repeat(64));
      confirmed++;
      if (conflict) { conflict=false; return route.fulfill({status:409,json:{error:'Source changed. Review the current evidence again.'}}); }
      saved=true;
      return route.fulfill({status:201,json:{packet:latest,replayed:false}});
    }
    if (url.pathname === api + '/packet-one') {
      return route.fulfill({json:{packet:{...previous,manifest:previousManifest}}});
    }
    if (url.pathname === api) return route.fulfill({json:{packets:saved?[latest,previous]:[previous],nextBefore:null}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await expect(page.getByRole('heading',{name:'Private closeout packets'})).toBeVisible();
  await page.getByRole('button',{name:'Review current evidence'}).click();
  await expect(page.getByText('Original handoff',{exact:false})).toBeVisible();
  await expect(page.getByRole('region',{name:'Changes from prior attestation'})).toContainText('Changed: Updated evidence');
  await expect(page.getByRole('button',{name:'Attest reviewed version'})).toBeDisabled();
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Attest reviewed version'}).click();
  await expect(page.getByRole('alert')).toContainText('Source changed');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button',{name:'Review current evidence'}).click();
  await expect(page.getByText('Revised handoff',{exact:false})).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Attest reviewed version'}).click();
  await expect(page.getByRole('status')).toContainText('Attested version 2 is stored');
  expect(confirmed).toBe(2);
  await expect(page.getByRole('button',{name:'Download attested manifest v2'})).toBeVisible();
  await expect(page.getByText('Most recent stored packet matches the current internal records')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download attested manifest v1'}).click()]);
  expect(download.suggestedFilename()).toBe('attested-closeout-v1.json');
  expect(await readFile((await download.path())!,'utf8')).toBe(previousManifest);
});
