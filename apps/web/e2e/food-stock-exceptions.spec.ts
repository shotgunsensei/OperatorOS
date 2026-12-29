import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px manager loads only paid stock exceptions and uses an exact mode-scoped next page',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41993',tenant='synthetic-ingredient-exception',station='station';
  const path='/api/modules/food-truck-ops/register/stations/'+station+'/stock/sale-usage';
  const success={receiptId:'deducted-sale',recordedAt:'2027-01-02T16:00:00.000Z',status:'deducted'};
  const gap={receiptId:'count-needed',recordedAt:'2027-01-02T14:00:00.000Z',status:'unsupported_modifiers'};
  const older={receiptId:'recipe-missing',recordedAt:'2027-01-01T16:00:00.000Z',status:'missing_recipe'};
  const checks: string[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Stock from './src/components/industry/FoodTruckStock';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Stock tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-stock-exceptions.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname===path.replace('/sale-usage','/ingredients')){
      expect(req.method()).toBe('GET');
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      checks.push('fresh ingredients');
      return route.fulfill({json:{ingredients:[{id:'i1',name:'Fresh tea',unit:'mL',revision:2,onHand:20,lowStockAt:null}],nextCursor:null}});
    }
    if(url.pathname!==path)return route.abort();
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    checks.push(url.search);
    if(!url.search)return route.fulfill({json:{entries:[success],nextCursor:null}});
    if(url.search==='?outcome=exceptions')return route.fulfill({json:{entries:[gap],nextCursor:gap.receiptId}});
    if(url.search==='?after=count-needed&outcome=exceptions')return route.fulfill({json:{entries:[older],nextCursor:null}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Stock and recipes',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Cash sale ingredient usage'});
  await desk.getByRole('button',{name:'View cash sale usage'}).click();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await desk.getByRole('button',{name:'Ingredient exceptions',exact:true}).click();
  await expect(desk.getByText('Receipt count-needed',{exact:false})).toBeVisible();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toHaveCount(0);
  await expect(desk.getByText(/do not charge the customer again/i)).toBeVisible();
  await desk.getByRole('button',{name:'Review a physical spot count',exact:true}).click();
  const count=page.getByRole('region',{name:'Physical count run'});
  await expect(count.getByText(/No ingredients are preselected/i)).toBeVisible();
  await expect(page.getByText('Physical count run',{exact:true})).toBeFocused();
  const tea=count.getByRole('checkbox',{name:'Count Fresh tea · mL'});
  await expect(tea).not.toBeChecked();
  await expect(count.getByLabel('Private count reason')).toBeEmpty();
  await expect(count.getByRole('button',{name:'Start count run'})).toBeDisabled();
  await tea.check();
  await expect(desk.getByRole('button',{name:'Review a physical spot count',exact:true})).toBeDisabled();
  await desk.getByRole('button',{name:'Older exceptions',exact:true}).click();
  await expect(desk.getByText('Receipt recipe-missing',{exact:false})).toBeVisible();
  await expect(desk.getByText('Receipt count-needed',{exact:false})).toBeVisible();
  await desk.getByRole('button',{name:'Show all paid receipts'}).click();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await expect(desk.getByText('Receipt recipe-missing',{exact:false})).toHaveCount(0);
  expect(checks).toEqual(['','?outcome=exceptions','fresh ingredients','?after=count-needed&outcome=exceptions','']);
});

