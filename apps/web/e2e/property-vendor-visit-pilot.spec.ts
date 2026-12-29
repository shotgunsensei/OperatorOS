import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48003';
const planId=randomUUID();
const root='/api/modules/hoa-property-management';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorOfferDesk from './PropertyVendorOfferDesk';
      createRoot(document.getElementById('root')!).render(<PropertyVendorOfferDesk tenantId={${JSON.stringify(tenantId)}} mode="manager"/>);`,
    loader:'tsx',
  },tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
  const javascript=app.outputFiles.find(file=>file.path.endsWith('.js'));
  const stylesheet=app.outputFiles.find(file=>file.path.endsWith('.css'));
  if(!javascript)throw new Error('Portal browser fixture bundle missing');
  await context.addInitScript(value=>{localStorage.setItem('activeTenantId',value);},tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/vendor-offers/management')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}



test('selected 390px offer shows true prerequisites, records hold, and proposes without booking',async({context,page})=>checkProposal(context,page,null));
test('390px manager withholds success for a different proposed visit receipt',async({context,page})=>checkProposal(context,page,'window'));
test('390px manager withholds success for a different appointment source',async({context,page})=>checkProposal(context,page,'source'));
test('390px manager withholds success for a different proposal request',async({context,page})=>checkProposal(context,page,'request'));
async function checkProposal(context:BrowserContext,page:Page,mismatch:'window'|'source'|'request'|null){
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),offerHash='a'.repeat(64),holdHash='b'.repeat(64),zoneHash='c'.repeat(64);
 const hold={holdHash},zone={zone:'UTC',zoneHash};
 let holding=false,exposeProposal=false,proposalWrites=0;
 let proposal:Record<string,unknown>|null=null;
 await installBundle(context,({path,method,body})=>{
  if(path==='/vendor-offers/management')return {status:200,body:{jobs:[{id:planId,offerStatus:'acknowledged',state:'dispatched'}],vendors:[]}};
  if(path==='/vendor-offers/management/'+planId)return {status:200,body:{id:planId,vendorId:null,instructions:'Inspect shared exterior latch.',history:[],canReassign:false,revision:1,declineHash:null}};
  if(path==='/vendor-visit-handoff/'+planId&&method==='GET')return {status:200,body:{acceptedOffer:{unitId,offerHash,hold:holding?hold:null,unitZone:zone}}};
  if(path==='/vendor-visit-handoff/'+planId+'/hold'&&method==='PUT'){
   expect(body).toEqual({offerHash,internalHoldConfirmed:true});holding=true;return {status:201,body:hold};
  }
  if(path==='/vendor-visit-proposals/'+planId&&method==='GET'){
   exposeProposal=holding;
   return {status:200,body:{source:holding?{offerHash,holdHash,...zone}:null,current:proposal,history:proposal?[proposal]:[],priorHash:proposal?.proposalHash??null}};
  }
  if(path.startsWith('/vendor-visit-proposals/'+planId+'/proposals/')&&method==='PUT'){
   expect(exposeProposal).toBe(true);
   expect(body).toMatchObject({offerHash,holdHash,zoneHash,internalOnlyConfirmed:true});
   proposal={...(body as Record<string,unknown>),id:path.split('/').at(-1),zone:'UTC',revision:1,internalProposalOnly:true,proposalHash:'d'.repeat(64)};
   proposalWrites++;
   return {status:201,body:mismatch==='window'?{...proposal,localEnd:'2027-01-04T11:00'}:
     mismatch==='source'?{...proposal,zoneHash:'e'.repeat(64)}:
     mismatch==='request'?{...proposal,id:randomUUID()}:proposal};
  }
  return {status:404};
 });
 await openFixture(page);
 await expect(page.getByRole('heading',{name:'Internal vendor visit planning'})).toHaveCount(0);
 await page.getByRole('combobox',{name:'Open offer routing record'}).selectOption(planId);
 await expect(page.getByText(/Scheduling hold missing/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record proposed window'})).toHaveCount(0);
 await page.getByRole('button',{name:'Record internal scheduling hold'}).click();
 await expect(page.getByText(/Scheduling hold recorded/)).toBeVisible();
 await page.getByLabel('Local start').fill('2027-01-04T09:00');
 await page.getByLabel('Local end').fill('2027-01-04T10:00');
 await page.getByRole('checkbox',{name:'Record this as an internal proposal only.'}).check();
 await page.getByRole('button',{name:'Record proposed window'}).click();
 const success=page.getByText('Internal proposal version 1 saved. No visit was booked.');
 if(mismatch){
  await expect(page.getByRole('alert')).toHaveText('The reply did not confirm this exact window. Refresh the source before retrying. No visit was booked.',{timeout:1500});
  await expect(success).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Record proposed window'})).toBeDisabled();
  await page.getByRole('button',{name:'Refresh appointment source'}).click();
  await expect(page.getByText('Current internal proposal: 2027-01-04T09:00 to 2027-01-04T10:00 (UTC).')).toBeVisible();
 }else await expect(success).toBeVisible();
 expect(proposalWrites).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}


test('390px manager resolves overlapping internal vendor window before saving a separate appointment proposal',async({context,page})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),offerHash='a'.repeat(64),holdHash='b'.repeat(64),zoneHash='c'.repeat(64),zone='UTC';
 const window={startAt:'2027-01-04T09:00:00.000Z',endAt:'2027-01-04T10:00:00.000Z',localStart:'2027-01-04T09:00',localEnd:'2027-01-04T10:00',zone};
 let saved:Record<string,unknown>|null=null,writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/vendor-offers/management')return {status:200,body:{jobs:[{id:planId,offerStatus:'acknowledged',state:'dispatched'}],vendors:[]}};
  if(path==='/vendor-offers/management/'+planId)return {status:200,body:{id:planId,vendorId:null,instructions:'Inspect exterior latch.',history:[],canReassign:false,revision:1,declineHash:null}};
  if(path==='/vendor-visit-handoff/'+planId)return {status:200,body:{acceptedOffer:{unitId,offerHash,hold:{holdHash},unitZone:{zone,zoneHash}}}};
  if(path==='/vendor-visit-proposals/'+planId&&method==='GET')return {status:200,body:{source:{offerHash,holdHash,zoneHash,zone},busyWindows:[window],history:saved?[saved]:[],current:saved,priorHash:saved?.proposalHash??null}};
  if(path.startsWith('/vendor-visit-proposals/'+planId+'/proposals/')&&method==='PUT'){
   writes++;const fields=body as Record<string,unknown>;
   if(fields.localStart===window.localStart)return {status:409,body:{code:'HOA_VISIT_WINDOW_OVERLAP'}};
   saved={...fields,id:path.split('/').at(-1),zone,revision:1,internalProposalOnly:true,proposalHash:'d'.repeat(64)};return {status:201,body:saved};
  }return {status:404};
 });
 await openFixture(page);await page.getByRole('combobox',{name:'Open offer routing record'}).selectOption(planId);
 await expect(page.getByRole('heading',{name:'Other internal windows for this vendor'})).toBeVisible();
 await page.getByLabel('Local start').fill(window.localStart);await page.getByLabel('Local end').fill(window.localEnd);
 await page.getByRole('checkbox',{name:'Record this as an internal proposal only.'}).check();await page.getByRole('button',{name:'Record proposed window'}).click();
 await expect(page.getByText(/This overlaps another current internal window/)).toBeVisible();
 await page.getByLabel('Local start').fill(window.localEnd);await page.getByLabel('Local end').fill('2027-01-04T11:00');
 await page.getByRole('button',{name:'Record proposed window'}).click();
 await expect(page.getByText('Internal proposal version 1 saved. No visit was booked.')).toBeVisible();expect(writes).toBe(2);
});
test('390px manager withdraws the exact internal vendor window and checks saved cancellation without repeat',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const job=randomUUID(),path=root+'/vendor-visit-proposals/'+job,receipt={id:randomUUID(),revision:1,zone:'UTC',localStart:'2027-01-04T12:00',localEnd:'2027-01-04T13:00',proposalHash:'a'.repeat(64)};
 const source={offerHash:'b'.repeat(64),holdHash:'c'.repeat(64),zoneHash:'d'.repeat(64),zone:'UTC'};
 let command:any=null,writes=0,checks=0,cancelled=false;
 const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`import {createRoot} from'react-dom/client';import Desk from './PropertyVendorVisitProposal';localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});createRoot(document.getElementById('root')!).render(<Desk tenantId=${JSON.stringify(tenantId)} jobId=${JSON.stringify(job)}/>);`},tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
 const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!;
 await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/cancel')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/cancel.js"></script>'});if(url.pathname==='/cancel.js')return route.fulfill({contentType:'application/javascript',body:js.text});if(!url.pathname.startsWith(path))return route.fulfill({status:404});expect(req.headers()['x-tenant-id']).toBe(tenantId);
 if(url.pathname===path&&req.method()==='GET')return route.fulfill({headers:{'cache-control':'no-store'},json:{source,current:cancelled?null:receipt,priorHash:receipt.proposalHash,history:[receipt],acknowledgment:cancelled?null:{proposalHash:receipt.proposalHash,receiptHash:'e'.repeat(64),recordedAt:'2026-12-30'},cancellationHistory:cancelled?[{proposalHash:receipt.proposalHash,revision:1,reason:command.reason}]:[]}});
 if(url.pathname===path+'/cancel'&&req.method()==='PUT'){writes++;command=req.postDataJSON();expect(command).toMatchObject({proposalHash:receipt.proposalHash,revision:1,reason:'Internal scheduling need changed.',internalOnlyConfirmed:true});cancelled=true;return route.abort();}
 if(url.pathname===path+'/cancel/recover'&&req.method()==='POST'){checks++;expect(req.postDataJSON()).toEqual(command);return route.fulfill({headers:{'cache-control':'no-store'},json:{jobId:job,requestId:command.requestId,proposalHash:command.proposalHash,revision:command.revision,reason:command.reason,actorId:randomUUID()}});}return route.fulfill({status:404});});
 await page.goto(origin+'/cancel');const form=page.getByRole('form',{name:'Withdraw current internal vendor window'});await form.getByLabel('Internal withdrawal reason').fill('Internal scheduling need changed.');await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Withdraw internal vendor window'}).click();await page.getByRole('button',{name:'Check saved internal withdrawal'}).click();await expect(page.getByText('Exact internal window withdrawn. No visit was booked or external notice sent.')).toBeVisible();await expect(page.getByText('Current internal proposal:',{exact:false})).toHaveCount(0);expect(writes).toBe(1);expect(checks).toBe(1);
});
