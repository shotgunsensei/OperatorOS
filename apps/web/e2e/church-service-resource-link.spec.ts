import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const width of [1280,390])test(width+'px links an exact materialized service to a pending same-campus resource request and reopens it',async({page})=>{
  const origin='http://127.0.0.1:41876',tenant='church-link-fixture';
  const path='/api/modules/church-ops/industry-operations',audit:unknown[]=[];
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-01T14:00:00Z'};
  const campus=(id:string,title:string)=>({...base,id,kind:'church_campus',status:'active',title,data:{code:id,timeZone:'America/New_York'}});
  const room=(id:string,title:string,campusId:string)=>({...base,id,kind:'church_resource',status:'active',title,data:{code:id,category:'room',location:title,campusId,campusTimeZone:'America/New_York'}});
  const service={...base,id:'service-1',version:2,kind:'service',status:'planned',title:'Evening service',data:{date:'2027-12-05',time:'23:00',durationMinutes:'90',location:'Hall',handoff:'',
    recurringCampusId:'main',recurringSeriesId:'series',recurringVersionId:'ver',recurringDate:'2027-12-05'}};
  let records:any[]=[campus('main','Main campus'),campus('other','Other campus'),room('same','Main hall','main'),room('wrong','Other hall','other'),service];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
    "import React from 'react';import {createRoot} from 'react-dom/client';import Church from './src/components/industry/ChurchOperations';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Church tenantId={"+JSON.stringify(tenant)+"} canWrite/>);"},
    bundle:true,write:false,outfile:'church-link-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),method=route.request().method();
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path&&method==='POST'){
      const command=route.request().postDataJSON();audit.push(command);
      const booking={...base,...command,id:'exact-linked-booking'};records.push(booking);
      return route.fulfill({json:booking});
    }
    return route.abort();
  });
  await page.setViewportSize({width,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:'Rooms and equipment'}).click();
  const form=page.getByRole('form',{name:'Request a resource'});
  await form.getByLabel('Link to materialized service (optional)').selectOption('service-1:2');
  await expect(form.getByLabel('Request setup date')).toHaveValue('2027-12-05');
  await expect(form.getByText(/Selected service version 2: Evening service/)).toBeVisible();
  await expect(form.getByLabel('Room or equipment').locator('option[value="wrong"]')).toHaveCount(0);
  await form.getByLabel('Room or equipment').selectOption('same');
  await form.getByLabel('Booking title').fill('Linked evening room');
  for(const [label,value] of [['Setup starts','22:30'],['Use starts','23:00'],['Use ends','00:30'],['Reset ends','01:00']])
    await form.getByLabel(label,{exact:true}).fill(value);
  await form.getByLabel('Use ends date (optional)').fill('2027-12-06');
  await form.getByLabel('Reset ends date (optional)').fill('2027-12-06');
  expect(audit).toHaveLength(0);
  await form.getByRole('button',{name:'Send reservation for review'}).click();
  await expect(page.getByText('Linked evening room',{exact:true})).toBeVisible();
  expect(audit).toEqual([{kind:'resource_reservation',status:'requested',title:'Linked evening room',data:{resourceId:'same',date:'2027-12-05',setupStart:'22:30',useStart:'23:00',useEnd:'00:30',resetEnd:'01:00',useEndDate:'2027-12-06',resetDate:'2027-12-06',serviceId:'service-1',serviceVersion:'2'}}]);
  await expect(page.getByText(/Linked service: Evening service · recorded version 2/)).toContainText('Same reviewed service version');
  await expect(page.getByText(/Requested; not held/)).toBeVisible();
  records=records.map(row=>row.id==='service-1'?{...row,version:3}:row);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByLabel('Reservation date',{exact:true}).fill('2027-12-05');
  await expect(page.getByText(/Linked service: Evening service · recorded version 2/)).toContainText('Current service differs or is unavailable; link retained in history');
  expect(audit).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
