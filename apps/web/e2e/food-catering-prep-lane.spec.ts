import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px manager can work one approved prep lane and find its next recorded shortage',async({page})=>{
  const origin='http://127.0.0.1:41959', tenant='synthetic-catering-prep';
  const route='/api/modules/food-truck-ops/register/catering/inquiry/quotes/quote/prep-readiness';
  const reviewedAt='2027-06-01T09:00:00.000Z';
  const matchCode='2ac4baf45c18';
  const report={matchCode,serviceAt:'2027-06-01T12:00:00.000Z',dueAt:'2027-06-01T11:00:00.000Z',headcount:20,lines:[
    {lineNo:1,item:'Hot fixture soup',lane:'hot',quantity:20,review:{state:'shortage',shortfall:3,revision:1,reviewedAt}},
    {lineNo:2,item:'Cold fixture salad',lane:'cold',quantity:20,review:{state:'ready',shortfall:null,revision:2,reviewedAt}},
    {lineNo:3,item:'Cold fixture dressing',lane:'cold',quantity:20,review:{state:'shortage',shortfall:2,revision:1,reviewedAt}},
    {lineNo:4,item:'Fixture labels',lane:'pack',quantity:20,review:null},
  ]};
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/FoodTruckCateringReadiness';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Readiness tenant={${JSON.stringify(tenant)}} inquiry="inquiry" quote="quote"/>);
  `},bundle:true,write:false,outfile:'catering-prep-lane.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const methods:string[]=[];
  let denySheet=false,mismatched=false,staleCount=false;
  let altered:'line'|'quantity'|'window'|'short'|'fresh'|null=null;
  await page.route('**/*',routeHandler=>{
    const req=routeHandler.request(),url=new URL(req.url());
    if(url.origin!==origin)return routeHandler.abort();
    if(url.pathname==='/')return routeHandler.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname===route+'/lane-sheet/cold'){
      methods.push(req.method());
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      return denySheet?routeHandler.fulfill({status:404,json:{error:'Prep evidence unavailable'}}):
        routeHandler.fulfill({json:{lane:'cold',matchCode:mismatched?'afbe3218c1ab':matchCode,dueAt:altered==='window'?'2027-06-01T10:45:00.000Z':report.dueAt,serviceAt:report.serviceAt,lines:[
          {lineNo:2,quantity:20,state:'ready',shortfall:null},
          ...(altered==='short'?[]:[{lineNo:altered==='line'?4:3,quantity:altered==='quantity'?19:20,
            state:altered==='fresh'?'ready':'shortage',shortfall:altered==='fresh'?null:2}]),
        ],contact:'DO NOT EXPORT',price:9999}});
    }
    if(url.pathname===route){
      methods.push(req.method());
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      return routeHandler.fulfill({json:staleCount?{...report,matchCode:'afbe3218c1ab'}:report});
    }
    return routeHandler.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const prep=page.getByRole('region',{name:'Manager prep readiness'});
  await prep.getByRole('button',{name:'Load prep readiness'}).click();
  await expect(prep.getByRole('article')).toHaveCount(4);
  await prep.getByRole('button',{name:'Cold prep',exact:true}).click();
  await expect(prep.getByRole('button',{name:'Cold prep',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(prep.getByRole('article')).toHaveCount(2);
  await expect(prep.getByText('2 prep lines: 1 ready, 1 shortage, 0 need review.')).toBeVisible();
  await expect(prep.getByRole('heading',{name:'Hot fixture soup'})).toHaveCount(0);
  const statusFilter=prep.getByLabel('Filter prep lines by status');
  await statusFilter.selectOption('ready');
  await expect(prep.getByRole('article')).toHaveCount(1);
  await expect(prep.getByRole('heading',{name:'Cold fixture salad'})).toBeVisible();
  await expect(prep.getByText('1 of 2 lines shown. Lane counts and tally cover every line in this lane.')).toBeVisible();
  expect(methods).toEqual(['GET']);
  await prep.getByRole('button',{name:'Review next shortage',exact:true}).click();
  await expect(prep.getByRole('heading',{name:'Cold fixture dressing'})).toBeFocused();
  await expect(statusFilter).toHaveValue('all');
  await expect(prep.getByRole('status')).toContainText('First recorded shortage in Cold prep');
  await prep.getByRole('button',{name:'Packing',exact:true}).click();
  await expect(prep.getByRole('article')).toHaveCount(1);
  await prep.getByRole('button',{name:'Review next shortage',exact:true}).click();
  await expect(prep.getByRole('status')).toContainText('No recorded shortages in Packing');
  await expect(prep.getByText('1 prep line: 0 ready, 0 shortages, 1 needs review.')).toBeVisible();
  const nextCount=prep.getByRole('button',{name:'Count next unreviewed line',exact:true});
  await expect(nextCount).toBeVisible({timeout:3000});
  await nextCount.click();
  const labels=prep.getByRole('article',{name:'Fixture labels prep readiness',exact:true});
  const count=labels.getByLabel('Counted ready portions');
  await expect(count).toBeFocused();
  await expect(count).toHaveValue('');
  await expect(prep.getByRole('status')).toContainText('First line needing a count in Packing');
  await count.fill('7');
  await statusFilter.selectOption('ready');
  await expect(prep.getByRole('article')).toHaveCount(0);
  await expect(prep.getByText('No approved prep lines match this status in the selected lane.')).toBeVisible();
  await statusFilter.selectOption('needs_review');
  await expect(count).toHaveValue('7');
  await prep.getByRole('button',{name:'Cold prep',exact:true}).click();
  await expect(prep.getByRole('article')).toHaveCount(0);
  await prep.getByRole('button',{name:'Packing',exact:true}).click();
  await expect(count).toHaveValue('7');
  await nextCount.click();
  await expect(count).toBeFocused();
  await expect(count).toHaveValue('7');
  await prep.getByRole('button',{name:'Cold prep',exact:true}).click();
  await nextCount.click();
  await expect(prep.getByRole('status')).toContainText('No lines are awaiting a new count in Cold prep');
  expect(methods).toEqual(['GET','GET','GET','GET','GET','GET']);
  await expect(prep.getByText('Approved prep match code: '+matchCode)).toBeVisible();
  await statusFilter.selectOption('ready');
  const saved=page.waitForEvent('download');
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  const download=await saved;
  expect(download.suggestedFilename()).toBe('catering-prep-cold.txt');
  let content='';
  for await (const chunk of await download.createReadStream())content+=chunk;
  expect(content).toContain('Approved line #3 | Planned 20 | Shortage: 2 missing');
  expect(content).toContain('Prep due 2027-06-01 11:00 UTC');
  expect(content).toContain('Approved prep match code: '+matchCode);
  expect(content).not.toMatch(/DO NOT EXPORT|9999|fixture salad|Hot prep/);
  altered='fresh';
  const [updated]=await Promise.all([page.waitForEvent('download'),prep.getByRole('button',{name:'Download selected lane tally'}).click()]);
  let refreshed='';
  for await(const chunk of await updated.createReadStream())refreshed+=chunk;
  expect(refreshed).toContain('Approved line #3 | Planned 20 | Ready');
  altered=null;
  mismatched=true;
  let duplicateDownload=false;
  page.on('download',()=>{duplicateDownload=true;});
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  await expect(prep.getByRole('alert')).toContainText('The tally does not match the loaded approved prep brief.');
  mismatched=false;
  for(const problem of ['line','quantity','window','short'] as const){
    altered=problem;
    await prep.getByRole('button',{name:'Download selected lane tally'}).click();
    await expect(prep.getByRole('alert')).toContainText('Could not verify the selected prep lane.');
  }
  denySheet=true;
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  await expect(prep.getByRole('alert')).toContainText('Prep evidence unavailable');
  expect(duplicateDownload).toBe(false);
  staleCount=true;
  await nextCount.click();
  await expect(prep.getByRole('alert')).toContainText('Could not verify the approved prep lines');
  await expect(prep.getByRole('article')).toHaveCount(0);
  expect(methods.every(method=>method==='GET')).toBe(true);
  await expect.poll(()=>prep.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('390px measured catering portions save exact ready or shortage on one approved line',async({page},info)=>{
  const origin='http://127.0.0.1:41998',tenant='synthetic-catering-count';
  const route='/api/modules/food-truck-ops/register/catering/inquiry/quotes/quote/prep-readiness';
  const reviewedAt='2027-06-01T09:00:00.000Z';
  type Review={state:'ready'|'shortage';shortfall:number|null;revision:number;reviewedAt:string};
  let review:Review|null=null,competing=false,revoked=false;
  const writes:{path:string;body:{state:'ready'|'shortage';revision:number;shortfall?:number}}[]=[];
  const seen=new Map<string,Review>();
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/FoodTruckCateringReadiness';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Readiness tenant={${JSON.stringify(tenant)}} inquiry="inquiry" quote="quote"/>);
  `},bundle:true,write:false,outfile:'catering-counted-prep.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',r=>{
    const req=r.request(), url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="background:#171a21;color:white;font:16px system-ui"><div id="root"></div></body>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===route&&req.method()==='GET')return r.fulfill({json:{
      matchCode:'2ac4baf45c18',serviceAt:'2027-06-01T12:00:00.000Z',dueAt:'2027-06-01T11:00:00.000Z',headcount:20,lines:[
        {lineNo:1,item:'Fixture soup',lane:'hot',quantity:20,review},
        {lineNo:2,item:'Fixture salad',lane:'cold',quantity:20,review:null},
      ],
    }});
    if(url.pathname.startsWith(route+'/1/')&&req.method()==='PUT'){
      const body=req.postDataJSON(),prior=seen.get(url.pathname);
      writes.push({path:url.pathname,body});
      if(revoked)return r.fulfill({status:403,json:{code:'TENANT_MODULE_WRITE_ACCESS_REQUIRED'}});
      if(prior)return r.fulfill({status:200,json:prior});
      if(competing){
        competing=false;review={state:'shortage',shortfall:1,revision:3,reviewedAt};
        return r.fulfill({status:409,json:{code:'CATERING_PREP_VERSION',error:'Prep review changed.'}});
      }
      review={state:body.state,shortfall:body.shortfall??null,revision:body.revision+1,reviewedAt};
      seen.set(url.pathname,review);
      if(body.shortfall===20)return r.abort();
      return r.fulfill({status:201,json:review});
    }
    return r.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  const prep=page.getByRole('region',{name:'Manager prep readiness'});
  await prep.getByRole('button',{name:'Load prep readiness'}).click();
  await prep.getByRole('button',{name:'Hot prep',exact:true}).click();
  const item=prep.getByRole('article',{name:'Fixture soup prep readiness',exact:true});
  const desk=item.getByRole('form',{name:'Record counted portions for Fixture soup',exact:true});
  const open=()=>item.getByText('Record counted portions',{exact:true}).click();
  const count=desk.getByLabel('Counted ready portions',{exact:true});
  const submit=desk.getByRole('button',{name:'Save counted portions',exact:true});
  await open();
  await expect(count).toHaveValue('');
  await count.fill('21');await expect(submit).toBeDisabled();expect(writes).toEqual([]);
  await count.fill('12');await expect(desk.getByText('12 ready · 8 missing',{exact:true})).toBeVisible();
  await desk.screenshot({path:info.outputPath('prep-count-390px.png')});
  await submit.click();await expect(item.getByText('Shortage: 8 missing · Revision 1',{exact:true})).toBeVisible();
  await open();await expect(count).toHaveValue('');await count.fill('0');await submit.click();
  await expect(count).toBeDisabled();
  await prep.getByRole('button',{name:'Retry original prep review',exact:true}).click();
  await expect(item.getByText('Shortage: 20 missing · Revision 2',{exact:true})).toBeVisible();
  await open();await count.fill('20');competing=true;await submit.click();
  await expect(item.getByText('Shortage: 1 missing · Revision 3',{exact:true})).toBeVisible();
  await open();await expect(count).toHaveValue('');await count.fill('20');
  await expect(desk.getByText('20 ready · 0 missing',{exact:true})).toBeVisible();
  await submit.click();await expect(item.getByText('Ready · Revision 4',{exact:true})).toBeVisible();
  await open();await count.fill('10');revoked=true;
  await submit.click();
  await expect(item).toHaveCount(0);
  await expect(prep.getByRole('button',{name:'Retry original prep review',exact:true})).toHaveCount(0);
  expect(writes.map(w=>w.body)).toEqual([
    {state:'shortage',revision:0,shortfall:8},{state:'shortage',revision:1,shortfall:20},
    {state:'shortage',revision:1,shortfall:20},{state:'ready',revision:2},{state:'ready',revision:3},
    {state:'shortage',revision:4,shortfall:10},
  ]);
  expect(writes[1]).toEqual(writes[2]);
  expect(writes[3].path).not.toBe(writes[4].path);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px catering checks a saved deposit target without repeating an ambiguous write',async({page})=>{
  const origin='http://127.0.0.1:41959',tenant='catering-deposit-fixture';
  const path='/api/modules/food-truck-ops/register/catering/inquiry/quotes/quote/deposit-plan';
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Deposit from './src/components/industry/FoodTruckCateringDepositPlan';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<Deposit tenant="${tenant}" inquiry="inquiry" quote="quote" subtotal={12500}/>);
  `},bundle:true,write:false,outfile:'deposit-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const target={quoteId:'quote',quoteSubtotalCents:12500,depositTargetCents:5045,postTargetSubtotalCents:7455,revision:1,
    dueAt:'2027-06-01T10:30:00.000Z',reference:'FIXTURE-01',recordedAt:'2027-05-01T11:00:00.000Z'};
  let writes=0,reads=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path&&req.method()==='GET'){
      reads++;
      const plan=reads===1?null:reads===2?{...target,reference:'UNRELATED-01'}:target;
      return route.fulfill({json:{quoteId:'quote',quoteSubtotalCents:12500,serviceAt:'2027-06-01T12:00:00.000Z',
        asOf:'2027-05-01T11:00:00.000Z',status:plan?'planning_only':'not_reviewed',plan,priorRevisions:[],
        actualOutstandingCents:null,recordedReceivedCents:null}});
    }
    if(url.pathname.startsWith(path+'/')&&req.method()==='PUT'){
      writes++;
      expect(req.postDataJSON()).toEqual({expectedRevision:0,expectedSubtotalCents:12500,depositTargetCents:5045,
        dueAt:target.dueAt,reference:target.reference,reviewOnly:true});
      return route.fulfill({status:201,json:{...target,reference:'UNRELATED-01'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Internal deposit target',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Internal deposit target'});
  await desk.getByRole('button',{name:'Load deposit plan'}).click();
  const form=desk.getByRole('form',{name:'Review internal deposit target'});
  await form.getByLabel('Deposit target (dollars)').fill('50.45');
  await form.getByLabel('Target date/time (UTC, not local)').fill('2027-06-01T10:30');
  await form.getByLabel('Internal review reference').fill('fixture-01');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Save reviewed deposit target'}).click();
  await expect(desk.getByRole('alert')).toContainText('Could not verify the exact deposit target',{timeout:3500});
  const readback=desk.getByRole('button',{name:'Check saved deposit target'});
  await readback.click();
  await expect(desk.getByRole('alert')).toContainText('Could not verify the exact deposit target');
  await expect(desk.getByText(/UNRELATED-01/)).toHaveCount(0);
  await readback.click();
  await expect(desk.getByRole('status')).toContainText('Verified the saved deposit target.');
  await expect(desk.getByRole('region',{name:'Reviewed deposit targets'})).toContainText('FIXTURE-01');
  expect([writes,reads]).toEqual([1,3]);
});
