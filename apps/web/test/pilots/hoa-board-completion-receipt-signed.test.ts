import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers} from '../../../api/src/schema.js';
import {createTestUser,createTestModule,ensureSchemaReady} from '../../../api/test/_setup.js';
import {applyPropertyCasesSchema,verifyPropertyCasesSchema} from '../../../api/src/lib/industry/property-cases-db.js';
import {applyPropertyBoardMinutesSchema} from '../../../api/src/lib/industry/property-board-minutes.js';
import {applyPropertyBoardFollowthroughSchema,verifyPropertyBoardFollowthroughSchema} from '../../../api/src/lib/industry/property-board-followthrough.js';
import {registerPropertyBoardMinutesRoutes} from '../../../api/src/routes/property-board-minutes-routes.js';
import {registerPropertyBoardFollowthroughRoutes} from '../../../api/src/routes/property-board-followthrough-routes.js';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='hoa-property-management';
const path='/modules/'+slug+'/board-followthrough';
const root='/v1'+path,browserPath='/api'+path;
test('signed phone officer and desktop independent reviewer read the exact board completion receipt after the original response is lost', {timeout:90000},async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_hoa_board_receipt_test');
 const app=Fastify({rewriteUrl:req=>req.url?.startsWith(browserPath)?'/v1'+req.url.slice(4):req.url??'/'});
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  await ensureSchemaReady();const setup=await databasePool.connect();
  try{await applyPropertyCasesSchema(setup);await verifyPropertyCasesSchema(setup);await applyPropertyBoardMinutesSchema(setup);
    await applyPropertyBoardFollowthroughSchema(setup);await verifyPropertyBoardFollowthroughSchema(setup);}finally{setup.release();}
  const [reviewer,performer,observer,foreign]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
  const tenantId=reviewer.currentTenantId,module=await createTestModule(slug);
  await db.insert(tenantUsers).values([performer,observer].map(user=>({tenantId,userId:user.id,role:'admin' as const})));
  await db.insert(tenantModules).values([tenantId,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUserModuleAccess).values([performer,observer].map(user=>({tenantId,moduleId:module.id,userId:user.id,accessLevel:'user' as const})));
  await app.register(cookie);registerPropertyBoardMinutesRoutes(app);registerPropertyBoardFollowthroughRoutes(app);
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
  const origin=await app.listen({host:'127.0.0.1',port:0});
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
  browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
  const writes:string[]=[],receiptReads:string[]=[];
  const make=async(actor:Actor,width:number,targetPath:string)=>{
   const context=await browser!.newContext({viewport:{width,height:900},serviceWorkers:'block'});
   await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:token(actor)}]);
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname.startsWith(browserPath)&&req.method()==='PUT'){
     writes.push(url.pathname);assert.equal(url.pathname,targetPath);const saved=await route.fetch({maxRetries:0});
     assert.ok([200,201].includes(saved.status()),await saved.text());return route.abort('failed');
    }
    if(url.pathname.endsWith('/completion/receipt'))receiptReads.push(url.search);
    return route.continue();
   });
   return context.newPage();
  };
  const complete=browserPath+'/'+followId+'/completion',verify=complete+'/verify';
  const phone=await make(performer,390,complete);
  await phone.goto(origin+'/pilot');
  const action=phone.getByRole('article',{name:'Synthetic gate repair'});
  await action.locator('select[name=reviewOfficer]').selectOption(reviewer.id);
  await action.getByLabel('Internal evidence reference').fill('SYNTHETIC-BOARD-42');
  await action.getByLabel('Actual work recorded').fill('Synthetic gate inspection performed and recorded.');
  await action.getByRole('checkbox').check();
  await action.getByRole('button',{name:'Record completion for review'}).click();
  const check=phone.getByRole('button',{name:'Check saved completion evidence without resubmitting'});
  await expect(check).toBeVisible();assert.equal(writes.length,1);
  await check.click();
  await expect(phone.getByRole('status').filter({hasText:'Confirmed by the original signed receipt; no write repeated.'})).toBeVisible();
  await expect(action.getByText('Completion evidence submitted; independent review pending.')).toBeVisible();
  assert.equal(writes.length,1);assert.equal(receiptReads.length,1);
  const queue=(await inject('GET',root,reviewer)).json();const digest=queue.current[0].completion.evidenceDigest;
  const endpoint=root+'/'+followId+'/completion/receipt?';
  const query=(kind:string,evidenceDigest=digest)=>new URLSearchParams({kind,sourceDigest:source.sourceDigest,evidenceDigest});
  assert.equal((await inject('GET',endpoint+query('complete'),observer)).statusCode,404);
  assert.equal((await inject('GET',endpoint+query('complete','0'.repeat(64)),performer)).statusCode,409);
  assert.equal((await inject('GET',endpoint+query('verify'),reviewer)).statusCode,409);
  assert.equal((await inject('GET',endpoint+query('complete'),foreign,undefined,foreign.currentTenantId)).statusCode,404);
  const desktop=await make(reviewer,1366,verify);
  await desktop.goto(origin+'/pilot');
  await desktop.getByRole('button',{name:'Reviews assigned to me'}).click();
  const assigned=desktop.getByRole('article',{name:'Synthetic gate repair'});
  await assigned.getByRole('checkbox').check();
  await assigned.getByRole('button',{name:'Verify internal completion evidence'}).click();
  await expect(desktop.getByRole('button',{name:'Check saved completion review without resubmitting'})).toBeVisible();
  const before=await databasePool.query("select id,status,version,data from module_workflow_items where tenant_id=$1 and item_type='private_hoa_board_action_completion_v1'",[tenantId]);
  assert.equal(before.rowCount,1);assert.equal(before.rows[0].status,'internally-reviewed');
  await desktop.getByRole('button',{name:'Check saved completion review without resubmitting'}).click();
  await expect(desktop.getByRole('status').filter({hasText:'Confirmed by the original signed receipt; no write repeated.'})).toBeVisible();
  await expect(desktop.getByText('No current completion reviews are assigned to you.')).toBeVisible();
  assert.deepEqual((await databasePool.query("select id,status,version,data from module_workflow_items where tenant_id=$1 and item_type='private_hoa_board_action_completion_v1'",[tenantId])).rows,before.rows);
  assert.deepEqual(writes,[complete,verify]);assert.equal(receiptReads.length,2);
  // Loss of the worker's current officer status blocks even an otherwise exact original receipt.
  await databasePool.query("update tenant_users set role='member' where user_id=$1 and tenant_id=$2",[performer.id,tenantId]);
  assert.equal((await inject('GET',endpoint+query('verify'),reviewer)).statusCode,409);
 }finally{await browser?.close();await app.close();await closeDatabasePool();}
});