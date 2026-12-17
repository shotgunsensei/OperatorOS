import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed intake condition needs exact manager approval even after present handoff',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='condition-intake-disposable-only';
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<4;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},
      {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    await app.ready();
    const call=(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant)=>app!.inject({
      method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      })},
    });
    const create=async(kind:string,data:object)=>{
      const r=await call('POST',scope,{kind,title:'Synthetic '+kind,data});assert.equal(r.statusCode,201,r.body);return r.json();
    };
    const seller=await create('consignor',{reference:'SYNTH-COND-SELLER'});
    const batch=await create('batch_intake',{consignorId:seller.id,reference:'SYNTH-COND-BATCH',consignorShareBps:6050,verified:true,rowsB:'[]',
      rowsA:JSON.stringify([{title:'Synthetic pending condition',sku:'SYNTH-COND-A',askingCents:2001,condition:'needs_review',category:'Home'},
        {title:'Synthetic ordinary condition',sku:'SYNTH-COND-B',askingCents:3001,condition:'good',category:'Home'}])});
    const recovery=await call('GET',scope,undefined,reviewer);
    assert.equal(recovery.statusCode,200,recovery.body);
    assert.equal(recovery.json().capabilities.manager,true);
    const recoveryMatches=recovery.json().records.filter((row:{id:string})=>row.id===batch.id);
    assert.deepEqual(recoveryMatches,[batch]);
    const otherShop=await call('GET',scope,undefined,outsider,outsider.currentTenantId);
    assert.equal(otherShop.statusCode,200,otherShop.body);
    assert.equal(otherShop.json().records.some((row:{id:string})=>row.id===batch.id),false);
    const receiptPath=scope+'/intake-receipt/'+batch.id;
    const firstDownload=await call('GET',receiptPath+'?version='+batch.version);
    assert.equal(firstDownload.statusCode,200,firstDownload.body);
    assert.equal(firstDownload.headers['cache-control'],'private, no-store');
    assert.deepEqual(firstDownload.json(),{format:'consignment-intake-receipt-v1',receiptId:batch.id,receiptVersion:batch.version,
      receivedOn:batch.data.receivedOn,itemCount:2,items:[
        {sku:'SYNTH-COND-A',askingCents:2001,condition:'needs_review'},{sku:'SYNTH-COND-B',askingCents:3001,condition:'good'},
      ]});
    assert.equal((await call('GET',receiptPath+'?version='+batch.version,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',receiptPath+'?version='+batch.version,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',receiptPath+'?version='+(batch.version+1))).statusCode,409);
    const original=JSON.parse(batch.data.receiptRows) as Array<{id:string}>,lineId=original[0].id,normalId=original[1].id;
    const promote=(stockId:string)=>call('PATCH',scope+'/'+stockId,{status:'on_floor',expectedVersion:1});
    assert.equal((await promote(lineId)).statusCode,409,'unresolved condition without handoff cannot be placed');
    const review=await create('intake_review',{batchId:batch.id,batchVersion:batch.version,reference:'SYNTH-COND-HANDOFF',
      observationsA:JSON.stringify(original.map(x=>({id:x.id,version:1,result:'present'}))),observationsB:'[]',verified:true});
    assert.equal((await promote(lineId)).statusCode,409,'presence is not condition approval');
    const standard=await promote(normalId);assert.equal(standard.statusCode,200,standard.body);
    const data={handoffId:review.id,handoffVersion:review.version,stockId:lineId,stockVersion:1,expectedFinding:'condition_review',
      reference:'SYNTH-COND-INSPECTION',reason:'Verified original tag and inspected condition in person.',verified:true};
    const payload={kind:'intake_floor_resolution',title:'Reviewed original condition',data};
    assert.equal((await call('POST',scope,payload,staff)).statusCode,403);
    assert.equal((await call('POST',scope,payload,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',scope,{...payload,data:{...data,stockVersion:2}})).statusCode,409);
    assert.equal((await call('POST',scope,{...payload,data:{...data,expectedFinding:'damaged'}})).statusCode,409);
    const [before]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,lineId));
    const retain={...payload,data:{...data,reference:'SYNTH-COND-RETAIN',decision:'retain_received',retainedReason:'condition_unresolved'}};
    assert.equal((await call('POST',scope,retain,staff)).statusCode,403);
    assert.equal((await call('POST',scope,retain,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',scope,{...retain,data:{...retain.data,stockVersion:2}})).statusCode,409);
    const kept=await Promise.all([call('POST',scope,retain),call('POST',scope,retain)]);
    assert.deepEqual(kept.map(result=>result.statusCode).sort(),[200,201]);
    assert.equal(kept[0].json().id,kept[1].json().id);
    assert.equal(kept[0].json().data.decision,'retain_received');
    assert.equal(kept[0].json().data.resultingVersion,undefined);
    assert.equal((await call('POST',scope,{...retain,data:{...retain.data,reference:'SYNTH-CONFLICTING-RETAIN'}})).statusCode,409);
    assert.equal((await call('PATCH',scope+'/'+kept[0].json().id,{expectedVersion:1,title:'Rewrite unsafe evidence'})).statusCode,409);
    assert.equal((await promote(lineId)).statusCode,409);
    const [stillReceiving]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,lineId));
    assert.deepEqual(stillReceiving,before);
    const results=await Promise.all([call('POST',scope,payload),call('POST',scope,payload)]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201],results.map(r=>r.body).join(' '));
    assert.equal(results[0].json().data.conditionReview,true);
    const [after]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,lineId));
    assert.equal(after.status,'on_floor');assert.equal(after.version,before.version+1);assert.deepEqual(after.data,before.data);
    const afterDownload=await call('GET',receiptPath+'?version='+batch.version);
    assert.equal(afterDownload.statusCode,200);
    assert.equal(afterDownload.body,firstDownload.body);
    assert.equal(after.data.askingPriceCents,2001);assert.equal(after.data.consignorShareBps,6050);
    assert.equal((await call('PATCH',scope+'/'+results[0].json().id,{expectedVersion:1,title:'Rewritten'})).statusCode,409);
  }finally{
    await app?.close();
    const ids=people.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0])await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));
    for(const u of people)await cleanupUser(u.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