test('physical recount uses only exact paid exception ingredients, commits measured zero and recovers the original batch',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42641';
  const tenant='10000000-0000-4000-8000-000000000001',station='10000000-0000-4000-8000-000000000002',
    receiptId='10000000-0000-4000-8000-000000000003',liquidId='10000000-0000-4000-8000-000000000004',
    beansId='10000000-0000-4000-8000-000000000005';
  const path='/api/modules/food-truck-ops/register/stations/'+station+'/stock/sale-usage',
    recount=path+'/'+receiptId+'/recount';
  const ingredients=[
    {ingredientId:liquidId,name:'Recipe liquid',unit:'mL',requiredQuantity:150,onHand:800,revision:2},
    {ingredientId:beansId,name:'Beans',unit:'g',requiredQuantity:900,onHand:800,revision:2},
  ];
  let recorded:Record<string,unknown>|null=null,followup:Record<string,unknown>|null=null;const writes:unknown[]=[];let countReads=0,stockReads=0,followupWrites=0;
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Stock from './src/components/industry/FoodTruckStock';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Stock tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-stock-recount.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path&&url.search==='?outcome=exceptions')return route.fulfill({json:{entries:[
      {receiptId,recordedAt:'2026-12-26T16:00:00.000Z',status:'insufficient_stock'},
      {receiptId:'10000000-0000-4000-8000-000000000006',recordedAt:'2026-12-26T15:00:00.000Z',status:'unsupported_modifiers'}],nextCursor:null}});
    if(url.pathname===recount&&req.method()==='GET')return route.fulfill({json:{receiptId,state:'countable',usageStatus:'insufficient_stock',ingredients}});
    if(url.pathname===recount+'/followup'&&req.method()==='GET'){if(followup)return route.fulfill({json:{state:'recorded',receiptId,review:followup}});expect(url.searchParams.get('recountCommandId')).toBe(recorded?.commandId);return route.fulfill({json:{state:'reviewable',receiptId,stationId:station,recountCommandId:recorded?.commandId,recountActorId:tenant,basis:'a'.repeat(64),counts:recorded?.counts}});}
    if(url.pathname.startsWith(recount+'/followup/')&&req.method()==='PUT'){const commandId=url.pathname.split('/').at(-1),body=req.postDataJSON();followupWrites++;expect(body).toMatchObject({recountCommandId:recorded?.commandId,basis:'a'.repeat(64),outcome:'recipe_process_followup_required',reviewed:true});followup={commandId,stationId:station,receiptId,actorId:tenant,recountActorId:tenant,input:body,counts:recorded?.counts,recordedAt:'2026-12-26T16:15:00.000Z'};return route.abort('failed');}
    if(url.pathname.startsWith(recount+'/')){
      const commandId=url.pathname.slice(recount.length+1);
      expect(commandId).toMatch(/^[a-f0-9-]{36}$/);
      if(req.method()==='PUT'){
        const body=req.postDataJSON();
        expect(body).toEqual({confirmed:true,counts:[
          {ingredientId:liquidId,unit:'mL',revision:2,quantity:0},{ingredientId:beansId,unit:'g',revision:2,quantity:625}]});
        writes.push(body);recorded={state:'recorded',receiptId,commandId,counts:body.counts.map((row:Record<string,unknown>,idx:number)=>({...row,revision:3,
          movementId:'10000000-0000-4000-8000-00000000000'+(7+idx)}))};
        return route.abort('failed');
      }
      expect(req.method()).toBe('GET');countReads++;
      return route.fulfill({json:recorded??{state:'not_recorded',receiptId,commandId}});
    }
    if(url.pathname===path.replace('/sale-usage','/ingredients')){
      stockReads++;
      return route.fulfill({json:{ingredients:ingredients.map((row,idx)=>({id:row.ingredientId,name:row.name,unit:row.unit,revision:recorded?3:2,
        onHand:recorded?(idx?625:0):800,lowStockAt:null})),nextCursor:null}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Stock and recipes',{exact:true}).click();
  const usage=page.getByRole('region',{name:'Cash sale ingredient usage'});
  await usage.getByRole('button',{name:'Ingredient exceptions',exact:true}).click();
  await usage.getByRole('button',{name:'Review exact ingredient recount',exact:true}).click();
  const desk=page.getByRole('region',{name:'Paid stock exception recount'});
  await expect(desk.getByText(/Original paid receipt and exception remain unchanged/)).toBeVisible();
  await expect(desk.getByText(/Frozen recipe required 150 mL/)).toBeVisible();
  await expect(desk.getByText(/Frozen recipe required 900 g/)).toBeVisible();
  const liquid=desk.getByRole('textbox',{name:'Measured Recipe liquid (mL)'}),beans=desk.getByRole('textbox',{name:'Measured Beans (g)'});
  await expect(liquid).toBeEmpty();await expect(beans).toBeEmpty();
  await expect(desk.getByRole('button',{name:'Record measured ingredient counts'})).toBeDisabled();
  await liquid.fill('0');await expect(liquid).toHaveValue('0');expect(errors).toEqual([]);await beans.fill('625',{timeout:5000});
  await desk.getByRole('checkbox',{name:'I physically counted all listed ingredients now'}).check();
  await expect(desk.getByRole('button',{name:'Record measured ingredient counts'})).toBeEnabled();
  await desk.getByRole('button',{name:'Record measured ingredient counts'}).click();
  await expect(desk.getByText(/Count outcome is unconfirmed/)).toBeVisible();
  expect(writes).toHaveLength(1);expect(stockReads).toBe(0);
  await expect(desk.getByRole('button',{name:'Record measured ingredient counts'})).toHaveCount(0);
  await desk.getByRole('button',{name:'Check original recount'}).click();
  await expect(desk.getByText('Original measured recount recorded. No sale deduction or payment was changed.')).toBeVisible();
  expect(writes).toHaveLength(1);expect(countReads).toBe(1);
  await expect.poll(()=>stockReads).toBe(1);
  await expect(desk.getByText(/Recipe liquid: 0 mL counted/)).toBeVisible();
  await expect(desk.getByText(/Beans: 625 g counted/)).toBeVisible();
  const followupDesk=desk.getByRole('region',{name:'Paid exception physical recount follow-up'});await followupDesk.getByRole('button',{name:'Review original recount and follow-up'}).click();await expect(followupDesk.getByText(/Verified original measured count/)).toBeVisible();await followupDesk.getByLabel('Internal follow-up outcome').selectOption('recipe_process_followup_required');await followupDesk.getByLabel('Follow-up reason').fill('Reviewed current measured count and recipe handling');await followupDesk.getByLabel(/I reviewed the exact historical physical counts/).check();await followupDesk.getByRole('button',{name:'Record reviewed exception follow-up'}).click();await expect(followupDesk.getByRole('alert')).toBeVisible();expect(followupWrites).toBe(1);await followupDesk.getByRole('button',{name:'Check original exception follow-up'}).click();await expect(followupDesk.getByText('Recorded follow-up: Recipe/process follow-up required')).toBeVisible();expect(followupWrites).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({width:1280,height:900});
  await expect(desk.getByText(/Beans: 625 g counted/)).toBeVisible();
  await desk.getByRole('button',{name:'Close recount'}).click();
  await expect(usage.getByText(/Not deducted: recorded stock was insufficient/)).toBeVisible();
  expect(writes).toHaveLength(1);expect(errors).toEqual([]);
});
