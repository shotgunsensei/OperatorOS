import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Linked adult phone reserves and withdraws whole household capacity without collecting companion data',async({page})=>{
 const origin='http://127.0.0.1:42685',tenant='11111111-1111-1111-1111-111111111111',eventId='22222222-2222-2222-2222-222222222222',registrationId='33333333-3333-3333-3333-333333333333',base='/api/modules/church-ops/industry-operations/free-events';
 const event={id:eventId,title:'Free family picnic',date:'2027-01-03',time:'09:00',location:'Hall',version:3,status:'open',capacity:6};let status:string|null=null,version=1,seatCount:number|null=null,receipt:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Member from './src/components/industry/ChurchFreeEvents';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')).render(<Member/>);`},bundle:true,write:false,outfile:'church-household-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:any,status=200)=>route.fulfill({status,json:body,headers:{'Cache-Control':'no-store'}});if(url.origin!==origin)return route.abort();if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname===base)return answer({cohortAvailable:true,events:[{...event,registrationId:status?registrationId:null,registrationStatus:status,registrationVersion:status?version:null,seatCount}]});
  if(url.pathname===base+'/request'){writes++;const c=req.postDataJSON();expect(c.eventId).toBe(eventId);expect(c.seatCount).toBe(3);expect(c.confirmed).toBe(true);if(c.action==='register-cohort'){expect(c.adultLeadAttested).toBe(true);expect(Object.keys(c).sort()).toEqual(['action','adultLeadAttested','confirmed','eventId','eventVersion','requestId','seatCount']);status='waitlisted';seatCount=3;}else{expect(c.action).toBe('cancel-cohort');expect(c.registrationId).toBe(registrationId);expect(c.registrationVersion).toBe(2);expect(c.expectedStatus).toBe('confirmed');status=null;seatCount=null;}receipt={receiptId:crypto.randomUUID(),requestId:c.requestId,eventId,eventVersion:c.eventVersion,action:c.action,seatCount:c.seatCount,status:status??'cancelled'};return route.abort('failed');}
  if(url.pathname===base+'/household-receipt/'+receipt?.requestId)return answer(receipt);return answer({},404);});
 await page.goto(origin+'/fixture');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByRole('button',{name:'Load available events'}).click();await page.getByRole('button',{name:'Request household seats'}).click();const panel=page.getByRole('region',{name:'Review household reservation'});await panel.getByLabel('Total seats including you').selectOption('3');await expect(panel.getByRole('button',{name:'Review exact household request'})).toBeDisabled();await panel.getByRole('checkbox').check();await panel.getByRole('button',{name:'Review exact household request'}).click();await page.getByRole('button',{name:'Confirm request',exact:true}).click();await expect(page.getByRole('status')).toContainText('waitlisted; 3 seats');await expect(page.getByText(/Your registration: waitlisted.*Household 3 seats/)).toBeVisible();expect(writes).toBe(1);
 status='confirmed';version=2;await page.getByRole('button',{name:'Load available events'}).click();await expect(page.getByText(/Your registration: confirmed.*Household 3 seats/)).toBeVisible();await page.getByRole('button',{name:'Review cancellation'}).click();await expect(page.getByText(/Cancel the entire 3-seat/)).toBeVisible();await page.getByRole('button',{name:'Confirm cancellation',exact:true}).click();await expect(page.getByRole('status')).toContainText('cancelled; 3 seats');await expect(page.getByRole('button',{name:'Request household seats'})).toBeVisible();expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Linked adult can reduce a household without losing its native reservation and verify a promoted one-seat remainder on phone',async({page})=>{
 const origin='http://127.0.0.1:42685',tenant='11111111-1111-1111-1111-111111111111',eventId='22222222-2222-2222-2222-222222222222',registrationId='33333333-3333-3333-3333-333333333333',base='/api/modules/church-ops/industry-operations/free-events';
 const event={id:eventId,title:'Family picnic',date:'2027-01-03',time:'09:00',location:'Hall',version:1,status:'open',capacity:4};let status='waitlisted',version=1,seats=3,receipt:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import Member from './src/components/industry/ChurchFreeEvents';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Member/>);"},bundle:true,write:false,outfile:'church-household-resize.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.setViewportSize({width:390,height:844});await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),answer=(body:unknown)=>route.fulfill({json:body,headers:{'Cache-Control':'no-store'}});
  if(url.origin!==origin)return route.abort();if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===base)return answer({cohortAvailable:true,events:[{...event,registrationId,registrationStatus:status,registrationVersion:version,seatCount:seats,household:true}]});
  if(url.pathname===base+'/request'){
    if(status==='confirmed'){
      writes++;const c=req.postDataJSON();expect(c).toEqual({eventId,eventVersion:1,requestId:expect.any(String),action:'increase-cohort',registrationId,registrationVersion:3,expectedStatus:'confirmed',seatCount:1,newSeatCount:2,adultLeadAttested:true,confirmed:true});
      version=4;seats=2;receipt={receiptId:crypto.randomUUID(),requestId:c.requestId,eventId,eventVersion:1,action:c.action,status,seatCount:2,previousSeatCount:1,registrationId,registrationVersion:3,resultRegistrationVersion:4,expectedStatus:'confirmed'};return route.abort('failed');
    }
    writes++;const c=req.postDataJSON();expect(c).toEqual({eventId,eventVersion:1,requestId:expect.any(String),action:'reduce-cohort',registrationId,registrationVersion:1,expectedStatus:'waitlisted',seatCount:3,newSeatCount:1,adultLeadAttested:true,confirmed:true});
    status='confirmed';version=3;seats=1;
    receipt={receiptId:crypto.randomUUID(),requestId:c.requestId,eventId,eventVersion:1,action:c.action,status,seatCount:1,previousSeatCount:3,registrationId,registrationVersion:1,resultRegistrationVersion:3,expectedStatus:'waitlisted'};return route.abort('failed');
  }
  if(url.pathname===base+'/household-receipt/'+receipt?.requestId)return answer(receipt);return route.abort();
 });
 await page.goto(origin+'/fixture');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Load available events'}).click();await page.getByRole('button',{name:'Reduce household seats'}).click();
 const panel=page.getByRole('region',{name:'Review reduced household seats'});await panel.getByLabel('Smaller total including you').selectOption('1');
 await expect(panel.getByRole('button',{name:'Review exact reduced household'})).toBeDisabled();await panel.getByRole('checkbox').check();
 await panel.getByRole('button',{name:'Review exact reduced household'}).click();await page.getByRole('button',{name:'Confirm fewer seats'}).click();
 await expect(page.getByRole('status')).toContainText('confirmed; 1 seats');await expect(page.getByText(/Your registration: confirmed.*Household 1 seats/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Reduce household seats'})).toHaveCount(0);expect(writes).toBe(1);
 await page.getByRole('button',{name:'Request extra household seats'}).click();const growth=page.getByRole('region',{name:'Review extra household seats'});
 await growth.getByLabel('Larger total including you').selectOption('2');await growth.getByRole('checkbox').check();
 await growth.getByRole('button',{name:'Review exact extra household seats'}).click();await page.getByRole('button',{name:'Confirm extra seats'}).click();
 await expect(page.getByRole('status')).toContainText('confirmed; 2 seats');await expect(page.getByText(/Your registration: confirmed.*Household 2 seats/)).toBeVisible();expect(writes).toBe(2);

 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
