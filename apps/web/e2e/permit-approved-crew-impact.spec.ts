import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews one written UTC shift and stale scope hides previous impact',async({page})=>{
  const origin='https://permit-impact.invalid';
  const build=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionApprovedCrewImpact} from './src/components/industry/ConstructionApprovedCrewImpact';
    localStorage.setItem('activeTenantId','synthetic-tenant');
    createRoot(document.querySelector('main')!).render(<ConstructionApprovedCrewImpact tenantId="synthetic-tenant"
      projectId="job-a" estimateId="estimate-a" approvalId="approval-a" approvalVersion={2}/>);
  `},bundle:true,write:false,outfile:'permit-impact-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const slot={id:'visit-a',version:4,status:'scheduled',data:{startsAt:'2027-01-05T09:00:00.000Z',endsAt:'2027-01-05T10:00:00.000Z'}};
  const proposed={startsAt:'2027-01-07T09:00:00.000Z',endsAt:'2027-01-07T10:00:00.000Z'};
  let stale=false,checks=0;
  await page.route('**/*',async(gate)=>{
    const rq=gate.request(),url=new URL(rq.url());
    if(url.origin!==origin)return gate.abort();
    if(url.pathname==='/')return gate.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(rq.headers()['x-tenant-id']).toBe('synthetic-tenant');
    expect(rq.method()).toBe('GET');
    if(url.pathname.endsWith('/job-a/crew-dispatch'))return gate.fulfill({json:{appointments:[slot]}});
    if(url.pathname.endsWith('/estimate-a/cost-controls/approvals/approval-a/crew-impact')){
      expect(url.searchParams.toString()).toBe('approvalVersion=2&appointmentId=visit-a&appointmentVersion=4');
      checks++;
      if(stale)return gate.fulfill({status:409,json:{error:'The exact booked appointment changed.'}});
      return gate.fulfill({json:{approval:{id:'approval-a',version:2,deltaDays:2},appointment:{id:slot.id,version:4},
        original:slot.data,proposed,windowStatus:'recorded_overlap',predecessorReady:false,unverifiedSources:0,
        milestone:{title:'Synthetic electrical work',stage:'available_for_internal_review'},overlaps:[{
          id:'other-work',kind:'warranty_service',projectTitle:'Synthetic other job',...proposed,
        }],authorityAppointmentVerified:false,dispatched:false}});
    }
    return gate.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:build.outputFiles[0].text});
  await page.getByText('Check the written day offset on one crew appointment').click();
  await page.getByRole('button',{name:'Load current crew appointments'}).click();
  await page.getByLabel('Exact crew appointment').selectOption('visit-a');
  const action=page.getByRole('button',{name:'Review proposed crew window'});
  await action.click();
  const result=page.getByRole('region',{name:'Exact crew schedule impact'});
  await expect(result).toContainText('Recorded worker scheduling conflict.');
  await expect(result).toContainText('A configured crew prerequisite is not ready.');
  await expect(result).toContainText('Proposed only: 2027-01-07 09:00');
  await expect(result).toContainText('No appointment was moved or booked.');
  stale=true;await action.click();
  await expect(page.getByRole('alert')).toContainText('The exact booked appointment changed.');
  await expect(result).toHaveCount(0);
  expect(checks).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px explicit approved native appointment shift reads exact successor on lost response',async({page})=>{
 const origin='https://permit-impact.invalid';const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionApprovedCrewImpact} from './src/components/industry/ConstructionApprovedCrewImpact';localStorage.setItem('activeTenantId','synthetic-tenant');createRoot(document.querySelector('main')!).render(<ConstructionApprovedCrewImpact tenantId="synthetic-tenant" projectId="job-a" estimateId="estimate-a" approvalId="approval-a" approvalVersion={2} canWrite/>);`},bundle:true,write:false,outfile:'permit-apply-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const slot={id:'visit-a',version:4,status:'scheduled',data:{startsAt:'2040-01-05T09:00:00.000Z',endsAt:'2040-01-05T10:00:00.000Z'}},proposed={startsAt:'2040-01-07T09:00:00.000Z',endsAt:'2040-01-07T10:00:00.000Z'},sha='a'.repeat(64);let posts=0,receipt:Record<string,unknown>|null=null;
 await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});if(u.pathname.endsWith('/crew-dispatch'))return r.fulfill({json:{appointments:[slot]}});if(u.pathname.endsWith('/crew-impact'))return r.fulfill({json:{approval:{id:'approval-a',version:2,deltaDays:2},appointment:{id:'visit-a',version:4},original:slot.data,proposed,windowStatus:'no_recorded_overlap',predecessorReady:true,unverifiedSources:0,milestone:{title:'Electrical work',stage:'available_for_internal_review'},overlaps:[],authorityAppointmentVerified:false,dispatched:false,canApply:true,reviewSha256:sha}});
  if(u.pathname.endsWith('/crew-impact/apply')){if(r.request().method()==='POST'){posts++;const c=r.request().postDataJSON();expect(c).toMatchObject({approvalVersion:2,appointmentId:'visit-a',appointmentVersion:4,expectedReviewSha256:sha,reason:'Written approval checked against schedule.',confirmed:true});receipt={id:'receipt-a',projectId:'job-a',estimateId:'estimate-a',approvalId:'approval-a',requestId:c.requestId,reason:c.reason,reviewSha256:sha,original:{id:'visit-a',version:4},originalWindow:slot.data,proposedWindow:proposed,successorId:'next-slot',successorVersion:1,costChanged:false,authorityBooking:false};return r.abort('failed');}return r.fulfill({json:{receipt}});}return r.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Check the written day offset on one crew appointment').click();await page.getByRole('button',{name:'Load current crew appointments'}).click();await page.getByLabel('Exact crew appointment').selectOption('visit-a');await page.getByRole('button',{name:'Review proposed crew window'}).click();await page.getByLabel('Reason written approval applies',{exact:false}).fill('Written approval checked against schedule.');await page.getByLabel('I confirmed the written approval applies',{exact:false}).check();await page.getByRole('button',{name:'Apply written day offset to native appointment'}).click();await expect(page.getByText('Exact native successor appointment verified. No cost or authority booking was changed.')).toBeVisible();expect(posts).toBe(1);await expect(page.getByText('Recorded successor 2040-01-07',{exact:false})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
