import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('inspection manager compares two internal UTC alternatives and editing clears the result', async ({page})=>{
 const origin='http://127.0.0.1:42017';
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionInspectionSchedule} from './src/components/industry/ConstructionInspectionSchedule';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionInspectionSchedule tenantId="lab-org" projectId="project-a" inspectionId="i" sourceRevision="v1" canWrite onSaved={()=>{}} onClose={()=>{}}/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-inspection-windows.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 let calls=0,moves=0,teamReads=0;
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!==origin)return r.abort();
  if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});
  if(u.pathname.endsWith('/team'))return r.fulfill({json:++teamReads===1?{team:null}:{team:[{id:'worker-syn',name:'Synthetic worker'}]}});
  if(u.pathname.endsWith('/schedule-moves')){
   if(r.request().method()!=='GET'){moves++;return r.abort();}
   return r.fulfill({json:{current:{id:'i',version:1,permitVersion:1,status:'scheduled',date:'2027-01-05',authorityRecord:null,canMove:true},history:[]}});
  }
  if(!u.pathname.endsWith('/compare'))return r.abort();
  calls++;
  expect(r.request().method()).toBe('POST');
  expect(r.request().headers()['x-tenant-id']).toBe('lab-org');
  const data=r.request().postDataJSON();
  if(data.windows[0].endsAt==='2027-01-06T09:00:00.000Z')return r.fulfill({status:400,json:{error:'Invalid worksheet window'}});
  expect(data.windows).toHaveLength(2);
  expect(data.expectedDate).toBe('2027-01-05');
  expect(data.windows).toEqual([
  {startsAt:'2027-01-06T10:00:00.000Z',endsAt:'2027-01-06T11:00:00.000Z'},
  {startsAt:'2027-01-07T11:00:00.000Z',endsAt:'2027-01-07T12:00:00.000Z'},
 ]);
  const {projectId,inspectionId}= {projectId:'project-a',inspectionId:'i'};
  const scope={projectId,inspectionId,assigneeId:data.assigneeId,inspectionVersion:1,permitVersion:1,
   authorityAttemptId:null,authorityAttemptVersion:null};
  const windows=data.windows.map((w:{startsAt:string;endsAt:string},i:number)=>({...w,status:i?'no_recorded_overlap':'overlap',crew:i?0:1,warranty:0,unknown:false}));
  const exact={scope,checkedAt:'2027-01-01T00:00:00.000Z',currentDate:'2027-01-05',authorityBookingVerified:false,holdsCreated:0,windows};
  const responses=[{...exact,scope:{...scope,assigneeId:'wrong-worker'}},{...exact,scope:{...scope,permitVersion:2}},
   {...exact,windows:[windows[1],windows[0]]},{...exact,windows:[windows[0],{...windows[1],unknown:true}]},
   {...exact,holdsCreated:1},exact];
  return r.fulfill({json:responses[calls-1]});
 });
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Internal inspection schedule and move history').click();
 await expect(page.getByRole('alert')).toContainText('The Permit team could not be verified.');
 await expect(page.getByText('Current internal date: 2027-01-05')).toBeVisible();
 await expect(page.getByRole('button',{name:'Compare windows',exact:true})).toHaveCount(0);
 expect(calls).toBe(0);expect(moves).toBe(0);
 await page.getByRole('button',{name:'Reload inspection schedule',exact:true}).click();
 await page.getByLabel('Permit worker').selectOption('worker-syn');
 await page.getByLabel('First window start').fill('2027-01-06T10:00');
 await page.getByLabel('First window end').fill('2027-01-06T09:00');
 await page.getByRole('button',{name:'Compare windows',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('First window must end after it starts');
 await expect(page.getByLabel('First window end')).toBeFocused();
 expect(calls).toBe(0);
 await page.getByRole('button',{name:'Set first window to 60 minutes',exact:true}).click();
 await expect(page.getByLabel('First window end')).toHaveValue('2027-01-06T11:00');
 await page.getByLabel('Second window start').fill('2027-01-07T11:00');
 await page.getByRole('button',{name:'Set second window to 60 minutes',exact:true}).click();
 await expect(page.getByLabel('Second window end')).toHaveValue('2027-01-07T12:00');
 const compare=page.getByRole('button',{name:'Compare windows'});
 for(let i=0;i<5;i++){
  await compare.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify this comparison for the selected worker and windows.');
  await expect(page.getByRole('status')).toHaveCount(0);
 }
 await compare.click();
 await expect(page.getByRole('status')).toContainText('Recorded overlap: 1 crew');
 await expect(page.getByRole('status')).toContainText('No overlap found');
 const handoff=page.getByRole('button',{name:'Use January 7, 2027 in move draft'});
 await expect(page.getByRole('button',{name:'Use January 6, 2027 in move draft'})).toHaveCount(0);
 const reason=page.getByLabel('Reason for moving the slot');
 const review=page.getByRole('checkbox',{name:/reviewed the existing date/});
 await page.getByRole('button',{name:'Next weekday',exact:true}).click();
 await expect(page.getByLabel('New internal inspection date')).toHaveValue('2027-01-06');
 await page.getByRole('button',{name:'One week later',exact:true}).click();
 await expect(page.getByLabel('New internal inspection date')).toHaveValue('2027-01-12');
 await page.getByRole('button',{name:'Crew availability',exact:true}).click();
 await expect(reason).toHaveValue('Crew availability');
 await reason.fill('Keep this reason in my draft.');
 await review.check();
 await page.getByRole('button',{name:'Scheduling conflict',exact:true}).click();
 await expect(reason).toHaveValue('Keep this reason in my draft.');
 await handoff.click();
 await expect(page.getByLabel('New internal inspection date')).toHaveValue('2027-01-07');
 await expect(reason).toHaveValue('Keep this reason in my draft.');
 await expect(review).not.toBeChecked();
 await expect(page.getByLabel('New internal inspection date')).toBeFocused();
 expect(moves).toBe(0);
 await page.getByLabel('Second window end').fill('2027-01-07T12:30');
 await expect(handoff).toHaveCount(0);
 await expect(page.getByText(/Checked at/)).toHaveCount(0);
 expect(calls).toBe(6);
 expect(moves).toBe(0);
});

