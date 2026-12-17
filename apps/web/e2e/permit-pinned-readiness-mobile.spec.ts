import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const host='http://127.0.0.1:41987';
const tenant='synthetic-permit-pinned';
const path='/api/modules/permit-warranty/projects/job-a/inspections/inspection-a/internal-readiness';
const pin={id:'correction-a',version:2};
test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});

const readinessBundle=()=>build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConstructionInspectionReadiness} from './src/components/industry/ConstructionInspectionReadiness';
      localStorage.setItem('activeTenantId','${tenant}');
      createRoot(document.getElementById('root')).render(<ConstructionInspectionReadiness tenantId="${tenant}"
        projectId="job-a" inspectionId="inspection-a" canWrite target={${JSON.stringify(pin)}} />);
    `},
    bundle:true,write:false,outfile:'permit-pinned-readiness.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });

test('pinned reinspection withholds changed or foreign repair and never auto-signs',async({page})=>{
  const bundle=await readinessBundle();
  const requests:string[]=[];
  let mode:'exact'|'newer'|'other'|'forbidden'|'signed'|'withdrawn'='exact';
  const receipt={id:'signed-readiness',reviewedAt:'2026-12-12T02:30:00Z',note:'Synthetic review',proofReference:'SYN-EXACT-PROOF'};
  const withdrawal={id:'exact-withdrawal',originalReceiptId:receipt.id,withdrawnAt:'2026-12-12T03:12:00Z',reasonCode:'wrong_repair_reference'};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==host)return route.abort();
    if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main id="root"></main></body></html>'});
    if(url.pathname===path+'/'+receipt.id+'/withdraw'){
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      expect(req.method()).toBe('POST');
      expect(req.postDataJSON()).toEqual({requestId:expect.any(String),expectedSha256:'a'.repeat(64),reasonCode:'wrong_repair_reference'});
      expect(mode).toBe('signed');mode='withdrawn';
      requests.push('WITHDRAW');
      return route.fulfill({status:201,json:{withdrawal}});
    }
    expect(url.pathname).toBe(path);
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    requests.push(req.method());
    expect(req.method()).toBe('GET');
    if(mode==='forbidden')return route.fulfill({status:404,json:{error:'Inspection not found.'}});
    return route.fulfill({json:{state:'reviewable',sha256:'a'.repeat(64),failure:null,current:mode==='signed'?receipt:null,history:mode==='withdrawn'?[{...receipt,withdrawal}]:mode==='signed'?[receipt]:[],
      ...(mode==='withdrawn'?{withdrawal}:{}),
      proof:{reference:['exact','signed','withdrawn'].includes(mode)?'SYN-EXACT-PROOF':'SYN-WITHHOLD-PROOF',date:'2026-12-12',detail:'Synthetic'},
      assignment:{id:mode==='other'?'correction-b':pin.id,version:mode==='newer'?3:pin.version,instructions:'Synthetic repair'}}});
  });
  await page.goto(host+'/fixture');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const sign=page.getByRole('button',{name:'Sign exact internal review'});
  const reload=page.getByRole('button',{name:'Reload readiness'});
  await expect(sign).toBeVisible();
  await expect(page.getByText(/SYN-EXACT-PROOF/)).toBeVisible();
  for(const changed of ['newer','other'] as const){
    mode=changed;
    await Promise.all([page.waitForResponse(host+path),reload.click()]);
    await expect(page.getByRole('status')).toContainText('This exact correction changed or is no longer current. Nothing was signed.');
    await expect(sign).toHaveCount(0);
    await expect(page.getByText(/SYN-WITHHOLD-PROOF/)).toHaveCount(0);
  }
  mode='forbidden';
  await Promise.all([page.waitForResponse(host+path),reload.click()]);
  await expect(page.getByRole('alert')).toContainText('Inspection not found.');
  await expect(sign).toHaveCount(0);
  expect(requests).toEqual(['GET','GET','GET','GET']);
  mode='signed';
  await reload.click();
  await expect(page.getByText('An independent manager signed the current internal source.')).toBeVisible();
  await page.getByText('Review withdrawal of this signed readiness').click();
  const form=page.getByRole('form',{name:'Withdraw exact internal readiness'});
  await form.getByLabel('Withdrawal reason').selectOption('wrong_repair_reference');
  await form.getByRole('button',{name:'Withdraw internal readiness',exact:true}).click();
  await expect(page.getByText('Internal readiness withdrawn.',{exact:false})).toBeVisible();
  await expect(sign).toHaveCount(0);
  await page.getByText('Previous readiness reviews (1)').click();
  await expect(page.getByText(/Withdrawn · original review retained.*SYN-EXACT-PROOF/)).toBeVisible();
  expect(requests).toEqual(['GET','GET','GET','GET','GET','WITHDRAW','GET']);
});


for(const mode of ['exact','foreign','superseded','lost'] as const)test('Permit phone confirms only a current exact readiness signature ('+mode+')',async({page})=>{
  const bundle=await readinessBundle();
  const scope={projectId:'job-a',inspectionId:'inspection-a'};
  const sha256='a'.repeat(64);
  const proof={id:'proof-a',version:3,reference:'SYN-EXACT-PROOF',date:'2026-12-12',detail:'Synthetic'};
  const failure={id:'failure-a',version:1,reference:'SYN-FAILURE',date:'2026-12-11',detail:'Synthetic'};
  const receipt={id:'signed-readiness',...scope,sourceSha256:sha256,failureId:failure.id,
    assignmentId:pin.id,assignmentVersion:pin.version,proofId:proof.id,proofVersion:proof.version,proofReference:proof.reference,
    reviewedAt:'2026-12-12T02:30:00Z',note:'Reviewed exact work evidence.',failureScope:true,proofMatches:true,correctionAddressed:true};
  let posted=false;
  const requests:string[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==host)return route.abort();
    if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main id="root"></main></body></html>'});
    expect(url.pathname).toBe(path);
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    requests.push(req.method());
    if(req.method()==='POST'){
      expect(posted).toBe(false);
      posted=true;
      expect(req.postDataJSON()).toEqual({requestId:expect.any(String),expectedSha256:sha256,
        checks:{failureScope:true,proofMatches:true,correctionAddressed:true},note:receipt.note});
      if(mode==='lost')return route.abort('connectionreset');
      return route.fulfill({status:201,json:{receipt:mode==='foreign'?{...receipt,inspectionId:'inspection-b'}:receipt,replayed:false}});
    }
    const current=posted&&mode!=='superseded'&&mode!=='foreign'?receipt:null;
    return route.fulfill({json:{state:'reviewable',sha256:posted&&mode==='superseded'?'b'.repeat(64):sha256,
      failure,current,history:posted&&mode!=='foreign'?[receipt]:[],proof,
      assignment:{...pin,instructions:'Synthetic exact repair'}}});
  });
  await page.goto(host+'/fixture');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const sign=page.getByRole('button',{name:'Sign exact internal review'});
  await expect(sign).toBeVisible();
  for(const box of await page.getByRole('checkbox').all())await box.check();
  await page.getByLabel('Supervisor review note').fill(receipt.note);
  await sign.click();
  if(mode==='exact'){
    await expect(page.getByRole('status')).toContainText('Internal review recorded');
    await expect(sign).toHaveCount(0);
  }else{
    await expect(page.getByRole('alert')).toContainText('Your readiness signature was not confirmed');
    await expect(page.getByText(/Internal review recorded at/)).toHaveCount(0);
    if(mode==='lost'){
      await expect(page.getByText('An independent manager signed the current internal source.')).toBeVisible();
      await expect(sign).toHaveCount(0);
    }
    if(mode==='superseded')await expect(page.getByLabel('Supervisor review note')).toHaveValue('');
  }
  expect(requests).toEqual(['GET','POST','GET']);
});
