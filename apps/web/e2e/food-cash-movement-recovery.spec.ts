import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

for(const close of [false,true,'rotated'] as const)test(close==='rotated'?'390px an unconfirmed closing count survives reload and drawer rotation':close?'390px a wrong drawer close can be recovered by reading the original count':'390px a lost safe-drop response survives reload and records exactly once',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-close-recheck',station='station',drawer='drawer';
  const prefix='/api/modules/food-truck-ops/register/';
  const writes:{path:string;body:unknown}[]=[];
  let closeReads=0,rotated=false;
  const closeProof={drawerId:drawer,closedAt:'2026-12-14T00:00:00Z',openingFloatCents:1000,appliedCashCents:300,
    movementNetCents:-20,refundedCashCents:30,expectedCents:1250,countedCents:1200,varianceCents:-50};
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-close-recheck.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    const path=url.pathname.slice(prefix.length), method=req.method();
    if(!url.pathname.startsWith(prefix))return route.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(method!=='GET')writes.push({path,body:req.postDataJSON()});
    if(path==='stations'&&method==='GET')return route.fulfill({json:{stations:[
      {id:station,label:'Test truck',assignedToYou:true,activeDrawer:rotated?{id:'new-drawer',floatCents:500}:{id:drawer,floatCents:1000}}],nextCursor:null}});
    if(path==='stations/'+station+'/menus/active'&&method==='GET')return route.fulfill({json:{
      id:'menu',availability:[],definition:{label:'Test menu',items:[],favoriteItemIds:[]}}});
    if(path==='drawers/'+drawer+'/orders'&&method==='GET')return route.fulfill({json:{orders:[],nextCursor:null}});
    if(close&&path==='drawers/'+drawer+'/close'&&method==='PUT')return route.fulfill({status:201,json:{...closeProof,drawerId:'different-drawer'}});
    if(close&&path==='drawers/'+drawer+'/close'&&method==='GET'){
      closeReads++;
      return route.fulfill({json:{...closeProof,varianceCents:closeReads===1?0:-50}});
    }
    if(path.startsWith('drawers/'+drawer+'/movements/')&&method==='PUT'){
      if(writes.length===1)return route.abort();
      return route.fulfill({json:{
        id:writes.length===2?'wrong-operation':path.split('/').at(-1),...req.postDataJSON(),movedAt:'2026-12-14T00:00:00Z'
      }});
    }
    return route.abort();
  });
  const open=async()=>{
    await page.goto(origin);
    await page.addScriptTag({content:built.outputFiles[0].text});
    await expect(page.getByText('No held tickets.',{exact:true})).toBeVisible();
  };
  await page.setViewportSize({width:390,height:844});
  await open();
  if(close){
    const blind=page.getByRole('form',{name:'Blind cash count'});
    await blind.getByLabel('Counted cash').fill('12.00');
    await blind.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByRole('alert')).toContainText('Could not verify this exact drawer close');
    await expect(page.getByRole('region',{name:'Drawer reconciliation'})).toHaveCount(0);
    expect(closeReads).toBe(0);
    const check=blind.getByRole('button',{name:'Check saved drawer close',exact:true});
    await check.click();
    await expect(page.getByRole('alert')).toContainText('Could not verify this exact drawer close');
    expect(closeReads).toBe(1);
    if(close==='rotated'){
      await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
      await expect(blind.getByLabel('Counted cash')).toHaveValue('12.00');
      await expect(blind.getByLabel('Counted cash')).toHaveAttribute('readonly','');
      await expect(page.getByRole('button',{name:'Open offline test drawer'})).toHaveCount(0);
      rotated=true;
      await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
      const recovery=page.getByRole('region',{name:'Original drawer closing count recovery'});
      await expect(recovery).toContainText('Closing count $12.00 remains unconfirmed');
      await expect(page.getByRole('button',{name:'Open drawer'})).toHaveCount(0);
      await expect(page.getByRole('button',{name:'Open offline test drawer'})).toHaveCount(0);
      await expect(page.getByRole('region',{name:'Drawer reconciliation'})).toHaveCount(0);
      await recovery.getByRole('button',{name:'Check saved drawer close'}).click();
      const proof=page.getByRole('region',{name:'Drawer reconciliation'});
      await expect(proof).toContainText('Short $0.50');
      await expect(proof).toContainText('Expected $12.50');
      await expect(proof.getByRole('button',{name:'Reload station'})).toBeVisible();
      expect(closeReads).toBe(2);
      expect(writes).toEqual([{path:'drawers/'+drawer+'/close',body:{countedCents:1200}}]);
      return;
    }
    await check.click();
    const saved=page.getByRole('region',{name:'Drawer reconciliation'});
    await expect(saved.getByText('Short $0.50',{exact:true})).toBeVisible();
    await expect(saved.getByText('Expected $12.50',{exact:true})).toBeVisible();
    expect(closeReads).toBe(2);
    expect(writes).toEqual([{path:'drawers/'+drawer+'/close',body:{countedCents:1200}}]);
    return;
  }
  await page.getByText('Cash movements',{exact:true}).click();
  await page.getByLabel('Movement type').selectOption('drop');
  await page.getByLabel('Movement amount').fill('2.75');
  await page.getByLabel('Movement reason').fill('Private synthetic bag note');
  await page.getByRole('button',{name:'Record cash movement',exact:true}).click();
  await expect.poll(()=>writes.length).toBe(1);
  await open();
  await expect(page.getByText('Last cash movement unconfirmed. Do not move the cash again.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
  await expect(page.getByLabel('Movement type')).toHaveValue('drop');
  await expect(page.getByLabel('Movement amount')).toHaveValue('2.75');
  expect(await page.evaluate(()=>Object.values(sessionStorage).join(' '))).not.toContain('Private synthetic bag note');
  await page.getByLabel('Movement reason').fill('Wrong reason');
  await page.getByRole('button',{name:'Retry original cash movement',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('original movement reason');
  expect(writes).toHaveLength(1);
  await page.getByLabel('Movement reason').fill('Private synthetic bag note');
  await page.getByRole('button',{name:'Retry original cash movement',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the original cash movement');
  await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
  await page.screenshot({path:test.info().outputPath('movement-recovery-390px.png')});
  await page.getByRole('button',{name:'Retry original cash movement',exact:true}).click();
  await expect(page.getByText('Cash movement recorded.',{exact:true})).toBeVisible();
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual(writes[0]);
  expect(writes[1]).toEqual(writes[0]);
  await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
