import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px physical count run skips unmeasured stock and retries one exact receipt',async({page},info)=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41997';
  const tenant='synthetic-stock-count',station='synthetic-station';
  const prefix='/api/modules/food-truck-ops/register/stations/'+station+'/stock/ingredients';
  const initial=[
    {id:'salt',name:'Salt',unit:'g',revision:1,onHand:120,lowStockAt:50,createdBy:null},
    {id:'bottles',name:'Water bottles',unit:'each',revision:3,onHand:7,lowStockAt:5,createdBy:null},
    {id:'cups',name:'Cups',unit:'each',revision:2,onHand:20,lowStockAt:10,createdBy:null},
  ];
  const requests:{id:string;item:string;body:unknown}[]=[];
  let bRev=3, lost=false, reads=0;
  const countBatches:{id:string;body:unknown}[]=[];
  const reason='Thursday truck physical count';
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Stock from './src/components/industry/FoodTruckStock';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Stock tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-stock-count-run.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><body style="color:white;background:#171a21;font:16px system-ui"><div id="root"></div></body>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===prefix&&req.method()==='GET'){
      reads++;return route.fulfill({json:{ingredients:initial.map(i=>i.id==='bottles'?{...i,revision:bRev}:i),nextCursor:null}});
    }
    if(url.pathname.startsWith(prefix.replace(/ingredients$/,'count-batches/'))&&req.method()==='PUT'){
      const id=url.pathname.split('/').at(-1)!;const body=req.postDataJSON();countBatches.push({id,body});
      if(countBatches.length===1)return route.abort();
      return route.fulfill({status:200,json:{commandId:id,stationId:station,input:body,movements:body.measurements.map((m:{ingredientId:string;priorOnHand:number|null;quantity:number})=>({...m,movementId:'fake-'+m.ingredientId,name:m.ingredientId,onHand:m.quantity,delta:m.quantity-(m.priorOnHand??0)}))}});
    }
    if(url.pathname.startsWith(prefix+'/')&&req.method()==='PUT'){
      const [item,segment,id]=url.pathname.slice(prefix.length+1).split('/');
      expect(segment).toBe('movements');
      const body=req.postDataJSON();requests.push({id,item,body});
      if(item==='salt')return route.fulfill({status:201,json:{id,ingredientId:item,kind:'count',revision:2,onHand:body.quantity,quantity:body.quantity,reason:body.reason}});
      if(item==='cups')return route.fulfill({status:201,json:{id,ingredientId:item,kind:'count',revision:3,onHand:24,quantity:body.quantity,reason:body.reason}});
      if(body.revision===3){
        bRev=4;return route.fulfill({status:409,json:{code:'REGISTER_STOCK_CHANGED',error:'Stock changed.'}});
      }
      if(!lost){lost=true;return route.abort();}
      return route.fulfill({status:200,json:{id,ingredientId:item,kind:'count',revision:5,onHand:9,quantity:body.quantity,reason:body.reason}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByText('Stock and recipes',{exact:true}).click();
  await page.getByRole('button',{name:'Load ingredients',exact:true}).click();
  await page.getByText('Physical count run',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Physical count run'});
  const search=desk.getByRole('searchbox',{name:'Find loaded ingredients'});
  await search.fill('  SALT  ',{timeout:3500});
  await expect(desk.getByLabel('Count Cups · each',{exact:true})).toHaveCount(0);
  await desk.getByLabel('Count Salt · g',{exact:true}).check();
  await search.fill('WATER   BOTTLES');
  await expect(desk.getByLabel('Count Salt · g',{exact:true})).toBeChecked();
  await search.fill('fictitious');
  await expect(desk.getByText('No other loaded ingredients match.',{exact:true})).toBeVisible();
  await expect(desk.getByLabel('Count Salt · g',{exact:true})).toBeChecked();
  await search.fill('cups');
  await desk.getByLabel('Count Cups · each',{exact:true}).check();
  await search.fill('bottles');
  await desk.getByLabel('Count Water bottles · each',{exact:true}).check();
  expect(reads).toBe(1);
  await desk.getByLabel('Private count reason',{exact:true}).fill(reason);
  await desk.getByRole('button',{name:'Start count run',exact:true}).click();
  expect(requests).toEqual([]);
  let measured=desk.getByLabel('Measured quantity (g)',{exact:true});
  await expect(measured).toHaveValue('');
  await desk.getByRole('button',{name:'Observed zero Salt',exact:true}).click();
  await expect(measured).toHaveValue('0');
  await desk.getByText('Convert physical scale or measuring-jug reading',{exact:true}).click();
  const conversion=desk.getByRole('region',{name:'Convert observed ingredient quantity'});
  await conversion.getByLabel('Observed reading unit').selectOption('lb');
  await conversion.getByLabel('Actual observed reading').fill('0.000001');
  await expect(conversion.getByRole('alert')).toContainText('positive reading that would round to zero');
  await conversion.getByLabel('Actual observed reading').fill('1');
  await expect(conversion.getByText('453.59237 g before whole-unit rounding')).toBeVisible();
  const use=conversion.getByRole('button',{name:'Use reviewed reading (454 g)'});
  await expect(use).toBeDisabled();await conversion.getByRole('checkbox',{name:/I checked the actual observed unit/}).check();await use.click();
  await expect(measured).toHaveValue('454');expect(requests).toHaveLength(0);
  await expect(desk.getByText('Count audit: Observed 1 lb; rounded nearest 454 g')).toBeVisible();
  await desk.getByRole('button',{name:'Record count and next',exact:true}).click();
  await expect(desk.getByRole('heading',{name:'Cups',exact:true})).toBeFocused();
  const skip=desk.getByRole('button',{name:'Skip ingredient without recording',exact:true});
  await desk.getByLabel('Measured quantity (each)',{exact:true}).fill('42');
  await skip.click();
  expect(requests).toHaveLength(1);
  await expect(desk.getByRole('heading',{name:'Water bottles',exact:true})).toBeFocused();
  await expect(desk.getByText('Item 3 of 3 · 1 recorded · 1 skipped · each',{exact:true})).toBeVisible();
  await desk.getByRole('form',{name:'Record physical count'}).screenshot({path:info.outputPath('physical-count-run-390px.png')});
  measured=desk.getByLabel('Measured quantity (each)',{exact:true});
  await expect(measured).toHaveValue('');
  await measured.fill('8');
  await desk.getByRole('button',{name:'Record count and next',exact:true}).click();
  await expect(desk.getByText('Recheck this item before recording a new count.',{exact:true})).toBeVisible();
  await expect(desk.getByRole('button',{name:'Record count and next',exact:true})).toBeDisabled();
  await desk.getByRole('button',{name:'Refresh ingredient basis',exact:true}).click();
  await desk.getByRole('button',{name:'Use refreshed basis',exact:true}).click();
  await expect(measured).toHaveValue('');
  await desk.getByRole('button',{name:'Add 10 each for Water bottles',exact:true}).click();
  await desk.getByRole('button',{name:'Subtract 1 each for Water bottles',exact:true}).click();
  await expect(measured).toHaveValue('9');
  await desk.getByRole('button',{name:'Record count and next',exact:true}).click();
  await expect(desk.getByRole('heading',{name:'Water bottles',exact:true})).toBeVisible();
  await expect(measured).toBeDisabled();
  await expect(skip).toBeDisabled();
  await page.getByRole('button',{name:'Retry original stock action',exact:true}).click();
  await expect(desk.getByText('2 physical counts recorded. 1 ingredient skipped.',{exact:true})).toBeVisible();
  await expect(desk.getByRole('list',{name:'Skipped ingredients'}).getByText('Cups · each',{exact:true})).toBeVisible();
  expect(requests.map(x=>x.body)).toEqual([
    {kind:'count',quantity:454,revision:1,reason:reason+' [Observed 1 lb; rounded nearest 454 g]'},
    {kind:'count',quantity:8,revision:3,reason},
    {kind:'count',quantity:9,revision:4,reason},
    {kind:'count',quantity:9,revision:4,reason},
  ]);
  expect(requests[3]).toEqual(requests[2]);
  expect(requests[1].id).not.toBe(requests[2].id);
  expect(reads).toBe(2);

  await desk.getByRole('button',{name:'Count skipped ingredients',exact:true}).click({timeout:3500});
  await expect(desk.getByRole('heading',{name:'Cups',exact:true})).toBeFocused();
  await expect(desk.getByText('Item 1 of 1 · 2 recorded · each',{exact:true})).toBeVisible();
  await expect(desk.getByLabel('Measured quantity (each)',{exact:true})).toHaveValue('');
  expect(requests).toHaveLength(4);
  expect(reads).toBe(2);
  await desk.getByLabel('Measured quantity (each)',{exact:true}).fill('24');
  await desk.getByRole('button',{name:'Record count and next',exact:true}).click();
  await expect(desk.getByText('3 physical counts recorded.',{exact:true})).toBeVisible();
  expect(requests[4]).toMatchObject({item:'cups',body:{kind:'count',quantity:24,revision:2,reason}});
  await expect(desk.getByRole('button',{name:'Count skipped ingredients',exact:true})).toHaveCount(0);

  await desk.getByRole('button',{name:'Start another count run',exact:true}).click();
  await desk.getByLabel('Private count reason',{exact:true}).fill('Follow-up physical check');
  await desk.getByLabel('Count Cups · each',{exact:true}).check();
  await desk.getByRole('button',{name:'Start count run',exact:true}).click();
  await skip.click();
  await expect(desk.getByText('0 physical counts recorded. 1 ingredient skipped.',{exact:true})).toBeVisible();
  await expect(desk.getByRole('list',{name:'Skipped ingredients'}).getByText('Cups · each',{exact:true})).toBeVisible();
  expect(requests).toHaveLength(5);
  expect(reads).toBe(2);
  await page.getByText('Atomic physical count sheet',{exact:true}).click();
  const sheet=page.getByRole('region',{name:'Atomic physical count sheet'});
  await sheet.getByLabel('Private physical count reason').fill('Closing shelf review');
  await sheet.getByRole('button',{name:'Observed zero Cups',exact:true}).click();
  await sheet.getByRole('button',{name:'Add 5 each for Water bottles',exact:true}).click();
  await sheet.getByRole('button',{name:'Add 1 each for Water bottles',exact:true}).click();
  await expect(sheet.getByLabel(/Water bottles physical count/)).toHaveValue('6');
  await sheet.getByRole('button',{name:'Review physical count sheet'}).click();
  await expect(sheet.getByText(/24 to 0 each; -24 each variance/)).toBeVisible();
  await expect(sheet.getByText(/9 to 6 each; -3 each variance/)).toBeVisible();
  await sheet.getByLabel(/I physically counted every selected/).check();
  await sheet.getByRole('button',{name:'Record atomic physical count sheet'}).click();
  await page.getByRole('button',{name:'Retry original stock action',exact:true}).click();
  await expect(page.getByText(/2 measured physical counts recorded together/)).toBeVisible();
  expect(countBatches[1]).toEqual(countBatches[0]);
  expect(countBatches[0].body).toMatchObject({reason:'Closing shelf review',physicallyCounted:true,measurements:[
    {ingredientId:'bottles',unit:'each',revision:5,priorOnHand:9,quantity:6},
    {ingredientId:'cups',unit:'each',revision:3,priorOnHand:24,quantity:0}]});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
