import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { moduleWorkflowItems,tenantModules,tenantUserModuleAccess,tenantUsers,tenants,users } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';

const slug='church-ops',base='/v1/modules/'+slug+'/finance-authority-pilot';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
test('Church finance authority is isolated, independently appointed, exact and immediately revocable',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='church-finance-authority-disposable-fixture';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerChurchFinanceAuthorityPilot}=await import('../src/routes/church-finance-authority-pilot-routes.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const make=(await import('fastify')).default,app=make(),disabled=make();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),manager=await actor(),reviewer=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId,mod=fixture=await createTestModule(slug);
    await db.update(users).set({emailVerifiedAt:new Date('2026-01-01T00:00:00.000Z')})
      .where(inArray(users.id,actors.map(a=>a.id)));
    await db.insert(tenantUsers).values([manager,reviewer].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:mod.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values([owner,manager].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:mod.id,accessLevel:'manager' as const,
    })));
    const headers=(who:Actor,tenantId=tenant,asModule=false)=>({
      authorization:'Bearer '+signToken({
        userId:who.id,email:who.email,role:who.role,tokenVersion:who.tokenVersion,
        ...(asModule?{sessionType:'module' as const,tenantId,moduleId:slug}:{sessionType:'platform' as const}),
      }),'x-tenant-id':tenantId,
    });
    const cookies=(await import('@fastify/cookie')).default;
    await app.register(cookies);
    await registerChurchFinanceAuthorityPilot(app,tenant);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    await registerChurchFinanceAuthorityPilot(disabled,tenant,{PARITY_DATABASE_IS_DISPOSABLE:'0'});
    await disabled.ready();
    assert.ok(!disabled.hasRoute({method:'GET',url:base+'/reviewer-proof'}),'default-off proof route must not register');
    assert.ok(app.hasRoute({method:'GET',url:base+'/reviewer-proof'}),'run on named loopback disposable PostgreSQL with explicit flag');
    const proof=(who:Actor,tenantId=tenant,asModule=false)=>app.inject({method:'GET',url:base+'/reviewer-proof',headers:headers(who,tenantId,asModule)});
    const change=(who:Actor,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/designations',payload,headers:headers(who)});
    const inspect=(who:Actor,userId:string)=>app.inject({method:'GET',url:base+'/designations/'+userId,headers:headers(who)});
    function check(r:{statusCode:number;body:string;json:()=>any},code:number){
      assert.equal(r.statusCode,code,r.body);return r.json();
    }
    const appointment={action:'appoint',userId:reviewer.id};
    check(await change(manager,appointment),403); // module manager is not tenant authority
    check(await change(owner,{...appointment,userId:owner.id}),404);
    check(await change(owner,{...appointment,userId:outsider.id}),404);
    check(await proof(manager),404);
    check(await proof(reviewer),404);
    const appointed=await Promise.all([change(owner,appointment),change(owner,appointment)]);
    const original=check(appointed[0],200).designationId;
    assert.equal(check(appointed[1],200).designationId,original);
    check(await inspect(manager,reviewer.id),403);
    assert.deepEqual(check(await inspect(owner,reviewer.id),200),{designationId:original,state:'active'});
    const response=await proof(reviewer);
    assert.equal(response.headers['cache-control'],'no-store');
    assert.deepEqual(check(response,200),{capability:'church-finance-reviewer',scope:'synthetic-authority-only',ledgerAvailable:false});
    check(await proof(reviewer,reviewer.currentTenantId),404);
    assert.notEqual((await proof(reviewer,tenant,true)).statusCode,200);
    await db.update(tenants).set({status:'suspended'}).where(eq(tenants.id,tenant));
    assert.notEqual((await proof(reviewer)).statusCode,200);
    await db.update(tenants).set({status:'active'}).where(eq(tenants.id,tenant));
    await db.update(users).set({status:'suspended'}).where(eq(users.id,reviewer.id));
    assert.notEqual((await proof(reviewer)).statusCode,200);
    await db.update(users).set({status:'active'}).where(eq(users.id,reviewer.id));
    check(await proof(owner),404); // ability to designate never grants the reviewer view
    const general='/v1/modules/church-ops/industry-operations';
    check(await app.inject({method:'GET',url:general,headers:headers(reviewer)}),403);
    const normal=check(await app.inject({method:'GET',url:general,headers:headers(owner)}),200);
    assert.ok(!normal.records.some((item:{id:string})=>item.id===original));
    await db.update(users).set({tokenVersion:reviewer.tokenVersion+1}).where(eq(users.id,reviewer.id));
    reviewer.tokenVersion++;
    check(await proof(reviewer),404);
    assert.equal(check(await inspect(owner,reviewer.id),200).state,'stale');
    check(await change(owner,appointment),409);
    const revoke={action:'revoke',userId:reviewer.id,designationId:original};
    check(await change(owner,revoke),200);
    const renewed=check(await change(owner,appointment),200).designationId;
    assert.notEqual(renewed,original);
    check(await change(owner,revoke),409);
    check(await proof(reviewer),200);
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,reviewer.id)));
    check(await proof(reviewer),404);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:reviewer.id,role:'member'});
    check(await proof(reviewer),404); // a fresh membership never reactivates the old designation
    check(await change(owner,{...revoke,designationId:renewed}),200);
    check(await proof(reviewer),404);
    const history=await db.select({status:moduleWorkflowItems.status,itemType:moduleWorkflowItems.itemType,data:moduleWorkflowItems.data})
      .from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
        eq(moduleWorkflowItems.moduleSlug,'church-finance-authority-pilot')));
    assert.equal(history.filter(row=>row.itemType==='designated-reviewer'&&row.status==='revoked').length,2);
    const receipts=history.filter(row=>row.itemType==='reviewer-revocation').map(row=>row.data);
    assert.equal(receipts.length,2);
    assert.deepEqual(receipts.map(row=>Object.keys(row)),[['designationId'],['designationId']]);
  } finally {
    await app.close();await disabled.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length){
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
