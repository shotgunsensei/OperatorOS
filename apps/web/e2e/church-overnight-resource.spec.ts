import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone room request retains next-day reset occupancy and exact local phase evidence',async({page})=>{
  const origin='http://127.0.0.1:41902',tenant='overnight-room-tenant';
  const path='/api/modules/church-ops/industry-operations';
  const audit:unknown[]=[];
  const manager=true;
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  let records:Array<Record<string,unknown>>=[
    {...base,id:'room',kind:'church_resource',status:'active',title:'Main hall',
      data:{code:'ROOM-01',category:'room',location:'Main campus',campusId:'campus',campusTimeZone:'America/New_York'}},
    {...base,id:'campus',kind:'church_campus',status:'active',title:'Main campus',data:{code:'MAIN',timeZone:'America/New_York'}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-overnight-reservation-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
      const booking={...base,...command,id:'booking'};records.push(booking);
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
  const day=page.getByLabel('Reservation date',{exact:true});
  await day.fill('2027-12-05');
  const form=page.getByRole('form',{name:'Request a resource'});
  await form.getByLabel('Booking title',{exact:true}).fill('Overnight café sound check');
  await form.getByRole('combobox',{name:'Room or equipment',exact:true}).selectOption('room');
  await form.getByLabel('Setup starts',{exact:true}).fill('22:30');
  await form.getByLabel('Use starts',{exact:true}).fill('23:00');
  await form.getByLabel('Use ends',{exact:true}).fill('00:30');
  await form.getByLabel('Reset ends',{exact:true}).fill('01:00');
  await form.getByLabel('Use ends date (optional)',{exact:true}).fill('2027-12-06');
  await form.getByLabel('Reset ends date (optional)',{exact:true}).fill('2027-12-06');
  await day.fill('2027-12-08');
  await expect(form.getByLabel('Use ends date (optional)',{exact:true})).toHaveValue('2027-12-06',{timeout:3500});
  await expect(form.getByLabel('Reset ends date (optional)',{exact:true})).toHaveValue('2027-12-06',{timeout:3500});
  const setupDate=form.getByLabel('Request setup date',{exact:true});
  await expect(setupDate).toHaveValue('2027-12-05');
  await setupDate.fill('2027-12-09');
  await expect(form.getByLabel('Use ends date (optional)',{exact:true})).toHaveValue('');
  await expect(form.getByLabel('Setup starts',{exact:true})).toHaveValue('22:30');
  await setupDate.fill('2027-12-05');
  await form.getByLabel('Use ends date (optional)',{exact:true}).fill('2027-12-06');
  await form.getByLabel('Reset ends date (optional)',{exact:true}).fill('2027-12-06');
  expect(audit).toHaveLength(0);
  await form.getByRole('button',{name:'Send reservation for review',exact:true}).click();
  await expect(page.getByText('Booking window: 2027-12-05 22:30 to 2027-12-06 01:00',{exact:false})).toBeVisible();
  await day.fill('2027-12-06');
  await expect(page.getByText('Booking window: 2027-12-05 22:30 to 2027-12-06 01:00',{exact:false})).toBeVisible();
  const blocker={...base,id:'late-rehearsal',kind:'resource_reservation',status:'approved',title:'Previous late rehearsal',
    data:{resourceId:'room',date:'2027-12-04',setupStart:'22:00',useStart:'23:00',useEnd:'22:45',resetEnd:'23:00',
      useEndDate:'2027-12-05',resetDate:'2027-12-05'}};
  records.push(blocker,{...base,id:'daytime',kind:'resource_reservation',status:'requested',title:'Daytime rehearsal',
    data:{resourceId:'room',date:'2027-12-06',setupStart:'10:00',useStart:'10:30',useEnd:'11:00',resetEnd:'11:30'}});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  const search=page.getByRole('searchbox',{name:'Find reservation',exact:true});
  await form.getByLabel('Booking title',{exact:true}).fill('Unsent Sunday room plan');
  await expect(page.getByText('Daytime rehearsal',{exact:true})).toBeVisible();
  await search.fill('cafe');
  await expect(page.getByText('Overnight café sound check',{exact:true})).toBeVisible();
  await expect(page.getByText('Daytime rehearsal',{exact:true})).toBeHidden();
  await expect(page.getByRole('button',{name:'Approve Overnight café sound check',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Show conflicting reservation',exact:true}).click();
  await expect(search).toHaveValue('');
  await expect(day).toHaveValue('2027-12-04');
  await expect(page.getByText('Previous late rehearsal',{exact:true})).toBeFocused();
  await page.getByRole('button',{name:'Back to blocked request',exact:true}).click();
  await expect(day).toHaveValue('2027-12-06');
  await expect(search).toHaveValue('cafe');
  await expect(form.getByLabel('Booking title',{exact:true})).toHaveValue('Unsent Sunday room plan');
  await expect(page.getByText('Overnight café sound check',{exact:true})).toBeFocused();
  expect(audit).toHaveLength(1);
  await search.fill('not a room title');
  await expect(page.getByText('No reservations match this search and status.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Clear reservation search',exact:true}).click();
  await expect(search).toBeFocused();
  await search.fill('room-01');
  await expect(page.getByText('Overnight café sound check',{exact:true})).toBeVisible();
  records=records.filter(record=>record.id!==blocker.id);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByRole('button',{name:'Approve Overnight café sound check',exact:true}).click();
  await expect(page.getByText('Approved; held',{exact:false})).toBeVisible();
  expect(audit).toEqual([{kind:'resource_reservation',status:'requested',title:'Overnight café sound check',data:{
    resourceId:'room',date:'2027-12-05',setupStart:'22:30',useStart:'23:00',useEnd:'00:30',resetEnd:'01:00',
    useEndDate:'2027-12-06',resetDate:'2027-12-06'}},{status:'approved',expectedVersion:1}]);
});
