import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
test.use({timezoneId:'America/New_York'});

test('phone crew agenda uses local service days while preserving appointment actions and drafts',async({page})=>{
  const origin='http://127.0.0.1:42611';
  const tenant='crew-agenda-synthetic';
  const base='/api/modules/permit-warranty/projects/job-a';
  function item(id:string,title:string,startsAt:string,endsAt:string,canChange=false){
    return {id,title,version:1,status:'scheduled',data:{startsAt,endsAt,milestoneId:'milestone-a',assigneeId:'worker-a',workArea:'North frame',crew:'Framing'},canAcknowledge:false,canChange};
  }
  const appointments=[
    item('ends-at-midnight','Ends at midnight','2026-03-08T03:00:00.000Z','2026-03-08T05:00:00.000Z',true),
    item('crossing','Overnight framing','2026-03-08T04:30:00.000Z','2026-03-08T06:30:00.000Z'),
    item('morning','Sunday morning crew','2026-03-08T13:00:00.000Z','2026-03-08T15:00:00.000Z'),
    item('next-day','Monday crew','2026-03-09T04:00:00.000Z','2026-03-09T05:00:00.000Z'),
    {...item('cancelled','Cancelled crew','2026-03-11T13:00:00.000Z','2026-03-11T14:00:00.000Z'),status:'cancelled'},
    item('later','Saturday crew','2026-03-14T13:00:00.000Z','2026-03-14T15:00:00.000Z'),
    item('unknown','Unknown time crew','unverified','2026-03-09T06:00:00.000Z'),
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ConstructionCrewDispatch} from './src/components/industry/ConstructionCrewDispatch';
    localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(
      <ConstructionCrewDispatch tenantId="${tenant}" projectId="job-a" canManage={true} canWrite={true} milestones={[]}/>);
  `},bundle:true,write:false,outfile:'agenda.js',platform:'browser',format:'iife',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  let reads=0;const writes:string[]=[];
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(request.method()!=='GET'){writes.push(url.pathname);return route.abort();}
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===base+'/crew-dispatch'){reads++;return route.fulfill({json:{appointments}});}
    if(url.pathname===base+'/inspection-corrections/team')return route.fulfill({json:{team:[{id:'worker-a',name:'Crew lead'}]}});
    if(url.pathname===base+'/crew-dispatch/dependencies')return route.fulfill({json:{dependencies:[]}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date('2026-03-08T13:30:00.000Z'));
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const board=page.getByRole('region',{name:'Crew dispatch board'});
  const midnight=board.locator('article').filter({hasText:'Ends at midnight'});
  await midnight.getByText('Reschedule appointment',{exact:true}).click();
  const draft=midnight.getByLabel('Reason for rescheduling');
  await draft.fill('Preserve this reviewed draft');
  const day=board.getByLabel('Crew agenda date');
  await board.getByRole('button',{name:'Today',exact:true}).click();
  await expect(day).toHaveValue('2026-03-08');
  await expect(board.getByRole('heading',{name:/Overnight framing/})).toBeVisible();
  await expect(board.getByRole('heading',{name:/Sunday morning crew/})).toBeVisible();
  await expect(board.getByRole('heading',{name:/Monday crew/})).toHaveCount(0);
  await expect(midnight).toBeHidden();
  await expect(board.getByText(/1 loaded appointment has an unverified time/)).toBeVisible();
  await board.getByRole('button',{name:'Next day',exact:true}).click();
  await expect(day).toHaveValue('2026-03-09');
  await expect(board.getByRole('heading',{name:/Monday crew/})).toBeVisible();
  await expect(board.getByRole('heading',{name:/Overnight framing/})).toHaveCount(0);
  const nextActive=board.getByRole('button',{name:'Next day with an active appointment'});
  await nextActive.click({timeout:2500});
  await expect(day).toHaveValue('2026-03-14');
  await expect(board.getByRole('heading',{name:/Saturday crew/})).toBeVisible();
  await expect(board.getByRole('heading',{name:/Cancelled crew/})).toHaveCount(0);
  await expect(nextActive).toBeDisabled();
  const previousActive=board.getByRole('button',{name:'Previous day with an active appointment'});
  await previousActive.click();
  await expect(day).toHaveValue('2026-03-09');
  await expect(board.getByRole('heading',{name:/Monday crew/})).toBeVisible();
  await previousActive.click();
  await expect(day).toHaveValue('2026-03-08');
  await previousActive.click();
  await expect(day).toHaveValue('2026-03-07');
  await expect(previousActive).toBeDisabled();
  await expect(midnight).toBeVisible();
  await expect(draft).toHaveValue('Preserve this reviewed draft');
  await day.fill('2026-03-10');
  await expect(board.getByText('No verified loaded crew appointments overlap this day.')).toBeVisible();
  await board.getByRole('button',{name:'All loaded appointments'}).click();
  await expect(day).toHaveValue('');
  await expect(board.getByRole('heading',{name:/Unknown time crew/})).toBeVisible();
  await expect(writes).toEqual([]);
  expect(reads).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('phone manager checks exact blocked crew recovery and confirms successor after a lost response',async({page})=>{
 const origin='http://127.0.0.1:42612',tenant='crew-agenda-synthetic',base='/api/modules/permit-warranty/projects/job-a',reviewSha='a'.repeat(64);
 const milestone={id:'milestone-a',title:'Framing',version:4,status:'in_progress',data:{crew:'Framing',workArea:'North frame'}};
 const old={id:'blocked-a',title:'Framing',version:3,status:'field_blocked',data:{milestoneId:milestone.id,assigneeId:'worker-a',startsAt:'2026-03-08T13:00:00.000Z',endsAt:'2026-03-08T15:00:00.000Z',workArea:'North frame',crew:'Framing',fieldBlockedAt:'2026-03-08T14:00:00.000Z',fieldBlockCode:'materials_required',fieldBlockReason:'Material not received'},canAcknowledge:false,canChange:false,canRecover:true};
 const focus={id:old.id,version:old.version,milestoneId:milestone.id,assigneeId:'worker-a',startsAt:old.data.startsAt,endsAt:old.data.endsAt,status:old.status};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionCrewDispatch} from './src/components/industry/ConstructionCrewDispatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionCrewDispatch tenantId="${tenant}" projectId="job-a" canManage canWrite milestones={${JSON.stringify([milestone])}} focus={${JSON.stringify(focus)}}/>);`},bundle:true,write:false,outfile:'recovery.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let rows:object[]=[old],writes=0,reviewed=false;
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(u.pathname===base+'/inspection-corrections/team')return route.fulfill({json:{team:[{id:'worker-b',name:'Follow-up worker'}]}});
  if(u.pathname===base+'/crew-dispatch'&&r.method()==='GET')return route.fulfill({json:{appointments:rows}});
  if(u.pathname===base+'/crew-dispatch/preflight'){const c=r.postDataJSON();expect(c.replacing).toEqual({id:old.id,expectedVersion:3,expectedMilestoneVersion:4});reviewed=true;return route.fulfill({json:{startsAt:c.startsAt,endsAt:c.endsAt,windowStatus:'no_recorded_overlap',overlaps:[],unverifiedSources:0,limited:false,predecessorReady:true,milestone:{title:'Framing',stage:'available_for_internal_review',planning:{start:'2026-03-08',due:'2026-03-10'}},recoveryReady:true,recoverySha256:reviewSha}});}
  expect(u.pathname).toBe(base+'/crew-dispatch/'+old.id+'/recover');expect(reviewed).toBe(true);writes++;
  const c=r.postDataJSON();expect(c.reviewSha256).toBe(reviewSha);expect(c.expectedMilestoneVersion).toBe(4);
  rows=[{...old,status:'replaced',version:4,data:{...old.data,replacementId:'successor',replacementReason:c.reason}},
   {...old,id:'successor',status:'scheduled',version:1,canRecover:false,data:{...old.data,replacesId:old.id,recoveredFromBlocker:true,recoveryReviewSha256:reviewSha,reviewedMilestoneVersion:4,milestoneId:milestone.id,assigneeId:c.assigneeId,startsAt:c.startsAt,endsAt:c.endsAt,assignmentNote:c.assignmentNote}}];
  return route.fulfill({status:503,json:{error:'Response lost'}});
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Review blocker and plan follow-up',{exact:true}).click();await page.getByLabel('Assigned worker').selectOption('worker-b');
 await page.getByLabel('New local start time').fill('2026-03-09T09:00');await page.getByLabel('New local end time').fill('2026-03-09T11:00');await page.getByLabel('Manager review and remediation plan').fill('Material received and verified');
 const submit=page.getByRole('button',{name:'Assign reviewed successor'});await expect(submit).toBeDisabled();
 await page.getByRole('button',{name:'Review exact blocker recovery window'}).click();await expect(page.getByText(/Ready for internal successor assignment/)).toBeVisible();await expect(submit).toBeEnabled();await submit.click();
 await expect(page.getByText('Follow-up assigned. The original field blocker was preserved.',{exact:true})).toBeVisible();expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
