import { expect,test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const mismatch of ['none','owner','due','lost','lost-different-archive'] as const){
test('390px staffing closeout checks private follow-up receipt: '+mismatch,async({page})=>{
  const origin='http://127.0.0.1:41967',tenant='church-staffing-closeout-synthetic';
  const path='/api/modules/church-ops/industry-operations';
  const service={id:'held',tenantId:tenant,kind:'service',status:'completed',version:4,title:'Sunday closeout',
    data:{date:'2027-12-05',time:'10:00',location:'Fixture'},updatedAt:'2027-12-05T15:00:00Z'};
  const summary={serviceId:service.id,serviceVersion:4,title:service.title,date:'2027-12-05',time:'10:00',
    closedAt:'2027-12-05T15:00:00Z',archiveId:'original-archive',orphanedReceiptCount:0,rows:[
      {roleId:'av',roleVersion:3,role:'Sound desk',state:'matched-arrival',arrivalId:'actual-arrival'},
      {roleId:'room',roleVersion:3,role:'Stage manager',state:'no-arrival-record',arrivalId:null},
      ...(mismatch==='none'?[{roleId:'doors',roleVersion:2,role:'Door lead',state:'open',arrivalId:null},
        {roleId:'drinks',roleVersion:4,role:'Drink station',state:'not-confirmed',arrivalId:null}]:[]),
    ]};
  const digest='f'.repeat(64),final={id:'sealed-staffing',summary,digest,sealedAt:'2027-12-05T15:01:00Z'};
  let saved=true,commits=0,reads=0;
  const handoff={id:'private-followup',roleId:'room',roleVersion:3,ownerUserId:'00000000-0000-4000-a000-000000000001',
    due:'2027-12-06',status:'assigned',version:1};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-staff-close-review.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')
      return route.fulfill({json:{records:[service],nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===path+'/staffing-closeout/held'){
      expect(route.request().method()).toBe('GET');expect(url.searchParams.get('serviceVersion')).toBe('4');
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      reads++;
      const receipt=commits&&mismatch==='lost-different-archive'?{...final,summary:{...summary,archiveId:'unrelated-archive'}}:final;
      const additional=mismatch==='none'?[{...handoff,id:'closed-doors',roleId:'doors',roleVersion:2,status:'completed',version:3},
        {...handoff,id:'conflict-a',roleId:'drinks',roleVersion:4},{...handoff,id:'conflict-b',roleId:'drinks',roleVersion:4}]:[];
      return route.fulfill({json:saved?{receipt,followups:[...additional,...(commits?[handoff]:[])]}:{review:{summary,digest}}});
    }
    if(url.pathname===path+'/staffing-closeout/held/follow-up'){
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({closeoutId:'sealed-staffing',closeoutDigest:digest,roleId:'room',roleVersion:3,
        ownerUserId:handoff.ownerUserId,due:handoff.due,adultStaffVerified:true,confirmed:true});
      saved=true;commits++;
      if(mismatch==='lost'||mismatch==='lost-different-archive')return route.abort('failed');
      const followup=mismatch==='owner'?{...handoff,ownerUserId:'00000000-0000-4000-a000-000000000099'}:
        mismatch==='due'?{...handoff,due:'2027-12-08'}:handoff;
      return route.fulfill({status:201,json:{followup}});
    }
    if(route.request().method()!=='GET')throw new Error('No source record should be altered.');
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing staffing closeout fixture script');
  async function show(){
    await page.addScriptTag({content:js!.text});
    await page.getByLabel('Show services').selectOption('all');
    await page.getByText('Close out adult volunteer staffing',{exact:true}).click();
    await page.getByRole('button',{name:'Load staff closeout evidence',exact:true}).click();
  }
  await page.goto(origin);await show();
  const desk=page.getByRole('region',{name:'Exact adult service staffing evidence'});
  await expect(desk).toContainText('Sound desk · Role v3 · Verified arrival receipt');
  await expect(desk).toContainText('Stage manager · Role v3 · Confirmed, no arrival recorded');
  await expect(desk).toContainText('Original service archive original-archive');
  await expect(desk.getByRole('button',{name:'Review follow-up for Sound desk',exact:true})).toHaveCount(0);
  const progress=desk.getByLabel('Filter private follow-up progress');
  if(mismatch==='none'){
    await progress.selectOption('unverified');
    await expect(desk.getByText('Assignment evidence is unverified. Reload before assigning this role.')).toBeVisible();
    await expect(desk.getByRole('button',{name:'Review follow-up for Drink station'})).toHaveCount(0);
    await progress.selectOption('completed');
    await expect(desk.getByText(/Door lead · Role v2/)).toBeVisible();
    await expect(desk.getByText(/Stage manager · Role v3/)).toHaveCount(0);
    await progress.selectOption('unassigned');
    await expect(desk.getByText('Showing 1 of 4 recorded roles.')).toBeVisible();
    expect(commits).toBe(0);expect(reads).toBe(1);
  }
  await desk.getByRole('button',{name:'Review follow-up for Stage manager',exact:true}).click();
  await expect(progress).toBeDisabled();
  const form=desk.getByRole('form',{name:'Assign archived staffing follow-up'});
  const submit=form.getByRole('button',{name:'Assign private staffing follow-up',exact:true});
  await expect(submit).toBeDisabled();
  await form.getByLabel('Verified adult staff owner account ID').fill(handoff.ownerUserId);
  await form.getByLabel('Recorded follow-up date').fill(handoff.due);
  await form.getByRole('checkbox').check();
  await submit.click();
  if(mismatch==='lost'||mismatch==='lost-different-archive'){
    if(mismatch==='lost'){
      await expect(page.getByText('Verified the retained private staffing follow-up · private-followup',{exact:true})).toBeVisible({timeout:3500});
      await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
      await expect(form).toHaveCount(0);
    }else{
      await expect(page.getByRole('alert')).toContainText('Could not verify this exact retained staffing follow-up',{timeout:3500});
      await expect(page.getByText(/Verified the retained private staffing follow-up/)).toHaveCount(0);
      await expect(page.getByText(/Private follow-up assigned/)).toHaveCount(0);
    }
    expect(commits).toBe(1);expect(reads).toBe(2);return;
  }
  if(mismatch!=='none'){
    await expect(page.getByRole('alert')).toContainText('Load staff closeout evidence again',{timeout:2500});
    await expect(page.getByText(/Private staffing follow-up recorded/)).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await expect(page.getByText('00000000-0000-4000-a000-000000000099',{exact:false})).toHaveCount(0);
    await page.getByRole('button',{name:'Load staff closeout evidence',exact:true}).click();
    await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
    expect(commits).toBe(1);
    return;
  }
  await expect(page.getByText('Private staffing follow-up recorded · private-followup',{exact:true})).toBeVisible();
  await expect(desk.getByText('No recorded roles match this filter.')).toBeVisible();
  await progress.selectOption('assigned');
  await expect(desk.getByText(/Door lead · Role v2/)).toHaveCount(0);
  await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
  await page.reload();await show();
  await expect(desk).toContainText('Private follow-up assigned · Due 2027-12-06');
  await expect(desk.getByRole('button',{name:'Review follow-up for Stage manager',exact:true})).toHaveCount(0);
  expect(commits).toBe(1);
});
}

test('390px manager retries an exact staffing reassignment without displaying the previous owner after confirmation',async({page})=>{
  const origin='http://127.0.0.1:41968',tenant='church-followup-reassign-synthetic';
  const path='/api/modules/church-ops/industry-operations/service-followups';
  const oldOwner='00000000-0000-4000-a000-000000000001',newOwner='00000000-0000-4000-a000-000000000002';
  const row={id:'task-one',version:7,title:'Review door safety',team:'Facilities',task:'Check side door closure',
    status:'acknowledged',ownerUserId:oldOwner,ownerCurrentMember:false,assignedAt:'2027-12-05T15:00:00Z',
    acknowledgedAt:'2027-12-05T15:30:00Z',reassignment:{archiveId:'original-archive',closeoutId:'sealed-closeout'},
    due:{state:'overdue',dueDate:'2027-12-06',localToday:'2027-12-07',timeZone:'America/New_York'},
    source:{serviceId:'archived-service',archiveId:'original-archive',title:'Original archived service',
      serviceVersion:4,date:'2027-12-05',time:'10:00',closedAt:'2027-12-05T15:00:00Z'}};
  const bundled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ChurchServiceFollowupQueue as Queue} from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Queue tenantId={${JSON.stringify(tenant)}} disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-exact-reassignment.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  let refreshes=0;
  const writes:Record<string,unknown>[]=[];
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path+'/manager/queue'){
      expect(req.method()).toBe('GET');refreshes++;
      if(refreshes===2)return route.fulfill({status:503,json:{error:'Queue refresh unavailable.'}});
      const current=refreshes===1?row:{...row,version:8,ownerUserId:newOwner,ownerCurrentMember:true,status:'assigned',
        acknowledgedAt:null,lastReassignmentReceiptId:'verified-reassignment'};
      return route.fulfill({json:{tasks:[current],nextDueId:row.id}});
    }
    if(url.pathname===path+'/manager/task/'+row.id+'/reassign'){
      expect(req.method()).toBe('POST');writes.push(req.postDataJSON());
      if(writes.length===1)return route.abort('failed');
      expect(writes).toHaveLength(2);
      return route.fulfill({json:{reassignmentReceiptId:'verified-reassignment'}});
    }
    throw Error('Unexpected follow-up request: '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundled.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Manager after-service handoff queue',{exact:true}).click();
  const load=page.getByRole('button',{name:'Load manager handoff queue',exact:true});
  await load.click();
  const queue=page.getByRole('region',{name:'Open after-service handoffs'});
  await expect(queue).toContainText(oldOwner);
  await queue.getByRole('button',{name:'Review staffing follow-up owner change'}).click();
  const form=queue.getByRole('form',{name:'Review exact follow-up reassignment'});
  await expect(queue.getByLabel('Show handoffs')).toBeDisabled();
  await expect(queue.getByRole('searchbox',{name:'Find handoffs'})).toBeDisabled();
  await form.getByLabel('New verified owner account ID').fill(newOwner);
  await form.getByLabel('Reason for reassigning').selectOption('owner-left-organization');
  await form.getByRole('checkbox').check();
  const submit=form.getByRole('button',{name:'Confirm follow-up reassignment'});
  await submit.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(queue).toContainText(oldOwner);
  await expect(form.getByLabel('New verified owner account ID')).toHaveValue(newOwner);
  await submit.click();
  await expect(page.getByRole('status').filter({hasText:'Owner changed. Original archive and due date retained.'})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('Queue refresh unavailable.');
  await expect(queue).toHaveCount(0);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toEqual({expectedVersion:7,expectedOwnerId:oldOwner,newOwnerId:newOwner,
    archiveId:'original-archive',closeoutId:'sealed-closeout',requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),
    verifiedAdult:true,confirmed:true,reason:'owner-left-organization'});
  await load.click();
  await expect(queue).toContainText(newOwner);
  await expect(queue).toContainText('2027-12-06');
  await expect(queue).not.toContainText(oldOwner);
  await expect(queue.getByLabel('Show handoffs')).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px manager triages exact after-service handoffs without mixing unverified clocks into overdue',async({page})=>{
  const origin='http://127.0.0.1:41969',tenant='church-followup-triage-synthetic';
  const path='/api/modules/church-ops/industry-operations/service-followups/manager/queue';
  const common={title:'Review door safety',team:'Facilities',task:'Check the original archive',version:3,
    status:'assigned',ownerUserId:'00000000-0000-4000-a000-000000000001',ownerCurrentMember:true,
    assignedAt:'2027-12-05T15:00:00Z',acknowledgedAt:null,source:null};
  const tasks=[
    {...common,id:'north-task-a137fe',due:{state:'overdue',dueDate:'2027-12-06',localToday:'2027-12-07',timeZone:'America/New_York'}},
    {...common,id:'south-task-b193fa',ownerCurrentMember:false,due:{state:'clock-unverified',dueDate:'2027-12-06',localToday:null,timeZone:null}},
    {...common,id:'west-task-c458fb',title:'Confirm key return',due:{state:'due-today',dueDate:'2027-12-07',localToday:'2027-12-07',timeZone:'America/New_York'}},
  ];
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ChurchServiceFollowupQueue as Queue} from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Queue tenantId={${JSON.stringify(tenant)}} disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-triage.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const calls:string[]=[];
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(url.pathname!==path)throw Error('Unexpected request to '+url.pathname);
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    calls.push(request.method());
    return route.fulfill({json:{tasks,nextDueId:tasks[2].id}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:compiled.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Manager after-service handoff queue',{exact:true}).click();
  await page.getByRole('button',{name:'Load manager handoff queue'}).click();
  const queue=page.getByRole('region',{name:'Open after-service handoffs'});
  const lane=queue.getByLabel('Show handoffs');
  const search=queue.getByRole('searchbox',{name:'Find handoffs'});
  await expect(queue.getByRole('article')).toHaveCount(3);
  await lane.selectOption('due-today');
  await expect(queue.getByRole('article')).toContainText('Confirm key return');
  await lane.selectOption('unverified');
  await expect(queue.getByRole('article')).toHaveCount(1);
  await expect(queue).toContainText('Campus clock not verified');
  await expect(queue.getByText('Overdue · 2027-12-06',{exact:false})).toHaveCount(0);
  await search.fill('B193FA');
  await expect(queue.getByRole('article')).toHaveCount(1);
  await expect(queue.getByRole('article')).toContainText('Task reference south-task-b193fa');
  await expect(queue.getByRole('article')).toContainText('No current organization membership verified');
  await lane.selectOption('overdue');
  await expect(queue.getByText('No handoffs match these filters.')).toBeVisible();
  await queue.getByRole('button',{name:'Clear handoff filters'}).click();
  await expect(queue.getByRole('article')).toHaveCount(3);
  await lane.selectOption('missing-owner');
  await expect(queue.getByRole('article')).toHaveCount(1);
  expect(calls).toEqual(['GET']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
