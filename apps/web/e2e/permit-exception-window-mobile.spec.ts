import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('Permit staff triage deadline windows on a phone without mixing access across pages',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const origin='https://permit-exception.invalid',tenant='synthetic-tenant',endpoint='/api/modules/permit-warranty/exception-desk';
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ConstructionExceptionDesk} from './src/components/industry/ConstructionExceptionDesk';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')).render(<ConstructionExceptionDesk tenantId="${tenant}" canManage={true} canWrite={true}
      open={row=>document.body.dataset.opened=row.id}/>);
  `},write:false,bundle:true,format:'iife',platform:'browser',outdir:'permit-exception-window-fixture',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const script=built.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
  let manager=true,all=0,paged=0,today=0,permitChecks=0,repairChecks=0,warrantyVersion=3,lastReportDate='';
  let receipt:Record<string,unknown>|undefined,posted=0;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(url.pathname===endpoint+'/triage/claim')return route.fulfill({json:{receipts:receipt?[receipt]:[]}});
    if(url.pathname===endpoint+'/triage'&&request.method()==='POST'){posted++;receipt={...request.postDataJSON(),id:'receipt-one',recordedAt:'2026-12-28T00:00:00Z'};return route.fulfill({status:503,json:{error:'Response lost'}});}
    if(url.pathname===endpoint+'/permit/job/permit-a'){
      expect(request.method()).toBe('GET');
      expect(url.searchParams.get('version')).toBe('7');
      expect(url.searchParams.get('due')).toBe(url.searchParams.get('asOf'));
      if(++permitChecks===1)return route.fulfill({status:409,json:{error:'The permit follow-up changed. Refresh the exception desk.'}});
      return route.fulfill({json:{id:'permit-a',jobId:'job',kind:'permit',version:7,due:url.searchParams.get('due')}});
    }
    if(url.pathname==='/api/modules/permit-warranty/projects/job/inspection-corrections'){
      expect(request.method()).toBe('GET');
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      return route.fulfill({json:{records:++repairChecks===1?[]:[{id:'repair',version:4,status:'assigned',
        data:{projectId:'job',due:lastReportDate}}],capabilities:{manager:false}}});
    }
    if(url.pathname!==endpoint)return route.abort();
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    const params=url.searchParams,asOf=params.get('asOf')!;
    lastReportDate=asOf;
    const through=new Date(Date.parse(asOf+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
    const counts={jobId:'job',jobTitle:'Synthetic job',status:'assigned',sourceReference:null};
    const claim={...counts,id:'claim',title:'Warranty due today',kind:'warranty',status:'reported',version:warrantyVersion,due:asOf,urgency:'due_today'};
    const repair={...counts,id:'repair',title:'My assigned repair',kind:'correction',version:4,due:asOf,urgency:'due_today'};
    if(params.has('afterId')){
      expect(params.get('afterDate')).toBe(asOf);
      paged++;
      if(params.get('afterId')==='claim'){
        expect(params.get('afterRank')).toBe('2');
        const crew={...counts,id:'crew',title:'Blocked crew milestone',sourceReference:'SYN-CREW-183',kind:'crew',due:asOf,urgency:'due_today',status:'blocked',version:5};
        return route.fulfill({json:{asOf,through,manager,rows:[crew],next:{due:asOf,rank:3,id:'crew'}}});
      }
      expect(params.get('afterId')).toBe('crew');
      expect(params.get('afterRank')).toBe('3');
      manager=false;
      return route.fulfill({json:{asOf,through,manager,rows:[repair],next:null}});
    }
    if(params.get('kind')==='permit')return route.fulfill({json:{asOf,through,manager,rows:[{
      ...counts,id:'permit-a',title:'Exact permit',kind:'permit',due:asOf,urgency:'due_today',status:'denied',version:7,
    }],next:null}});
    if(params.get('urgency')==='due_today'){
      today++;expect(params.has('afterId')).toBe(false);
      return route.fulfill({json:{asOf,through,manager,rows:manager?[claim]:[repair],next:null}});
    }
    expect(params.has('urgency')).toBe(false);
    all++;
    return route.fulfill({json:{asOf,through,manager,rows:[manager?claim:repair],next:manager?{due:asOf,rank:2,id:'claim'}:null}});
  });
  await page.goto(origin);
  await page.addScriptTag({content:script});
  const desk=page.getByRole('region',{name:'Cross-job exception desk'});
  const window=desk.getByLabel('Deadline window');
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toBeVisible();
  await desk.getByText('Internal triage and saved history').click();
  await expect(desk.getByText('No saved follow-through.')).toBeVisible();
  await desk.getByLabel('Next action notes').fill('Confirm exact callback owner today');
  await desk.getByRole('button',{name:'Record internal action plan'}).click();
  await expect(desk.getByText('Confirm exact callback owner today')).toBeVisible();
  expect(posted).toBe(1);
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toBeVisible();
  await desk.getByLabel('Show exceptions').selectOption('permit');
  await expect(desk.getByText(/Internal follow-up needed after recorded denial/)).toBeVisible();
  await desk.getByRole('button',{name:'Open Exact permit in Synthetic job'}).click();
  await expect(desk.getByRole('alert')).toContainText('The permit follow-up changed.');
  await expect(desk.getByRole('button',{name:'Open Exact permit in Synthetic job'})).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-opened','permit-a');
  await desk.getByRole('button',{name:'Refresh exceptions'}).click();
  await desk.getByRole('button',{name:'Open Exact permit in Synthetic job'}).click();
  await expect(page.locator('body')).toHaveAttribute('data-opened','permit-a');
  expect(permitChecks).toBe(2);
  await desk.getByLabel('Show exceptions').selectOption('');
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toBeVisible();
  await window.selectOption('due_today');
  await expect.poll(()=>today).toBe(1);
  const openWarranty=desk.getByRole('button',{name:'Open Warranty due today in Synthetic job'});
  await expect(openWarranty).toBeEnabled();
  await expect(desk.getByRole('button',{name:'Load more exceptions'})).toHaveCount(0);
  // The visible date, summary and status are unchanged, but the saved warranty revision moved.
  warrantyVersion=4;
  await openWarranty.click();
  await expect(desk.getByRole('alert')).toContainText('This follow-up changed or is no longer open.',{timeout:2000});
  await expect(page.locator('body')).not.toHaveAttribute('data-opened','claim');
  await expect(openWarranty).toHaveCount(0);
  warrantyVersion=3;
  await desk.getByRole('button',{name:'Refresh exceptions'}).click();
  await openWarranty.click();
  await expect(page.locator('body')).toHaveAttribute('data-opened','claim');
  await window.selectOption('');
  const find=desk.getByRole('searchbox',{name:'Find in loaded exceptions'});
  await find.fill('syn-crew-183');
  await expect(desk.getByText('No loaded exceptions match. More may be available on the next page.')).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Load more exceptions'}).click();
  await expect(desk.getByRole('heading',{name:'Blocked crew milestone'})).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toHaveCount(0);
  await find.fill('synthetic warranty');
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Blocked crew milestone'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Clear exception search'}).click();
  await expect(find).toBeFocused();
  await expect(desk.getByRole('heading',{name:'Blocked crew milestone'})).toBeVisible();
  await desk.getByRole('button',{name:'Open Blocked crew milestone in Synthetic job'}).click();
  await expect(page.locator('body')).toHaveAttribute('data-opened','crew');
  await desk.getByRole('button',{name:'Load more exceptions'}).click();
  await expect(desk.getByRole('alert')).toContainText('Access or the deadline view changed.');
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toHaveCount(0);
  await expect(desk.getByRole('heading',{name:'My assigned repair'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Refresh exceptions'}).click();
  await expect(desk.getByRole('heading',{name:'My assigned repair'})).toBeVisible();
  await expect(desk.getByLabel('Show exceptions')).toHaveCount(0);
  await expect(desk.getByRole('heading',{name:'Warranty due today'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Open My assigned repair in Synthetic job'}).click();
  await expect(desk.getByRole('alert')).toContainText('The correction changed or is no longer assigned to you.');
  await expect(page.locator('body')).not.toHaveAttribute('data-opened','repair');
  await desk.getByRole('button',{name:'Refresh exceptions'}).click();
  await desk.getByRole('button',{name:'Open My assigned repair in Synthetic job'}).click();
  await expect(page.locator('body')).toHaveAttribute('data-opened','repair');
  expect(repairChecks).toBe(2);
  expect({all,today,paged}).toEqual({all:5,today:4,paged:3});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
