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
