import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48025';
const planId=randomUUID(),workId=randomUUID();
const root='/api/modules/hoa-property-management/operations-blockers/'+planId+'/orders/'+workId;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyOperationsBlockerDesk from './PropertyOperationsBlockerDesk';
      createRoot(document.getElementById('root')!).render(<PropertyOperationsBlockerDesk tenantId={${JSON.stringify(tenantId)}} unitId={${JSON.stringify(planId)}} workId={${JSON.stringify(workId)}}/>);`,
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


test('390px exact blocker can be cleared only from an independent review view',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let source:Record<string,unknown>|null=null,reviewer=false,files=0,clears=0;
 const filePaths:string[]=[];
 await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET'){
   const visible=files===1&&!reviewer&&source?{...source,id:'unrelated-blocker'}:source;
   return{status:200,body:{workVersion:1,sourceDigest:'a'.repeat(64),canRecord:!visible,
     current:visible,canClear:Boolean(reviewer&&visible&&!visible.clearanceHash),history:visible?[visible]:[],more:false}};
  }
  if(path.startsWith('/events/')&&method==='PUT'&&!path.endsWith('/clear')){
   expect(reviewer).toBe(false);
   expect(body).toEqual({expectedVersion:1,sourceDigest:'a'.repeat(64),kind:'site-readiness',exactWorkBlockerConfirmed:true});
   files++;filePaths.push(path);
   source={id:path.split('/').at(-1),workVersion:1,sourceDigest:'a'.repeat(64),kind:'site-readiness',receiptHash:'b'.repeat(64),clearanceHash:null};
   return{status:201,body:source};
  }
  if(path==='/events/'+source?.id+'/clear'&&method==='PUT'){
   expect(reviewer).toBe(true);
   expect(body).toEqual({receiptHash:'b'.repeat(64),independentEvidenceConfirmed:true});
   source={...source,clearanceHash:'c'.repeat(64)};
   return{status:200,body:++clears===1?{...source,clearanceHash:'d'.repeat(64)}:source};
  }
  return{status:404};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('combobox',{name:'Blocker to track'}).selectOption('site-readiness');
 await page.getByRole('checkbox',{name:/verified this blocker/}).check();
 const file=page.getByRole('button',{name:'Record exact work order blocker'});
 await file.click();
 await expect(page.getByRole('alert')).toContainText('Could not verify the exact blocker receipt.',{timeout:3500});
 await expect(page.getByRole('status')).toHaveCount(0);
 expect(files).toBe(1);
 await file.click();
 await expect(page.getByText(/Awaiting independent clearance/)).toBeVisible();
 expect(filePaths[1]).toBe(filePaths[0]);
 await expect(page.getByRole('button',{name:'Record independent blocker clearance'})).toHaveCount(0);
 reviewer=true;await page.reload();
 await page.getByRole('checkbox',{name:/independently verified/}).check();
 const clear=page.getByRole('button',{name:'Record independent blocker clearance'});
 await clear.click();
 await expect(page.getByRole('alert')).toContainText('Could not verify the exact blocker receipt.');
 await expect(page.getByRole('status')).toHaveCount(0);
 expect(clears).toBe(1);
 await clear.click();
 await expect(page.getByRole('status')).toHaveText('Independent clearance recorded. The work order did not change.');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for(const mode of ['exact','duplicate','wrong-version'] as const)test('390px checks '+mode+' work blocker evidence after a lost filing reply',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let retained:Record<string,unknown>|null=null,reads=0,writes=0;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET'){
   reads++;
   const history=!retained?[]:mode==='duplicate'?[retained,retained]:mode==='wrong-version'?[{...retained,workVersion:4}]:[retained];
   return{status:200,body:{workVersion:3,sourceDigest:'a'.repeat(64),canRecord:!retained,current:retained,
    canClear:false,history,more:false}};
  }
  if(path.startsWith('/events/')&&method==='PUT'){
   expect(body).toEqual({expectedVersion:3,sourceDigest:'a'.repeat(64),kind:'site-readiness',exactWorkBlockerConfirmed:true});
   expect(++writes).toBe(1);
   retained={id:path.split('/').at(-1),workVersion:3,sourceDigest:'a'.repeat(64),kind:'site-readiness',
    receiptHash:'c'.repeat(64),clearanceHash:null,operationalEvidenceOnly:true,recordedAt:'2026-12-17T13:00:00.000Z'};
   return{status:503,abort:true};
  }
  return{status:404};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('combobox',{name:'Blocker to track'}).selectOption('site-readiness');
 await page.getByRole('checkbox',{name:/verified this blocker/}).check();
 await page.getByRole('button',{name:'Record exact work order blocker'}).click();
 if(mode==='exact'){
  await expect(page.getByRole('status')).toHaveText('Verified the retained blocker for this exact version. The work order did not change.');
  await expect(page.getByRole('button',{name:'Record exact work order blocker'})).toHaveCount(0);
 }else{
  await expect(page.getByRole('alert')).toContainText('Could not verify the exact blocker receipt.');
  await expect(page.getByRole('status')).toHaveCount(0);
 }
 expect(reads).toBe(2);
 expect(writes).toBe(1);
});

for(const state of ['current','older-work','missing-clearance','duplicate'] as const)
test('390px verifies a saved independent clearance after lost reply: '+state,async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const filed={id:'exact-blocker',workVersion:3,sourceDigest:'a'.repeat(64),kind:'site-readiness',receiptHash:'b'.repeat(64),
   clearanceHash:null,operationalEvidenceOnly:true,recordedAt:'2026-12-17T13:00:00Z',reviewedAt:null};
 const reviewed={...filed,clearanceHash:'c'.repeat(64),reviewedAt:'2026-12-17T15:00:00Z'};
 let reads=0,writes=0;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET'){
   reads++;
   const current=writes===0||state==='missing-clearance'?filed:state==='older-work'?null:reviewed;
   const history=writes===0||state==='missing-clearance'?[filed]:state==='duplicate'?[reviewed,reviewed]:[reviewed];
   return{status:200,body:{workVersion:writes&&state==='older-work'?4:3,sourceDigest:writes&&state==='older-work'?'d'.repeat(64):filed.sourceDigest,
     canRecord:false,canClear:!writes,current,history,more:false}};
  }
  if(path==='/events/exact-blocker/clear'&&method==='PUT'){
   expect(body).toEqual({receiptHash:filed.receiptHash,independentEvidenceConfirmed:true});
   writes++;return{status:503,abort:true};
  }
  return{status:404};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('checkbox',{name:/independently verified/}).check();
 await page.getByRole('button',{name:'Record independent blocker clearance'}).click();
 if(state==='current'){
   await expect(page.getByRole('status')).toHaveText('An independent clearance is on record for this exact work version. No second clearance was sent.',{timeout:2000});
   await expect(page.getByRole('button',{name:'Record independent blocker clearance'})).toHaveCount(0);
 }else{
   await expect(page.getByRole('alert')).toContainText('Could not verify the exact blocker receipt.');
   await expect(page.getByRole('status')).toHaveCount(0);
 }
 expect(reads).toBe(2);
 expect(writes).toBe(1);
});

test('390px HOA can retry blocker evidence without displaying stale actions or details',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let reads=0,writes=0;
 const current={id:randomUUID(),workVersion:7,sourceDigest:'a'.repeat(64),kind:'site-readiness',receiptHash:'b'.repeat(64),clearanceHash:null};
 await installBundle(context,({method})=>{
  if(method!=='GET'){writes++;return{status:405};}
  reads++;
  if(reads===1||reads===3)return{status:503};
  if(reads===4)return{status:403};
  return{status:200,body:{workVersion:7,sourceDigest:current.sourceDigest,canRecord:false,
    canClear:true,current,history:[current],more:false}};
 });
 await page.goto(origin+'/portal');
 const region=page.getByRole('region',{name:'Private work order blocker evidence'});
 const retry=region.getByRole('button',{name:'Refresh blocker evidence'});
 await expect(region.getByRole('alert')).toHaveText('Could not load current blocker evidence. Refresh to try again.',{timeout:2000});
 await retry.click();
 await expect(region.getByText(/Awaiting independent clearance/)).toBeVisible();
 await expect(region.getByRole('button',{name:'Record independent blocker clearance'})).toBeVisible();
 await retry.click();
 await expect(region.getByRole('alert')).toBeVisible();
 await expect(region.getByText(/Awaiting independent clearance/)).toHaveCount(0);
 await expect(region.getByRole('button',{name:'Record independent blocker clearance'})).toHaveCount(0);
 await retry.click();
 await expect(region).toHaveCount(0);
 expect(reads).toBe(4);
 expect(writes).toBe(0);
});
