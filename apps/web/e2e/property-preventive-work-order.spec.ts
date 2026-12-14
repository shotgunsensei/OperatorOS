import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48023';
const planId=randomUUID();
const base='/api/modules/hoa-property-management/preventive-work-orders';
const root=base+'/'+planId;
const tenantId=randomUUID();
const unitId=randomUUID();
const native='/api/modules/hoa-property-management/industry-operations';


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;query?:URLSearchParams;
})=>{status:number;body?:unknown;abort?:boolean}, nativeOnly=false) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import {useState} from 'react';
      import PropertyPreventiveWorkOrderDesk from './PropertyPreventiveWorkOrderDesk';
      import PropertyOperations from './PropertyOperations';
      const tenantId=${JSON.stringify(tenantId)};
      function Fixture(){
        const [order,setOrder]=useState(null);
        return (${JSON.stringify(nativeOnly)}||order)?<PropertyOperations tenantId={tenantId} canWrite preventiveOrder={order}/>:
          <PropertyPreventiveWorkOrderDesk tenantId={tenantId} planId={${JSON.stringify(planId)}} dueOn="2026-02-10" onOpenOrder={setOrder}/>;
      }
      createRoot(document.getElementById('root')!).render(<Fixture/>);`,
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
    if(url.pathname===native){
      const result=fixture({path:'/native',method:req.method(),headers:req.headers(),body:null});
      return route.fulfill({status:result.status,json:result.body??{}});
    }
    if(url.pathname.startsWith(base+'/origins/')){
      const result=fixture({path:url.pathname.slice(base.length),method:req.method(),headers:req.headers(),body:null,query:url.searchParams});
      return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
    }
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}


test('390px verifies due source and records one unassigned work order',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const digest='a'.repeat(64),receipt={workOrderId:randomUUID(),dueOn:'2026-02-10',unitId,sourceDigest:digest};
 let created=false,withhold=false,wrongOrigin=false,originReads=0;
 await installBundle(context,({path,method,body,query})=>{
  if(path==='/native'){
   const updatedAt='2026-02-10T00:00:00.000Z';
   return {status:200,body:{capabilities:{manager:true},records:[
    {id:receipt.workOrderId,tenantId,kind:'maintenance',status:'reported',version:1,title:'Exact preventive order',data:{unitId,category:'other',dueDate:receipt.dueOn},updatedAt},
    {id:randomUUID(),tenantId,kind:'maintenance',status:'reported',version:1,title:'Other maintenance',data:{unitId,category:'other',dueDate:receipt.dueOn},updatedAt},
   ]}};
  }
  if(path==='/origins/'+receipt.workOrderId){
   expect(method).toBe('GET');
   expect(Object.fromEntries(query!)).toEqual({expectedVersion:'1'});
   originReads++;
   return {status:200,body:{...receipt,planId,unitId:wrongOrigin?randomUUID():unitId,workVersion:1,workState:'reported',
     privateInspectionNote:'Fixture: do not display arbitrary fields'}};
  }
  if(path==='/history')return {status:200,body:{receipts:created?[{...receipt,workState:'reported'}]:[],more:false}};
  if(path==='/occurrences/2026-02-10'&&method==='GET')return {status:200,body:{status:'eligible',sourceDigest:digest,
    receipt:created?receipt:null,workState:created?(withhold?'work-order-unavailable':'reported'):null,canCreate:!created}};
  if(path==='/occurrences/2026-02-10'&&method==='PUT'){
   expect(body).toEqual({sourceDigest:digest,internalOrderConfirmed:true});created=true;return {status:201,body:receipt};
  }
  return {status:404};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('checkbox',{name:/I verified this exact current/}).check();
 await page.getByRole('button',{name:'Record one internal work order'}).click();
 await expect(page.getByRole('status')).toHaveText('Internal work order recorded. Not assigned or dispatched.');
 await expect(page.getByText(/Native work state: reported/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record one internal work order'})).toHaveCount(0);
 await page.getByText('Work order receipt history',{exact:true}).click();
 await expect(page.getByText('2026-02-10: '+receipt.workOrderId+' (reported)')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 const link=page.getByRole('button',{name:'Open linked work order',exact:true});
 withhold=true;
 await link.click();
 await expect(page.getByRole('alert')).toContainText('no longer available');
 await expect(page.getByRole('region',{name:'Work order details'})).toHaveCount(0);
 withhold=false;
 await page.getByRole('button',{name:'Refresh work order evidence'}).click();
 await link.click();
 const nativeDetails=page.getByRole('region',{name:'Work order details'});
 await expect(nativeDetails.getByRole('heading',{name:'Exact preventive order'})).toBeVisible();
 await expect(nativeDetails).toBeFocused();
 await expect(nativeDetails.getByRole('heading',{name:'Other maintenance'})).toHaveCount(0);
 await expect(nativeDetails.getByRole('button',{name:'Assign work order'})).toBeEnabled();
 const provenance=nativeDetails.getByRole('region',{name:'Preventive work order origin'});
 await provenance.getByRole('button',{name:'Verify preventive origin',exact:true}).click();
 await expect(provenance.getByRole('status')).toContainText('Verified preventive occurrence · originally due 2026-02-10');
 await expect(provenance.getByText(/arbitrary fields/)).toHaveCount(0);
 wrongOrigin=true;
 await provenance.getByRole('button',{name:'Verify preventive origin',exact:true}).click();
 await expect(provenance.getByRole('alert')).toContainText('The preventive origin could not be verified for this exact work order.');
 await expect(provenance.getByText(/Verified preventive occurrence/)).toHaveCount(0);
 expect(originReads).toBe(2);

});

test('390px opens an archived occurrence outside the capped list and refuses a mismatched returned date',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const digest='e'.repeat(64),date='2025-09-12',pendingDate='2025-10-01',receipt={dueOn:date,workOrderId:randomUUID(),unitId,sourceDigest:digest};
 let reads=0;
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');
  if(path==='/native')return {status:200,body:{capabilities:{manager:true},records:[{id:receipt.workOrderId,tenantId,kind:'maintenance',
    status:'reported',version:1,title:'Archived exact work order',data:{unitId,category:'other',dueDate:date},updatedAt:date+'T00:00:00.000Z'}]}};
  if(path==='/history')return {status:200,body:{receipts:Array.from({length:100},(_,index)=>({...receipt,workOrderId:randomUUID(),dueOn:new Date(Date.UTC(2026,1,9-index)).toISOString().slice(0,10),workState:'reported'})),more:true}};
  if(path==='/occurrences/2026-02-10')return {status:200,body:{status:'eligible',sourceDigest:digest,receipt:null,workState:null,canCreate:true}};
  if(path==='/occurrences/'+date){reads++;return {status:200,body:{status:'occurrence-changed',sourceDigest:null,canCreate:false,workState:'reported',
   receipt:reads===1?receipt:{...receipt,dueOn:'2025-12-13'}}};}
  return {status:200,body:{status:'occurrence-changed',sourceDigest:null,receipt:null,workState:null,canCreate:false}};
 });
 await page.goto(origin+'/portal');
 await page.getByText('Work order receipt history',{exact:true}).click();
 await expect(page.getByText('Showing the most recent 100 receipts.')).toBeVisible();
 const form=page.getByRole('form',{name:'Find archived preventive work order'});
 let releasePending!:()=>void;
 const pending=new Promise<void>(resolve=>{releasePending=resolve;});
 await page.route(origin+root+'/occurrences/'+pendingDate,async route=>{
  expect(route.request().method()).toBe('GET');
  await pending;
  await route.fulfill({json:{status:'occurrence-changed',sourceDigest:null,canCreate:false,workState:'reported',
   receipt:{...receipt,dueOn:pendingDate}}}).catch(()=>{});
 });
 await form.getByLabel('Original due date (UTC)').fill(pendingDate);
 await form.getByRole('button',{name:'Find and open archived work order'}).click();
 try{
  await expect(form.getByRole('status')).toContainText('Checking the original due date');
  await expect(page.getByRole('button',{name:'Record one internal work order'})).toBeDisabled();
  await form.getByLabel('Original due date (UTC)').fill(date);
 }finally{releasePending();}
 await expect(page.getByRole('region',{name:'Work order details'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Record one internal work order'})).toBeEnabled();
 await form.getByRole('button',{name:'Find and open archived work order'}).click();
 await expect(page.getByRole('heading',{name:'Archived exact work order'})).toBeVisible();
 expect(reads).toBe(1);
 await page.reload();await page.getByText('Work order receipt history',{exact:true}).click();
 await form.getByLabel('Original due date (UTC)').fill(date);
 await form.getByRole('button',{name:'Find and open archived work order'}).click();
 await expect(form.getByRole('alert')).toContainText('No verified native work order');
 expect(reads).toBe(2);
});

test('390px acceptance agenda refuses stale work version, then opens only the refreshed exact order without writing',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const id=randomUUID();let version=1,reads=0,unitActive=true;
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');
  if(path!=='/native')return {status:404};
  reads++;
  return {status:200,body:{capabilities:{manager:true},records:[
   {id:unitId,tenantId,kind:'unit',status:unitActive?'active':'inactive',version:1,title:'Synthetic unit',
     data:{unitCode:'UNIT-TEST',propertyName:'Fixture property'},updatedAt:'2026-02-10T00:00:00.000Z'},
   {id,tenantId,kind:'maintenance',status:'awaiting_acceptance',version,title:'Synthetic finished work',data:{unitId,category:'other',
     dueDate:'2026-02-10',assignee:'Private agency',resolution:'Private resolution'},updatedAt:'2026-02-10T00:00:00.000Z'},
  ]}};
 },true);
 await page.goto(origin+'/portal');
 await page.getByRole('button',{name:'Visit agenda',exact:true}).click();
 const ready=page.getByRole('region',{name:'Ready for acceptance'});
 await expect(ready.getByText('Private agency',{exact:true})).toHaveCount(0);
 await expect(ready.getByText('Private resolution',{exact:true})).toHaveCount(0);
 version=2;
 await ready.getByRole('button',{name:/Review work/}).click();
 await expect(page.getByRole('alert')).toContainText('This exact work order changed');
 await expect(page.getByRole('region',{name:'Work order details'})).toHaveCount(0);
 unitActive=false;
 await ready.getByRole('button',{name:/Review work/}).click();
 await expect(page.getByRole('alert')).toContainText('This exact work order changed');
 await expect(page.getByRole('region',{name:'Work order details'})).toHaveCount(0);
 unitActive=true;
 await ready.getByRole('button',{name:/Review work/}).click();
 const detail=page.getByRole('region',{name:'Work order details'});
 await expect(detail.getByRole('heading',{name:'Synthetic finished work'})).toBeVisible();
 await expect(detail).toBeFocused();
 expect(reads).toBe(4);
});
