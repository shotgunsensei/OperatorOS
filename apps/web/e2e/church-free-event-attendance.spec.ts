import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager verifies confirmed linked adult and observed event outcome before an immutable no-show receipt',async({page})=>{
  const origin='http://127.0.0.1:41905',tenant='church-event-attendance-fixture';
  const path='/api/modules/church-ops/industry-operations/free-event-attendance/event';
  const commands:unknown[]=[];
  let rosterReads=0;
  const event={id:'event',title:'Synthetic event',date:'2026-12-05',version:3,status:'closed'};
  const seat={registrationId:'seat',registrationVersion:2,rosterId:'roster',name:'Synthetic verified adult',alreadyRecorded:false};
  const prior={registrationId:'prior-seat',registrationVersion:1,rosterId:'prior-roster',name:'Synthetic earlier adult',alreadyRecorded:true};
  const receipts:Array<{id:string;registrationId:string;registrationVersion:number;rosterId:string;eventVersion:number;date:string;outcome:string;recordedAt:string}>=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Attendance from './src/components/industry/ChurchFreeEventAttendance';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Attendance tenantId={${JSON.stringify(tenant)}} eventId="event" disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-free-event-attendance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET'){
      rosterReads++;return route.fulfill({json:{event,candidates:[seat,prior],confirmedCount:2,receipts}});
    }
    if(url.pathname===path){
      const body=route.request().postDataJSON();commands.push(body);
      const receipt={id:'immutable-receipt',registrationId:seat.registrationId,registrationVersion:seat.registrationVersion,
        rosterId:seat.rosterId,eventVersion:event.version,date:event.date,outcome:body.outcome,recordedAt:'2026-12-05T21:00:00Z'};
      if(commands.length===1){
        seat.alreadyRecorded=true;receipts.push(receipt);
        return route.fulfill({status:201,json:{receipt:{...receipt,id:'wrong-adult-receipt',rosterId:prior.rosterId}}});
      }
      return route.fulfill({status:200,json:{receipt:receipts[0]}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing adult attendance fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Adult attendance and no-show receipts',{exact:true}).click();
  await page.getByRole('button',{name:'Load linked confirmed seats',exact:true}).click();
  const search=page.getByRole('searchbox',{name:'Find linked adult'});
  await search.fill('earlier');
  await expect(page.getByText('Synthetic earlier adult',{exact:true})).toBeVisible();
  await expect(page.getByText('Synthetic verified adult',{exact:true})).toHaveCount(0);
  await page.getByRole('checkbox',{name:'Only adults without a recorded outcome'}).check();
  await expect(page.getByText('No loaded linked adults match these filters.')).toBeVisible();
  await search.fill(' VERIFIED ');
  expect(commands).toEqual([]);
  await page.getByRole('button',{name:'Review no-show for Synthetic verified adult',exact:true}).click();
  const confirm=page.getByRole('button',{name:'Confirm no-show',exact:true});
  await expect(confirm).toBeDisabled();
  await page.getByRole('checkbox',{name:'I verified the exact confirmed adult roster entry.',exact:true}).check();
  await expect(confirm).toBeDisabled();
  await page.getByRole('checkbox',{name:'I verified the attendance outcome for this actual event.',exact:true}).check();
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Receipt was not confirmed.',{timeout:3500});
  await expect(page.getByText(/wrong-adult-receipt/)).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Confirm adult attendance outcome'})).toContainText('Synthetic verified adult · no-show');
  expect(rosterReads).toBe(1);
  expect(commands).toHaveLength(1);
  await page.getByRole('button',{name:'Retry exact receipt',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Receipt immutable-receipt');
  await expect(page.getByRole('list',{name:'Locked event attendance receipts'})).toContainText('no-show');
  await expect(page.getByText('2 linked eligible roster entries of 2 confirmed seats.',{exact:false})).toBeVisible();
  await expect(page.getByText('No loaded linked adults match these filters.')).toBeVisible();
  const exact={registrationId:'seat',registrationVersion:2,eventVersion:3,rosterId:'roster',outcome:'no-show',
    adultVerified:true,observedVerified:true,requestId:expect.any(String)};
  expect(commands).toEqual([exact,exact]);
  expect(commands[1]).toEqual(commands[0]);
  expect(receipts).toHaveLength(1);
  expect(rosterReads).toBe(2);
});
