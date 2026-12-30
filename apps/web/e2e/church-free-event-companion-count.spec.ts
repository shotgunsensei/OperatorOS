import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Staff physically observes companion-seat counts and an independent desk corrects exact anonymous evidence',async({page,browser})=>{
 const origin='http://127.0.0.1:41892',tenant='11111111-1111-1111-1111-111111111111',eventId='22222222-2222-2222-2222-222222222222';
 const originalId='33333333-3333-3333-3333-333333333333',registrationId='44444444-4444-4444-4444-444444444444',rosterId='55555555-5555-5555-5555-555555555555';
 const path='/api/modules/church-ops/industry-operations/free-event-attendance/'+eventId+'/cohort-counts';
 const pin={originalId,leadEffectiveId:originalId,eventVersion:3,registrationId,registrationVersion:2};
 type RecordRow=typeof pin&{id:string;seatCount:number;observedCompanions:number;previousId:string|null;revision:number;requestId:string;recordedAt:string;action:string;reason?:string};
 const history:RecordRow[]=[],commands:unknown[]=[];
 let stale=false,lost=true;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {CompanionSeatObservations as Seats} from './src/components/industry/ChurchFreeEventAttendance';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Seats tenantId={"+JSON.stringify(tenant)+"} eventId={"+JSON.stringify(eventId)+"} eventVersion={3} disabled={false} candidates={"+JSON.stringify([{registrationId,registrationVersion:2,rosterId,name:'Verified adult lead',alreadyRecorded:true,seatCount:2}])+"}/>);"},
  bundle:true,write:false,outfile:'church-companion-seats.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const desk=await browser.newPage({viewport:{width:1280,height:900}});
 async function setup(p:typeof page,actor:'staff'|'reviewer'){
  await p.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'no-store'}});
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
   if(url.pathname!==path)return route.abort();
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   const current=history.at(-1)??null,occupied=stale?0:current?.observedCompanions??0;
   if(req.method()==='GET')return answer({eventId,eventVersion:3,reserved:1,observedOccupied:occupied,unobserved:1-occupied,
    eligible:stale?[]:[{...pin,seatCount:2,current,canCorrect:actor==='reviewer'&&history.length===1}],history:history.map(r=>({...r,historical:stale}))});
   const body=req.postDataJSON();commands.push(body);
   const prior=history.find(r=>r.requestId===body.requestId);
   if(prior)return answer({receipt:prior});
   if(actor==='staff')expect(body).toEqual({...pin,action:'record',observedCompanions:0,observedVerified:true,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
   else expect(body).toEqual({...pin,action:'correct',observedCompanions:1,observedVerified:true,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),previousId:current?.id,reason:'verified-recount'});
   const receipt={...pin,id:crypto.randomUUID(),seatCount:2,observedCompanions:body.observedCompanions,previousId:current?.id??null,
    revision:history.length+1,requestId:body.requestId,recordedAt:'2027-01-01T12:00:00Z',action:body.action,reason:body.reason};
   history.push(receipt);
   if(actor==='staff'&&lost){lost=false;return route.abort('failed');}
   return answer({receipt});
  });
  await p.goto(origin);await p.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await p.getByText('Record observed anonymous companion seats',{exact:true}).click();
  await p.getByRole('button',{name:'Load companion-seat observations'}).click();
 }
 try{
  await page.setViewportSize({width:390,height:844});await setup(page,'staff');
  await page.getByRole('button',{name:'Review physical companion count'}).click();
  await page.getByLabel('Physically observed companion seats').fill('0');
  await expect(page.getByRole('button',{name:'Record exact companion count'})).toBeDisabled();
  await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record exact companion count'}).click();
  await page.getByRole('button',{name:'Retry same companion observation'}).click();
  await expect(page.getByRole('status')).toContainText('Anonymous occupied-seat observation saved');
  expect(history).toHaveLength(1);expect(commands[0]).toEqual(commands[1]);
  await expect(page.getByText('A different authorized manager must correct this current observation.')).toBeVisible();
  await setup(desk,'reviewer');
  await desk.getByRole('button',{name:'Review companion count correction'}).click();
  await desk.getByLabel('Physically observed companion seats').fill('1');await desk.getByLabel('Correction reason').selectOption('verified-recount');
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Record exact companion count'}).click();
  await expect(desk.getByRole('status')).toContainText('Anonymous occupied-seat observation saved');
  await expect(desk.getByText('At last verified load: 1 reserved companion seats; 1 physically observed occupied; 0 remain unobserved',{exact:false})).toBeVisible();
  expect(history).toHaveLength(2);
  stale=true;await desk.getByRole('button',{name:'Load companion-seat observations'}).click();
  await expect(desk.getByText('No currently attended verified adult party is eligible for a companion count.')).toBeVisible();
  await expect(desk.getByRole('list',{name:'Retained anonymous count evidence'})).toContainText('historical; excluded from current count');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await desk.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await desk.close();}
});
