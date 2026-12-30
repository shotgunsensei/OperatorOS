import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px requester recalls exact prepared request and downloads only redacted recall receipt',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42093',tenant='synthetic-prepared-recall';
  const root='/api/modules/hoa-property-management/policy-records',at='2026-12-28T14:00:00.000Z';
  const doc={id:'document-1',title:'Fixture records',revision:2,digest:'a'.repeat(64),sourceRef:'PRIVATE-REFERENCE',note:'Private source description'};
  const row={id:'request-1',documentId:doc.id,requestedRevision:2,requestedDigest:doc.digest,purpose:'Private purpose',state:'closed',version:3};
  const closed={id:'closed-event-1',state:'closed',note:'Prepared internally',responseRef:'PRIVATE-PREPARED-REFERENCE',occurredAt:at};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyPolicyRecords';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'recall.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let recalled=false,eventId='',writes=0,privateEvidenceChecks=0;
  const privateEvidence='/api/modules/hoa-property-management/private-evidence';
  const receipt=()=>({schemaVersion:1,state:'internal-preparation-recalled',requestId:row.id,requestVersion:4,
    documentId:doc.id,documentRevision:2,documentDigest:doc.digest,closedEventId:closed.id,closedAt:at,recallEventId:eventId,recalledAt:at});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    // The independent private evidence pilot is not mounted in this fixture.
    // Allow only its capability probe, never its listing, upload or download.
    if(url.pathname===privateEvidence+'/access'){
      expect(req.method()).toBe('GET');expect(url.search).toBe('');expect(req.postData()).toBeNull();
      privateEvidenceChecks++;return route.fulfill({status:404,headers:{'Cache-Control':'private, no-store'},json:{error:'Not found'}});
    }
    if(url.pathname.startsWith(privateEvidence+'/'))throw Error('Private evidence is disabled; unexpected '+req.method()+' '+url.pathname);
    const current=recalled?{...row,state:'withdrawn',version:4}:row;
    if(url.pathname===root)return route.fulfill({json:{documents:[doc],requests:[current],officers:[]}});
    if(url.pathname===root+'/requests/'+row.id)return route.fulfill({json:{request:current,document:doc,events:[closed,...(recalled?[{id:eventId,state:'withdrawn',note:'Recall reason',responseRef:null,occurredAt:at}]:[])],
      canStart:false,canClose:false,canWithdraw:false,...(recalled?{canDownloadRecallReceipt:true}:{canRecallPrepared:true})}});
    if(url.pathname.startsWith(root+'/requests/'+row.id+'/recalls/')&&req.method()==='PUT'){
      writes++;eventId=url.pathname.split('/').at(-1)!;
      expect(req.postDataJSON()).toEqual({expectedVersion:3,documentDigest:doc.digest,closedEventId:closed.id,reason:'Withdraw obsolete prepared request.',recallConfirmed:true});
      recalled=true;return route.fulfill({json:receipt()});
    }
    if(url.pathname===root+'/requests/'+row.id+'/recall-receipt'){expect(url.searchParams.get('expectedVersion')).toBe('4');return route.fulfill({json:{...receipt(),privateNote:'DO NOT EXPORT'}});}
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByLabel('Open my internal request').selectOption(row.id);
  await expect.poll(()=>privateEvidenceChecks).toBeGreaterThan(0);
  await expect(page.getByRole('heading',{name:'Private document copy',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Scan and store private file'})).toHaveCount(0);
  await page.getByLabel('Recall reason').fill('Withdraw obsolete prepared request.');
  await page.getByLabel('I authorize recall of this exact internally prepared request, not an external document.').check();
  await page.getByRole('button',{name:'Recall prepared request'}).click();
  await expect(page.getByText(/Prepared request recalled/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Download redacted preparation receipt'})).toHaveCount(0);
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download redacted recall receipt'}).click();
  const download=await downloadPromise;expect(download.suggestedFilename()).toBe('hoa-internal-preparation-recall.json');
  const stream=await download.createReadStream();const chunks=[];if(stream)for await(const part of stream)chunks.push(Buffer.from(part));
  const json=JSON.parse(Buffer.concat(chunks).toString());expect(json).toEqual(receipt());expect(JSON.stringify(json)).not.toContain('DO NOT EXPORT');
  await expect(page.getByRole('heading',{name:'Private document copy',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Scan and store private file'})).toHaveCount(0);
  expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
