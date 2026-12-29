import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

for(const mode of ['absent','saved','other','changed','wrong receipt then saved','wrong receipt then absent'] as const)test('390px vendor checks the exact proposed window after a lost acknowledgment ('+mode+')',async({context,page})=>{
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
 let reads=0;
 let releaseRead:(()=>void)|undefined;
 let stored:{id:string;proposalHash:string;receiptHash:string;recordedAt:string}|null=null;
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/desk')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main><script src="/script.js"></script></body></html>'});
  if(url.pathname==='/script.js')return route.fulfill({contentType:'application/javascript',body:app.outputFiles[0].text});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===path){
   reads++;
   if(mode==='saved'&&reads===2)await new Promise<void>(release=>{releaseRead=release;});
   if(mode==='changed'&&attempts>0)return route.fulfill({json:{current:{...current,proposalHash:'c'.repeat(64),revision:2},acknowledgment:null}});
   return route.fulfill({json:{current,acknowledgment:stored}});
  }
  if(req.method()==='PUT'&&url.pathname.startsWith(path+'/')){
   expect(req.postDataJSON()).toEqual({proposalHash,internalOnlyConfirmed:true});
   if(stale)return route.fulfill({status:409,json:{}});
   attempts++;
   const receipt={id:url.pathname.split('/').at(-1)!,proposalHash,receiptHash:'b'.repeat(64),recordedAt:'2027-02-11T09:00:00Z'};
   if(attempts===1){
    priorPath=url.pathname;
    if(mode==='saved'||mode==='other'||mode==='wrong receipt then saved')stored=mode==='other'?{...receipt,id:randomUUID()}:receipt;
    if(mode==='wrong receipt then saved')return route.fulfill({status:201,json:{...receipt,proposalHash:'d'.repeat(64)}});
    if(mode==='wrong receipt then absent')return route.fulfill({status:201,json:{...receipt,id:randomUUID()}});
    return route.abort('failed');
   }
   expect(url.pathname).toBe(priorPath);
   stored=receipt;
   return route.fulfill({status:201,json:receipt});
  }
  return route.fulfill({status:404});
 });
 await page.goto(origin+'/desk');
 const load=page.getByRole('button',{name:'Load proposed visit window'});
 const ack=page.getByRole('button',{name:'Acknowledge visit window'});
 const check=page.getByRole('checkbox',{name:/I acknowledge this exact/});
 await expect(ack).toHaveCount(0);
 await load.click();await check.check();
 if(mode==='saved'){
  await load.click();
  try{
   await expect.poll(()=>!!releaseRead).toBe(true);
   await expect(page.getByRole('status')).toContainText('Checking the current proposed window');
   await expect(page.getByText(/Version 1/)).toHaveCount(0);
   await expect(ack).toHaveCount(0);
  }finally{releaseRead?.();}
  await expect(check).toBeVisible();
  await expect(check).not.toBeChecked();
  await check.check();
 }
 await ack.click();
 await expect(page.getByRole('alert')).toContainText('The window changed');
 await expect(ack).toHaveCount(0);
 stale=false;
 await load.click();await check.check();await ack.click();
 if(mode==='absent'||mode==='wrong receipt then absent'){
  await expect(page.getByRole('alert')).toContainText('No acknowledgment was found for this exact request');
  await ack.click();
  await expect(page.getByRole('status')).toContainText('No visit was booked');
 }else if(mode==='saved'||mode==='wrong receipt then saved'){
  await expect(page.getByRole('status')).toContainText('Visit window acknowledgment saved. No visit was booked.');
  await expect(page.getByRole('alert')).toHaveCount(0);
 }else if(mode==='changed'){
  await expect(page.getByRole('alert')).toContainText('The window changed');
  await expect(page.getByText(/Version 1/)).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveCount(0);
 }else{
  await expect(page.getByRole('status')).toContainText('This exact window was acknowledged from another request. No visit was booked.');
  await expect(page.getByText(/Visit window acknowledgment saved/)).toHaveCount(0);
 }
 await expect(ack).toHaveCount(0);
 expect(reads).toBe(mode==='saved'?4:3);
 expect(attempts).toBe(mode==='absent'||mode==='wrong receipt then absent'?2:1);
 if(mode==='wrong receipt then saved'){
  await load.click();
  await expect(page.getByRole('status')).toContainText('Existing acknowledgment verified. No visit was booked.');
  expect(attempts).toBe(1);
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px vendor declines only the exact proposed window and recovers saved reply without repeating write',async({context,page})=>{
 const tenant=randomUUID(),job=randomUUID(),path='/api/modules/hoa-property-management/vendor-visit-proposals/'+job+'/vendor-window',origin='http://127.0.0.1:48172';
 const app=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import Desk from './PropertyVendorVisitAcknowledgment';createRoot(document.getElementById('root')).render(<Desk tenantId={${JSON.stringify(tenant)}} jobId={${JSON.stringify(job)}}/>);`},
  tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic'});
 await context.addInitScript(id=>localStorage.setItem('activeTenantId',id),tenant);
 await page.setViewportSize({width:390,height:844});
 const current={proposalHash:'a'.repeat(64),revision:3,zone:'UTC',localStart:'2027-02-12T09:00',localEnd:'2027-02-12T10:00'};
 let stored:Record<string,unknown>|null=null,writes=0,checks=0;
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/desk')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main><script src="/script.js"></script></body></html>'});
  if(url.pathname==='/script.js')return route.fulfill({contentType:'application/javascript',body:app.outputFiles[0].text});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname===path)return route.fulfill({json:{current:stored?null:current,acknowledgment:null}});
  if(req.method()==='PUT'&&url.pathname===path+'/decline'){
   writes++;const input=req.postDataJSON();expect(input).toEqual({proposalHash:current.proposalHash,revision:3,reason:'Cannot reach the site then.',requestId:expect.any(String),internalOnlyConfirmed:true});
   stored=input;return route.abort('failed');
  }
  if(req.method()==='POST'&&url.pathname===path+'/decline/recover'){
   checks++;expect(req.postDataJSON()).toEqual(stored);return route.fulfill({json:{...stored,jobId:job,vendorDeclined:true}});
  }
  return route.fulfill({status:404});
 });
 await page.goto(origin+'/desk');await page.getByRole('button',{name:'Load proposed visit window'}).click();
 await page.getByText('Cannot make this proposed window?').click();
 await page.getByLabel('Reason for unavailable window').fill('Cannot reach the site then.');
 await page.getByRole('checkbox',{name:/Decline this exact window only/}).check();
 await page.getByRole('button',{name:'Decline proposed window'}).click();
 await expect(page.getByRole('alert')).toContainText('Check the exact saved decline');
 await page.getByRole('button',{name:'Check saved window decline'}).click();
 await expect(page.getByRole('status')).toContainText('Your work assignment remains active');
 expect(writes).toBe(1);expect(checks).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
