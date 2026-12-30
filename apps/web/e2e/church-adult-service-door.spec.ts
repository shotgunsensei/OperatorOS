import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone adult door checks one exact linked attendee, enforces full roster, and records departure',async({page})=>{
  const origin='http://127.0.0.1:41906',tenant='church-adult-door-fixture';
  const path='/api/modules/church-ops/industry-operations/adult-service-door/service';
  const commands:Array<Record<string,unknown>>=[];
  let reads=0;
  const service={id:'service',version:1,date:'2027-12-05',time:'09:00',status:'planned'};
  const desk={id:'door',version:1,capacity:1,status:'open',capturedServiceVersion:1};
  const linked=[{rosterId:'roster',accountId:'account',name:'Synthetic verified adult'},
    {rosterId:'second',accountId:'second-account',name:'Second linked adult'},
    {rosterId:'duplicate',accountId:'duplicate-account',name:'Synthetic verified adult'}];
  const inside:Array<{id:string;version:number;rosterId:string;title:string}>=[];
  const receipts:Array<{id:string;action:string;resultVersion:number;rosterId:string|null;presenceId:string|null;at:string}>=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Door from './src/components/industry/ChurchAdultServiceDoor';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Door tenantId={${JSON.stringify(tenant)}} serviceId="service" disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-adult-service-door-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET'){
      const selected=++reads===1?{...service,id:'different-service'}:service;
      return route.fulfill({json:{service:selected,desk,linked,inside,receipts}});
    }
    if(url.pathname===path){
      const body=route.request().postDataJSON();commands.push(body);
      if(body.action==='admit'&&commands.length===2){
        return route.fulfill({status:200,json:{receipt:receipts[0]}});
      }
      if(body.action==='depart'&&commands.length===4){
        return route.fulfill({status:200,json:{receipt:receipts[0]}});
      }
      if(body.action==='admit')inside.push({id:'presence',version:1,rosterId:'roster',title:linked[0].name});
      if(body.action==='depart')inside.pop();
      const receipt={id:'receipt-'+(body.action==='admit'?1:2),action:body.action,resultVersion:++desk.version,rosterId:'roster',
        presenceId:'presence',at:'2027-12-05T09:15:00.000Z'};
      receipts.unshift(receipt);
      if(body.action==='admit')return route.fulfill({status:201,json:{receipt:{...receipt,rosterId:'other'}}});
      return route.fulfill({status:201,json:{receipt:{...receipt,rosterId:'other'}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing adult service door fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Staffed adult service door',{exact:true}).click();
  await page.getByRole('button',{name:'Load adult door',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('not for this scheduled service');
  await expect(page.getByText('0 of 1 adults inside',{exact:true})).toHaveCount(0);
  expect(commands).toHaveLength(0);
  await page.getByRole('button',{name:'Load adult door',exact:true}).click();
  const roster=page.getByRole('combobox',{name:'Exact linked roster entry',exact:true});
  await roster.selectOption('second');
  const findArrival=page.getByRole('searchbox',{name:'Find linked adult',exact:true});
  await expect(findArrival).toBeVisible({timeout:2000});
  await findArrival.fill('  ÁDULT    SYNTHETIC ');
  await expect(roster.locator('option[value="second"]')).toHaveCount(0);
  await expect(roster).toHaveValue('');
  await expect(page.getByRole('button',{name:'Review adult arrival',exact:true})).toBeDisabled();
  await findArrival.fill('no name here');
  await expect(page.getByText('No linked adult matches this search.')).toBeVisible();
  await page.getByRole('button',{name:'Clear linked adult search',exact:true}).click();
  await expect(findArrival).toBeFocused();
  expect(commands).toHaveLength(0);
  await findArrival.fill('Synthetic verified adult');await findArrival.press('Enter');
  await expect(page.getByRole('alert')).toContainText('More than one adult matches');
  await expect(roster).toBeFocused();expect(commands).toHaveLength(0);
  await findArrival.fill('roster');await findArrival.press('Enter');
  expect(commands).toHaveLength(0);
  const arrival=page.getByRole('button',{name:'Record adult arrival',exact:true});
  await expect(arrival).toBeDisabled();
  await page.getByRole('checkbox',{name:'I verified this exact roster member is an adult and physically present for this service.',exact:true}).check();
  await arrival.click();
  await expect(page.getByRole('alert')).toContainText('Retry this same action');
  await expect(page.getByText(/Record adult arrival saved/)).toHaveCount(0);
  await expect(page.getByText('0 of 1 adults inside',{exact:true})).toBeVisible();
  await arrival.click();
  await expect(page.getByText('1 of 1 adults inside',{exact:true})).toBeVisible();
  await expect(findArrival).toHaveValue('');await expect(findArrival).toBeFocused();
  await page.getByRole('button',{name:'Prepare anonymous adult check-in label',exact:true}).click();
  const labelReview=page.getByRole('region',{name:'Review anonymous adult entry label'});
  await expect(labelReview).toContainText('No name, identifier, code, access or pickup permission');
  const downloadPromise=page.waitForEvent('download');
  await labelReview.getByRole('button',{name:'Download reviewed 4 x 2 inch label'}).click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toBe('adult-check-in-label.svg');
  const label=await readFile((await download.path())!,'utf8');
  expect(label).toContain('width="4in" height="2in"');
  expect(label).toContain('2027-12-05 - 09:00 local');
  expect(label).toContain('NOT AN ACCESS OR PICKUP PASS');
  for(const privateValue of [linked[0].name,linked[0].rosterId,linked[0].accountId,'receipt-1','presence'])expect(label).not.toContain(privateValue==='presence'?'presenceId':privateValue==='roster'?'rosterId':privateValue);
  expect(commands).toHaveLength(2); // fresh verification was read-only

  await findArrival.fill('second');await findArrival.press('Enter');
  await expect(page.getByRole('alert')).toContainText('headcount cap');expect(commands).toHaveLength(2);
  await roster.selectOption('second');
  await expect(page.getByRole('button',{name:'Review adult arrival',exact:true})).toBeDisabled();
  const findDeparture=page.getByRole('searchbox',{name:'Find an adult inside for departure'});
  await findDeparture.fill('second');
  await expect(page.getByText('No adult inside matches this search.')).toBeVisible();
  await expect(page.getByText('1 of 1 adults inside',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review closing adult door'})).toBeDisabled();
  await expect(page.getByRole('button',{name:'Review departure of Synthetic verified adult',exact:true})).toHaveCount(0);
  await findDeparture.fill('  VERIFIED    ADULT ');
  expect(reads).toBe(4);
  expect(commands).toHaveLength(2);
  await page.getByRole('button',{name:'Review departure of Synthetic verified adult',exact:true}).click();
  const depart=page.getByRole('button',{name:'Record adult departure',exact:true});
  await depart.click();
  await expect(page.getByRole('alert')).toContainText('Retry this same action');
  await expect(page.getByText(/Record adult departure saved/)).toHaveCount(0);
  await expect(page.getByText('1 of 1 adults inside',{exact:true})).toBeVisible();
  await depart.click();
  await expect(page.getByText('0 of 1 adults inside',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Prepare anonymous adult check-in label'})).toHaveCount(0);
  await expect(page.getByRole('list',{name:'Recent immutable adult door receipts'})).toContainText('receipt-1');
  await expect(page.getByRole('list',{name:'Recent immutable adult door receipts'})).toContainText('receipt-2');
  expect(commands[1]).toEqual(commands[0]);
  expect(commands[3]).toEqual(commands[2]);
  expect([commands[0],commands[2]]).toEqual([{deskId:'door',deskVersion:1,action:'admit',accountId:'account',rosterId:'roster',
    adultPresentVerified:true,requestId:expect.any(String)},
    {deskId:'door',deskVersion:2,action:'depart',presenceId:'presence',presenceVersion:1,requestId:expect.any(String)}]);
});

test('Phone staffed door records individually observed arrival and departure batches at exact native capacity',async({page})=>{
 const origin='http://127.0.0.1:41906',tenant='church-adult-door-batch-fixture',serviceId='service',path='/api/modules/church-ops/industry-operations/adult-service-door/'+serviceId;
 const service={id:serviceId,version:1,date:'2027-12-05',time:'09:00',status:'planned'},desk={id:'door',version:1,capacity:2,status:'open',capturedServiceVersion:1};
 const linked=[{rosterId:'adult-a',accountId:'account-a',name:'First linked adult'},{rosterId:'adult-b',accountId:'account-b',name:'Second linked adult'}];
 let inside:{id:string;version:number;rosterId:string;title:string}[]=[],batch:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import Door from './src/components/industry/ChurchAdultServiceDoor';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Door tenantId={"+JSON.stringify(tenant)+"} serviceId={"+JSON.stringify(serviceId)+"} disabled={false}/>);"},bundle:true,write:false,outfile:'church-adult-door-batch.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:unknown)=>route.fulfill({json:body,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path)return answer({service,desk,linked,inside,receipts:[]});
  if(url.pathname===path+'/batch'){
   const body=req.postDataJSON();writes++;expect(body.confirmed).toBe(true);expect(body.deskVersion).toBe(desk.version);
   const previous=desk.version;desk.version++;
   let entries;
   if(body.action==='admit'){expect(body.entries).toEqual(linked.map(e=>({rosterId:e.rosterId,accountId:e.accountId,adultPresentVerified:true})));
     inside=linked.map(e=>({id:'presence-'+e.rosterId,version:1,rosterId:e.rosterId,title:e.name}));
     entries=inside.map(e=>({receiptId:crypto.randomUUID(),rosterId:e.rosterId,presenceId:e.id,presenceVersion:1}));
   }else{expect(body.action).toBe('depart');expect(body.entries).toEqual(inside.map(e=>({presenceId:e.id,presenceVersion:1,rosterId:e.rosterId,departureObserved:true})));
     entries=inside.map(e=>({receiptId:crypto.randomUUID(),rosterId:e.rosterId,presenceId:e.id,presenceVersion:2}));inside=[];}
   batch={id:crypto.randomUUID(),requestId:body.requestId,serviceId,deskId:desk.id,deskVersion:previous,resultVersion:desk.version,action:body.action,entries};
   return route.abort('failed');
  }
  if(url.pathname===path+'/batch/receipt/'+batch?.requestId)return answer({batch});return route.abort();
 });
 await page.goto(origin+'/');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Staffed adult service door',{exact:true}).click();await page.getByRole('button',{name:'Load adult door'}).click();
 await page.getByText('Individually verified adult arrivals and departures together',{exact:true}).click();
 await page.getByRole('button',{name:'Review several adult arrivals'}).click();
 const panel=page.getByRole('region',{name:'Individually observed adult door batch'});
 const confirm=panel.getByRole('button',{name:'Record selected observed adults'});
 await panel.getByRole('checkbox',{name:/First linked adult/}).check();await expect(confirm).toBeDisabled();await panel.getByRole('checkbox',{name:/Second linked adult/}).check();await confirm.click();
 await expect(page.getByText(/2 individually verified adult arrivals recorded/)).toBeVisible();await expect(page.getByText('2 of 2 adults inside',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Review several adult departures'}).click();await panel.getByRole('checkbox',{name:/First linked adult/}).check();await panel.getByRole('checkbox',{name:/Second linked adult/}).check();await confirm.click();
 await expect(page.getByText(/2 individually verified adult departures recorded/)).toBeVisible();await expect(page.getByText('0 of 2 adults inside',{exact:true})).toBeVisible();expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