for(const rejected of [false,true])test(`390px manager rejects another inspection receipt and ${rejected?'rechecks history after conflict':'retries the same internal move'}`,async({page})=>{
 const origin='http://127.0.0.1:42018';
 const path='/api/modules/permit-warranty/projects/project-a/inspections/inspection-a/schedule-moves';
 const date='2027-01-05',newDate='2027-01-07',reason='Move internal work to the next crew day.';
 const current={id:'inspection-a',version:4,permitVersion:3,date,status:'scheduled',authorityRecord:null,canMove:true};
 const exact={id:'move-a',sha256:'a'.repeat(64),projectId:'project-a',inspectionId:current.id,permitVersion:3,
  originalDate:date,newDate,reason,inspectionVersionBefore:4,inspectionVersionAfter:5,movedAt:'2027-01-01T13:00:00Z',
  authorityBookingRecorded:false,authorityRecord:null};
 const posts:unknown[]=[];
 let reads=0;
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionInspectionSchedule} from './src/components/industry/ConstructionInspectionSchedule';
 localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionInspectionSchedule
 tenantId="lab-org" projectId="project-a" inspectionId="inspection-a" sourceRevision="fixture" canWrite onSaved={()=>{}} onClose={()=>{}}/>);`,
 loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-inspection-move-receipt.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'});
  expect(req.headers()['x-tenant-id']).toBe('lab-org');
  if(url.pathname.endsWith('/team'))return route.fulfill({json:{team:[]}});
  if(url.pathname!==path)return route.abort();
  if(req.method()==='GET')return route.fulfill({json:{current:++reads===1?{...current,id:'inspection-b'}:reads>=3&&rejected?{...current,version:5,date:newDate}:current,history:reads>=3&&rejected?[exact]:[]}});
  expect(req.method()).toBe('POST');
  posts.push(req.postDataJSON());
  if(rejected&&posts.length===2)return route.fulfill({status:409,json:{error:'Inspection changed'}});
  return route.fulfill({json:{move:posts.length===1?{...exact,inspectionId:'inspection-b'}:posts.length===2?{...exact,authorityBookingRecorded:true}:exact}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Internal inspection schedule and move history').click();
 const move=page.getByRole('button',{name:'Move internal inspection slot'});
 await expect(page.getByRole('alert').filter({hasText:'This history does not match the selected inspection.'})).toBeVisible({timeout:3500});
 await expect(move).toHaveCount(0);
 await page.getByRole('button',{name:'Reload inspection schedule'}).click();
 await page.getByLabel('New internal inspection date').fill(newDate);
 await page.getByLabel('Reason for moving the slot').fill(reason);
 const review=page.getByRole('checkbox',{name:/reviewed the existing date/});
 await review.check();
 await page.getByLabel('Reason for moving the slot').fill('Temporary changed reason.');
 await expect(review).not.toBeChecked();
 await page.getByLabel('Reason for moving the slot').fill(reason);
 await review.check();
 const retry=page.getByRole('button',{name:'Retry same inspection move'});
 for(let attempt=0;attempt<(rejected?1:2);attempt++){
  await (attempt===0?move:retry).click();
  await expect(page.getByRole('alert').filter({hasText:'Could not verify the exact move receipt.'})).toBeVisible();
  await expect(page.getByText(/Internal slot moved/)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Next weekday',exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'Weather or site conditions',exact:true})).toBeDisabled();
  await expect(page.getByLabel('New internal inspection date')).toHaveAttribute('readonly','');
  await expect(page.getByLabel('Reason for moving the slot')).toHaveAttribute('readonly','');
  await expect(move).toBeDisabled();
  await expect(page.getByRole('region',{name:'Compare internal inspection windows'})).toHaveCount(0);
 }
 await retry.click();
 if(rejected){
  await expect(page.getByText(/The request was rejected or the schedule changed/)).toBeVisible();
  await expect(page.getByText('Current internal date: '+newDate)).toBeVisible();
  await expect(page.getByText(reason,{exact:true})).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(page.getByLabel('New internal inspection date')).toHaveValue('');
  expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);expect(reads).toBe(3);
  return;
 }
 await expect(page.getByText('Internal slot moved to '+newDate+'. No authority booking or notice was created.',{exact:true})).toBeVisible();
 expect(posts).toHaveLength(3);
 expect(posts[1]).toEqual(posts[0]);
 expect(posts[2]).toEqual(posts[0]);
 expect(reads).toBe(2);
 await expect(move).toHaveCount(0);
});
