import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Signed-in phone UI requests and refreshes waitlist status with an exact retained receipt',async({page})=>{
  const origin='http://127.0.0.1:41895',tenant='church-event-tenant';
  const path='/api/modules/church-ops/industry-operations/free-events';
  const commands:unknown[]=[];
  let state:null|'waitlisted'|'confirmed'=null;
  const row={id:'7f25f947-88d8-4177-9002-de4aef681641',title:'Synthetic members-only event',
    date:'2027-12-05',time:'09:00',location:'Hall',version:2,status:'open',registrationId:null};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchFreeEventMember from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchFreeEventMember/>);
  `},bundle:true,write:false,outfile:'church-free-event-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{events:[{...row,registrationStatus:state}]}});
    if(url.pathname===path+'/request'){
      commands.push(route.request().postDataJSON());
      state='waitlisted';
      if(commands.length===1)return route.abort();
      return route.fulfill({json:{receiptId:'one-event-receipt',status:state}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church free-event fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load available events',exact:true}).click();
  await page.getByRole('button',{name:'Request a free seat',exact:true}).click();
  await page.getByRole('button',{name:'Confirm request',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Retry this same request');
  await expect(page.getByRole('button',{name:'Load available events',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Retry same request',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Receipt one-event-receipt');
  await expect(page.getByText('Your registration: waitlisted',{exact:true})).toBeVisible();
  state='confirmed';
  await page.getByRole('button',{name:'Load available events',exact:true}).click();
  await expect(page.getByText('Your registration: confirmed',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/pay|send/i})).toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
});

test('Phone coordinator cannot use a stale waitlist confirmation to release a newly promoted seat',async({page})=>{
  const tenant='church-removal',origin='http://127.0.0.1:41905';
  const path='/api/modules/church-ops/industry-operations/free-events/fixture-event/coordinator';
  const eventRow={id:'fixture-event',tenantId:tenant,kind:'church_free_event',title:'Free event',status:'open',version:3,
    data:{date:'2027-12-05',time:'09:00',location:'Hall',capacity:'1'}};
  const registration={id:'fixture-seat',userId:'fictional adult',version:1,status:'waitlisted'};
  const writes:unknown[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchFreeEventCoordinator} from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    function Host(){
      const [error,setError]=useState('');
      const unwritable=async()=>{throw new Error('unexpected generic write');};
      const run=async(action)=>{try{setError('');return await action();}catch(e){setError(e.message);}};
      return <>{error&&<p role="alert">{error}</p>}<ChurchFreeEventCoordinator tenantId={${JSON.stringify(tenant)}}
        records={[${JSON.stringify(eventRow)}]} disabled={false} create={unwritable} update={unwritable}
        run={run} reload={()=>{}} onCapacityReceipt={()=>{}}/></>;
    }
    createRoot(document.getElementById('root')!).render(<Host/>);
  `},bundle:true,write:false,outfile:'church-free-removal-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{eventId:eventRow.id,eventVersion:eventRow.version,registrations:[registration]}});
    if(url.pathname===path+'/remove'){
      writes.push(route.request().postDataJSON());
      return route.fulfill({status:409,json:{error:'This registration or event changed. Reload the queue and review its current seat status.'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Free events and waitlists',{exact:true}).click();
  await page.getByRole('button',{name:'Load coordinator queue'}).click();
  await page.getByRole('button',{name:'Review removal'}).click();
  await expect(page.getByRole('region',{name:'Confirm exact registration removal'})).toContainText('Remove only this waitlist entry?');
  registration.version=2;registration.status='confirmed';
  await page.getByRole('button',{name:'Remove this registration'}).click();
  await expect(page.getByRole('alert')).toContainText('current seat status');
  await expect(page.getByRole('region',{name:'Coordinator queue'})).toHaveCount(0);
  await page.getByRole('button',{name:'Load coordinator queue'}).click();
  await page.getByRole('button',{name:'Review removal'}).click();
  await expect(page.getByRole('region',{name:'Confirm exact registration removal'})).toContainText('Remove this confirmed seat?');
  expect(writes).toEqual([{registrationId:'fixture-seat',eventVersion:3,registrationVersion:1,expectedStatus:'waitlisted',confirmed:true}]);
});

test('Phone coordinator must review the exact event before terminal registration closure',async({page})=>{
  const tenant='church-close-tenant',origin='http://127.0.0.1:41907';
  const event=(id:string,location:string)=>({id,tenantId:tenant,kind:'church_free_event',title:'Free event',
    status:'open',version:3,data:{date:'2027-12-05',time:'09:00',location,capacity:'10'}});
  const fixtures=[event('north','North Hall'),event('south','South Hall')];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchFreeEventCoordinator} from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    const writes=[];
    window.churchCloseWrites=writes;
    function Host(){
      const [rows,setRows]=useState(${JSON.stringify(fixtures)});
      const update=async(row,patch,verify)=>{
        writes.push([row.id,row.version,patch]);
        const saved={...row,...patch,version:row.version+1};
        if(!verify?.(saved))throw new Error('Unverified fixture receipt');
        setRows(items=>items.map(item=>item.id===row.id?saved:item));
        return saved;
      };
      return <><button onClick={()=>setRows(items=>items.map(item=>item.id==='south'?{...item,version:4}:item))}>Simulate refreshed event</button>
        <ChurchFreeEventCoordinator tenantId={${JSON.stringify(tenant)}} records={rows} disabled={false}
          create={async()=>{throw new Error('Unexpected create')}} update={update} run={async action=>action()}
          reload={()=>{}} onCapacityReceipt={()=>{}}/></>;
    }
    createRoot(document.getElementById('root')!).render(<Host/>);
  `},bundle:true,write:false,outfile:'church-free-close-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({contentType:'text/html',
    body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'}):route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Free events and waitlists',{exact:true}).click();
  const north=page.getByRole('article',{name:'Free event',exact:true}).filter({hasText:'North Hall'});
  const south=page.getByRole('article',{name:'Free event',exact:true}).filter({hasText:'South Hall'});
  const review=south.getByRole('region',{name:'Review exact registration close'});
  const choose=south.getByRole('button',{name:'Review registration close',exact:true});
  const confirmed=review.getByRole('button',{name:'Confirm registration close',exact:true});
  const writes=()=>page.evaluate(()=>(window as unknown as {churchCloseWrites:unknown[]}).churchCloseWrites);
  await choose.click();
  await expect(review).toContainText('South Hall');
  await expect(review).toContainText('cannot be reopened');
  await expect(north.getByRole('region',{name:'Review exact registration close'})).toHaveCount(0);
  expect(await writes()).toEqual([]);
  await review.getByRole('button',{name:'Cancel close review'}).click();
  await expect(review).toHaveCount(0);
  expect(await writes()).toEqual([]);
  await choose.click();
  await page.getByRole('button',{name:'Simulate refreshed event'}).click();
  await expect(review).toContainText('event changed');
  await expect(confirmed).toBeDisabled();
  await review.getByRole('button',{name:'Cancel close review'}).click();
  await choose.click();
  await page.evaluate(()=>localStorage.setItem('activeTenantId','other-organization'));
  await confirmed.click();
  expect(await writes()).toEqual([]);
  await page.evaluate(active=>localStorage.setItem('activeTenantId',active),tenant);
  await choose.click();
  await confirmed.click();
  await expect(south.getByText(/South Hall.*closed/)).toBeVisible();
  await expect(north.getByText(/North Hall.*open/)).toBeVisible();
  expect(await writes()).toEqual([['south',4,{status:'closed'}]]);
});


test('Phone coordinator edits a private event then explicitly opens its exact saved revision',async({page})=>{
  const tenant='church-draft-tenant',origin='http://127.0.0.1:41917';
  const fixture={id:'draft-event',tenantId:tenant,kind:'church_free_event',title:'Practice event',status:'draft',version:1,
    data:{date:'2027-12-05',time:'09:00',location:'North Hall',capacity:'10'}};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchFreeEventCoordinator} from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    window.draftWrites=[];
    function Host(){
      const [row,setRow]=useState(${JSON.stringify(fixture)});
      const update=async(record,patch,verify)=>{
        window.draftWrites.push([record.version,patch]);const saved={...record,...patch,version:record.version+1};
        if(!verify?.(saved))throw new Error('Receipt did not match');
        setRow(saved);return saved;
      };
      return <><button onClick={()=>setRow(row=>({...row,version:row.version+1}))}>Refresh draft revision</button>
        <ChurchFreeEventCoordinator tenantId={${JSON.stringify(tenant)}} records={[row]} disabled={false}
          create={async()=>{throw new Error('Unexpected create')}} update={update} run={async action=>action()}
          reload={()=>{}} onCapacityReceipt={()=>{}}/></>;
    }
    createRoot(document.getElementById('root')!).render(<Host/>);
  `},bundle:true,write:false,outfile:'church-free-draft-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({contentType:'text/html',
    body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'}):route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Free events and waitlists',{exact:true}).click();
  await page.getByRole('button',{name:'Edit private event draft'}).click();
  const editor=page.getByRole('form',{name:'Edit private event schedule'});
  await editor.getByLabel('Event location').fill('South Hall');
  await editor.getByLabel('Seat capacity').fill('12');
  await editor.getByRole('button',{name:'Save current private draft'}).click();
  await expect(page.getByRole('article',{name:'Practice event'})).toContainText('South Hall');
  const writes=()=>page.evaluate(()=>(window as unknown as {draftWrites:unknown[]}).draftWrites);
  await page.getByRole('button',{name:'Open to signed-in organization members'}).click();
  await expect(page.getByRole('group',{name:'Review exact event publication'})).toContainText('12 seats');
  await page.getByRole('button',{name:'Refresh draft revision'}).click();
  await expect(page.getByRole('button',{name:'Confirm open registration'})).toHaveCount(0);
  expect(await writes()).toHaveLength(1);
  await page.getByRole('button',{name:'Cancel draft review'}).click();
  await page.getByRole('button',{name:'Open to signed-in organization members'}).click();
  await page.getByRole('button',{name:'Confirm open registration'}).click();
  await expect(page.getByRole('article',{name:'Practice event'})).toContainText(/South Hall.*open/);
  expect(await writes()).toEqual([[1,{title:'Practice event',data:{date:'2027-12-05',time:'09:00',location:'South Hall',capacity:'12'}}],[3,{status:'open'}]]);
});


