import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48023';
const planId=randomUUID();
const base='/api/modules/hoa-property-management/preventive-work-orders';
const root=base+'/'+planId;
const tenantId=randomUUID();
const unitId=randomUUID();
const native='/api/modules/hoa-property-management/industry-operations';


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;query?:URLSearchParams;
})=>{status:number;body?:unknown;abort?:boolean}, nativeOnly:boolean|"batch"|"correction"=false) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import {useState} from 'react';
      import PropertyPreventiveWorkOrderDesk from './PropertyPreventiveWorkOrderDesk';
      import PropertyPreventiveMaintenance from './PropertyPreventiveMaintenance';
      import PropertyOperations from './PropertyOperations';
      const tenantId=${JSON.stringify(tenantId)};
      function Fixture(){
        const [order,setOrder]=useState(null);
        if(${JSON.stringify(nativeOnly==='batch'||nativeOnly==='correction')}&&!order)return <PropertyPreventiveMaintenance tenantId={tenantId} onOpenOrder={setOrder}/>;
        return (${JSON.stringify(nativeOnly===true)}||order)?<PropertyOperations tenantId={tenantId} canWrite preventiveOrder={order}/>:
          <PropertyPreventiveWorkOrderDesk tenantId={tenantId} planId={${JSON.stringify(planId)}} dueOn="2026-02-10" unitId={${JSON.stringify(unitId)}} onOpenOrder={setOrder}/>;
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
    if(nativeOnly==='batch'&&(url.pathname==='/api/modules/hoa-property-management/preventive-maintenance'||
      url.pathname.startsWith(base+'/batches')||url.pathname===base+'/accepted-inspections/batch'||(url.pathname.startsWith(base+'/')&&url.pathname.includes('/occurrences/')))){
      const path=url.pathname.startsWith(base)?url.pathname.slice(base.length):'/agenda';
      const result=fixture({path,method:req.method(),headers:req.headers(),body:req.postData()?req.postDataJSON():null});
      if(result.abort)return route.abort('failed');
      return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
    }
    if(nativeOnly==='correction'&&url.pathname.startsWith('/api/modules/hoa-property-management/preventive-maintenance')){
      const path=url.pathname.slice('/api/modules/hoa-property-management/preventive-maintenance'.length)||'/agenda';
      const result=fixture({path,method:req.method(),headers:req.headers(),body:null});
      return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
    }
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
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body,query:url.searchParams});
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


test('390px due queue jump refreshes current scoped records before showing only due work',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let reads=0,deny=false;
 const first=randomUUID(),next=randomUUID(),future=randomUUID();
 await installBundle(context,({path,method})=>{
  expect(method).toBe('GET');
  if(path!=='/native')return {status:404};
  reads++;
  if(deny)return {status:403};
  const item=(id:string,title:string,dueDate:string)=>({id,title,tenantId,kind:'maintenance',
   status:'reported',version:1,data:{unitId,category:'other',priority:'standard',dueDate},
   updatedAt:'2026-02-10T00:00:00.000Z'});
  return {status:200,body:{capabilities:{manager:true},records:[
   item(reads===1?first:next,reads===1?'Old due item removed by teammate':'Current overdue work','2020-02-10'),
   item(future,'Future work stays out','2099-02-10')
  ]}};
 },true);
 await page.goto(origin+'/portal');
 await page.getByRole('button',{name:'Visit agenda',exact:true}).click();
 const jump=page.getByRole('button',{name:'Review due and overdue work'});
 await expect(jump).toBeVisible();
 await jump.focus();
 await page.keyboard.press('Enter');
 const queue=page.getByRole('region',{name:'Maintenance due queue'});
 await expect(queue).toBeFocused();
 await expect(queue.getByRole('combobox',{name:'Queue view'})).toHaveValue('due');
 await expect(queue.getByText('Current overdue work',{exact:true})).toBeVisible();
 await expect(queue.getByText('Old due item removed by teammate',{exact:true})).toHaveCount(0);
 await expect(queue.getByText('Future work stays out',{exact:true})).toHaveCount(0);
 expect(reads).toBe(2);
 deny=true;
 await jump.click();
 await expect(queue).toHaveCount(0);
 await expect(jump).toHaveCount(0);
 await expect(page.getByRole('alert').first()).toBeVisible();
 expect(reads).toBe(3);
});

