import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed recount requires a third independent manager and preserves both sealed inputs',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='drawer-recount-disposable-only';
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<5;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider,verifier]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff,verifier].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},
      {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'},
      {tenantId:tenant,userId:verifier.id,moduleId:mod.id,accessLevel:'manager'}]);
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
    const reference='00000000-0000-4000-8000-000000000003',digest='a'.repeat(64);
    const [close]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:cash_shift_close',title:'Synthetic sealed close',status:'closed',data:{shiftId:'00000000-0000-4000-8000-000000000001',
      openingCents:1000,recordedCashCents:3226,expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1,
      shiftOn:'2026-12-10',closedOn:'2026-12-10',receiptDigest:digest}}).returning();
    const path=scope+'/drawer-recounts/'+close.id;
    assert.equal((await call('GET',path,undefined,verifier)).statusCode,404);
    const note=await call('POST',scope+'/drawer-discrepancies',{closeId:close.id,expectedVersion:close.version,expectedCents:4226,
      countedCents:4220,varianceCents:-6,receiptDigest:digest,outcome:'unexplained',reference:'SYNTH-DOC-001',
      reason:'Initial source check did not prove difference.',reviewed:true},reviewer);
    assert.equal(note.statusCode,201,note.body);
    const reviewId=note.json().id;
    const loaded=await call('GET',path,undefined,verifier);
    assert.equal(loaded.statusCode,200,loaded.body);
    assert.deepEqual(loaded.json(),{closeId:close.id,closeVersion:close.version,reviewId,receiptDigest:digest,
      sealedCents:4220,expectedCents:4226,canRecord:true,receipt:null});
    const command={closeVersion:close.version,reviewId,receiptDigest:digest,reference,recountedCents:4224,reviewed:true};
    assert.equal((await call('GET',path,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',path,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    for(const actor of [owner,reviewer])assert.equal((await call('POST',path,command,actor)).statusCode,409);
    assert.equal((await call('POST',path,{...command,receiptDigest:'b'.repeat(64)},verifier)).statusCode,409);
    assert.equal((await call('POST',path,{...command,recountedCents:42.24},verifier)).statusCode,400);
    const results=await Promise.all([call('POST',path,command,verifier),call('POST',path,command,verifier)]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201],results.map(r=>r.body).join(' '));
    const saved=await call('GET',path,undefined,verifier);assert.equal(saved.headers['cache-control'],'private, no-store');
    assert.equal(saved.json().closeId,close.id);
    assert.equal(saved.json().closeVersion,close.version);
    assert.deepEqual(results[0].json(),saved.json());
    assert.deepEqual(results[1].json(),saved.json());
    const receipt=saved.json().receipt;
    assert.equal(receipt.comparison,'differs_from_sealed_count');assert.equal(receipt.differenceFromSealedCount,4);assert.equal(receipt.differenceFromExpected,-2);
    assert.equal((await call('POST',path,{...command,recountedCents:4226},verifier)).statusCode,409);
    assert.equal((await call('PATCH',scope+'/'+receipt.id,{expectedVersion:1,title:'Rewrite'},verifier)).statusCode,404);
    const dispositionPath=path+'/disposition',dispositionCommand={closeVersion:close.version,reviewId,receiptDigest:digest,recountId:receipt.id,recountedCents:4224,outcome:'finance_review_required',reference:'00000000-0000-4000-8000-000000000004',note:'Independent recount still differs. Preserve both counts for internal finance review.',reviewed:true};
    assert.equal((await call('GET',dispositionPath,undefined,staff)).statusCode,403);assert.equal((await call('GET',dispositionPath,undefined,outsider,outsider.currentTenantId)).statusCode,404);assert.equal((await call('POST',dispositionPath,dispositionCommand,owner)).statusCode,409);assert.equal((await call('POST',dispositionPath,{...dispositionCommand,outcome:'operational_recount_complete'},reviewer)).statusCode,409);assert.equal((await call('POST',dispositionPath,{...dispositionCommand,recountId:'00000000-0000-4000-8000-000000000009'},reviewer)).statusCode,409);
    const dispositionBasis=(await call('GET',dispositionPath,undefined,reviewer)).json();assert.equal(dispositionBasis.requiredOutcome,'finance_review_required');assert.equal(dispositionBasis.basis.differenceFromExpected,-2);assert.equal(dispositionBasis.receipt,null);
    const dispositionSaved=await call('POST',dispositionPath,dispositionCommand,reviewer);assert.equal(dispositionSaved.statusCode,201,dispositionSaved.body);assert.equal(dispositionSaved.json().receipt.outcome,'finance_review_required');assert.equal(dispositionSaved.json().receipt.note,dispositionCommand.note);assert.deepEqual((await call('GET',dispositionPath,undefined,reviewer)).json(),dispositionSaved.json());assert.deepEqual((await call('POST',dispositionPath,dispositionCommand,reviewer)).json(),dispositionSaved.json());assert.equal((await call('POST',dispositionPath,dispositionCommand,verifier)).statusCode,409);assert.equal((await call('PATCH',scope+'/'+dispositionSaved.json().receipt.id,{expectedVersion:1,title:'Rewrite'},reviewer)).statusCode,404);
    const [original]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,close.id));
    assert.deepEqual(original,close);
    const [review]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,reviewId));
    assert.equal(review.version,1);assert.equal(review.data.varianceCents,-6);
    const [record]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.id,receipt.id)));
    const check=and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.id,receipt.id));
    // Disposable-only integrity fixtures: the saved row must agree with its exact close, review and recomputed amounts.
    const inconsistent=[{differenceFromExpected:0},{differenceFromSealedCount:0},{receiptDigest:'c'.repeat(64)},
      {closeVersion:close.version+1},{originalVarianceCents:0},{reference:'free-form-not-an-evidence-id'},
      {comparison:'matches_sealed_count'}];
    for(const change of inconsistent){
      await db.update(moduleWorkflowItems).set({data:{...record.data,...change}}).where(check);
      assert.equal((await call('GET',path,undefined,verifier)).statusCode,404);
      assert.equal((await call('GET',dispositionPath,undefined,reviewer)).statusCode,404);
      assert.equal((await call('POST',path,command,verifier)).statusCode,404);
    }
    await db.update(moduleWorkflowItems).set({data:record.data,status:'draft'}).where(check);
    assert.equal((await call('GET',path,undefined,verifier)).statusCode,404);
    await db.update(moduleWorkflowItems).set({status:record.status,createdByUserId:reviewer.id}).where(check);
    assert.equal((await call('GET',path,undefined,verifier)).statusCode,404);
    await db.update(moduleWorkflowItems).set({createdByUserId:record.createdByUserId}).where(check);
    assert.deepEqual((await call('GET',path,undefined,verifier)).json().receipt,receipt);
    assert.equal((await call('POST',path,command,verifier)).statusCode,200);
    assert.deepEqual((await call('GET',dispositionPath,undefined,reviewer)).json(),dispositionSaved.json());
    const unchanged=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,close.id));
    assert.deepEqual(unchanged[0],close);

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
