import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

test('390px vendor acknowledges only the exact proposed window and retains the retry key',async({context,page})=>{
 const tenant=randomUUID(),job=randomUUID(),path='/api/modules/hoa-property-management/vendor-visit-proposals/'+job+'/vendor-window';
 const origin='http://127.0.0.1:48172';
 const app=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'), loader:'tsx',
  contents:`import {createRoot} from 'react-dom/client';
  import Desk from './PropertyVendorVisitAcknowledgment';
  createRoot(document.getElementById('root')).render(<Desk tenantId={${JSON.stringify(tenant)}} jobId={${JSON.stringify(job)}}/>);`},
  tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),
  define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic'});
 await context.addInitScript(id=>localStorage.setItem('activeTenantId',id),tenant);
 await page.setViewportSize({width:390,height:844});
 const proposalHash='a'.repeat(64);
 const current={proposalHash,revision:1,zone:'UTC',localStart:'2027-02-12T09:00',localEnd:'2027-02-12T10:00'};
 let stale=true;
 let attempts=0;
 let priorPath='';
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/desk')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main><script src="/script.js"></script></body></html>'});
  if(url.pathname==='/script.js')return route.fulfill({contentType:'application/javascript',body:app.outputFiles[0].text});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===path)return route.fulfill({json:{current,acknowledgment:null}});
  if(req.method()==='PUT'&&url.pathname.startsWith(path+'/')){
   expect(req.postDataJSON()).toEqual({proposalHash,internalOnlyConfirmed:true});
   if(stale)return route.fulfill({status:409,json:{}});
   attempts++;
   if(attempts===1){priorPath=url.pathname;return route.abort('failed');}
   expect(url.pathname).toBe(priorPath);
   return route.fulfill({status:201,json:{proposalHash,receiptHash:'b'.repeat(64),recordedAt:'2027-02-11T09:00:00Z'}});
  }
  return route.fulfill({status:404});
 });
 await page.goto(origin+'/desk');
 const load=page.getByRole('button',{name:'Load proposed visit window'});
 const ack=page.getByRole('button',{name:'Acknowledge visit window'});
 const check=page.getByRole('checkbox',{name:/I acknowledge this exact/});
 await expect(ack).toHaveCount(0);
 await load.click();await check.check();await ack.click();
 await expect(page.getByRole('alert')).toContainText('The window changed');
 await expect(ack).toHaveCount(0);
 stale=false;
 await load.click();await check.check();await ack.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm the window');
 await ack.click();
 await expect(page.getByRole('status')).toContainText('No visit was booked');
 await expect(ack).toHaveCount(0);
 expect(attempts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
