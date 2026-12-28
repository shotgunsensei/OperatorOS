import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Phone leader proposes an exact date change; independent coordinator approves once and recovers receipt',async({page,browser})=>{
 const origin='http://127.0.0.1:41894',tenant='11111111-1111-1111-1111-111111111111',groupId='22222222-2222-2222-2222-222222222222',meetingId='33333333-3333-3333-3333-333333333333';
 const path='/api/modules/church-ops/industry-operations/small-group-schedule-changes',changeId='44444444-4444-4444-4444-444444444444',receiptId='55555555-5555-5555-5555-555555555555';
 const meeting={id:meetingId,version:1,date:'2027-01-10',time:'09:00'};
 let change:Record<string,unknown>|null=null,receipt:Record<string,unknown>|null=null,decisions=0,requests=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ChurchGroupScheduleChangeLeader as Leader,ChurchGroupScheduleChangeManager as Manager} from './src/components/industry/ChurchGroupScheduleChange';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(location.pathname==='/manager'?<Manager disabled={false} onChanged={()=>{}}/>:<Leader tenant={"+JSON.stringify(tenant)+"} groupId={"+JSON.stringify(groupId)+"} meeting={"+JSON.stringify(meeting)+"} disabled={false} onRefresh={()=>{}}/>);"},
  bundle:true,write:false,outfile:'church-group-schedule-change.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const manager=await browser.newPage({viewport:{width:1280,height:900}});
 async function setup(target:typeof page,role:string){
  await target.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/leader'||url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   if(url.pathname===path+'/leader/'+groupId+'/'+meetingId){expect(role).toBe('leader');return answer({basis:{groupId,groupVersion:1,meetingId,meetingVersion:meeting.version},date:meeting.date,time:meeting.time,canRequest:true,requests:change?[change]:[]});}
   if(url.pathname===path+'/leader/request'){
    expect(role).toBe('leader');const body=req.postDataJSON();requests++;
    expect(body).toEqual({groupId,groupVersion:1,meetingId,meetingVersion:1,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),date:'2027-01-12',time:'11:15',confirmed:true});
    change={...body,id:changeId,version:1,status:'pending',oldDate:meeting.date,oldTime:meeting.time};return answer({change});
   }
   if(url.pathname===path+'/manager'){expect(role).toBe('manager');return answer({changes:change?.status==='pending'?[{...change,group:'Adult fixture group',meeting:'Weekly fixture meeting',canApprove:true}]:[]});}
   if(url.pathname===path+'/manager/decision'){
    expect(role).toBe('manager');const body=req.postDataJSON();decisions++;
    expect(body).toEqual({changeId,changeVersion:1,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),action:'approve',confirmed:true});
    receipt={id:receiptId,changeId,fromVersion:1,resultVersion:2,meetingId,originalMeetingVersion:1,resultMeetingVersion:2,
     oldDate:meeting.date,oldTime:meeting.time,date:'2027-01-12',time:'11:15',action:'approve',requestId:body.requestId,recordedAt:'2027-01-01T12:00:00Z'};
    change={...change,status:'approved',version:2};Object.assign(meeting,{date:'2027-01-12',time:'11:15',version:2});return route.abort('failed');
   }
   if(url.pathname===path+'/manager/receipt/'+receipt?.requestId){expect(role).toBe('manager');return answer({receipt});}
   return route.abort();
  });
  await target.goto(origin+'/'+role);await target.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 }
 try{
  await page.setViewportSize({width:390,height:844});
  await setup(page,'leader');await setup(manager,'manager');
  await page.getByText('Request a group meeting schedule change',{exact:true}).click();
  await page.getByRole('button',{name:'Load exact schedule review'}).click();
  await page.getByLabel('Proposed date').fill('2027-01-12');await page.getByLabel('Proposed local start').fill('11:15');await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Submit schedule proposal'}).click();
  await expect(page.getByRole('status')).toContainText('meeting has not been changed');
  expect(meeting.date).toBe('2027-01-10');
  await manager.getByRole('button',{name:'Load group schedule proposals'}).click();
  await manager.getByRole('button',{name:'Review schedule proposal'}).click();
  await expect(manager.getByRole('button',{name:'Approve exact date change'})).toBeDisabled();
  await manager.getByRole('checkbox').check();await manager.getByRole('button',{name:'Approve exact date change'}).click();
  await expect(manager.getByRole('status')).toContainText('Exact schedule decision approved');
  expect(decisions).toBe(1);expect(requests).toBe(1);expect(meeting.version).toBe(2);
  await page.getByRole('button',{name:'Load exact schedule review'}).click();
  await expect(page.getByText('The meeting schedule was revised. Refresh your meeting.')).toBeVisible();
  await expect(page.getByText('Current meeting: 2027-01-12 at 11:15',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Refresh revised meeting'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await manager.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await manager.close();}
});

test('Phone leader requests new meeting; independent manager creates exact planned meeting and retries only the same decision',async({page,browser})=>{
 const origin='http://127.0.0.1:41894',tenant='11111111-1111-1111-1111-111111111111',groupId='22222222-2222-2222-2222-222222222222';
 const path='/api/modules/church-ops/industry-operations/small-group-schedule-changes/new-meeting';
 let proposal:any=null,decision:any=null,created=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ChurchNewMeetingLeader as Leader,ChurchNewMeetingManager as Manager} from './src/components/industry/ChurchGroupScheduleChange';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(location.pathname==='/manager'?<Manager disabled={false} onChanged={()=>{}}/>:<Leader tenant={"+JSON.stringify(tenant)+"} groupId={"+JSON.stringify(groupId)+"} disabled={false} onRefresh={()=>{}}/>);"},
  bundle:true,write:false,outfile:'church-new-meeting.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const manager=await browser.newPage({viewport:{width:390,height:844}});
 async function setup(target:typeof page,role:string){
  await target.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/leader'||url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
   expect(req.headers()['x-tenant-id']).toBe(tenant);
   if(url.pathname===path+'/leader/'+groupId)return answer({groupId,groupVersion:1,proposals:proposal?[proposal]:[]});
   if(url.pathname===path+'/leader/request'){
    expect(role).toBe('leader');const body=req.postDataJSON();expect(body).toEqual({groupId,groupVersion:1,requestId:expect.any(String),date:'2027-01-24',time:'15:30',confirmed:true});
    proposal={...body,id:'44444444-4444-4444-4444-444444444444',status:'pending',version:1,meetingId:null,action:null,decisionRequestId:null};
    return answer({proposal});
   }
   if(url.pathname===path+'/manager')return answer({proposals:proposal?.status==='pending'?[{...proposal,group:'Adult fixture group',canApprove:true,canReview:true}]:[]});
   if(url.pathname===path+'/manager/decision'){
    expect(role).toBe('manager');const body=req.postDataJSON();
    if(decision){expect(body).toEqual(decision);return answer({proposal});}
    expect(body).toEqual({proposalId:proposal.id,proposalVersion:1,requestId:expect.any(String),action:'approve',confirmed:true});
    decision=body;created++;proposal={...proposal,version:2,status:'approved',action:'approve',decisionRequestId:body.requestId,meetingId:'33333333-3333-3333-3333-333333333333'};
    return route.abort('failed');
   }
   return route.abort();
  });
  await target.goto(origin+'/'+role);await target.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 }
 try{
  await page.setViewportSize({width:390,height:844});await setup(page,'leader');await setup(manager,'manager');
  await page.getByText('Propose a new group meeting',{exact:true}).click();await page.getByRole('button',{name:'Load new meeting proposals'}).click();
  await page.getByLabel('New meeting date').fill('2027-01-24');await page.getByLabel('New meeting local start').fill('15:30');
  await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Request new meeting'}).click();
  await expect(page.getByRole('status')).toContainText('A coordinator must approve');expect(created).toBe(0);
  await manager.getByText('New meeting proposals from group leaders',{exact:true}).click();
  await manager.getByRole('button',{name:'Load new meeting approval queue'}).click();await manager.getByRole('button',{name:'Review new meeting proposal'}).click();
  await manager.getByRole('checkbox').check();await manager.getByRole('button',{name:'Approve and create meeting'}).click();
  await manager.getByRole('button',{name:'Retry exact new meeting decision'}).click();await expect(manager.getByRole('status')).toContainText('New planned group meeting created');
  expect(created).toBe(1);await page.getByRole('button',{name:'Load new meeting proposals'}).click();
  await expect(page.getByRole('button',{name:'Refresh scheduled meetings'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await manager.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 }finally{await manager.close();}
});

test('Leader cancellation keeps planned meeting until independent approval and retains cancelled record',async({page,browser})=>{
 const origin='http://127.0.0.1:41894',tenant='11111111-1111-1111-1111-111111111111',groupId='22222222-2222-2222-2222-222222222222',meetingId='33333333-3333-3333-3333-333333333333';
 const path='/api/modules/church-ops/industry-operations/small-group-schedule-changes',changeId='44444444-4444-4444-4444-444444444444',meeting={id:meetingId,version:1,date:'2027-01-24',time:'15:30',status:'planned'};
 let change:any=null,receipt:any=null,writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import React from 'react';import {createRoot} from 'react-dom/client';import {ChurchGroupScheduleChangeLeader as Leader,ChurchGroupScheduleChangeManager as Manager} from './src/components/industry/ChurchGroupScheduleChange';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(location.pathname==='/manager'?<Manager disabled={false} onChanged={()=>{}}/>:<Leader tenant={"+JSON.stringify(tenant)+"} groupId={"+JSON.stringify(groupId)+"} meeting={"+JSON.stringify(meeting)+"} disabled={false} onRefresh={()=>{}}/>);"},bundle:true,write:false,outfile:'church-meeting-cancel.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const manager=await browser.newPage({viewport:{width:390,height:844}});
 async function setup(target:typeof page,role:string){
  await target.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),answer=(body:unknown)=>route.fulfill({json:body,headers:{'Cache-Control':'private, no-store'}});
   if(url.origin!==origin)return route.abort();if(url.pathname==='/leader'||url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(url.pathname===path+'/leader/'+groupId+'/'+meetingId)return answer({basis:{groupId,groupVersion:1,meetingId,meetingVersion:meeting.version},date:meeting.date,time:meeting.time,canRequest:meeting.status==='planned',requests:change?[change]:[]});
   if(url.pathname===path+'/leader/request'){
    expect(role).toBe('leader');const body=req.postDataJSON();expect(body).toMatchObject({groupId,groupVersion:1,meetingId,meetingVersion:1,date:meeting.date,time:meeting.time,cancelReason:'venue-unavailable',confirmed:true});
    change={...body,id:changeId,version:1,status:'pending',oldDate:meeting.date,oldTime:meeting.time};return answer({change});
   }
   if(url.pathname===path+'/manager')return answer({changes:change?.status==='pending'?[{...change,group:'Adult fixture group',meeting:'Weekly meeting',canApprove:true}]:[]});
   if(url.pathname===path+'/manager/decision'){
    expect(role).toBe('manager');const body=req.postDataJSON();writes++;expect(body).toMatchObject({action:'approve',changeId,changeVersion:1,confirmed:true});
    receipt={id:crypto.randomUUID(),changeId,fromVersion:1,resultVersion:2,meetingId,originalMeetingVersion:1,resultMeetingVersion:2,resultMeetingStatus:'cancelled',
     cancelReason:change.cancelReason,oldDate:meeting.date,oldTime:meeting.time,date:meeting.date,time:meeting.time,action:'approve',requestId:body.requestId,recordedAt:'2027-01-01T12:00:00Z'};
    meeting.status='cancelled';meeting.version=2;change={...change,status:'approved',version:2};return route.abort('failed');
   }
   if(url.pathname===path+'/manager/receipt/'+receipt?.requestId)return answer({receipt});return route.abort();
  });await target.goto(origin+'/'+role);await target.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 }
 try{
  await page.setViewportSize({width:390,height:844});await setup(page,'leader');await setup(manager,'manager');
  await page.getByText('Request a group meeting schedule change',{exact:true}).click();await page.getByRole('button',{name:'Load exact schedule review'}).click();
  await page.getByText('Propose cancellation of this exact meeting instead',{exact:true}).click();await page.getByLabel('Cancellation reason').selectOption('venue-unavailable');
  await page.getByRole('checkbox',{name:/request cancellation/}).check();await page.getByRole('button',{name:'Submit cancellation proposal'}).click();
  await expect(page.getByRole('status')).toContainText('meeting remains planned');expect(meeting.status).toBe('planned');
  await manager.getByRole('button',{name:'Load group schedule proposals'}).click();await manager.getByRole('button',{name:'Review schedule proposal'}).click();
  await expect(manager.getByRole('button',{name:'Approve exact cancellation'})).toBeDisabled();await manager.getByRole('checkbox').check();
  await manager.getByRole('button',{name:'Approve exact cancellation'}).click();await expect(manager.getByRole('status')).toContainText('meeting cancelled');
  expect(meeting.status).toBe('cancelled');expect(writes).toBe(1);
  await page.getByRole('button',{name:'Load exact schedule review'}).click();await expect(page.getByRole('button',{name:'Refresh revised meeting'})).toBeVisible();
  expect(await manager.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 }finally{await manager.close();}
});
