import { expect,test,type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { build } from 'esbuild';

// The production pickup pilot stays unmounted. Render its real component in
// Chromium with an HTTP-shaped synthetic boundary that cannot reach any service.
const origin='http://127.0.0.1:55787';
const station='3b729de0-2161-4ddd-8bd2-b2caf6ceb537';
const tenant='bbeb5ced-55f2-4059-b8b1-5ac38a422045';
const actor='a8f1cdbc-6eb0-4a9a-b0e5-4fefb18412ab';
const receipt='499c4d0e-07be-41ef-b84b-6d3779a4428e';
const privateName='Synthetic Private Order Name';
const privateLink='https://private.example.test/not-for-pickup';
const code='JX6G9R';
const base='/api/modules/food-truck-ops/register/stations/'+station+'/pickup-display';
let bundle:string;

test.beforeAll(async()=>{
  const root=resolve(import.meta.dirname,'..');
  const require=createRequire(resolve(root,'package.json'));
  const palette=readFileSync(resolve(root,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if(!palette)throw new Error('The canonical palette could not be read');
  const result=await build({
    stdin:{resolveDir:root,loader:'tsx',contents:`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import Pickup,{FoodTruckPaidPickupHandoff} from './src/components/industry/FoodTruckPickupDisplayPilot';
      import Menu from './src/components/industry/FoodTruckPickupMenuPreview';
      function ReceiptSwitch(){
        const [receiptId,setReceiptId]=React.useState(${JSON.stringify(receipt)});
        return <><button type="button" onClick={()=>setReceiptId('next-receipt')}>Select another receipt</button>
          <FoodTruckPaidPickupHandoff tenant=${JSON.stringify(tenant)} station=${JSON.stringify(station)} receiptId={receiptId} /></>;
      }
      createRoot(document.getElementById('fixture')).render(location.search==='?paid' ? <ReceiptSwitch/> : location.search==='?menu'
        ? <Menu tenant=${JSON.stringify(tenant)} station=${JSON.stringify(station)} stop="synthetic-stop" />
        : <Pickup tenant=${JSON.stringify(tenant)} station=${JSON.stringify(station)} />);
    `},
    bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"'},
    alias:{'@':resolve(root,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    plugins:[{name:'immutable-loopback-api-stub',setup(plugin){
      plugin.onResolve({filter:/components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'palette',namespace:'pickup-palette'}));
      plugin.onLoad({filter:/.*/,namespace:'pickup-palette'},()=>({contents:'export '+palette,loader:'js'}));
      plugin.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'pickup-api',namespace:'pickup-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'pickup-fixture'},()=>({loader:'js',contents:`
        const path=(station)=>'/api/modules/food-truck-ops/register/stations/'+encodeURIComponent(station)+'/pickup-display';
        async function send(tenant,route,method='GET',data,signal){
          const response=await fetch(route,{method,signal,cache:'no-store',headers:{
            'content-type':'application/json','x-tenant-id':tenant,
          },body:data===undefined?undefined:JSON.stringify(data)});
          const result=await response.json();
          if(!response.ok)throw result;
          return result;
        }
        export const getActiveTenantId=()=>"bbeb5ced-55f2-4059-b8b1-5ac38a422045";
        export const foodRegisterApi={
          pickupMenuPreview:(tenant,stop,station,signal)=>send(tenant,'/menu/'+station+'/'+stop,'GET',undefined,signal),
          pickupBoard:(tenant,station,signal)=>send(tenant,path(station)+'/board','GET',undefined,signal),
          pickupStatus:(tenant,station,code,signal)=>send(tenant,path(station)+'/entries/'+encodeURIComponent(code),'GET',undefined,signal),
          admitCurrentPickup:(tenant,station,receipt,signal)=>send(tenant,path(station)+'/receipts/'+encodeURIComponent(receipt)+'?current=1','PUT',{},signal),
          admitPickup:(tenant,station,receipt)=>send(tenant,path(station)+'/receipts/'+encodeURIComponent(receipt),'PUT',{}),
          endPickup:(tenant,station,code,command,signal)=>send(tenant,path(station)+'/entries/'+encodeURIComponent(code),'PUT',command,signal),
          pickupDisposition:(tenant,station,code,command,signal)=>send(tenant,path(station)+'/entries/'+encodeURIComponent(code)+'/disposition?'+new URLSearchParams(command),'GET',undefined,signal),
        };
      `}));
    }}],
  });
  bundle=result.outputFiles[0].text;
});

type Disposition={action:string;commandId:string};

async function mount(page:Page) {
  let mode:'good'|'malformed'|'failed'='good';
  let lookupState='preparing';
  const lookups:string[]=[];
  const dispositions:Disposition[]=[];
  const admissions:string[]=[];
  const denied:string[]=[];
  let committed:Disposition|null=null;
  let mismatchedDisposition=false;
  await page.context().route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){denied.push(request.url());return route.abort('blockedbyclient');}
    if(request.method()==='GET'&&url.pathname==='/')return route.fulfill({
      contentType:'text/html',
      body:'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private staff register fixture</title><link rel="icon" href="data:,"><div id="fixture"></div></html>',
    });
    if(!url.pathname.startsWith(base)||request.headers()['x-tenant-id']!==tenant){
      denied.push(request.url());return route.abort('blockedbyclient');
    }
    if(request.method()==='GET'&&url.pathname===base+'/board'){
      if(mode==='failed')return route.abort('failed');
      return route.fulfill({json:mode==='malformed'?{ready:[code,privateName]}:{
        ready:[code],receiptId:receipt,name:privateName,untrustedLink:privateLink,
      }});
    }
    if(request.method()==='GET'&&url.pathname===base+'/entries/'+code){
      lookups.push(code);
      if(lookupState==='missing')return route.fulfill({status:404,json:{code:'REGISTER_PICKUP_NOT_FOUND',error:privateName}});
      return route.fulfill({json:{state:lookupState,name:privateName,receiptId:receipt}});
    }
    if(request.method()==='GET'&&url.pathname===base+'/entries/'+code+'/disposition'){
      const commandId=url.searchParams.get('commandId'),action=url.searchParams.get('action');
      const expectedActor=url.searchParams.get('expectedActorId');
      expect(commandId).toMatch(/^[a-f0-9-]{36}$/);expect(action).toBe('collected');
      if(expectedActor&&expectedActor!==actor)return route.fulfill({status:404,json:{code:'REGISTER_PICKUP_NOT_FOUND'}});
      if(committed&&(committed.action!==action||committed.commandId!==commandId))return route.fulfill({status:404,json:{code:'REGISTER_PICKUP_NOT_FOUND'}});
      const mismatch=mismatchedDisposition;mismatchedDisposition=false;
      return route.fulfill({json:{tenantId:tenant,stationId:station,actorId:actor,code:mismatch?'JX6G9S':code,
        commandId,action,state:committed?'recorded':'not_recorded',retryAllowed:!committed}});
    }
    if(request.method()==='PUT'&&url.pathname===base+'/receipts/'+receipt){
      admissions.push(receipt);return route.fulfill({status:201,json:{code}});
    }
    if(request.method()==='PUT'&&url.pathname===base+'/entries/'+code){
      const command=request.postDataJSON() as Disposition;
      expect(command).toMatchObject({expectedActorId:actor});
      dispositions.push(command);
      if(committed===null){
        committed=command;
        // Accept once at the synthetic server, then lose the response before
        // the browser sees it. The retry must not become another disposition.
        return route.abort('failed');
      }
      if(command.action!==committed.action||command.commandId!==committed.commandId)
        return route.fulfill({status:409,json:{code:'REGISTER_PICKUP_CONFLICT',error:'Different reference'}});
      if(mismatchedDisposition){mismatchedDisposition=false;return route.fulfill({status:200,json:{code:'JX6G9S',action:committed.action}});}
      return route.fulfill({status:200,json:{code,action:committed.action}});
    }
    denied.push(request.url());return route.abort('blockedbyclient');
  });
  await page.goto(origin);
  await page.addScriptTag({content:bundle});
  return {wrongNextDisposition:()=>{mismatchedDisposition=true;},setMode:(next:typeof mode)=>{mode=next;},setLookupState:(next:string)=>{lookupState=next;},lookups,dispositions,admissions,denied};
}

test('390px staff popup exposes anonymous ready codes only and clears malformed and failed polls',async({page})=>{
  await page.clock.install();
  const boundary=await mount(page);
  const controls=page.getByRole('region',{name:'Pickup display controls'});
  await controls.getByLabel('Original paid receipt ID').fill(receipt);
  await controls.getByRole('button',{name:'Add paid pickup'}).click();
  await expect(controls.getByRole('status')).toContainText(code);
  expect(boundary.admissions).toEqual([receipt]);
  const popupEvent=page.waitForEvent('popup');
  await controls.getByRole('button',{name:'Open staff-operated display'}).click();
  const popup=await popupEvent;
  await expect(popup.getByRole('heading',{name:'Orders ready for pickup'})).toBeVisible();
  await expect(popup.getByRole('listitem')).toHaveText([code]);
  expect(await popup.evaluate(()=>window.opener===null)).toBe(true);
  expect(await popup.locator('body').innerText()).not.toContain(receipt);
  expect(await popup.locator('body').innerText()).not.toContain(privateName);
  expect(await popup.locator('body').innerText()).not.toContain(privateLink);
  await expect(popup.locator('a,script,form,iframe,link')).toHaveCount(0);
  boundary.setMode('malformed');
  await page.clock.runFor(4100);
  await expect(popup.getByRole('listitem')).toHaveCount(0);
  await expect(popup.getByText('Display paused. Please check with staff.')).toBeVisible();
  boundary.setMode('good');
  await page.clock.runFor(4100);
  await expect(popup.getByRole('listitem')).toHaveText([code]);
  boundary.setMode('failed');
  await page.clock.runFor(4100);
  await expect(popup.getByRole('listitem')).toHaveCount(0);
  await expect(popup.getByText('Display paused. Please check with staff.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(boundary.denied).toEqual([]);
  const closed=popup.waitForEvent('close');
  await controls.getByRole('button',{name:'Close staff-operated display'}).click();
  await closed;
});

test('390px disposition reads the exact server-accepted reference after a lost response and reload',async({page})=>{
  const boundary=await mount(page);
  const form=page.getByRole('form',{name:'Remove pickup code'});
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('operatoros-food-pickup-disposition-v1:'))throw new DOMException('Fixture storage refused','QuotaExceededError');
      return original.call(this,key,value);
    };
  });
  await form.getByRole('textbox',{name:'Pickup code',exact:true}).fill(code);
  await form.getByRole('button',{name:'Record disposition'}).click();
  await expect(page.getByText(/This tab could not save the original pickup action/)).toBeVisible();
  expect(boundary.dispositions).toEqual([]);
  await page.reload();await page.addScriptTag({content:bundle});
  await form.getByRole('textbox',{name:'Pickup code',exact:true}).fill(code);
  await form.getByLabel('Disposition').selectOption('collected');
  await form.getByRole('button',{name:'Record disposition'}).click();
  await expect(form.getByRole('button',{name:'Retry saved pickup action'})).toBeVisible();
  await expect(form.getByText('Saved action: '+code+' · collected.',{exact:false})).toBeVisible();
  await page.reload();await page.addScriptTag({content:bundle});
  await form.getByRole('button',{name:'Check saved pickup action'}).click();
  await expect(page.getByRole('status')).toHaveText('Pickup '+code+' collected. Original disposition verified.');
  expect(boundary.dispositions).toHaveLength(1);
  expect(boundary.dispositions[0]).toMatchObject({action:'collected',commandId:expect.stringMatching(/^[0-9a-f-]{36}$/)});
  expect(boundary.denied).toEqual([]);
});

test('390px staff menu clears immediately offline, and reconnect rechecks before exposing labels',async({page,context})=>{
  const path='/menu/'+station+'/synthetic-stop';
  let requested=0, restore!:()=>void;
  const release=new Promise<void>(resolve=>{restore=resolve;});
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort('blockedbyclient');
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="fixture"></div></html>'});
    if(url.pathname!==path||request.method()!=='GET'||request.headers()['x-tenant-id']!==tenant)return route.abort('blockedbyclient');
    if(++requested>1){await release;return route.fulfill({json:{status:'unavailable'}}).catch(()=>{});}
    return route.fulfill({json:{status:'current',stopLabel:'Signed stop',menuLabel:'Signed menu',
      start:'2090-10-19T21:15:00Z',end:'2090-10-19T21:45:00Z',
      items:[{label:'Pickup lemonade',soldOut:true,variants:[{label:'Standard',baseCents:300}]}]}});
  });
  await page.goto(origin+'/?menu');
  await page.addScriptTag({content:bundle});
  const menu=page.getByRole('region',{name:'Private pickup menu preview'});
  await menu.getByRole('button',{name:'Preview pickup menu for staff'}).click();
  await expect(menu.getByText('Pickup lemonade')).toBeVisible();
  await expect(menu.getByText('Marked sold out')).toBeVisible();
  try{
    await context.setOffline(true);
    await expect(menu.getByRole('status')).toHaveText('Offline. Reconnect to verify the staff menu.',{timeout:1500});
    await expect(menu.getByText('Pickup lemonade')).toHaveCount(0);
    await context.setOffline(false);
    await expect.poll(()=>requested,{timeout:1500}).toBeGreaterThan(1);
    await expect(menu.getByRole('status')).toHaveText('Checking the current reviewed stop menu…');
    await expect(menu.getByText('Marked sold out')).toHaveCount(0);
  }finally{restore();}
  await expect(menu.getByRole('status')).toContainText('No current preview');
  await expect(menu.getByText('Pickup lemonade')).toHaveCount(0);
});

test('390px exact pickup status is read-only, short-lived, and discarded when disconnected',async({page},testInfo)=>{
  await page.clock.install();
  const boundary=await mount(page);
  const lookup=page.getByRole('form',{name:'Check one pickup'});
  const field=lookup.getByLabel('Code to check');
  const submit=lookup.getByRole('button',{name:'Check status'});
  await field.fill(code.toLowerCase());
  await submit.click();
  await expect(lookup.getByRole('status')).toHaveText('Still in prep. Check again before handoff.');
  boundary.setLookupState('ready');
  await submit.click();
  await expect(lookup.getByRole('status')).toHaveText('Ready when checked. This does not record a handoff.');
  await lookup.screenshot({path:testInfo.outputPath('pickup-status-390px.png')});
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await expect(lookup.getByRole('status')).toHaveText('Offline. Pickup status is not verified.');
  await expect(submit).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(submit).toBeEnabled();
  await expect(lookup.getByRole('status')).toHaveCount(0);
  boundary.setLookupState('collected');
  await submit.click();
  await expect(lookup.getByRole('status')).toHaveText('Already collected.');
  await page.clock.runFor(12_100);
  await expect(lookup.getByRole('status')).toHaveText('Status expired. Check again.');
  boundary.setLookupState('missing');
  await submit.click();
  await expect(lookup.getByRole('alert')).toHaveText('No current pickup found for this code at this station.');
  expect(await lookup.innerText()).not.toContain(privateName);
  expect(await lookup.innerText()).not.toContain(receipt);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(boundary.lookups).toEqual([code,code,code,code]);
  expect(boundary.dispositions).toEqual([]);
  expect(boundary.admissions).toEqual([]);
  expect(boundary.denied).toEqual([]);
});

test('390px an outstanding pickup status response cannot be shown offline or fill disposition',async({page})=>{
  const boundary=await mount(page);
  const lookup=page.getByRole('form',{name:'Check one pickup'});
  let resume!:()=>void;
  const hold=new Promise<void>(resolve=>{resume=resolve;});
  await page.route('**/entries/'+code,async route=>{
    await hold;
    await route.fulfill({json:{state:'ready'}}).catch(()=>{});
  });
  try{
    await lookup.getByLabel('Code to check').fill(code);
    const requested=page.waitForRequest(request=>request.url().endsWith('/entries/'+code)&&request.method()==='GET');
    await lookup.getByRole('button',{name:'Check status'}).click();
    await requested;
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await expect(lookup.getByRole('status')).toHaveText('Offline. Pickup status is not verified.');
    resume();
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await expect(lookup.getByRole('status')).toHaveCount(0);
    const disposition=page.getByRole('form',{name:'Remove pickup code'});
    await expect(disposition.getByRole('textbox',{name:'Pickup code',exact:true})).toHaveValue('');
    expect(boundary.dispositions).toEqual([]);
  }finally{resume();}
});

test('390px paid pickup clears a disconnected code and never carries it to the next receipt',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const requests:string[]=[];
 await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:
     '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="fixture"></main>'});
   const receiptId=url.pathname.split('/').at(-1);
   if(![receipt,'next-receipt'].includes(receiptId??'')||url.pathname!==base+'/receipts/'+receiptId||
      request.method()!=='PUT'||url.search!=='?current=1')return route.abort();
   expect(request.headers()['x-tenant-id']).toBe(tenant);
   requests.push(receiptId!);
   return route.fulfill({json:{code:receiptId===receipt?code:'GK7H82'}});
 });
 await page.goto(origin+'/?paid');await page.addScriptTag({content:bundle});
 const desk=page.getByRole('region',{name:'Paid pickup handoff'});
 const add=desk.getByRole('button',{name:'Add this paid pickup',exact:true});
 await add.click();
 await expect(desk.getByRole('status')).toContainText(code);
 await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
 await expect(desk.getByRole('status')).toHaveText('Offline. The pickup code is not verified.');
 await expect(desk.getByText(code,{exact:true})).toHaveCount(0);
 await expect(desk.getByRole('button')).toBeDisabled();
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(desk.getByRole('status')).toHaveCount(0);
 expect(requests).toEqual([receipt]);
 await desk.getByRole('button',{name:'Retry this paid pickup',exact:true}).click();
 await expect(desk.getByRole('status')).toContainText(code);
 await page.getByRole('button',{name:'Select another receipt',exact:true}).click();
 await expect(desk.getByRole('status')).toHaveCount(0);
 await add.click();
 await expect(desk.getByRole('status')).toContainText('GK7H82');
 expect(requests).toEqual([receipt,receipt,'next-receipt']);
});

test('390px checked pickup code transfers only on staff selection and wrong receipt keeps the exact retry',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const boundary=await mount(page);
  const lookup=page.getByRole('form',{name:'Check one pickup'});
  const handoff=page.getByRole('form',{name:'Remove pickup code'});
  await lookup.getByText('Touch code keypad',{exact:true}).click();
  const keypad=lookup.getByRole('group',{name:'Anonymous pickup code touch keys'});
  for(const character of code)await keypad.getByRole('button',{name:'Enter pickup character '+character,exact:true}).click();
  await expect(lookup.getByLabel('Code to check')).toHaveValue(code);
  await keypad.getByRole('button',{name:'Remove last pickup character'}).click();
  await expect(lookup.getByRole('button',{name:'Check status'})).toBeDisabled();
  await keypad.getByRole('button',{name:'Enter pickup character '+code.slice(-1),exact:true}).click();
  boundary.setLookupState('ready');
  await lookup.getByRole('button',{name:'Check status'}).click();
  const use=lookup.getByRole('button',{name:'Use checked code for handoff'});
  await expect(use).toBeVisible();
  await expect(handoff.getByRole('textbox',{name:'Pickup code',exact:true})).toHaveValue('');
  await use.click();
  await expect(handoff.getByRole('textbox',{name:'Pickup code',exact:true})).toHaveValue(code);
  await expect(handoff.getByLabel('Disposition')).toHaveValue('collected');
  expect(boundary.dispositions).toEqual([]);
  await handoff.getByRole('button',{name:'Record disposition'}).click();
  const retry=handoff.getByRole('button',{name:'Check saved pickup action'});
  await expect(retry).toBeVisible();
  boundary.wrongNextDisposition();
  await retry.click();
  await expect(page.getByRole('alert')).toHaveText('Mismatched pickup action evidence.');
  await expect(retry).toBeVisible();
  await expect(page.getByText('Pickup JX6G9S collected.')).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await expect(retry).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await retry.click();
  await expect(page.getByRole('status')).toHaveText('Pickup '+code+' collected. Original disposition verified.');
  expect(boundary.dispositions).toHaveLength(1);
  expect(boundary.dispositions.every(value=>JSON.stringify(value)===JSON.stringify(boundary.dispositions[0]))).toBe(true);
  expect(boundary.denied).toEqual([]);
});
