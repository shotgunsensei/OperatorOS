import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Church room reservation keeps manager approval and release separate from an ordinary request',async({page})=>{
  const origin='http://127.0.0.1:41891',tenant='church-fixture';
  const path='/api/modules/church-ops/industry-operations';
  const audit:unknown[]=[];
  let manager=false;
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'room',kind:'church_resource',status:'active',title:'Main hall',data:{code:'ROOM-01',category:'room',location:'Main campus'}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-reservation-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    const method=route.request().method();
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager}}});
    if(url.pathname===path&&method==='POST') {
      const command=route.request().postDataJSON();audit.push(command);
      const booking={...base,...command,id:records.some(row=>row.id==='booking')?'follow-booking':'booking'};records.push(booking);
      return route.fulfill({json:booking});
    }
    if(url.pathname===path+'/booking'&&method==='PATCH'&&manager){
      const command=route.request().postDataJSON();audit.push(command);
      const current=records.find(row=>row.id==='booking');
      const booking={...current,status:command.status,version:command.expectedVersion+1};
      records=records.map(row=>row.id==='booking'?booking:row);
      return route.fulfill({json:booking});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church resource fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Rooms and equipment'}).click();
  await page.getByLabel('Reservation date').fill('2027-12-05');
  const form=page.getByRole('form',{name:'Request a resource'});
  await form.getByLabel('Booking title').fill('Choir practice');
  await form.getByLabel('Room or equipment').selectOption('room');
  for(const [label,value] of [['Setup starts','08:30'],['Use starts','09:00'],['Use ends','09:45'],['Reset ends','10:00']])
    await form.getByLabel(label).fill(value);
  await page.getByLabel('Reservation date',{exact:true}).fill('2027-12-08');
  expect(audit).toHaveLength(0);
  await form.getByRole('button',{name:'Send reservation for review'}).click();
  await expect(page.getByText('Requested; not held',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Approve Choir practice'})).toHaveCount(0);
  expect(audit[0]).toEqual({kind:'resource_reservation',status:'requested',title:'Choir practice',
    data:{resourceId:'room',date:'2027-12-05',setupStart:'08:30',useStart:'09:00',useEnd:'09:45',resetEnd:'10:00'}});
  manager=true;
  const hold={...base,id:'independent-hold',version:4,kind:'resource_reservation',status:'approved',title:'Earlier hold',
    data:{resourceId:'room',date:'2027-12-05',setupStart:'08:00',useStart:'08:05',useEnd:'08:25',resetEnd:'08:45'}};
  records.push(hold);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await form.getByLabel('Booking title').fill('Unsaved second request');
  const stage = page.getByLabel('Reservation status', {exact:true});
  await stage.selectOption('requested');
  await expect(page.getByText('Earlier hold',{exact:true})).toBeHidden();
  await expect(form.getByLabel('Booking title')).toHaveValue('Unsaved second request');
  await expect(page.getByText('Approval blocked by loaded approved hold independent-hold v4:',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Approve Choir practice'})).toBeDisabled();
  const openHold=page.getByRole('button',{name:'Show conflicting reservation',exact:true});
  await expect(openHold).toBeVisible({timeout:3500});
  await openHold.click();
  await expect(page.getByText('Earlier hold',{exact:true})).toBeFocused();
  await expect(page.getByRole('button',{name:'Approve Choir practice'})).toBeHidden();
  await expect(form.getByLabel('Booking title')).toHaveValue('Unsaved second request');
  records=records.map(row=>row.id===hold.id?{...row,version:5}:row);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('The selected hold is no longer loaded as the same approved reservation.')).toBeVisible();
  await page.getByRole('button',{name:'Back to blocked request',exact:true}).click();
  await expect(page.getByText('Choir practice',{exact:true})).toBeFocused();
  await expect(stage).toHaveValue('requested');
  await expect(page.getByRole('button',{name:'Approve Choir practice'})).toBeDisabled();
  expect(audit).toHaveLength(1);
  // Another authorized operator released that hold; refresh before approving.
  records=records.map(row=>row.id===hold.id?{...row,status:'completed',version:6}:row);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Approval blocked by loaded approved hold',{exact:false})).toHaveCount(0);
  await stage.selectOption('approved');
  await expect(page.getByText('No reservations match this status.')).toBeVisible();
  await stage.selectOption('');
  await page.getByRole('button',{name:'Approve Choir practice'}).click();
  await expect(page.getByText('Approved; held',{exact:false})).toBeVisible();
  await page.getByRole('button',{name:'Complete Choir practice',exact:true}).click();
  expect(audit).toHaveLength(2);
  await page.getByRole('button',{name:'Confirm complete choir practice'}).click();
  await expect(page.getByRole('listitem').filter({hasText:'Choir practice'}).getByText('Completed; released',{exact:false})).toBeVisible();
  expect(audit.slice(1)).toEqual([{status:'approved',expectedVersion:1},{status:'completed',expectedVersion:2}]);
  const countBeforeDraft=audit.length;
  const original=page.getByRole('listitem').filter({hasText:'Choir practice'});
  await original.getByText('Prepare another date for Choir practice',{exact:true}).click();
  await original.getByLabel('New booking date',{exact:true}).fill('2099-12-05');
  await original.getByRole('button',{name:'Review follow-on times',exact:true}).click();
  await expect(page.getByRole('region',{name:'Reviewed follow-on booking'})).toContainText('Setup: 2099-12-05 08:30');
  expect(audit).toHaveLength(countBeforeDraft);
  await original.getByRole('button',{name:'Send follow-on request for review'}).click();
  await expect(page.getByText('Requested; not held',{exact:false})).toBeVisible();
  expect(audit.slice(countBeforeDraft)).toEqual([{kind:'resource_reservation',status:'requested',title:'Choir practice',
    data:{resourceId:'room',date:'2099-12-05',setupStart:'08:30',useStart:'09:00',useEnd:'09:45',resetEnd:'10:00'}}]);
  expect(records.find(record=>record.id==='booking')).toMatchObject({status:'completed',version:3});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
