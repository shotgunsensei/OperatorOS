import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyArcConditionSchema,verifyPropertyArcConditionSchema} from '../../src/lib/industry/property-arc-condition.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyArcSchema} from '../../src/lib/industry/property-arc.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/architectural-conditions';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('ARC condition follow-through preserves exact approved unit and immutable reinspection receipts', async ()=>{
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
  await applyPropertyArcSchema(databasePool);
  await applyPropertyArcConditionSchema(databasePool);
  await applyPropertyArcConditionSchema(databasePool);
  await verifyPropertyArcConditionSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<7;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,alternate,replacement]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,alternate,replacement].map(user=>({
      tenantId:tenant,userId:user.id,role:user===vendor?'member' as const:'admin' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,alternate,replacement].map(user=>({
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_ARC_CONDITIONS_ENABLED:'1'});
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const eligibility=await call('GET','/access',manager);
    assert.deepEqual(eligibility.json(),{enabled:true});
    assert.equal(eligibility.headers['cache-control'],'no-store');
    assert.equal((await call('GET','/access',vendor)).statusCode,403);

    const ownership=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/primary-owner-ledger/'+unit.id+'/transfers/'+randomUUID(),
      headers:signed(manager),payload:{ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true}});
    assert.equal(ownership.statusCode,201,ownership.body);
    const caseId=randomUUID(),arc='/v1/modules/'+slug+'/architectural-review/'+caseId;
    const flow=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>)=>
      api.inject({method,url:arc+path,payload,headers:signed(user)});
    const first=await flow('PUT','/drafts/'+randomUUID(),manager,{unitId:unit.id,title:'Synthetic porch review',
      summary:'A fictional proposed change requires an internal review.',expectedRevision:null,amendmentReason:null});
    assert.equal(first.statusCode,201,first.body);
    assert.deepEqual((await call('GET','',manager)).json().sources,[]);
    assert.equal((await flow('PUT','/revisions/1/assign',manager,{reviewerId:reviewer.id})).statusCode,200);
    const draft=(await flow('GET','',reviewer)).json().current;
    const recommendation=await flow('PUT','/revisions/1/decide',reviewer,{digest:draft.digest,outcome:'recommended',
      reason:'Fit for this fictional internal recommendation.',internalOnlyConfirmed:true});
    assert.equal(recommendation.statusCode,200,recommendation.body);
    const [source]=(await call('GET','',manager)).json().sources;
    assert.equal(source.unitId,unit.id);
    assert.equal(source.decisionHash,recommendation.json().decisionHash);
    const {rows:[clock]}=await databasePool.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today");
    const day=(delta:number)=>new Date(Date.parse(clock.today+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
    const id=randomUUID(),path='/'+id;
    const body={caseId,revision:1,decisionHash:source.decisionHash,title:'Synthetic finish check',directive:'Inspect the fictional finish and retain evidence.',
      inspectorId:alternate.id,dueOn:day(7),internalOnlyConfirmed:true};
    assert.equal((await call('PUT',path,manager,{...body,decisionHash:'0'.repeat(64)})).statusCode,409);
    for(const conflict of [manager,reviewer,resident,vendor])
      assert.equal((await call('PUT',path,manager,{...body,inspectorId:conflict.id})).statusCode,409);
    assert.equal((await call('PUT',path,alternate,body)).statusCode,404);
    const opened=await call('PUT',path,manager,body);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.equal(opened.json().unitId,unit.id);
    assert.deepEqual((await call('PUT',path,manager,body)).json(),opened.json());
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,reviewer)).statusCode,404);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const dueToday=randomUUID();
    assert.equal((await call('PUT','/'+dueToday,manager,{...body,title:'Synthetic same-day condition',dueOn:day(0)})).statusCode,201);
    const queue=await call('GET','',alternate);
    assert.equal(queue.statusCode,200,queue.body);
    assert.deepEqual(queue.json().dueQueue.map((row:{id:string;window:string})=>[row.id,row.window]),[[dueToday,'today'],[id,'upcoming']]);
    assert.doesNotMatch(JSON.stringify(queue.json().dueQueue),/directive|inspectorId|recordedBy|Synthetic finish needs/);
    assert.deepEqual((await call('GET','',manager)).json().dueQueue,[]);
    assert.deepEqual((await call('GET','',reviewer)).json().conditions,[]);
    assert.deepEqual((await call('GET','',outsider,undefined,outsider.currentTenantId)).json().dueQueue,[]);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    const checked=(await call('GET',path,alternate)).json();
    assert.equal(checked.canInspect,true);
    const evidence={expectedCount:0,snapshotDigest:checked.condition.digest,inspectedOn:day(0),outcome:'needs_reinspection',
      nextDue:day(9),referenceCode:'SYNTHETIC-FINDING-1',finding:'Fictional finish needs another inspection.',internalOnlyConfirmed:true};
    const inspect=(key:string,user:FixtureUser,data:Record<string,unknown>)=>call('PUT',path+'/inspections/'+key,user,data);
    assert.equal((await inspect(randomUUID(),manager,evidence)).statusCode,404);
    assert.equal((await inspect(randomUUID(),alternate,{...evidence,nextDue:null})).statusCode,400);
    assert.equal((await inspect(randomUUID(),alternate,{...evidence,inspectedOn:day(1)})).statusCode,409);
    const key=randomUUID();
    const firstCheck=await inspect(key,alternate,evidence);
    assert.equal(firstCheck.statusCode,201,firstCheck.body);
    assert.equal(firstCheck.json().scheduledDue,day(7));
    assert.match(firstCheck.json().receiptHash,/^[a-f0-9]{64}$/);
    assert.deepEqual((await inspect(key,alternate,evidence)).json(),firstCheck.json());
    assert.equal((await inspect(randomUUID(),alternate,evidence)).statusCode,409);
    const next=(await call('GET',path,alternate)).json();
    assert.equal(next.condition.nextDue,day(9));
    const dateRevisionPath=path+'/reinspection-date/'+randomUUID();
    const dateCommand={expectedCount:1,attemptId:firstCheck.json().id,attemptHash:firstCheck.json().receiptHash,snapshotDigest:next.condition.digest,
      oldDueOn:day(9),newDueOn:day(12),reason:'Verified separate internal officer scheduling constraint.',internalOnlyConfirmed:true};
    assert.equal((await call('GET',path,manager)).json().canReschedule,true);
    assert.equal((await call('PUT',dateRevisionPath,alternate,dateCommand)).statusCode,404);
    assert.equal((await call('PUT',dateRevisionPath,manager,{...dateCommand,snapshotDigest:'f'.repeat(64)})).statusCode,409);
    assert.equal((await call('POST',dateRevisionPath+'/recover',manager,dateCommand)).statusCode,409);
    const datePair=await Promise.all([1,2].map(()=>call('PUT',dateRevisionPath,manager,dateCommand)));
    assert.deepEqual(datePair.map(r=>r.statusCode).sort(),[200,201],datePair.map(r=>r.body).join(' '));
    assert.deepEqual(datePair[0].json(),datePair[1].json());
    const updatedDue=(await call('GET',path,alternate)).json();
    assert.equal(updatedDue.condition.nextDue,day(12));assert.deepEqual(updatedDue.attempts[0],firstCheck.json());
    assert.equal(updatedDue.dateRevisionHistory,undefined);
    assert.equal((await inspect(randomUUID(),alternate,{...evidence,expectedCount:1,snapshotDigest:next.condition.digest,outcome:'satisfied_internally',nextDue:null})).statusCode,409);
    const final={...evidence,expectedCount:1,snapshotDigest:updatedDue.condition.digest,outcome:'satisfied_internally',nextDue:null,
      referenceCode:'SYNTHETIC-FINDING-2',finding:'Fictional internal reinspection complete.'};
    const checkedTwice=await Promise.all([1,2].map(()=>inspect(randomUUID(),alternate,final)));
    assert.deepEqual(checkedTwice.map(r=>r.statusCode).sort(),[201,409],checkedTwice.map(r=>r.body).join('\n'));
    const archive=(await call('GET',path,manager)).json();
    assert.equal(archive.condition.state,'satisfied');
    assert.equal(archive.canInspect,false);
    assert.deepEqual(archive.attempts[1],firstCheck.json());
    assert.equal(archive.attempts[0].scheduledDue,day(12));
    assert.equal(archive.dateRevisionHistory.length,1);assert.equal(archive.dateRevisionHistory[0].oldDueOn,day(9));
    assert.equal(archive.canReschedule,undefined);
    assert.deepEqual((await call('POST',dateRevisionPath+'/recover',manager,dateCommand)).json(),datePair[0].json());
    assert.equal((await call('PUT',path+'/reinspection-date/'+randomUUID(),manager,dateCommand)).statusCode,409);

    assert.deepEqual((await call('GET','',alternate)).json().dueQueue.map((row:{id:string})=>row.id),[dueToday]);
    const planPath='/plans/'+randomUUID();
    const conditions=[{title:'Fictional railing inspection',directive:'Review the independent railing condition.',inspectorId:alternate.id,dueOn:day(2)},
      {title:'Fictional drainage inspection',directive:'Review the independent drainage condition.',inspectorId:alternate.id,dueOn:day(3)}];
    const plan={caseId,revision:1,decisionHash:source.decisionHash,conditions,internalOnlyConfirmed:true};
    const before=(await call('GET','',manager)).json().conditions.length;
    assert.equal((await call('PUT',planPath,manager,{...plan,conditions:[conditions[0],{...conditions[1],inspectorId:reviewer.id}]})).statusCode,409);
    assert.equal((await call('GET','',manager)).json().conditions.length,before);
    assert.equal((await call('PUT',planPath,vendor,plan)).statusCode,403);
    assert.equal((await call('PUT',planPath,outsider,plan,outsider.currentTenantId)).statusCode,404);
    const saved=await call('PUT',planPath,manager,plan);
    assert.equal(saved.statusCode,201,saved.body);
    const original=saved.json().conditions;
    assert.equal(original.length,2);assert.equal(original[0].unitId,unit.id);
    assert.equal(original[0].sourceHash,source.decisionHash);
    assert.deepEqual((await call('PUT',planPath,manager,plan)).json().conditions,original);
    assert.equal((await call('PUT',planPath,manager,{...plan,conditions:[...conditions,{...conditions[1],title:'Extended scope'}]})).statusCode,409);
    assert.equal((await call('PUT',planPath,manager,{...plan,conditions:[conditions[0],{...conditions[1],dueOn:day(4)}]})).statusCode,409);
    assert.equal((await call('PUT','/plans/'+randomUUID(),manager,plan)).statusCode,409);
    assert.equal((await call('GET','',manager)).json().conditions.length,before+2);
    const assignedPlan=(await call('GET','',alternate)).json().dueQueue;
    assert.ok(original.every((row:{id:string})=>assignedPlan.some((due:{id:string})=>due.id===row.id)));
    const planDetail=(await call('GET','/'+original[0].id,alternate)).json(),secondDetail=(await call('GET','/'+original[1].id,alternate)).json();
    const visit={entries:[{conditionId:original[0].id,attemptId:randomUUID(),inspection:{...final,expectedCount:0,snapshotDigest:planDetail.condition.digest,referenceCode:'PLAN-INSPECTION-1'}},
      {conditionId:original[1].id,attemptId:randomUUID(),inspection:{...evidence,expectedCount:0,snapshotDigest:secondDetail.condition.digest,referenceCode:'PLAN-INSPECTION-2'}}]};
    assert.equal((await call('PUT','/visit-inspections',manager,visit)).statusCode,404);
    assert.equal((await call('PUT','/visit-inspections',alternate,{entries:[visit.entries[0],{...visit.entries[1],inspection:{...visit.entries[1].inspection,snapshotDigest:'0'.repeat(64)}}]})).statusCode,409);
    assert.equal((await call('GET','/'+original[0].id,manager)).json().condition.state,'pending');
    const visitSaved=await call('PUT','/visit-inspections',alternate,visit);
    assert.equal(visitSaved.statusCode,201,visitSaved.body);assert.equal(visitSaved.json().receipts.length,2);
    assert.equal((await call('GET','/'+original[0].id,manager)).json().condition.state,'satisfied');
    assert.equal((await call('GET','/'+original[1].id,manager)).json().condition.state,'reinspection_due');
    for(const e of visit.entries)assert.equal((await call('GET','/'+e.conditionId,alternate)).json().attempts[0].id,e.attemptId);
    assert.equal((await call('PUT','/visit-inspections',alternate,visit)).statusCode,409);
    const [unit2]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic second unit',status:'active',data:{propertyName:'Synthetic property',unitCode:'TEST-2'}}).returning();
    const case2=randomUUID(),arc2='/v1/modules/'+slug+'/architectural-review/'+case2;
    const secondDraft=await api.inject({method:'PUT',url:arc2+'/drafts/'+randomUUID(),headers:signed(manager),payload:{unitId:unit2.id,title:'Synthetic second architectural review',summary:'Fictional separate proposed construction review.',expectedRevision:null,amendmentReason:null}});
    assert.equal(secondDraft.statusCode,201,secondDraft.body);
    assert.equal((await api.inject({method:'PUT',url:arc2+'/revisions/1/assign',headers:signed(manager),payload:{reviewerId:reviewer.id}})).statusCode,200);
    const current2=(await api.inject({method:'GET',url:arc2,headers:signed(reviewer)})).json().current;
    const recommended2=await api.inject({method:'PUT',url:arc2+'/revisions/1/decide',headers:signed(reviewer),payload:{digest:current2.digest,outcome:'recommended',reason:'Independent second fictional recommendation.',internalOnlyConfirmed:true}});
    assert.equal(recommended2.statusCode,200,recommended2.body);
    const condition2=randomUUID();const opened2=await call('PUT','/'+condition2,manager,{...body,caseId:case2,decisionHash:recommended2.json().decisionHash,title:'Synthetic second condition',dueOn:day(0)});
    assert.equal(opened2.statusCode,201,opened2.body);
    const currentA=(await call('GET','/'+dueToday,alternate)).json().condition,currentB=(await call('GET','/'+condition2,alternate)).json().condition;
    const round={entries:[{conditionId:dueToday,attemptId:randomUUID(),inspection:{...final,expectedCount:0,snapshotDigest:currentA.digest,referenceCode:'ROUND-ONE'}},{conditionId:condition2,attemptId:randomUUID(),inspection:{...evidence,expectedCount:0,snapshotDigest:currentB.digest,referenceCode:'ROUND-TWO'}}]};
    assert.equal((await call('PUT','/inspection-round',manager,round)).statusCode,404);
    assert.equal((await call('PUT','/inspection-round',vendor,round)).statusCode,403);
    assert.equal((await call('PUT','/inspection-round',outsider,round,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT','/inspection-round',alternate,{entries:[round.entries[0],{...round.entries[1],inspection:{...round.entries[1].inspection,snapshotDigest:'0'.repeat(64)}}]})).statusCode,409);
    assert.equal((await call('GET','/'+dueToday,alternate)).json().attempts.length,0);
    const fieldRound=await Promise.all([call('PUT','/inspection-round',alternate,round),call('PUT','/inspection-round',alternate,round)]);
    assert.deepEqual(fieldRound.map(r=>r.statusCode).sort(),[200,201],fieldRound.map(r=>r.body).join('\n'));
    assert.deepEqual(fieldRound[0].json().receipts,fieldRound[1].json().receipts);
    assert.equal((await call('GET','/'+dueToday,alternate)).json().condition.state,'satisfied');
    assert.equal((await call('GET','/'+condition2,alternate)).json().condition.state,'reinspection_due');
    assert.equal((await call('PUT','/inspection-round',alternate,{entries:[round.entries[0],{...round.entries[1],attemptId:randomUUID()}]})).statusCode,409);
    assert.equal((await call('GET','/'+condition2,alternate)).json().attempts.length,1);
    const reassignedId=randomUUID(),reassignedPath='/'+reassignedId;
    assert.equal((await call('PUT',reassignedPath,manager,{...body,title:'Synthetic replacement inspector work'})).statusCode,201);
    const basis=(await call('GET',reassignedPath,manager)).json(),transferPath=reassignedPath+'/inspector-reassignments/'+randomUUID();
    assert.equal(basis.canReassign,true);assert.equal(basis.previousInspectorId,alternate.id);
    const command={previousInspectorId:alternate.id,inspectorId:replacement.id,snapshotDigest:basis.condition.digest,reason:'Original inspector unavailable for internal visit.',confirmed:true};
    assert.equal((await call('PUT',transferPath,alternate,command)).statusCode,404);
    assert.equal((await call('PUT',transferPath,reviewer,command)).statusCode,404);
    assert.equal((await call('PUT',transferPath,manager,{...command,inspectorId:reviewer.id})).statusCode,409);
    assert.equal((await call('PUT',transferPath,manager,{...command,snapshotDigest:'0'.repeat(64)})).statusCode,409);
    const transfers=await Promise.all([call('PUT',transferPath,manager,command),call('PUT',transferPath,manager,command)]);
    assert.deepEqual(transfers.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(transfers[0].json(),transfers[1].json());
    assert.equal(transfers[0].json().dueOn,body.dueOn);assert.equal(transfers[0].json().sourceHash,source.decisionHash);
    assert.equal((await call('GET',reassignedPath,alternate)).statusCode,404);
    assert.equal((await call('GET',transferPath,replacement)).statusCode,404);
    assert.deepEqual((await call('GET',transferPath,manager)).json(),transfers[0].json());
    assert.doesNotMatch(transfers[0].body,/Original inspector unavailable/);
    const replacementBasis=(await call('GET',reassignedPath,replacement)).json();assert.equal(replacementBasis.canInspect,true);assert.equal(replacementBasis.condition.count,0);
    assert.equal(replacementBasis.condition.digest,transfers[0].json().newDigest);
    assert.equal((await call('PUT',reassignedPath+'/inspections/'+randomUUID(),alternate,{...final,expectedCount:0,snapshotDigest:basis.condition.digest})).statusCode,404);
    assert.equal((await call('PUT',reassignedPath+'/inspections/'+randomUUID(),replacement,{...final,expectedCount:0,snapshotDigest:replacementBasis.condition.digest})).statusCode,201);
    const after=(await call('GET',reassignedPath,manager)).json();assert.equal(after.condition.state,'satisfied');assert.equal(after.reassignmentHistory.length,1);
    assert.deepEqual((await call('GET',transferPath,manager)).json(),transfers[0].json());
    assert.equal((await call('PUT',reassignedPath+'/inspector-reassignments/'+randomUUID(),manager,{...command,previousInspectorId:replacement.id,inspectorId:alternate.id,snapshotDigest:after.condition.digest})).statusCode,409);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=now() WHERE tenant_id=$1 AND id=$2',[tenant,unit2.id]);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=now() WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    assert.deepEqual((await call('GET','',alternate)).json().dueQueue,[]);
    assert.deepEqual((await call('GET','',alternate)).json().conditions,[]);
    assert.equal((await call('GET','/'+dueToday,alternate)).statusCode,404);
    assert.equal((await call('GET',path,manager)).json().attempts.length,2);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_arc_conditions','hoa_arc_cases','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
