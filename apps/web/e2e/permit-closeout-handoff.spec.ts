import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('closeout handoff recovers an exact saved review without repeating a lost write and withholds stale evidence', async ({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionPrivateCloseout} from './src/components/industry/ConstructionPrivateCloseout';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionPrivateCloseout tenantId="lab-org" projectId="job-a" canAttest/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-closeout-handoff.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/closeout-packets',digest='a'.repeat(64),packet={id:'packet-a',digest,serial:1,attestedAt:'2027-01-05T10:00:00Z',previousDigest:null};let changed=false,mayReview=false,recorded=false,posts=0,readsAfterPost=0;
 const receipt={id:'safe-receipt-a',digest,version:1,reviewedAt:'2027-01-05T11:00:00Z'};
await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname===api)return r.fulfill({json:{packets:[packet],nextBefore:null}});if(u.pathname===api+'/applicability')return r.fulfill({json:{state:'matches',latest:packet,changes:[]}});if(u.pathname===api+'/packet-a/handoff'){
 if(r.request().method()==='POST'){
   expect(mayReview&&!changed&&!recorded).toBe(true);
   expect(r.request().postDataJSON()).toMatchObject({digest,confirmedInternalReview:true,requestId:expect.any(String)});
   posts++;recorded=true;return r.abort("connectionreset");
 }
 if(recorded)readsAfterPost++;expect(u.searchParams.get('digest')).toBe(digest);expect(r.request().headers()['x-tenant-id']).toBe('lab-org');return r.fulfill({json:{state:changed?'changed':'current',digest,version:1,attestedAt:packet.attestedAt,canRecordInternalReview:mayReview&&!changed&&!recorded,reviewReceipt:recorded&&!changed?receipt:null,summary:changed?null:{requirements:[{kind:'permit',count:1}],internalRecordCount:1,originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false}}});}return r.abort();});
await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});const open=page.getByRole('button',{name:'Check handoff v1'}),region=page.getByRole('region',{name:'Handoff check v1'});await open.click();await expect(region).toContainText('Permits: 1');await expect(region).toContainText('No original files');await expect(region.getByText('A different manager must record the independent review for this packet.')).toBeVisible();
await expect(region.getByRole('button',{name:'Record independent internal review'})).toHaveCount(0);
mayReview=true;await open.click();
await region.getByRole('checkbox').check();
await region.getByRole('button',{name:'Record independent internal review'}).click();
await expect(region).toContainText('Receipt safe-receipt-a');
await expect(page.getByRole('status')).toContainText('Saved independent review found. Nothing was delivered.');expect(posts).toBe(1);expect(readsAfterPost).toBe(1);
changed=true;await open.click();await expect(region).toContainText('The job evidence changed');await expect(region.getByText('Permits: 1')).toHaveCount(0);await expect(region.getByText('Receipt safe-receipt-a',{exact:false})).toHaveCount(0);
});


test('manager mobile closeout desk submits exact current packet reviews and retries the same original request',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionCloseoutReviewWork} from './src/components/industry/ConstructionCloseoutReviewWork';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionCloseoutReviewWork tenantId="lab-org" canWrite openJob={()=>{}}/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-closeout-work.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const origin='http://127.0.0.1:42018',api='/api/modules/permit-warranty/closeout-review-work',digest='a'.repeat(64);
 const row={projectId:'job-a',projectTitle:'Synthetic internal job',packetId:'packet-a',digest,version:2,attestedAt:'2027-01-05T10:00:00Z',summary:{requirements:[{kind:'permit',count:1}],internalRecordCount:1,originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false}};
 let original:unknown,posts=0;
 await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname!==api)return r.abort();
  if(r.request().method()==='GET')return r.fulfill({headers:{'cache-control':'private, no-store'},json:{work:[row],withheld:0,truncated:false}});
  const payload=r.request().postDataJSON();posts++;
  expect(payload).toMatchObject({confirmedInternalReview:true,items:[{projectId:'job-a',packetId:'packet-a',digest,requestId:expect.any(String)}]});
  if(posts===1){original=payload;return r.abort('connectionreset');}
  expect(payload).toEqual(original);return r.fulfill({headers:{'cache-control':'private, no-store'},json:{results:[{...payload.items[0],receipt:{id:'safe-receipt',digest,version:2}}],replayed:true}});
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByRole('button',{name:'Load independent closeout review work'}).click();
 await page.getByRole('checkbox',{name:'Synthetic internal job / packet v2'}).check();
 await page.getByRole('button',{name:'Review exact current closeout packets'}).click();
 await page.getByRole('checkbox',{name:'I independently reviewed each exact current internal handoff.'}).check();
 const submit=page.getByRole('button',{name:'Record or recover exact independent closeout reviews'});
 await submit.click();await expect(page.getByRole('alert')).toBeVisible();await submit.click();
 await expect(page.getByRole('status')).toContainText('Confirmed 1 independent native handoff reviews');expect(posts).toBe(2);
});
