import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone linked volunteer can review, save, and withdraw exact private dates without cancelling duties',async({page})=>{
  const origin='http://127.0.0.1:41988',tenant='church-availability-synthetic',path='/api/modules/church-ops/industry-operations/volunteer-self/availability';
  const dates={from:'2027-12-05',through:'2027-12-06'},digest='f'.repeat(64),commands:string[]=[];
  const coordinator={id:'coordinator',version:3,from:'2027-12-09',through:'2027-12-10',canWithdraw:false};
  const mine={id:'my-block',version:1,...dates,canWithdraw:true};
  let active=false,wrongBlock=true,wrongWithdrawal=true;
  const blockRequests:string[]=[],withdrawRequests:string[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchVolunteerSelf />);
  `},bundle:true,write:false,outfile:'church-self-availability-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{blocks:active?[mine,coordinator]:[coordinator]}});
    const input=route.request().postDataJSON();
    if(url.pathname===path+'/review'){
      commands.push('review');expect(input).toEqual(dates);
      return route.fulfill({json:{digest,conflicts:[{id:'known-duty',title:'Sound',service:'Monday service',date:'2027-12-06',status:'confirmed'}]}});
    }
    if(url.pathname===path+'/block'){
      commands.push('block');expect(input).toEqual({...dates,digest,requestId:expect.any(String),confirmed:true});active=true;blockRequests.push(input.requestId);
      const blockId=wrongBlock?coordinator.id:mine.id;wrongBlock=false;
      return route.fulfill({status:201,json:{receipt:{id:'saved-date',action:'block',blockId,blockVersion:1}}});
    }
    if(url.pathname===path+'/withdraw'){
      commands.push('withdraw');expect(input).toEqual({blockId:mine.id,expectedVersion:mine.version,requestId:expect.any(String),confirmed:true});active=false;withdrawRequests.push(input.requestId);
      const blockId=wrongWithdrawal?coordinator.id:mine.id;wrongWithdrawal=false;
      return route.fulfill({json:{receipt:{id:'withdrawn-date',action:'withdraw',blockId,blockVersion:2}}});
    }
    return route.abort();
  });
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'));
  if(!js)throw new Error('Missing volunteer availability fixture');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:js.text});
  await page.getByText('My private unavailable dates',{exact:true}).click();
  await page.getByRole('button',{name:'Load my unavailable dates',exact:true}).click();
  const form=page.getByRole('form',{name:'Review my unavailable dates'});
  await form.getByLabel('Unavailable from').fill(dates.from);
  await form.getByLabel('Unavailable through').fill(dates.through);
  await form.getByRole('button',{name:'Check dates and my assignments',exact:true}).click();
  const notice=page.getByRole('region',{name:'Confirm my unavailable dates'});
  await expect(notice).toContainText('Sound · Monday service · 2027-12-06 · confirmed');
  const save=notice.getByRole('button',{name:'Save exact unavailable dates',exact:true});
  await expect(save).toBeDisabled();
  await notice.getByRole('checkbox').check();await save.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the exact saved date block');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(notice).toContainText(dates.from);await save.click();
  await expect(page.getByText('Unavailable dates saved · Receipt saved-date',{exact:true})).toBeVisible();
  await expect(page.getByRole('list',{name:'My active date blocks'})).toContainText('Managed by your roster coordinator');
  await page.getByRole('button',{name:'Review withdrawal of my block',exact:true}).click();
  const withdraw=page.getByRole('button',{name:'Withdraw my exact date block',exact:true});
  await withdraw.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the exact withdrawal');
  await expect(page.getByRole('status')).toHaveCount(0);await withdraw.click();
  await expect(page.getByText('My date block withdrawn · Receipt withdrawn-date',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review withdrawal of my block',exact:true})).toHaveCount(0);
  expect(commands).toEqual(['review','block','block','withdraw','withdraw']);
  expect(new Set(blockRequests).size).toBe(1);
  expect(new Set(withdrawRequests).size).toBe(1);
});

test('Phone linked adult selects repeated noncontiguous dates, reviews duties and records exact date blocks together',async({page})=>{
 const origin='http://127.0.0.1:41988',tenant='church-repeat-availability-fixture',path='/api/modules/church-ops/industry-operations/volunteer-self/availability';
 const days=['2027-12-05','2027-12-19'],digest='b'.repeat(64);let batch:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import Availability from './src/components/industry/ChurchSelfAvailability';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Availability disabled={false}/>);"},bundle:true,write:false,outfile:'church-repeat-availability.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:unknown)=>route.fulfill({json:body,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path)return answer({blocks:batch?batch.entries.map((e:any)=>({id:e.blockId,version:1,from:e.date,through:e.date,canWithdraw:true})):[]});
  if(url.pathname===path+'/batch/review'){expect(req.postDataJSON()).toEqual({dates:days});return answer({dates:days,digest,conflicts:[{id:'duty',title:'Sound',service:'Sunday',date:days[0],status:'confirmed'}]});}
  if(url.pathname===path+'/batch/confirm'){
   const c=req.postDataJSON();writes++;expect(c).toEqual({dates:days,digest,requestId:expect.any(String),confirmed:true});
   batch={id:crypto.randomUUID(),requestId:c.requestId,digest,dates:days,entries:days.map(date=>({date,blockId:crypto.randomUUID(),blockVersion:1,receiptId:crypto.randomUUID(),currentVersion:1,currentStatus:'blocked'}))};return route.abort('failed');
  }
  if(url.pathname===path+'/batch/receipt/'+batch?.requestId)return answer({batch});return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('My private unavailable dates',{exact:true}).click();await page.getByRole('button',{name:'Load my unavailable dates'}).click();
 await page.getByRole('button',{name:'Plan repeated unavailable weekdays'}).click();const desk=page.getByRole('region',{name:'Repeated unavailable weekdays'});
 await desk.getByLabel('First date').fill('2027-12-05');await desk.getByLabel('Last date').fill('2027-12-19');await desk.getByLabel('Unavailable weekday').selectOption('0');
 await desk.getByRole('button',{name:'Generate exact dates'}).click();await desk.getByRole('button',{name:'Remove 2027-12-12'}).click();
 await desk.getByRole('button',{name:'Review repeated dates and duties'}).click();await expect(desk.getByText('Sound - Sunday - 2027-12-05 - confirmed')).toBeVisible();
 await expect(desk.getByRole('button',{name:'Save all reviewed unavailable dates'})).toBeDisabled();
 await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Save all reviewed unavailable dates'}).click();
 await expect(page.getByRole('status')).toContainText('2 exact unavailable dates recorded');expect(writes).toBe(1);
 await expect(page.getByRole('list',{name:'My active date blocks'})).toContainText('2027-12-19 through 2027-12-19');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
