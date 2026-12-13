import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import {registerSyntheticStoreCreditFixture,syntheticStoreCreditKind,syntheticStoreCreditPath} from './fixtures/consignment-store-credit-prototype.js';

test('signed disposable synthetic store credit has strict identity, exact replay and full reversal only',async()=>{
  await ensureSchemaReady();
  const actors:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:FastifyInstance|undefined,unregistered:FastifyInstance|undefined,moduleId:string|undefined;
  const buyer='fixture-buyer-'+randomUUID(),differentBuyer='fixture-buyer-'+randomUUID();
  try{
    const owner=await createTestUser();actors.push(owner);
    const member=await createTestUser();actors.push(member);
    const outsider=await createTestUser();actors.push(outsider);
    const module=await createTestModule('consignment');moduleId=module.id;
    await db.insert(tenantModules).values([owner,outsider].map(user=>({
      tenantId:user.currentTenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:member.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:owner.currentTenantId,userId:member.id,moduleId:module.id,accessLevel:'user'});
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    unregistered=Fastify();await unregistered.register(cookie);await registerModuleShellRoutes(unregistered);
    await unregistered.ready();
    assert.equal((await unregistered.inject({method:'POST',url:syntheticStoreCreditPath,payload:{}})).statusCode,404);
    app=Fastify();await app.register(cookie);
    registerSyntheticStoreCreditFixture(app,{syntheticOnly:true,tenantId:owner.currentTenantId,buyers:[buyer,differentBuyer]});
    await app.ready();
    const send=(method:'GET'|'POST',url:string,user=owner,data?:object,tenantId=user.currentTenantId)=>app!.inject({
      method,url,payload:data,headers:{authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      }),'x-tenant-id':tenantId},
    });
    const issue={customerKey:buyer,action:'observed_issue',cents:1201,reference:'SYNTH-PAPER-ISSUE-01',
      originalId:null,reason:'fixture_issue_evidence',verified:true};
    assert.equal((await app.inject({method:'POST',url:syntheticStoreCreditPath,payload:issue})).statusCode,401);
    assert.equal((await send('POST',syntheticStoreCreditPath,member,issue,owner.currentTenantId)).statusCode,403);
    assert.equal((await send('POST',syntheticStoreCreditPath,outsider,issue)).statusCode,404);
    assert.equal((await send('POST',syntheticStoreCreditPath,owner,{...issue,customerKey:'fixture-buyer-'+randomUUID()})).statusCode,404);
    assert.equal((await send('POST',syntheticStoreCreditPath,owner,{...issue,action:'redeem'})).statusCode,400);
    const issued=await Promise.all([send('POST',syntheticStoreCreditPath,owner,issue),send('POST',syntheticStoreCreditPath,owner,issue)]);
    assert.deepEqual(issued.map(res=>res.statusCode).sort(),[200,201],issued.map(res=>res.body).join(' '));
    const recorded=issued[0].json();
    assert.equal(issued[1].json().id,recorded.id);
    const before=(await send('GET',syntheticStoreCreditPath+'/'+buyer)).json();
    assert.equal(before.observedBalanceCents,1201);
    assert.equal(before.history.length,1);
    assert.equal(before.instrumentCreated,false);
    assert.equal(before.redemptionEnabled,false);
    const voidRequest={...issue,action:'observed_void',originalId:recorded.id,reference:'SYNTH-PAPER-VOID-01',
      reason:'fixture_clerical_reversal'};
    assert.equal((await send('POST',syntheticStoreCreditPath,owner,{...voidRequest,customerKey:differentBuyer})).statusCode,409);
    assert.equal((await send('POST',syntheticStoreCreditPath,owner,{...voidRequest,cents:1200})).statusCode,409);
    const reversed=await Promise.all([
      send('POST',syntheticStoreCreditPath,owner,voidRequest),
      send('POST',syntheticStoreCreditPath,owner,{...voidRequest,reference:'SYNTH-PAPER-VOID-02'}),
    ]);
    assert.deepEqual(reversed.map(res=>res.statusCode).sort(),[201,409],reversed.map(res=>res.body).join(' '));
    const winner=reversed.find(res=>res.statusCode===201)!.json();
    const redo=await send('POST',syntheticStoreCreditPath,owner,{...voidRequest,reference:winner.reference});
    assert.equal(redo.statusCode,200,redo.body);
    assert.equal(redo.json().id,winner.id);
    const after=(await send('GET',syntheticStoreCreditPath+'/'+buyer)).json();
    assert.equal(after.observedBalanceCents,0);
    assert.equal(after.history.length,2);
    assert.deepEqual(after.history.find((row:{id:string})=>row.id===recorded.id),{...recorded,subsequentlyVoided:true});
    assert.equal((await send('GET',syntheticStoreCreditPath+'/'+buyer,member,undefined,owner.currentTenantId)).statusCode,403);
    assert.equal((await send('GET',syntheticStoreCreditPath+'/'+buyer,outsider)).statusCode,404);
    const liveIndustryRows=await db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.moduleSlug,'consignment'),
    ));
    assert.equal(liveIndustryRows.length,0);
    const audit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.entityType,syntheticStoreCreditKind)));
    assert.equal(audit.length,2);
  }finally{
    await app?.close();await unregistered?.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantUsers).where(inArray(tenantUsers.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of actors)await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
