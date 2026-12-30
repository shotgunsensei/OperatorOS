import { expect,test,type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname,resolve } from 'node:path';
import { build } from 'esbuild';

const origin='http://127.0.0.1:55788';
const tenant='bbeb5ced-55f2-4059-b8b1-5ac38a422045';
const stop='79a3b879-fab5-47ce-a511-db07d844ddf4';
const drawer='e4d1ca0d-eec2-4ce1-9ffe-9500fb0d4123';
const basis='37a9'.repeat(16);
const secondDrawer='2cd59c1b-a314-414b-a373-bdc1425f5802';
const path='/api/modules/food-truck-ops/register/stop-ledgers/'+stop;
const candidate={id:drawer,stationLabel:'Festival side window',closedAt:'2026-12-13T03:25:00.000Z',revision:0};
let bundle:string;

test.beforeAll(async()=>{
  const root=resolve(import.meta.dirname,'..');
  const require=createRequire(resolve(root,'package.json'));
  const palette=readFileSync(resolve(root,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if(!palette)throw new Error('Could not locate the real OperatorOS palette');
  const built=await build({
    stdin:{resolveDir:root,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import StopLedger from './src/components/industry/FoodTruckStopRegisterLedger';
      import StopComparison from './src/components/industry/FoodTruckStopComparison';
      createRoot(document.getElementById('fixture')).render(<><StopLedger tenant=${JSON.stringify(tenant)} stop=${JSON.stringify(stop)} />
        <StopComparison tenant=${JSON.stringify(tenant)} /></>);
    `},
    write:false,bundle:true,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},
    alias:{'@':resolve(root,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    plugins:[{name:'closed-stop-loopback-boundary',setup(plugin){
      plugin.onResolve({filter:/components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'palette',namespace:'ledger-palette'}));
      plugin.onLoad({filter:/.*/,namespace:'ledger-palette'},()=>({loader:'js',contents:'export '+palette}));
      plugin.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'stop-ledger-api',namespace:'ledger-api'}));
      plugin.onLoad({filter:/.*/,namespace:'ledger-api'},()=>({loader:'js',contents:`
        const root=stop=>'/api/modules/food-truck-ops/register/stop-ledgers/'+encodeURIComponent(stop);
        async function fetchFixture(tenant,path,method='GET',data){
          const response=await fetch(path,{method,cache:'no-store',headers:{
            'content-type':'application/json','x-tenant-id':tenant,
          },body:data===undefined?undefined:JSON.stringify(data)});
          const result=await response.json();
          if(!response.ok)throw result;
          return result;
        }
        export const getActiveTenantId=()=>localStorage.getItem('fixture-active-tenant')??"bbeb5ced-55f2-4059-b8b1-5ac38a422045";
        export const foodRegisterApi={
          stations:(tenant)=>fetchFixture(tenant,'/api/modules/food-truck-ops/register/stations'),
          compareFoodStationPair:(tenant,filter,stops)=>fetchFixture(tenant,'/api/modules/food-truck-ops/register/station-pair-comparison?'+new URLSearchParams({
            ...filter,...(stops?{leftStops:stops.left.join(','),rightStops:stops.right.join(',')}:{})})),
          compareFoodStops:(tenant,filter,stops)=>fetchFixture(tenant,'/api/modules/food-truck-ops/register/stop-comparison?'+new URLSearchParams({...filter,...(stops?{stops:stops.join(',')}:{})})),
          stopLedger:(tenant,stop)=>fetchFixture(tenant,root(stop)),
          stopItemTrace:(tenant,stop)=>fetchFixture(tenant,root(stop)+'/item-trace'),
          stopItemEvidence:(tenant,stop,key)=>fetchFixture(tenant,root(stop)+'/item-trace/evidence?'+new URLSearchParams(key)),
          stopLedgerReviewExport:(tenant,stop,basisDigest,reviewId)=>fetchFixture(tenant,root(stop)+'/review-export?'+new URLSearchParams({basisDigest,reviewId})),
          stopLedgerCandidates:(tenant,stop,after)=>fetchFixture(tenant,root(stop)+'/candidates'+(after?'?after='+encodeURIComponent(after):'')),
          allocateStopDrawer:(tenant,stop,drawer,id,body)=>fetchFixture(tenant,root(stop)+'/drawers/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(id),'PUT',body),
          confirmStopLedger:(tenant,stop,id,body)=>fetchFixture(tenant,root(stop)+'/reviews/'+encodeURIComponent(id),'PUT',body),
        };
      `}));
    }}],
  });
  bundle=built.outputFiles[0].text;
});

type Link={action:string;revision:number;reason:string};
type Review={basisDigest:string;allCashDrawers:boolean;reason:string};

async function mount(page:Page,refund=false,multiCandidate=false){
  let linked=refund,reviewed=false,documented=!refund,failRefresh=false,reviewId='';
  let exportMode:'valid'|'wrong-scope'|'unknown'|'stale'='valid';
  let mismatchReceipt=false, linkedDrawer=drawer, wrongItemStop=false, wrongEvidenceStop=false;
  const reads:string[]=[];
  const blocked:string[]=[];
  const writeRequests:{id:string;body:Link|Review}[]=[];
  const fixture=()=>({
    links:linked?[{...candidate,id:linkedDrawer,stationLabel:linkedDrawer===drawer?candidate.stationLabel:'Market main counter',revision:1}]:[],state:reviewed?'reviewed':refund&&!documented?'refund_allocation_unknown':linked?'needs_review':'no_drawers',
    basisDigest:basis,contributionCents:reviewed?(refund?1450:1650):null,
    ...(refund&&documented?{refundCategories:{itemsCents:200,taxCents:40,tipCents:10,refundCount:1}}:{}),
    cash:{grossCents:linked?2260:0,refundCents:refund?250:0,netAfterRefundsCents:linked?(refund?2010:2260):0,
      beforeTaxAndTipsCents:linked&&documented?(refund?1800:2000):null,taxCents:linked&&documented?(refund?120:160):null,
      tipCents:linked&&documented?(refund?90:100):null,
      receipts:linked?1:0,recipeCoveredReceipts:linked?1:0,varianceDrawers:0},
    costs:{foodCents:200,laborCents:100,feesCents:50},
    review:reviewed?{id:reviewId,reviewedAt:'2026-12-13T03:29:00.000Z'}:null,
  });
  await page.context().route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){blocked.push(request.url());return route.abort('blockedbyclient');}
    if(request.method()==='GET'&&url.pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Closed stop fixture</title><link rel="icon" href="data:,"><div id="fixture"></div></html>'});
    if(request.headers()['x-tenant-id']!==tenant){blocked.push(request.url());return route.abort('blockedbyclient');}
    if(request.method()==='GET'&&url.pathname===path){
      reads.push('report');
      if(failRefresh){failRefresh=false;return route.fulfill({status:503,json:{error:'Current register report unavailable.'}});}
      return route.fulfill({json:fixture()});
    }
    if(request.method()==='GET'&&url.pathname===path+'/review-export'){
      reads.push('review-export');
      expect(Object.fromEntries(url.searchParams)).toEqual({basisDigest:basis,reviewId});
      expect(reviewed).toBe(true);
      if(exportMode==='stale')return route.fulfill({status:409,json:{code:'REGISTER_STOP_REVIEW_CHANGED'}});
      const current=fixture();
      if(exportMode==='unknown')Object.assign(current,{refundCategories:undefined});
      return route.fulfill({json:{tenantId:tenant,stopId:exportMode==='wrong-scope'?secondDrawer:stop,report:current}});
    }
    if(request.method()==='GET'&&url.pathname===path+'/item-trace'){
      reads.push('item-trace');
      return route.fulfill({json:{stopId:wrongItemStop?'different-stop':stop,state:reviewed?'reviewed':'stop_unreviewed',register:{grossCents:2260,refundCents:0,netAfterRefundsCents:2260},
        taxCents:160,tipCents:100,receiptCount:1,unknownReceipts:0,groupCount:1,
        rows:[{stationId:drawer,stationLabel:candidate.stationLabel,menuId:'synthetic-menu',itemId:'plain',variantId:'regular',
          name:'Fixture entree',variantName:'Regular',quantity:1,receipts:1,missingPrice:0,missingCost:0,
          beforeTaxTipsCents:'2000',ingredientCents:'150',contributionCents:reviewed?'1850':null}]}});
    }
    if(request.method()==='GET'&&url.pathname===path+'/item-trace/evidence'){
      reads.push('item-evidence');
      expect(Object.fromEntries(url.searchParams)).toEqual({stationId:drawer,menuId:'synthetic-menu',itemId:'plain',variantId:'regular'});
      return route.fulfill({json:{stopId:wrongEvidenceStop?'different-stop':stop,state:reviewed?'reviewed':'stop_unreviewed',evidence:{
        key:{stationId:drawer,menuId:'synthetic-menu',itemId:'plain',variantId:'regular'},receiptCount:1,rows:[{
          receiptId:'aef4ced4-df8e-4fd3-a20a-62237302f240',quantity:1,beforeTaxTipsCents:'2000',ingredientCents:'150',
          contributionCents:reviewed?'1850':null,
        }],
      }}});
    }
    if(request.method()==='GET'&&url.pathname===path+'/candidates'){
      reads.push('candidates');
      if(multiCandidate&&!linked&&url.searchParams.get('after')===drawer)
        return route.fulfill({json:{drawers:[candidate,{...candidate,id:secondDrawer,stationLabel:'Market main counter'}],nextCursor:null}});
      return route.fulfill({json:{drawers:linked?[]:[candidate],nextCursor:multiCandidate&&!linked?drawer:null}});
    }
    if(request.method()==='PUT'&&url.pathname.startsWith(path+'/drawers/')){
      const body=request.postDataJSON() as Link;
      const parts=url.pathname.split('/'),id=parts.at(-1)!,target=parts.at(-2)!;
      const replay=writeRequests.some(prior=>prior.id===id);
      writeRequests.push({id,body});
      if((linked&&!replay)||body.action!=='link'||body.revision!==0||!body.reason||![drawer,secondDrawer].includes(target))return route.fulfill({status:409,json:{code:'REGISTER_STOP_DRAWER_CHANGED'}});
      linked=true;linkedDrawer=target;
      const exact={id,drawerId:target,stopId:stop,action:body.action,revision:1,reason:body.reason,recordedAt:'2026-12-13T03:29:00Z'};
      if(mismatchReceipt){mismatchReceipt=false;return route.fulfill({status:201,json:{...exact,drawerId:target===drawer?secondDrawer:drawer}});}
      return route.fulfill({status:replay?200:201,json:exact});
    }
    if(request.method()==='PUT'&&url.pathname.startsWith(path+'/reviews/')){
      const body=request.postDataJSON() as Review;
      writeRequests.push({id:url.pathname.split('/').at(-1)!,body});
      if(!linked||!documented||reviewed||body.basisDigest!==basis||body.allCashDrawers!==true||!body.reason)
        return route.fulfill({status:409,json:{code:'REGISTER_STOP_REVIEW_CHANGED'}});
      reviewed=true;reviewId=writeRequests.at(-1)!.id;
      return route.fulfill({status:201,json:{id:reviewId,basisDigest:basis,reviewedAt:'2026-12-13T03:29:00.000Z',contributionCents:refund?1450:1650}});
    }
    blocked.push(request.url());return route.abort('blockedbyclient');
  });
  await page.goto(origin);await page.addScriptTag({content:bundle});
  return {reads,blocked,writeRequests,reviewId:()=>reviewId,setExportMode:(mode:typeof exportMode)=>{exportMode=mode;},markDocumented:()=>{documented=true;},failNextRefresh:()=>{failRefresh=true;},mismatchNextReceipt:()=>{mismatchReceipt=true;},
    itemStopMismatch:(value:boolean)=>{wrongItemStop=value;},evidenceStopMismatch:(value:boolean)=>{wrongEvidenceStop=value;}};
}

test('390px documented return reveals net amounts but requires a fresh manager review',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const boundary=await mount(page,true);
  await page.getByText('Linked register cash contribution',{exact:true}).click();
  const report=page.getByRole('region',{name:'Linked register cash contribution',exact:true});
  await report.getByRole('button',{name:'Load register report'}).click();
  await expect(report.getByRole('form',{name:'Confirm register contribution'})).toHaveCount(0);
  await expect(report.getByText('$14.50',{exact:true})).toHaveCount(0);
  await expect(report.getByRole('button',{name:'Download reviewed stop cash CSV'})).toHaveCount(0);
  boundary.markDocumented();
  await report.getByRole('button',{name:'Refresh register report'}).click();
  await expect(report.getByText('Items $2.00 · Tax $0.40 · Tip $0.10',{exact:true})).toBeVisible();
  await expect(report.getByText('$18.00',{exact:true})).toBeVisible();
  await expect(report.getByText('$1.20 / $0.90',{exact:true})).toBeVisible();
  await expect(report.getByText('$14.50',{exact:true})).toHaveCount(0);
  await expect(report.getByRole('button',{name:'Download reviewed stop cash CSV'})).toHaveCount(0);
  const form=report.getByRole('form',{name:'Confirm register contribution'});
  await form.getByLabel('Review note').fill('Verified all classified receipt returns and direct recorded costs');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Confirm register contribution'}).click();
  await expect(report.getByText('$14.50',{exact:true})).toBeVisible();
  const exportButton=report.getByRole('button',{name:'Download reviewed stop cash CSV'});
  let downloads=0;page.on('download',()=>{downloads++;});
  const [download]=await Promise.all([page.waitForEvent('download'),exportButton.click()]);
  expect(download.suggestedFilename()).toBe('reviewed-stop-register-cash-'+stop+'.csv');
  const csv=await readFile((await download.path())!,'utf8');
  const [header,row]=csv.trim().split('\r\n');
  expect(header).toBe('stop_id,basis_sha256,manager_review_id,manager_reviewed_utc,closed_drawers,paid_cash_receipts,recipe_covered_receipts,original_applied_cash_cents,original_item_sales_cents,original_tax_cents,original_tip_cents,cash_refund_total_cents,refunded_items_cents,refunded_tax_cents,refunded_tips_cents,classified_cash_refunds,cash_after_refunds_cents,net_item_sales_before_tax_and_tips_cents,net_recorded_tax_cents,net_recorded_tips_cents,recorded_direct_food_cost_cents,recorded_direct_labor_cost_cents,recorded_direct_fee_cost_cents,reviewed_register_cash_contribution_cents,scope_note');
  expect(row).toBe([stop,basis,boundary.reviewId(),'2026-12-13T03:29:00.000Z',1,1,1,2260,2000,160,100,250,200,40,10,1,2010,1800,120,90,200,100,50,1450,'"Reviewed register cash only. Not profit, whole-stop revenue, provider fee evidence, card settlement, deposit, or tax remittance. Direct costs are recorded manager actuals; no item-level refund attribution."'].join(','));
  await expect(report.getByText('Verified reviewed stop snapshot downloaded. Nothing was posted.')).toBeVisible();
  for(const result of ['wrong-scope','unknown','stale'] as const){
    boundary.setExportMode(result);
    await exportButton.click();
    await expect(report.getByText(/No file was created/)).toBeVisible();
    await expect(exportButton).toHaveCount(0);
    await expect(report.getByText('$14.50',{exact:true})).toHaveCount(0);
    expect(downloads).toBe(1);
    await report.getByRole('button',{name:'Refresh register report'}).click();
    await expect(exportButton).toBeVisible();
  }
  boundary.setExportMode('valid');
  await page.evaluate(()=>localStorage.setItem('fixture-active-tenant','wrong-tenant'));
  await exportButton.click();
  await expect(report.getByText(/No file was created/)).toBeVisible();
  expect(downloads).toBe(1);
  await page.evaluate(()=>localStorage.removeItem('fixture-active-tenant'));
  expect(boundary.reads.filter(x=>x==='review-export')).toHaveLength(5);
  expect(boundary.writeRequests).toHaveLength(1);
  expect(boundary.blocked).toEqual([]);
});
test('390px closed drawer allocation withholds contribution until manager review, then shows internal $16.50',async({page})=>{
  const boundary=await mount(page);
  await page.getByText('Linked register cash contribution',{exact:true}).click();
  const report=page.getByRole('region',{name:'Linked register cash contribution',exact:true});
  const dollars=report.getByText('$16.50',{exact:true});
  await report.getByRole('button',{name:'Load register report'}).click();
  await expect(report.getByText('No closed cash drawers linked.',{exact:true})).toBeVisible();
  await expect(dollars).toHaveCount(0);
  await report.getByRole('button',{name:'Find unallocated closed drawers'}).click();
  const picker=report.getByRole('form',{name:'Allocate a closed drawer'});
  const submit=picker.getByRole('button',{name:'Link closed drawer'});
  await expect(submit).toBeDisabled();
  await expect(picker.getByRole('option').filter({hasText:'Festival side window'})).toHaveCount(1);
  await picker.getByRole('combobox',{name:'Closed drawer',exact:true}).selectOption(drawer);
  await picker.getByLabel('Allocation reason').fill('Matched the one closed drawer to this stop');
  await submit.click();
  await expect(report.getByRole('region',{name:'Linked closed drawers'}).getByText(/Festival side window/)).toBeVisible();
  await expect(report.getByText('$22.60',{exact:true})).toHaveCount(2);
  await expect(report.getByText('$20.00',{exact:true})).toBeVisible();
  await expect(report.getByText('1 of 1',{exact:true})).toBeVisible();
  await expect(report.getByText('Confirm the allocations and recorded direct costs before showing contribution.')).toBeVisible();
  await expect(dollars).toHaveCount(0);
  const trace=report.getByRole('region',{name:'Per-item ingredient contribution'});
  boundary.itemStopMismatch(true);
  await trace.getByRole('button',{name:'Load item trace'}).click();
  await expect(trace.getByRole('alert')).toContainText('did not match this stop');
  await expect(trace.getByText('Fixture entree · Regular',{exact:true})).toHaveCount(0);
  boundary.itemStopMismatch(false);
  await trace.getByRole('button',{name:'Load item trace'}).click();
  await expect(trace.getByText('Fixture entree · Regular',{exact:true})).toBeVisible();
  await expect(trace.getByText('$1.50',{exact:true})).toBeVisible();
  await expect(trace.getByText('$18.50',{exact:true})).toHaveCount(0);
  const detail=trace.getByRole('region',{name:'Original receipt evidence'});
  boundary.evidenceStopMismatch(true);
  await detail.getByRole('button',{name:'Inspect original receipt evidence'}).click();
  await expect(detail.getByRole('alert')).toContainText('Receipt evidence could not be verified');
  await expect(detail.getByRole('heading',{name:/Original receipt/})).toHaveCount(0);
  boundary.evidenceStopMismatch(false);
  await detail.getByRole('button',{name:'Inspect original receipt evidence'}).click();
  await expect(detail.getByRole('heading',{name:'Original receipt aef4ced4-df8e-4fd3-a20a-62237302f240'})).toBeVisible();
  await expect(detail.getByText('$18.50',{exact:true})).toHaveCount(0);
  const search=trace.getByRole('searchbox',{name:'Find a loaded item, variant or station'});
  await expect(search).toBeVisible({timeout:2000});
  await search.fill('wrong kitchen');
  await expect(trace.getByText('No loaded item groups match this search.')).toBeVisible();
  await expect(detail).toHaveCount(0);
  await search.fill('ÉNTRÉE festival regular');
  await expect(trace.getByText('Showing 1 of 1 loaded item groups.')).toBeVisible();
  await expect(detail.getByRole('heading',{name:'Original receipt aef4ced4-df8e-4fd3-a20a-62237302f240'})).toBeVisible();
  await trace.getByRole('button',{name:'Clear item search'}).click();
  await expect(search).toBeFocused();
  const form=report.getByRole('form',{name:'Confirm register contribution'});
  const confirm=form.getByRole('button',{name:'Confirm register contribution'});
  await form.getByLabel('Review note').fill('Checked all cash drawers and the recorded stop costs');
  // Native required checkbox blocks submit, not just the React handler.
  await confirm.click();
  expect(boundary.writeRequests).toHaveLength(1);
  await form.getByRole('checkbox').check();
  await confirm.click();
  await expect(dollars).toBeVisible();
  await expect(report.getByText('Manager reviewed the linked cash drawers and recorded direct costs.')).toBeVisible();
  await expect(form).toHaveCount(0);
  await trace.getByRole('button',{name:'Load item trace'}).click();
  await expect(trace.getByText('$18.50',{exact:true})).toBeVisible();
  await detail.getByRole('button',{name:'Inspect original receipt evidence'}).click();
  await expect(detail.getByText('$18.50',{exact:true})).toBeVisible();
  await expect(trace.getByText('Original taxes, before any refunds',{exact:true})).toBeVisible();
  await expect(trace.getByText('It is not profit.',{exact:false})).toBeVisible();
  // The comparison is an internal read/review: no publish, share, payment or
  // provider-outbound action exists, before or after the confirmation.
  await expect(report.getByRole('button',{name:/publish|send|share|pay now/i})).toHaveCount(0);
  await expect(report.getByRole('link')).toHaveCount(0);
  expect(boundary.writeRequests).toHaveLength(2);
  expect(boundary.writeRequests[0]).toMatchObject({id:expect.stringMatching(/^[a-f0-9-]{36}$/),body:{
    action:'link',revision:0,reason:'Matched the one closed drawer to this stop',
  }});
  expect(boundary.writeRequests[1]).toMatchObject({id:expect.stringMatching(/^[a-f0-9-]{36}$/),body:{
    basisDigest:basis,allCashDrawers:true,reason:'Checked all cash drawers and the recorded stop costs',
  }});
  expect(boundary.blocked).toEqual([]);
  expect(boundary.reads).toEqual(['report','candidates','report','item-trace','item-trace','item-evidence','item-evidence','report','item-trace','item-evidence']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px two stations show both reviewed columns or withhold both',async({page})=>{
  const left={id:drawer,label:'First truck'},right={id:'2cd59c1b-a314-414b-a373-bdc1425f5802',label:'Second truck'};
  const leftStop={id:stop,title:'First truck Friday',localDate:'2026-12-12'};
  const rightStop={id:'4de71660-d5ab-4c02-b40e-829baa01b5f8',title:'Second truck Saturday',localDate:'2026-12-13'};
  let withheld=true,wrongSelection=false,partialTotals=false;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="fixture"></div>'});
    expect(request.method()).toBe('GET');expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname.endsWith('/stations'))return route.fulfill({json:{stations:[left,right],nextCursor:null}});
    if(!url.pathname.endsWith('/station-pair-comparison'))return route.abort();
    expect(url.searchParams.get('left')).toBe(left.id);expect(url.searchParams.get('right')).toBe(right.id);
    const window={from:'2026-12-12',through:'2026-12-13'};
    expect(url.searchParams.get('from')).toBe(window.from);expect(url.searchParams.get('through')).toBe(window.through);
    const selected=url.searchParams.has('leftStops');
    if(selected){expect(url.searchParams.get('leftStops')).toBe(leftStop.id);expect(url.searchParams.get('rightStops')).toBe(rightStop.id);}
    const column=(station:typeof left,row:typeof leftStop,bad:boolean)=>({station,truncated:false,candidates:selected?[]:[row],
      rows:selected?[{...row,status:bad?'refunds_unallocated':'reviewed',drawerCount:1}]:[],
      totals:selected&&!withheld&&!(partialTotals&&station.id===right.id)?{grossCents:'2260',refundCents:'0',netAfterRefundsCents:'2260',beforeTaxAndTipsCents:'2000',taxCents:'160',tipCents:'100',originalItemSalesCents:'2000',originalTaxCents:'160',originalTipCents:'100',refundItemCents:'0',refundTaxCents:'0',refundTipCents:'0',foodCents:station.id===left.id?'200':'350',laborCents:'100',feesCents:'50',
        reviewedContributionCents:station.id===left.id?'1650':'1500'}:null});
    return route.fulfill({json:{window,state:!selected?'choose_stops':withheld?'withheld':'reviewed',identityFailure:null,
      left:column(left,leftStop,false),right:column(right,wrongSelection?leftStop:rightStop,withheld)}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle});
  await page.locator('summary').filter({hasText:'Compare two stations'}).click();
  const desk=page.getByRole('region',{name:'Compare two stations'});
  await desk.getByRole('button',{name:'Load truck stations'}).click();
  await desk.getByRole('combobox',{name:'Station 1',exact:true}).selectOption(left.id);
  await desk.getByRole('combobox',{name:'Station 2',exact:true}).selectOption(right.id);
  await desk.getByLabel('From local date').fill('2026-12-12');await desk.getByLabel('Through local date').fill('2026-12-13');
  await desk.getByRole('button',{name:'Find closed stops for both stations'}).click();
  await desk.getByLabel(/First truck Friday/).check();
  const compare=desk.getByRole('button',{name:'Compare selected stations'});
  await expect(compare).toBeDisabled();
  await desk.getByLabel(/Second truck Saturday/).check();await compare.click();
  await expect(desk.getByRole('status')).toContainText('Both totals withheld');
  await expect(desk.getByText('$16.50')).toHaveCount(0);
  withheld=false;await compare.click();
  await expect(desk.getByRole('article',{name:'First truck comparison'}).getByText('$16.50')).toBeVisible();
  await expect(desk.getByRole('article',{name:'Second truck comparison'}).getByText('$15.00')).toBeVisible();
  partialTotals=true;await compare.click();
  await expect(desk.getByRole('status')).toContainText('Both totals withheld');
  await expect(desk.getByText('$16.50')).toHaveCount(0);
  partialTotals=false;wrongSelection=true;await compare.click();
  await expect(desk.getByRole('alert')).toContainText('did not match the selected stops');
  await expect(desk.getByText('$16.50')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px station/date comparison withholds overlapping closeouts and shows only exact reviewed totals',async({page})=>{
  const station={id:drawer,label:'Festival register'}, second='2cd59c1b-a314-414b-a373-bdc1425f5802';
  const rows=[{id:stop,title:'Friday plaza',localDate:'2026-12-12'},{id:second,title:'Saturday market',localDate:'2026-12-13'}];
  const window={from:'2026-12-12',through:'2026-12-13'};
  let shouldWithhold=true,compares=0;
  await page.context().route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin||request.method()!=='GET')return route.abort('blockedbyclient');
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><div id="fixture"></div></html>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname==='/api/modules/food-truck-ops/register/stations')return route.fulfill({json:{stations:[station],nextCursor:null}});
    if(url.pathname!=='/api/modules/food-truck-ops/register/stop-comparison')return route.abort('blockedbyclient');
    expect(url.searchParams.get('stationId')).toBe(station.id);
    expect(url.searchParams.get('from')).toBe(window.from);
    expect(url.searchParams.get('through')).toBe(window.through);
    const selected=url.searchParams.get('stops');
    if(!selected)return route.fulfill({json:{state:'choose_stops',station,window,candidates:rows,truncated:false,rows:[],totals:null}});
    expect(selected.split(',').sort()).toEqual([stop,second].sort());compares++;
    const cash={grossCents:2260,refundCents:0,netAfterRefundsCents:2260,beforeTaxAndTipsCents:2000,taxCents:160,tipCents:100};
    return route.fulfill({json:{state:shouldWithhold?'withheld':'reviewed',station,window,candidates:[],truncated:false,
      rows:rows.map(row=>({...row,status:shouldWithhold?'overlap':'reviewed',drawerCount:1,separatelyRecordedRefundCents:0,
        cash:shouldWithhold?null:cash,reviewedContributionCents:shouldWithhold?null:1650})),
      totals:shouldWithhold?null:{grossCents:'4520',refundCents:'0',netAfterRefundsCents:'4520',
        beforeTaxAndTipsCents:'4000',taxCents:'320',tipCents:'200',reviewedContributionCents:'3300',originalItemSalesCents:'4000',originalTaxCents:'320',originalTipCents:'200',refundItemCents:'0',refundTaxCents:'0',refundTipCents:'0',foodCents:'400',laborCents:'200',feesCents:'100'}}});
  });
  await page.goto(origin);await page.addScriptTag({content:bundle});
  await page.getByText('Compare closed stops',{exact:true}).first().click();
  const desk=page.getByRole('region',{name:'Compare closed stops',exact:true});
  await desk.getByRole('button',{name:'Load comparison stations'}).click();
  await desk.getByLabel('Comparison station').selectOption(station.id);
  await desk.getByLabel('From local date').fill(window.from);
  await desk.getByLabel('Through local date').fill(window.through);
  await desk.getByRole('button',{name:'Find closed stops'}).click();
  await desk.getByLabel(/Friday plaza/).check();
  await expect(desk.getByRole('button',{name:'Compare selected stops'})).toBeDisabled();
  await desk.getByLabel(/Saturday market/).check();
  await desk.getByRole('button',{name:'Compare selected stops'}).click();
  await expect(desk.getByText('Combined totals withheld. Review the flagged stops below.',{exact:true})).toBeVisible();
  await expect(desk.getByText('Withheld: drawer windows overlap, repeat, or are invalid.',{exact:true})).toHaveCount(2);
  await expect(desk.getByText('$33.00',{exact:true})).toHaveCount(0);
  shouldWithhold=false;
  await desk.getByRole('button',{name:'Compare selected stops'}).click();
  const sum=desk.getByRole('region',{name:'Reviewed comparison totals'});
  await expect(sum.getByText('$33.00',{exact:true})).toBeVisible();
  await expect(sum.locator('dt').filter({hasText:'Original taxes'}).locator('xpath=following-sibling::dd[1]')).toHaveText('$3.20');
  await expect(sum.locator('dt').filter({hasText:'Original tips'}).locator('xpath=following-sibling::dd[1]')).toHaveText('$2.00');
  expect(compares).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px a failed stop report refresh removes stale review controls and drafts until fresh evidence returns',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const boundary=await mount(page,true);
  boundary.markDocumented();
  await page.getByText('Linked register cash contribution',{exact:true}).click();
  const report=page.getByRole('region',{name:'Linked register cash contribution',exact:true});
  await report.getByRole('button',{name:'Load register report'}).click();
  const form=report.getByRole('form',{name:'Confirm register contribution'});
  await form.getByLabel('Review note').fill('Checked only the earlier snapshot');
  await form.getByRole('checkbox').check();
  boundary.failNextRefresh();
  await report.getByRole('button',{name:'Refresh register report'}).click();
  await expect(report.getByRole('alert')).toContainText('Current register report unavailable.');
  await expect(report.getByText('$18.00',{exact:true})).toHaveCount(0);
  await expect(form).toHaveCount(0);
  await expect(report.getByRole('region',{name:'Linked closed drawers'})).toHaveCount(0);
  await expect(report.getByRole('region',{name:'Per-item ingredient contribution'})).toHaveCount(0);
  await report.getByRole('button',{name:'Refresh register report'}).click();
  await expect(report.getByText('$18.00',{exact:true})).toBeVisible();
  await expect(form.getByLabel('Review note')).toHaveValue('');
  await expect(form.getByRole('checkbox')).not.toBeChecked();
  expect(boundary.reads.filter(r=>r==='report')).toHaveLength(3);
  expect(boundary.writeRequests).toEqual([]);
  expect(boundary.blocked).toEqual([]);
});


test('390px find a drawer by station across loaded pages and do not carry a prior selection into the match',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const trace=await mount(page,false,true);
  await page.getByText('Linked register cash contribution',{exact:true}).click();
  const report=page.getByRole('region',{name:'Linked register cash contribution',exact:true});
  await report.getByRole('button',{name:'Load register report'}).click();
  await report.getByRole('button',{name:'Find unallocated closed drawers'}).click();
  const picker=report.getByRole('form',{name:'Allocate a closed drawer'});
  const select=picker.getByRole('combobox',{name:'Closed drawer',exact:true});
  await select.selectOption(drawer);
  await picker.getByLabel('Allocation reason').fill('This note belongs to the festival drawer');
  await picker.getByLabel('Filter loaded drawers').fill('market MAIN');
  await expect(select).toHaveValue('');
  await expect(picker.getByText('No matches in loaded drawers. Load more or change the filter.')).toBeVisible();
  await expect(picker.getByRole('button',{name:'Link closed drawer'})).toBeDisabled();
  await report.getByRole('button',{name:'More closed drawers'}).click();
  await expect(picker.getByRole('option').filter({hasText:'Market main counter'})).toHaveCount(1);
  await select.selectOption(secondDrawer);
  await expect(picker.getByLabel('Allocation reason')).toHaveValue('');
  await picker.getByLabel('Allocation reason').fill('Matched the main counter drawer');
  await picker.getByRole('button',{name:'Link closed drawer'}).click();
  await expect(report.getByRole('region',{name:'Linked closed drawers'}).getByText(/Market main counter/)).toBeVisible();
  expect(trace.writeRequests).toHaveLength(1);
  expect(trace.blocked).toEqual([]);
});

test('a mismatched allocation acknowledgment keeps the original command for an exact retry',async({page})=>{
  const trace=await mount(page);
  await page.getByText('Linked register cash contribution',{exact:true}).click();
  const report=page.getByRole('region',{name:'Linked register cash contribution',exact:true});
  await report.getByRole('button',{name:'Load register report'}).click();
  await report.getByRole('button',{name:'Find unallocated closed drawers'}).click();
  await report.getByRole('combobox',{name:'Closed drawer',exact:true}).selectOption(drawer);
  await report.getByLabel('Allocation reason').fill('Confirmed station and close from its seal');
  trace.mismatchNextReceipt();
  await report.getByRole('button',{name:'Link closed drawer'}).click();
  await expect(report.getByRole('alert')).toContainText('Could not confirm the latest report.');
  await expect(report.getByText('Stop register review updated.')).toHaveCount(0);
  await expect(report.getByRole('button',{name:'Refresh register report'})).toBeDisabled();
  expect(trace.reads.filter(x=>x==='report')).toHaveLength(1);
  await report.getByRole('button',{name:'Retry original stop action'}).click();
  await expect(report.getByRole('region',{name:'Linked closed drawers'}).getByText(/Festival side window/)).toBeVisible();
  expect(trace.writeRequests).toHaveLength(2);
  expect(trace.writeRequests[1]).toEqual(trace.writeRequests[0]);
});