test('390px manager reviews exact due inspections and recovers committed batch after queue changes',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const ids=[randomUUID(),randomUUID(),randomUUID()].sort();
 const due='2026-02-10';
 const roofUnit=randomUUID();
 const units=[{id:unitId,name:'East building'},{id:roofUnit,name:'West building'}];
 const plans=ids.map((id,i)=>({id,unitId:i===1?roofUnit:unitId,assetLabel:['Gate','Roof','Drain'][i],checkScope:'Verify condition',
   intervalDays:14,firstDue:due,nextDue:due,timing:'overdue'}));
 const receiptIds=[randomUUID(),randomUUID()];
 const reads:string[]=[];
 const receipts=ids.slice(0,2).map((planId,i)=>({planId,unitId:plans[i].unitId,workOrderId:receiptIds[i],dueOn:due,
   sourceDigest:(i===0?'a':'b').repeat(64),initialState:'reported'}));
 const writes:unknown[]=[];
 let reviews=0,shiftGate=false,recoveryReads=0;
 await installBundle(context,({path,method,body,headers})=>{
   expect(headers['x-tenant-id']).toBe(tenantId);
   if(path==='/agenda')return {status:200,body:{workOrderPilotAvailable:true,plans:shiftGate?plans.map(plan=>plan.id===ids[0]?{...plan,nextDue:'2026-02-11'}:plan):plans,units}};
   if(path==='/batches/review'){
     expect(method).toBe('POST');
     reviews++;
     const input=body as {occurrences:{planId:string;dueOn:string}[]};
     expect(input.occurrences).toEqual(ids.slice(0,2).map(planId=>({planId,dueOn:due})));
     return {status:200,body:{canCreate:true,occurrences:input.occurrences.map((row,index)=>({...row,status:'eligible',sourceDigest:(index===0?'a':'b').repeat(64)}))}};
   }
   if(path==='/batches/recover'){
     expect(method).toBe('POST');recoveryReads++;
     expect(body).toEqual(writes[0]);
     return {status:200,body:{requestId:(body as {requestId:string}).requestId,receipts:receipts.map(r=>({...r,workState:'reported'}))}};
   }
   if(path==='/batches'){
     expect(method).toBe('PUT');writes.push(body);
     const input=body as {requestId:string;internalOrdersConfirmed:boolean;occurrences:{planId:string;dueOn:string;sourceDigest:string}[]};
     expect(input.internalOrdersConfirmed).toBe(true);
     expect(input.occurrences.map(row=>row.planId)).toEqual(ids.slice(0,2));
     if(writes.length===1)return {status:201,abort:true};
     expect(body).toEqual(writes[0]);
     return {status:200,body:{requestId:input.requestId,receipts}};
   }
   if(path.endsWith('/occurrences/'+due)){
     expect(method).toBe('GET');
     const picked=receipts.find(r=>path==='/'+r.planId+'/occurrences/'+due)!;
     expect(picked).toBeTruthy();reads.push(picked.planId);
     return {status:200,body:{status:'eligible',sourceDigest:picked.sourceDigest,workState:'reported',canCreate:false,
       receipt:picked.planId===ids[0]?{...picked,unitId:randomUUID()}:picked}};
   }
   if(path==='/native'){
     expect(method).toBe('GET');
     return {status:200,body:{capabilities:{manager:true},records:receipts.map((r,i)=>({id:r.workOrderId,tenantId,
       kind:'maintenance',status:'reported',version:1,title:i===0?'Exact renewed gate work':'Exact renewed roof work',
       updatedAt:'2026-02-10T00:00:00.000Z',data:{unitId:r.unitId,category:'other',dueDate:due}}))}};
   }
   return {status:404};
 },'batch');
 await page.goto(origin+'/portal');
 const desk=page.getByRole('region',{name:'Internal preventive work-order batch'});
 await desk.getByRole('checkbox',{name:/Gate/}).check();
 await expect(desk.getByRole('button',{name:'Review selected inspections'})).toBeDisabled();
 const find=desk.getByLabel('Find due inspections');
 const unitFilter=desk.getByRole('combobox',{name:'Filter due inspections by unit'});
 await unitFilter.selectOption(roofUnit);
 await expect(desk.getByRole('checkbox',{name:/Drain/})).toHaveCount(0);
 await find.fill('Roof '+due);
 await expect(desk.getByRole('checkbox',{name:/Gate/})).toHaveCount(0);
 await expect(desk.getByText('1 selected · 1 kept selected outside this view.',{exact:true})).toBeVisible();
 await desk.getByRole('checkbox',{name:/Roof/}).check();
 await desk.getByRole('button',{name:'Show selected inspections'}).click();
 await expect(desk.getByRole('checkbox',{name:/Gate/})).toBeChecked();
 await expect(desk.getByRole('checkbox',{name:/Roof/})).toBeChecked();
 await expect(desk.getByRole('checkbox',{name:/Drain/})).toHaveCount(0);
 await desk.getByRole('button',{name:'Return to due inspection filters'}).click();
 await expect(unitFilter).toHaveValue(roofUnit);
 await expect(find).toHaveValue('Roof '+due);
 await expect(desk.getByRole('checkbox',{name:/Gate/})).toHaveCount(0);
 await desk.getByRole('button',{name:'Clear due inspection search'}).click();
 await expect(find).toBeFocused();
 await unitFilter.selectOption('');
 expect(writes).toEqual([]);
 shiftGate=true;
 await page.getByRole('button',{name:'Refresh inspection queue'}).click();
 await expect(desk.getByRole('alert')).toContainText('Some checked inspections changed');
 await expect(desk.getByRole('button',{name:'Review selected inspections'})).toBeDisabled();
 await expect(desk.getByRole('checkbox',{name:/Gate/})).not.toBeChecked();
 await desk.getByRole('button',{name:'Remove changed selections'}).click();
 shiftGate=false;
 await page.getByRole('button',{name:'Refresh inspection queue'}).click();
 await expect(desk.getByRole('checkbox',{name:'Gate · East building · '+due,exact:true})).toBeVisible();
 await desk.getByRole('checkbox',{name:/Gate/}).check();
 await expect(desk.getByRole('checkbox',{name:/Roof/})).toBeChecked();
 await desk.getByRole('button',{name:'Review selected inspections'}).click();
 await expect(desk.getByRole('button',{name:'Create 2 internal work orders'})).toBeDisabled();
 await expect(desk.getByRole('region',{name:'Exact batch review'})).toContainText('Roof · West building · '+due+' UTC');
 await desk.getByRole('checkbox',{name:/Roof/}).uncheck();
 await expect(desk.getByRole('region',{name:'Exact batch review'})).toHaveCount(0);
 await desk.getByRole('checkbox',{name:/Roof/}).check();
 await desk.getByRole('button',{name:'Review selected inspections'}).click();
 expect(writes).toEqual([]);
 await desk.getByRole('checkbox',{name:/I reviewed these exact inspections/}).check();
 await desk.getByRole('button',{name:'Create 2 internal work orders'}).click();
 await expect(desk.getByRole('alert')).toContainText('result is unconfirmed');
 await expect(desk.getByRole('checkbox',{name:/Drain/})).toBeDisabled();
 shiftGate=true;
 await page.getByRole('button',{name:'Refresh inspection queue'}).click();
 await expect(desk.getByText('The source selection changed.',{exact:false})).toBeVisible();
 await desk.getByRole('button',{name:'Check exact batch receipt'}).click();
 await expect(desk.getByRole('status')).toContainText('2 original internal work-order receipts recovered. No new orders were created by this check.');
 await expect(desk.getByRole('button',{name:'Retry the same work-order batch'})).toHaveCount(0);
 const created=desk.getByRole('region',{name:'Recorded batch work orders'});
 await expect(created).toContainText('Gate');
 await expect(created).toContainText('Roof');
 await expect(created).not.toContainText('Drain');
 await created.getByRole('button',{name:'Open Gate work order',exact:true}).click();
 await expect(desk.getByRole('alert')).toContainText('exact batch work order is no longer available');
 await expect(page.getByRole('region',{name:'Property operations'})).toHaveCount(0);
 await created.getByRole('button',{name:'Open Roof work order',exact:true}).click();
 await expect(page.getByText('Exact renewed roof work',{exact:true}).first()).toBeVisible();
 expect(reads).toEqual(ids.slice(0,2));
 expect(reviews).toBe(2);
 expect(writes).toHaveLength(1);
 expect(recoveryReads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px reviews a recorded inspection and retries only the exact unassigned corrective order',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const dueOn='2026-02-10',completedAt='2026-02-11T10:00:00.000Z',today='2026-02-12',sourceDigest='1'.repeat(64);
 const correctionDue='2026-02-16';
 const orderDigest=createHash('sha256').update(JSON.stringify(['hoa-preventive-corrective-work-v1',sourceDigest,correctionDue,'standard','reported'])).digest('hex');
 const record={workOrderId:randomUUID(),unitId,dueOn,sourceDigest:orderDigest};
 let showOpen=true,substitute=false,reportedCorrectionDue:string|null=correctionDue;
 const plan={id:planId,unitId,assetLabel:'Synthetic gate',checkScope:'Check the latch',
   intervalDays:14,firstDue:dueOn,nextDue:'2026-02-24',timing:'upcoming'};
 let rechecks=0;
 const writes:unknown[]=[];
 await installBundle(context,({path,method,headers,body,query})=>{
   expect(headers['x-tenant-id']).toBe(tenantId);
   if(path==='/agenda')return {status:200,body:{workOrderPilotAvailable:true,plans:[plan],units:[{id:unitId,name:'Test unit'}]}};
   if(path==='/'+planId+'/completions')return {status:200,body:{checks:[{dueOn,completedAt,observation:'Private fixture observation.'}]}};
   if(path==='/native')return {status:200,body:{capabilities:{manager:true},records:[{id:record.workOrderId,tenantId,kind:'maintenance',
    version:5,status:'accepted',title:'Exact corrective order',data:{unitId,category:'common_area',priority:'standard',dueDate:dueOn,
      description:'Replace latch',assignee:'Fixture technician',scheduledDate:dueOn,resolution:'Replaced latch',reviewNote:'Verified'}}]}};
   if(path==='/occurrences/'+dueOn){
     expect(query?.get('basis')).toBe('completed-correction');
     if(method==='GET'){
       rechecks++;
       const existing=rechecks>=3;
       return {status:200,body:{status:'completion-verified',unitId,dueOn,completedAt,
         observation:rechecks===1?'Changed fixture observation.':'Private fixture observation.',today,sourceDigest,
         correctionDue:existing&&showOpen?reportedCorrectionDue:null,receipt:existing?(substitute?{...record,workOrderId:randomUUID()}:record):null,workState:existing?(showOpen?'accepted':'work-order-unavailable'):null,canCreate:!existing}};
     }
     writes.push(body);
     expect(body).toEqual({sourceDigest,correctionDue:'2026-02-16',correctionRequiredConfirmed:true});
     if(writes.length===1)return {status:201,abort:true};
     if(writes.length===2)return {status:200,body:{...record,sourceDigest:'e'.repeat(64)}};
     return {status:200,body:record};
   }
   return {status:404};
 },'correction');
 await page.goto(origin+'/portal');
 await page.getByRole('button',{name:'View completed inspections'}).click();
 const toggle=page.getByRole('button',{name:'Review corrective work for '+dueOn});
 await toggle.click();
 const desk=page.getByRole('region',{name:'Corrective work from completed inspection'});
 await expect(desk.getByRole('alert')).toContainText('could not be verified');
 await expect(desk.getByRole('button',{name:'Record standard internal corrective work'})).toHaveCount(0);
 await toggle.click();await toggle.click();
 await desk.getByLabel('Internal correction due (UTC)').fill('2026-02-16');
 await desk.getByRole('checkbox',{name:/I reviewed the original observation/}).check();
 expect(writes).toHaveLength(0);
 await desk.getByRole('button',{name:'Record standard internal corrective work'}).click();
 await expect(desk.getByRole('alert')).toContainText('result is unconfirmed');
 await desk.getByRole('button',{name:'Retry the same corrective work order'}).click();
 await expect(desk.getByRole('alert')).toContainText('result is unconfirmed',{timeout:3500});
 await expect(desk.getByText(/An internal order is recorded/)).toHaveCount(0);
 expect(writes).toHaveLength(2);
 await desk.getByRole('button',{name:'Retry the same corrective work order'}).click();
 await expect(desk.getByRole('status')).toContainText(record.workOrderId);
 await expect(desk.getByText('Current native work status: accepted.')).toHaveCount(0);
 await toggle.click();await toggle.click();
 await expect(desk.getByText('Current native work status: accepted.')).toBeVisible();
 const openWork=desk.getByRole('button',{name:'Continue in native maintenance'});
 substitute=true;
 await openWork.click();
 await expect(desk.getByRole('alert')).toContainText('could not be verified');
 await expect(openWork).toHaveCount(0);
 substitute=false;showOpen=false;
 await toggle.click();await toggle.click();
 await expect(desk.getByText('Current native work status: accepted.')).toHaveCount(0);
 await expect(desk.getByText('The original receipt is retained, but its native work status is unavailable.')).toBeVisible();
 await expect(openWork).toHaveCount(0);
 showOpen=true;reportedCorrectionDue='2026-02-17';
 await toggle.click();await toggle.click();
 await expect(desk.getByText('An order receipt exists, but it is not verified as this inspection’s corrective order.')).toBeVisible();
 await expect(openWork).toHaveCount(0);
 await expect(desk.getByText('Current native work status: accepted.')).toHaveCount(0);
 reportedCorrectionDue=correctionDue;
 await toggle.click();await toggle.click();
 await openWork.click();
 const history=page.getByRole('region',{name:'Accepted maintenance history'});
 const focused=history.getByRole('article').filter({has:page.getByText('Exact corrective order',{exact:true})});
 await expect(focused.getByText('Resolution: Replaced latch',{exact:true})).toBeVisible();
 await expect(focused.getByText('Acceptance note: Verified',{exact:true})).toBeVisible();
 await expect(focused).toBeFocused();
 expect(writes).toHaveLength(3);
 expect(writes).toEqual([writes[0],writes[0],writes[0]]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for(const scenario of ['lost','wrong-unit','archive-failed'])test('390px next preventive work order receipt '+scenario,async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const dueOn='2026-02-10',digest='a'.repeat(64),wrongUnit=randomUUID();
 const receipt={workOrderId:randomUUID(),dueOn,unitId,sourceDigest:digest};
 let writes=0,reads=0,committed=false;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/history')return scenario==='archive-failed'&&committed?{status:503}:
    {status:200,body:{receipts:[],more:false}};
  if(path!=='/occurrences/'+dueOn)return {status:404};
  if(method==='PUT'){
   writes++;committed=true;
   expect(body).toEqual({sourceDigest:digest,internalOrderConfirmed:true});
   return scenario==='lost'?{status:502,abort:true}:{status:201,body:{...receipt,unitId:scenario==='wrong-unit'?wrongUnit:unitId}};
  }
  reads++;
  return {status:200,body:{status:'eligible',sourceDigest:digest,
    receipt:committed?{...receipt,unitId:scenario==='wrong-unit'?wrongUnit:unitId}:null,workState:committed?'reported':null,canCreate:!committed}};
 });
 await page.goto(origin+'/portal');
 await page.getByRole('checkbox',{name:/I verified this exact current/}).check();
 await page.getByRole('button',{name:'Record one internal work order'}).click();
 if(scenario==='lost'){
  await expect(page.getByRole('status')).toContainText('Verified the retained internal work order');
  await expect(page.getByText(/Native work state: reported/)).toBeVisible();
 }else if(scenario==='archive-failed'){
  await expect(page.getByRole('status')).toContainText('Internal work order recorded.');
  await expect(page.getByRole('alert')).toContainText('history could not be loaded');
  await expect(page.getByRole('button',{name:'Open linked work order'})).toBeVisible();
 }else{
  await expect(page.getByRole('alert')).toContainText('This exact work order could not be verified');
  await expect(page.getByText(/Internal work order recorded/)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Open linked work order'})).toHaveCount(0);
 }
 await expect(page.getByRole('button',{name:'Record one internal work order'})).toHaveCount(0);
 expect(writes).toBe(1);expect(reads).toBe(2);
});

test('390px filters loaded maintenance work by property and title without losing the open assignment',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const otherUnit=randomUUID(), eastWork=randomUUID(), westWork=randomUUID();
  const updatedAt='2026-02-10T00:00:00.000Z';
  const baseRow={tenantId,version:1,updatedAt};
  let reads=0,writes=0;
  await installBundle(context,({path,method})=>{
    if(path!=='/native')return {status:404};
    if(method!=='GET'){writes++;return {status:409};}
    reads++;
    return {status:200,body:{capabilities:{manager:true},records:[
      {...baseRow,id:unitId,kind:'unit',status:'active',title:'East',data:{propertyName:'Cedar East',unitCode:'101'}},
      {...baseRow,id:otherUnit,kind:'unit',status:'active',title:'West',data:{propertyName:'Cedar West',unitCode:'101'}},
      {...baseRow,id:eastWork,kind:'maintenance',status:'reported',title:'Valve leak',
        data:{unitId,category:'plumbing',priority:'urgent',dueDate:'2026-02-10',description:'Synthetic east issue'}},
      {...baseRow,id:westWork,kind:'maintenance',status:'reported',title:'Valve leak',
        data:{unitId:otherUnit,category:'plumbing',priority:'standard',dueDate:'2026-02-10',description:'Do not index this note'}},
    ]}};
  },true);
  await page.goto(origin+'/portal');
  const queue=page.getByRole('region',{name:'Maintenance due queue'});
  const input=queue.getByRole('searchbox',{name:'Find open work orders'});
  const open=queue.getByRole('button',{name:/Open work order.*Valve leak/});
  await expect(open).toHaveCount(2);
  await input.fill('eaST valve');
  await expect(open).toHaveCount(1);
  await open.click();
  const details=page.getByRole('region',{name:'Work order details'});
  await expect(details).toContainText('Cedar East');
  const assignee=details.locator('input[name="assignee"]');
  await assignee.fill('Unsent assignment');
  await input.fill('west valve');
  await expect(open).toHaveCount(1);
  await expect(queue).toContainText('Cedar West');
  await expect(details).toContainText('Cedar East');
  await expect(assignee).toHaveValue('Unsent assignment');
  await input.fill('Do not index this note');
  await expect(queue.getByRole('status')).toHaveText('No open work orders match these filters.');
  await queue.getByRole('button',{name:'Clear work order search'}).click();
  await expect(input).toBeFocused();
  await expect(open).toHaveCount(2);
  await expect(assignee).toHaveValue('Unsent assignment');
  expect(reads).toBe(1);
  expect(writes).toBe(0);
});


