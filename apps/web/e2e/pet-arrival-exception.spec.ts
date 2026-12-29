import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('mobile worker report, independent manager direction, assigned worker access confirmation use exact visit and recover lost response',async({page})=>{
 const [tenant,worker,manager,visitId,issueId,reviewId,resolutionId]=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42713',endpoint='/api/modules/pet-service-manager/industry-operations/arrival-exception',recordedAt='2027-01-04T12:00:00Z';
 let role='worker',issue:any=null,review:any=null,resolution:any=null,writes=0,cycleCount=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetArrivalException} from './src/components/industry/PetArrivalException';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetArrivalException tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" visitVersion={1} ready/>);"},
 bundle:true,write:false,outfile:'pet-arrival-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(worker)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(['/manager','/worker'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(url.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p.visitId).toBe(visitId);expect(p.visitVersion).toBe(1);expect(p.confirmed).toBe(true);if(p.action==='report'){expect(role).toBe('worker');issue={id:issueId,reason:p.reason,recordedAt};cycleCount=1;}else if(p.action==='reopen'){expect(role).toBe('worker');expect(p.previousIssueId).toBe(issueId);expect(p.previousResolutionId).toBe(resolutionId);issue={id:'00000000-0000-4000-8000-000000000008',reason:p.reason,recordedAt,previousIssueId:issueId,previousResolutionId:resolutionId};review=null;resolution=null;cycleCount=2;}else if(p.action==='review'){expect(role).toBe('manager');expect(p.issueId).toBe(issueId);review={id:reviewId,decision:p.decision,recordedAt};}else{expect(role).toBe('worker');expect(p.reviewId).toBe(reviewId);resolution={id:resolutionId,recordedAt};}return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,visitId,visitVersion:1,issue,review,resolution,cycleCount,canReopen:role==='worker'&&!!resolution,canReport:role==='worker'&&!issue,canReview:role==='manager'&&!!issue&&!review,canResolve:role==='worker'&&!!review&&!resolution},headers:{'Cache-Control':'private, no-store'}});
 });
 const open=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Pre-service access or assignment exception',{exact:true}).click();await page.getByRole('button',{name:'Check pre-service exception'}).click();};
 await page.setViewportSize({width:390,height:844});await open('worker');await page.getByLabel('Pre-service problem').selectOption('unable_to_access');await page.getByLabel(/I confirm this specific problem/).check();await page.getByRole('button',{name:'Report pre-service blocker'}).click();
 await expect(page.getByRole('status')).toContainText('Exact pre-service exception action recorded');await open('manager');
 await page.getByLabel('Manager exception direction').selectOption('retry_when_ready');await page.getByLabel(/I independently reviewed/).check();await page.getByRole('button',{name:'Record manager exception direction'}).click();
 await expect(page.getByRole('status')).toContainText('Exact pre-service exception action recorded');await open('worker');await page.getByLabel(/I confirm the reported access/).check();await page.getByRole('button',{name:'Confirm service access now available'}).click();
 await expect(page.getByText(/Assigned worker confirmed access/)).toBeVisible();
 await page.getByLabel('Pre-service problem').selectOption('service_area_not_ready');await page.getByLabel(/I confirm this specific problem/).check();await page.getByRole('button',{name:'Report another blocker before check-in'}).click();
 await expect(page.getByRole('status')).toContainText('Exact pre-service exception action recorded');await expect(page.getByText(/Current exception cycle 2/)).toBeVisible();
 await expect(page.getByText(/Assigned worker confirmed access/)).toHaveCount(0);expect(writes).toBe(4);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px assigned worker records actual care milestone and reads exact receipt without completing visit',async({page})=>{
 const [tenant,worker,visitId,eventId]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42714',endpoint='/api/modules/pet-service-manager/industry-operations/active-care-timeline';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetActiveCareTimeline} from './src/components/industry/PetActiveCareTimeline';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetActiveCareTimeline tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" version={2} status='arrived' ready/>);"},
 bundle:true,write:false,outfile:'pet-active-care-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(worker)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 let events:any[]=[],writes=0;
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(url.pathname!==endpoint)return route.abort();if(req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toMatchObject({visitId,visitVersion:2,previousId:null,milestone:'activity_started',confirmed:true});events=[{id:eventId,commandId:p.commandId,milestone:p.milestone,recordedAt:'2027-01-04T12:00:00Z'}];return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,visitId,visitVersion:2,visitStatus:'arrived',activityState:events.length?'in_progress':'not_started',events,available:events.length?['activity_paused','activity_finished','water_offered','rest_break_provided']:['activity_started','water_offered','rest_break_provided']},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('In-service care timeline',{exact:true}).click();await page.getByRole('button',{name:'Review current care timeline'}).click();
 await page.getByLabel('Actual care milestone').selectOption('activity_started');await expect(page.getByRole('button',{name:'Record observed care milestone'})).toBeDisabled();
 await page.getByLabel(/I personally performed or observed/).check();await page.getByRole('button',{name:'Record observed care milestone'}).click();
 await expect(page.getByRole('status')).toContainText('Exact care milestone recorded. Visit completion remains separate.');await expect(page.getByText('Planned activity started',{exact:true})).toBeVisible();
 expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('390px assigned worker records exact delay for manager dispatch with lost-response recovery',async({page})=>{
 const [tenant,worker,visitId,receipt]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42715',endpoint='/api/modules/pet-service-manager/industry-operations/worker-dispatch';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetWorkerDispatch} from './src/components/industry/PetWorkerDispatch';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetWorkerDispatch tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" visitVersion={1} ready/>);"},
 bundle:true,write:false,outfile:'pet-worker-dispatch-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(worker)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 let report:null|{id:string;reason:string;recordedAt:string;dispatchStatus:string}=null,writes=0;
 await page.route('**/*',route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(u.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;expect(req.postDataJSON()).toEqual({visitId,visitVersion:1,reason:'running_late',confirmed:true});report={id:receipt,reason:'running_late',recordedAt:'2027-01-04T12:00:00Z',dispatchStatus:'open'};return route.abort('failed');}
 expect(u.searchParams.get('visitId')).toBe(visitId);return route.fulfill({json:{tenantId:tenant,visitId,visitVersion:1,canReport:!report,managerIncidentOpen:report?.dispatchStatus==='open',report},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Report a delay to dispatch',{exact:true}).click();
 await page.getByRole('button',{name:'Check exact appointment dispatch'}).click();await page.getByLabel('Actual arrival expectation').selectOption('running_late');await expect(page.getByRole('button',{name:'Record delay for manager dispatch'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record delay for manager dispatch'}).click();
 await expect(page.getByRole('status')).toContainText('Exact delay report is recorded in manager dispatch');expect(writes).toBe(1);
 report={id:receipt,reason:'running_late',recordedAt:'2027-01-04T12:00:00Z',dispatchStatus:'closed_no_change'};await page.getByRole('button',{name:'Check exact appointment dispatch'}).click();await expect(page.getByText(/Manager closed the recorded incident without changing the appointment/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record delay for manager dispatch'})).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
