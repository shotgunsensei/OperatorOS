import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {chromium,expect,type Download} from '@playwright/test';
import {build} from 'esbuild';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers} from '../../../api/src/schema.js';
import {createTestUser,createTestModule,ensureSchemaReady} from '../../../api/test/_setup.js';
import {applyPropertyCasesSchema,verifyPropertyCasesSchema} from '../../../api/src/lib/industry/property-cases-db.js';
import {applyPropertyJournalClosePilotSchema} from '../../../api/src/lib/industry/property-journal-close-pilot-schema.js';
import {registerPropertyJournalClosePilotRoutes} from '../../../api/src/routes/property-journal-close-pilot-routes.js';
import {journalDigest} from '../../../api/src/lib/industry/property-journal-close-pilot-core.js';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {reviewedWorksheet,reviewedWorksheetCsv} from '../../src/components/industry/property-journal-close-client.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const root='/v1/modules/hoa-property-management/industry-operations/journal-close-preview';
const browserPath='/api/modules/hoa-property-management/industry-operations/journal-close-preview';
async function downloadedText(download:Download){
 const stream=await download.createReadStream();assert.ok(stream);
 const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));
 return Buffer.concat(chunks).toString('utf8');
}

test('signed HOA reviewed draft worksheet reopens and exports exact cents only while reviewed source remains current', {timeout:90000},async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
  target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_hoa_worksheet_test');
 const app=Fastify({rewriteUrl:req=>req.url?.startsWith(browserPath+'/')?'/v1'+req.url.slice(4):req.url??'/'});
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  await ensureSchemaReady();
  const setupDb=await databasePool.connect();try{await applyPropertyCasesSchema(setupDb);await verifyPropertyCasesSchema(setupDb);await applyPropertyJournalClosePilotSchema(setupDb);}finally{setupDb.release();}
  const [preparer,reviewer,unassigned,foreign]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
  const tenantId=preparer.currentTenantId;
  const module=await createTestModule('hoa-property-management');
  const [membership,unassignedMembership]=await db.insert(tenantUsers).values([
   {tenantId,userId:reviewer.id,role:'member'},{tenantId,userId:unassigned.id,role:'member'},
  ]).returning();
  const ownerMembership=await databasePool.query<{id:string}>('select id from tenant_users where tenant_id=$1 and user_id=$2',[tenantId,preparer.id]);
  assert.equal(ownerMembership.rowCount,1);assert.ok(unassignedMembership.id);
  await db.insert(tenantModules).values([tenantId,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:false})));
  await db.insert(tenantUserModuleAccess).values([
   {tenantId,moduleId:module.id,userId:preparer.id,accessLevel:'manager'},
   {tenantId,moduleId:module.id,userId:reviewer.id,accessLevel:'manager'},
   {tenantId,moduleId:module.id,userId:unassigned.id,accessLevel:'manager'},
   {tenantId:foreign.currentTenantId,moduleId:module.id,userId:foreign.id,accessLevel:'manager'},
  ]);
  await databasePool.query('insert into hoa_journal_close_pilot.members(tenant_id,user_id,role,membership_id) values($1,$2,$3,$4),($1,$5,$6,$7)',
   [tenantId,preparer.id,'preparer',ownerMembership.rows[0].id,reviewer.id,'reviewer',membership.id]);
  await app.register(cookie);
  registerPropertyJournalClosePilotRoutes(app,{tenantId,preparerId:preparer.id,reviewerId:reviewer.id,pool:databasePool});
  const web=resolve(import.meta.dirname,'../..');
  const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:
   'import React from "react";import {createRoot} from "react-dom/client";'+
   'import {PropertyJournalClosePilot} from "./src/components/industry/PropertyJournalClosePilot";'+
   'import {setActiveTenantId} from "./src/lib/auth";'+
   'const tenantId='+JSON.stringify(tenantId)+';setActiveTenantId(tenantId);'+
   'const role=new URL(location.href).searchParams.get("role")==="reviewer"?"reviewer":"preparer";'+
   'const identity={tenantId,role,identityBinding:"synthetic-"+role};'+
   'createRoot(document.getElementById("root")!).render(<PropertyJournalClosePilot identity={identity} currentIdentity={()=>identity} initialFund="operating" initialPeriod="2026-12"/>);'
  },bundle:true,write:false,outfile:'worksheet.js',platform:'browser',format:'iife',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.css':'empty'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')]});
  const js=outputFiles.find(f=>f.path.endsWith('.js'));assert.ok(js);
  app.get('/pilot',async(_r,reply)=>reply.type('text/html').header('Cache-Control','no-store').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/worksheet.js"></script>'));
  app.get('/worksheet.js',async(_r,reply)=>reply.type('text/javascript').header('Cache-Control','no-store').send(js.text));
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const token=(actor:Actor,tenant=tenantId)=>signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,
   sessionType:'module',tenantId:tenant,moduleId:'hoa-property-management'});
  const read=(actor:Actor,fund='operating',tenant=tenantId,headerTenant=tenant)=>app.inject({method:'GET',url:root+'/'+fund+'/2026-12',
   headers:{authorization:'Bearer '+token(actor,tenant),'x-tenant-id':headerTenant}});
  const post=async(actor:Actor,command:object,fund='operating')=>{
   const reply=await app.inject({method:'POST',url:root+'/'+fund+'/2026-12',headers:{authorization:'Bearer '+token(actor),'x-tenant-id':tenantId},
    payload:{requestId:randomUUID(),confirmed:true,command}});assert.equal(reply.statusCode,200,reply.body);return reply.json().report;
  };
  const scope={tenantId,fund:'operating' as const,period:'2026-12'};
  const opening={type:'open',chartVersion:3,policyDigest:journalDigest('synthetic approved policy'),openingSourceDigest:journalDigest('synthetic approved opening'),
   accounts:[{id:'bank',kind:'asset',bank:true,openingCents:10000},{id:'capital',kind:'equity',bank:false,openingCents:-10000},
    {id:'-income',kind:'income',bank:false,openingCents:0},{id:'expense',kind:'expense',bank:false,openingCents:0}]};
  const unreviewed=await post(preparer,opening);
  assert.equal(reviewedWorksheet(unreviewed,scope),null);
  await post(reviewer,{type:'review-opening',openingDigest:unreviewed.openingDigest});
  const pending=await post(preparer,{type:'entry',sourceDigest:journalDigest('approved synthetic incoming source'),
   lines:[{accountId:'bank',side:'debit',cents:275},{accountId:'-income',side:'credit',cents:275}]});
  assert.equal(reviewedWorksheet(pending,scope),null);
  const entry=pending.entries[0];
  assert.equal(entry.reviewed,false);
  browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
  const signed=async(actor:Actor,width:number,tenant=tenantId)=>{
   const context=await browser!.newContext({viewport:{width,height:900},acceptDownloads:true,serviceWorkers:'block'});
   await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:token(actor,tenant)}]);
   return context;
  };
  const [phone,desktop,denied]=await Promise.all([signed(preparer,390),signed(reviewer,1366),signed(unassigned,390)]);
  const [page,bookPage,deniedPage]=await Promise.all([phone.newPage(),desktop.newPage(),denied.newPage()]);
  const methods:string[]=[];for(const p of [page,bookPage,deniedPage])p.on('request',req=>{if(new URL(req.url()).pathname.startsWith(browserPath))methods.push(req.method());});
  const go=async(p:typeof page,role:string)=>{await p.goto(origin+'/pilot?role='+role);await p.getByRole('button',{name:'Refresh signed period'}).click();};
  const worksheet=(p:typeof page)=>p.getByRole('region',{name:'Reviewed draft statement worksheet',exact:true});
  const downloadButton=(p:typeof page)=>worksheet(p).getByRole('button',{name:'Download reviewed draft CSV'});
  await go(page,'preparer');
  await expect(worksheet(page).getByText(/Worksheet withheld until/)).toBeVisible();
  await expect(downloadButton(page)).toHaveCount(0);
  const approved=await post(reviewer,{type:'review-entry',entryId:entry.id,entryDigest:entry.digest});
  assert.equal(approved.pendingEntries,0);
  await page.getByRole('button',{name:'Refresh signed period'}).click();
  await expect(downloadButton(page)).toBeVisible();
  await expect(worksheet(page)).toContainText('Operating · 2026-12 · chart v3');
  await expect(worksheet(page)).toContainText('current bank reconciliation: 0 / 1');
  await expect(worksheet(page).getByRole('region',{name:'Draft account bank'})).toContainText('Debit $102.75');
  await expect(worksheet(page).getByRole('region',{name:'Reviewed worksheet totals'})).toContainText('Period income $2.75');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await go(bookPage,'reviewer');await expect(downloadButton(bookPage)).toBeVisible();
  const newPending=await post(preparer,{type:'entry',sourceDigest:journalDigest('approved synthetic expense source'),
   lines:[{accountId:'expense',side:'debit',cents:125},{accountId:'bank',side:'credit',cents:125}]});
  let downloads=0;page.on('download',()=>downloads++);
  await downloadButton(page).click(); // fresh signed read detects intervening source
  await expect(page.getByText(/The source or review state changed. No download was created/)).toBeVisible();
  await expect(downloadButton(page)).toHaveCount(0);assert.equal(downloads,0);
  const expense=newPending.entries[1];
  const current=await post(reviewer,{type:'review-entry',entryId:expense.id,entryDigest:expense.digest});
  const expected=reviewedWorksheet(current,scope);assert.ok(expected);
  assert.deepEqual(expected.totals,{openingDebitCents:10000,openingCreditCents:10000,movementDebitCents:400,movementCreditCents:400,endingDebitCents:10275,endingCreditCents:10275});
  assert.equal(expected.netIncome,150);assert.equal(expected.reconciliationCurrent,0);
  const exactRead=await read(preparer);assert.equal(exactRead.statusCode,200,exactRead.body);assert.equal(exactRead.headers['cache-control'],'private, no-store');
  assert.equal(reviewedWorksheet({...current,scope:{...scope,fund:'reserve'}},scope),null);
  assert.equal(reviewedWorksheet({...current,accounts:[{...current.accounts[0],balanceCents:1},...current.accounts.slice(1)]},scope),null);
  const snapshot=async()=> (await databasePool.query('select seq,event_id,event_digest from hoa_journal_close_pilot.events where tenant_id=$1 order by seq',[tenantId])).rows;
  const before=await snapshot();
  for(const p of [page,bookPage]){
   await p.getByRole('button',{name:'Refresh signed period'}).click();await expect(downloadButton(p)).toBeVisible();
   await expect(worksheet(p).getByRole('region',{name:'Reviewed worksheet totals'})).toContainText('net income $1.50');
   const [download]=await Promise.all([p.waitForEvent('download'),downloadButton(p).click()]);
   assert.equal(download.suggestedFilename(),'hoa-reviewed-draft-operating-2026-12.csv');
   const csv=await downloadedText(download);assert.equal(csv,reviewedWorksheetCsv(expected));
   assert.ok(csv.includes('"bank","asset",10000,0,275,125,10150,0'));
   assert.ok(csv.includes(String.fromCharCode(34,39)+'-income","income",0,0,0,275,0,275'));
   assert.ok(csv.includes('10000,10000,400,400,10275,10275'));
   assert.ok(csv.includes(entry.digest)&&csv.includes(expense.sourceDigest)&&csv.includes('Reviewed draft worksheet only'));
   await expect(p.getByText(/Exact reviewed draft worksheet downloaded locally/)).toBeVisible();
  }
  // Real scope changes and wrong signed role must never retain worksheet data.
  await page.getByLabel('Fund',{exact:true}).selectOption('reserve');
  await page.getByRole('button',{name:'Refresh signed period'}).click();
  await expect(page.getByText('No period exists in this authorized pilot scope.')).toBeVisible();
  await expect(downloadButton(page)).toHaveCount(0);
  await go(deniedPage,'reviewer');
  await expect(deniedPage.getByText(/This signed period could not be verified/)).toBeVisible();
  await expect(downloadButton(deniedPage)).toHaveCount(0);
  for(const r of [await read(unassigned),await read(foreign,'operating',foreign.currentTenantId,tenantId)]){
   assert.notEqual(r.statusCode,200);assert.ok(!r.body.includes('10000'));
  }
  // Original role seat revoked; even previously reviewed desktop cannot export.
  await databasePool.query('update hoa_journal_close_pilot.members set active=false where tenant_id=$1 and user_id=$2',[tenantId,reviewer.id]);
  await downloadButton(bookPage).click();
  await expect(bookPage.getByText(/The signed worksheet could not be confirmed/)).toBeVisible();
  await expect(downloadButton(bookPage)).toHaveCount(0);
  assert.deepEqual(await snapshot(),before,'read-only browser workflow must not alter ledger events');
  assert.ok(methods.length>=8&&methods.every(method=>method==='GET'));
  assert.equal(downloads,1);
 }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