test('390px manager records distinct performed preventive inspections from independently accepted work as one cohort',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const due='2026-02-10',nextDue='2026-02-24';
 const plans=[1,2].map(n=>({id:randomUUID(),unitId,assetLabel:'Inspection '+n,checkScope:'Exact scope',intervalDays:14,firstDue:due,nextDue:due,timing:'due'}));
 const bases=plans.map((p,i)=>({planId:p.id,unitId,dueOn:due,workOrderId:randomUUID(),workVersion:5,sourceDigest:String(i+1).repeat(64),workDigest:String(i+3).repeat(64),resolution:'Actual accepted work '+i,reviewNote:'Independent acceptance '+i,nextDueIfRecorded:nextDue}));
 let writes=0,reads=0;const receipts=new Map<string,unknown>();
 await installBundle(context,({path,method,body})=>{
  if(path==='/agenda')return {status:200,body:{plans,units:[{id:unitId,name:'Unit'}],workOrderPilotAvailable:true}};
  const b=bases.find(b=>path==='/'+b.planId+'/occurrences/'+due+'/accepted-inspection');if(b&&method==='GET')return {status:200,body:{status:'reviewable',basis:b}};
  if(path==='/accepted-inspections/batch'&&method==='PUT'){writes++;const {entries}=body as {entries:Array<{planId:string;dueOn:string;inspection:{workOrderId:string;workVersion:number;sourceDigest:string;workDigest:string;observation:string;inspectionPerformedConfirmed:true}}>};expect(entries.length).toBe(2);for(const e of entries){const b=bases.find(x=>x.planId===e.planId)!;expect(e.inspection.workDigest).toBe(b.workDigest);receipts.set('/'+e.planId+'/occurrences/'+due+'/accepted-inspection/recover',{...b,completedAt:'2026-02-10T12:00:00Z',nextDue,observationDigest:createHash('sha256').update(JSON.stringify(['hoa-preventive-accepted-inspection-observation-v1',e.inspection.observation])).digest('hex')});}return {status:0,abort:true};}
  if(receipts.has(path)&&method==='POST'){reads++;return {status:200,body:receipts.get(path)};}return {status:404};
 },'batch');await page.goto(origin+'/portal');await page.getByText('Complete multiple verified preventive inspections',{exact:true}).click();
 for(let i=1;i<=2;i++)await page.getByLabel(new RegExp('Review performed inspection: Inspection '+i)).check();await page.getByRole('button',{name:'Load exact accepted inspection evidence'}).click();
 for(let i=1;i<=2;i++){await page.getByLabel('Actual observation for Inspection '+i).fill('Verified actual performed inspection '+i);await page.getByLabel('Verified actual inspection for Inspection '+i).check();}
 await page.getByRole('button',{name:'Record selected verified performed inspections'}).click();await expect(page.getByText(/Recorded 2 verified performed inspections/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
