import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {manageUnexposedConsignorBinding,readUnexposedConsignmentStaffFence,readUnexposedConsignorSelfStock,
  readUnexposedConsignorReleasedStatement,type TrustedConsignorStatementRelease,type TrustedConsignorSubject,type TrustedConsignorSubjectReader} from '../src/lib/industry/consignment-external-binding-foundation.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const fixture='/__fixture/consignment-external-binding';
test('unmounted binding requires signed local manager, injected exact flagged subject, and one atomic versioned grant',async()=>{
  await ensureSchemaReady();
  const users:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:FastifyInstance|undefined,moduleId:string|undefined;
  try{
    const owner=await createTestUser();users.push(owner);
    const staff=await createTestUser();users.push(staff);
    const external=await createTestUser();users.push(external);
    const secondExternal=await createTestUser();users.push(secondExternal);
    const unverified=await createTestUser();users.push(unverified);
    const tenantId=owner.currentTenantId;
    const module=await createTestModule('consignment');moduleId=module.id;
    await db.insert(tenantModules).values([owner,secondExternal].map(user=>({
      tenantId:user.currentTenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({tenantId,userId:staff.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId,userId:staff.id,moduleId:module.id,accessLevel:'user'});

    const facts=new Map<string,TrustedConsignorSubject>();
    for(const user of [external,secondExternal,staff,owner])facts.set(user.id,{
      tenantId,userId:user.id,kind:'consignment_external',active:true,sourceVersion:2,
    });
    // Synthetic trusted server adapter only. The management body cannot
    // set or substitute this account classification or issue a login.
    const read:TrustedConsignorSubjectReader=async(_tx,target)=>facts.get(target.userId)??null;
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {authenticate,signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    app.post(fixture+'/:tenantId',{preHandler:authenticate},async(request,reply)=>{
      const actorId=(request as unknown as {user:{id:string}}).user.id;
      const {tenantId:target} = request.params as {tenantId:string};
      const result=await manageUnexposedConsignorBinding({tenantId:target,actorId},request.body,read);
      return result.ok?reply.code(result.replay?200:201).send(result.binding):reply.code(result.status).send({error:result.error});
    });
    app.get(fixture+'/:tenantId/fence',{preHandler:authenticate},async request=>{
      const userId=(request as unknown as {user:{id:string}}).user.id;
      const {tenantId:target}=request.params as {tenantId:string};
      return {decision:await readUnexposedConsignmentStaffFence({tenantId:target,userId},read)};
    });
    // Fixture-only route; verified signed-in user supplies the principal.
    app.get(fixture+'/:tenantId/self-stock',{preHandler:authenticate},async(request,reply)=>{
      const userId=(request as unknown as {user:{id:string}}).user.id;
      const {tenantId:target}=request.params as {tenantId:string};
      if(Object.keys((request.query??{}) as object).length>0)return reply.code(404).send({error:'Consignor stock summary unavailable.'});
      const result=await readUnexposedConsignorSelfStock({tenantId:target,userId},read);
      reply.header('cache-control','private, no-store');
      return result.ok?reply.send(result.summary):reply.code(result.status).send({error:result.error});
    });
    const releases=new Map<string,TrustedConsignorStatementRelease>();
    app.get(fixture+'/:tenantId/self-statement/:statementId',{preHandler:authenticate},async(request,reply)=>{
      const userId=(request as unknown as {user:{id:string}}).user.id;
      const {tenantId:target,statementId}=request.params as {tenantId:string;statementId:string};
      reply.header('cache-control','private, no-store');
      if(Object.keys((request.query??{}) as object).length)return reply.code(404).send({});
      const result=await readUnexposedConsignorReleasedStatement({tenantId:target,userId},statementId,read,
        async(_tx,key)=>releases.get(key.statementId)??null);
      return result.ok?reply.send(result.statement):reply.code(result.status).send({});
    });
    await app.ready();
    const industry='/v1/modules/consignment/industry-operations';
    const inject=(who:typeof owner,method:'GET'|'POST',url:string,payload?:object,target=tenantId)=>app!.inject({
      method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:who.id,email:who.email,role:who.role,tokenVersion:who.tokenVersion,sessionType:'platform',
      })},
    });
    const consignor=async(reference:string,target=tenantId,manager=owner)=>{
      const result=await inject(manager,'POST',industry,{kind:'consignor',title:'Consignment signed fixture',data:{reference}},target);
      assert.equal(result.statusCode,201,result.body);return result.json().id as string;
    };
    const one=await consignor('CONS-BIND-ONE'),two=await consignor('CONS-BIND-TWO');
    const foreign=await consignor('FOREIGN-BIND',secondExternal.currentTenantId,secondExternal);
    const activate=(userId:string,party:string,reference:string)=>({action:'activate',userId,consignorId:party,
      bindingId:null,expectedVersion:0,reference,reviewed:true});
    const issue=activate(external.id,one,'SYNTH-BIND-001');
    const call=(command:object,who=owner,target=tenantId)=>inject(who,'POST',fixture+'/'+target,command);
    assert.equal((await app.inject({method:'POST',url:fixture+'/'+tenantId,payload:issue})).statusCode,401);
    assert.equal((await call(issue,staff)).statusCode,403);
    assert.equal((await call(issue,external)).statusCode,403);
    assert.equal((await call(issue,secondExternal,secondExternal.currentTenantId)).statusCode,404);
    assert.equal((await call(activate(owner.id,one,'SYNTH-OWNER-001'))).statusCode,409);
    assert.equal((await call(activate(staff.id,one,'SYNTH-STAFF-001'))).statusCode,409);
    assert.equal((await call({...issue,consignorId:foreign})).statusCode,404);
    assert.equal((await call({...issue,external:true})).statusCode,400);
    assert.equal((await call(activate(unverified.id,one,'SYNTH-NO-AUTHORITY'))).statusCode,409);
    const duplicate=await Promise.all([call(issue),call(issue)]);
    assert.deepEqual(duplicate.map(result=>result.statusCode).sort(),[200,201],duplicate.map(result=>result.body).join(' '));
    const state=duplicate[0].json();
    assert.equal(duplicate[1].json().id,state.id);
    assert.equal(state.version,1);
    assert.equal((await call(activate(external.id,two,'SYNTH-SUBJECT-DUPLICATE'))).statusCode,409);
    assert.equal((await call(activate(secondExternal.id,one,'SYNTH-CONSIGNOR-DUPLICATE'))).statusCode,409);
    const managementUnexposed=await inject(owner,'POST',industry+'/private-consignor/bindings',issue);
    assert.equal(managementUnexposed.statusCode,404,managementUnexposed.body);
    assert.equal((await inject(external,'GET',industry)).statusCode,404);

    const self=(who:typeof owner,target=tenantId,suffix='')=>inject(who,'GET',fixture+'/'+target+'/self-stock'+suffix,undefined,target);
    const add=(party:string,t:string,status:string)=>({tenantId:t,createdByUserId:owner.id,
      moduleSlug:'consignment',itemType:'industry_v1:stock_item',status,title:'Do not disclose',
      data:{consignorId:party,sku:'PRIVATE-SKU',saleCents:95000}});
    await db.insert(moduleWorkflowItems).values([add(one,tenantId,'on_floor'),add(one,tenantId,'settled'),
      add(two,tenantId,'withdrawn'),add(foreign,secondExternal.currentTenantId,'returned'),
      {...add(one,tenantId,'held'),deletedAt:new Date()}]);
    const clean=await self(external);
    assert.equal(clean.statusCode,200,clean.body);
    assert.equal(clean.headers['cache-control'],'private, no-store');
    assert.deepEqual(clean.json(),{received:0,inStore:1,saleRecorded:1,awaitingPickup:0,
      returned:0,closedCustody:0,unclassified:0,total:2});
    assert.equal((await self(external,tenantId,'?consignorId='+two)).statusCode,404);
    assert.equal((await self(external,tenantId,'/'+one)).statusCode,404);
    assert.equal((await self(external,secondExternal.currentTenantId)).statusCode,404);
    assert.equal((await self(staff)).statusCode,404);
    assert.equal((await self(unverified)).statusCode,404);
    assert.equal((await app.inject({method:'GET',url:fixture+'/'+tenantId+'/self-stock'})).statusCode,401);
    const exact=facts.get(external.id)!;
    facts.set(external.id,{...exact,sourceVersion:3});
    assert.equal((await self(external)).statusCode,404);
    facts.set(external.id,exact);

    const statementId=randomUUID(),copiedId=randomUUID(),digest='a'.repeat(64);
    await db.insert(moduleWorkflowItems).values([[statementId,one],[copiedId,two]].map(([id,consignorId])=>({
      id,tenantId,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:period_statement',status:'closed',
      title:'Private source fixture',data:{consignorId,sourceDigest:digest,month:'2025-11',periodStart:'2025-11-01',
        periodThrough:'2025-11-30',openingCents:0,salePayableCents:1321,recordedPaidCents:0,recordedReturnCents:0,
        adjustmentCents:0,closingCents:1321,consignorTitle:'Never show me',notes:'Private'},
    })));
    releases.set(statementId,{tenantId,userId:external.id,consignorId:one,statementId,digest,version:1,active:true});
    releases.set(copiedId,{tenantId,userId:external.id,consignorId:two,statementId:copiedId,digest,version:1,active:true});
    const selfStatement=(who:typeof owner,ref=statementId,target=tenantId)=>inject(who,'GET',fixture+'/'+target+'/self-statement/'+ref,undefined,target);
    const exactRead=await selfStatement(external);
    assert.equal(exactRead.statusCode,200,exactRead.body);
    assert.equal(exactRead.headers['cache-control'],'private, no-store');
    assert.deepEqual(exactRead.json(),{month:'2025-11',periodStart:'2025-11-01',periodThrough:'2025-11-30',closingCents:1321});
    for(const denied of [await selfStatement(external,copiedId),await selfStatement(staff),await selfStatement(owner),
      await selfStatement(external,statementId,secondExternal.currentTenantId)])assert.equal(denied.statusCode,404);
    assert.equal((await inject(external,'POST',fixture+'/'+tenantId+'/self-statement/'+statementId,{})).statusCode,404);
    const release=releases.get(statementId)!;
    releases.set(statementId,{...release,active:false});
    assert.equal((await selfStatement(external)).statusCode,404);
    releases.set(statementId,release);
    const revoked={...issue,action:'revoke',bindingId:state.id,expectedVersion:1,reference:'SYNTH-BIND-REVOKE'};
    facts.delete(external.id); // Revocation and sticky denial need no live claim.
    assert.equal((await call({...revoked,expectedVersion:2})).statusCode,409);
    assert.equal((await call({...revoked,consignorId:two})).statusCode,404);
    assert.equal((await call(revoked,staff)).statusCode,403);
    const ended=await Promise.all([call(revoked),call(revoked)]);
    assert.deepEqual(ended.map(result=>result.statusCode).sort(),[200,201],ended.map(result=>result.body).join(' '));
    assert.equal(ended[0].json().version,2);
    assert.equal(ended[0].json().status,'revoked');
    facts.set(external.id,exact); // A valid claim cannot reopen a revoked binding.
    assert.equal((await self(external)).statusCode,404);
    assert.equal((await call(issue)).statusCode,409);
    assert.equal((await selfStatement(external)).statusCode,404);
    const fence=(who:typeof owner,t:string=tenantId)=>inject(who,'GET',fixture+'/'+t+'/fence');
    assert.equal((await fence(external)).json().decision,'deny_consignment_staff_external');
    assert.equal((await fence(external,external.currentTenantId)).json().decision,'use_existing_staff_auth');
    assert.equal((await fence(unverified)).json().decision,'use_existing_staff_auth');
    assert.equal((await fence(external,secondExternal.currentTenantId)).json().decision,'use_existing_staff_auth');
    assert.equal((await inject(staff,'GET',industry)).statusCode,200);
    assert.equal((await inject(external,'GET',industry+'/private-consignor/stock/'+one)).statusCode,404);
    const audits=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),
      eq(activityFeed.entityType,'private_consignor_binding_event_v1')));
    assert.equal(audits.length,2);
    assert(audits.every(row=>row.userId===owner.id));
  }finally{
    await app?.close();
    const tenantIds=users.map(user=>user.currentTenantId);
    if(tenantIds.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,tenantIds));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,tenantIds));
    }
    if(users[0]&&users[1])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,users[0].currentTenantId),eq(tenantUsers.userId,users[1].id)));
    for(const user of users)await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
