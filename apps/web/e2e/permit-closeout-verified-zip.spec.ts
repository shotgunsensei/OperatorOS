import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('manager downloads only the verified complete internal ZIP on phone and desktop',async({page})=>{
  const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionPrivateCloseout} from './src/components/industry/ConstructionPrivateCloseout';localStorage.setItem('activeTenantId','fixture-tenant');createRoot(document.querySelector('main')).render(<ConstructionPrivateCloseout tenantId="fixture-tenant" projectId="job-a" canAttest/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'closeout-zip.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const origin='http://127.0.0.1:42642',base='/api/modules/permit-warranty/projects/job-a/closeout-packets',digest='a'.repeat(64),packet={id:'packet-a',digest,serial:1,attestedAt:'2026-12-27T10:00:00Z',previousDigest:null};
  const receipt={id:'review-a',digest,version:1,reviewedAt:packet.attestedAt};
  const bytes=Buffer.alloc(40);bytes.writeUInt32LE(0x04034b50);const sha=createHash('sha256').update(bytes).digest('hex');
  let mode:'missing'|'bad-hash'|'ok'='missing',requests=0,available=true,current=true,reviewed=true,downloads=0;
  page.on('download',()=>downloads++);
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
    if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(u.pathname===base)return r.fulfill({json:{packets:[packet],nextBefore:null}});
    if(u.pathname===base+'/applicability')return r.fulfill({json:{state:'matches',latest:packet,changes:[]}});
    if(u.pathname===base+'/packet-a/handoff')return r.fulfill({json:{state:current?'current':'changed',digest,version:1,attestedAt:packet.attestedAt,privateBundleAvailable:available,reviewReceipt:reviewed&&current?receipt:null,summary:current?{requirements:[{kind:'permit',count:1}],internalRecordCount:1,originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false}:null}});
    if(u.pathname===base+'/packet-a/zip'){
      requests++;expect(u.searchParams.get('digest')).toBe(digest);expect(r.request().headers()['x-tenant-id']).toBe('fixture-tenant');
      if(mode==='missing')return r.fulfill({status:409,json:{error:'A required correction file is unavailable. No ZIP was generated.'}});
      return r.fulfill({status:200,contentType:'application/zip',headers:{'content-length':String(bytes.length),'x-closeout-packet-digest':digest,'x-closeout-zip-sha256':mode==='bad-hash'?'0'.repeat(64):sha},body:bytes});
    }
    return r.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  const check=page.getByRole('button',{name:'Check handoff v1'}),zip=page.getByRole('button',{name:'Download verified internal ZIP v1'});
  await check.click();await expect(zip).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await zip.click();await expect(page.getByRole('alert')).toContainText('No ZIP was generated');expect(downloads).toBe(0);
  mode='bad-hash';await zip.click();await expect(page.getByRole('alert')).toContainText('did not match its fingerprint');expect(downloads).toBe(0);
  mode='ok';const pending=page.waitForEvent('download');await zip.click();const saved=await pending;expect(saved.suggestedFilename()).toBe('internal-closeout-v1.zip');await expect(page.getByRole('status')).toContainText('Verified internal ZIP downloaded');
  await expect.poll(()=>downloads).toBe(1);expect(requests).toBe(3);
  await page.setViewportSize({width:1280,height:900});reviewed=false;await check.click();await expect(zip).toHaveCount(0);
  reviewed=true;available=false;await check.click();await expect(zip).toHaveCount(0);
  available=true;current=false;await check.click();await expect(zip).toHaveCount(0);
});

test('390px reviewed internal PDF requires exact current independent receipt and matching bytes',async({page})=>{
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionPrivateCloseout} from './src/components/industry/ConstructionPrivateCloseout';localStorage.setItem('activeTenantId','fixture-tenant');createRoot(document.querySelector('main')).render(<ConstructionPrivateCloseout tenantId="fixture-tenant" projectId="job-a" canAttest/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'closeout-pdf.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const origin='http://127.0.0.1:42642',base='/api/modules/permit-warranty/projects/job-a/closeout-packets',digest='a'.repeat(64),packet={id:'packet-a',digest,serial:1,attestedAt:'2026-12-27T10:00:00Z',previousDigest:null};
 const receipt={id:'review-a',digest,version:1,reviewedAt:packet.attestedAt},bytes=Buffer.from('%PDF-1.4\n'+'% synthetic verified internal reference index\n'.repeat(5)+'%%EOF\n'),sha=createHash('sha256').update(bytes).digest('hex');
 let reviewed=false,current=true,mode='bad-hash',writes=0,downloads=0;page.on('download',()=>downloads++);
 await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});if(u.pathname===base)return r.fulfill({json:{packets:[packet],nextBefore:null}});if(u.pathname===base+'/applicability')return r.fulfill({json:{state:'matches',latest:packet,changes:[]}});if(u.pathname===base+'/packet-a/handoff')return r.fulfill({json:{state:current?'current':'changed',digest,version:1,attestedAt:packet.attestedAt,reviewReceipt:reviewed&&current?receipt:null,summary:current?{requirements:[{kind:'permit',count:1}],internalRecordCount:1,originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false}:null}});
  if(u.pathname===base+'/packet-a/reviewed-pdf'){writes++;expect(r.request().headers()['x-tenant-id']).toBe('fixture-tenant');expect(u.searchParams.get('digest')).toBe(digest);expect(u.searchParams.get('receiptId')).toBe(receipt.id);return r.fulfill({contentType:'application/pdf',headers:{'cache-control':'private, no-store','content-length':String(bytes.length),'x-closeout-packet-digest':digest,'x-closeout-review-receipt':mode==='wrong-receipt'?'other':receipt.id,'x-closeout-pdf-sha256':mode==='bad-hash'?'0'.repeat(64):sha},body:bytes});}return r.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});const check=page.getByRole('button',{name:'Check handoff v1'}),pdf=page.getByRole('button',{name:'Download reviewed internal PDF v1'});await check.click();await expect(pdf).toHaveCount(0);
 reviewed=true;await check.click();await expect(pdf).toBeVisible();await pdf.click();await expect(page.getByRole('alert')).toContainText('did not match its fingerprint');expect(downloads).toBe(0);
 mode='wrong-receipt';await pdf.click();await expect(page.getByRole('alert')).toContainText('could not be verified');expect(downloads).toBe(0);mode='ok';const pending=page.waitForEvent('download');await pdf.click();const downloaded=await pending;expect(downloaded.suggestedFilename()).toBe('reviewed-internal-closeout-v1.pdf');await expect(page.getByRole('status')).toContainText('Verified reviewed internal PDF downloaded');expect(writes).toBe(3);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 current=false;await check.click();await expect(pdf).toHaveCount(0);
});
