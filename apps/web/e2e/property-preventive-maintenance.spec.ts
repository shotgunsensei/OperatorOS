import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47811';
const root='/api/modules/hoa-property-management/preventive-maintenance';
const tenantId=randomUUID();
const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyPreventiveMaintenance from './PropertyPreventiveMaintenance';
      createRoot(document.getElementById('root')!).render(<PropertyPreventiveMaintenance tenantId={${JSON.stringify(tenantId)}}/>);`,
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
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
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
  page.on('response',response=>{if(response.url()===origin+root)access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Preventive fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('manager records due inspection, recovers a lost completion response, and sees next due date',async({page,context})=>{
  const id=randomUUID();
  const plan={id,unitId:unit.id,assetLabel:'Shared gate',checkScope:'Inspect the exterior latch and note observed condition.',
    intervalDays:14,firstDue:'2026-12-12',nextDue:'2026-12-12',timing:'overdue'};
  const observation='Latch moved freely during the fictional check.';
  let pending:{path:string;body:unknown}|null=null;
  let accepted=0;
  await installBundle(context,({path,method,headers,body})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path===''&&method==='GET')return {status:200,body:{plans:accepted?[{...plan,timing:'upcoming',nextDue:'2026-12-26'}]:[plan],units:[unit]}};
    if(path==='/'+id+'/completions/2026-12-12'&&method==='PUT'){
      if(!pending){pending={path,body};accepted++;return {status:200,abort:true};}
      expect({path,body}).toEqual(pending);
      return {status:200,body:{check:{dueOn:'2026-12-12',completedAt:'2026-12-13T00:00:00Z',observation},plan:{...plan,nextDue:'2026-12-26'}}};
    }
    if(path==='/'+id+'/completions'&&method==='GET'){
      return {status:200,body:{checks:accepted?[{dueOn:'2026-12-12',completedAt:'2026-12-13T00:00:00Z',observation}]:[]}};
    }
    return {status:404};
  });
  await openFixture(page);
  await expect(page.getByRole('combobox',{name:'Property unit',exact:true})).toBeVisible();
  await expect(page.getByText('Overdue',{exact:true})).toBeVisible();
  await page.getByLabel('Inspection observation',{exact:true}).fill(observation);
  await page.getByRole('button',{name:'Record inspection for 2026-12-12',exact:true}).click();
  await expect(page.getByLabel('Inspection observation',{exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Retry the same completion',exact:true}).click();
  await expect(page.getByText('Inspection recorded. Next due 2026-12-26.',{exact:true})).toBeVisible();
  await expect(page.getByText('Upcoming',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Inspection observation',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'View completed inspections',exact:true}).click();
  await expect(page.getByText(new RegExp(observation.replace(/\.$/,'')))).toBeVisible();
  expect(accepted).toBe(1);
});

test('390px property manager filters due inspections by exact unit without changing schedules',async({page,context})=>{
  const other={id:randomUUID(),name:'Synthetic Pines · B-18'};
  const plan=(unitId:string,assetLabel:string,timing:string)=>({id:randomUUID(),unitId,assetLabel,
    checkScope:'Check the latch and hinges.',intervalDays:14,firstDue:'2026-12-12',nextDue:'2026-12-12',timing});
  const due=plan(unit.id,'Access gate','overdue'),future=plan(unit.id,'Roof vent','upcoming'),adjacent=plan(other.id,'Access gate','due');
  let reads=0;
  const writes:string[]=[];
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(method!=='GET')writes.push(method);
    if(path!=='')return {status:404};
    ++reads;
    return {status:200,body:{plans:[due,future,adjacent],units:reads===1?[unit,other]:[other]}};
  });
  await page.setViewportSize({width:390,height:844});
  await openFixture(page);
  const region=page.getByRole('region',{name:'Inspection schedule filters'});
  const select=region.getByLabel('Filter inspection schedules by unit');
  await select.selectOption(unit.id,{timeout:3500});
  await expect(page.getByRole('article',{name:'Access gate',exact:true})).toHaveCount(1);
  await expect(page.getByRole('article',{name:'Access gate',exact:true})).toContainText(unit.name);
  await expect(page.getByRole('article',{name:'Roof vent',exact:true})).toBeVisible();
  await region.getByRole('button',{name:'Due or overdue only'}).click();
  await expect(page.getByRole('article',{name:'Roof vent',exact:true})).toHaveCount(0);
  expect(reads).toBe(1);
  await page.getByRole('button',{name:'Refresh inspection queue'}).click();
  await expect(region.getByText('The selected unit is no longer in this queue.',{exact:true})).toBeVisible();
  await expect(page.getByRole('article',{name:'Access gate',exact:true})).toHaveCount(0);
  await region.getByRole('button',{name:'Clear schedule filters'}).click();
  await expect(page.getByRole('article',{name:'Access gate',exact:true}).filter({hasText:other.name})).toBeVisible();
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager finds an asset by name without widening due or unit scope',async({page,context})=>{
  const other={id:randomUUID(),name:'Synthetic Pines · B-18'};
  const plan=(unitId:string,assetLabel:string,timing:string)=>({id:randomUUID(),unitId,assetLabel,
    checkScope:'Do not search the roof latch notes.',intervalDays:14,firstDue:'2026-12-12',nextDue:'2026-12-12',timing});
  const plans=[plan(unit.id,'North roof vent','due'),plan(unit.id,'South roof vent','upcoming'),
    plan(other.id,'Roof vent at loading bay','overdue'),plan(unit.id,'Access gate','overdue')];
  const writes:string[]=[];
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(method!=='GET')writes.push(method);
    if(path==='/missed-exceptions/access')return {status:200,body:{enabled:false}};
    return path===''?{status:200,body:{plans,units:[unit,other]}}:{status:404};
  });
  await page.setViewportSize({width:390,height:844});
  await openFixture(page);
  const region=page.getByRole('region',{name:'Inspection schedule filters'});
  const search=region.getByRole('searchbox',{name:'Find an inspection asset'});
  await search.fill('  ROOF  VENT  ',{timeout:3500});
  await expect(page.getByRole('article')).toHaveCount(3);
  await expect(page.getByRole('article',{name:'Access gate',exact:true})).toHaveCount(0);
  await region.getByLabel('Filter inspection schedules by unit').selectOption(unit.id);
  await region.getByRole('button',{name:'Due or overdue only'}).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article',{name:'North roof vent',exact:true})).toBeVisible();
  await search.fill('notes');
  await expect(page.getByText('No schedules match these filters.',{exact:true})).toBeVisible();
  await region.getByRole('button',{name:'Clear schedule filters'}).click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('article')).toHaveCount(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(writes).toEqual([]);
});

test('390px manager rejects a receipt for a different inspection and retries the same occurrence',async({page,context})=>{
  const id=randomUUID(), otherId=randomUUID(), dueOn='2026-12-12', nextDue='2026-12-26';
  const observation='Exterior latch held under the routine test.';
  const plan={id,unitId:unit.id,assetLabel:'Loading gate',checkScope:'Check the latch and hinges.',
    intervalDays:14,firstDue:dueOn,nextDue:dueOn,timing:'overdue'};
  const attempts:{path:string;body:unknown}[]=[];
  const check={dueOn,completedAt:'2026-12-13T00:00:00Z',observation};
  let reads=0;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET'){
      reads++;
      return {status:200,body:{plans:[attempts.length===3?{...plan,nextDue,timing:'upcoming'}:plan],units:[unit]}};
    }
    if(method==='PUT'){
      attempts.push({path,body});
      return {status:200,body:{check:attempts.length===2?{...check,observation:'Another inspection note.'}:check,
        plan:{...plan,id:attempts.length===1?otherId:id,nextDue}}};
    }
    return {status:404};
  });
  await page.setViewportSize({width:390,height:844});
  await openFixture(page);
  await page.getByLabel('Inspection observation',{exact:true}).fill('  '+observation+'  ');
  await page.getByRole('button',{name:'Record inspection for '+dueOn,exact:true}).click();
  const retry=page.getByRole('button',{name:'Retry the same completion',exact:true});
  await expect(retry).toBeVisible({timeout:3500});
  await expect(page.getByText(/Inspection recorded/)).toHaveCount(0);
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(page.getByText(/Inspection recorded/)).toHaveCount(0);
  expect(reads).toBe(1);
  await retry.click();
  await expect(page.getByText('Inspection recorded. Next due '+nextDue+'.',{exact:true})).toBeVisible();
  expect(attempts).toEqual(Array.from({length:3},()=>({path:'/'+id+'/completions/'+dueOn,body:{observation:'  '+observation+'  '}})));
});

test('390px manager verifies the exact newly created inspection schedule without creating another',async({page,context})=>{
  const firstDue='2027-01-12', asset='South loading gate', scope='Check both hinges and the latch.';
  const attempts:{path:string;body:unknown}[]=[];
  let saved:Record<string,unknown>|undefined;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{plans:saved?[saved]:[],units:[unit]}};
    if(method!=='PUT')return {status:404};
    attempts.push({path,body});
    saved={id:path.slice(1),unitId:unit.id,assetLabel:asset,checkScope:scope,intervalDays:14,firstDue,nextDue:firstDue,timing:'upcoming'};
    if(attempts.length===1)return {status:200,body:{...saved,id:randomUUID()}};
    if(attempts.length===2)return {status:200,body:{...saved,firstDue:'2027-01-13'}};
    return {status:200,body:saved};
  });
  await page.setViewportSize({width:390,height:844});
  await openFixture(page);
  await page.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Asset name',{exact:true}).fill('  '+asset+'  ');
  await page.getByLabel('What to inspect',{exact:true}).fill('  '+scope+'  ');
  await page.getByLabel('Repeat every (days)',{exact:true}).fill('14');
  await page.getByLabel('First due date',{exact:true}).fill(firstDue);
  const create=page.getByRole('button',{name:'Create schedule',exact:true});
  await create.click();
  const retry=page.getByRole('button',{name:'Retry the same schedule',exact:true});
  await expect(retry).toBeVisible();
  await expect(create).toBeDisabled();
  await expect(page.getByLabel('Asset name',{exact:true})).toHaveValue('  '+asset+'  ');
  await expect(page.getByText(/Schedule created/)).toHaveCount(0);
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(page.getByText(/Schedule created/)).toHaveCount(0);
  await retry.click();
  await expect(page.getByText('Schedule created. First inspection due '+firstDue+'.',{exact:true})).toBeVisible();
  await expect(page.getByRole('article',{name:asset,exact:true})).toBeVisible();
  await expect(create).toBeEnabled();
  expect(attempts).toEqual(Array.from({length:3},()=>attempts[0]));
  expect(attempts[0].body).toEqual({unitId:unit.id,assetLabel:'  '+asset+'  ',checkScope:'  '+scope+'  ',intervalDays:14,firstDue});
});

test('390px preventive field worksheet is exact, fresh, filtered and never records an inspection',async({page,context})=>{
 const other={id:randomUUID(),name:'Other unit'};
 const make=(unitId:string,assetLabel:string,timing:string)=>({id:randomUUID(),unitId,assetLabel,
  checkScope:'Check <latch>.',intervalDays:14,firstDue:'2026-12-12',nextDue:'2026-12-12',timing});
 const gate=make(unit.id,'Access gate','due'),otherGate=make(other.id,'Other unit gate','overdue'),future=make(unit.id,'Future gate','upcoming');
 let reads=0;const writes:string[]=[];
 await installBundle(context,({path,method,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(method!=='GET')writes.push(method);
  if(path==='/missed-exceptions/access')return {status:200,body:{enabled:false}};
  if(path!=='')return {status:404};
  reads++;
  return {status:200,body:{units:[unit,other],plans:[reads===1?gate:{...gate,nextDue:'2026-12-13'},otherGate,future]}};
 });
 await page.setViewportSize({width:390,height:844});await openFixture(page);
 const region=page.getByRole('region',{name:'Inspection schedule filters'});
 await region.getByLabel('Filter inspection schedules by unit').selectOption(unit.id);
 await region.getByRole('searchbox',{name:'Find an inspection asset'}).fill('gate');
 const button=region.getByRole('button',{name:'Download due inspection route (1)'});
 const downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()));
 await button.click();await expect(page.getByRole('alert')).toContainText('The inspection route changed');
 expect(downloads).toEqual([]);
 await expect(page.getByRole('article',{name:'Access gate'})).toContainText('2026-12-13');
 const event=page.waitForEvent('download');await button.click();const download=await event;
 const {readFile}=await import('node:fs/promises');
 const html=await readFile((await download.path())!,'utf8');
 expect(html).toContain('2026-12-13');expect(html).toContain('Check &lt;latch&gt;');
 expect(html).not.toContain('Other unit gate');expect(html).not.toContain('Future gate');
 expect(writes).toEqual([]);expect(reads).toBe(3);
});
