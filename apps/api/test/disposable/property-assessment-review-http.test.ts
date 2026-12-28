import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOwnershipSchema,verifyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAssessmentReviewSchema,verifyPropertyAssessmentReviewSchema} from '../../src/lib/industry/property-assessment-review.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/assessment-reviews';
const ownership='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA assessment review pins integer cents and owner periods, refuses stale or duplicate confirmation', async ()=>{
  await ensureSchemaReady();
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await applyPropertyCasesSchema(databasePool);
  await applyPropertyOwnershipSchema(databasePool);
  await applyPropertyOwnershipSchema(databasePool);
  await verifyPropertyOwnershipSchema(databasePool);
  await applyPropertyAssessmentReviewSchema(databasePool);
  await applyPropertyAssessmentReviewSchema(databasePool);
  await verifyPropertyAssessmentReviewSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<5;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'user' as const,
    })));
    const [unit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-1'},
    }).returning();
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    const [unit2,unowned]=await db.insert(moduleWorkflowItems).values(['TEST-2','TEST-3'].map(unitCode=>({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',
      status:'active',data:{propertyName:'Synthetic Pines',unitCode},
    }))).returning();
    const setOwner=(unitId:string,id:string,ownerAccountId:string,effectiveOn:string,expectedPriorId:string|null)=>
      api.inject({method:'PUT',url:ownership+'/'+unitId+'/transfers/'+id,headers:signed(manager),
        payload:{ownerAccountId,effectiveOn,expectedPriorId,sourceConfirmed:true}});
    const source1=randomUUID(),source2=randomUUID();
    const first=await setOwner(unit.id,source1,resident.id,'2026-01-01',null);
    const second=await setOwner(unit2.id,source2,reviewer.id,'2026-01-01',null);
    assert.equal(first.statusCode,201,first.body);
    assert.equal(second.statusCode,201,second.body);
    const options=await call('GET','/routing-options',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().units.map((entry:{id:string})=>entry.id).sort(),[unit.id,unit2.id,unowned.id].sort());
    assert.ok(options.json().units.every((entry:Record<string,unknown>)=>Object.keys(entry).sort().join(',')==='id,name'));
    assert.equal((await call('GET','/routing-options',vendor)).statusCode,403);
    const staleId=randomUUID(),goodId=randomUUID();
    const input={effectiveOn:'2026-10-01',label:'Synthetic two-unit review',centsPerUnit:4267,unitIds:[unit.id,unit2.id]};
    const preview=await call('PUT','/'+goodId,manager,input);
    assert.equal(preview.statusCode,201,preview.body);
    assert.equal(preview.headers['cache-control'],'no-store');
    assert.equal(preview.json().totalCents,8534);
    assert.equal(preview.json().state,'previewed');
    assert.deepEqual(preview.json().units.map((u:{ownershipReceiptId:string})=>u.ownershipReceiptId).sort(),[source1,source2].sort());
    const unordered=await call('PUT','/'+goodId,manager,{...input,unitIds:[...input.unitIds].reverse()});
    assert.equal(unordered.statusCode,200,unordered.body);
    assert.deepEqual(unordered.json(),preview.json());
    assert.equal((await call('PUT','/'+goodId,manager,{...input,centsPerUnit:4268})).statusCode,409);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...input,unitIds:[unit.id,unit.id]})).statusCode,400);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...input,centsPerUnit:42.67})).statusCode,400);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...input,unitIds:[unowned.id]})).statusCode,409);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...input,effectiveOn:'2025-12-31'})).statusCode,409);
    assert.equal((await call('PUT','/'+randomUUID(),vendor,input)).statusCode,403);
    assert.equal((await call('GET','/'+goodId,vendor)).statusCode,403);
    assert.equal((await call('GET','/'+goodId,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const stale=await call('PUT','/'+staleId,manager,input);
    assert.equal(stale.statusCode,201,stale.body);
    const future=await setOwner(unit2.id,randomUUID(),resident.id,'2027-01-01',source2);
    assert.equal(future.statusCode,201,future.body);
    const ack={reviewDigest:preview.json().reviewDigest,internalOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+goodId+'/confirm',manager,{...ack,reviewDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT','/'+goodId+'/confirm',manager,{...ack,internalOnlyConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT','/'+goodId+'/confirm',vendor,ack)).statusCode,403);
    const approved=await Promise.all([1,2].map(()=>call('PUT','/'+goodId+'/confirm',manager,ack)));
    assert.ok(approved.every(r=>r.statusCode===200),approved.map(r=>r.body).join('\n'));
    assert.deepEqual(approved[0].json(),approved[1].json());
    assert.ok(approved[0].json().approvedAt);
    assert.equal(approved[0].json().state,'approved');
    const movedId=randomUUID();
    const intervening=await setOwner(unit.id,movedId,reviewer.id,'2026-06-01',source1);
    assert.equal(intervening.statusCode,201,intervening.body);
    const denied=await call('PUT','/'+staleId+'/confirm',manager,{reviewDigest:stale.json().reviewDigest,internalOnlyConfirmed:true});
    assert.equal(denied.statusCode,409,denied.body);
    const unapproved=await call('GET','/'+staleId,manager);
    assert.equal(unapproved.json().state,'previewed');
    assert.equal(unapproved.json().approvedAt,null);
    const frozen=await call('GET','/'+goodId,manager);
    assert.deepEqual(frozen.json(),approved[0].json());
    // A true transfer/approval overlap must serialize: approval keeps its evidence
    // if it acquired the unit lock first; otherwise the changed designation rejects it.
    const raceId=randomUUID();
    const race=await call('PUT','/'+raceId,manager,input);
    assert.equal(race.statusCode,201,race.body);
    const receiptAtStart=race.json().units.find((entry:{unitId:string})=>entry.unitId===unit.id).ownershipReceiptId;
    assert.equal(receiptAtStart,movedId);
    const [raceApproval,raceTransfer]=await Promise.all([
      call('PUT','/'+raceId+'/confirm',manager,{reviewDigest:race.json().reviewDigest,internalOnlyConfirmed:true}),
      setOwner(unit.id,randomUUID(),resident.id,'2026-09-01',movedId),
    ]);
    assert.equal(raceTransfer.statusCode,201,raceTransfer.body);
    assert.ok([200,409].includes(raceApproval.statusCode),raceApproval.body);
    const outcome=await call('GET','/'+raceId,manager);
    assert.equal(outcome.json().units.find((entry:{unitId:string})=>entry.unitId===unit.id).ownershipReceiptId,movedId);
    assert.equal(outcome.json().state,raceApproval.statusCode===200?'approved':'previewed');
    const scopedId=randomUUID(),staleScopeId=randomUUID();
    const scopedInput={...input,unitIds:[unit.id],label:'Synthetic bounded planning scenario',
      excludedUnits:[{unitId:unit2.id,reason:'outside_scope'},{unitId:unowned.id,reason:'ownership_review_needed'}]};
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...scopedInput,excludedUnits:[{unitId:unit.id,reason:'outside_scope'}]})).statusCode,409);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...scopedInput,excludedUnits:[{unitId:randomUUID(),reason:'outside_scope'}]})).statusCode,404);
    assert.equal((await call('PUT','/'+randomUUID(),vendor,scopedInput)).statusCode,403);
    const scoped=await call('PUT','/'+scopedId,manager,scopedInput);
    assert.equal(scoped.statusCode,201,scoped.body);
    assert.equal(scoped.json().totalCents,4267);assert.equal(scoped.json().units.length,1);
    assert.equal(scoped.json().planningScope.planningOnly,true);
    assert.equal(scoped.json().planningScope.excluded.length,2);
    assert.ok(scoped.json().planningScope.excluded.every((p:Record<string,unknown>)=>Object.keys(p).sort().join(',')==='reason,unitId,unitLabel,unitVersion'));
    assert.deepEqual((await call('PUT','/'+scopedId,manager,{...scopedInput,excludedUnits:[...scopedInput.excludedUnits].reverse()})).json(),scoped.json());
    assert.equal((await call('PUT','/'+scopedId,manager,{...scopedInput,excludedUnits:[{unitId:unit2.id,reason:'separate_scenario'},{unitId:unowned.id,reason:'ownership_review_needed'}]})).statusCode,409);
    const scopedAck={reviewDigest:scoped.json().reviewDigest,scopeDigest:scoped.json().planningScope.scopeDigest,internalOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+scopedId+'/confirm',manager,{reviewDigest:scopedAck.reviewDigest,internalOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('PUT','/'+scopedId+'/confirm',manager,{...scopedAck,scopeDigest:'0'.repeat(64)})).statusCode,409);
    const approvedScope=await call('PUT','/'+scopedId+'/confirm',manager,scopedAck);
    assert.equal(approvedScope.statusCode,200,approvedScope.body);assert.equal(approvedScope.json().state,'approved');
    assert.equal(approvedScope.json().receivableSourceReviewAvailable,undefined);
    assert.deepEqual((await call('GET','/'+scopedId,manager)).json(),approvedScope.json());
    assert.deepEqual((await call('PUT','/'+scopedId+'/confirm',manager,scopedAck)).json(),approvedScope.json());
    const staleScope=await call('PUT','/'+staleScopeId,manager,scopedInput);assert.equal(staleScope.statusCode,201,staleScope.body);
    await databasePool.query('UPDATE module_workflow_items SET version=version+1 WHERE tenant_id=$1 AND id=$2',[tenant,unowned.id]);
    assert.equal((await call('PUT','/'+staleScopeId+'/confirm',manager,{reviewDigest:staleScope.json().reviewDigest,
      scopeDigest:staleScope.json().planningScope.scopeDigest,internalOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('GET','/'+staleScopeId,manager)).json().state,'previewed');
    assert.deepEqual((await call('GET','/'+scopedId,manager)).json(),approvedScope.json());
    const alpha=randomUUID(),beta=randomUUID(),overlap=randomUUID();
    const p1=await call('PUT','/'+alpha,manager,{...input,unitIds:[unit.id],label:'First distinct planning review'});
    const p2=await call('PUT','/'+beta,manager,{...input,unitIds:[unit2.id],label:'Second distinct planning review'});
    const p3=await call('PUT','/'+overlap,manager,{...input,unitIds:[unit.id],label:'Alternate same-day scenario'});
    for(const result of [p1,p2,p3])assert.equal(result.statusCode,201,result.body);
    const pending=await call('GET','/pending',manager);assert.equal(pending.statusCode,200,pending.body);
    assert.ok(pending.json().reviews.some((row:{id:string})=>row.id===alpha));assert.doesNotMatch(pending.body,/ownerAccountId|ownershipReceiptId/);
    assert.equal((await call('GET','/pending',vendor)).statusCode,403);
    const selection=[{reviewId:alpha,reviewDigest:p1.json().reviewDigest},{reviewId:beta,reviewDigest:p2.json().reviewDigest}];
    assert.equal((await call('PUT','/confirm-batch',vendor,{reviews:selection,internalOnlyConfirmed:true})).statusCode,403);
    assert.equal((await call('PUT','/confirm-batch',manager,{reviews:[selection[0],{reviewId:overlap,reviewDigest:p3.json().reviewDigest}],internalOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('PUT','/confirm-batch',manager,{reviews:[selection[0],{...selection[1],reviewDigest:'0'.repeat(64)}],internalOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('GET','/'+alpha,manager)).json().state,'previewed');
    const batch=await call('PUT','/confirm-batch',manager,{reviews:selection,internalOnlyConfirmed:true});assert.equal(batch.statusCode,200,batch.body);
    assert.equal(batch.json().internalOnly,true);assert.equal(batch.json().reviews.length,2);assert.ok(batch.json().reviews.every((row:{state:string})=>row.state==='approved'));
    assert.equal((await call('GET','/'+overlap,manager)).json().state,'previewed');
    assert.equal((await call('PUT','/confirm-batch',manager,{reviews:selection,internalOnlyConfirmed:true})).statusCode,409);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_assessment_reviews','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
