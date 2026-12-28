import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager reads recorded overdue/next due and reopens the exact original archive only for review',async({page})=>{
  const origin='http://127.0.0.1:41909',tenant='church-after-service-due-fixture';
  const path='/api/modules/church-ops/industry-operations/service-followups';
  const calls:string[]=[];
  let staleArchive=true;
  const common={version:2,ownerUserId:'synthetic-owner-account',ownerCurrentMember:true,team:'Sound',task:'Review operational timing',
    status:'acknowledged',assignedAt:'2027-12-01T10:00:00Z',acknowledgedAt:'2027-12-02T10:00:00Z'};
  const source={serviceId:'service',archiveId:'archive',title:'Original campus service',serviceVersion:5,date:'2027-12-01',time:'09:00',
    closedAt:'2027-12-01T16:00:00Z'};
  const tasks=[
    {...common,id:'late',title:'Recorded late task',operationalTransfer:{archiveId:'archive'},due:{state:'overdue',dueDate:'2027-12-04',localToday:'2027-12-05',timeZone:'America/New_York'},source},
    {...common,id:'next',title:'Recorded next task',due:{state:'due-today',dueDate:'2027-12-05',localToday:'2027-12-05',timeZone:'America/New_York'},source},
    {...common,id:'legacy',title:'Legacy task clock',due:{state:'clock-unverified',dueDate:'2027-11-29',localToday:null,timeZone:null},source:null},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import { ChurchServiceFollowupQueue } from './src/components/industry/ChurchServiceFollowup';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchServiceFollowupQueue tenantId={${JSON.stringify(tenant)}} disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-followup-due-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    calls.push(route.request().method()+' '+url.pathname);
    if(url.pathname===path+'/manager/task/late/revise-due'){
      const input=route.request().postDataJSON();
      expect(input).toMatchObject({expectedVersion:2,expectedDue:'2027-12-04',newDue:'2027-12-07',reason:'agreed-work-window',confirmed:true,archiveId:'archive'});
      Object.assign(tasks[0],{version:3,due:{...tasks[0].due,state:'upcoming',dueDate:input.newDue},
        lastDueRevision:{receiptId:'due-receipt',previousDue:input.expectedDue,reason:input.reason}});
      return route.fulfill({json:{receipt:{id:'due-receipt',taskId:'late',requestId:input.requestId,archiveId:input.archiveId,
        previousDue:input.expectedDue,newDue:input.newDue,reason:input.reason,resultVersion:3}}});
    }
    if(url.pathname===path+'/manager/task/late/reassign-operational'){
      const input=route.request().postDataJSON();
      expect(input).toMatchObject({expectedVersion:3,expectedOwnerId:common.ownerUserId,newOwnerId:'replacement-account',archiveId:'archive',reason:'coverage-handoff',verifiedAdult:true});
      Object.assign(tasks[0],{version:4,ownerUserId:'replacement-account',status:'assigned',acknowledgedAt:null,
        lastReassignmentReceiptId:'transfer-receipt'});
      return route.fulfill({json:{receipt:{id:'transfer-receipt',taskId:'late',requestId:input.requestId,archiveId:input.archiveId,
        oldOwnerId:input.expectedOwnerId,newOwnerId:input.newOwnerId,previousStage:'acknowledged',resultVersion:4,reason:input.reason}}});
    }
    if(url.pathname===path+'/manager/queue')return route.fulfill({json:{tasks,nextDueId:'next'}});
    if(url.pathname===path+'/manager/service/archive')return route.fulfill({json:{archive:{...source,id:'archive',
      serviceVersion:staleArchive?4:source.serviceVersion,cueArchiveTruncated:false,cues:[{id:'cue',status:'done',version:2,time:'09:20'}]}}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing manager due queue fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByText('Manager after-service handoff queue',{exact:true}).click();
  await page.getByRole('button',{name:'Load manager handoff queue',exact:true}).click();
  await expect(page.getByText('1 overdue · 1 due today',{exact:true})).toBeVisible();
  await expect(page.getByText(/Next recorded campus due: Recorded next task.*2027-12-05/)).toBeVisible();
  const legacy=page.getByRole('article',{name:'Legacy task clock'});
  await expect(legacy).toContainText('Campus clock not verified · 2027-11-29');
  await expect(legacy).not.toContainText('Overdue');
  const late=page.getByRole('article',{name:'Recorded late task'});
  await expect(late).toContainText('Exact owner account: synthetic-owner-account');
  await expect(late).toContainText('source v5');
  const open=late.getByRole('button',{name:'Open original archive for Recorded late task',exact:true});
  await open.click();
  await expect(page.getByRole('alert')).toContainText('Original archive no longer matches this handoff');
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toHaveCount(0);
  staleArchive=false;
  await open.click();
  await expect(late.getByRole('region',{name:'Original run-sheet archive'})).toContainText('Cue at 09:20 · done · v2');
  await late.getByRole('button',{name:'Close original archive'}).click();
  await expect(open).toBeFocused();
  await expect(page.getByRole('region',{name:'Original run-sheet archive'})).toHaveCount(0);
  expect(calls).toEqual(['GET '+path+'/manager/queue','GET '+path+'/manager/service/archive','GET '+path+'/manager/service/archive']);
  await expect(legacy.getByRole('button',{name:/Review revised deadline/})).toHaveCount(0);
  await late.getByRole('button',{name:'Review revised deadline for Recorded late task'}).click();
  const deadline=late.getByRole('form',{name:'Review exact revised deadline'});
  await deadline.getByLabel('New due date').fill('2027-12-07');
  await deadline.getByLabel('Reason for deadline revision').selectOption('agreed-work-window');
  await deadline.getByRole('checkbox').check();
  await deadline.getByRole('button',{name:'Save revised deadline'}).click();
  await expect(page.getByText(/Deadline revised.*due-receipt/)).toBeVisible();
  await expect(late).toContainText('2027-12-07');
  await expect(late).toContainText('Previous due date 2027-12-04 retained');
  await expect(late).toContainText('Owner acknowledged');
  expect(calls.slice(3)).toEqual(['POST '+path+'/manager/task/late/revise-due','GET '+path+'/manager/queue']);
  await late.getByRole('button',{name:'Review operational handoff owner change'}).click();
  const transfer=late.getByRole('form',{name:'Review exact follow-up reassignment'});
  await transfer.getByLabel('New verified owner account ID').fill('replacement-account');
  await transfer.getByLabel('Reason for reassigning').selectOption('coverage-handoff');
  await transfer.getByRole('checkbox').check();
  await transfer.getByRole('button',{name:'Confirm follow-up reassignment'}).click();
  await expect(page.getByText(/Owner changed.*transfer-receipt/)).toBeVisible();
  await expect(late).toContainText('replacement-account');
  await expect(late).toContainText('Awaiting owner acknowledgement');
  await expect(late).toContainText('2027-12-07');
  expect(calls.slice(5)).toEqual(['POST '+path+'/manager/task/late/reassign-operational','GET '+path+'/manager/queue']);
});
