import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Manager reconciles exact adult roles and reopens pending assignments from phone',async({page})=>{
 const origin='http://127.0.0.1:42698',tenant='11111111-1111-1111-1111-111111111111',campus='22222222-2222-2222-2222-222222222222',service='33333333-3333-3333-3333-333333333333',role='44444444-4444-4444-4444-444444444444',adult='55555555-5555-5555-5555-555555555555',series='66666666-6666-6666-6666-666666666666',version='77777777-7777-7777-7777-777777777777',date='2027-01-10';
 const records=[{id:campus,title:'Main',kind:'church_campus',status:'active',tenantId:tenant,version:1,data:{timeZone:'America/New_York'}},{id:service,title:'Evening service',kind:'service',status:'planned',tenantId:tenant,version:1,data:{date,time:'23:00',recurringCampusId:campus,recurringSeriesId:series,recurringVersionId:version,recurringDate:date}},{id:role,title:'Audio desk',kind:'coverage',status:'open',tenantId:tenant,version:1,data:{serviceId:service,qualificationCode:'AUDIO-DESK'}},{id:adult,title:'Verified adult',kind:'volunteer',status:'active',tenantId:tenant,version:1,data:{}}];
 const choice={serviceId:service,serviceVersion:1,coverageId:role,coverageVersion:1,candidateId:adult,candidateVersion:1},digest='a'.repeat(64);
 const reviewed={...choice,role:'Audio desk',service:'Evening service',campus:'Main',campusId:campus,zone:'America/New_York',date,time:'23:00',durationMinutes:90,name:'Verified adult',eligible:true,reason:null};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Reconcile from './src/components/industry/ChurchCoverageReconciliation';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')).render(<Reconcile tenantId={${JSON.stringify(tenant)}} records={${JSON.stringify(records)}} disabled={false} reload={()=>{}} onOpen={()=>{}}/>);`},bundle:true,write:false,outfile:'church-coverage-reconciliation.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let receipt:any=null,writes=0;const base='/api/modules/church-ops/industry-operations/coverage-shortlist/batch';
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:any,status=200)=>route.fulfill({status,json:body,headers:{'Cache-Control':'private, no-store'}});if(url.origin!==origin)return route.abort();if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(url.pathname===base+'/review'){expect(req.postDataJSON()).toEqual({choices:[choice]});return answer({review:{choices:[choice],digest,entries:[reviewed]}});}if(url.pathname===base+'/assign'){writes++;const c=req.postDataJSON();expect(c.selectedCoverageIds).toEqual([role]);expect(c.verifiedAdult).toBe(true);expect(c.confirmed).toBe(true);receipt={id:crypto.randomUUID(),requestId:c.requestId,digest,entries:[{...reviewed,receiptId:crypto.randomUUID(),assignedCoverageVersion:2,currentVersion:2,currentStatus:'assigned'}]};return route.abort('failed');}if(url.pathname===base+'/receipt/'+receipt?.requestId)return answer({receipt});if(url.pathname===base+'/history')return answer({receipts:receipt?[receipt]:[],truncated:false});return answer({},404);});
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/fixture');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Reconcile coverage across campuses').click();await page.getByLabel('Adult for Audio desk').selectOption(adult);await page.getByRole('button',{name:'Review selected adult staffing'}).click();await expect(page.getByText(/America\/New_York.*90 minutes/)).toBeVisible();await expect(page.getByRole('button',{name:'Record selected adult assignments'})).toBeDisabled();await page.getByRole('checkbox',{name:/I verified these are/}).check();await page.getByRole('checkbox',{name:/Record only the 1/}).check();await page.getByRole('button',{name:'Record selected adult assignments'}).click();await expect(page.getByText(/1 assignments recorded/)).toBeVisible();expect(writes).toBe(1);receipt.entries[0].currentStatus='confirmed';await page.getByRole('button',{name:'Open saved staffing reconciliation batches'}).click();await expect(page.getByText(/Verified adult - Audio desk - Main: confirmed/)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);expect(writes).toBe(1);
});

test('Manager releases only deliberately selected future service roles on phone',async({page})=>{
 const origin='http://127.0.0.1:42701',tenant='tenant',adult='adult',digest='b'.repeat(64);
 const base='/api/modules/church-ops/industry-operations/future-role-release';
 const roster=[{id:adult,tenantId:tenant,kind:'volunteer',status:'active',title:'Synthetic adult',version:1,data:{}}];
 const first={coverageId:'role1',coverageVersion:2,status:'confirmed',title:'Sound desk',serviceId:'one',serviceVersion:1,service:'Sunday morning',
  campus:'Main',date:'2027-02-01',time:'09:00',eligible:true,reason:null};
 const second={...first,coverageId:'role2',title:'Setup desk',serviceId:'two',service:'Other gathering',eligible:false,reason:'Resolve active substitution first.'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';
 import Release from './src/components/industry/ChurchFutureRoleRelease';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
 createRoot(document.getElementById('root')).render(<Release tenantId={${JSON.stringify(tenant)}} records={${JSON.stringify(roster)}} disabled={false} reload={()=>{}}/>);`},
 bundle:true,write:false,outfile:'church-future-role-release.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const state={user:{id:'manager'},captureIdentity:()=>()=>true};export function useAuth(){return state};"}));}}]});
 let writes=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
 if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
 if(url.pathname===base+'/review')return route.fulfill({json:{volunteerId:adult,volunteerVersion:1,name:'Synthetic adult',digest,entries:[first,second]}});
 if(url.pathname===base+'/confirm'){writes++;const c=req.postDataJSON();expect(c.selected).toEqual(['role1']);expect(c.reason).toBe('adult-unavailable');
 return route.fulfill({json:{receiptId:'receipt',requestId:c.requestId,digest,entries:[{coverageId:'role1',coverageVersion:2,resultVersion:3,serviceId:'one',receiptId:'individual',title:'Sound desk'}]}});}
 return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Release future adult service assignments',{exact:true}).click();
 await page.getByLabel('Exact roster adult').selectOption(adult);await page.getByRole('button',{name:'Review future assigned roles'}).click();
 await expect(page.getByText('Resolve active substitution first.')).toBeVisible();
 await expect(page.getByRole('checkbox',{name:/Open Setup desk/})).toHaveCount(0);
 await page.getByRole('checkbox',{name:/Open Sound desk/}).check();await page.getByLabel('Reason for release').selectOption('adult-unavailable');
 await page.getByRole('checkbox',{name:/Confirm only these 1/}).check();expect(writes).toBe(0);
 await page.getByRole('button',{name:'Release selected future roles'}).click();await expect(page.getByText(/Selected future roles reopened/)).toBeVisible();
 await expect(page.getByText(/Receipt receipt/)).toBeVisible();expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
