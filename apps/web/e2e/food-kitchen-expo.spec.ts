import {expect,test,type BrowserContext} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
const web=resolve(import.meta.dirname,'..'),origin='https://food-kitchen-expo.invalid';
test('manager expo assembles exact paid hot/cold and counter items only after both native lanes are ready',async({browser,request})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    import Packing from './src/components/industry/FoodTruckPackingInstructions';
    import CashierHandoff from './src/components/industry/FoodTruckCashierWalkUpHandoff';
    import {setActiveTenantId} from '@/lib/auth';
    const {tenant,manager,station,drawer,order,receipt}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<>{manager!=='yes'&&<><Packing tenant={tenant} station={station} drawer={drawer} order={order} receipt={receipt}/><CashierHandoff tenant={tenant} station={station} drawer={drawer} order={order} receipt={receipt} disabled={false}/></>}<Kitchen tenant={tenant} canManage={manager==='yes'}/></>);
  `},bundle:true,write:false,outfile:'food-kitchen-expo.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  const contexts:BrowserContext[]=[];
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;menu:string;cashierId:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
      createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
    const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station,expo=station+'/expo';
    const call=async(method:string,path:string,data?:object,session=f.managerSession,tenant=f.tenant)=>{
      const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    const menu=await call('GET',station+'/menus/active');expect(menu.status).toBe(200);
    const definition=menu.wire.definition;
    definition.items.find((i:{id:string})=>i.id==='taco').prepLane='hot';
    definition.items.push({id:'napkins',name:'Counter napkins',allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:100}],modifierGroups:[]});
    const menuId=randomUUID();expect((await call('PUT',station+'/menus/'+menuId+'?base='+f.menu,definition)).status).toBe(201);
    for(const l of ['hot','cold'])expect((await call('PUT',station+'/kitchen/'+l+'/assignment',{staffId:f.cashierId,revision:0,commandId:randomUUID()})).status).toBe(200);
    const drawer=randomUUID(),order=randomUUID(),ticketPath=root+'/drawers/'+drawer+'/orders/'+order;
    expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:5000},f.session)).status).toBe(201);
    const held=await call('PUT',ticketPath,{expectedMenuId:menuId,channel:'walk-up',note:'',tipCents:0,lines:[
      {itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']},{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]},
      {itemId:'napkins',variantId:'regular',quantity:1,modifierIds:[]}]},f.session);
    expect(held.status).toBe(201);expect(held.wire.quote.totalCents).toBe(891);
    const paid=await call('POST',ticketPath+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:900},f.session);expect(paid.status).toBe(200);
    expect((await call('GET',expo,undefined,f.session)).status).toBe(403);
    expect((await call('GET',expo,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    async function phone(manager:boolean){
      const c=await browser.newContext({viewport:{width:390,height:844}});contexts.push(c);
      await c.addCookies([{name:f.cookieName,value:manager?f.managerSession:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
      const p=await c.newPage();await p.route('**/*',async route=>{
        const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
        if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-manager="${manager?'yes':'no'}" data-station="${f.station}" data-drawer="${drawer}" data-order="${order}" data-receipt="${paid.wire.receiptId}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
        if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
        return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});
      });await p.goto(origin);await p.addScriptTag({content:bundle.outputFiles[0].text});return p;
    }
    const manager=await phone(true),prep=await phone(false);
    await prep.getByText('Serve assembled walk-up order',{exact:true}).click();
    const cashierHandoff=prep.getByRole('region',{name:'Cashier walk-up handoff for paid receipt'});
    await cashierHandoff.getByRole('button',{name:'Check current assembled order'}).click();
    await expect(cashierHandoff).toContainText('Still preparing');
    await expect(cashierHandoff.getByRole('button',{name:'Record cashier physical handoff'})).toHaveCount(0);
    const packingPath=station+'/drawers/'+drawer+'/receipts/'+paid.wire.receiptId+'/packing';
    expect((await call('GET',packingPath)).status).toBe(404);
    expect((await call('GET',packingPath,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    await prep.getByText('Add packing instructions for expo',{exact:true}).click();
    const packing=prep.getByRole('region',{name:'Paid order packing instructions'});
    await packing.getByRole('button',{name:'Review packing instruction for paid order'}).click();
    await packing.getByLabel('Bag preference').selectOption('separate');await packing.getByLabel('Utensil preference').selectOption('include');
    await packing.getByRole('checkbox',{name:/I confirmed these packing/}).check();
    const packingSaved=prep.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/packing/'));
    await packing.getByRole('button',{name:'Record reviewed packing instruction'}).click();
    const packingResponse=await packingSaved;expect(packingResponse.status()).toBe(201);const originalPacking=await packingResponse.json();
    expect(originalPacking.revision).toBe(1);expect((await call('PUT',packingPath+'/'+originalPacking.commandId,originalPacking.input,f.session))).toEqual({status:200,wire:originalPacking});
    await expect(prep.getByText('Manager expo — assemble orders across lanes',{exact:true})).toHaveCount(0);
    await manager.getByText('Manager expo — assemble orders across lanes',{exact:true}).click();
    const board=manager.getByRole('region',{name:'Manager expo'});await board.getByLabel('Expo station').selectOption(f.station);
    const card=board.getByRole('article',{name:'Expo ticket '+order.slice(-6).toUpperCase()});
    await expect(card).toContainText('Preparing');await expect(card).toContainText('Taco combo');await expect(card).toContainText('Beans');await expect(card).toContainText('Contains wheat');
    await expect(card.getByRole('region',{name:'Counter-only items'})).toContainText('Counter napkins');
    await expect(card.getByRole('region',{name:'Reviewed packing preference'})).toContainText('Separate bags · Include utensils');
    await expect(card.getByRole('button',{name:'Review exact assembly'})).toHaveCount(0);
    async function ready(l:'hot'|'cold'){
      await prep.getByRole('combobox',{name:/^Prep lane/}).selectOption(f.station+':'+l);const queue=prep.getByRole('region',{name:(l==='hot'?'Hot':'Cold')+' prep queue'});
      await queue.getByRole('button',{name:'Mark ready'}).click();await expect(queue.getByText('Ticket marked ready.')).toBeVisible();
    }
    await prep.getByRole('combobox',{name:/^Prep lane/}).selectOption(f.station+':hot');
    const hotQueue=prep.getByRole('region',{name:'Hot prep queue'});
    await hotQueue.getByText('Kitchen prep work slip',{exact:true}).click();
    const slip=hotQueue.getByRole('region',{name:'Kitchen prep slip '+order.slice(-6).toUpperCase()});
    await slip.getByRole('button',{name:'Review exact current prep slip'}).click();
    const preview=slip.frameLocator('iframe');
    await expect(preview.locator('body')).toContainText('Taco combo');
    await expect(preview.locator('body')).toContainText('Beans');
    await expect(preview.locator('body')).toContainText('ALLERGY NOTE: Contains wheat');
    await expect(preview.locator('body')).not.toContainText('Counter napkins');
    const dl=prep.waitForEvent('download');await slip.getByRole('button',{name:'Download prep work slip'}).click();
    const artifact=await dl;expect(artifact.suggestedFilename()).toBe('prep-hot-'+order.slice(-6).toUpperCase()+'-r0.html');
    const copy=await readFile((await artifact.path())!,'utf8');
    expect(copy).toContain('Staff work copy only.');expect(copy).toContain('Contains wheat');
    await expect(card.getByRole('region',{name:'Hot prep'})).toContainText('Preparing');
    await ready('hot');await board.getByRole('button',{name:'Refresh expo orders'}).click();
    await expect(card.getByRole('region',{name:'Hot prep'})).toContainText('Ready');await expect(card.getByRole('region',{name:'Cold prep'})).toContainText('Preparing');
    await expect(card.getByRole('button',{name:'Review exact assembly'})).toHaveCount(0);
    await ready('cold');await board.getByRole('button',{name:'Refresh expo orders'}).click();
    const priorBasis=(await call('GET',expo)).wire.orders.find((o:{orderId:string})=>o.orderId===order).basis;
    const changedPacking={...originalPacking.input,expectedRevision:1,utensils:'omit'};
    expect((await call('PUT',packingPath+'/'+randomUUID(),changedPacking,f.session)).status).toBe(201);
    expect((await call('PUT',expo+'/'+drawer+'/'+order+'/'+randomUUID(),{basis:priorBasis,observed:true})).status).toBe(409);
    await board.getByRole('button',{name:'Refresh expo orders'}).click();
    await expect(card.getByRole('region',{name:'Reviewed packing preference'})).toContainText('Separate bags · No utensils requested');
    await card.getByRole('button',{name:'Review exact assembly'}).click();await card.getByLabel(/I physically checked/).check();
    const cold=prep.getByRole('region',{name:'Cold prep queue'});
    await cold.getByRole('button',{name:'Ready tickets'}).click();await cold.getByRole('button',{name:'Recall to prep'}).click();
    await expect(cold.getByText('Ticket returned to active prep.')).toBeVisible();
    const stale=manager.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/expo/'));
    await card.getByRole('button',{name:'Record assembled order'}).click();expect((await stale).status()).toBe(409);
    await expect(card).toContainText('Preparing');
    await cold.getByRole('button',{name:'Active tickets'}).click();await cold.getByRole('button',{name:'Mark ready'}).click();await expect(cold.getByText('Ticket marked ready.')).toBeVisible();
    await board.getByRole('button',{name:'Refresh expo orders'}).click();await card.getByRole('button',{name:'Review exact assembly'}).click();await card.getByLabel(/I physically checked/).check();
    const result=manager.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/expo/'));
    await card.getByRole('button',{name:'Record assembled order'}).click();const response=await result;expect(response.status()).toBe(201);
    const saved=await response.json();expect(saved).toMatchObject({orderId:order,drawerId:drawer,receiptId:paid.wire.receiptId,lanes:[{lane:'hot',revision:1},{lane:'cold',revision:3}]});
    expect((await call('PUT',packingPath+'/'+randomUUID(),{...changedPacking,expectedRevision:2,bags:'standard'},f.session)).status).toBe(409);
    await board.getByLabel('Show assembled orders').check();await expect(card).toContainText('Assembly confirmed');
    const walkup=board.getByRole('region',{name:'Walk-up customer order handoff'});
    await walkup.getByRole('button',{name:'Review walk-up handoff '+order.slice(-6).toUpperCase()}).click();
    await expect(walkup.getByRole('button',{name:'Record physical walk-up handoff'})).toBeDisabled();
    await walkup.getByRole('checkbox',{name:/I physically handed this exact assembled order/}).check();
    const handoffResponse=manager.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/walk-up-handoff'));
    await walkup.getByRole('button',{name:'Record physical walk-up handoff'}).click();const handoff=await handoffResponse;
    expect(handoff.status()).toBe(201);const handoffWire=await handoff.json();
    expect(handoffWire).toMatchObject({orderId:order,drawerId:drawer,receiptId:paid.wire.receiptId,assemblyId:saved.id,basis:saved.basis});
    await expect(card).toContainText('Physical walk-up handoff recorded');
    const handoffPath=expo+'/'+drawer+'/'+order+'/'+handoffWire.id+'/walk-up-handoff',handoffInput=handoff.request().postDataJSON();
    expect(await call('GET',handoffPath)).toEqual({status:200,wire:handoffWire});
    expect((await call('GET',handoffPath,undefined,f.session)).status).toBe(404);
    expect((await call('GET',handoffPath,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect(await call('PUT',handoffPath,handoffInput)).toEqual({status:200,wire:handoffWire});
    expect((await call('PUT',expo+'/'+drawer+'/'+order+'/'+randomUUID()+'/walk-up-handoff',handoffInput)).status).toBe(409);
    await cashierHandoff.getByRole('button',{name:'Check current assembled order'}).click();await expect(cashierHandoff).toContainText('Already physically handed off');
    await expect(cashierHandoff.getByRole('button',{name:'Record cashier physical handoff'})).toHaveCount(0);

    await cold.getByRole('button',{name:'Ready tickets'}).click();await cold.getByRole('button',{name:'Recall to prep'}).click();await expect(cold.getByText('Ticket returned to active prep.')).toBeVisible();
    await board.getByRole('button',{name:'Refresh expo orders'}).click();await expect(card).toContainText('Earlier assembly retained');await expect(card).toContainText('Preparing');await expect(card).toContainText('Physical walk-up handoff recorded');
    const original=await call('PUT',expo+'/'+drawer+'/'+order+'/'+saved.id,{basis:saved.basis,observed:true});expect(original).toEqual({status:200,wire:saved});
    const paidOriginal=await call('GET',root+'/drawers/'+drawer+'/receipts/'+paid.wire.receiptId,undefined,f.session);
    expect(paidOriginal.wire.totalCents).toBe(891);expect(paidOriginal.wire.tenders).toHaveLength(1);
    // Busy expo: independently check two complete paid tickets, and never
    // persist a partial assembly batch when one lane basis becomes stale.
    const second=randomUUID(),third=randomUUID();
    for(const next of [second,third]){
      const path=root+'/drawers/'+drawer+'/orders/'+next;
      expect((await call('PUT',path,{expectedMenuId:menuId,channel:'walk-up',note:'',tipCents:0,lines:[
        {itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]},f.session)).status).toBe(201);
      expect((await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:300},f.session)).status).toBe(200);
      expect((await call('PUT',station+'/kitchen/cold/tickets/'+drawer+'/'+next+'/action',{action:'ready',revision:0,commandId:randomUUID()},f.session)).status).toBe(200);
    }
    const snapshot=await call('GET',expo);
    const entries=[second,third].map(orderId=>({drawerId:drawer,orderId,commandId:randomUUID(),
      basis:snapshot.wire.orders.find((o:{orderId:string})=>o.orderId===orderId).basis,observed:true})).sort((a,b)=>a.orderId.localeCompare(b.orderId));
    const batchPath=expo+'/batches/'+randomUUID();
    expect((await call('PUT',batchPath,{entries},f.session)).status).toBe(403);
    expect((await call('PUT',batchPath,{entries:[entries[0],{...entries[1],basis:'0'.repeat(64)}]})).status).toBe(409);
    const afterRejected=await call('GET',expo);
    expect(afterRejected.wire.orders.filter((o:{orderId:string;status:string})=>[second,third].includes(o.orderId)).map((o:{status:string})=>o.status)).toEqual(['ready-to-assemble','ready-to-assemble']);
    await board.getByRole('button',{name:'Refresh expo orders'}).click();
    for(const id of [second,third]){
      const ticket=board.getByRole('article',{name:'Expo ticket '+id.slice(-6).toUpperCase()});
      await ticket.getByLabel(/Physically checked every displayed item/).check();
    }
    let lostUrl='',lostWire:unknown;
    await manager.route('**/expo/batches/*',async route=>{
      const response=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(response.status()).toBe(201);lostUrl=response.url();lostWire=await response.json();await route.abort();
    },{times:1});
    await board.getByRole('button',{name:'Record checked assembly batch'}).click();
    await expect(board.getByRole('button',{name:'Retry original assembly batch (2)'})).toBeVisible();
    const recovered=manager.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/expo/batches/'));
    await board.getByRole('button',{name:'Retry original assembly batch (2)'}).click();
    const recoveredResponse=await recovered;expect(recoveredResponse.status()).toBe(200);expect(await recoveredResponse.json()).toEqual(lostWire);
    expect(lostUrl).toContain('/expo/batches/');
    await expect(board.getByText('Original assembly batch recorded: 2 tickets.',{exact:false})).toBeVisible();
    const secondAssembly=(await call('GET',expo)).wire.orders.find((o:{orderId:string})=>o.orderId===second);
    const cashierPath=station+'/drawers/'+drawer+'/receipts/'+secondAssembly.receiptId+'/walk-up-handoff';
    const cashierDesk=await call('GET',cashierPath,undefined,f.session);expect(cashierDesk.status).toBe(200);expect(cashierDesk.wire).toMatchObject({state:'assembled',currentActorId:f.cashierId,assemblyId:secondAssembly.previous.id,basis:secondAssembly.basis});
    expect((await call('GET',cashierPath)).status).toBe(404);expect((await call('GET',cashierPath,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    const cashierCommand=cashierPath+'/'+randomUUID(),cashierInput={basis:cashierDesk.wire.basis,assemblyId:cashierDesk.wire.assemblyId,expectedActorId:f.cashierId,observedHandoff:true};
    const cashierRecorded=await call('PUT',cashierCommand,cashierInput,f.session);expect(cashierRecorded.status).toBe(201);expect(cashierRecorded.wire).toMatchObject({actorId:f.cashierId,receiptId:secondAssembly.receiptId,assemblyId:secondAssembly.previous.id});
    expect(await call('GET',cashierCommand,undefined,f.session)).toEqual({status:200,wire:cashierRecorded.wire});
    expect(await call('PUT',cashierCommand,cashierInput,f.session)).toEqual({status:200,wire:cashierRecorded.wire});
    expect((await call('PUT',cashierPath+'/'+randomUUID(),cashierInput,f.session)).status).toBe(409);
    const counterOrder=randomUUID(),counterPath=root+'/drawers/'+drawer+'/orders/'+counterOrder;
    expect((await call('PUT',counterPath,{expectedMenuId:menuId,channel:'walk-up',note:'',tipCents:0,lines:[{itemId:'napkins',variantId:'regular',quantity:1,modifierIds:[]}]},f.session)).status).toBe(201);
    const counterPaid=await call('POST',counterPath+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:200},f.session);expect(counterPaid.status).toBe(200);
    const counterDeskPath=station+'/drawers/'+drawer+'/receipts/'+counterPaid.wire.receiptId+'/walk-up-handoff';
    const counterDesk=await call('GET',counterDeskPath,undefined,f.session);expect(counterDesk.status).toBe(200);
    expect(counterDesk.wire).toMatchObject({state:'counter-ready',assemblyId:null,orderId:counterOrder});
    const counterInput={basis:counterDesk.wire.basis,assemblyId:null,expectedActorId:f.cashierId,observedHandoff:true};
    expect((await call('PUT',cashierPath+'/'+randomUUID(),counterInput,f.session)).status).toBe(409);
    const counterCmd=counterDeskPath+'/'+randomUUID(),counterHandoff=await call('PUT',counterCmd,counterInput,f.session);
    expect(counterHandoff.status).toBe(201);expect(counterHandoff.wire).toMatchObject({assemblyId:null,orderId:counterOrder,receiptId:counterPaid.wire.receiptId});
    expect(await call('GET',counterCmd,undefined,f.session)).toEqual({status:200,wire:counterHandoff.wire});
    expect(await call('PUT',counterCmd,counterInput,f.session)).toEqual({status:200,wire:counterHandoff.wire});
    expect((await call('PUT',counterDeskPath+'/'+randomUUID(),counterInput,f.session)).status).toBe(409);
    expect((await call('GET',counterDeskPath,undefined,f.session)).wire.state).toBe('handed-off');
    expect((await call('GET',expo)).wire.orders.some((o:{orderId:string})=>o.orderId===counterOrder)).toBe(false);

    // Crew physically completes two tickets in the same native lane before
    // the next expo: stale second revision rejects the entire ready batch.
    const nextA=randomUUID(),nextB=randomUUID();
    for(const next of [nextA,nextB]){
      const path=root+'/drawers/'+drawer+'/orders/'+next;
      expect((await call('PUT',path,{expectedMenuId:menuId,channel:'walk-up',note:'',tipCents:0,lines:[
        {itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]},f.session)).status).toBe(201);
      expect((await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:300},f.session)).status).toBe(200);
    }
    const kitchenBatch=station+'/kitchen/cold/ready-batches/'+randomUUID();
    const batchInput={expectedActorId:f.cashierId,entries:[{drawerId:drawer,orderId:nextA,revision:0,commandId:randomUUID(),physicallyChecked:true},
      {drawerId:drawer,orderId:nextB,revision:1,commandId:randomUUID(),physicallyChecked:true}]};
    expect((await call('PUT',kitchenBatch,batchInput,f.session)).status).toBe(409);
    const untouched=await call('GET',station+'/kitchen/cold?state=active',undefined,f.session);
    expect(untouched.wire.tickets.filter((t:{orderId:string})=>[nextA,nextB].includes(t.orderId)).map((t:{revision:number})=>t.revision)).toEqual([0,0]);
    expect((await call('PUT',kitchenBatch,batchInput,f.foreignSession,f.foreignTenant)).status).toBe(404);
    await cold.getByRole('button',{name:'Active tickets'}).click();
    await cold.getByText('Batch ready prep tickets',{exact:true}).click();const crew=cold.getByRole('region',{name:'Batch ready prep tickets'});
    for(const id of [nextA,nextB])await crew.getByLabel('Physically checked ticket '+id.slice(-6).toUpperCase()+' including its modifiers and recorded allergy notes').check();
    let lostCrew:unknown;
    await prep.route('**/ready-batches/*',async route=>{
      const response=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(response.status()).toBe(201);lostCrew=await response.json();await route.abort();
    },{times:1});
    await crew.getByRole('button',{name:'Mark checked prep tickets ready'}).click();
    await expect(crew.getByRole('button',{name:'Retry original ready batch'})).toBeVisible();
    const crewReplay=prep.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/ready-batches/'));
    await crew.getByRole('button',{name:'Retry original ready batch'}).click();const crewResponse=await crewReplay;
    expect(crewResponse.status()).toBe(200);expect(await crewResponse.json()).toEqual(lostCrew);
    await expect(crew).toContainText('Original ready batch verified: 2 native prep tickets.');
    await board.getByRole('button',{name:'Refresh expo orders'}).click();
    for(const id of [nextA,nextB])await expect(board.getByRole('article',{name:'Expo ticket '+id.slice(-6).toUpperCase()})).toContainText('All routed lanes ready');
    // A simultaneous correction may recall only reviewed native ready tickets,
    // with stale second revision rolling back the entire batch.
    const staleRecall={expectedActorId:f.cashierId,action:'recall',entries:[
      {drawerId:drawer,orderId:nextA,revision:1,commandId:randomUUID(),physicallyChecked:true},
      {drawerId:drawer,orderId:nextB,revision:0,commandId:randomUUID(),physicallyChecked:true}]};
    expect((await call('PUT',station+'/kitchen/cold/ready-batches/'+randomUUID(),staleRecall,f.session)).status).toBe(409);
    const stillReady=await call('GET',station+'/kitchen/cold?state=ready',undefined,f.session);
    expect(stillReady.wire.tickets.filter((t:{orderId:string})=>[nextA,nextB].includes(t.orderId)).map((t:{revision:number})=>t.revision)).toEqual([1,1]);
    await cold.getByRole('button',{name:'Ready tickets'}).click();
    const recallSummary=cold.getByText('Batch recall prep tickets',{exact:true});
    if(await recallSummary.evaluate(node=>!(node.parentElement as HTMLDetailsElement).open))await recallSummary.click();
    const recallCrew=cold.getByRole('region',{name:'Batch recall prep tickets'});
    for(const id of [nextA,nextB])await recallCrew.getByLabel('Physically checked ticket '+id.slice(-6).toUpperCase()+' including its modifiers and recorded allergy notes').check();
    const recallResponse=prep.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/ready-batches/'));
    await recallCrew.getByRole('button',{name:'Recall checked prep tickets'}).click();
    const recalled=await recallResponse;expect(recalled.status()).toBe(201);
    const recallWire=await recalled.json();expect(recallWire.action).toBe('recall');expect(recallWire.results.map((x:{readyAt:string|null})=>x.readyAt)).toEqual([null,null]);
    await expect(recallCrew).toContainText('Original recall batch verified: 2 native prep tickets.');
    const replay=await call('PUT',station+'/kitchen/cold/ready-batches/'+recallWire.id,recalled.request().postDataJSON(),f.session);
    expect(replay.status).toBe(200);expect(replay.wire).toEqual(recallWire);
    await board.getByRole('button',{name:'Refresh expo orders'}).click();
    for(const id of [nextA,nextB])await expect(board.getByRole('article',{name:'Expo ticket '+id.slice(-6).toUpperCase()})).not.toContainText('All routed lanes ready');
    expect(await manager.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{for(const c of contexts)await c.close().catch(()=>undefined);if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
