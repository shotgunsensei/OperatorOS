import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {eq} from 'drizzle-orm';
import {db,databasePool,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {modules,tenantModules,tenantUserModuleAccess,tenantUsers} from '../../../api/src/schema.js';
import {createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';
import {applyPropertyCasesSchema,verifyPropertyCasesSchema} from '../../../api/src/lib/industry/property-cases-db.js';
import {applyPropertyBoardMinutesSchema} from '../../../api/src/lib/industry/property-board-minutes.js';
import {applyPropertyBoardFollowthroughSchema,verifyPropertyBoardFollowthroughSchema} from '../../../api/src/lib/industry/property-board-followthrough.js';
import {registerPropertyBoardMinutesRoutes} from '../../../api/src/routes/property-board-minutes-routes.js';
import {mountPropertyBoardCloseBundleIfEnabled} from '../../../api/src/routes/property-board-close-bundle-routes.js';
import {registerPropertyBoardFollowthroughRoutes} from '../../../api/src/routes/property-board-followthrough-routes.js';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='hoa-property-management';
const path='/modules/'+slug+'/board-followthrough';
const root='/v1'+path,browserPath='/api'+path;
test('signed reviewer returns insufficient proof, officer corrects exact evidence and independent reviewer verifies current proof', {timeout:90000},async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&target.hostname==='127.0.0.1'&&target.username==='hoa_fixture'&&target.port==='55482'&&target.pathname==='/operatoros_hoa_board_return_canonical_v134_test');
 const app=Fastify({rewriteUrl:req=>req.url?.startsWith(browserPath)?'/v1'+req.url.slice(4):req.url??'/'});
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  await ensureSchemaReady();const setup=await databasePool.connect();
  try{await applyPropertyCasesSchema(setup);await verifyPropertyCasesSchema(setup);await applyPropertyBoardMinutesSchema(setup);
    await applyPropertyBoardFollowthroughSchema(setup);await verifyPropertyBoardFollowthroughSchema(setup);}finally{setup.release();}
  const [reviewer,performer,observer,foreign]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
  const tenantId=reviewer.currentTenantId;
  // Use the canonical v134 catalog row. A shadow fixture would invalidate the post-test verifier.
  const [module]=await db.select().from(modules).where(eq(modules.slug,slug)).limit(1);assert.ok(module);
  await db.insert(tenantUsers).values([performer,observer].map(user=>({tenantId,userId:user.id,role:'admin' as const})));
  await db.insert(tenantModules).values([tenantId,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUserModuleAccess).values([performer,observer].map(user=>({tenantId,moduleId:module.id,userId:user.id,accessLevel:'user' as const})));
  await app.register(cookie);registerPropertyBoardMinutesRoutes(app);registerPropertyBoardFollowthroughRoutes(app);
  assert.equal(await mountPropertyBoardCloseBundleIfEnabled(app,{OPERATOROS_HOA_BOARD_CLOSE_BUNDLE_ENABLED:'1'}),'registered');
  const web=resolve(import.meta.dirname,'../..');
  const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:
   'import React from "react";import {createRoot} from "react-dom/client";'+
   'import PropertyBoardFollowthrough from "./src/components/industry/PropertyBoardFollowthrough";'+
   'import {setActiveTenantId} from "./src/lib/auth";'+
   'const tenantId='+JSON.stringify(tenantId)+';setActiveTenantId(tenantId);'+
   'createRoot(document.getElementById("root")!).render(<PropertyBoardFollowthrough tenantId={tenantId}/>);'
  },bundle:true,write:false,outfile:'board.js',platform:'browser',format:'iife',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.css':'empty'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')]});
  const js=outputFiles.find(f=>f.path.endsWith('.js'));assert.ok(js);
  app.get('/pilot',async(_r,reply)=>reply.type('text/html').header('Cache-Control','no-store').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/board.js"></script>'));
  app.get('/board.js',async(_r,reply)=>reply.type('text/javascript').header('Cache-Control','no-store').send(js.text));
  const origin=await app.listen({host:'127.0.0.1',port:42684});
  const token=(actor:Actor,tenant=tenantId)=>signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,
    sessionType:'module',tenantId:tenant,moduleId:slug});
  const inject=(method:'GET'|'PUT',url:string,actor:Actor,payload?:object,tenant=tenantId)=>app.inject({method,url,payload,
   headers:{authorization:'Bearer '+token(actor,tenant),'x-tenant-id':tenant}});
  const put=async(url:string,actor:Actor,payload:object)=>{
    const r=await inject('PUT',url,actor,payload);assert.ok([200,201].includes(r.statusCode),r.body);return r.json();
  };
  const meetingId=randomUUID(),itemId=randomUUID(),followId=randomUUID(),minutes='/v1/modules/'+slug+'/board-minutes/'+meetingId;
  const draft=await put(minutes+'/drafts/'+randomUUID(),reviewer,{meetingOn:'2026-11-16',title:'Synthetic signed board',expectedRevision:null,correctionReason:null,
   items:[{id:itemId,topic:'Synthetic gate repair',minutes:'Internal synthetic discussion.',decision:'recorded',
    action:{ownerId:reviewer.id,description:'Inspect the synthetic gate.',dueOn:'2026-12-05'}}]});
  await put(minutes+'/revisions/1/sign',performer,{digest:draft.digest,historicalRecordConfirmed:true});
  const source=(await inject('GET',root,reviewer)).json().current[0];
  await put(root+'/'+followId,reviewer,{meetingId,itemId,revision:1,sourceDigest:source.sourceDigest,officerId:performer.id,dueOn:'2026-12-08',directive:'Perform synthetic gate inspection.'});
  await put(root+'/'+followId+'/acknowledge',performer,{sourceDigest:source.sourceDigest,notes:'Officer acknowledged synthetic work.'});

  const initial={sourceDigest:source.sourceDigest,acknowledgmentDigest:(await inject('GET',root,performer)).json().current[0].completion.acknowledgmentDigest,
   reviewerId:reviewer.id,evidenceReference:'SYNTHETIC-BOARD-42',completionSummary:'Synthetic gate inspection performed and recorded.',workPerformedConfirmed:true};
  const complete=root+'/'+followId+'/completion',returns=complete+'/return',verify=complete+'/verify';
  const submitted=await put(complete,performer,initial);
  const reason='Missing the fictional second inspection reference.';
  const originalReturn={sourceDigest:source.sourceDigest,evidenceDigest:submitted.evidenceDigest,reason,evidenceReturnConfirmed:true};
  assert.equal((await inject('PUT',returns,performer,originalReturn)).statusCode,404);
  assert.equal((await inject('PUT',returns,observer,originalReturn)).statusCode,404);
  assert.equal((await inject('PUT',returns,foreign,originalReturn,foreign.currentTenantId)).statusCode,404);

  const red=await inject('PUT',returns,reviewer,originalReturn);
  assert.equal(red.statusCode,201,red.body);
  const returned=red.json();
  assert.equal(returned.status,'returned');
  assert.equal((await inject('PUT',returns,reviewer,{...originalReturn,evidenceDigest:'0'.repeat(64)})).statusCode,409);
  assert.match(returned.returnDigest,/^[a-f0-9]{64}$/);
  assert.equal((await inject('PUT',returns,reviewer,originalReturn)).statusCode,200);
  assert.deepEqual((await inject('PUT',returns,reviewer,originalReturn)).json(),returned);
  assert.equal((await inject('PUT',returns,reviewer,{...originalReturn,reason:'Different correction reason.'})).statusCode,409);
  assert.equal((await inject('PUT',verify,reviewer,{sourceDigest:source.sourceDigest,evidenceDigest:submitted.evidenceDigest,evidenceReviewedConfirmed:true})).statusCode,409);
  const audit=await inject('GET','/v1/modules/'+slug+'/board-close-bundle/'+meetingId+'/revisions/1?digest='+draft.digest,reviewer);
  assert.equal(audit.statusCode,200,audit.body);assert.equal(audit.json().items[0].followthrough,'acknowledged-not-verified-complete');assert.ok(!audit.body.includes(reason));
  const receiptPath=(kind:string,evidenceDigest:string,returnDigest?:string)=>complete+'/receipt?'+new URLSearchParams({kind,sourceDigest:source.sourceDigest,evidenceDigest,...(returnDigest?{returnDigest}:{})});
  const savedReturn=await inject('GET',receiptPath('return',submitted.evidenceDigest,returned.returnDigest),reviewer);
  assert.equal(savedReturn.statusCode,200,savedReturn.body);assert.ok(!savedReturn.body.includes(reason));
  assert.equal((await inject('GET',receiptPath('return',submitted.evidenceDigest,returned.returnDigest),observer)).statusCode,404);
  assert.equal((await inject('GET',receiptPath('return',submitted.evidenceDigest,'0'.repeat(64)),reviewer)).statusCode,409);
  const visible=(await inject('GET',root,performer)).json().current[0];
  assert.equal(visible.completion.status,'returned');assert.equal(visible.completion.canSubmit,true);assert.equal(visible.completion.returnReason,reason);
  assert.equal(visible.completion.returnDigest,returned.returnDigest);
  const hidden=(await inject('GET',root,observer));assert.ok(!hidden.body.includes(reason));assert.ok(!hidden.body.includes(initial.evidenceReference));
  assert.equal((await inject('GET',root+'/my-completion-reviews',reviewer)).json().current.length,0);
  const correction={...initial,evidenceReference:'SYNTHETIC-BOARD-43',completionSummary:'Both fictional inspections recorded.',supersedesReturnDigest:returned.returnDigest};
  assert.equal((await inject('PUT',complete,performer,{...correction,supersedesReturnDigest:'1'.repeat(64)})).statusCode,409);
  assert.equal((await inject('PUT',complete,performer,{...correction,reviewerId:observer.id})).statusCode,409);
  assert.equal((await inject('PUT',complete,reviewer,correction)).statusCode,404);
  assert.equal((await inject('PUT',complete,performer,{...initial,supersedesReturnDigest:returned.returnDigest})).statusCode,409);
  await databasePool.query("update tenant_users set role='member' where user_id=$1 and tenant_id=$2",[performer.id,tenantId]);
  assert.equal((await inject('PUT',complete,performer,correction)).statusCode,403);
  await databasePool.query("update tenant_users set role='admin' where user_id=$1 and tenant_id=$2",[performer.id,tenantId]);
  const corrected=await put(complete,performer,correction);assert.equal(corrected.status,'submitted');assert.notEqual(corrected.evidenceDigest,submitted.evidenceDigest);
  assert.deepEqual(await put(complete,performer,correction),corrected);
  assert.equal((await inject('GET',receiptPath('return',submitted.evidenceDigest,returned.returnDigest),reviewer)).statusCode,409);
  assert.equal((await inject('PUT',verify,reviewer,{sourceDigest:source.sourceDigest,evidenceDigest:submitted.evidenceDigest,evidenceReviewedConfirmed:true})).statusCode,409);
  const correctedAudit=await inject('GET','/v1/modules/'+slug+'/board-close-bundle/'+meetingId+'/revisions/1?digest='+draft.digest,reviewer);
  assert.equal(correctedAudit.statusCode,200,correctedAudit.body);assert.equal(correctedAudit.json().items[0].followthrough,'internal-completion-review-pending');assert.ok(!correctedAudit.body.includes(reason));
  browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
  const writes:string[]=[],reads:string[]=[];
  const make=async(actor:Actor,width:number,actionPath:string)=>{
   const context=await browser!.newContext({viewport:{width,height:900},serviceWorkers:'block'});
   await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:token(actor)}]);
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname.startsWith(browserPath)&&req.method()==='PUT'){
     writes.push(url.pathname);assert.equal(url.pathname,actionPath);
     const saved=await route.fetch({maxRetries:0});assert.ok([200,201].includes(saved.status()),await saved.text());return route.abort('failed');
    }
    if(url.pathname.endsWith('/completion/receipt'))reads.push(url.search);
    return route.continue();
   });
   return context.newPage();
  };
  const browserComplete=browserPath+'/'+followId+'/completion';
  const desktop=await make(reviewer,1366,browserComplete+'/return');
  await desktop.goto(origin+'/pilot');
  await desktop.getByRole('button',{name:'Reviews assigned to me'}).click();
  const action=desktop.getByRole('article',{name:'Synthetic gate repair'});
  await action.getByText('Return insufficient evidence',{exact:true}).click();
  await action.getByLabel('Correction reason',{exact:true}).fill('One more fictional witness reference is required.');
  await action.getByLabel('I am returning the exact evidence for correction.').check();
  await action.getByRole('button',{name:'Return evidence for correction',exact:true}).click();
  await desktop.getByRole('button',{name:'Check saved evidence return without resubmitting'}).click();
  await expect(desktop.getByText('No current completion reviews are assigned to you.')).toBeVisible();
  assert.equal(writes.length,1);assert.equal(reads.length,1);
  const phone=await make(performer,390,browserComplete);
  await phone.goto(origin+'/pilot');
  const assigned=phone.getByRole('article',{name:'Synthetic gate repair'});
  await expect(assigned.getByText('Completion evidence returned; correction required.')).toBeVisible();
  await expect(assigned.getByText('One more fictional witness reference is required.',{exact:false})).toBeVisible();
  await assigned.getByLabel('Internal evidence reference').fill('SYNTHETIC-BOARD-44');
  await assigned.getByLabel('Actual work recorded').fill('All three fictional witness references are now recorded.');
  await assigned.getByLabel('I performed the signed follow-through and recorded the evidence above.').check();
  await assigned.getByRole('button',{name:'Submit corrected completion for review'}).click();
  await phone.getByRole('button',{name:'Check saved completion evidence without resubmitting'}).click();
  await expect(assigned.getByText('Completion evidence submitted; independent review pending.')).toBeVisible();
  assert.deepEqual(writes,[browserComplete+'/return',browserComplete]);assert.equal(reads.length,2);
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  const before=await databasePool.query("select status,version,data from module_workflow_items where tenant_id=$1 and item_type='private_hoa_board_action_completion_v1'",[tenantId]);
  assert.equal(before.rowCount,1);assert.equal(before.rows[0].status,'submitted');
  assert.equal(before.rows[0].data.previousReturns.length,2);
  assert.equal(before.rows[0].data.previousReturns[0].completionSummary,initial.completionSummary);
  assert.equal(before.rows[0].data.previousReturns[0].evidenceDigest,submitted.evidenceDigest);
  assert.equal(before.rows[0].data.previousReturns[0].returnReason,reason);
  assert.equal(before.rows[0].data.previousReturns[1].evidenceDigest,corrected.evidenceDigest);
  const finalDigest=before.rows[0].data.evidenceDigest;
  const final=await put(verify,reviewer,{sourceDigest:source.sourceDigest,evidenceDigest:finalDigest,evidenceReviewedConfirmed:true});
  assert.equal(final.status,'internally-reviewed');
  const verified=(await databasePool.query("select data from module_workflow_items where tenant_id=$1 and item_type='private_hoa_board_action_completion_v1'",[tenantId])).rows[0].data;
  assert.deepEqual(verified.previousReturns,before.rows[0].data.previousReturns);
  assert.equal((await inject('GET',receiptPath('verify',finalDigest),reviewer)).statusCode,200);
  assert.equal((await inject('PUT',returns,reviewer,{...originalReturn,evidenceDigest:finalDigest})).statusCode,409);
  const nextMinutes=await put(minutes+'/drafts/'+randomUUID(),reviewer,{meetingOn:'2026-11-16',title:'Synthetic signed board',expectedRevision:1,correctionReason:'Correct a fictional signed due date.',
   items:[{id:itemId,topic:'Synthetic gate repair',minutes:'Internal synthetic discussion.',decision:'recorded',action:{ownerId:reviewer.id,description:'Inspect the synthetic gate.',dueOn:'2026-12-07'}}]});
  await put(minutes+'/revisions/2/sign',performer,{digest:nextMinutes.digest,historicalRecordConfirmed:true});
  assert.equal((await inject('GET',receiptPath('verify',finalDigest),reviewer)).statusCode,409);
  assert.equal((await inject('PUT',returns,reviewer,{...originalReturn,evidenceDigest:finalDigest})).statusCode,409);
  const current=(await inject('GET',root,reviewer)).json();assert.equal(current.current[0].revision,2);assert.equal(current.current[0].followthrough,null);
  assert.ok(!JSON.stringify(current.superseded).includes(reason));
 }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
