import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager reviews and records exact internal event readiness without changing registration',async({page})=>{
  const origin='http://127.0.0.1:41965',tenant='church-event-readiness-synthetic',path='/api/modules/church-ops/industry-operations';
  const base={tenantId:tenant,version:1,updatedAt:'2027-12-05T12:00:00Z'};
  const records=[
    {...base,id:'event',version:2,title:'Community meeting',kind:'church_free_event',status:'open',data:{date:'2027-12-05',time:'10:00',location:'East Hall',capacity:'20'}},
    {...base,id:'room',title:'Event room',kind:'church_resource',status:'active',data:{category:'room',location:'East Hall'}},
    {...base,id:'booking',version:2,title:'Approved venue',kind:'resource_reservation',status:'approved',data:{resourceId:'room',date:'2027-12-05'}},
    {...base,id:'service',title:'Opening crew',kind:'service',status:'planned',data:{date:'2027-12-05',time:'09:00',durationMinutes:'180'}},
    {...base,id:'duty',version:3,title:'Opening duty',kind:'coverage',status:'confirmed',data:{serviceId:'service'}},
  ];
  const expected={eventVersion:2,roomReservationId:'booking',roomReservationVersion:2,serviceId:'service',serviceVersion:1,
    coverageId:'duty',coverageVersion:3,durationMinutes:60,verifiedSeatLimit:20,deskPlan:'alternate-desk-verified',adultLeadVerified:true,seatLimitVerified:true};
  const checks={eventId:'event',eventVersion:2,eventTitle:'Community meeting',campus:'East campus',timeZone:'America/New_York',
    eventStartsAt:'2027-12-05T15:00:00Z',eventEndsAt:'2027-12-05T16:00:00Z',seats:20,limit:20,room:'Event room',
    openingDuty:'Opening duty',reservationId:'booking',reservationVersion:2,serviceId:'service',serviceVersion:1,
    coverageId:'duty',coverageVersion:3,deskPlan:'alternate-desk-verified'};
  const digest='b'.repeat(64),receipt={id:'internal-release',checks,plan:expected,recordedAt:'2027-12-05T14:00:00Z'};
  let releases=0,reviews=0,current=true,wrongReview=true,wrongRelease=true,wrongReadback=true;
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
    if(url.pathname===target+'/review'){
      expect(method).toBe('POST');expect(route.request().postDataJSON()).toEqual(expected);reviews++;
      return route.fulfill({json:{review:{checks:wrongReview?{...checks,coverageVersion:4}:checks,digest}}});
    }
    if(url.pathname===target+'/release'){
      expect(method).toBe('POST');expect(route.request().postDataJSON()).toEqual({...expected,expectedDigest:digest,confirmed:true});
      releases++;
      return route.fulfill({json:{receipt:wrongRelease?{...receipt,checks:{...checks,room:'Other room'}}:receipt},status:201});
    }
    if(url.pathname===target+'/latest'){
      expect(method).toBe('GET');
      return route.fulfill({json:{receipt:wrongReadback?{...receipt,checks:{...checks,room:'Prior room'}}:receipt,current,...(current?{}:{reason:'The opening duty changed.'})}});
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
  const form=page.getByRole('form',{name:'Review event opening readiness'});
  await form.getByLabel('Exact approved room booking').selectOption('booking');
  await form.getByLabel('Exact confirmed adult opening duty').selectOption('duty');
  await form.getByLabel('Reviewed event length in minutes').fill('60');
  await form.getByLabel('Verified operational seat limit').fill('20');
  await form.getByLabel('Opening desk plan').selectOption('alternate-desk-verified');
  await form.getByRole('checkbox',{name:/exact adult opening duty/}).check();
  await form.getByRole('checkbox',{name:/operational seat limit/}).check();
  await form.getByRole('button',{name:'Review exact readiness',exact:true}).click();
  const dialog=page.getByRole('region',{name:'Confirm exact internal event release'});
  await expect(page.getByRole('alert')).toContainText('The review did not match the selected opening plan.',{timeout:3000});
  await expect(dialog).toHaveCount(0);
  expect(releases).toBe(0);
  wrongReview=false;
  await form.getByRole('button',{name:'Review exact readiness',exact:true}).click();
  await expect(dialog).toContainText('Verified alternate desk exception');
  const button=dialog.getByRole('button',{name:'Record internal readiness release',exact:true});
  await expect(button).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  const duration=form.getByLabel('Reviewed event length in minutes');
  await duration.fill('75');
  await expect(dialog).toHaveCount(0,{timeout:1800});
  expect(releases).toBe(0);
  await duration.fill('60');
  await form.getByRole('button',{name:'Review exact readiness',exact:true}).click();
  await expect(button).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Check the latest recorded release before trying again.');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Readiness verified at this check/)).toHaveCount(0);
  await expect(form.getByRole('button',{name:'Review exact readiness',exact:true})).toBeDisabled();
  expect(releases).toBe(1);
  wrongRelease=false;
  const check=page.getByRole('button',{name:'Check latest internal release',exact:true});
  await check.click();
  await expect(page.getByRole('alert')).toContainText('The latest receipt did not match the attempted release');
  await expect(page.getByText('Prior room',{exact:false})).toHaveCount(0);
  await expect(page.getByText(/Readiness verified at this check/)).toHaveCount(0);
  await expect(form.getByRole('button',{name:'Review exact readiness',exact:true})).toBeDisabled();
  expect(releases).toBe(1);
  wrongReadback=false;
  await check.click();
  await expect(page.getByText(/Readiness verified at this check.*internal-release/)).toBeVisible();
  current=false;
  await page.getByRole('button',{name:'Check latest internal release',exact:true}).click();
  await expect(page.getByText(/Earlier readiness is no longer current.*internal-release/)).toBeVisible();
  await expect(page.getByText('The opening duty changed.',{exact:true})).toBeVisible();
  expect(reviews).toBe(3);
  expect(releases).toBe(1);
});
