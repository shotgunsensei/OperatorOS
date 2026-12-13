import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone event manager explicitly assigns a qualified reserve and reopens the historical release',async({page})=>{
  const origin='http://127.0.0.1:41971',tenant='church-event-readiness-synthetic',path='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-05T12:00:00Z'};
  const records=[
    {...base,id:'event',version:2,title:'Community meeting',kind:'church_free_event',status:'open',data:{date:'2027-12-05',time:'10:00',location:'East Hall',capacity:'20'}},
    {...base,id:'room',title:'Event room',kind:'church_resource',status:'active',data:{category:'room',location:'East Hall'}},
    {...base,id:'booking',version:2,title:'Approved venue',kind:'resource_reservation',status:'approved',data:{resourceId:'room',date:'2027-12-05'}},
    {...base,id:'service',title:'Opening crew',kind:'service',status:'planned',data:{date:'2027-12-05',time:'09:00',durationMinutes:'180'}},
    {...base,id:'duty',version:3,title:'Opening duty',kind:'coverage',status:'confirmed',data:{serviceId:'service',qualificationCode:'EVENT-DESK',volunteerId:'current-volunteer'}},
    {...base,id:'reserve',version:5,title:'Synthetic reserve',kind:'volunteer',status:'active',data:{team:'Ops'}},
  ];
  const expected={releaseId:'internal-release',coverageVersion:3,candidateId:'reserve',candidateVersion:5,
    reportedUnavailable:true,adultReserveVerified:true};
  const checks={eventId:'event',eventVersion:2,eventTitle:'Community meeting',campus:'East campus',timeZone:'America/New_York',
    eventStartsAt:'2027-12-05T15:00:00Z',eventEndsAt:'2027-12-05T16:00:00Z',seats:20,limit:20,room:'Event room',
    openingDuty:'Opening duty',coverageId:'duty',coverageVersion:3,deskPlan:'alternate-desk-verified'};
  const digest='b'.repeat(64),receipt={id:'internal-release',checks,recordedAt:'2027-12-05T14:00:00Z'};
  const replacementReceipt={id:'reserve-receipt',newCoverageVersion:4,coverageReceiptId:'coverage-history'};
  let releases=0;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-event-readiness-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),method=route.request().method();
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&method==='GET')return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
    const target=path+'/free-events-readiness/event';
    if(url.pathname===target+'/reserve/review'){
      expect(method).toBe('POST');expect(route.request().postDataJSON()).toEqual(expected);
      return route.fulfill({json:{review:{...checks,releaseId:receipt.id,candidateLabel:'Synthetic reserve',qualificationCode:'EVENT-DESK',digest}}});
    }
    if(url.pathname===target+'/reserve/confirm'){
      expect(method).toBe('POST');expect(route.request().postDataJSON()).toEqual({...expected,expectedDigest:digest,confirmed:true});
      releases++;
      return route.fulfill({json:{receipt:replacementReceipt},status:201});
    }
    if(url.pathname===target+'/latest'){
      expect(method).toBe('GET');
      return route.fulfill({json:{receipt,current:!releases,...(releases?{reason:'The opening duty changed.',replacementReceipt}:{} )}});
    }
    if(method!=='GET')throw new Error('No other event record should be modified.');
    return route.abort();
  });
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing event readiness fixture script');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  await page.getByText('Free events and waitlists',{exact:true}).click();
  await page.getByText('Internal event readiness and opening handoff',{exact:true}).click();
  await page.getByRole('button',{name:'Check latest internal release',exact:true}).click();
  const form=page.getByRole('form',{name:'Review adult opening reserve'});
  await form.getByRole('combobox',{name:/^Adult reserve roster entry/}).selectOption('reserve');
  await form.getByRole('checkbox',{name:/current worker reported/i}).check();
  await form.getByRole('checkbox',{name:/verified the exact adult reserve/i}).check();
  await form.getByRole('button',{name:'Review qualified reserve',exact:true}).click();
  const review=page.getByRole('region',{name:'Confirm exact opening reserve'});
  await expect(review).toContainText('Synthetic reserve · Opening duty · EVENT-DESK');
  const confirm=review.getByRole('button',{name:'Assign reserve awaiting confirmation',exact:true});
  await expect(confirm).toBeDisabled();
  await review.getByRole('checkbox').check();
  await confirm.click();
  await expect(page.getByText(/Reserve assignment recorded.*reserve-receipt/)).toBeVisible();
  await expect(page.getByText(/Earlier readiness is no longer current.*internal-release/)).toBeVisible();
  await page.getByRole('button',{name:'Check latest internal release',exact:true}).click();
  await expect(page.getByText(/Reserve assignment recorded.*reserve-receipt/)).toBeVisible();
  await expect(page.getByText('The opening duty changed.',{exact:true})).toBeVisible();
  expect(releases).toBe(1);
});
