import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const invalid of [null,'decision','ledger'] as const){
test('Phone managers '+(invalid?'do not confirm a mismatched '+invalid:'propose, independently approve, and retain an exact prior event outcome'),async({page})=>{
  const origin='http://127.0.0.1:41961',tenant='church-event-attendance-fixture';
  const path='/api/modules/church-ops/industry-operations/free-event-attendance/event';
  const commands:unknown[]=[];
  const event={id:'event',title:'Synthetic event',date:'2026-12-05',version:3,status:'closed'};
  const seat={registrationId:'seat',registrationVersion:2,rosterId:'roster',name:'Synthetic verified adult',alreadyRecorded:false};
  seat.alreadyRecorded=true;
  const receipts=[{id:'original',registrationId:seat.registrationId,registrationVersion:seat.registrationVersion,
    rosterId:seat.rosterId,eventVersion:3,date:event.date,outcome:'no-show'}];
  let proposer=true,proposed=false,approved=false,sealed=false;
  const digests={pending:'b'.repeat(64),ready:'c'.repeat(64)};
  const closeoutRequests:unknown[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Attendance from './src/components/industry/ChurchFreeEventAttendance';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Attendance tenantId={${JSON.stringify(tenant)}} eventId="event" disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-free-event-attendance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path&&route.request().method()==='GET')return route.fulfill({json:{
      event,candidates:[seat],confirmedCount:1,receipts,correctionLedger:[{originalId:'original',
        effective:approved?{id:'decision',outcome:'attended',revision:1}:{id:'original',outcome:'no-show',revision:0},
        corrections:proposed?[{id:'proposal',version:1,proposedOutcome:'attended',reason:'entry-error',status:approved?'approved':'proposed',
          ownProposal:proposer,decisionReceiptId:approved?'decision':null}]:[]}]},
    });
    if(url.pathname===path+'/closeout'){
      const counts={confirmed:2,attended:approved?1:0,noShow:approved?0:1,unobserved:1,historicalUnmatched:1,
        pendingReviews:proposed&&!approved?1:0};
      const digest=approved?digests.ready:digests.pending;
      const receipt={id:'anonymous-after-action',recordedAt:'2026-12-05T15:00:00Z',eventVersion:3,counts};
      if(route.request().method()==='GET')return route.fulfill({json:{basis:{event,digest,counts},
        history:sealed?[{...receipt,current:true}]:[]}});
      const payload=route.request().postDataJSON();closeoutRequests.push(payload);
      expect(approved).toBe(true);
      expect(payload).toEqual({eventVersion:3,digest:digests.ready,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),confirmed:true});
      sealed=true;
      return route.fulfill({status:201,json:{receipt}});
    }
    if(url.pathname===path+'/corrections'){
      const payload=route.request().postDataJSON();commands.push(payload);
      expect(proposed).toBe(false);
      proposed=true;
      return route.fulfill({status:201,json:{proposalId:'proposal',status:'proposed'}});
    }
    if(url.pathname===path+'/corrections/proposal/review'){
      const payload=route.request().postDataJSON();commands.push(payload);
      expect(proposer).toBe(false);expect(approved).toBe(false);
      approved=invalid!=='ledger';
      return route.fulfill({json:{decisionReceiptId:invalid==='decision'?'other-decision':'decision',status:'approved'}});

    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing adult attendance fixture');
  async function load(){
    await page.addScriptTag({content:js!.text});
    await page.getByText('Adult attendance and no-show receipts',{exact:true}).click();
    await page.getByRole('button',{name:'Load linked confirmed seats',exact:true}).click();
  }
  await page.goto(origin);await load();
  await page.getByRole('button',{name:'Propose correction to attended',exact:true}).click();
  const form=page.getByRole('region',{name:'Propose exact attendance correction'});
  await expect(form.getByRole('button',{name:'Record correction proposal',exact:true})).toBeDisabled();
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record correction proposal',exact:true}).click();
  await expect(page.getByText('Effective outcome: no-show',{exact:true})).toBeVisible();
  await expect(page.getByText('A different manager must review this correction.',{exact:true})).toBeVisible();
  await page.getByText('Verify free-event after-action counts',{exact:true}).click();
  await page.getByRole('button',{name:'Load exact after-action counts'}).click();
  await expect(page.getByText('Review pending current corrections before sealing these counts.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Seal reviewed after-action counts'})).toHaveCount(0);
  expect(closeoutRequests).toEqual([]);
  proposer=false;
  await page.reload();await load();
  await page.getByRole('button',{name:'Review approval',exact:true}).click();
  await page.getByRole('region',{name:'Confirm independent attendance review'}).getByRole('button',{name:'Confirm approval',exact:true}).click();
  if(invalid){
    await expect(page.getByRole('alert')).toContainText('Correction decision could not be verified.');
    await expect(page.getByRole('status').filter({hasText:'Correction approved'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Confirm approval',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Review approval',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Load linked confirmed seats',exact:true})).toBeEnabled();
    expect(commands).toHaveLength(2);
    expect(closeoutRequests).toHaveLength(0);
    return;
  }
  await expect(page.getByText('Effective outcome: attended',{exact:true})).toBeVisible();
  await expect(page.getByText(/Original: no-show/)).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Receipt decision');
  expect(commands).toEqual([{originalId:'original',eventVersion:3,expectedEffectiveId:'original',proposedOutcome:'attended',
    reason:'entry-error',observedVerified:true},{expectedVersion:1,eventVersion:3,decision:'approve',reviewed:true}]);
  await page.getByText('Verify free-event after-action counts',{exact:true}).click();
  await page.getByRole('button',{name:'Load exact after-action counts'}).click();
  await expect(page.getByText('2 confirmed seats · 1 observed attended · 0 observed no-show · 1 unobserved',{exact:true})).toBeVisible();
  await expect(page.getByText('1 historical receipts not matched to these exact seats.')).toBeVisible();
  const seal=page.getByRole('button',{name:'Seal reviewed after-action counts'});
  await expect(seal).toBeDisabled();
  await page.getByRole('checkbox',{name:'I reviewed these exact anonymous counts.'}).check();
  await seal.click();
  await expect(page.getByRole('status').filter({hasText:'After-action counts saved.'})).toContainText('anonymous-after-action');
  await expect(page.getByRole('list',{name:'Retained anonymous after-action receipts'})).toContainText('Matched at last check');
  await expect(page.getByRole('list',{name:'Retained anonymous after-action receipts'})).not.toContainText(seat.name);
  expect(closeoutRequests).toHaveLength(1);
  await expect(seal).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

});
}

for(const issue of ['wrong-event','access-removed','tenant-changed-after-headers'] as const){
  test('Phone staff do not retain adult names or attendance actions after '+issue,async({page})=>{
    const origin='http://127.0.0.1:41961',tenant='church-event-scope-fixture';
    const path='/api/modules/church-ops/industry-operations/free-event-attendance/event';
    const event={id:'event',title:'Synthetic event',date:'2026-12-05',version:3,status:'closed'};
    const seat={registrationId:'seat',registrationVersion:2,rosterId:'roster',name:'Synthetic current roster adult',alreadyRecorded:false};
    const foreign={...seat,registrationId:'foreign',name:'Synthetic unrelated roster adult'};
    const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Attendance from './src/components/industry/ChurchFreeEventAttendance';
      localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<Attendance tenantId={${JSON.stringify(tenant)}} eventId="event" disabled={false}/>);
    `},bundle:true,write:false,outfile:'church-attendance-scope.js',format:'iife',platform:'browser',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
      alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
    let reads=0;
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
      expect(url.pathname).toBe(path);expect(request.method()).toBe('GET');expect(request.headers()['x-tenant-id']).toBe(tenant);
      reads++;
      if(reads===1)return route.fulfill({json:{event,candidates:[seat],confirmedCount:1,receipts:[]}});
      if(issue==='access-removed')return route.fulfill({status:403,json:{error:'Attendance access was removed.'}});
      const responseEvent=issue==='wrong-event'?{...event,id:'another-event'}:event;
      return route.fulfill({json:{event:responseEvent,candidates:[foreign],confirmedCount:1,receipts:[]}});
    });
    if(issue==='tenant-changed-after-headers'){
      await page.addInitScript(({key})=>{
        const native=window.fetch.bind(window);
        let reads=0;
        window.fetch=async (...args)=>{
          const response=await native(...args);
          if(String(args[0]).endsWith('/free-event-attendance/event')&&++reads===2){
            const json=response.json.bind(response);
            response.json=async()=>{
              const result=await json();localStorage.setItem(key,'another-organization');return result;
            };
          }
          return response;
        };
      },{key:'activeTenantId'});
    }
    await page.setViewportSize({width:390,height:844});await page.goto(origin);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText('Adult attendance and no-show receipts',{exact:true}).click();
    const read=page.getByRole('button',{name:'Load linked confirmed seats',exact:true});
    await read.click();
    await expect(page.getByText(seat.name,{exact:true})).toBeVisible();
    await read.click();
    await expect(page.getByRole('alert')).toContainText(issue==='wrong-event'?'Attendance for this exact event could not be verified':
      issue==='access-removed'?'Attendance access was removed':'Organization changed');
    await expect(page.getByText(seat.name,{exact:true})).toHaveCount(0);
    await expect(page.getByText(foreign.name,{exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:/Review (attended|no-show)/})).toHaveCount(0);
    await expect(page.getByRole('searchbox',{name:'Find linked adult'})).toHaveCount(0);
    expect(reads).toBe(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  });
}
