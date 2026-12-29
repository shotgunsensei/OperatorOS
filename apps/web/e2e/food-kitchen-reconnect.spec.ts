import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px prep board clears old actions offline and rechecks the exact lane before accepting a tap',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41994';
  const tenant='10000000-0000-4000-8000-000000000001',station='10000000-0000-4000-8000-000000000002',routePath='/api/modules/food-truck-ops/register/stations/';
  const actorId='10000000-0000-4000-8000-000000000003',drawerId='10000000-0000-4000-8000-000000000004';
  const orderId='10000000-0000-4000-8000-000000123456',newOrder='10000000-0000-4000-8000-000000654321';
  const nextOrder='10000000-0000-4000-8000-000000222222',lastOrder='10000000-0000-4000-8000-000000333333',foreignOrder='10000000-0000-4000-8000-000000999999';
  let version=2,connectedAgain=false,started=0,savedReady=0;
  let finishLastRefresh!:()=>void;const lastRefresh=new Promise<void>(r=>{finishLastRefresh=r;});
  let unlock!:()=>void;const held=new Promise<void>(r=>{unlock=r;});
  const writes:unknown[]=[];
  const reads:{orderId:string;commandId:string;action:string;revision:number;expectedActorId:string|null}[]=[];
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-reconnect.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname===routePath+'kitchen')return route.fulfill({json:{lanes:[{stationId:station,label:'Downtown truck',lane:'hot'}],nextCursor:'more-stations'}});
    if(url.pathname===routePath+station+'/kitchen/hot'){
      const basis=version;
      if(connectedAgain){started++;await held;}
      if(savedReady===2)await lastRefresh;
      return route.fulfill({json:{tickets:[{drawerId,orderId:savedReady===2?lastOrder:savedReady===1?nextOrder:basis===2?orderId:newOrder,queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:basis,
        lines:[{name:savedReady?'Next bowl':basis===2?'Old bowl':'Fresh bowl',variantName:'Regular',quantity:1,allergyNotes:'',modifiers:[]}]}],next:null}});
    }
    const ticketPath=routePath+station+'/kitchen/hot/tickets/'+drawerId+'/'+(savedReady===0?newOrder:nextOrder);
    const currentOrder=savedReady===0?newOrder:nextOrder;
    if(url.pathname===ticketPath+'/action-receipt'){
      expect(req.method()).toBe('GET');
      const commandId=url.searchParams.get('commandId')!,action=url.searchParams.get('action')!;
      const revision=Number(url.searchParams.get('revision')),expectedActorId=url.searchParams.get('expectedActorId');
      expect(commandId).toMatch(/^[0-9a-f-]{36}$/);expect(action).toBe('ready');expect(revision).toBe(version);
      reads.push({orderId:currentOrder,commandId,action,revision,expectedActorId});
      return route.fulfill({json:{state:'not_recorded',stationId:station,drawerId,lane:'hot',orderId:currentOrder,
        actorId,action,commandId,revision,readyAt:null}});
    }
    if(url.pathname===ticketPath+'/action'){
      expect(req.method()).toBe('PUT');
      const command=req.postDataJSON() as {action:string;revision:number;commandId:string;expectedActorId:string};
      expect(command.expectedActorId).toBe(actorId);writes.push(command);
      const receipt={stationId:station,drawerId,lane:'hot',orderId:currentOrder,actorId,
        action:command.action,commandId:command.commandId,revision:command.revision+1,readyAt:'2027-06-10T12:01:00Z'};
      if(writes.length===1)return route.fulfill({json:{...receipt,orderId:foreignOrder}});
      savedReady++;return route.fulfill({json:receipt});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('combobox',{name:/^Prep lane/}).selectOption(station+':hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  const oldTicket=queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket 123456',exact:true})});
  await expect(oldTicket.getByText(/Old bowl/)).toBeVisible();
  await context.setOffline(true);
  await expect(queue.getByText(/Prep queue paused offline/)).toBeVisible();
  await expect(queue.getByText(/Old bowl/)).toHaveCount(0);
  await expect(queue.getByRole('button',{name:'Mark ready'})).toHaveCount(0);
  version=3;connectedAgain=true;
  await context.setOffline(false);
  try{
    await expect.poll(()=>started).toBeGreaterThan(0);
    await expect(queue.getByRole('button',{name:'Mark ready'})).toHaveCount(0);
    expect(writes).toEqual([]);
  }finally{unlock();}
  const freshTicket=queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket 654321',exact:true})});
  await expect(freshTicket.getByText(/Fresh bowl/)).toBeVisible();
  await queue.getByRole('button',{name:'Mark ready'}).click();
  await expect(queue.getByRole('alert')).toContainText('Check the saved action before retrying the original action');
  await expect(queue.getByText('Ticket marked ready.')).toHaveCount(0);
  await expect(queue.getByRole('heading',{name:'Ticket 222222',exact:true})).toHaveCount(0);
  await expect(queue.getByRole('button',{name:'Mark ready'})).toBeDisabled();
  const kitchen=page.getByRole('region',{name:'Kitchen',exact:true});
  await expect(kitchen.getByRole('combobox',{name:/^Prep lane/})).toBeDisabled();
  await expect(kitchen.getByRole('button',{name:'Refresh prep lanes'})).toBeDisabled();
  await expect(kitchen.getByRole('button',{name:'More stations'})).toBeDisabled();
  await expect(kitchen.getByText('Finish confirming the ticket action before changing prep lanes.')).toBeVisible();
  await expect(queue.getByRole('button',{name:'Ready tickets'})).toBeDisabled();
  expect(writes).toHaveLength(1);
  await expect(queue.getByRole('button',{name:'Retry ticket action',exact:true})).toHaveCount(0);
  await queue.getByRole('button',{name:'Check saved ticket action',exact:true}).click();
  await expect(queue.getByText('No record of this exact action.',{exact:false})).toBeVisible();
  expect(writes).toHaveLength(1);
  await queue.getByRole('button',{name:'Retry ticket action',exact:true}).click();
  await expect(queue.getByText('Ticket marked ready.')).toBeVisible();
  await expect(queue.getByRole('heading',{name:'Ticket 222222',exact:true})).toBeFocused({timeout:3500});
  await queue.getByRole('button',{name:'Mark ready'}).click();
  const lanePicker=page.getByRole('combobox',{name:/^Prep lane/});
  try{
    await expect.poll(()=>savedReady).toBe(2);
    await expect(lanePicker).toBeEnabled();
    await lanePicker.focus();
    await expect(lanePicker).toBeFocused();
    await expect(queue.getByRole('button',{name:'Mark ready'})).toHaveCount(0);
  }finally{finishLastRefresh();}
  await expect(queue.getByRole('heading',{name:'Ticket 333333',exact:true})).toBeVisible();
  await expect(lanePicker).toBeFocused();
  expect(writes).toEqual([
    {action:'ready',revision:3,commandId:expect.any(String),expectedActorId:actorId},
    {action:'ready',revision:3,commandId:expect.any(String),expectedActorId:actorId},
    {action:'ready',revision:3,commandId:expect.any(String),expectedActorId:actorId},
  ]);
  expect(writes[1]).toEqual(writes[0]);
  const firstCommand=(writes[0] as {commandId:string}).commandId,secondCommand=(writes[2] as {commandId:string}).commandId;
  expect(firstCommand).not.toBe(secondCommand);
  expect(reads).toEqual([
    {orderId:newOrder,commandId:firstCommand,action:'ready',revision:3,expectedActorId:null},
    {orderId:newOrder,commandId:firstCommand,action:'ready',revision:3,expectedActorId:actorId},
    {orderId:newOrder,commandId:firstCommand,action:'ready',revision:3,expectedActorId:actorId},
    {orderId:nextOrder,commandId:secondCommand,action:'ready',revision:3,expectedActorId:null},
  ]);
});

