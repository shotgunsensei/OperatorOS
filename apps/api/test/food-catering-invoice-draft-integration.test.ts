import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool} from '../src/db.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {deleteFoodRegisterTenantData} from '../src/lib/industry/food-register-lifecycle.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed accepted catering finance draft retains exact quote and target, rejects stale review, and makes no billing write',async()=>{
  await ensureSchemaReady();
  const flag='OPERATOROS_FOOD_CATERING_ACCEPTANCE_ENABLED',depositFlag='OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED';
  const old=[process.env[flag],process.env[depositFlag]];process.env[flag]='1';process.env[depositFlag]='1';
  const owner=await createTestUser(),clerk=await createTestUser(),foreign=await createTestUser(),tenant=owner.currentTenantId,slug='food-truck-ops';
  const app=Fastify(),inquiry=randomUUID(),quote=randomUUID(),root='/v1/modules/'+slug+'/register/catering';let moduleId:string|undefined;
  try{
    moduleId=(await createTestModule(slug)).id;
    await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
    await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const call=async(method:'GET'|'PUT',path:string,expected:number,body?:object,user=owner,scope=tenant)=>{
      const r=await app.inject({method,url:root+path,payload:body,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'module',tenantId:scope,moduleId:slug}),'x-tenant-id':scope}});
      assert.equal(r.statusCode,expected,r.body);assert.equal(r.headers['cache-control'],'no-store');return r.json();
    };
    const future=(hours:number)=>new Date(Math.ceil((Date.now()+hours*3600_000)/60_000)*60_000).toISOString();
    const serviceAt=future(48),prepDueAt=future(46),dueAt=future(24),base='/'+inquiry+'/quotes/'+quote;
    await call('PUT','/'+inquiry,201,{reference:'SYN-FT17',serviceAt,headcount:16});
    const approved=await call('PUT','/'+inquiry+'/approval',201,{requestId:quote,managerApproved:true,prepDueAt,lines:[
      {item:'Soup & bread',lane:'hot',quantity:12,unitCents:1250},{item:'Tea',lane:'cold',quantity:4,unitCents:375},{item:'Labels',lane:'pack',quantity:1,unitCents:0}]});
    const path=base+'/invoice-draft';
    await call('GET',path,409);await call('GET',path,403,undefined,clerk);await call('GET',path,404,undefined,foreign,foreign.currentTenantId);
    const witness=await call('PUT',base+'/witnessed-acceptance/'+randomUUID(),201,{expectedSubtotalCents:16500,expectedApprovedAt:approved.approvedAt,expectedActorId:owner.id,reference:'SYN-WITNESS',method:'phone',witnessedExactQuote:true});
    const unplanned=await call('GET',path,200);assert.equal(unplanned.depositState,'not_recorded');assert.equal(unplanned.deposit,null);assert.equal(unplanned.sourceRechecked,false);
    const plan=(revision:number,target:number,reference:string)=>({expectedRevision:revision,expectedSubtotalCents:16500,depositTargetCents:target,dueAt,reference,reviewOnly:true});
    await call('PUT',base+'/deposit-plan/'+randomUUID(),201,plan(0,5000,'SYN-TARGET-1'));
    const draft=await call('GET',path,200);assert.equal(draft.subtotalCents,16500);assert.equal(draft.acceptance.receiptId,witness.commandId);
    assert.deepEqual(draft.lines.map((x:{lineCents:number})=>x.lineCents),[15000,1500,0]);assert.equal(draft.deposit.targetCents,5000);
    for(const k of ['taxCents','feeCents','recordedReceivedCents','actualOutstandingCents','finalInvoiceCents'])assert.equal(draft[k],null);
    assert.equal(draft.disposition,'internal_finance_draft_not_issued');assert.equal(draft.sourceRechecked,false);
    const snapshot=async()=>({quote:(await db.execute(sql`SELECT to_jsonb(q) AS row FROM food_catering_quotes q WHERE tenant_id=${tenant}`)).rows,
      witness:(await db.execute(sql`SELECT to_jsonb(w) AS row FROM food_catering_witnessed_acceptances w WHERE tenant_id=${tenant}`)).rows,
      plan:(await db.execute(sql`SELECT to_jsonb(p) AS row FROM food_catering_deposit_plan p WHERE tenant_id=${tenant} ORDER BY revision`)).rows,
      orders:(await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM food_register_orders WHERE tenant_id=${tenant}`)).rows[0].n});
    const before=await snapshot();assert.deepEqual(await call('GET',path+'?reviewDigest='+draft.reviewDigest,200),{...draft,sourceRechecked:true});
    await call('GET',path+'?reviewDigest='+unplanned.reviewDigest,409);assert.deepEqual(await snapshot(),before);
    await call('PUT',base+'/deposit-plan/'+randomUUID(),201,plan(1,6000,'SYN-TARGET-2'));
    await call('GET',path+'?reviewDigest='+draft.reviewDigest,409);
    const newer=await call('GET',path,200);assert.equal(newer.deposit.revision,2);assert.equal(newer.deposit.targetCents,6000);assert.notEqual(newer.reviewDigest,draft.reviewDigest);
    const after=await snapshot();assert.deepEqual(await call('GET',path+'?reviewDigest='+newer.reviewDigest,200),{...newer,sourceRechecked:true});assert.deepEqual(await snapshot(),after);
    await db.execute(sql`UPDATE food_catering_witnessed_acceptances SET quote_fingerprint=${'0'.repeat(64)} WHERE tenant_id=${tenant} AND quote_id=${quote}::uuid`);
    await call('GET',path,409);
  }finally{await app.close();await db.transaction(tx=>deleteFoodRegisterTenantData(tx,tenant));await cleanupUser(clerk.id);await cleanupUser(foreign.id);await cleanupUser(owner.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();
    for(const [i,name] of [flag,depositFlag].entries())if(old[i]===undefined)delete process.env[name];else process.env[name]=old[i];}
});
