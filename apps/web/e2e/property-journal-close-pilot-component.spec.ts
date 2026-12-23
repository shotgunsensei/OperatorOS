import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {journalDigest,journalReport,normalizeCommand,replayJournal,type Event,type Scope} from '../../api/src/lib/industry/property-journal-close-pilot-core.js';

// Browser component acceptance uses the actual event reducer and actual cockpit;
 // it does not claim PostgreSQL or real signed production session acceptance.
test('phone preparer and desktop reviewer open, independently approve, reconcile and seal one exact journal preview after lost response',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41994';
 const tenant='00000000-0000-4000-8000-000000000001';
 const scope:Scope={tenantId:tenant,fund:'operating',period:'2026-12'};
 const prefix='/api/modules/hoa-property-management/industry-operations/journal-close-preview/operating/2026-12';
 const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {PropertyJournalClosePilot} from './src/components/industry/PropertyJournalClosePilot';
  import {setActiveTenantId} from './src/lib/auth';
  const role=new URL(location.href).searchParams.get('role')==='reviewer'?'reviewer':'preparer';
  setActiveTenantId(${JSON.stringify(tenant)});
  const identity={tenantId:${JSON.stringify(tenant)},identityBinding:'synthetic-'+role,role};
  createRoot(document.getElementById('root')!).render(<PropertyJournalClosePilot identity={identity} currentIdentity={()=>identity} initialFund="operating" initialPeriod="2026-12"/>);
 `},bundle:true,write:false,outfile:'hoa-close-cockpit.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let role:Event['role']='preparer',events:Event[]=[],lost=false;
 const receipts=new Map<string,{id:string;sequence:number;digest:string;commandDigest:string;role:Event['role']}>();
 const writes:string[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  if(!url.pathname.startsWith(prefix))return route.abort();
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  const state=replayJournal(scope,events),view=()=>state?journalReport(scope,state):null;
  if(req.method()==='GET'){
   if(url.pathname===prefix)return route.fulfill({json:{role,report:view()}});
   const receipt=receipts.get(url.pathname.split('/').at(-1)!);
   if(!receipt||receipt.role!==role)return route.fulfill({status:404,json:{error:'Exact journal preview is unavailable or changed.'}});
   const {role:_role,...read}=receipt;return route.fulfill({json:{receipt:read,report:view()}});
  }
  if(req.method()!=='POST'||url.pathname!==prefix)throw Error('Unexpected synthetic request');
  const input=req.postDataJSON();expect(input.confirmed).toBe(true);writes.push(input.command.type);
  const command=normalizeCommand(input.command,state?.opening.accounts);if(!command)throw Error('Invalid synthetic command');
  const event:Event={id:input.requestId,actorId:role==='preparer'?'prep':'reviewer',role,command};
  const next=replayJournal(scope,[...events,event]);
  if(!next)return route.fulfill({status:404,json:{error:'Exact journal preview is unavailable or changed.'}});
  expect(receipts.has(event.id)).toBe(false);
  const previous=receipts.get(events.at(-1)?.id??'')?.digest??null;
  events=[...events,event];
  const receipt={id:event.id,sequence:events.length,digest:journalDigest([scope,events.length,previous,event]),commandDigest:journalDigest(command)};
  receipts.set(event.id,{...receipt,role});
  if(command.type==='open'&&!lost){lost=true;return route.abort();}
  return route.fulfill({json:{receipt,report:journalReport(scope,next)}});
 });
 async function enter(next:Event['role'],width:number){
  role=next;await page.setViewportSize({width,height:900});await page.goto(origin+'/?role='+next);
  await page.addScriptTag({content:built.outputFiles[0].text});await page.getByRole('button',{name:'Refresh signed period'}).click();
 }
 async function action(form:ReturnType<typeof page.locator>,name:string){
  await form.getByRole('checkbox',{name:/I reviewed the original evidence/}).check();
  await form.getByRole('button',{name,exact:true}).click();
 }
 await enter('preparer',390);
 // Forms have no implicit ARIA landmark unless named; use exact containing form.
 const open=page.locator('form').filter({has:page.getByRole('button',{name:'Save exact opening for review'})});
 await open.getByLabel('Approved accounting policy SHA-256').fill('a'.repeat(64));
 await open.getByLabel('Approved opening evidence SHA-256').fill('b'.repeat(64));
 const first=open.getByRole('group',{name:'Account 1'}),second=open.getByRole('group',{name:'Account 2'});
 await first.getByLabel('Account code').fill('bank');await first.getByLabel('Opening amount (USD)').fill('100.00');await first.getByLabel('Reconcile as bank account').check();
 await second.getByLabel('Account code').fill('equity');await second.getByLabel('Opening amount (USD)').fill('-100.00');
 await action(open,'Save exact opening for review');
 await expect(page.getByText('Original request requires confirmation',{exact:true})).toBeVisible();
 await expect(page.getByText('Could not confirm the exact result.',{exact:false})).toBeVisible();
 expect(events.length).toBe(1);
 const marker=await page.evaluate(()=>Object.values(sessionStorage).find(x=>x.includes('commandDigest'))??'');
 expect(marker).not.toContain('accounts');expect(marker).not.toContain('a'.repeat(64));
 await enter('preparer',390);await expect(page.getByRole('button',{name:'Check original request receipt'})).toBeVisible();
 await page.getByRole('button',{name:'Check original request receipt'}).click();
 await expect(page.getByText('Exact immutable request receipt verified.',{exact:false})).toBeVisible();expect(writes).toEqual(['open']);
 await enter('reviewer',1280);
 await action(page.locator('form').filter({has:page.getByRole('button',{name:'Approve exact opening evidence'})}),'Approve exact opening evidence');
 await expect(page.getByText('Independently reviewed',{exact:true})).toBeVisible();
 await enter('preparer',390);
 await page.getByText('New balanced journal entry',{exact:true}).click();
 const entry=page.locator('form').filter({has:page.getByRole('button',{name:'Save balanced entry for review'})});
 await entry.getByLabel('Original transaction evidence SHA-256').fill('c'.repeat(64));
 await entry.getByLabel('Line 1 account').selectOption('bank');await entry.getByLabel('Line 2 account').selectOption('equity');
 await entry.getByLabel('Amount (USD)',{exact:true}).nth(0).fill('25.00');await entry.getByLabel('Amount (USD)',{exact:true}).nth(1).fill('25.00');
 await action(entry,'Save balanced entry for review');
 await expect(page.getByText('Pending independent review',{exact:true})).toBeVisible();
 await enter('reviewer',1280);
 await action(page.locator('form').filter({has:page.getByRole('button',{name:'Review this exact entry'})}),'Review this exact entry');
 await expect(page.getByText('Approved / pending entries').locator('..')).toContainText('1 / 0');
 await enter('preparer',390);
 await page.getByText('Record statement reconciliation',{exact:true}).click();
 const reconcile=page.locator('form').filter({has:page.getByRole('button',{name:'Record exact statement reconciliation'})});
 await reconcile.getByLabel('Bank account').selectOption('bank');await reconcile.getByLabel('Statement ending (USD)').fill('125.00');
 await reconcile.getByLabel('Verified statement SHA-256').fill('d'.repeat(64));
 await action(reconcile,'Record exact statement reconciliation');
 await expect(page.getByText('Current and balanced',{exact:true})).toBeVisible();
 await action(page.locator('form').filter({has:page.getByRole('button',{name:'Prepare exact close for independent review'})}),'Prepare exact close for independent review');
 await expect(page.getByText('Previous close proposal:',{exact:false})).toContainText('matches the current snapshot');
 await enter('reviewer',1280);
 await action(page.locator('form').filter({has:page.getByRole('button',{name:'Independently seal this exact month'})}),'Independently seal this exact month');
 await expect(page.getByText('Sealed preview',{exact:true})).toBeVisible();
 await enter('preparer',390);await expect(page.getByText('Sealed preview',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Save balanced entry for review'})).toHaveCount(0);
 expect(writes).toEqual(['open','review-opening','entry','review-entry','reconcile','prepare-close','review-close']);
 expect(events.length).toBe(7);
});
