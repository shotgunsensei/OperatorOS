import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone task owner opens original cue archive then acknowledges and completes independently',async({page})=>{
  const origin='http://127.0.0.1:41898',tenant='church-handoff-tenant',path='/api/modules/church-ops/industry-operations/service-followups';
  const actions:unknown[]=[];
  const reads:string[]=[];
  const task={id:'task',title:'Check future timing',status:'assigned',version:1,team:'Sound',due:'2027-12-06',
    task:'Review the operational cue timing.',acknowledgedAt:null as string|null,completedAt:null as string|null};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchServiceFollowupOwner from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchServiceFollowupOwner/>);
  `},bundle:true,write:false,outfile:'church-service-handoff-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path){
      expect(route.request().method()).toBe('GET');
      reads.push(task.status);
      return route.fulfill({json:{tasks:[task]}});
    }
    if(url.pathname===path+'/task/archive')return route.fulfill({json:{archive:{id:'archive-v1',title:'Original service',serviceVersion:2,
      date:'2027-12-05',time:'09:00',closedAt:'2027-12-05T14:00:00Z',cueArchiveTruncated:false,
      cues:[{id:'cue',time:'09:20',status:'done',version:2}]}}});
    if(url.pathname===path+'/task/action'){
      const body=route.request().postDataJSON();actions.push(body);
      if(body.action==='acknowledge'){task.status='acknowledged';task.acknowledgedAt='2027-12-05T14:10:00Z';}
      else{task.status='completed';task.completedAt='2027-12-05T14:20:00Z';}
      task.version++;
      if(body.action==='acknowledge')return route.abort(); // Save succeeded; the response was lost.
      return route.fulfill({json:{task}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church service handoff fixture');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my follow-ups',exact:true}).click();
  await page.getByRole('button',{name:'Open original run-sheet archive',exact:true}).click();
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toContainText('Cue at 09:20 · done · v2');
  await expect(page.getByRole('button',{name:'Review completion',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Review acknowledgement',exact:true}).click();
  await page.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Current task is acknowledged. Verified from your assigned follow-ups.');
  await page.getByRole('button',{name:'Review completion',exact:true}).click();
  await page.getByRole('button',{name:'Confirm complete',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Task completed.');
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toContainText('Archive archive-v1');
  expect(reads).toEqual(['assigned','acknowledged']);
  expect(actions).toEqual([{action:'acknowledge',expectedVersion:1},{action:'complete',expectedVersion:2}]);
});

test('Phone locked after-action download includes exact blockers, not private details or clearance',async({page})=>{
  const origin='http://127.0.0.1:41998';
  const tenant='synthetic-church-after-action', stamp='2027-12-05T12:00:00Z';
  const service={id:'service-a',tenantId:tenant,kind:'service',status:'completed',version:6,title:'Held service',data:{},updatedAt:stamp};
  const packet={id:'packet-a',tenantId:tenant,kind:'service_after_action',status:'recorded',version:3,title:'Held review',
    data:{serviceId:service.id,summary:'Documented handoff',followUp:'Review staffing'},updatedAt:stamp};
  const blocker={id:'blocker-a',tenantId:tenant,kind:'service_blocker',status:'exception',version:4,title:'PRIVATE TITLE',
    data:{serviceId:service.id,due:'2027-12-04',owner:'PRIVATE OWNER',detail:'PRIVATE DETAIL',decision:'PRIVATE DECISION'},updatedAt:stamp};
  const records=[packet,blocker,{...blocker,id:'other-tenant',tenantId:'other'}];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/ChurchReadiness';
    const deny=async()=>{throw Error('This preview cannot write')};
    createRoot(document.getElementById('root')).render(<Readiness service={${JSON.stringify(service)}}
      records={${JSON.stringify(records)}} disabled={false} canManage={true} canWrite={false} create={deny} update={deny} run={deny}/>);
  `},bundle:true,write:false,outfile:'church-after-action-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>route.request().url()===origin+'/'
    ?route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'})
    :route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Readiness and after-action (0 open blockers)',{exact:true}).click();
  const next=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download locked record',exact:true}).click();
  const file=await next;
  const filePath=await file.path();
  if(!filePath)throw new Error('Missing after-action download');
  const text=await import('node:fs/promises').then(fs=>fs.readFile(filePath,'utf8'));
  expect(text).toContain('Service reference: service-a v6');
  expect(text).toContain('blocker-a v4 | Due: 2027-12-04 | Manager exception (not resolved)');
  expect(text).not.toMatch(/PRIVATE|other-tenant/);
});


test('Phone manager independently reviews an exact completed operational handoff and recovers its original receipt',async({page})=>{
 const origin='http://127.0.0.1:41998',tenant='synthetic-operational-review',path='/api/modules/church-ops/industry-operations/service-followups';
 const stamp='2027-12-05T14:20:00Z',service={id:'service',tenantId:tenant,kind:'service',status:'completed',version:2,title:'Held service',data:{},updatedAt:stamp};
 const task={id:'task',tenantId:tenant,kind:'church_service_followup',status:'completed',version:3,title:'Review sound setup',data:{serviceId:'service',ownerUserId:'staff',team:'Sound',due:'2027-12-06',task:'Verify operational setup',acknowledgedAt:stamp,completedAt:stamp},updatedAt:stamp};
 const archive={id:'archive',title:'Held service',serviceVersion:2,date:'2027-12-05',time:'09:00',closedAt:stamp,cueArchiveTruncated:false,cues:[]};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ChurchServiceFollowupCoordinator} from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchServiceFollowupCoordinator tenantId={${JSON.stringify(tenant)}} service={${JSON.stringify(service)}}
       records={${JSON.stringify([task])}} disabled={false} create={async()=>{throw Error('unexpected create')}} run={async action=>action()}/>);
 `},bundle:true,write:false,outfile:'church-operational-review-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let saved:any=null,writes=0;
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path+'/manager/service/archive')return route.fulfill({json:{archive}});
  if(url.pathname===path+'/manager/task/task/operational-review'){
   if(route.request().method()==='POST'){
    const cmd=route.request().postDataJSON();writes++;
    expect(cmd).toMatchObject({expectedVersion:3,expectedCompletedAt:stamp,archiveId:archive.id,ownerId:'staff',sourceReviewed:true,decision:'verify',outcomeVerified:true});
    saved={id:'receipt',taskId:'task',requestId:cmd.requestId,archiveId:archive.id,ownerId:'staff',decision:'verify',completedAt:stamp,completionVersion:3,resultVersion:4,reason:null};
    return route.abort('failed');
   }
   expect(url.searchParams.get('requestId')).toBe(saved.requestId);return route.fulfill({json:{receipt:saved}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Team handoff and after-action tasks',{exact:true}).click();
 await page.getByRole('button',{name:'Load original archived run sheet'}).click();
 await page.getByRole('button',{name:'Review operational completion of Review sound setup'}).click();
 const review=page.getByRole('form',{name:'Review exact operational task completion'});
 await review.getByLabel('I reviewed the exact task and archived operational source.').check();
 await review.getByLabel('I independently verified the operational task was completed.').check();
 expect(writes).toBe(0);await review.getByRole('button',{name:'Verify operational completion'}).click();
 await expect(page.getByText('Operational completion independently verified. Receipt receipt')).toBeVisible();
 expect(writes).toBe(1);
});
