import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {databasePool,db,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers} from '../../../api/src/schema.js';
import {ensureChurchGivingLedgerSchema} from '../../../api/src/lib/industry/church-giving-ledger-schema.js';
import {mountChurchGivingLedgerIfEnabled} from '../../../api/src/routes/church-giving-ledger-routes.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';

test('signed giving comparison preview, stale export rejection, exact historical download and current finance fences',{timeout:90_000},async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&process.env.CHURCH_GIVING_EVIDENCE_FIXTURE==='1'&&
  target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_church_giving_test');
 const api='/api/modules/church-ops/giving-ledger';
 const app=fastify({rewriteUrl:r=>r.url===api||r.url?.startsWith(api+'/')?'/v1'+r.url.slice(4):r.url??'/'});
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  await ensureSchemaReady();await ensureChurchGivingLedgerSchema(databasePool);
  const [admin,preparer,reviewer,ordinary]=await Promise.all(Array.from({length:4},()=>createTestUser()));
  const tenantId=admin.currentTenantId,module=await createTestModule('church-ops');
  await db.insert(tenantUsers).values([preparer,reviewer,ordinary].map(u=>({tenantId,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true});
  await db.insert(tenantUserModuleAccess).values([preparer,reviewer,ordinary].map(u=>({tenantId,userId:u.id,moduleId:module.id,accessLevel:'user' as const})));
  const web=resolve(import.meta.dirname,'../..'),require=createRequire(resolve(web,'package.json'));
  const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import ChurchGivingLedger from './src/components/industry/ChurchGivingLedger';
   const tenantId=${JSON.stringify(tenantId)};localStorage.setItem('activeTenantId',tenantId);
   createRoot(document.getElementById('root')).render(<ChurchGivingLedger tenantId={tenantId}/>);
  `},bundle:true,write:false,outfile:'giving-review-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.woff2':'dataurl','.woff':'dataurl'},
   nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const js=outputFiles.find(f=>f.path.endsWith('.js')),css=outputFiles.find(f=>f.path.endsWith('.css'));assert.ok(js);
  await app.register(cookie);
  assert.equal(await mountChurchGivingLedgerIfEnabled(app,{OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_ENABLED:'1',OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_TENANT_IDS:tenantId}),'registered');
  app.get('/',async(_req,reply)=>reply.type('text/html').header('Cache-Control','no-store').send('<!doctype html><html><head><meta name="viewport" content="width=device-width">'+(css?'<link rel="stylesheet" href="/fixture.css">':'')+'</head><body><main id="root"></main><script src="/fixture.js"></script></body></html>'));
  app.get('/fixture.js',async(_req,reply)=>reply.type('text/javascript').header('Cache-Control','no-store').send(js.text));
  if(css)app.get('/fixture.css',async(_req,reply)=>reply.type('text/css').header('Cache-Control','no-store').send(css.text));
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const platformToken=(u:typeof admin)=>signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'});
  const moduleToken=(u:typeof admin)=>signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'module',tenantId,moduleId:'church-ops'});
  const command=async(u:typeof admin,payload:Record<string,unknown>)=>{
   const id=randomUUID(),r=await app.inject({url:api+'/commands/'+id,method:'PUT',headers:{authorization:'Bearer '+platformToken(u),'x-tenant-id':tenantId},payload});
   assert.equal(r.statusCode,201,r.body);assert.equal(r.json().commandId,id);return id;
  };
  await command(admin,{kind:'fund',fundCode:'GENERAL'});await command(admin,{kind:'fund',fundCode:'MISSIONS'});
  await command(admin,{kind:'grant',targetUserId:preparer.id,role:'prepare'});
  await command(admin,{kind:'grant',targetUserId:reviewer.id,role:'review'});
  const batchId=randomUUID(),allocations=[{fundCode:'GENERAL',cashCents:2550,checkCents:2000},{fundCode:'MISSIONS',cashCents:450,checkCents:5000}];
  const draft={date:'2026-12-20',source:'manual',allocations};
  const sourceId=await command(preparer,{kind:'create',batchId,draft});
  const countId=await command(reviewer,{kind:'review',batchId,expectedVersion:1,counted:allocations});
  const depositId=await command(reviewer,{kind:'reconcile',batchId,expectedVersion:1,reviewEventId:countId,depositDate:'2026-12-21',depositCents:9999});
  browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
  const reviewerContext=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true,serviceWorkers:'block'});
  const prepContext=await browser.newContext({viewport:{width:1366,height:900},acceptDownloads:true,serviceWorkers:'block'});
  const ordinaryContext=await browser.newContext({serviceWorkers:'block'});
  for(const [ctx,user] of [[reviewerContext,reviewer],[prepContext,preparer],[ordinaryContext,ordinary]] as const){
   await ctx.addCookies([{name:SESSION_COOKIE_NAME,value:moduleToken(user),url:origin,httpOnly:true,sameSite:'Strict'}]);
   await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  }
  const phone=await reviewerContext.newPage(),pageErrors:string[]=[];phone.on('pageerror',e=>pageErrors.push(e.message));
  let downloads=0;phone.on('download',()=>downloads++);
  const writes:number[]=[];phone.on('request',r=>{if(r.url().startsWith(origin+api)&&r.method()==='PUT')writes.push(1);});
  await phone.goto(origin);
  await phone.getByRole('button',{name:'Open batch',exact:true}).click();
  await phone.getByRole('button',{name:'Review current comparison v1',exact:true}).click();
  const evidence=phone.getByRole('region',{name:'Exact aggregate comparison evidence'});
  await expect(evidence.getByText('Verified comparison · v1',{exact:true})).toBeVisible();
  await expect(evidence.getByText(/recorded variance -\$0\.01/)).toBeVisible();
  await expect(evidence.getByText(/Not bank confirmation/)).toBeVisible();
  async function download(page:typeof phone){
   const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Recheck and download comparison JSON',exact:true}).click()]);
   assert.ok(file.suggestedFilename().startsWith('giving-comparison-'+batchId+'-v'));
   const stream=await file.createReadStream();assert.ok(stream);let text='';
   for await(const chunk of stream)text+=chunk.toString('utf8');
   const body=JSON.parse(text);
   assert.equal(body.sha256,createHash('sha256').update(JSON.stringify(body.packet)).digest('hex'));
   assert.equal(body.packet.tenantId,tenantId);assert.ok(!text.includes(preparer.id)&&!text.includes(reviewer.id));return body.packet;
  }
  const first=await download(phone);assert.equal(first.source.eventId,sourceId);assert.equal(first.independentCount.eventId,countId);
  assert.equal(first.depositComparison.eventId,depositId);assert.equal(first.source.format,'manual');assert.equal(first.standing,'current-recorded');
  assert.equal(first.depositComparison.varianceCents,-1);
  await expect(phone.getByText(/Exact recorded comparison rechecked and downloaded/)).toBeVisible();
  const corrected=[allocations[0],{...allocations[1],checkCents:4999}];
  const correctionId=await command(preparer,{kind:'correct',batchId,expectedVersion:1,reason:'allocation-error',draft:{...draft,allocations:corrected}});
  // Previously reviewed current evidence is stale once a correction arrives.
  await phone.getByRole('button',{name:'Recheck and download comparison JSON',exact:true}).click();
  await expect(phone.getByRole('alert')).toContainText('The saved comparison or current version changed');
  assert.equal(downloads,1);await expect(evidence).toHaveCount(0);
  const count2=await command(reviewer,{kind:'review',batchId,expectedVersion:2,counted:corrected});
  const deposit2=await command(reviewer,{kind:'reconcile',batchId,expectedVersion:2,reviewEventId:count2,depositDate:'2026-12-21',depositCents:9999});
  await phone.getByRole('button',{name:'Refresh finance access',exact:true}).click();
  await phone.getByRole('button',{name:'Open batch',exact:true}).click();
  await phone.getByRole('button',{name:'Review current comparison v2',exact:true}).click();
  await expect(evidence.getByText(/Correction from v1.*total change -\$0\.01/)).toBeVisible();
  await expect(evidence.getByText(/recorded variance \$0\.00/)).toBeVisible();
  const current=await download(phone);assert.equal(current.source.eventId,correctionId);assert.equal(current.depositComparison.eventId,deposit2);
  assert.equal(current.correction.totalDeltaCents,-1);assert.equal(current.latestVersion,2);
  await phone.getByText('Immutable revision history (2)',{exact:true}).click();
  await phone.getByRole('button',{name:'Review historical comparison v1',exact:true}).click();
  await expect(evidence.getByText('Historical revision, superseded by v2. Not the current figures.',{exact:true})).toBeVisible();
  const historic=await download(phone);assert.equal(historic.standing,'superseded');assert.equal(historic.latestVersion,2);
  assert.deepEqual(historic.source,first.source);assert.deepEqual(historic.independentCount,first.independentCount);assert.deepEqual(historic.depositComparison,first.depositComparison);
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const desktop=await prepContext.newPage();desktop.on('pageerror',e=>pageErrors.push(e.message));
  await desktop.goto(origin);await desktop.getByRole('button',{name:'Open batch',exact:true}).click();
  await desktop.getByRole('button',{name:'Review current comparison v2',exact:true}).click();
  await expect(desktop.getByRole('region',{name:'Exact aggregate comparison evidence'})).toBeVisible();
  let desktopDownloads=0;desktop.on('download',()=>desktopDownloads++);
  await command(admin,{kind:'grant',targetUserId:preparer.id,role:'none'});
  await desktop.getByRole('button',{name:'Recheck and download comparison JSON',exact:true}).click();
  await expect(desktop.getByRole('alert')).toContainText('Your current finance access could not be verified');
  assert.equal(desktopDownloads,0);
  const q=new URLSearchParams({version:'2',latestVersion:'2',sourceEventId:correctionId,reviewEventId:count2,reconciliationEventId:deposit2});
  const denial=await ordinaryContext.request.get(origin+api+'/batches/'+batchId+'/review-evidence?'+q,{headers:{'X-Tenant-Id':tenantId}});
  assert.equal(denial.status(),403);
  assert.equal((await databasePool.query('select count(*)::int n from church_giving_events where tenant_id=$1 and batch_id=$2',[tenantId,batchId])).rows[0].n,6);
  assert.deepEqual(writes,[]);assert.deepEqual(pageErrors,[]);
 }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
