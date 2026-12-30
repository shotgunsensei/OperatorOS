import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47994';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/preventive-maintenance/'+planId+'/missed-exceptions';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;query:URLSearchParams;
})=>{status:number;body?:unknown;abort?:boolean}, screen:'review'|'queue'='review') {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyPreventiveExceptions, {PropertyPreventiveExceptionQueue} from './PropertyPreventiveExceptions';
      createRoot(document.getElementById('root')!).render(${screen==='queue'
       ? '<PropertyPreventiveExceptionQueue tenantId={'+JSON.stringify(tenantId)+'}/>'
       : '<PropertyPreventiveExceptions tenantId={'+JSON.stringify(tenantId)+'} planId={'+JSON.stringify(planId)+'}/>'});`,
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
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/')&&!url.pathname.startsWith('/api/modules/hoa-property-management/preventive-maintenance/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const path=url.pathname.startsWith(root)?url.pathname.slice(root.length):url.pathname.split('/preventive-maintenance')[1];
    const result=fixture({path,method:req.method(),headers:req.headers(),body,query:url.searchParams});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root)access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}


test('390px manager records an internal follow-up without replacing original due date',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 let saved=false,writes=0;
 const receipt={originalDue:'2026-02-10',reviewDue:'2026-02-14',reason:'Review the delayed courtyard gate inspection.',recordedAt:'2026-02-12T13:00:00Z'};
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{currentDue:receipt.originalDue,today:'2026-02-12',exceptions:saved?[receipt]:[]}};
  if(path==='/2026-02-10'&&method==='PUT'){
   expect(body).toEqual({reviewDue:receipt.reviewDue,reason:receipt.reason});saved=true;writes++;
   return {status:201,body:receipt};
  }
  return {status:404};
 });
 await openFixture(page);
 const due=page.getByLabel('Internal follow-up due date');
 const reason=page.getByLabel('Reason for missed inspection');
 await reason.fill(receipt.reason);
 await page.getByRole('button',{name:'Tomorrow (UTC)',exact:true}).click({timeout:2000});
 await expect(due).toHaveValue('2026-02-13');
 await expect(due).toHaveAttribute('min','2026-02-13');
 await page.getByRole('button',{name:'In 7 days (UTC)',exact:true}).click();
 await expect(due).toHaveValue('2026-02-19');
 await expect(reason).toHaveValue(receipt.reason);
 expect(writes).toBe(0);
 await due.fill(receipt.reviewDue);
 await page.getByRole('button',{name:'Record internal follow-up'}).click();
 await expect(page.getByRole('status')).toHaveText('Internal review recorded for 2026-02-14.');
 await page.reload();
 await expect(page.getByText('Current inspection due: 2026-02-10 (UTC)')).toBeVisible();
 await expect(page.getByText(/internal follow-up 2026-02-14/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px manager refreshes cross-unit overdue reviews and only opens the same current signed occurrence',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitA=randomUUID(),unitB=randomUUID(),secondPlan=randomUUID();
 const asOf='2026-02-12',original='2026-02-10';
 let reads=0,stale=false;
 await installBundle(context,({path,method,headers,query})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  expect(method).toBe('GET');
  if(path==='/missed-exceptions/queue'){
   reads++;
   return {status:200,body:{asOf,hasMore:false,items:[
    {planId,unitId:unitA,unitLabel:'Synthetic · A-17',assetLabel:'Gate latch',dueOn:original,reviewDue:null},
    {planId:secondPlan,unitId:unitB,unitLabel:'Synthetic · B-18',assetLabel:'Walkway lighting',dueOn:'2026-02-08',reviewDue:asOf},
   ]}};
  }
  if(path===''){
   expect(Object.fromEntries(query)).toEqual({unitId:unitA,dueOn:original,asOf,reviewDue:'none'});
   return stale?{status:409}:{status:200,body:{currentDue:original,today:asOf,exceptions:[]}};
  }
  if(path==='/'+secondPlan+'/missed-exceptions'){
   expect(Object.fromEntries(query)).toEqual({unitId:unitB,dueOn:'2026-02-08',asOf,reviewDue:asOf});
   return {status:200,body:{currentDue:'2026-02-08',today:asOf,exceptions:[
    {originalDue:'2026-02-08',reviewDue:asOf,reason:'Reviewed from the same current occurrence.',recordedAt:asOf+'T09:00:00Z'},
   ]}};
  }
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 const refresh=queue.getByRole('button',{name:'Refresh overdue reviews'});
 await expect(queue.getByText('As of 2026-02-12 UTC.')).toBeVisible();
 expect(reads).toBe(1);
 await expect(queue.getByText('No internal follow-up set.')).toBeVisible();
 await expect(queue.getByText('Internal follow-up due 2026-02-12 UTC.')).toBeVisible();
 await queue.getByRole('button',{name:'Open review for Gate latch, Synthetic · A-17',exact:true}).click();
 await expect(queue.getByLabel('Internal follow-up due date')).toBeVisible();
 await queue.getByRole('button',{name:'Open review for Walkway lighting, Synthetic · B-18',exact:true}).click();
 await expect(queue.getByText('Reviewed from the same current occurrence.',{exact:false})).toBeVisible();
 await expect(queue.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 stale=true;
 await refresh.click();
 await queue.getByRole('button',{name:'Open review for Gate latch, Synthetic · A-17',exact:true}).click();
 await expect(queue.getByRole('alert')).toContainText('The occurrence or follow-up changed');
 await expect(queue.getByLabel('Internal follow-up due date')).toHaveCount(0);
 expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager schedules two exact native overdue follow-ups and reads lost cohort receipts without repeating the write',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const asOf='2026-12-28',reviewDue='2027-01-03',reason='Inspect both overdue assets during internal review.';
 const rows=[{planId,unitId:randomUUID(),dueOn:'2026-12-20',unitLabel:'Unit 1',assetLabel:'Gate latch',reviewDue:null},
  {planId:randomUUID(),unitId:randomUUID(),dueOn:'2026-12-24',unitLabel:'Unit 2',assetLabel:'Exterior light',reviewDue:null}];
 const pins=rows.map(({planId,unitId,dueOn},index)=>({planId,unitId,dueOn,sourceDigest:String(index+1).repeat(64)}));
 const draft={asOf,reviewDue,reason,rows:pins,internalFollowupsConfirmed:true};
 const receipts=pins.map(row=>({...row,originalDue:row.dueOn,reviewDue,reason,recordedAt:asOf+'T12:00:00Z'}));
 let writes=0,recoveries=0;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/missed-exceptions/queue'&&method==='GET')return {status:200,body:{asOf,hasMore:false,items:rows}};
  if(path==='/missed-exceptions/cohorts/review'&&method==='POST'){
   expect(body).toEqual({asOf,rows:pins.map(({planId,unitId,dueOn})=>({planId,unitId,dueOn}))});
   return {status:200,body:{asOf,rows:pins.map((pin,index)=>({...pin,assetLabel:rows[index].assetLabel,unitLabel:rows[index].unitLabel,intervalDays:14,checkScope:'Inspect the actual condition.'}))}};
  }
  if(path==='/missed-exceptions/cohorts'&&method==='PUT'){expect(body).toEqual(draft);writes++;return {status:201,abort:true};}
  if(path==='/missed-exceptions/cohorts/recover'&&method==='POST'){expect(body).toEqual(draft);recoveries++;return {status:200,body:{created:false,receipts}};}
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const section=page.getByRole('region',{name:'Schedule multiple overdue inspections'});
 await section.getByRole('button',{name:'Schedule a group of overdue reviews'}).click();
 await section.getByRole('checkbox',{name:/Gate latch/}).check();
 await section.getByRole('checkbox',{name:/Exterior light/}).check();
 await section.getByRole('button',{name:'Review selected occurrences'}).click();
 await expect(section.getByText('Review exact native sources')).toBeVisible();
 await section.getByLabel('Group follow-up date').fill(reviewDue);await section.getByLabel('Group follow-up reason').fill(reason);
 await expect(section.getByRole('button',{name:'Record all selected follow-ups'})).toBeDisabled();
 await section.getByRole('checkbox',{name:/I reviewed these exact overdue occurrences/}).check();
 await section.getByRole('button',{name:'Record all selected follow-ups'}).click();
 await expect(section.getByRole('alert')).toContainText('Could not verify all selected');
 await expect(page.getByRole('button',{name:'Refresh overdue reviews'})).toBeDisabled();
 await section.getByRole('button',{name:'Check saved cohort follow-ups'}).click();
 await expect(section.getByRole('status')).toContainText('Verified 2 retained native follow-ups');
 expect(writes).toBe(1);expect(recoveries).toBe(1);
 await expect(page.getByRole('button',{name:'Refresh overdue reviews'})).toBeEnabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager records a performed inspection from the exact overdue review and retries a lost receipt once',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),asOf='2026-02-12',dueOn='2026-02-10';
 const observation='Observed a loose bracket; inspection performed, repair remains needed.';
 let puts=0,done=false;
 await installBundle(context,({path,method,headers,body,query})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/missed-exceptions/queue'){
   expect(method).toBe('GET');
   return {status:200,body:{asOf,hasMore:false,items:done?[]:[
    {planId,unitId,unitLabel:'Synthetic · A-17',assetLabel:'Gate latch',dueOn,reviewDue:asOf},
   ]}};
  }
  if(path===''&&method==='GET'){
   expect(Object.fromEntries(query)).toEqual({unitId,dueOn,asOf,reviewDue:asOf});
   return {status:200,body:{currentDue:dueOn,today:asOf,inspectionInstructions:'Inspect all brackets and the latch.',
    exceptions:[{originalDue:dueOn,reviewDue:asOf,reason:'Retain the original missed-inspection receipt.',recordedAt:asOf+'T05:00:00Z'}]}};
  }
  if(path==='/'+dueOn+'/inspection-completion'&&method==='PUT'){
   puts++;
   expect(body).toEqual({unitId,asOf,reviewDue:asOf,inspectionPerformed:true,observation});
   done=true;
   if(puts===1)return {status:201,abort:true};
   return {status:200,body:{created:false,check:{dueOn,completedAt:asOf+'T11:00:00Z',observation},plan:{id:planId,unitId,nextDue:'2026-02-24'}}};
  }
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 const refresh=queue.getByRole('button',{name:'Refresh overdue reviews'});
 await queue.getByRole('button',{name:'Open review for Gate latch, Synthetic · A-17',exact:true}).click();
 await expect(queue.getByText('Inspect all brackets and the latch.')).toBeVisible();
 const confirm=queue.getByRole('checkbox',{name:'I performed this exact inspection.'});
 const save=queue.getByRole('button',{name:'Record performed inspection'});
 await expect(save).toBeDisabled();
 await queue.getByLabel('Actual inspection observation').fill(observation);
 await expect(save).toBeDisabled();
 expect(puts).toBe(0);
 await confirm.check();
 await save.click();
 await expect(queue.getByRole('alert')).toContainText('Could not confirm whether the inspection was recorded');
 await expect(refresh).toBeDisabled();
 await expect(queue.getByLabel('Show overdue reviews')).toBeDisabled();
 await queue.getByRole('button',{name:'Retry the same inspection observation'}).click();
 await expect(queue.getByText('Inspection for 2026-02-10 recorded. Current next inspection due 2026-02-24 UTC.')).toBeVisible();
 await expect(queue.getByLabel('Actual inspection observation')).toHaveCount(0);
 await refresh.click();
 await expect(queue.getByText('No current overdue reviews to act on.')).toBeVisible();
 expect(puts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px HOA follow-up refuses an acknowledgement for a different occurrence',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const originalDue='2026-02-10',today='2026-02-12',reviewDue='2026-02-14';
 const reason='Review the exact delayed courtyard gate inspection.';
 let reads=0,puts=0;
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET'){reads++;return {status:200,body:{currentDue:originalDue,today,exceptions:[]}};}
  if(path==='/'+originalDue&&method==='PUT'){
   puts++;expect(body).toEqual({reviewDue,reason});
   return {status:201,body:{originalDue:'2026-02-09',reviewDue,reason,recordedAt:today+'T12:30:00Z'}};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Internal follow-up due date').fill(reviewDue);
 await page.getByLabel('Reason for missed inspection').fill(reason);
 await page.getByRole('button',{name:'Record internal follow-up'}).click();
 await expect(page.getByRole('alert')).toHaveText('Could not verify this exact follow-up receipt. Refresh this inspection before submitting again.');
 await expect(page.getByRole('status')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 await expect(page.getByText(/Inspection 2026-02-09;/)).toHaveCount(0);
 expect([reads,puts]).toEqual([1,1]);
 await page.getByRole('button',{name:'Refresh review'}).click();
 await expect(page.getByLabel('Reason for missed inspection')).toHaveValue('');
 expect([reads,puts]).toEqual([2,1]);
});

test('390px manager separates unset follow-ups from due reviews without rereading or closing an open inspection',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),secondPlan=randomUUID(),asOf='2026-02-12',dueOn='2026-02-10';
 const calls:string[]=[];
 let denied=false;
 await installBundle(context,({path,method,query})=>{
  calls.push(method+' '+path);
  expect(method).toBe('GET');
  if(path==='/missed-exceptions/queue'){
   if(denied)return {status:403};
   return {status:200,body:{asOf,hasMore:true,items:[
    {planId,unitId,unitLabel:'Unit A',assetLabel:'Gate latch',dueOn,reviewDue:null},
    {planId:secondPlan,unitId:randomUUID(),unitLabel:'Unit B',assetLabel:'Sidewalk lights',dueOn,reviewDue:asOf},
   ]}};
  }
  if(path===''){
   expect(Object.fromEntries(query)).toEqual({unitId,dueOn,asOf,reviewDue:'none'});
   return {status:200,body:{currentDue:dueOn,today:asOf,exceptions:[]}};
  }
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 const filter=queue.getByLabel('Show overdue reviews');
 const gate=queue.getByRole('button',{name:'Open review for Gate latch, Unit A',exact:true});
 const lights=queue.getByRole('button',{name:'Open review for Sidewalk lights, Unit B',exact:true});
 await expect(gate).toBeVisible();
 await expect(lights).toBeVisible();
 await expect(filter).toHaveValue('all');
 await filter.focus();
 await page.keyboard.press('ArrowDown');
 await expect(filter).toHaveValue('unset');
 await expect(gate).toBeVisible();
 await expect(lights).toHaveCount(0);
 expect(calls).toEqual(['GET /missed-exceptions/queue']);
 await gate.click();
 const reason=queue.getByLabel('Reason for missed inspection');
 await reason.fill('Keep this draft observation when the list is filtered.');
 await filter.selectOption('scheduled');
 await expect(lights).toBeVisible();
 await expect(gate).toHaveCount(0);
 await expect(reason).toHaveValue('Keep this draft observation when the list is filtered.');
 await expect(queue.getByText('Your open inspection is outside this filter.')).toBeVisible();
 await expect(queue.getByText(/first 50 actionable rows/)).toBeVisible();
 expect(calls).toEqual(['GET /missed-exceptions/queue','GET ']);
 denied=true;
 await queue.getByRole('button',{name:'Refresh overdue reviews'}).click();
 await expect(queue.getByRole('alert')).toContainText('Current HOA manager access is required.');
 await expect(filter).toHaveCount(0);
 await expect(reason).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px HOA manager reads an exact lost follow-up receipt without resubmitting',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const originalDue='2026-02-10',today='2026-02-12',reviewDue='2026-02-14';
 const receipt={originalDue,reviewDue,reason:'Check this exact courtyard gate after parts arrive.',recordedAt:today+'T12:30:00Z'};
 let puts=0,checks=0,saved=false;
 await installBundle(context,({path,method,headers,body,query})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  expect([...query]).toEqual([]);
  if(path===''&&method==='GET')return {status:200,body:{currentDue:originalDue,today,exceptions:saved?[receipt]:[]}};
  if(path==='/'+originalDue&&method==='PUT'){
   puts++;expect(body).toEqual({reviewDue,reason:receipt.reason});saved=true;
   return {status:201,abort:true};
  }
  if(path==='/'+originalDue&&method==='GET'){
   checks++;
   return {status:200,body:checks===1?{...receipt,reason:'Different saved reason from another request.'}:receipt};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Internal follow-up due date').fill(reviewDue);
 await page.getByLabel('Reason for missed inspection').fill(receipt.reason);
 await page.getByRole('button',{name:'Record internal follow-up'}).click();
 const check=page.getByRole('button',{name:'Check for the saved follow-up'});
 await expect(check).toBeVisible();
 expect([puts,checks]).toEqual([1,0]);
 await check.click();
 await expect(page.getByRole('alert')).toContainText('Could not verify this exact follow-up receipt');
 await expect(page.getByText('Different saved reason from another request.')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 await check.click();
 await expect(page.getByRole('status')).toHaveText('Saved follow-up verified for 2026-02-14.');
 await expect(check).toHaveCount(0);
 expect([puts,checks]).toEqual([1,2]);
});

test('390px HOA manager reads back a performed inspection without repeating its write',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),asOf='2026-02-12',dueOn='2026-02-10';
 const observation='Checked the courtyard latch. The upper bracket is loose.';
 let writes=0,reads=0;
 await installBundle(context,({path,method,headers,body,query})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/missed-exceptions/queue')return {status:200,body:{asOf,hasMore:false,items:[
   {planId,unitId,unitLabel:'Synthetic · A-17',assetLabel:'Gate latch',dueOn,reviewDue:null},
  ]}};
  if(path===''&&method==='GET')return {status:200,body:{currentDue:dueOn,today:asOf,exceptions:[],inspectionInstructions:'Inspect latch and bracket.'}};
  if(path==='/'+dueOn+'/inspection-completion'&&method==='PUT'){
   writes++;expect(body).toEqual({unitId,asOf,reviewDue:null,inspectionPerformed:true,observation});
   return {status:201,abort:true};
  }
  if(path==='/'+dueOn+'/inspection-completion'&&method==='GET'){
   reads++;
   expect(Object.fromEntries(query)).toEqual({unitId,asOf,reviewDue:'none'});
   return {status:200,body:{check:{dueOn,completedAt:asOf+'T11:00:00Z',observation:reads===1?'A different observation':observation},
    plan:{id:planId,unitId,nextDue:'2026-02-24'}}};
  }
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 await queue.getByRole('button',{name:'Open review for Gate latch, Synthetic · A-17',exact:true}).click();
 await queue.getByLabel('Actual inspection observation').fill(observation);
 await queue.getByRole('checkbox',{name:'I performed this exact inspection.'}).check();
 await queue.getByRole('button',{name:'Record performed inspection'}).click();
 const read=queue.getByRole('button',{name:'Check for the saved inspection'});
 await read.click({timeout:3500});
 await expect(queue.getByRole('alert')).toContainText('No inspection was resubmitted.');
 await expect(queue.getByText(/Current next inspection due/)).toHaveCount(0);
 await expect(queue.getByRole('button',{name:'Refresh overdue reviews'})).toBeDisabled();
 await read.click();
 await expect(queue.getByText('Saved inspection for 2026-02-10 verified. Current next inspection due 2026-02-24 UTC.')).toBeVisible();
 await expect(read).toHaveCount(0);
 expect(reads).toBe(2);expect(writes).toBe(1);
});

test('390px manager finds a loaded overdue inspection by unit and asset without writes',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),asOf='2026-02-12',dueOn='2026-02-10';
 let queueReads=0;
 await installBundle(context,({path,method,query})=>{
  expect(method).toBe('GET');
  if(path==='/missed-exceptions/queue'){
   queueReads++;
   return {status:200,body:{asOf,hasMore:true,items:[
    {planId,unitId,unitLabel:'Courtyard A-17',assetLabel:'Gate latch',dueOn,reviewDue:null},
    {planId:randomUUID(),unitId:randomUUID(),unitLabel:'Courtyard B-18',assetLabel:'Gate latch',dueOn,reviewDue:null},
   ]}};
  }
  expect(path).toBe('');
  expect(Object.fromEntries(query)).toEqual({unitId,dueOn,asOf,reviewDue:'none'});
  return {status:200,body:{currentDue:dueOn,today:asOf,exceptions:[]}};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 const search=queue.getByRole('searchbox',{name:'Search loaded reviews'});
 await search.fill('B-19');
 await expect(queue.getByText('No loaded reviews match this search and filter.')).toBeVisible();
 await expect(queue.getByText(/first 50 actionable rows/)).toBeVisible();
 await search.fill(' a-17  LATCH ');
 await expect(queue.getByRole('button',{name:/Open review for/})).toHaveCount(1);
 await queue.getByRole('button',{name:'Open review for Gate latch, Courtyard A-17',exact:true}).click();
 await expect(queue.getByLabel('Internal follow-up due date')).toBeVisible();
 await queue.getByRole('button',{name:'Clear review search'}).click();
 await expect(search).toBeFocused();
 await expect(queue.getByRole('button',{name:/Open review for/})).toHaveCount(2);
 expect(queueReads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px HOA keeps a lost follow-up tied to the open occurrence until verified',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unitId=randomUUID(),otherPlan=randomUUID(),asOf='2026-02-12',dueOn='2026-02-10';
 const receipt={originalDue:dueOn,reviewDue:'2026-02-14',reason:'Recheck the gate when the replacement latch arrives.',recordedAt:asOf+'T13:00:00Z'};
 let queueReads=0,writes=0,reads=0;
 await installBundle(context,({path,method,body,query})=>{
  if(path==='/missed-exceptions/queue'){
   queueReads++;
   return {status:200,body:{asOf,hasMore:false,items:[
    {planId,unitId,unitLabel:'Courtyard A-17',assetLabel:'Gate latch',dueOn,reviewDue:null},
    {planId:otherPlan,unitId,unitLabel:'Courtyard A-17',assetLabel:'Walkway lights',dueOn,reviewDue:null},
   ]}};
  }
  if(path===''&&method==='GET')return {status:200,body:{currentDue:dueOn,today:asOf,exceptions:[]}};
  if(path==='/'+dueOn&&method==='PUT'){
   writes++;expect(body).toEqual({reviewDue:receipt.reviewDue,reason:receipt.reason});
   return {status:201,abort:true};
  }
  if(path==='/'+dueOn&&method==='GET'){
   reads++;expect([...query]).toEqual([['unitId',unitId]]);
   return {status:200,body:reads===1?{...receipt,reason:'Wrong occurrence evidence.'}:receipt};
  }
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');
 const queue=page.getByRole('region',{name:'Cross-unit missed inspection queue'});
 await queue.getByRole('button',{name:/Open review for Gate latch/}).click();
 await queue.getByLabel('Internal follow-up due date').fill(receipt.reviewDue);
 await queue.getByLabel('Reason for missed inspection').fill(receipt.reason);
 await queue.getByRole('button',{name:'Record internal follow-up'}).click();
 const check=queue.getByRole('button',{name:'Check for the saved follow-up'});
 const refresh=queue.getByRole('button',{name:'Refresh overdue reviews'});
 const other=queue.getByRole('button',{name:/Open review for Walkway lights/});
 await expect(check).toBeVisible();
 await expect(refresh).toBeDisabled();
 await expect(other).toBeDisabled();
 await check.click();
 await expect(queue.getByRole('alert')).toContainText('No follow-up was resubmitted.');
 await expect(refresh).toBeDisabled();
 await expect(other).toBeDisabled();
 await check.click();
 await expect(queue.getByText('Saved follow-up verified for 2026-02-14.')).toBeVisible();
 await expect(refresh).toBeEnabled();
 expect([queueReads,writes,reads]).toEqual([1,1,2]);
});

test('390px manager records separate actually performed overdue inspections and verifies original completion round',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const asOf='2026-12-29',items=[{planId:randomUUID(),unitId:randomUUID(),unitLabel:'North unit',assetLabel:'Gate A',dueOn:'2026-12-24',reviewDue:null},{planId:randomUUID(),unitId:randomUUID(),unitLabel:'South unit',assetLabel:'Pump B',dueOn:'2026-12-25',reviewDue:asOf}];
 const reviewed=items.map((r,i)=>({...r,sourceDigest:String(i+1).repeat(64),intervalDays:14,checkScope:'Actual physical inspection scope '+i}));let writes=0,reads=0,command:any,receipts:any;
 await installBundle(context,({path,method,body})=>{
  if(path==='/missed-exceptions/queue'&&method==='GET')return {status:200,body:{asOf,hasMore:false,items:writes?[]:items}};
  if(path==='/missed-exceptions/completion-round/review'&&method==='POST')return {status:200,body:{asOf,rows:reviewed}};
  if(path==='/missed-exceptions/completion-round'&&method==='PUT'){writes++;command=body;expect(command.eachPerformedConfirmed).toBe(true);
   expect(command.rows.map((r:any)=>[r.planId,r.observation,r.reviewDue])).toEqual(items.map((r,i)=>[r.planId,'Separate performed check '+i,r.reviewDue]));
   receipts=command.rows.map((r:any,i:number)=>({...r,completedAt:'2026-12-29T12:00:00Z',nextDue:i===0?'2027-01-07':'2027-01-08'}));return {status:201,abort:true};}
  if(path==='/missed-exceptions/completion-round/recover'&&method==='POST'){reads++;expect(body).toEqual(command);return {status:200,body:{created:false,receipts}};}
  return {status:404};
 },'queue');
 await page.goto(origin+'/portal');const section=page.getByRole('region',{name:'Complete separate overdue field inspections'});await section.getByRole('button',{name:'Record performed overdue inspection round'}).click();
 for(const item of items)await section.getByRole('checkbox',{name:new RegExp(item.assetLabel)}).check();
 await section.getByRole('button',{name:'Review exact inspections for completion'}).click();const form=section.getByRole('form',{name:'Separate performed overdue inspections'});
 for(let i=0;i<items.length;i++){const group=form.getByRole('group',{name:items[i].assetLabel});await group.getByLabel('Separate observed result').fill('Separate performed check '+i);await group.getByLabel('I personally performed this exact inspection.').check();}
 await form.getByLabel('Each separate overdue inspection was actually performed.').check();await form.getByRole('button',{name:'Record each performed overdue inspection'}).click();await section.getByRole('button',{name:'Check saved inspection round'}).click();
 await expect(section.getByText('Verified 2 separately performed inspections.')).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
