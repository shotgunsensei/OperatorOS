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
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/preventive-maintenance';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed actual inspection from an exact overdue review records once, preserves follow-up and advances original cadence', async ()=>{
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_PREVENTIVE_EXCEPTIONS_ENABLED:'1'});
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    assert.deepEqual((await call('GET','/missed-exceptions/access',manager)).json(),{enabled:true});
    assert.equal((await call('GET','/missed-exceptions/access',vendor)).statusCode,403);
    const {rows:[clock]}=await databasePool.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today");
    const epoch=Date.parse(clock.today+'T00:00:00Z');
    const days=(ago:number)=>new Date(epoch+ago*86_400_000).toISOString().slice(0,10);
    const id=randomUUID();
    const seed={unitId:unit.id,assetLabel:'Courtyard gate',checkScope:'Inspect the latch and record observed condition.',firstDue:days(-2),intervalDays:14};
    assert.equal((await call('PUT','/'+id,vendor,seed)).statusCode,403);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...seed,firstDue:'2026-02-30'})).statusCode,400);

    assert.equal((await call('PUT','/'+id,manager,seed)).statusCode,201);
    // The common desk excludes unavailable units, a different tenant and future held reviews.
    const [otherUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic other unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning();
    const [foreignUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:outsider.currentTenantId,createdByUserId:outsider.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic foreign unit',status:'active',
      data:{propertyName:'Foreign property',unitCode:'FOREIGN'},
    }).returning();
    const alreadyDue=randomUUID(),held=randomUUID(),wrongTenant=randomUUID(),upcoming=randomUUID(),retired=randomUUID(),advanced=randomUUID();
    const [retiredUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic retired unit',status:'archived',
      data:{propertyName:'Retired property',unitCode:'RETIRED'},
    }).returning();
    for(const [planId,unitId,owner,due] of [
      [alreadyDue,otherUnit.id,tenant,days(-8)],[held,otherUnit.id,tenant,days(-7)],[wrongTenant,foreignUnit.id,outsider.currentTenantId,days(-10)],
      [upcoming,otherUnit.id,tenant,days(0)],[retired,retiredUnit.id,tenant,days(-30)],[advanced,otherUnit.id,tenant,days(11)],
    ]){
      await databasePool.query(`INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,asset_label,check_scope,interval_days,first_due,next_due)
        VALUES ($1,$2,$3,'Synthetic cross-unit asset','Synthetic check scope for this plan',14,$4,$4)`,[owner,planId,unitId,due]);
    }
    for(const [planId,due,reviewDue] of [[alreadyDue,days(-8),days(0)],[held,days(-7),days(2)],[advanced,days(-3),days(-1)]]){
      await databasePool.query('INSERT INTO hoa_preventive_exceptions (tenant_id,plan_id,original_due,review_due,reason) VALUES ($1,$2,$3,$4,$5)',
        [tenant,planId,due,reviewDue,'PRIVATE ORIGINAL FOLLOW-UP REASON']);
    }
    const alertDesk=await call('GET','/missed-exceptions/queue',manager);
    assert.equal(alertDesk.statusCode,200,alertDesk.body);
    assert.equal(alertDesk.headers['cache-control'],'no-store');
    assert.deepEqual(alertDesk.json(),{asOf:days(0),hasMore:false,items:[
      {planId:id,unitId:unit.id,unitLabel:'Synthetic property · TEST-1',assetLabel:'Courtyard gate',dueOn:days(-2),reviewDue:null},
      {planId:alreadyDue,unitId:otherUnit.id,unitLabel:'Synthetic property · TEST-2',assetLabel:'Synthetic cross-unit asset',dueOn:days(-8),reviewDue:days(0)},
    ]});
    assert.ok(!alertDesk.body.includes('PRIVATE ORIGINAL FOLLOW-UP REASON'));
    assert.equal((await call('GET','/missed-exceptions/queue',vendor)).statusCode,403);
    assert.equal((await call('GET','/missed-exceptions/queue',resident)).statusCode,403);
    assert.deepEqual((await call('GET','/missed-exceptions/queue',outsider,undefined,outsider.currentTenantId)).json().items.map((row:{planId:string})=>row.planId),[wrongTenant]);
    const query=(u:string,d:string,r:string)=>'?'+new URLSearchParams({unitId:u,dueOn:d,asOf:days(0),reviewDue:r});
    const exactCurrent='/'+id+'/missed-exceptions'+query(unit.id,days(-2),'none');
    assert.equal((await call('GET',exactCurrent,manager)).statusCode,200);
    assert.equal((await call('GET','/'+alreadyDue+'/missed-exceptions'+query(otherUnit.id,days(-8),days(0)),manager)).statusCode,200);
    assert.equal((await call('GET','/'+alreadyDue+'/missed-exceptions'+query(unit.id,days(-8),days(0)),manager)).statusCode,409);
    assert.equal((await call('GET','/'+alreadyDue+'/missed-exceptions'+query(otherUnit.id,days(-8),'none'),manager)).statusCode,409);
    assert.equal((await call('GET','/'+held+'/missed-exceptions'+query(otherUnit.id,days(-7),days(2)),manager)).statusCode,409);
    assert.equal((await call('GET','/'+wrongTenant+'/missed-exceptions'+query(foreignUnit.id,days(-10),'none'),manager)).statusCode,404);
    assert.equal((await call('GET','/'+id+'/missed-exceptions?unitId='+unit.id,manager)).statusCode,400);
    const path='/'+id+'/missed-exceptions/'+days(-2);
    const payload={reviewDue:days(3),reason:'Documented internal inspection follow-up.'};
    assert.equal((await call('PUT',path,vendor,payload)).statusCode,403);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',resident)).statusCode,403);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',path,manager,{...payload,reviewDue:days(0)})).statusCode,409);
    const results=await Promise.all([call('PUT',path,manager,payload),call('PUT',path,manager,payload)]);
    assert.deepEqual(results.map(item=>item.statusCode).sort(),[200,201],results.map(item=>item.body).join('\n'));
    assert.deepEqual(results[0].json(),results[1].json());
    const receiptRead=await call('GET',path+'?unitId='+unit.id,manager);
    assert.equal(receiptRead.statusCode,200,receiptRead.body);
    assert.equal(receiptRead.headers['cache-control'],'no-store');
    assert.deepEqual(receiptRead.json(),results[0].json());
    assert.equal((await call('GET',path+'?unitId='+otherUnit.id,manager)).statusCode,404);
    assert.equal((await call('GET',path+'?reason=private',manager)).statusCode,400);
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);

    assert.equal((await call('GET',exactCurrent,manager)).statusCode,409);
    assert.deepEqual((await call('GET','/missed-exceptions/queue',manager)).json().items.map((row:{planId:string})=>row.planId),[alreadyDue]);
    assert.equal((await call('PUT',path,manager,{...payload,reviewDue:days(4)})).statusCode,409);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',manager)).json().currentDue,days(-2));
    // A new future hold blocks the now-stale queue basis, but the unchanged original inspection desk still works.
    const inspectFromReview=(planId:string,dueOn:string)=>'/'+planId+'/missed-exceptions/'+dueOn+'/inspection-completion';
    const observation='Observed a loose light cover during the inspection. Repair is still needed.';
    const actual={unitId:otherUnit.id,asOf:days(0),reviewDue:days(0),inspectionPerformed:true,observation};
    assert.equal((await call('PUT',inspectFromReview(id,days(-2)),manager,{...actual,unitId:unit.id,reviewDue:null})).statusCode,409);
    const completed=await call('PUT','/'+id+'/completions/'+days(-2),manager,{observation:'Observed clean operation and no loose latch hardware.'});
    assert.equal(completed.statusCode,201,completed.body);
    assert.equal(completed.json().plan.nextDue,days(12));
    const history=(await call('GET','/'+id+'/missed-exceptions',manager)).json();
    assert.deepEqual(history.exceptions,[results[0].json()]);
    assert.equal(history.currentDue,days(12));
    assert.deepEqual((await call('GET',path,manager)).json(),results[0].json());
    assert.equal((await call('GET','/'+id+'/missed-exceptions/'+days(-1),manager)).statusCode,404);

    assert.equal((await call('PUT','/'+id+'/missed-exceptions/'+days(-1),manager,payload)).statusCode,409);
    const exactInspection=inspectFromReview(alreadyDue,days(-8));
    const readInspection=exactInspection+'?'+new URLSearchParams({unitId:otherUnit.id,asOf:days(0),reviewDue:days(0)});
    assert.equal((await call('GET',readInspection,manager)).statusCode,404);
    assert.equal((await call('PUT',exactInspection,manager,{...actual,inspectionPerformed:false})).statusCode,400);
    assert.equal((await call('PUT',exactInspection,vendor,actual)).statusCode,403);
    assert.equal((await call('PUT',exactInspection,resident,actual)).statusCode,403);
    assert.equal((await call('PUT',exactInspection,outsider,actual,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',exactInspection,manager,{...actual,unitId:unit.id})).statusCode,409);
    assert.equal((await call('PUT',exactInspection,manager,{...actual,asOf:days(-1)})).statusCode,409);
    assert.equal((await call('PUT',exactInspection,manager,{...actual,reviewDue:null})).statusCode,409);
    assert.equal((await call('PUT',inspectFromReview(retired,days(-30)),manager,{...actual,unitId:retiredUnit.id,reviewDue:null})).statusCode,404);
    assert.equal((await call('PUT',inspectFromReview(held,days(-7)),manager,{...actual,reviewDue:days(2)})).statusCode,409);
    const existing=await call('GET','/'+alreadyDue+'/missed-exceptions'+query(otherUnit.id,days(-8),days(0)),manager);
    assert.equal(existing.json().inspectionInstructions,'Synthetic check scope for this plan');
    const exactReceipts=await Promise.all([call('PUT',exactInspection,manager,actual),call('PUT',exactInspection,manager,actual)]);
    assert.deepEqual(exactReceipts.map(r=>r.statusCode).sort(),[200,201],exactReceipts.map(r=>r.body).join('\n'));
    const originalDone=exactReceipts.find(r=>r.statusCode===201)!.json(),replayed=exactReceipts.find(r=>r.statusCode===200)!.json();
    assert.deepEqual(replayed,{...originalDone,created:false});
    assert.equal(originalDone.created,true);
    assert.deepEqual(originalDone.check,{dueOn:days(-8),completedAt:originalDone.check.completedAt,observation});
    assert.equal(originalDone.plan.nextDue,days(6));
    const inspectionRead=await call('GET',readInspection,manager);
    assert.equal(inspectionRead.statusCode,200,inspectionRead.body);
    assert.equal(inspectionRead.headers['cache-control'],'no-store');
    assert.deepEqual(inspectionRead.json(),{check:originalDone.check,
      plan:{id:originalDone.plan.id,unitId:originalDone.plan.unitId,nextDue:originalDone.plan.nextDue}});
    assert.equal((await call('GET',readInspection+'&observation=private',manager)).statusCode,400);
    assert.equal((await call('GET',readInspection.replace(otherUnit.id,unit.id),manager)).statusCode,404);
    assert.equal((await call('GET',readInspection.replace('asOf='+days(0),'asOf='+days(-1)),manager)).statusCode,404);
    assert.equal((await call('GET',readInspection.replace('reviewDue='+days(0),'reviewDue=none'),manager)).statusCode,404);
    assert.equal((await call('GET',readInspection,vendor)).statusCode,403);
    assert.equal((await call('GET',readInspection,resident)).statusCode,403);
    assert.equal((await call('GET',readInspection,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const completionHistory=(await call('GET','/'+alreadyDue+'/completions',manager)).json();
    assert.deepEqual(completionHistory.checks,[originalDone.check]);
    const exactHistory=(await call('GET','/'+alreadyDue+'/missed-exceptions',manager)).json();
    assert.deepEqual(exactHistory.exceptions,existing.json().exceptions);
    assert.equal(exactHistory.currentDue,days(6));
    assert.equal((await call('PUT',exactInspection,manager,{...actual,observation:observation+' Different retry.'})).statusCode,409);
    await databasePool.query("UPDATE tenant_user_module_access SET access_level='manager' WHERE tenant_id=$1 AND user_id=$2 AND module_id=$3",
      [tenant,reviewer.id,module.id]);
    assert.equal((await call('GET','/missed-exceptions/queue',reviewer)).statusCode,200);
    const otherManagerRead=await call('GET',path,reviewer);
    assert.equal(otherManagerRead.statusCode,404);
    assert.ok(!otherManagerRead.body.includes(payload.reason));
    const count=await databasePool.query<{total:number}>(`SELECT COUNT(*)::integer AS total FROM hoa_preventive_exceptions
      WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date`,[tenant,id,days(-2)]);
    assert.equal(count.rows[0].total,1);

    assert.equal((await call('PUT',exactInspection,reviewer,actual)).statusCode,409);
    const notOwner=await call('GET',readInspection,reviewer);
    assert.equal(notOwner.statusCode,404);
    assert.ok(!notOwner.body.includes(observation));
    const noReview=randomUUID(),noReviewDue=days(-4);
    assert.equal((await call('PUT','/'+noReview,manager,{...seed,firstDue:noReviewDue})).statusCode,201);
    assert.equal((await call('PUT',inspectFromReview(noReview,noReviewDue),manager,{...actual,unitId:unit.id,reviewDue:null})).statusCode,201);
    assert.deepEqual((await call('GET','/missed-exceptions/queue',manager)).json().items,[]);
    // Schedule two overdue occurrences with different original dates in a single native transaction.
    const cohortIds=[randomUUID(),randomUUID(),randomUUID()],cohort='/missed-exceptions/cohorts';
    const selected=cohortIds.map((planId,index)=>({planId,unitId:index===1?otherUnit.id:unit.id,dueOn:days(-5-index)}));
    for(const row of selected)assert.equal((await call('PUT','/'+row.planId,manager,{...seed,unitId:row.unitId,firstDue:row.dueOn})).statusCode,201);
    const previewBody={asOf:days(0),rows:selected};
    assert.equal((await call('POST',cohort+'/review',resident,previewBody)).statusCode,403);
    assert.equal((await call('POST',cohort+'/review',outsider,previewBody,outsider.currentTenantId)).statusCode,409);
    const preview=await call('POST',cohort+'/review',manager,previewBody);
    assert.equal(preview.statusCode,200,preview.body);
    const draft=(rows:Array<{planId:string;unitId:string;dueOn:string;sourceDigest:string}>)=>({asOf:days(0),reviewDue:days(5),reason:'Schedule a shared review of these overdue assets.',
      rows:rows.map(({planId,unitId,dueOn,sourceDigest})=>({planId,unitId,dueOn,sourceDigest})),internalFollowupsConfirmed:true});
    await databasePool.query('UPDATE module_workflow_items SET version=version+1 WHERE tenant_id=$1 AND id=$2',[tenant,otherUnit.id]);
    assert.equal((await call('PUT',cohort,manager,draft(preview.json().rows))).statusCode,409);
    const countCohort=async()=> (await databasePool.query<{total:number}>('SELECT count(*)::int AS total FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[])',[tenant,cohortIds])).rows[0].total;
    assert.equal(await countCohort(),0);
    const fresh=await call('POST',cohort+'/review',manager,previewBody);
    assert.equal(fresh.statusCode,200,fresh.body);
    assert.equal((await call('PUT','/'+selected[2].planId+'/missed-exceptions/'+selected[2].dueOn,manager,payload)).statusCode,201);
    assert.equal((await call('PUT',cohort,manager,draft(fresh.json().rows))).statusCode,409);
    assert.equal(await countCohort(),1);
    const pair=await call('POST',cohort+'/review',manager,{...previewBody,rows:selected.slice(0,2)});
    assert.equal(pair.statusCode,200,pair.body);
    const pairDraft=draft(pair.json().rows);
    assert.equal((await call('POST',cohort+'/recover',manager,pairDraft)).statusCode,409);
    const cohortResult=await call('PUT',cohort,manager,pairDraft);
    assert.equal(cohortResult.statusCode,201,cohortResult.body);
    assert.equal(cohortResult.json().receipts.length,2);
    assert.deepEqual(cohortResult.json().receipts.map((r:{originalDue:string})=>r.originalDue).sort(),selected.slice(0,2).map(r=>r.dueOn).sort());
    const cohortReplay=await call('PUT',cohort,manager,pairDraft);
    assert.equal(cohortReplay.statusCode,200,cohortReplay.body);
    assert.deepEqual(cohortReplay.json(),{...cohortResult.json(),created:false});
    const cohortRead=await call('POST',cohort+'/recover',manager,pairDraft);
    assert.equal(cohortRead.statusCode,200,cohortRead.body);
    assert.deepEqual(cohortRead.json(),cohortReplay.json());
    assert.equal((await call('POST',cohort+'/recover',reviewer,pairDraft)).statusCode,409);
    assert.equal((await call('POST',cohort+'/recover',manager,{...pairDraft,reason:'Changed review reason.'})).statusCode,409);
    assert.equal(await countCohort(),3);
    const native=await databasePool.query<{plan_id:string;next_due:string;completed:boolean}>(`SELECT p.plan_id,p.next_due::text,
      EXISTS(SELECT 1 FROM hoa_preventive_completions c WHERE c.tenant_id=p.tenant_id AND c.plan_id=p.plan_id) AS completed
      FROM hoa_preventive_plans p WHERE p.tenant_id=$1 AND p.plan_id=ANY($2::uuid[])`,[tenant,cohortIds]);
    assert.ok(native.rows.every(r=>r.next_due===selected.find(s=>s.planId===r.plan_id)?.dueOn&&!r.completed));
    assert.deepEqual((await call('GET','/missed-exceptions/queue',manager)).json().items,[]);
    const finishedIds=[randomUUID(),randomUUID()],round='/missed-exceptions/completion-round';
    const roundRows=finishedIds.map((planId,i)=>({planId,unitId:i===0?unit.id:otherUnit.id,dueOn:days(-3-i),reviewDue:i===0?null:days(0)}));
    for(const row of roundRows)assert.equal((await call('PUT','/'+row.planId,manager,{...seed,unitId:row.unitId,firstDue:row.dueOn})).statusCode,201);
    await databasePool.query(`INSERT INTO hoa_preventive_exceptions(tenant_id,plan_id,original_due,review_due,reason,recorded_by) VALUES($1,$2,$3::date,$4::date,$5,$6)`,
      [tenant,roundRows[1].planId,roundRows[1].dueOn,days(0),'Synthetic retained follow-up now due.',manager.id]);
    const roundReview={asOf:days(0),rows:roundRows};
    assert.equal((await call('POST',round+'/review',resident,roundReview)).statusCode,403);
    const reviewedRound=await call('POST',round+'/review',manager,roundReview);assert.equal(reviewedRound.statusCode,200,reviewedRound.body);
    const roundCommand={asOf:days(0),eachPerformedConfirmed:true,rows:reviewedRound.json().rows.map((r:any,i:number)=>({planId:r.planId,unitId:r.unitId,dueOn:r.dueOn,reviewDue:r.reviewDue,sourceDigest:r.sourceDigest,observation:'Separate physically performed inspection '+i}))};
    assert.equal((await call('POST',round+'/recover',manager,roundCommand)).statusCode,409);
    assert.equal((await call('PUT',round,manager,{...roundCommand,rows:[roundCommand.rows[0],{...roundCommand.rows[1],sourceDigest:'0'.repeat(64)}]})).statusCode,409);
    for(const row of roundRows)assert.equal((await call('GET','/'+row.planId+'/completions',manager)).json().checks.length,0);
    const completedRound=await Promise.all([call('PUT',round,manager,roundCommand),call('PUT',round,manager,roundCommand)]);
    assert.deepEqual(completedRound.map(r=>r.statusCode).sort(),[200,201],completedRound.map(r=>r.body).join('\n'));
    const firstRound=completedRound.find(r=>r.statusCode===201)!.json(),againRound=completedRound.find(r=>r.statusCode===200)!.json();assert.deepEqual(againRound,{...firstRound,created:false});
    assert.deepEqual((await call('POST',round+'/recover',manager,roundCommand)).json(),againRound);
    assert.equal((await call('POST',round+'/recover',reviewer,roundCommand)).statusCode,409);
    for(const row of roundRows){const check=(await call('GET','/'+row.planId+'/completions',manager)).json().checks;assert.equal(check.length,1);assert.equal(check[0].dueOn,row.dueOn);}
    const retainedFollowup=(await call('GET','/'+roundRows[1].planId+'/missed-exceptions',manager)).json();assert.equal(retainedFollowup.exceptions[0].reviewDue,days(0));assert.equal(retainedFollowup.currentDue,days(10));
    const work=await databasePool.query<{total:number}>(`SELECT count(*)::int AS total FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:maintenance'`,[tenant,slug]);
    assert.equal(work.rows[0]?.total,0);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_preventive_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
