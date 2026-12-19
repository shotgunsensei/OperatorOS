import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone coordinator resolves a same-room time conflict and reopens the retained receipt',async({page})=>{
  const origin='http://127.0.0.1:41938',tenant='church-outage-fixture';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  const records:Array<Record<string,unknown>>=[
    {...base,id:'room',kind:'church_resource',status:'active',title:'Main hall',data:{code:'ROOM-01',category:'room',
      location:'Main campus',campusId:'campus',campusTimeZone:'America/New_York'}},
    {...base,id:'approved',kind:'resource_reservation',status:'approved',title:'Earlier approved event',
      data:{resourceId:'room',date:'2027-12-05',setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'}},
  ];
  const old={setupDate:'2027-12-05',setupStart:'09:00',useDate:'2027-12-05',useStart:'09:15',
    useEndDate:'2027-12-05',useEnd:'10:00',resetDate:'2027-12-05',resetEnd:'10:30'};
  const proposed={...old,setupStart:'12:00',useStart:'12:15',useEnd:'13:00',resetEnd:'13:30'};
  const selected={reservationId:'approved',reservationVersion:1,date:'2027-12-05',setupStart:'12:00',reason:'avoid-conflict'};
  const digest='f'.repeat(64),facts={old,proposed,reservationId:'approved',reservationVersion:1,resourceId:'room',reason:'avoid-conflict',resource:'Main hall',campus:'Main campus',zone:'America/New_York'},review={...facts,digest};
  const receipt={id:'move-receipt',originalId:'approved',originalVersion:1,replacementId:'new-window',recordedAt:'2027-12-01T14:00:00Z',digest,review:facts};
  let committed=false,count=0,confirmations=0,receiptReads=0;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-outage-alternatives-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(route.request().method()==='PATCH'||route.request().method()==='DELETE')throw new Error('A read review must not mutate records.');
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path+'/resource-reschedule/review'){
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      expect(route.request().postDataJSON()).toEqual(selected);
      expect(committed).toBe(false);
      if(++count===1)return route.fulfill({status:409,json:{error:'The room already has an approved booking during reset.'}});
      if(count===2)return route.fulfill({json:{review:{...review,resourceId:'other-room'}}});
      if(count===3)return route.fulfill({json:{review:{...review,old:{...old,useEnd:'10:05'}}}});
      if(count===4)return route.fulfill({json:{review:{...review,proposed:{...proposed,resetEnd:'13:45'}}}});
      return route.fulfill({json:{review}});
    }
    if(url.pathname===path+'/resource-reschedule/confirm'){
      expect(route.request().postDataJSON()).toEqual({...selected,digest,confirmed:true});
      expect(committed).toBe(false);
      const original=records.find(record=>record.id==='approved')!;
      Object.assign(original,{status:'cancelled',version:2});
      records.push({...original,id:'new-window',version:1,status:'approved',data:{...(original.data as object),
        setupStart:proposed.setupStart,useStart:proposed.useStart,useEnd:proposed.useEnd,resetEnd:proposed.resetEnd}});
      committed=true;confirmations++;
      return route.fulfill({json:{receipt:{...receipt,id:'wrong-move-receipt',review:{...facts,proposed:{...proposed,resetEnd:'14:00'}}}}});
    }
    if(url.pathname===path+'/resource-reschedule/receipt/approved'){
      expect(committed).toBe(true);
      expect(route.request().method()).toBe('GET');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      if(++receiptReads===2)return route.fulfill({json:{receipt:{...receipt,originalId:'other-booking'}}});
      return route.fulfill({json:{receipt}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church outage fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Rooms and equipment'}).click();
  await page.getByLabel('Reservation date',{exact:true}).fill('2027-12-05');
  await page.getByText('Move booking to another time',{exact:true}).click();
  const form=page.getByRole('form',{name:'Check a new booking time'});
  await form.getByLabel('New setup time').fill('12:00');
  await form.getByLabel('Reason for moving').selectOption('avoid-conflict');
  await form.getByRole('button',{name:'Check new room or equipment time'}).click();
  await expect(page.getByRole('alert').filter({hasText:'already has an approved booking'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Complete Earlier approved event',exact:true})).toBeVisible();
  await form.getByRole('button',{name:'Check new room or equipment time'}).click();
  const confirmation=page.getByRole('region',{name:'Confirm exact booking time move'});
  await expect(page.getByRole('alert').filter({hasText:'Review did not match this proposed booking time.'})).toBeVisible();
  await expect(confirmation).toHaveCount(0);
  for(const mismatchedPhase of ['original use','new reset']){
    await form.getByRole('button',{name:'Check new room or equipment time'}).click();
    await expect(page.getByRole('alert').filter({hasText:'Review did not match this proposed booking time.'}),mismatchedPhase).toBeVisible({timeout:3500});
    await expect(confirmation,mismatchedPhase).toHaveCount(0);
    expect(confirmations).toBe(0);
  }
  await form.getByRole('button',{name:'Check new room or equipment time'}).click();
  await expect(confirmation).toContainText('Reset ends: 2027-12-05 13:30');
  expect(committed).toBe(false);
  await confirmation.getByRole('button',{name:'Confirm booking time move'}).click();
  await expect(page.getByRole('status').filter({hasText:'move-receipt'})).toContainText('Original approval v1 kept');
  await expect(page.getByText(/wrong-move-receipt/)).toHaveCount(0);
  expect(receiptReads).toBe(1);
  expect(confirmations).toBe(1);
  await page.getByText('Same-room or equipment move history',{exact:true}).click();
  await page.getByRole('button',{name:'Check recorded time move'}).click();
  await expect(page.getByText('No exact move receipt found.',{exact:true})).toBeVisible();
  await expect(page.getByText(/Booking move recorded/)).toHaveCount(1);
  await page.getByRole('button',{name:'Check recorded time move'}).click();
  await expect(page.getByText(/Booking move recorded/)).toHaveCount(2);
  expect(confirmations).toBe(1);
});
