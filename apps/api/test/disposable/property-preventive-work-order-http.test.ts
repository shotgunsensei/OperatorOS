import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyPreventiveSchema,verifyPropertyPreventiveSchema} from '../../src/lib/industry/property-preventive.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyPreventiveExceptionsSchema,verifyPropertyPreventiveExceptionsSchema} from '../../src/lib/industry/property-preventive-exceptions.js';
import {registerPropertyPreventiveExceptionRoutes} from '../../src/routes/property-preventive-exception-routes.js';
import {applyPropertyPreventiveWorkOrderSchema,propertyPreventiveWorkOrderService} from '../../src/lib/industry/property-preventive-work-order.js';
import {mountPropertyPreventiveWorkOrderIfEnabled} from '../../src/routes/property-preventive-work-order-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/preventive-maintenance';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed preventive action creates one ordinary internal work order with exact receipt', async ()=>{
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await ensureSchemaReady();
  await applyPropertyCasesSchema(databasePool);
  await applyPropertyPreventiveSchema(databasePool);
  await applyPropertyPreventiveSchema(databasePool);
  await verifyPropertyPreventiveSchema(databasePool);
  await applyPropertyPreventiveExceptionsSchema(databasePool);
  await applyPropertyPreventiveExceptionsSchema(databasePool);
  await verifyPropertyPreventiveExceptionsSchema(databasePool);
  await applyPropertyPreventiveWorkOrderSchema(databasePool);
  await applyPropertyPreventiveWorkOrderSchema(databasePool);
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
      tenantId:tenant,userId:user.id,role:user===reviewer?'admin' as const:'member' as const,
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
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    const {registerPropertyPreventiveRoutes}=await import('../../src/routes/property-preventive-routes.js');
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    registerPropertyPreventiveRoutes(app);
    registerPropertyPreventiveExceptionRoutes(app,true);
    const {registerIndustryOperationsRoutes}=await import('../../src/routes/industry-operations-routes.js');
    await registerIndustryOperationsRoutes(app);
    assert.equal(await mountPropertyPreventiveWorkOrderIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyPreventiveWorkOrderIfEnabled(app,{OPERATOROS_HOA_PREVENTIVE_WORK_ORDER_ENABLED:'1',OPERATOROS_HOA_PREVENTIVE_AUTO_ORDER_ENABLED:'1'}),'registered');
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
    const {rows:[clock]}=await databasePool.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today");
    const epoch=Date.parse(clock.today+'T00:00:00Z');
    const days=(ago:number)=>new Date(epoch+ago*86_400_000).toISOString().slice(0,10);
    const id=randomUUID();
    const seed={unitId:unit.id,assetLabel:'Courtyard gate',checkScope:'Inspect the latch and record observed condition.',firstDue:days(-2),intervalDays:14};
    assert.equal((await call('PUT','/'+id,vendor,seed)).statusCode,403);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...seed,firstDue:'2026-02-30'})).statusCode,400);


    const plan=await call('PUT','/'+id,manager,seed);
    assert.equal(plan.statusCode,201,plan.body);
    const due=days(-2),path='/v1/modules/'+slug+'/preventive-work-orders/'+id+'/occurrences/'+due;
    const compare=(method:'GET'|'PUT',who:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:path,headers:signed(who,tenantId),payload});
    const opened=await compare('GET',manager);
    assert.equal(opened.statusCode,200,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.equal(opened.json().status,'eligible');
    const args={sourceDigest:opened.json().sourceDigest,internalOrderConfirmed:true};
    assert.equal((await compare('GET',vendor)).statusCode,403);
    assert.equal((await compare('PUT',vendor,args)).statusCode,403);
    assert.equal((await compare('GET',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const parallel=await Promise.all([compare('PUT',manager,args),compare('PUT',reviewer,args)]);
    assert.deepEqual(parallel.map(item=>item.statusCode).sort(),[200,201],parallel.map(item=>item.body).join('\n'));
    assert.deepEqual(parallel[0].json(),parallel[1].json());
    const receipt=parallel[0].json();
    assert.equal(receipt.initialState,'reported');
    assert.equal((await compare('PUT',manager,{...args,sourceDigest:'f'.repeat(64)})).statusCode,409);
    assert.equal((await compare('GET',manager)).json().workState,'reported');
    const nativePath='/v1/modules/'+slug+'/industry-operations';
    const board=await api.inject({method:'GET',url:nativePath,headers:signed(manager)});
    assert.equal(board.statusCode,200,board.body);
    const records=board.json().records.filter((r:{kind:string})=>r.kind==='maintenance');
    assert.equal(records.length,1);
    assert.equal((await databasePool.query('SELECT 1 FROM activity_feed WHERE tenant_id=$1 AND entity_id=$2 AND action=$3',[tenant,receipt.workOrderId,slug+'_industry_created'])).rowCount,1);
    assert.equal(records[0].id,receipt.workOrderId);
    assert.equal(records[0].status,'reported');
    assert.equal(records[0].data.unitId,unit.id);
    assert.equal(records[0].data.assignee,null);
    assert.equal(records[0].data.scheduledDate,null);
    const originPath='/v1/modules/'+slug+'/preventive-work-orders/origins/';
    const origin=(actor:FixtureUser,work=receipt.workOrderId,version=records[0].version,target=tenant)=>
      api.inject({method:'GET',url:originPath+work+'?expectedVersion='+version,headers:signed(actor,target)});
    const verifiedOrigin=await origin(manager);
    assert.equal(verifiedOrigin.statusCode,200,verifiedOrigin.body);
    assert.equal(verifiedOrigin.headers['cache-control'],'no-store');
    assert.deepEqual(verifiedOrigin.json(),{workOrderId:receipt.workOrderId,workVersion:records[0].version,
      unitId:unit.id,planId:id,dueOn:due,sourceDigest:receipt.sourceDigest,workState:'reported'});
    assert.equal((await origin(reviewer)).body,verifiedOrigin.body);
    assert.equal((await origin(manager,receipt.workOrderId,records[0].version+1)).statusCode,404);
    assert.equal((await origin(manager,randomUUID())).statusCode,404);
    assert.equal((await origin(vendor)).statusCode,403);
    assert.equal((await origin(outsider,receipt.workOrderId,records[0].version,outsider.currentTenantId)).statusCode,404);

    assert.doesNotMatch(JSON.stringify(records[0]),/Courtyard gate|Inspect the latch/);
    const invalidAssignment=await api.inject({method:'PATCH',url:nativePath+'/'+receipt.workOrderId,
      headers:signed(manager),payload:{expectedVersion:records[0].version,status:'assigned'}});
    assert.equal(invalidAssignment.statusCode,409,invalidAssignment.body);
    const completed=await call('PUT','/'+id+'/completions/'+due,manager,{observation:'Observed normal fixture gate operation.'});
    assert.equal(completed.statusCode,201,completed.body);
    const archived=await compare('GET',manager);
    assert.equal(archived.statusCode,200,archived.body);
    assert.equal(archived.headers['cache-control'],'no-store');
    assert.deepEqual(archived.json(),{status:'occurrence-changed',sourceDigest:null,receipt,workState:'reported',canCreate:false});
    assert.equal((await compare('GET',reviewer)).body,archived.body);
    assert.equal((await compare('GET',vendor)).statusCode,403);
    assert.equal((await compare('GET',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await databasePool.query('SELECT 1 FROM activity_feed WHERE tenant_id=$1 AND entity_id=$2 AND action=$3',[tenant,receipt.workOrderId,slug+'_industry_created'])).rowCount,1);
    assert.equal((await origin(manager)).body,verifiedOrigin.body);
    assert.deepEqual((await compare('PUT',manager,args)).json(),receipt);
    const history=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/preventive-work-orders/'+id+'/history',headers:signed(manager)});
    assert.deepEqual(history.json().receipts,[{...receipt,workState:'reported'}]);
    const nextPath=path.replace(due,days(12));
    const future=await api.inject({method:'GET',url:nextPath,headers:signed(manager)});
    assert.equal(future.json().status,'not-due');
    const delayedId=randomUUID();
    assert.equal((await call('PUT','/'+delayedId,manager,seed)).statusCode,201);
    const held=await call('PUT','/'+delayedId+'/missed-exceptions/'+due,manager,
      {reviewDue:days(5),reason:'Manager preserved separate future review.'});
    assert.equal(held.statusCode,201,held.body);
    assert.equal((await api.inject({method:'GET',url:path.replace(id,delayedId),headers:signed(manager)})).json().status,'internal-review-hold');
    const planIds=[randomUUID(),randomUUID(),randomUUID()].sort();
    for(const planId of planIds)assert.equal((await call('PUT','/'+planId,manager,seed)).statusCode,201);
    const batchPath='/v1/modules/'+slug+'/preventive-work-orders/batches';
    const selected=planIds.slice(0,2).map(planId=>({planId,dueOn:due}));
    const batch=(method:'POST'|'PUT',payload:Record<string,unknown>,who=manager,target=tenant)=>api.inject({
      method,url:method==='POST'?batchPath+'/review':batchPath,headers:signed(who,target),payload,
    });
    const reviewed=await batch('POST',{occurrences:selected});
    assert.equal(reviewed.statusCode,200,reviewed.body);
    assert.equal(reviewed.headers['cache-control'],'no-store');
    const proof=reviewed.json();
    assert.equal(proof.canCreate,true);
    assert.deepEqual(proof.occurrences.map((r:{planId:string})=>r.planId),selected.map(r=>r.planId));
    assert.doesNotMatch(reviewed.body,/Courtyard gate|Inspect the latch/);
    const input={requestId:randomUUID(),occurrences:proof.occurrences.map((r:{planId:string;dueOn:string;sourceDigest:string})=>({
      planId:r.planId,dueOn:r.dueOn,sourceDigest:r.sourceDigest,
    })),internalOrdersConfirmed:true};
    assert.equal((await batch('POST',{occurrences:[selected[0],selected[0]]})).statusCode,400);
    assert.equal((await batch('POST',{occurrences:selected},vendor)).statusCode,403);
    assert.equal((await batch('POST',{occurrences:selected},outsider,outsider.currentTenantId)).statusCode,404);
    const invalid={...input,occurrences:[input.occurrences[0],{...input.occurrences[1],sourceDigest:'f'.repeat(64)}]};
    assert.equal((await batch('PUT',invalid)).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,planIds])).rowCount,0);
    assert.equal((await databasePool.query("SELECT 1 FROM activity_feed WHERE tenant_id=$1 AND entity_type='industry_v1:maintenance'",[tenant])).rowCount,1);
    const recover=(payload:Record<string,unknown>,who=manager,target=tenant)=>api.inject({method:'POST',url:batchPath+'/recover',headers:signed(who,target),payload});
    assert.equal((await recover(input)).statusCode,404);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,planIds])).rowCount,0);
    const committed=await Promise.all([batch('PUT',input),batch('PUT',{...input,occurrences:[...input.occurrences].reverse()})]);
    assert.deepEqual(committed.map(r=>r.statusCode).sort(),[200,201],committed.map(r=>r.body).join(' '));
    assert.deepEqual(committed[0].json(),committed[1].json());
    assert.equal(committed[0].json().receipts.length,2);
    const bound=committed[0].json().receipts as Array<{planId:string;unitId:string;workOrderId:string;sourceDigest:string;dueOn:string}>;
    assert.deepEqual(bound.map(r=>[r.planId,r.unitId,r.sourceDigest,r.dueOn]),
      input.occurrences.map(r=>[r.planId,unit.id,r.sourceDigest,r.dueOn]));
    assert.equal(new Set(bound.map(r=>r.workOrderId)).size,2);
    for(const row of bound){
      const read=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/preventive-work-orders/'+row.planId+'/occurrences/'+row.dueOn,
        headers:signed(manager)});
      assert.equal(read.statusCode,200,read.body);
      const result=read.json();
      assert.equal(result.canCreate,false);
      assert.equal(result.workState,'reported');
      assert.equal(result.receipt.workOrderId,row.workOrderId);
      assert.equal(result.receipt.unitId,row.unitId);
      assert.equal(result.receipt.sourceDigest,row.sourceDigest);
    }
    const recovered=await recover(input);
    assert.equal(recovered.statusCode,200,recovered.body);
    assert.equal(recovered.headers['cache-control'],'no-store');
    assert.deepEqual(recovered.json(),{requestId:input.requestId,receipts:committed[0].json().receipts.map((r:object)=>({...r,workState:'reported'}))});
    assert.equal((await recover(invalid)).statusCode,409);
    assert.equal((await recover(input,reviewer)).statusCode,409);
    assert.equal((await recover(input,vendor)).statusCode,403);
    assert.equal((await recover(input,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await recover({...input,requestId:randomUUID()})).statusCode,404);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,planIds])).rowCount,2);
    const witness=await databasePool.query<{id:string}>("SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_preventive_order_batch_v1' AND data->>'requestId'=$2",[tenant,input.requestId]);
    assert.equal(witness.rows.length,1);
    const refreshedBoard=await api.inject({method:'GET',url:nativePath,headers:signed(manager)});
    assert.equal(refreshedBoard.statusCode,200,refreshedBoard.body);
    assert.doesNotMatch(refreshedBoard.body,new RegExp(witness.rows[0].id+'|'+input.requestId));

    assert.equal((await batch('PUT',input,reviewer)).statusCode,409);
    const third=await batch('POST',{occurrences:[selected[0],{planId:planIds[2],dueOn:due}]});
    assert.equal(third.statusCode,200,third.body);
    assert.equal(third.json().canCreate,false);
    const replacement=third.json().occurrences.find((r:{planId:string})=>r.planId===planIds[2]);
    const partial={...input,requestId:randomUUID(),occurrences:[input.occurrences[0],
      {planId:replacement.planId,dueOn:replacement.dueOn,sourceDigest:replacement.sourceDigest}]};
    assert.equal((await batch('PUT',partial)).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,planIds])).rowCount,2);
    const laterPlans=await databasePool.query<{next_due:string}>('SELECT next_due::text FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,planIds]);
    assert.equal(laterPlans.rows.length,3);
    assert.ok(laterPlans.rows.every(p=>p.next_due===due));
    // A completed inspection advances its queue; original batch evidence stays exact.
    const batchCompletion=await call('PUT','/'+bound[0].planId+'/completions/'+due,manager,{observation:'Actual fixture scheduled inspection recorded.'});
    assert.equal(batchCompletion.statusCode,201,batchCompletion.body);
    assert.deepEqual((await recover(input)).json(),recovered.json());
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=now() WHERE id=$1 AND tenant_id=$2',[unit.id,tenant]);
    const retiredBatch=await recover(input);
    assert.equal(retiredBatch.statusCode,200,retiredBatch.body);
    assert.deepEqual(retiredBatch.json().receipts,recovered.json().receipts.map((r:object)=>({...r,workState:'work-order-unavailable'})));
    const unlinked=await compare('GET',manager);
    assert.equal(unlinked.json().workState,'work-order-unavailable');
    assert.deepEqual(unlinked.json().receipt,receipt);
    const retiredHistory=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/preventive-work-orders/'+id+'/history',headers:signed(manager)});
    assert.deepEqual(retiredHistory.json().receipts,[{...receipt,workState:'work-order-unavailable'}]);
    assert.equal((await origin(manager)).statusCode,404);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=NULL WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    const correctivePlan=randomUUID(),correctiveDue=days(-1),followUpOn=days(4);
    const existingCorrectionPath=path+'?basis=completed-correction';
    const existingCorrective=await api.inject({method:'GET',url:existingCorrectionPath,headers:signed(manager)});
    assert.equal(existingCorrective.json().canCreate,false);
    assert.equal(existingCorrective.json().correctionDue,null);
    assert.deepEqual(existingCorrective.json().receipt,receipt);
    assert.equal((await api.inject({method:'PUT',url:existingCorrectionPath,headers:signed(manager),payload:{
      sourceDigest:existingCorrective.json().sourceDigest,correctionDue:followUpOn,correctionRequiredConfirmed:true,
    }})).statusCode,409);
    assert.equal((await call('PUT','/'+correctivePlan,manager,{...seed,firstDue:correctiveDue})).statusCode,201);
    const correctionPath='/v1/modules/'+slug+'/preventive-work-orders/'+correctivePlan+'/occurrences/'+correctiveDue+'?basis=completed-correction';
    const correction=(method:'GET'|'PUT',who:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:correctionPath,headers:signed(who,tenantId),payload});
    assert.equal((await correction('GET',manager)).json().status,'completion-not-verified');
    const observation='Synthetic private inspection observation for an asset that needs correction.';
    assert.equal((await call('PUT','/'+correctivePlan+'/completions/'+correctiveDue,manager,{observation})).statusCode,201);
    const completedReview=await correction('GET',manager);
    assert.equal(completedReview.statusCode,200,completedReview.body);
    assert.equal(completedReview.json().status,'completion-verified');
    assert.match(completedReview.json().sourceDigest,/^[a-f0-9]{64}$/);
    assert.ok(completedReview.json().completedAt);
    assert.equal(completedReview.json().observation,observation); // This is the same authorized manager-only archive evidence.
    const corrective={sourceDigest:completedReview.json().sourceDigest,correctionDue:followUpOn,correctionRequiredConfirmed:true};
    assert.equal((await correction('GET',vendor)).statusCode,403);
    assert.equal((await correction('GET',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await correction('PUT',manager,{...corrective,correctionDue:days(-1)})).statusCode,409);
    assert.equal((await correction('PUT',manager,{...corrective,sourceDigest:'f'.repeat(64)})).statusCode,409);
    assert.equal((await correction('PUT',manager,{...corrective,correctionRequiredConfirmed:false})).statusCode,400);
    await databasePool.query('UPDATE hoa_preventive_completions SET observation=$4 WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3',
      [tenant,correctivePlan,correctiveDue,'Synthetic inconsistent replacement observation.']);
    assert.equal((await correction('PUT',manager,corrective)).statusCode,409);
    await databasePool.query('UPDATE hoa_preventive_completions SET observation=$4 WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3',
      [tenant,correctivePlan,correctiveDue,observation]);
    const submittedCorrection=await Promise.all([correction('PUT',manager,corrective),correction('PUT',reviewer,corrective)]);
    assert.deepEqual(submittedCorrection.map(r=>r.statusCode).sort(),[200,201],submittedCorrection.map(r=>r.body).join('\n'));
    assert.deepEqual(submittedCorrection[0].json(),submittedCorrection[1].json());
    assert.equal((await correction('PUT',manager,{...corrective,correctionDue:days(5)})).statusCode,409);
    const workId=submittedCorrection[0].json().workOrderId;
    const work=(await databasePool.query('SELECT status,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,workId])).rows[0];
    assert.deepEqual([work.status,work.data.priority,work.data.dueDate,work.data.assignee,work.data.scheduledDate],['reported','standard',followUpOn,null,null]);
    assert.doesNotMatch(JSON.stringify(work),new RegExp(observation));
    const correctiveReceipt=submittedCorrection[0].json();
    const reported=(await api.inject({method:'GET',url:nativePath,headers:signed(manager)})).json().records
      .find((row:{id:string})=>row.id===workId);
    assert.ok(reported,'the exact corrective order is reachable in the native maintenance board');
    const stage=(actor:FixtureUser,expectedVersion:number,status:string,data:Record<string,string|null>,tenantId=tenant)=>
      api.inject({method:'PATCH',url:nativePath+'/'+workId,headers:signed(actor,tenantId),payload:{expectedVersion,status,data}});
    const assigned=await stage(manager,reported.version,'assigned',{assignee:'Synthetic maintenance crew'});
    assert.equal(assigned.statusCode,200,assigned.body);
    const scheduled=await stage(manager,assigned.json().version,'scheduled',{scheduledDate:followUpOn});
    assert.equal(scheduled.statusCode,200,scheduled.body);
    const resolution='Synthetic latch resecured and cycled twice.';
    const submitted=await stage(manager,scheduled.json().version,'awaiting_acceptance',{resolution});
    assert.equal(submitted.statusCode,200,submitted.body);
    const reviewNote='Synthetic reviewer observed proper gate operation.';
    assert.equal((await stage(reviewer,scheduled.json().version,'accepted',{reviewNote})).statusCode,409);
    assert.equal((await stage(outsider,submitted.json().version,'accepted',{reviewNote},outsider.currentTenantId)).statusCode,404);
    const accepted=await stage(reviewer,submitted.json().version,'accepted',{reviewNote});
    assert.equal(accepted.statusCode,200,accepted.body);
    assert.equal(accepted.json().id,workId);
    assert.equal(accepted.json().version,submitted.json().version+1);
    assert.equal(accepted.json().status,'accepted');
    assert.deepEqual([accepted.json().data.unitId,accepted.json().data.resolution,accepted.json().data.reviewNote],
      [unit.id,resolution,reviewNote]);
    assert.equal((await origin(manager,workId,submitted.json().version)).statusCode,404);
    const acceptedOrigin=await origin(reviewer,workId,accepted.json().version);
    assert.equal(acceptedOrigin.statusCode,200,acceptedOrigin.body);
    assert.deepEqual(acceptedOrigin.json(),{workOrderId:workId,workVersion:accepted.json().version,
      unitId:unit.id,planId:correctivePlan,dueOn:correctiveDue,sourceDigest:correctiveReceipt.sourceDigest,workState:'accepted'});
    assert.doesNotMatch(acceptedOrigin.body,new RegExp(observation));
    const acceptedCorrection=(await correction('GET',manager)).json();
    assert.deepEqual(acceptedCorrection.receipt,correctiveReceipt);
    assert.equal(acceptedCorrection.workState,'accepted');
    assert.equal(acceptedCorrection.correctionDue,followUpOn);
    await databasePool.query("UPDATE module_workflow_items SET data=jsonb_set(data,'{dueDate}',to_jsonb($3::text)) WHERE tenant_id=$1 AND id=$2",
      [tenant,workId,days(5)]);
    const changedCorrection=(await correction('GET',manager)).json();
    assert.deepEqual(changedCorrection.receipt,correctiveReceipt);
    assert.equal(changedCorrection.correctionDue,null);
    assert.equal(changedCorrection.canCreate,false);
    await databasePool.query("UPDATE module_workflow_items SET data=jsonb_set(data,'{dueDate}',to_jsonb($3::text)) WHERE tenant_id=$1 AND id=$2",
      [tenant,workId,followUpOn]);
    assert.equal((await call('GET','',manager)).json().plans.find((row:{id:string})=>row.id===correctivePlan).nextDue,days(13));
    const oldCompletion=(await call('GET','/'+correctivePlan+'/completions',manager)).json().checks[0];
    assert.equal(oldCompletion.observation,observation);
    assert.equal(oldCompletion.completedAt,completedReview.json().completedAt);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=now() WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    const retiredCorrection=(await correction('GET',manager)).json();
    assert.equal(retiredCorrection.canCreate,false);
    assert.equal(retiredCorrection.workState,'work-order-unavailable');
    assert.equal((await correction('PUT',manager,corrective)).statusCode,409);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=NULL WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    const physicalPlan=randomUUID(),physicalDue=days(-2);
    const [physicalAsset]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:property_asset',title:'Synthetic registered gate',status:'active',
      data:{unitId:unit.id,assetTag:'PHYSICAL-GATE',locationKind:'unit',locationDetail:'Gate',category:'other',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:null,retiredReason:null,sourceConfirmed:true}
    }).returning();
    const boundRoot='/v1/modules/'+slug+'/preventive-work-orders',atomicPlan=randomUUID();
    const setupCall=(method:'GET'|'PUT'|'POST',path:string,who:FixtureUser,payload?:Record<string,unknown>)=>api.inject({method,url:boundRoot+path,headers:signed(who),payload});
    const options=await setupCall('GET','/bound-plan-options?unitId='+unit.id,manager);
    assert.equal(options.statusCode,200,options.body);assert.ok(options.json().assets.some((a:any)=>a.id===physicalAsset.id&&a.version===physicalAsset.version));
    const setup={unitId:unit.id,assetId:physicalAsset.id,assetVersion:physicalAsset.version,assetLabel:'Independent gate scope',checkScope:'Inspect the synthetic gate hinge manually.',intervalDays:7,firstDue:days(0),confirmed:true};
    assert.equal((await setupCall('PUT','/bound-plans/'+atomicPlan,vendor,setup)).statusCode,403);
    assert.equal((await setupCall('PUT','/bound-plans/'+atomicPlan,manager,{...setup,assetVersion:physicalAsset.version+1})).statusCode,409);
    const absentSetup=await databasePool.query('SELECT 1 FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2',[tenant,atomicPlan]);assert.equal(absentSetup.rows.length,0);
    const atomic=await Promise.all([1,2].map(()=>setupCall('PUT','/bound-plans/'+atomicPlan,manager,setup)));
    assert.deepEqual(atomic.map(r=>r.statusCode).sort(),[200,201],atomic.map(r=>r.body).join(' '));assert.deepEqual(atomic[0].json(),atomic[1].json());
    const atomicBinding=(await setupCall('GET','/'+atomicPlan+'/asset-binding',manager)).json().binding;
    assert.equal(atomicBinding.assetId,physicalAsset.id);assert.equal(atomicBinding.planDigest,atomic[0].json().bindingDigest);
    assert.equal((await setupCall('PUT','/bound-plans/'+randomUUID(),manager,setup)).statusCode,409);
    assert.equal((await setupCall('PUT','/bound-plans/'+atomicPlan,reviewer,setup)).statusCode,409);
    assert.equal((await setupCall('PUT','/bound-plans/'+atomicPlan,manager,{...setup,checkScope:'Changed inspection scope.'})).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2',[tenant,atomicPlan])).rows.length,0);
    assert.equal((await setupCall('GET','/'+atomicPlan+'/cadence-successor',manager)).statusCode,409);
    const cadencePlanId=randomUUID(),cadenceSetup={...setup,assetLabel:'Existing planned hinge inspection',checkScope:'Inspect hinge mount and lubricant condition.',intervalDays:21,firstDue:days(10)};
    assert.equal((await setupCall('PUT','/bound-plans/'+cadencePlanId,manager,cadenceSetup)).statusCode,201);
    const cadencePath='/'+cadencePlanId+'/cadence-successor';
    assert.equal((await setupCall('GET',cadencePath,vendor)).statusCode,403);
    const cadencePreview=await setupCall('GET',cadencePath,manager);assert.equal(cadencePreview.statusCode,200,cadencePreview.body);
    assert.equal(cadencePreview.json().candidate.nextDue,cadenceSetup.firstDue);
    const cadenceCommand={newPlanId:randomUUID(),sourceDigest:cadencePreview.json().sourceDigest,assetVersion:physicalAsset.version,
      assetLabel:'Revised scheduled hinge inspection',checkScope:'Inspect all hinge mounts and verified lubricant condition.',intervalDays:14,
      reason:'Verified physical equipment now requires closer inspection cadence.',confirmed:true};
    assert.equal((await setupCall('PUT',cadencePath,manager,{...cadenceCommand,sourceDigest:'e'.repeat(64)})).statusCode,409);
    assert.equal((await setupCall('PUT',cadencePath,manager,{...cadenceCommand,checkScope:cadenceSetup.checkScope,intervalDays:cadenceSetup.intervalDays})).statusCode,409);
    const cadencePair=await Promise.all([1,2].map(()=>setupCall('PUT',cadencePath,manager,cadenceCommand)));
    assert.deepEqual(cadencePair.map(r=>r.statusCode).sort(),[200,201],cadencePair.map(r=>r.body).join(' '));
    const cadenceReceipt=cadencePair[0].json().receipt;assert.deepEqual(cadenceReceipt,cadencePair[1].json().receipt);
    assert.equal(cadenceReceipt.firstDue,cadenceSetup.firstDue);assert.equal(cadenceReceipt.assetId,physicalAsset.id);
    const cadenceRead=await api.inject({method:'POST',url:boundRoot+cadencePath+'/recover',headers:signed(manager),payload:cadenceCommand});
    assert.equal(cadenceRead.statusCode,200,cadenceRead.body);assert.deepEqual(cadenceRead.json().receipt,cadenceReceipt);
    const oldCadenceOccurrence=await setupCall('GET','/'+cadencePlanId+'/occurrences/'+cadenceSetup.firstDue,manager);
    assert.equal(oldCadenceOccurrence.json().canCreate,false);assert.equal(oldCadenceOccurrence.json().status,'occurrence-changed');
    assert.equal((await call('PUT','/'+cadencePlanId+'/completions/'+cadenceSetup.firstDue,manager,{observation:'Cannot complete a superseded scheduled occurrence.'})).statusCode,409);
    const cadenceRows=(await call('GET','',manager)).json().plans;
    assert.equal(cadenceRows.find((p:any)=>p.id===cadencePlanId).superseded,true);
    assert.equal(cadenceRows.find((p:any)=>p.id===cadenceCommand.newPlanId).nextDue,cadenceSetup.firstDue);
    const cadenceNewBinding=(await setupCall('GET','/'+cadenceCommand.newPlanId+'/asset-binding',manager)).json().binding;
    assert.equal(cadenceNewBinding.assetId,physicalAsset.id);assert.equal(cadenceNewBinding.planDigest,cadenceReceipt.bindingDigest);
    assert.equal((await setupCall('GET','/'+cadencePlanId+'/auto-order',reviewer)).json().canAuthorize,false);

    assert.equal((await call('PUT','/'+physicalPlan,manager,{...seed,assetLabel:'Registered gate',firstDue:physicalDue,intervalDays:1})).statusCode,201);
    const binder='/v1/modules/'+slug+'/preventive-work-orders/'+physicalPlan+'/asset-binding';
    const bind=(method:'GET'|'PUT',who:FixtureUser,payload?:Record<string,unknown>,target=tenant)=>api.inject({method,url:binder,headers:signed(who,target),payload});
    const candidates=await bind('GET',manager);assert.equal(candidates.statusCode,200,candidates.body);
    assert.ok(candidates.json().assets.some((a:{id:string})=>a.id===physicalAsset.id));
    const binding={assetId:physicalAsset.id,assetVersion:physicalAsset.version,planDigest:candidates.json().planDigest,confirmed:true};
    assert.equal((await bind('PUT',manager,{...binding,assetVersion:physicalAsset.version+1})).statusCode,409);
    assert.equal((await bind('PUT',vendor,binding)).statusCode,403);
    assert.equal((await bind('GET',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const boundAsset=await bind('PUT',manager,binding);assert.equal(boundAsset.statusCode,201,boundAsset.body);
    assert.deepEqual((await bind('GET',manager)).json().binding,boundAsset.json());
    assert.equal((await bind('PUT',manager,binding)).statusCode,200);
    const linked=(method:'GET'|'PUT',day:string,payload?:Record<string,unknown>)=>api.inject({method,url:'/v1/modules/'+slug+'/preventive-work-orders/'+physicalPlan+'/occurrences/'+day,headers:signed(manager),payload});
    const exact=(await linked('GET',physicalDue)).json();
    await databasePool.query('UPDATE module_workflow_items SET version=version+1 WHERE tenant_id=$1 AND id=$2',[tenant,physicalAsset.id]);
    assert.equal((await linked('PUT',physicalDue,{sourceDigest:exact.sourceDigest,internalOrderConfirmed:true})).statusCode,409);
    const current=(await linked('GET',physicalDue)).json();
    const exactCommand={sourceDigest:current.sourceDigest,internalOrderConfirmed:true};
    const paired=await Promise.all([linked('PUT',physicalDue,exactCommand),linked('PUT',physicalDue,exactCommand)]);
    assert.deepEqual(paired.map(r=>r.statusCode).sort(),[200,201],paired.map(r=>r.body).join(' '));
    const native=(await databasePool.query('SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,paired[0].json().workOrderId])).rows[0].data;
    assert.equal(native.assetId,physicalAsset.id);assert.equal(native.assetVersion,physicalAsset.version+1);
    assert.equal((await call('PUT','/'+physicalPlan+'/completions/'+physicalDue,manager,{observation:'Performed synthetic registered gate inspection.'})).statusCode,201);
    const subsequent=(await linked('GET',days(-1))).json();assert.equal(subsequent.canCreate,true);
    const autoPath='/v1/modules/'+slug+'/preventive-work-orders/'+physicalPlan+'/auto-order';
    const auto=(method:'GET'|'PUT',who:FixtureUser,payload?:Record<string,unknown>)=>api.inject({method,url:autoPath,headers:signed(who),payload});
    const automatic=propertyPreventiveWorkOrderService(databasePool);
    assert.equal((await automatic.runAutomaticCycle()).created,0);
    const settings=await auto('GET',reviewer);assert.equal(settings.statusCode,200,settings.body);
    const configure={expectedVersion:0,planDigest:settings.json().planDigest,assetVersion:settings.json().assetVersion,confirmed:true,enabled:true};
    assert.equal((await auto('PUT',manager,configure)).statusCode,403);
    assert.equal((await auto('PUT',vendor,configure)).statusCode,403);
    const enabled=await auto('PUT',reviewer,configure);assert.equal(enabled.statusCode,200,enabled.body);
    assert.equal(enabled.json().enabled,true);
    assert.equal((await auto('PUT',reviewer,configure)).statusCode,409);
    const cycles=await Promise.all([automatic.runAutomaticCycle(),automatic.runAutomaticCycle()]);
    assert.equal(cycles.reduce((sum,cycle)=>sum+cycle.created,0),1);
    const autoReceipt=(await linked('GET',days(-1))).json().receipt;assert.ok(autoReceipt);
    const nativeAuto=(await databasePool.query('SELECT data,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,autoReceipt.workOrderId])).rows[0];
    assert.equal(nativeAuto.data.assetId,physicalAsset.id);assert.equal(nativeAuto.data.assignee,null);assert.equal(nativeAuto.created_by_user_id,reviewer.id);
    assert.equal((await call('PUT','/'+physicalPlan+'/completions/'+days(-1),manager,{observation:'Performed the subsequent synthetic inspection.'})).statusCode,201);
    await databasePool.query('UPDATE module_workflow_items SET version=version+1 WHERE tenant_id=$1 AND id=$2',[tenant,physicalAsset.id]);
    assert.equal((await automatic.runAutomaticCycle()).created,0);
    const renewed=(await auto('GET',reviewer)).json(),renew={...configure,expectedVersion:renewed.config.version,planDigest:renewed.planDigest,assetVersion:renewed.assetVersion};
    assert.equal((await auto('PUT',reviewer,renew)).statusCode,200);
    await databasePool.query("UPDATE tenant_user_module_access SET access_level='viewer' WHERE tenant_id=$1 AND user_id=$2 AND module_id=$3",[tenant,reviewer.id,module.id]);
    assert.equal((await automatic.runAutomaticCycle()).created,0);
    await databasePool.query("UPDATE tenant_user_module_access SET access_level='user' WHERE tenant_id=$1 AND user_id=$2 AND module_id=$3",[tenant,reviewer.id,module.id]);
    const currentAuto=(await auto('GET',reviewer)).json(),disable={...renew,expectedVersion:currentAuto.config.version,planDigest:currentAuto.planDigest,enabled:false};
    assert.equal((await auto('PUT',reviewer,disable)).statusCode,200);
    assert.equal((await automatic.runAutomaticCycle()).created,0);
    await databasePool.query("UPDATE module_workflow_items SET status='retired' WHERE tenant_id=$1 AND id=$2",[tenant,physicalAsset.id]);
    assert.equal((await linked('GET',days(0))).json().status,'asset-unavailable');
    assert.equal((await linked('PUT',days(0),{sourceDigest:subsequent.sourceDigest,internalOrderConfirmed:true})).statusCode,409);
    assert.equal((await linked('GET',physicalDue)).json().receipt.workOrderId,paired[0].json().workOrderId);
    {
    // A physically replaced asset gets a separate explicitly reviewed schedule;
    // the original overdue cadence is neither completed nor rebound.
    const [priorAsset]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:property_asset',title:'Synthetic prior fan',status:'active',
      data:{unitId:unit.id,assetTag:'PRIOR-FAN',locationKind:'unit',locationDetail:'Fan',category:'other',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:null,retiredReason:null,sourceConfirmed:true}}).returning();
    const priorPlan=randomUUID(),priorDue=days(-1);assert.equal((await call('PUT','/'+priorPlan,manager,{...seed,assetLabel:'Prior fan',firstDue:priorDue,intervalDays:7})).statusCode,201);
    const basePath='/v1/modules/'+slug+'/preventive-work-orders/'+priorPlan;
    const scopedCall=(method:'GET'|'PUT'|'POST',path:string,who:FixtureUser,payload?:Record<string,unknown>)=>api.inject({method,url:basePath+path,headers:signed(who),payload});
    const pBind=(await scopedCall('GET','/asset-binding',reviewer)).json();
    assert.equal((await scopedCall('PUT','/asset-binding',reviewer,{assetId:priorAsset.id,assetVersion:priorAsset.version,planDigest:pBind.planDigest,confirmed:true})).statusCode,201);
    assert.equal((await scopedCall('GET','/replacement-plan',reviewer)).statusCode,409);
    const physicalReplacementResponse=await api.inject({method:'POST',url:'/v1/modules/'+slug+'/industry-operations/asset-intake/replacement',headers:signed(reviewer),payload:{requestId:randomUUID(),unitId:unit.id,unitVersion:unit.version,oldAssetId:priorAsset.id,oldVersion:priorAsset.version,reason:'Verified original fan was physically replaced.',replacementConfirmed:true,replacement:{title:'Synthetic replacement fan',assetTag:'NEW-FAN',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:'Physically verified equipment.'}}});
    assert.equal(physicalReplacementResponse.statusCode,201,physicalReplacementResponse.body);
    const review=await scopedCall('GET','/replacement-plan',reviewer);assert.equal(review.statusCode,200,review.body);
    const candidate=review.json().replacement;assert.equal(candidate.id,physicalReplacementResponse.json().receipt.newAssetId);assert.equal(candidate.oldNextDue,priorDue);
    const cmd={newPlanId:randomUUID(),sourceDigest:review.json().sourceDigest,replacementAssetId:candidate.id,replacementAssetVersion:candidate.version,assetLabel:'Replacement fan',firstDue:days(0),confirmed:true};
    assert.equal((await scopedCall('PUT','/replacement-plan',vendor,cmd)).statusCode,403);
    assert.equal((await scopedCall('PUT','/replacement-plan',reviewer,{...cmd,replacementAssetVersion:candidate.version+1})).statusCode,409);
    assert.equal((await scopedCall('POST','/replacement-plan/recover',reviewer,cmd)).statusCode,409);
    const createdPair=await Promise.all([scopedCall('PUT','/replacement-plan',reviewer,cmd),scopedCall('PUT','/replacement-plan',reviewer,cmd)]);
    assert.deepEqual(createdPair.map(r=>r.statusCode).sort(),[200,201],createdPair.map(r=>r.body).join(' '));assert.deepEqual(createdPair[0].json().receipt,createdPair[1].json().receipt);
    assert.equal((await scopedCall('POST','/replacement-plan/recover',reviewer,cmd)).json().receipt.newPlanId,cmd.newPlanId);
    assert.equal((await scopedCall('PUT','/replacement-plan',reviewer,{...cmd,newPlanId:randomUUID()})).statusCode,409);
    const nativeQueue=(await call('GET','',manager)).json().plans;
    assert.equal(nativeQueue.find((p:any)=>p.id===priorPlan).nextDue,priorDue);assert.equal(nativeQueue.find((p:any)=>p.id===priorPlan).superseded,true);
    assert.equal(nativeQueue.find((p:any)=>p.id===cmd.newPlanId).nextDue,days(0));
    assert.equal((await call('PUT','/'+priorPlan+'/completions/'+priorDue,manager,{observation:'This must not complete retired equipment.'})).statusCode,409);
    const newBase='/v1/modules/'+slug+'/preventive-work-orders/'+cmd.newPlanId;
    const replacementOccurrenceDue=await api.inject({method:'GET',url:newBase+'/occurrences/'+days(0),headers:signed(reviewer)});assert.equal(replacementOccurrenceDue.statusCode,200,replacementOccurrenceDue.body);assert.equal(replacementOccurrenceDue.json().canCreate,true);
    const newOrder=await api.inject({method:'PUT',url:newBase+'/occurrences/'+days(0),headers:signed(reviewer),payload:{sourceDigest:replacementOccurrenceDue.json().sourceDigest,internalOrderConfirmed:true}});assert.equal(newOrder.statusCode,201,newOrder.body);
    const actualNew=(await databasePool.query('SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,newOrder.json().workOrderId])).rows[0].data;assert.equal(actualNew.assetId,candidate.id);assert.equal(actualNew.assetVersion,candidate.version);
    }
    {
    const [retiringAsset]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:reviewer.id,moduleSlug:slug,itemType:'industry_v1:property_asset',title:'Decommissioned synthetic alarm',status:'active',data:{unitId:unit.id,assetTag:'DECOMMISSIONED-ALARM',locationKind:'unit',locationDetail:'Fixture alarm',category:'other',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:null,retiredReason:null,sourceConfirmed:true}}).returning();
    const retiringPlan=randomUUID(),retiringDue=days(-1);assert.equal((await call('PUT','/'+retiringPlan,manager,{...seed,assetLabel:'Standalone alarm',firstDue:retiringDue,intervalDays:7})).statusCode,201);
    const retiringBase='/v1/modules/'+slug+'/preventive-work-orders/'+retiringPlan;
    const retiringCall=(method:'GET'|'PUT'|'POST',path:string,who:FixtureUser,payload?:Record<string,unknown>)=>api.inject({method,url:retiringBase+path,headers:signed(who),payload});
    const retiringBinding=(await retiringCall('GET','/asset-binding',reviewer)).json();
    assert.equal((await retiringCall('PUT','/asset-binding',reviewer,{assetId:retiringAsset.id,assetVersion:retiringAsset.version,planDigest:retiringBinding.planDigest,confirmed:true})).statusCode,201);
    assert.equal((await retiringCall('GET','/retirement',reviewer)).statusCode,409);
    const assetRetirement=await api.inject({method:'PATCH',url:'/v1/modules/'+slug+'/industry-operations/'+retiringAsset.id,headers:signed(reviewer),payload:{expectedVersion:retiringAsset.version,status:'retired',data:{retiredReason:'Verified fixture alarm permanently decommissioned.'}}});assert.equal(assetRetirement.statusCode,200,assetRetirement.body);
    const retirementReviewResponse=await retiringCall('GET','/retirement',reviewer);assert.equal(retirementReviewResponse.statusCode,200,retirementReviewResponse.body);
    const retirementCommand={sourceDigest:retirementReviewResponse.json().sourceDigest,assetVersion:assetRetirement.json().version,reason:'Inspection no longer applies to the retired fixture.',confirmed:true};
    assert.equal((await retiringCall('PUT','/retirement',vendor,retirementCommand)).statusCode,403);
    assert.equal((await retiringCall('PUT','/retirement',reviewer,{...retirementCommand,assetVersion:retirementCommand.assetVersion+1})).statusCode,409);
    const retiredPair=await Promise.all([1,2].map(()=>retiringCall('PUT','/retirement',reviewer,retirementCommand)));assert.deepEqual(retiredPair.map(r=>r.statusCode).sort(),[200,201],retiredPair.map(r=>r.body).join('\n'));assert.deepEqual(retiredPair[0].json().receipt,retiredPair[1].json().receipt);
    assert.deepEqual((await retiringCall('POST','/retirement/recover',reviewer,retirementCommand)).json().receipt,retiredPair[0].json().receipt);
    const retiredSchedule=(await call('GET','',manager)).json().plans.find((r:any)=>r.id===retiringPlan);assert.equal(retiredSchedule.retired,true);assert.equal(retiredSchedule.timing,'blocked');assert.equal(retiredSchedule.nextDue,retiringDue);
    assert.equal((await call('PUT','/'+retiringPlan+'/completions/'+retiringDue,manager,{observation:'Retired schedule cannot be completed.'})).statusCode,409);
    assert.equal((await retiringCall('GET','/occurrences/'+retiringDue,reviewer)).json().canCreate,false);
    const equipmentBatch=await db.insert(moduleWorkflowItems).values(['A','B'].map(label=>({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:property_asset',title:'Synthetic batch equipment '+label,status:'active',data:{unitId:unit.id,assetTag:'BOUND-BATCH-'+label,locationKind:'unit',locationDetail:'Synthetic current equipment location',category:'other',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:null,retiredReason:null,sourceConfirmed:true}}))).returning();
    const boundBatchPath='/bound-plan-batches/'+randomUUID(),boundBatch={unitId:unit.id,checkScope:'Inspect the verified batch equipment hardware for observed condition.',intervalDays:14,firstDue:days(0),confirmed:true,
      assets:equipmentBatch.map(a=>({planId:randomUUID(),assetId:a.id,assetVersion:a.version,assetLabel:a.title}))};
    assert.equal((await setupCall('PUT',boundBatchPath,vendor,boundBatch)).statusCode,403);
    assert.equal((await setupCall('POST',boundBatchPath+'/recover',manager,boundBatch)).statusCode,409);
    assert.equal((await setupCall('PUT',boundBatchPath,manager,{...boundBatch,assets:[boundBatch.assets[0],{...boundBatch.assets[1],assetVersion:boundBatch.assets[1].assetVersion+1}]})).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,boundBatch.assets.map(a=>a.planId)])).rowCount,0);
    const boundBatchRace=await Promise.all([setupCall('PUT',boundBatchPath,manager,boundBatch),setupCall('PUT',boundBatchPath,manager,boundBatch)]);
    assert.deepEqual(boundBatchRace.map(r=>r.statusCode).sort(),[200,201],boundBatchRace.map(r=>r.body).join('\n'));assert.deepEqual(boundBatchRace[0].json(),boundBatchRace[1].json());
    const boundBatchProof=boundBatchRace[0].json();assert.equal(boundBatchProof.receipts.length,2);
    for(const entry of boundBatch.assets){const binding=(await setupCall('GET','/'+entry.planId+'/asset-binding',manager)).json().binding,receipt=boundBatchProof.receipts.find((r:{planId:string})=>r.planId===entry.planId);assert.equal(binding.planDigest,receipt.bindingDigest);assert.equal(binding.assetId,entry.assetId);assert.equal(binding.assetVersion,entry.assetVersion);}
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,boundBatch.assets.map(a=>a.planId)])).rowCount,0);
    assert.equal((await setupCall('PUT','/bound-plan-batches/'+randomUUID(),manager,{...boundBatch,assets:boundBatch.assets.map(a=>({...a,planId:randomUUID()}))})).statusCode,409);
    assert.equal((await setupCall('PUT',boundBatchPath,manager,{...boundBatch,checkScope:'Different scope must not overwrite exact batch.'})).statusCode,409);
    assert.equal((await call('PUT','/'+boundBatch.assets[0].planId+'/completions/'+boundBatch.firstDue,manager,{observation:'Actual synthetic inspection of first batch asset was performed.'})).statusCode,201);
    assert.deepEqual((await setupCall('POST',boundBatchPath+'/recover',manager,{...boundBatch,assets:[...boundBatch.assets].reverse()})).json(),boundBatchProof);
    assert.equal((await setupCall('POST',boundBatchPath+'/recover',reviewer,boundBatch)).statusCode,409);
    const [multiPlanUnit]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic second plan location',status:'active',data:{propertyName:'Synthetic property',unitCode:'TEST-2'}}).returning();
    const multiPlanAssets=await db.insert(moduleWorkflowItems).values([unit,multiPlanUnit].map((u,i)=>({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:property_asset',title:'Synthetic multi-plan equipment '+i,status:'active',data:{unitId:u.id,assetTag:'MULTI-PLAN-'+i,locationKind:'unit',locationDetail:'Fictional equipment',category:'other',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'good',conditionNote:null,retiredReason:null,sourceConfirmed:true}}))).returning();
    const multiPlanPath='/multi-location-bound-batches/'+randomUUID(),multiPlanCommand={checkScope:'Inspect actual fictional equipment at two locations.',intervalDays:30,firstDue:days(0),confirmed:true,assets:multiPlanAssets.map((a,i)=>({planId:randomUUID(),assetId:a.id,assetVersion:a.version,assetLabel:a.title,unitId:[unit,multiPlanUnit][i].id,unitVersion:[unit,multiPlanUnit][i].version}))};
    assert.equal((await setupCall('GET','/multi-location-bound-options',vendor)).statusCode,403);
    const multiPlanOptions=await setupCall('GET','/multi-location-bound-options',manager);assert.equal(multiPlanOptions.statusCode,200,multiPlanOptions.body);
    assert.ok(multiPlanCommand.assets.every(a=>multiPlanOptions.json().assets.some((r:any)=>r.id===a.assetId&&r.unitId===a.unitId&&r.unitVersion===a.unitVersion)));
    assert.equal((await setupCall('PUT',multiPlanPath,manager,{...multiPlanCommand,assets:[multiPlanCommand.assets[0],{...multiPlanCommand.assets[1],unitVersion:99}]})).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,multiPlanCommand.assets.map(a=>a.planId)])).rowCount,0);
    const multiPlanProof=await setupCall('PUT',multiPlanPath,manager,multiPlanCommand);assert.equal(multiPlanProof.statusCode,201,multiPlanProof.body);
    for(const e of multiPlanCommand.assets){const r=multiPlanProof.json().receipts.find((x:any)=>x.planId===e.planId);assert.equal(r.unitId,e.unitId);assert.equal(r.unitVersion,e.unitVersion);assert.equal(r.assetId,e.assetId);}
    assert.deepEqual((await setupCall('POST',multiPlanPath+'/recover',manager,multiPlanCommand)).json(),multiPlanProof.json());
    assert.equal((await setupCall('POST',multiPlanPath+'/recover',reviewer,multiPlanCommand)).statusCode,409);



    }

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_preventive_work_order_receipts','hoa_preventive_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await databasePool.query("DELETE FROM activity_feed WHERE tenant_id=ANY($1) AND entity_type='industry_v1:maintenance'",[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