test('Phone coordinator reuses a closed event only as a reviewed private draft with a new date',async({page})=>{
  const tenant='repeat-event-tenant',origin='http://127.0.0.1:41937';
  const source={id:'closed-source',tenantId:tenant,kind:'church_free_event',title:'Community breakfast',
    status:'closed',version:4,data:{date:'2027-01-02',time:'09:00',location:'Community Hall',capacity:'30'}};
  const foreign={...source,id:'foreign-source',tenantId:'other-tenant',title:'Foreign event'};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchFreeEventCoordinator} from './src/components/industry/ChurchFreeEvents';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    const writes=[];window.repeatEventWrites=writes;
    function Host(){
      const [rows,setRows]=useState(${JSON.stringify([source,foreign])});
      const create=async(input,verify)=>{
        writes.push(input);
        const saved={...input,id:'new-draft',tenantId:${JSON.stringify(tenant)},version:1};
        if(!verify?.(saved))throw new Error('Unverified fixture draft');
        setRows(previous=>[saved,...previous]);return saved;
      };
      return <ChurchFreeEventCoordinator tenantId={${JSON.stringify(tenant)}} records={rows} disabled={false}
        create={create} update={async()=>{throw new Error('Unexpected update')}} run={async action=>action()}
        reload={()=>{}} onCapacityReceipt={()=>{}}/>;
    }
    createRoot(document.getElementById('root')!).render(<Host/>);
  `},bundle:true,write:false,outfile:'church-repeat-event-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>route.request().url()===origin+'/'?route.fulfill({contentType:'text/html',
    body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'}):route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Free events and waitlists',{exact:true}).click();
  const section=page.getByRole('region',{name:'Prepare a repeat free event'});
  const picker=section.getByLabel('Previous closed event');
  await expect(picker.locator('option')).toHaveCount(2);
  await picker.selectOption('closed-source');
  await section.getByRole('button',{name:'Prepare next event draft'}).click();
  const form=section.getByRole('form',{name:'Review new repeat event draft'});
  await expect(form.getByLabel('New event date')).toHaveValue('');
  await expect(form.getByLabel('Repeat event title')).toHaveValue(source.title);
  await expect(form.getByLabel('Reviewed seat limit')).toHaveValue('30');
  await form.getByLabel('New event date').fill('2027-01-02');
  await form.getByLabel('I reviewed the new schedule and seat limit.').check();
  await form.getByRole('button',{name:'Create reviewed private repeat draft'}).click();
  await expect(section.getByRole('alert')).toContainText('after the original event');
  const writes=()=>page.evaluate(()=>(window as unknown as {repeatEventWrites:unknown[]}).repeatEventWrites);
  expect(await writes()).toEqual([]);
  await form.getByLabel('New event date').fill('2027-02-06');
  await form.getByLabel('Reviewed seat limit').fill('25');
  await form.getByRole('button',{name:'Create reviewed private repeat draft'}).click();
  await expect(page.getByRole('article',{name:source.title,exact:true}).filter({hasText:'2027-02-06'})).toContainText('draft');
  expect(await writes()).toEqual([{kind:'church_free_event',status:'draft',title:source.title,
    data:{date:'2027-02-06',time:'09:00',location:'Community Hall',capacity:'25'}}]);
  await expect(page.getByRole('article',{name:source.title,exact:true}).filter({hasText:source.data.date})).toContainText('closed');
});
