import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone managers propose, independently approve, and retain an exact prior event outcome',async({page})=>{
  const origin='http://127.0.0.1:41961',tenant='church-event-attendance-fixture';
  const path='/api/modules/church-ops/industry-operations/free-event-attendance/event';
  const commands:unknown[]=[];
  const event={id:'event',title:'Synthetic event',date:'2026-12-05',version:3,status:'closed'};
  const seat={registrationId:'seat',registrationVersion:2,rosterId:'roster',name:'Synthetic verified adult',alreadyRecorded:false};
  seat.alreadyRecorded=true;
  const receipts=[{id:'original',registrationId:seat.registrationId,registrationVersion:seat.registrationVersion,
    rosterId:seat.rosterId,eventVersion:3,date:event.date,outcome:'no-show'}];
  let proposer=true,proposed=false,approved=false;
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
    if(url.pathname===path+'/corrections'){
      const payload=route.request().postDataJSON();commands.push(payload);
      expect(proposed).toBe(false);
      proposed=true;
      return route.fulfill({status:201,json:{proposalId:'proposal',status:'proposed'}});
    }
    if(url.pathname===path+'/corrections/proposal/review'){
      const payload=route.request().postDataJSON();commands.push(payload);
      expect(proposer).toBe(false);expect(approved).toBe(false);
      approved=true;
      return route.fulfill({json:{decisionReceiptId:'decision',status:'approved'}});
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
  proposer=false;
  await page.reload();await load();
  await page.getByRole('button',{name:'Review approval',exact:true}).click();
  await page.getByRole('region',{name:'Confirm independent attendance review'}).getByRole('button',{name:'Confirm approval',exact:true}).click();
  await expect(page.getByText('Effective outcome: attended',{exact:true})).toBeVisible();
  await expect(page.getByText(/Original: no-show/)).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Receipt decision');
  expect(commands).toEqual([{originalId:'original',eventVersion:3,expectedEffectiveId:'original',proposedOutcome:'attended',
    reason:'entry-error',observedVerified:true},{expectedVersion:1,eventVersion:3,decision:'approve',reviewed:true}]);
});
