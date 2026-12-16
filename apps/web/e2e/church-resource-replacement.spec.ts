import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const result of ['direct','lost','mismatched'] as const)
test('Phone manager verifies '+result+' replacement receipt without repeating the move',async({page})=>{
  const origin='http://127.0.0.1:41938',tenant='church-outage-fixture';
  const path='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  const audit:unknown[]=[];
  const records:Array<Record<string,unknown>>=[
    {...base,id:'room',kind:'church_resource',status:'active',title:'Main hall',data:{code:'ROOM-01',category:'room',
      location:'Main campus',campusId:'campus',campusTimeZone:'America/New_York'}},
    {...base,id:'approved',kind:'resource_reservation',status:'approved',title:'Earlier approved event',
      data:{resourceId:'room',date:'2027-12-05',setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'}},
  ];
  const phases={setupDate:'2027-12-05',setupStart:'09:00',useDate:'2027-12-05',useStart:'09:15',
    useEndDate:'2027-12-05',useEnd:'10:00',resetDate:'2027-12-05',resetEnd:'10:30'};
  const receipt={id:'syn-receipt',originalId:'approved',originalApprovedVersion:1,originalReleasedVersion:2,
    replacementId:'replacement',replacementApprovedVersion:1,sourceLabel:'Main hall · ROOM-01',
    replacementLabel:'Fellowship room · FREE',timeZone:'America/New_York',setupDate:'2027-12-05',setupStart:'09:00',resetDate:'2027-12-05',resetEnd:'10:30',recordedAt:'2027-12-05T12:00:00.000Z'};
  const selected={reservationId:'approved',reservationVersion:1,outageId:'outage',outageVersion:1,candidateId:'free'};
  const reviewDigest='f'.repeat(64);
  const exactReceipt={...receipt,outageId:selected.outageId,outageVersion:selected.outageVersion,reviewDigest};
  const wrongReceipt={...exactReceipt,reviewDigest:'0'.repeat(64),id:'invalid-receipt'};
  let committed=false,confirms=0,receiptReads=0;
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
    if(url.pathname===path+'/resource-alternatives'){
      expect(route.request().method()).toBe('GET');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      expect(Object.fromEntries(url.searchParams)).toEqual({reservationId:'approved',reservationVersion:'1',outageId:'outage',outageVersion:'1'});
      return route.fulfill({json:{reservationId:'approved',reservationVersion:1,outageId:'outage',outageVersion:1,
        checkedAt:'2027-12-05T10:00:00.000Z',alternatives:[
          {id:'free',title:'Fellowship room',code:'FREE',status:'clear'},
          {id:'occupied',title:'West room',code:'HELD',status:'unavailable',reason:'The room or equipment already has an approved reservation that overlaps setup, use or reset.'},
        ]}});
    }
    if(url.pathname===path+'/resource-replacement/review'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual(selected);
      expect(committed).toBe(false);
      return route.fulfill({json:{review:{...selected,digest:reviewDigest,campus:'Main campus',timeZone:'America/New_York',
        source:{title:'Main hall',code:'ROOM-01',version:1},replacement:{id:'free',title:'Fellowship room',code:'FREE',version:1},window:phases}}});
    }
    if(url.pathname===path+'/resource-replacement/confirm'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({...selected,confirmed:true,reviewDigest});
      expect(committed).toBe(false);
      confirms++;
      if(result==='mismatched')return route.fulfill({json:{receipt:wrongReceipt}});
      const original=records.find(row=>row.id==='approved')!;
      Object.assign(original,{status:'cancelled',version:2});
      records.push({...original,id:'replacement',version:1,status:'approved',
        data:{...(original.data as object),resourceId:'free'}});
      records.push({...base,id:'free',kind:'church_resource',title:'Fellowship room',status:'active',
        data:{code:'FREE',category:'room',location:'Main campus',campusId:'campus',campusTimeZone:'America/New_York'}});
      committed=true;
      return result==='lost'?route.abort('failed'):route.fulfill({json:{receipt:exactReceipt}});
    }
    if(url.pathname===path+'/resource-replacement/receipt/approved'){
      expect(route.request().method()).toBe('GET');
      receiptReads++;
      if(result==='mismatched')return route.fulfill({json:{receipt:wrongReceipt}});
      expect(committed).toBe(true);
      return route.fulfill({json:{receipt:exactReceipt}});
    }
    if(url.pathname===path&&route.request().method()==='POST'){
      const command=route.request().postDataJSON();audit.push(command);
      if(command.kind==='church_resource_outage'){
        const outage={...base,...command,id:'outage',data:{...command.data,conflictsAtCreate:'1',releasedEpoch:'',
          startEpoch:String(Date.parse('2027-12-05T15:15:00Z')),endEpoch:String(Date.parse('2027-12-05T17:00:00Z'))}};
        records.push(outage);return route.fulfill({status:201,json:outage});
      }
      return route.fulfill({status:409,json:{error:'This resource is out of service during setup, use or reset due to maintenance. Existing approvals were not changed.'}});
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
  await page.getByRole('button',{name:'Schedule temporary outage',exact:true}).click();
  const outage=page.getByRole('form',{name:'Schedule exact resource outage'});
  await outage.getByRole('combobox',{name:'Campus room or equipment',exact:true}).selectOption('room');
  await outage.getByLabel('Outage start time',{exact:true}).fill('10:15');
  await outage.getByLabel('Outage end time',{exact:true}).fill('12:00');
  await outage.getByRole('button',{name:'Record temporary outage',exact:true}).click();
  await expect(page.getByText('At creation, 1 existing approved booking(s) overlapped. They were not cancelled.',{exact:true})).toBeVisible();
  await expect(page.getByText('Approved booking intersects an outage. It stays approved until a manager explicitly changes it.',{exact:true})).toBeVisible();
  await page.getByText('Review same-campus alternatives',{exact:true}).click();
  await page.getByRole('button',{name:'Check alternatives now',exact:true}).click();
  const options=page.getByRole('list',{name:'Alternative resources'});
  await expect(options.getByText('Fellowship room · FREE')).toBeVisible();
  await expect(options.getByText(/No conflict found at check time/)).toBeVisible();
  await expect(options.getByText(/approved reservation that overlaps setup, use or reset/)).toBeVisible();
  await expect(page.getByText(/existing approval stays in place/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Complete Earlier approved event',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Review moving to Fellowship room',exact:true}).click();
  const dialog=page.getByRole('region',{name:'Exact booking replacement confirmation'});
  await expect(dialog).toContainText('Reset ends: 2027-12-05 10:30');
  expect(committed).toBe(false);
  await dialog.getByRole('button',{name:'Keep original booking',exact:true}).click();
  await expect(page.getByRole('button',{name:'Complete Earlier approved event',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Review moving to Fellowship room',exact:true}).click();
  await dialog.getByRole('button',{name:'Confirm replacement',exact:true}).click();
  if(result==='mismatched'){
    await expect(page.getByRole('alert')).toContainText('Could not verify the original replacement receipt');
    await expect(page.getByText('invalid-receipt',{exact:false})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Confirm replacement',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Check alternatives now',exact:true})).toBeDisabled();
    expect(receiptReads).toBe(1);
    expect(confirms).toBe(1);
    expect(committed).toBe(false);
    return;
  }
  await expect(page.getByRole('status').filter({hasText:'syn-receipt'})).toContainText('Original approval v1 retained.');
  expect(receiptReads).toBe(result==='lost'?1:0);
  expect(confirms).toBe(1);
  const history=page.getByText('Outage replacement history',{exact:true});
  await history.click();
  await page.getByRole('button',{name:'Check recorded replacement',exact:true}).click();
  await expect(page.getByText(/Main hall.*released.*Fellowship room.*approved/)).toHaveCount(2);
  expect(committed).toBe(true);
  expect(audit).toHaveLength(1);
});
