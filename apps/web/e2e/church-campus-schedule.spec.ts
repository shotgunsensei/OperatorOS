import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager reviews one exact campus date and materializes the confirmed override',async({page})=>{
  const origin='http://127.0.0.1:41901',tenant='church-campus-tenant',base='/api/modules/church-ops/industry-operations';
  const calls:unknown[]=[];
  let previews=0,materializations=0;
  const data={tenantId:tenant,version:1,updatedAt:'2027-12-05T14:00:00Z'};
  const records=[
    {...data,id:'campus',kind:'church_campus',status:'active',title:'East campus',data:{code:'EAST',timeZone:'America/New_York'}},
    {...data,id:'series',kind:'church_service_series',status:'active',title:'Morning series',data:{campusId:'campus'}},
    {...data,id:'version',kind:'church_series_version',status:'recorded',title:'Version',data:{seriesId:'series',effectiveFrom:'2027-12-01',
      weeklyDay:'0',time:'09:00',location:'Hall'}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Planner from './src/components/industry/ChurchCampusSchedule';
    import {useIndustryRecords} from './src/components/industry/useIndustryRecords';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    function Fixture(){
      const w=useIndustryRecords('church-ops',${JSON.stringify(tenant)},true);
      return w.canManage?<Planner tenantId={${JSON.stringify(tenant)}} records={w.records} disabled={w.working} create={w.create} update={w.update}
        run={async(work,done)=>{await work();done?.();}} onCreated={()=>{}}/>:null;
    }
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'church-campus-schedule-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===base)return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===base+'/campus-schedule/preview'){
      calls.push(route.request().postDataJSON());
      return route.fulfill({json:{review:{campusId:'campus',versionId:'version',seriesId:'series',
        date:++previews===1?'2027-12-12':'2027-12-05',time:'09:30',location:'Overflow',durationMinutes:previews===2?'721':'60',
        title:'Morning service',campus:'East campus',timeZone:'America/New_York',versionEffectiveFrom:'2027-12-01',exceptionId:'override',digest:'a'.repeat(64)}}});
    }
    if(url.pathname===base+'/campus-schedule/materialize'){
      calls.push(route.request().postDataJSON());materializations++;
      if(materializations===2)return route.abort('connectionreset');
      return route.fulfill({json:{serviceId:'service',date:'2027-12-05',time:'09:30',campusId:'campus',
        seriesId:materializations===1?'other-series':'series',versionId:'version',exceptionId:'override',digest:'a'.repeat(64)}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing campus schedule fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Campus schedules and one-date exceptions',{exact:true}).click();
  await page.getByRole('combobox',{name:'Active campus',exact:true}).selectOption('campus');
  await page.getByRole('combobox',{name:'Weekly series',exact:true}).selectOption('series');
  await page.getByLabel('Service campus date',{exact:true}).fill('2027-12-05');
  await expect(page.getByRole('button',{name:'Create reviewed campus service',exact:true})).toHaveCount(0);
  const reviewButton=page.getByRole('button',{name:'Review one date',exact:true});
  await reviewButton.click();
  const review=page.getByRole('region',{name:'Reviewed campus service'});
  await expect(page.getByRole('alert')).toContainText('Could not verify the preview');
  await expect(review).toHaveCount(0);
  expect(materializations).toBe(0);
  await reviewButton.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the preview');
  await expect(review).toHaveCount(0);
  expect(materializations).toBe(0);
  await reviewButton.click();
  await expect(review).toContainText('09:30 (America/New_York) · Overflow');
  await expect(review).toContainText('60 minute staffing window');
  await expect(review).toContainText('A one-date override applies.');
  await review.getByRole('button',{name:'Create reviewed campus service',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Check the service list');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(review).toHaveCount(0);
  expect(materializations).toBe(1);
  await reviewButton.click();
  await review.getByRole('button',{name:'Create reviewed campus service',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Check the service list');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(review).toHaveCount(0);
  expect(materializations).toBe(2);
  await reviewButton.click();
  await review.getByRole('button',{name:'Create reviewed campus service',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Service created for 2027-12-05.');
  const selection={seriesId:'series',date:'2027-12-05'};
  const confirm={...selection,digest:'a'.repeat(64)};
  expect(calls).toEqual([selection,selection,selection,confirm,selection,confirm,selection,confirm]);
});

test('Phone manager revises only a reviewed future materialized service and recovers its exact receipt',async({page})=>{
 const origin='http://127.0.0.1:41901',tenant='church-campus-edit-fixture',path='/api/modules/church-ops/industry-operations/campus-schedule/materialized-edit';
 const service={tenantId:tenant,version:1,updatedAt:'2027-01-01T00:00:00Z',id:'service-edit',kind:'service',status:'planned',title:'Future weekly service',
  data:{recurringCampusId:'campus',recurringSeriesId:'series',recurringVersionId:'version',recurringDate:'2027-12-05',date:'2027-12-05',time:'09:00',location:'Main hall',durationMinutes:'60'}};
 const draft={serviceId:service.id,serviceVersion:1,time:'10:00',location:'Side hall',durationMinutes:75};
 const review={...draft,campusId:'campus',campus:'East campus',timeZone:'America/New_York',title:service.title,seriesId:'series',versionId:'version',date:service.data.date,
  oldTime:'09:00',oldLocation:'Main hall',oldDurationMinutes:60,openRoles:1,digest:'a'.repeat(64)};
 let receipt:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import Planner from './src/components/industry/ChurchCampusSchedule';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Planner tenantId={"+JSON.stringify(tenant)+"} records={"+JSON.stringify([service])+"} disabled={false} create={async()=>{}} update={async()=>{}} run={async()=>{}} onCreated={()=>{}}/>);"},bundle:true,write:false,outfile:'church-materialized-edit.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:unknown)=>route.fulfill({json:body,headers:{'Cache-Control':'no-store'}});
  if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path+'/review'){expect(req.postDataJSON()).toEqual(draft);return answer({review});}
  if(url.pathname===path+'/confirm'){writes++;const c=req.postDataJSON();expect(c).toEqual({...draft,digest:review.digest,requestId:expect.any(String),confirmed:true});
   receipt={...review,id:crypto.randomUUID(),requestId:c.requestId,resultVersion:2,currentStatus:'planned',currentVersion:2};return route.abort('failed');}
  if(url.pathname===path+'/receipt/'+receipt?.requestId)return answer({receipt});return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Campus schedules and one-date exceptions',{exact:true}).click();await page.getByText('Revise a materialized one-date service',{exact:true}).click();
 const desk=page.getByRole('region',{name:'Exact materialized service edit'});await desk.getByLabel('Exact materialized service').selectOption(service.id);
 await desk.getByLabel('Revised local start').fill(draft.time);await desk.getByLabel('Revised location').fill(draft.location);await desk.getByLabel('Revised elapsed minutes').fill(String(draft.durationMinutes));
 await desk.getByRole('button',{name:'Review exact materialized service change'}).click();await expect(desk.getByText(/1 pristine open roles retained/)).toBeVisible();
 await expect(desk.getByRole('button',{name:'Confirm exact service revision'})).toBeDisabled();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Confirm exact service revision'}).click();
 await expect(desk.getByRole('status')).toContainText('One materialized service revised');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