for(const wrongReceipt of [false,true]) test(wrongReceipt?
  '390px expedite retries only the original command after an unrelated ticket receipt':
  '390px the exact expedite audit survives its queue refresh without enabling stale actions',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41995';
  const tenant='synthetic-prep-expedite',station='station',drawerId='drawer',orderId='order-123456';
  const stations='/api/modules/food-truck-ops/register/stations/',lanePath=stations+station+'/kitchen/hot';
  const expedite=lanePath+'/tickets/'+drawerId+'/'+orderId+'/expedite';
  const requests:unknown[]=[];
  let requestStored=false,holdRefresh=false,refreshStarted=0;
  let finishRefresh!:()=>void;const refreshHold=new Promise<void>(resolve=>{finishRefresh=resolve;});
  const receipt={stationId:station,drawerId,orderId,lane:'hot',revision:1,ticketRevision:0,
    action:'request',actorId:'fixture-manager',reason:'Synthetic priority review',actedAt:'2027-06-10T12:00:00Z'};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={true}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-expedite-lifetime.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(req.headers()['x-tenant-id']!==tenant)return route.abort();
    if(url.pathname===stations+'kitchen'&&req.method()==='GET')return route.fulfill({json:{lanes:[
      {stationId:station,label:'Test truck',lane:'hot'},{stationId:station,label:'Test truck',lane:'cold'}],nextCursor:null}});
    if(url.pathname===lanePath&&req.method()==='GET'){
      if(holdRefresh){refreshStarted++;await refreshHold;}
      return route.fulfill({json:{tickets:[{drawerId,orderId,queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:0,
        lines:[{name:'Synthetic stew',variantName:'Regular',quantity:1,allergyNotes:'',modifiers:[]}]}],next:null}});
    }
    if(url.pathname===stations+station+'/kitchen/cold'&&req.method()==='GET')return route.fulfill({json:{tickets:[],next:null}});
    if(url.pathname===expedite&&req.method()==='PUT'){
      requests.push(req.postDataJSON()); requestStored=true;
      if(wrongReceipt&&requests.length===1)return route.fulfill({status:201,json:{...receipt,orderId:'different-ticket'}});
      return route.fulfill({status:requests.length===1?201:200,json:receipt});
    }
    if(url.pathname===expedite&&req.method()==='GET'){
      const current=requestStored?receipt:null;
      if(current)holdRefresh=true;
      return route.fulfill({json:{current,audit:current?[current]:[],revision:current?1:0,eligible:true,canApprove:false,ticketRevision:0}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  const picker=page.getByRole('combobox',{name:/^Prep lane/});
  await picker.selectOption(station+':hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  const ticket=queue.getByRole('article').filter({hasText:'Ticket 123456'});
  await ticket.getByText('Manager expedite review',{exact:true}).click();
  const audit=ticket.getByRole('region',{name:'Manager expedite review'});
  await audit.getByRole('button',{name:'Load expedite audit'}).click();
  await audit.getByLabel('Private operational reason').fill(receipt.reason);
  await audit.getByRole('button',{name:'Request expedite',exact:true}).click();
  if(wrongReceipt){
    await expect(audit.getByRole('alert')).toContainText('Could not verify the exact expedite receipt.');
    await expect(audit.getByText('Requested. Another current manager must approve.',{exact:true})).toHaveCount(0);
    await expect(audit.getByRole('button',{name:'Request expedite',exact:true})).toBeDisabled();
    expect(requests).toHaveLength(1);
    await audit.getByRole('button',{name:'Retry original expedite decision',exact:true}).click();
  }
  try{
    await expect.poll(()=>refreshStarted).toBeGreaterThan(0);
    await expect(audit.getByText('Awaiting another current manager.',{exact:true})).toBeVisible();
    await expect(audit.getByRole('button',{name:'Withdraw expedite'})).toBeDisabled();
    await expect(audit.getByRole('button',{name:'Refresh expedite audit'})).toBeDisabled();
    await expect(audit.getByRole('button',{name:'Approve expedite',exact:true})).toHaveCount(0);
    await expect(queue.getByRole('button',{name:'Mark ready'})).toBeDisabled();
  }finally{finishRefresh();}
  await expect(audit.getByRole('button',{name:'Withdraw expedite'})).toBeEnabled();
  await expect(audit.getByRole('status')).toHaveText('Requested. Another current manager must approve.');
  await picker.selectOption(station+':cold');
  await expect(page.getByRole('region',{name:'Cold prep queue'}).getByText('No active tickets on this page.')).toBeVisible();
  await expect(audit).toHaveCount(0);
  await picker.selectOption(station+':hot');
  await ticket.getByText('Manager expedite review',{exact:true}).click();
  await audit.getByRole('button',{name:'Load expedite audit'}).click();
  await expect(audit.getByText('Awaiting another current manager.',{exact:true})).toBeVisible();
  await context.setOffline(true);
  await expect(queue.getByText(/Prep queue paused offline/)).toBeVisible();
  await expect(audit).toHaveCount(0);
  expect(requests).toHaveLength(wrongReceipt?2:1);
  expect(requests[0]).toEqual({action:'request',commandId:expect.any(String),reason:receipt.reason,revision:0,ticketRevision:0});
  if(wrongReceipt)expect(requests[1]).toEqual(requests[0]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px prep staff can isolate allergy-note tickets without changing queue order',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996',tenant='synthetic-prep-notes';
  const stations='/api/modules/food-truck-ops/register/stations/',lanePath=stations+'station/kitchen/hot';
  const writes:string[]=[];
  await page.clock.setFixedTime(new Date('2027-06-10T12:20:00Z'));
  const ticket=(id:string,name:string,note:string)=>({drawerId:'drawer',orderId:id,queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:1,
    lines:[{name,variantName:'Regular',quantity:1,allergyNotes:note,modifiers:[]}]});
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-notes.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(r.method()!=='GET'){writes.push(r.method());return route.abort();}
    if(url.pathname===stations+'kitchen')return route.fulfill({json:{lanes:[{stationId:'station',label:'Downtown truck',lane:'hot'}],nextCursor:null}});
    if(url.pathname!==lanePath)return route.abort();
    if(url.searchParams.get('state')==='ready')return route.fulfill({json:{tickets:[],next:null}});
    if(url.searchParams.has('orderId'))return route.fulfill({json:{tickets:[ticket('later-444444','Later bowl','')],next:null}});
    return route.fulfill({json:{tickets:[
      {...ticket('normal-111111','Regular bowl',''),queuedAt:'2027-06-10T12:17:00Z'},
      {...ticket('note-222222','Módified taco','Sesame note. Check the ticket.'),lines:[
        {name:'Módified taco',variantName:'Regular',quantity:1,allergyNotes:'Sesame note. Check the ticket.',modifiers:['No onions']},
        {name:'Side rice',variantName:'Crispy',quantity:2,allergyNotes:'',modifiers:[]},
      ]},
      {...ticket('note-333333','Modified wrap','Dairy note. Check the ticket.'),queuedAt:'2027-06-10T12:11:00Z'},
    ],next:{drawerId:'drawer',orderId:'note-333333'}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('combobox',{name:/^Prep lane/}).selectOption('station:hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  const filter=queue.getByRole('button',{name:'Show tickets with allergy notes',exact:true});
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 111111','Ticket 222222','Ticket 333333']);
  const waits=queue.getByRole('region',{name:'Prep waiting time'});
  await expect(waits.getByText('Oldest loaded ticket: 20 min waiting')).toBeVisible();
  await waits.getByRole('button',{name:'15+ min (1)',exact:true}).click();
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 222222']);
  await expect(queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket 222222'})}).getByText(/Sesame note/)).toBeVisible();
  await expect(queue.getByText('2 × Side rice',{exact:true})).toBeVisible();
  await expect(queue.getByRole('button',{name:'Go to next prep ticket'})).toHaveCount(0);
  await queue.getByLabel('Find ticket on this page').fill('333333');
  await expect(queue.getByText('The matching ticket is hidden by the waiting-time filter.')).toBeVisible();
  await queue.getByRole('button',{name:'Clear ticket search'}).click();
  await waits.getByRole('button',{name:'Clear waiting-time filter'}).click();
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 111111','Ticket 222222','Ticket 333333']);
  await queue.getByText('Filter by prep item',{exact:true}).click();
  const item=queue.getByRole('textbox',{name:'Prep item or variant',exact:true});
  await item.fill('  MODIFIED ');
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 222222','Ticket 333333']);
  await expect(queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket 222222'})}).getByText(/Sesame note/)).toBeVisible();
  await expect(queue.getByRole('button',{name:'Go to next prep ticket'})).toHaveCount(0);
  await item.fill('regular taco');
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 222222']);
  const matched=queue.getByRole('listitem').filter({hasText:'Módified taco'});
  await expect(matched.getByText('Matches item filter',{exact:true})).toBeVisible();
  await expect(matched).toContainText('No onions');
  await expect(matched).toContainText('Sesame note');
  const side=queue.getByRole('listitem').filter({hasText:'Side rice'});
  await expect(side).toBeVisible();
  await expect(side.getByText('Matches item filter',{exact:true})).toHaveCount(0);
  await item.fill('taco crispy');
  await expect(queue.getByText('No active tickets match this item on this page.')).toBeVisible();
  await item.fill('sesame');
  await expect(queue.getByText('No active tickets match this item on this page.')).toBeVisible();
  await item.fill('regular');
  await expect(queue.getByText('Filter by prep item (on)',{exact:true})).toBeVisible();
  await filter.click();
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 222222','Ticket 333333']);
  await queue.getByRole('button',{name:'Clear prep item filter'}).click();
  await expect(item).toBeFocused();
  await filter.click();
  await filter.click({timeout:3500});
  await expect(filter).toHaveAttribute('aria-pressed','true');
  await expect(queue.getByRole('heading',{name:/Ticket [0-9]/})).toHaveText(['Ticket 222222','Ticket 333333']);
  await expect(queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket 222222'})}).getByText('Sesame note. Check the ticket.',{exact:false})).toBeVisible();
  await expect(queue.getByText('2 of 3 tickets on this page')).toBeVisible();
  await expect(queue.getByRole('button',{name:'Go to next prep ticket'})).toHaveCount(0);
  await queue.getByRole('button',{name:'Next tickets'}).click();
  await expect(queue.getByText('No tickets with allergy notes on this page.')).toBeVisible();
  await filter.click();
  await expect(queue.getByRole('heading',{name:'Ticket 444444'})).toBeVisible();
  await queue.getByRole('button',{name:'Back to first page'}).click();
  await filter.click();
  await context.setOffline(true);
  await expect(queue.getByText(/Prep queue paused offline/)).toBeVisible();
  await expect(filter).toHaveCount(0);
  await expect(waits).toHaveCount(0);
  await expect(queue.getByText(/Sesame note/)).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px prep ticket number lookup is exact, page-scoped and withholds ambiguous actions',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41999';
  const tenant='synthetic-kitchen-find',station='station',stations='/api/modules/food-truck-ops/register/stations/';
  const first={drawerId:'drawer-a',orderId:'order-a-1A2B3C',queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:1,
    lines:[{name:'Hot bowl',variantName:'Regular',quantity:1,allergyNotes:'',modifiers:[]}]};
  const duplicate={...first,drawerId:'drawer-b',orderId:'order-b-1a2b3c',lines:[{...first.lines[0],name:'Second bowl',allergyNotes:'Sesame note'}]};
  const unique={...first,drawerId:'drawer-c',orderId:'order-c-ABCDEF',lines:[{...first.lines[0],name:'Exact grilled wrap',allergyNotes:'Check sesame note'}]};
  const later={...unique,drawerId:'drawer-d',orderId:'order-d-987654',lines:[{...first.lines[0],name:'Paged hot plate'}]};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-ticket-find.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  const writes:string[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(req.method()!=='GET'){writes.push(url.pathname);return route.abort();}
    if(url.pathname===stations+'kitchen')return route.fulfill({json:{lanes:[{stationId:station,label:'Downtown truck',lane:'hot'}],nextCursor:null}});
    if(url.pathname===stations+station+'/kitchen/hot'){
      const paged=url.searchParams.has('drawerId')||url.searchParams.has('orderId');
      if(paged)expect(Object.fromEntries(url.searchParams)).toEqual({state:'active',drawerId:unique.drawerId,orderId:unique.orderId});
      if(url.searchParams.get('ticketSuffix')==='987654')return route.fulfill({json:{tickets:[later],next:null}});
      if(url.searchParams.get('state')==='ready')return route.fulfill({json:{tickets:[],next:null}});
      return route.fulfill({json:paged?{tickets:[later],next:null}:{tickets:[first,duplicate,unique],next:{drawerId:unique.drawerId,orderId:unique.orderId}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('combobox',{name:/^Prep lane/}).selectOption(station+':hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  const query=queue.getByRole('textbox',{name:'Find ticket on this page',exact:true});
  const ready=queue.getByRole('button',{name:'Mark ready',exact:true});
  await expect(ready).toHaveCount(3);
  await query.fill('ABC');
  await expect(queue.getByText('Enter all six characters of the prep ticket number.')).toBeVisible();
  await expect(ready).toHaveCount(0);
  await queue.getByRole('button',{name:'Show tickets with allergy notes'}).click();
  await query.fill('1a2b3c');
  await expect(queue.getByText('More than one ticket has this number on this page. Clear the search and review each ticket.')).toBeVisible();
  await expect(ready).toHaveCount(0);
  await query.fill('abcdef');
  await expect(queue.getByRole('heading',{name:'Ticket ABCDEF'})).toBeVisible();
  await expect(ready).toHaveCount(1);
  await expect(queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket ABCDEF'})}).getByText('Check sesame note',{exact:false})).toBeVisible();
  await expect(queue.getByRole('button',{name:'Go to next prep ticket'})).toHaveCount(0);
  await queue.getByRole('button',{name:'Show tickets with allergy notes'}).click();
  await query.fill('987654');
  await expect(queue.getByText('No exact ticket number on this page.')).toBeVisible();
  await queue.getByRole('button',{name:'Next tickets'}).click();
  await expect(query).toHaveValue('987654');
  await expect(queue.getByRole('heading',{name:'Ticket 987654'})).toBeVisible();
  await expect(ready).toHaveCount(1);
  await queue.getByRole('button',{name:'Find exact ticket across this lane'}).click();
  await expect(queue.getByText('One exact ticket in this lane and selected status.')).toBeVisible();
  await expect(queue.getByRole('heading',{name:'Ticket 987654'})).toBeVisible();
  await expect(ready).toHaveCount(1);
  await context.setOffline(true);
  await expect(query).toHaveCount(0);
  await expect(ready).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for(const scenario of ['lost','conflicting','unchanged','find'])test('390px prep staffing '+scenario,async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41994';
 const tenant='synthetic-prep-assignment',station='test-truck',base='/api/modules/food-truck-ops/register/stations/';
 const commands:unknown[]=[];
 let reads=0;
 let assignment:{staffId:string|null;revision:number}={staffId:null,revision:3};
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import Kitchen from './src/components/industry/FoodTruckKitchen';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
   createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={true}/>);
 `},bundle:true,write:false,outfile:'prep-assignment-recovery.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src')}});
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   if(url.pathname===base+'kitchen')return route.fulfill({json:{lanes:[{stationId:station,label:'Downtown truck',lane:'hot'}],nextCursor:null}});
   if(url.pathname===base+'cashiers'){
     if(scenario==='find'&&!url.searchParams.has('after')){
       return route.fulfill({json:{cashiers:[{id:'worker-other',name:'Other Cook'}],nextCursor:'fixture-next'}});
     }
     return route.fulfill({json:{cashiers:[{id:'worker-abc123',name:scenario==='find'?'Rósa Cook':'Fixture Cook'}],nextCursor:null}});
   }
   if(url.pathname===base+station+'/kitchen/hot')return route.fulfill({json:{tickets:[],next:null}});
   if(url.pathname===base+station+'/kitchen/hot/assignment'){
     if(req.method()==='GET'){reads++;return route.fulfill({json:assignment});}
     expect(req.method()).toBe('PUT');
     const command=req.postDataJSON();commands.push(command);
     expect(command).toEqual({staffId:'worker-abc123',revision:3,commandId:expect.any(String)});
     if(scenario==='unchanged'&&commands.length===1)return route.abort('failed');
     assignment={staffId:scenario==='conflicting'?'different-worker':command.staffId,revision:4};
     if(scenario!=='lost')return route.fulfill({json:assignment});
     return route.abort('failed');
   }
   return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);
 await page.addScriptTag({content:code.outputFiles[0].text});
 await page.getByRole('combobox',{name:/^Prep lane/}).selectOption(station+':hot');
 await page.getByRole('button',{name:'Manage lane staff'}).click();
 const form=page.getByRole('form',{name:'Lane staff assignment'});
 if(scenario==='find'){
   const search=form.getByRole('searchbox',{name:'Find eligible staff'});
   await search.fill('rosa');
   await expect(form.getByText('No matches in loaded staff')).toBeVisible();
   await form.getByRole('button',{name:'More eligible staff'}).click();
   await expect(form.getByText('1 match in loaded staff')).toBeVisible();
   const staff=form.getByLabel('Assigned prep staff');
   await expect(staff.locator('option[value="worker-other"]')).toHaveCount(0);
   await expect(staff.locator('option[value="worker-abc123"]')).toHaveText('Rósa Cook');
   await form.getByLabel('Assigned prep staff').selectOption('worker-abc123');
   await search.fill('other');
   await expect(form.getByLabel('Assigned prep staff')).toHaveValue('worker-abc123');
   await form.getByRole('button',{name:'Clear staff search'}).click();
   await expect(search).toBeFocused();
   await expect(search).toHaveValue('');
   expect(commands).toEqual([]);
 }
 await form.getByLabel('Assigned prep staff').selectOption('worker-abc123');
 await form.getByRole('button',{name:'Save assignment'}).click();
 if(scenario==='conflicting'){
   await expect(form.getByRole('alert')).toContainText('The current lane assignment could not be confirmed');
   await expect(form.getByText('Prep staff assigned.')).toHaveCount(0);
   await expect(form.getByRole('button',{name:'Retry assignment'})).toHaveCount(0);
 }else if(scenario==='unchanged'){
   await expect(form.getByRole('alert')).toContainText('The original assignment is unchanged');
   expect(commands).toHaveLength(1);
   await form.getByRole('button',{name:'Retry assignment'}).click();
   await expect(form.getByText('Prep staff assigned.')).toBeVisible();
   expect(commands[1]).toEqual(commands[0]);
 }else if(scenario==='find'){
   await expect(form.getByText('Prep staff assigned.')).toBeVisible();
   await expect(form.getByLabel('Assigned prep staff')).toHaveValue('worker-abc123');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 }else{
   await expect(form.getByText('Verified the current prep staff assignment. No automatic retry was sent.')).toBeVisible();
   await expect(form.getByLabel('Assigned prep staff')).toHaveValue('worker-abc123');
 }
 expect(commands).toHaveLength(scenario==='unchanged'?2:1);expect(reads).toBe(scenario==='find'?1:2);
});

test('390px prep tally groups only plain lines and focuses the exact special ticket',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41998',tenant='synthetic-prep-tally';
  const stations='/api/modules/food-truck-ops/register/stations/',lanePath=stations+'station/kitchen/hot';
  const writes:string[]=[];
  const ticket=(drawerId:string,orderId:string,lines:unknown[])=>({drawerId,orderId,queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:1,lines});
  const line=(name:string,variantName:string,quantity:number,allergyNotes='',modifiers:string[]=[])=>({name,variantName,quantity,allergyNotes,modifiers});
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-tally.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(r.method()!=='GET'){writes.push(r.method());return route.abort();}
    if(url.pathname===stations+'kitchen')return route.fulfill({json:{lanes:[{stationId:'station',label:'Downtown truck',lane:'hot'}],nextCursor:null}});
    if(url.pathname!==lanePath)return route.abort();
    return route.fulfill({json:{tickets:[
      ticket('drawer-a','order-111111',[line('Bowl','Regular',2),line('Bowl','Large',1),line('Bowl','Regular',1,'Sesame note')]),
      ticket('drawer-b','other-111111',[line('Bowl','Regular',3),line('Bowl','Regular',2,'',['No onions'])]),
    ],next:{drawerId:'drawer-b',orderId:'other-111111'}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('combobox',{name:/^Prep lane/}).selectOption('station:hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  await queue.getByText('Prep tally for this page',{exact:true}).click();
  const tally=queue.getByRole('region',{name:'Plain prep quantities'});
  await expect(tally).toContainText('5 × Bowl · Regular');
  await expect(tally).toContainText('1 × Bowl · Large');
  await expect(tally).not.toContainText('No onions');
  await expect(queue.getByText('More tickets exist.',{exact:false})).toBeVisible();
  const headings=queue.getByRole('heading',{name:'Ticket 111111'});
  await expect(headings).toHaveCount(2);
  await queue.getByRole('button',{name:/Ticket 111111 · position 2/}).click();
  await expect(headings.nth(1)).toBeFocused();
  await expect(headings.nth(0).locator('..').getByText('Sesame note',{exact:false})).toBeVisible();
  await expect(headings.nth(1).locator('..').getByText('No onions',{exact:true})).toBeVisible();
  await expect(headings.nth(1).locator('..').getByText('Sesame note',{exact:false})).toHaveCount(0);
  await queue.getByRole('button',{name:'Show tickets with allergy notes'}).click();
  await expect(queue.getByText('Prep tally for this page')).toHaveCount(0);
  await queue.getByRole('button',{name:'Show tickets with allergy notes'}).click();
  await expect(queue.getByText('Prep tally for this page')).toBeVisible();
  await context.setOffline(true);
  await expect(queue.getByText('Prep tally for this page')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('paid pickup window follows the exact ready action on phone and desktop without implying checkout',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42641';
  const tenant='10000000-0000-4000-8000-000000000001',station='10000000-0000-4000-8000-000000000002';
  const actorId='10000000-0000-4000-8000-000000000003',drawerId='10000000-0000-4000-8000-000000000004';
  const orderId='10000000-0000-4000-8000-000000123456',releasedOrder='10000000-0000-4000-8000-000000123457',
    staleOrder='10000000-0000-4000-8000-000000123458',changedOrder='10000000-0000-4000-8000-000000123459';
  const routePath='/api/modules/food-truck-ops/register/stations/';
  const paidWindow={state:'recorded',start:'2089-12-12T22:15:00.000Z',end:'2089-12-12T22:30:00.000Z',
    date:'2089-12-12',timezone:'America/New_York',localStart:'17:15',localEnd:'17:30'};
  const initial={drawerId,orderId,queuedAt:'2026-12-26T15:00:00.000Z',readyAt:null,revision:1,pickupWindow:paidWindow,
    lines:[{name:'Recorded pickup bowl',variantName:'Regular',quantity:1,allergyNotes:'Contains wheat',modifiers:[]}]};
  let saved=false;const writes:unknown[]=[];
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:
    "import React from 'react';import {createRoot} from 'react-dom/client';import Kitchen from './src/components/industry/FoodTruckKitchen';"+
    "localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Kitchen tenant={"+JSON.stringify(tenant)+"} canManage={false}/>);"},
    bundle:true,write:false,outfile:'food-kitchen-pickup-window.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname===routePath+'kitchen')return route.fulfill({json:{lanes:[{stationId:station,label:'Downtown truck',lane:'hot'}],nextCursor:null}});
    if(url.pathname===routePath+station+'/kitchen/hot'){
      const other=[
        {...initial,orderId:releasedOrder,pickupWindow:{state:'unassigned'}},
        {...initial,orderId:staleOrder,pickupWindow:{state:'review_required'}},
        {...initial,orderId:changedOrder,pickupWindow:{...paidWindow,state:'historical'}},
      ];
      return route.fulfill({json:{tickets:url.searchParams.get('state')==='ready'?(saved?[{...initial,readyAt:'2026-12-26T15:01:00.000Z',revision:2}]:[]):[...(!saved?[initial]:[]),...other],next:null}});
    }
    const path=routePath+station+'/kitchen/hot/tickets/'+drawerId+'/'+orderId;
    if(url.pathname===path+'/action-receipt'){
      expect(req.method()).toBe('GET');
      return route.fulfill({json:{state:'not_recorded',stationId:station,drawerId,lane:'hot',orderId,actorId,
        action:url.searchParams.get('action'),commandId:url.searchParams.get('commandId'),revision:Number(url.searchParams.get('revision')),readyAt:null}});
    }
    if(url.pathname===path+'/action'){
      expect(req.method()).toBe('PUT');const command=req.postDataJSON();
      expect(command).toMatchObject({action:'ready',revision:1,expectedActorId:actorId});
      writes.push(command);saved=true;
      return route.fulfill({json:{stationId:station,drawerId,lane:'hot',orderId,actorId,action:command.action,
        commandId:command.commandId,revision:2,readyAt:'2026-12-26T15:01:00.000Z'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('combobox',{name:/^Prep lane/}).selectOption(station+':hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  const card=(id:string)=>queue.getByRole('article').filter({has:page.getByRole('heading',{name:'Ticket '+id,exact:true})});
  const original=card('123456');
  await expect(original.getByText('Recorded pickup window',{exact:true})).toBeVisible();
  await expect(original.getByText('2089-12-12 · 17:15–17:30 · America/New_York')).toBeVisible();
  await expect(original.getByText('Contains wheat')).toBeVisible();
  await expect(card('123457').getByText('Pickup slot released; no assigned window.')).toBeVisible();
  await expect(card('123458').getByText('Pickup window needs manager verification.')).toBeVisible();
  await expect(card('123458').getByText(/17:15/)).toHaveCount(0);
  await expect(card('123459').getByText('Previously recorded pickup window — manager review needed.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(writes).toHaveLength(0);
  await original.getByRole('button',{name:'Mark ready'}).click();
  await expect(queue.getByText('Ticket marked ready.')).toBeVisible();
  expect(writes).toHaveLength(1);
  await queue.getByRole('button',{name:'Ready tickets'}).click();
  await expect(original.getByText('2089-12-12 · 17:15–17:30 · America/New_York')).toBeVisible();
  await page.setViewportSize({width:1280,height:900});
  await expect(original.getByText('Recorded pickup window',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
