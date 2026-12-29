import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess, users as accounts } from '../../src/schema.js';
import { applyPropertyCasesSchema, applyPropertyCaseFollowupSchema, verifyPropertyCaseFollowupSchema } from '../../src/lib/industry/property-cases-db.js';
import { applyPropertyVendorWorkSchema } from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/private-cases';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('private HOA case supports exact reviewer return and manager handoff without disclosing evidence', async ()=>{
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
  await applyPropertyVendorWorkSchema(databasePool);
  await applyPropertyCaseFollowupSchema(databasePool);
  await applyPropertyCaseFollowupSchema(databasePool);
  await verifyPropertyCaseFollowupSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,backupReviewer]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    const otherModule=await createTestModule('consignment');
    modules.push(otherModule.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,backupReviewer].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantModules).values({tenantId:tenant,moduleId:otherModule.id,status:'enabled',source:'admin',allowAllMembers:true});
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,backupReviewer].map(user=>({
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
    const {registerSharedPlatformRoutes}=await import('../../src/routes/shared-platform-routes.js');
    await registerSharedPlatformRoutes(app);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const savedResidentHeaders=signed(resident);
    const readGeneric=(user:FixtureUser,kind:'industry-operations'|'work-items',moduleSlug=slug)=>
      api.inject({method:'GET',url:'/v1/modules/'+moduleSlug+'/'+kind,headers:user===resident?savedResidentHeaders:signed(user)});
    const shared='/v1/tenants/'+tenant+'/shared-platform/';
    const {upsertSharedSearchDocument}=await import('../../src/lib/shared-platform-control-plane.js');
    await upsertSharedSearchDocument({tenantId:tenant,moduleId:module.id,objectType:'test',objectId:'hoa',title:'Synthetic scope marker HOA',deepLink:'/private-hoa'});
    await upsertSharedSearchDocument({tenantId:tenant,moduleId:otherModule.id,objectType:'test',objectId:'consignment',title:'Synthetic scope marker consignment',deepLink:'/consignment'});
    const search=()=>api.inject({method:'GET',url:shared+'search?q=scope%20marker',headers:savedResidentHeaders});
    const legacy=()=>api.inject({method:'GET',url:shared+'legacy-reference?moduleSlug='+slug,headers:savedResidentHeaders});
    const call=(method:'GET'|'PUT'|'PATCH'|'POST',path:string,user?:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:user?signed(user,tenantId):{}});
    const description='Synthetic private concern for only the named reviewer.';
    const id=randomUUID();
    assert.equal((await call('GET','/'+id)).statusCode,401);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,vendor,{active:true})).statusCode,403);
    const genericBefore=await readGeneric(resident,'industry-operations');
    assert.equal(genericBefore.statusCode,200,genericBefore.body);
    assert.equal(genericBefore.json().records[0].id,unit.id);
    assert.equal((await readGeneric(resident,'work-items')).statusCode,200);
    assert.deepEqual((await search()).json().results.map((row:{module_slug:string})=>row.module_slug).sort(),['consignment',slug]);
    assert.equal((await call('PUT','/portal-only/'+manager.id,manager,{})).statusCode,409);
    assert.equal((await call('PUT','/portal-only/'+vendor.id,manager,{})).statusCode,200);
    assert.equal((await readGeneric(vendor,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(vendor,'work-items')).json().code,'HOA_PORTAL_ONLY');
    assert.deepEqual((await call('GET','/access',vendor)).json(),{portalOnly:true,canRoute:false,canReview:false});
    const grant=await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:true});
    assert.equal(grant.statusCode,200,grant.body);
    assert.deepEqual((await call('GET','/access',resident)).json(),{portalOnly:true,canRoute:false,canReview:false,followups:true});
    assert.equal((await readGeneric(resident,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(resident,'work-items')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(manager,'industry-operations')).statusCode,200);
    assert.equal((await call('GET','/routing-options',resident)).statusCode,403);
    assert.equal((await call('GET','/routing-options',vendor)).statusCode,403);
    const options=await call('GET','/routing-options',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().units,[{id:unit.id,name:'Synthetic property · TEST-1'}]);
    for(const key of ['residents','reviewers']){
      const picks=options.json()[key] as Array<{id:string;name:string}>;
      assert.ok(picks.some(person=>person.id===resident.id));
      assert.ok(picks.every(person=>person.id!==outsider.id&&person.id!==manager.id));
      assert.ok(picks.every(person=>Object.keys(person).sort().join(',')==='id,name'));
    }
    assert.equal((await readGeneric(resident,'industry-operations','consignment')).statusCode,200);
    const filtered=await search();
    assert.equal(filtered.statusCode,200,filtered.body);
    assert.equal(filtered.headers['cache-control'],'no-store');
    assert.deepEqual(filtered.json().results.map((row:{module_slug:string})=>row.module_slug),['consignment']);
    assert.equal((await legacy()).json().code,'HOA_PORTAL_ONLY');
    // A later promotion or a retained token cannot remove the module fence.
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,resident.id)));
    const exportAttempt=await api.inject({method:'POST',url:shared+'exports',
      headers:{...savedResidentHeaders,'idempotency-key':'hoa-export-guard-fixture'},
      payload:{moduleSlug:slug,exportType:'control-plane-history'},
    });
    assert.equal(exportAttempt.statusCode,403,exportAttempt.body);
    assert.equal(exportAttempt.json().code,'HOA_PORTAL_ONLY');
    assert.equal((await call('GET','/routing',resident)).statusCode,403);
    await db.update(tenantUsers).set({role:'member'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,resident.id)));
    const intake=await call('PUT','/'+id,resident,{unitId:unit.id,description});
    assert.equal(intake.statusCode,201,intake.body);
    assert.equal(intake.headers['cache-control'],'no-store');
    assert.deepEqual(intake.json(),{id,status:'received',version:1,update:null});
    assert.equal((await call('GET','/'+id,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET','/'+id+'/review',vendor)).statusCode,404);
    const mine=await call('GET','/mine',resident);
    assert.equal(mine.statusCode,200,mine.body);
    assert.deepEqual(mine.json(),{
      units:[{id:unit.id,property:'Synthetic property',code:'TEST-1'}],
      reports:[{id,status:'received',version:1,update:null}],
    });
    assert.deepEqual((await call('GET','/mine',vendor)).json(),{units:[],reports:[]});
    const assigned=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id});
    assert.equal(assigned.statusCode,200,assigned.body);
    assert.deepEqual(assigned.json(),{id,status:'received',version:2,update:null,reviewerId:reviewer.id});
    assert.equal((await call('GET','/access',reviewer)).json().followups,true);
    assert.deepEqual((await call('GET','/assigned',reviewer)).json(),{
      assigned:[{id,status:'received',version:2,update:null}],
    });
    assert.deepEqual((await call('GET','/assigned',vendor)).json(),{assigned:[]});
    const evidence=await call('GET','/'+id+'/review',reviewer);
    assert.equal(evidence.statusCode,200,evidence.body);
    assert.equal(evidence.json().description,description);
    const review=await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:2,status:'under_review',residentUpdate:'Review underway',internalNote:'Synthetic board-only detail',
    });
    assert.equal(review.statusCode,200,review.body);
    const status=await call('GET','/'+id,resident);
    assert.deepEqual(status.json(),{id,status:'under_review',version:3,update:'Review underway'});
    const ackPath='/'+id+'/update-acknowledgment';
    const ackBasis=(await call('GET',ackPath,resident)).json();
    assert.equal(ackBasis.available,true);assert.equal(ackBasis.version,3);
    assert.equal(ackBasis.update,'Review underway');assert.match(ackBasis.digest,/^[a-f0-9]{64}$/);
    assert.equal(ackBasis.acknowledgedAt,null);
    assert.equal((await call('GET',ackPath,manager)).statusCode,404);
    assert.equal((await call('GET',ackPath,vendor)).statusCode,404);
    assert.equal((await call('GET',ackPath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const acknowledge={expectedVersion:3,digest:ackBasis.digest,readConfirmed:true};
    assert.equal((await call('PUT',ackPath,reviewer,acknowledge)).statusCode,404);
    assert.equal((await call('PUT',ackPath,resident,{...acknowledge,readConfirmed:false})).statusCode,400);
    const ack=await call('PUT',ackPath,resident,acknowledge);
    assert.equal(ack.statusCode,200,ack.body);assert.match(ack.json().acknowledgedAt,/Z$/);
    assert.deepEqual((await call('PUT',ackPath,resident,acknowledge)).json(),ack.json());
    const reviewerAck=await call('GET',ackPath,reviewer);
    assert.deepEqual(reviewerAck.json(),{caseId:id,version:3,status:'under_review',available:true,acknowledgedAt:ack.json().acknowledgedAt});
    assert.doesNotMatch(reviewerAck.body,/Synthetic board-only|Review underway|digest|reporter/);
    assert.deepEqual((await call('GET','/'+id,resident)).json(),status.json());
    const followupId=randomUUID();
    const path='/'+id+'/follow-ups';
    const note='Synthetic follow-up: issue persists after the rain stopped.';
    const wrote=await call('PUT',path+'/'+followupId,resident,{note});
    assert.equal(wrote.statusCode,201,wrote.body);
    assert.equal((await call('GET',ackPath,reviewer)).json().acknowledgedAt,null);
    assert.equal((await call('PUT',ackPath,resident,acknowledge)).statusCode,409);

    assert.equal(wrote.headers['cache-control'],'no-store');
    const replay=await call('PUT',path+'/'+followupId,resident,{note});
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),wrote.json());
    assert.equal((await call('PUT',path+'/'+followupId,resident,{note:'Different synthetic details'})).statusCode,409);
    assert.equal((await call('GET',path,vendor)).statusCode,404);
    assert.equal((await call('GET',path,manager)).statusCode,404);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.deepEqual((await call('GET',path,reviewer)).json(),(await call('GET',path,resident)).json());
    assert.deepEqual((await call('GET',path,reviewer)).json().followups,[wrote.json()]);
    assert.equal((await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:3,status:'closed',residentUpdate:'Did not read follow-up',internalNote:null,
    })).statusCode,409);
    const closure='/'+id+'/review', closurePath=path+'?forClosure=1';
    const proposed={expectedVersion:4,status:'closed',residentUpdate:'Synthetic repair reviewed.',internalNote:'Private close note.'};
    assert.equal((await call('PATCH',closure,reviewer,proposed)).statusCode,409);
    const firstRead=await call('GET',closurePath,reviewer);
    assert.equal(firstRead.statusCode,200,firstRead.body);
    assert.equal(firstRead.headers['cache-control'],'no-store');
    const priorBasis=firstRead.json().closureBasis;
    assert.deepEqual([priorBasis.caseId,priorBasis.caseVersion,priorBasis.noteCount],[id,4,1]);
    assert.match(priorBasis.digest,/^[a-f0-9]{64}$/);
    assert.equal((await call('GET',closurePath,resident)).statusCode,404);
    assert.equal((await call('GET',closurePath,manager)).statusCode,404);
    assert.equal((await call('GET',closurePath,vendor)).statusCode,404);
    assert.equal((await call('GET',closurePath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const closureRequest='/'+id+'/request-closure';
    const asksClosure={expectedVersion:4,reason:'resolved',confirmed:true};
    assert.equal((await call('PUT',closureRequest,resident,{...asksClosure,expectedVersion:3})).statusCode,409);
    assert.equal((await call('PUT',closureRequest,resident,{...asksClosure,confirmed:false})).statusCode,400);
    assert.equal((await call('PUT',closureRequest,manager,asksClosure)).statusCode,404);
    assert.equal((await call('PUT',closureRequest,reviewer,asksClosure)).statusCode,404);
    const later=await call('PUT',closureRequest,resident,asksClosure);
    assert.equal(later.statusCode,201,later.body);
    assert.equal(later.json().caseId,id);
    assert.match(later.json().followup.note,/Resident requests reviewer closure: I believe the reported concern has been resolved/);
    const sameClosureRequest=await call('PUT',closureRequest,resident,asksClosure);
    assert.equal(sameClosureRequest.statusCode,200,sameClosureRequest.body);
    assert.deepEqual(sameClosureRequest.json(),later.json());
    assert.deepEqual((await call('GET','/'+id,resident)).json(),{...status.json(),version:5});

    const confirm={...proposed,expectedVersion:5,followupReview:{digest:priorBasis.digest,confirmed:true}};
    assert.equal((await call('PATCH',closure,reviewer,confirm)).statusCode,409);
    const currentBasis=(await call('GET',closurePath,reviewer)).json().closureBasis;
    assert.equal(currentBasis.noteCount,2);
    assert.equal(currentBasis.caseVersion,5);
    assert.notEqual(currentBasis.digest,priorBasis.digest);
    assert.equal((await call('PATCH',closure,reviewer,{...confirm,followupReview:{digest:currentBasis.digest,confirmed:false}})).statusCode,400);
    const closureDecision='/'+id+'/closure-decision';
    const identified=(await call('GET',closurePath,reviewer)).json().closureRequests;
    assert.deepEqual(identified,[{id:later.json().followup.id,reason:'resolved'}]);
    const decision={expectedVersion:5,digest:currentBasis.digest,requestId:identified[0].id,decision:'continue',reason:'Further independent inspection is required.',reviewConfirmed:true};
    assert.equal((await call('PUT',closureDecision,manager,decision)).statusCode,404);
    assert.equal((await call('PUT',closureDecision,resident,decision)).statusCode,404);
    assert.equal((await call('PUT',closureDecision,reviewer,{...decision,digest:priorBasis.digest})).statusCode,409);
    assert.equal((await call('PUT',closureDecision,reviewer,{...decision,requestId:followupId})).statusCode,409);
    assert.equal((await call('PUT',closureDecision,reviewer,{...decision,reviewConfirmed:false})).statusCode,400);
    const kept=await call('PUT',closureDecision,reviewer,decision);
    assert.equal(kept.statusCode,200,kept.body);
    assert.deepEqual(kept.json(),{id,status:'under_review',version:6,update:'Closure request reviewed; report remains open. Further independent inspection is required.'});
    assert.equal((await call('GET',closure,reviewer)).json().internalNote,'Synthetic board-only detail');
    assert.equal((await call('PUT',closureDecision,reviewer,decision)).statusCode,409);
    const nextBasis=(await call('GET',closurePath,reviewer)).json().closureBasis;
    const clarificationId=randomUUID(),clarificationPath='/'+clarificationId;
    assert.equal((await call('PUT',clarificationPath,resident,{unitId:unit.id,description:'Synthetic concern requires a specific detail.'})).statusCode,201);
    assert.equal((await call('PUT',clarificationPath+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id})).statusCode,200);
    assert.equal((await call('PATCH',clarificationPath+'/review',reviewer,{expectedVersion:2,status:'under_review',residentUpdate:'Review started.',internalNote:'Private original detail'})).statusCode,200);
    const question={expectedVersion:3,question:'Which room contains the fictional damaged item?',residentVisibleConfirmed:true};
    assert.equal((await call('PUT',clarificationPath+'/clarification',manager,question)).statusCode,404);
    const questions=await Promise.all([1,2].map(()=>call('PUT',clarificationPath+'/clarification',reviewer,question)));
    assert.ok(questions.every(r=>r.statusCode===200),questions.map(r=>r.body).join('\n'));assert.deepEqual(questions[0].json(),questions[1].json());
    assert.equal((await call('GET',clarificationPath+'/clarification',manager)).statusCode,404);
    const prompt=(await call('GET',clarificationPath+'/clarification',resident)).json();assert.equal(prompt.canAnswer,true);assert.equal(prompt.question,question.question);assert.equal(prompt.version,4);
    assert.equal((await call('GET',clarificationPath+'/clarification',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const response={expectedVersion:prompt.version,key:prompt.key,question:prompt.question,answer:'It is in the fictional utility room.',confirmed:true};
    assert.equal((await call('PUT',clarificationPath+'/clarification-answer',resident,{...response,expectedVersion:3})).statusCode,409);
    assert.equal((await call('PUT',clarificationPath+'/clarification-answer',reviewer,response)).statusCode,404);
    const answers=await Promise.all([1,2].map(()=>call('PUT',clarificationPath+'/clarification-answer',resident,response)));
    assert.deepEqual(answers.map(r=>r.statusCode).sort(),[200,201],answers.map(r=>r.body).join('\n'));assert.deepEqual(answers[0].json(),answers[1].json());
    const seen=(await call('GET',clarificationPath+'/clarification',reviewer)).json();assert.equal(seen.canAnswer,false);assert.equal(seen.answer.id,prompt.key);assert.equal(seen.version,5);assert.equal((await call('GET',clarificationPath+'/review',reviewer)).json().internalNote,'Private original detail');
    assert.equal((await call('GET',clarificationPath,resident)).json().status,'under_review');
    const duplicateId=randomUUID(),duplicatePath='/'+duplicateId;
    assert.equal((await call('PUT',duplicatePath,resident,{unitId:unit.id,description:'Synthetic repeat of same utility concern.'})).statusCode,201);
    assert.equal((await call('PUT',duplicatePath+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id})).statusCode,200);
    assert.equal((await call('PATCH',duplicatePath+'/review',reviewer,{expectedVersion:2,status:'under_review',residentUpdate:'Review started.',internalNote:'Private duplicate review detail'})).statusCode,200);
    assert.equal((await call('PUT',duplicatePath+'/request-closure',resident,{expectedVersion:3,reason:'duplicate',confirmed:true})).statusCode,201);
    const optionsPath=duplicatePath+'/duplicate-options',linkPath=duplicatePath+'/duplicate-link';
    for(const denied of [resident,manager,vendor])assert.equal((await call('GET',optionsPath,denied)).statusCode,404);
    const candidates=await call('GET',optionsPath,reviewer);assert.equal(candidates.statusCode,200,candidates.body);
    assert.ok(candidates.json().options.some((row:{id:string})=>row.id===clarificationId));
    assert.doesNotMatch(candidates.body,/Private original detail|Private duplicate review detail/);
    const duplicateCommand={expectedVersion:4,targetId:clarificationId,targetVersion:5,requestId:randomUUID(),reviewConfirmed:true};
    assert.equal((await call('PUT',linkPath,reviewer,{...duplicateCommand,targetVersion:4})).statusCode,409);
    assert.equal((await call('PUT',linkPath,resident,duplicateCommand)).statusCode,404);
    const savedDuplicate=await call('PUT',linkPath,reviewer,duplicateCommand);assert.equal(savedDuplicate.statusCode,200,savedDuplicate.body);
    assert.deepEqual((await call('PUT',linkPath,reviewer,duplicateCommand)).json(),savedDuplicate.json());
    assert.deepEqual((await call('GET',optionsPath,reviewer)).json().current,{targetId:clarificationId,targetVersion:5,sourceVersion:5});
    assert.equal((await call('GET',duplicatePath,resident)).json().status,'under_review');
    assert.doesNotMatch((await call('GET',duplicatePath,resident)).body,new RegExp(clarificationId));
    assert.equal((await call('PATCH',clarificationPath+'/review',reviewer,{expectedVersion:5,status:'under_review',residentUpdate:'Additional synthetic review.',internalNote:'Private original detail'})).statusCode,200);
    assert.equal((await call('GET',optionsPath,reviewer)).json().current,null);
    const beforeRelink=(await call('GET',duplicatePath+'/follow-ups?forClosure=1',reviewer)).json().closureBasis;
    const staleClose={expectedVersion:5,targetId:clarificationId,targetVersion:5,digest:beforeRelink.digest,requestId:randomUUID(),reviewConfirmed:true};
    assert.equal((await call('PUT',duplicatePath+'/duplicate-close',reviewer,staleClose)).statusCode,409);
    assert.equal((await call('PUT',linkPath,reviewer,{...duplicateCommand,expectedVersion:5,targetVersion:6,requestId:randomUUID()})).statusCode,200);
    const refreshed=(await call('GET',duplicatePath+'/follow-ups?forClosure=1',reviewer)).json().closureBasis;
    const closeExact={...staleClose,expectedVersion:6,targetVersion:6,digest:refreshed.digest,requestId:randomUUID()};
    for(const denied of [resident,manager,vendor])assert.equal((await call('PUT',duplicatePath+'/duplicate-close',denied,closeExact)).statusCode,404);
    assert.equal((await call('PUT',duplicatePath+'/duplicate-close',reviewer,{...closeExact,digest:'f'.repeat(64)})).statusCode,409);
    const closedDuplicate=await call('PUT',duplicatePath+'/duplicate-close',reviewer,closeExact);
    assert.equal(closedDuplicate.statusCode,200,closedDuplicate.body);
    assert.deepEqual(closedDuplicate.json(),{id:duplicateId,status:'closed',version:7,update:'Duplicate report reviewed and closed. The related concern remains under review.'});
    assert.deepEqual((await call('PUT',duplicatePath+'/duplicate-close',reviewer,closeExact)).json(),closedDuplicate.json());
    assert.equal((await call('GET',clarificationPath,resident)).json().status,'under_review');
    assert.equal((await call('GET',clarificationPath,resident)).json().version,6);
    assert.equal((await call('GET',duplicatePath+'/review',reviewer)).json().internalNote,'Private duplicate review detail');
    assert.doesNotMatch((await call('GET',duplicatePath,resident)).body,new RegExp(clarificationId));
    const recoveryPath=duplicatePath+'/duplicate-closure';
    for(const denied of [resident,manager,vendor])assert.equal((await call('GET',recoveryPath,denied)).statusCode,404);
    const recovered=await call('GET',recoveryPath,reviewer);assert.equal(recovered.statusCode,200,recovered.body);
    assert.deepEqual(recovered.json(),{closedReport:closedDuplicate.json(),relatedAtClosureVersion:6,relatedNow:{id:clarificationId,status:'under_review',version:6}});
    assert.doesNotMatch(recovered.body,/Private original detail|Private duplicate review detail/);
    assert.equal((await call('PATCH',clarificationPath+'/review',reviewer,{expectedVersion:6,status:'under_review',residentUpdate:'Synthetic progress after duplicate closure.',internalNote:'Private original detail'})).statusCode,200);
    assert.deepEqual((await call('GET',recoveryPath,reviewer)).json(),{closedReport:closedDuplicate.json(),relatedAtClosureVersion:6,relatedNow:{id:clarificationId,status:'under_review',version:7}});
    assert.equal((await call('GET',duplicatePath,resident)).json().version,7);
    assert.equal((await call('PUT',clarificationPath+'/reviewer',manager,{expectedVersion:7,reviewerId:null})).statusCode,200);
    assert.equal((await call('GET',recoveryPath,reviewer)).statusCode,404);
    await databasePool.query("DELETE FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_case_duplicate_closure_v1'",[tenant]);

    await databasePool.query("DELETE FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_case_duplicate_link_v1'",[tenant]);
    await databasePool.query('DELETE FROM hoa_case_audit WHERE tenant_id=$1 AND case_id=$2',[tenant,duplicateId]);
    await databasePool.query('DELETE FROM hoa_private_cases WHERE tenant_id=$1 AND case_id=$2',[tenant,duplicateId]);
    await databasePool.query('DELETE FROM hoa_case_audit WHERE tenant_id=$1 AND case_id=$2',[tenant,clarificationId]);await databasePool.query('DELETE FROM hoa_private_cases WHERE tenant_id=$1 AND case_id=$2',[tenant,clarificationId]);
    const closed=await call('PUT',closureDecision,reviewer,{...decision,expectedVersion:6,digest:nextBasis.digest,decision:'close',reason:'Synthetic repair reviewed.'});
    assert.equal(closed.statusCode,200,closed.body);
    assert.equal((await call('PUT',closureRequest,resident,asksClosure)).statusCode,200);
    assert.equal((await call('PUT',closureRequest,resident,{expectedVersion:7,reason:'duplicate',confirmed:true})).statusCode,409);
    assert.deepEqual((await call('GET','/'+id,resident)).json(),{id,status:'closed',version:7,update:'Closure request reviewed; report closed. Synthetic repair reviewed.'});
    assert.doesNotMatch(closed.body,/digest|Synthetic board-only/);
    const closeAck=(await call('GET',ackPath,resident)).json();
    const closeCommand={expectedVersion:7,digest:closeAck.digest,readConfirmed:true};
    assert.equal((await call('PUT',ackPath,resident,closeCommand)).statusCode,200);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:false})).statusCode,200);
    assert.equal((await call('GET',ackPath,resident)).statusCode,404);
    assert.equal((await call('GET',ackPath,reviewer)).json().available,false);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:true})).statusCode,200);
    const freshAck=(await call('GET',ackPath,resident)).json();
    assert.notEqual(freshAck.digest,closeAck.digest);
    assert.equal(freshAck.acknowledgedAt,null);
    assert.equal((await call('PUT',ackPath,resident,closeCommand)).statusCode,409);

    assert.equal((await call('GET',path,resident)).json().closureBasis,undefined);
    const oldestId=randomUUID(),handoffId=randomUUID(),handoff='/'+handoffId;
    assert.equal((await call('PUT','/'+oldestId,resident,{unitId:unit.id,description:'Oldest synthetic concern awaiting attention.'})).statusCode,201);
    await databasePool.query("UPDATE hoa_private_cases SET created_at=now()-INTERVAL '7 days' WHERE tenant_id=$1 AND case_id=$2",[tenant,oldestId]);
    assert.equal((await call('PUT',handoff,resident,{unitId:unit.id,description})).statusCode,201);
    assert.equal((await call('PUT',handoff+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id})).statusCode,200);
    assert.equal((await call('PATCH',handoff+'/review',reviewer,{
      expectedVersion:2,status:'under_review',residentUpdate:'The original resident-facing update.',internalNote:'EXACT PRIVATE BOARD NOTE',
    })).statusCode,200);
    const earlier=(await call('GET',handoff+'/review',reviewer)).json();
    const unreadReply=await call('PUT',handoff+'/follow-ups/'+randomUUID(),resident,{note:'EXACT PRIVATE RESIDENT FOLLOW-UP'});
    assert.equal(unreadReply.statusCode,201,unreadReply.body);
    const command=handoff+'/return-to-routing';
    const exactReturn={expectedVersion:4,returnConfirmed:true};
    assert.equal((await call('PUT',command,reviewer,{...exactReturn,returnConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT',command,reviewer,{...exactReturn,expectedVersion:earlier.version})).statusCode,409);
    assert.equal((await call('PUT',command,resident,exactReturn)).statusCode,404);
    assert.equal((await call('PUT',command,backupReviewer,exactReturn)).statusCode,404);
    assert.equal((await call('PUT',command,outsider,exactReturn,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT','/'+id+'/return-to-routing',reviewer,{...exactReturn,expectedVersion:6})).statusCode,409);
    assert.equal((await call('GET',handoff+'/review',reviewer)).json().canReturnToRouting,true);
    const beforeQueue=(await call('GET','/routing?attention=unassigned',manager)).json();
    assert.deepEqual(beforeQueue.map((row:{id:string})=>row.id),[oldestId]);
    const returned=await Promise.all([call('PUT',command,reviewer,exactReturn),call('PUT',command,reviewer,exactReturn)]);
    assert.deepEqual(returned.map(q=>q.statusCode).sort(),[200,201],returned.map(q=>q.body).join('\n'));
    assert.deepEqual(returned[0].json(),{id:handoffId,version:5,returnedToRouting:true});
    assert.deepEqual(returned[0].json(),returned[1].json());
    assert.equal((await call('GET',handoff+'/review',reviewer)).statusCode,404);
    assert.equal((await call('GET',handoff+'/follow-ups',reviewer)).statusCode,404);
    assert.equal((await call('PATCH',handoff+'/review',reviewer,{
      expectedVersion:5,status:'under_review',residentUpdate:'Old reviewer no longer has access.',internalNote:null,
    })).statusCode,404);
    assert.deepEqual((await call('GET','/assigned',reviewer)).json().assigned.map((row:{id:string})=>row.id),[id]);
    assert.deepEqual((await call('GET',handoff,resident)).json(),{
      id:handoffId,status:'under_review',version:5,update:'The original resident-facing update.',
    });
    assert.equal((await call('GET','/routing?attention=unassigned',resident)).statusCode,403);
    assert.equal((await call('GET','/routing?attention=unassigned',reviewer)).statusCode,403);
    const needs=await call('GET','/routing?attention=unassigned',manager);
    assert.equal(needs.statusCode,200,needs.body);
    assert.deepEqual(needs.json().map((row:{id:string})=>row.id),[oldestId,handoffId]);
    assert.equal(needs.headers['cache-control'],'no-store');
    assert.deepEqual(needs.json()[1],{id:handoffId,status:'under_review',version:5,reviewerId:null,update:null,receivedAt:needs.json()[1].receivedAt});
    assert.match(needs.json()[1].receivedAt,/Z$/);
    assert.doesNotMatch(needs.body,/EXACT PRIVATE|original resident-facing|Synthetic private concern/);
    const [retiredUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic retired unit',status:'archived',
      data:{propertyName:'Retired fixture',unitCode:'X-01'},
    }).returning();
    await databasePool.query(`INSERT INTO hoa_private_cases(tenant_id,case_id,unit_id,reporter_id,description)
      VALUES($1,$2,$3,$4,$5)`,[tenant,randomUUID(),retiredUnit.id,resident.id,'Unassigned report on a retired synthetic unit.']);
    assert.deepEqual((await call('GET','/routing?attention=unassigned',manager)).json().map((row:{id:string})=>row.id),[oldestId,handoffId]);
    assert.equal((await call('PUT','/portal-only/'+backupReviewer.id,manager,{})).statusCode,200);
    assert.equal((await call('PUT',handoff+'/reviewer',manager,{expectedVersion:5,reviewerId:backupReviewer.id})).statusCode,200);
    assert.equal((await call('GET',handoff+'/review',backupReviewer)).json().internalNote,'EXACT PRIVATE BOARD NOTE');
    assert.deepEqual((await call('GET',handoff+'/follow-ups',backupReviewer)).json().followups,[unreadReply.json()]);
    assert.equal((await readGeneric(backupReviewer,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.deepEqual((await call('GET','/routing?attention=unassigned',manager)).json().map((row:{id:string})=>row.id),[oldestId]);
    const finalRetry=await call('PUT',command,reviewer,exactReturn);
    assert.equal(finalRetry.statusCode,200,finalRetry.body);
    assert.deepEqual(finalRetry.json(),returned[0].json());
    assert.equal((await call('PUT',command,reviewer,{...exactReturn,expectedVersion:5})).statusCode,404);
    const audit=await databasePool.query<{n:number}>(`SELECT count(*)::int n FROM hoa_case_audit
      WHERE tenant_id=$1 AND actor_id=$2 AND case_id=$3 AND case_version=5 AND event='reviewer_removed'`,[tenant,reviewer.id,handoffId]);
    assert.equal(audit.rows[0].n,1);
    const markers=await databasePool.query<{id:string;data:Record<string,unknown>}>(`SELECT id,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_reviewer_return_v1'`,[tenant,slug]);
    assert.equal(markers.rows.length,1);
    assert.deepEqual(markers.rows[0].data,{caseId:handoffId,expectedVersion:4,returnedVersion:5});
    const ordinary=(await readGeneric(manager,'industry-operations')).body;
    assert.ok(!ordinary.includes(markers.rows[0].id)&&!ordinary.includes('EXACT PRIVATE'));
    const writeAttempt=await api.inject({method:'PATCH',url:'/v1/modules/'+slug+'/industry-operations/'+markers.rows[0].id,
      headers:signed(manager),payload:{expectedVersion:1,title:'Do not rewrite a private return receipt'}});
    assert.equal(writeAttempt.statusCode,404,writeAttempt.body);
    // Native routing batches are all-or-none, actor-bound, metadata-only and safely retryable.
    const batchIds=[randomUUID(),randomUUID()];
    for(const caseId of batchIds)assert.equal((await call('PUT','/'+caseId,resident,{unitId:unit.id,description:'Private batch report fixture, not manager content'})).statusCode,201);
    const batchId=randomUUID(),batchPath='/routing-batch/'+batchId;
    const batch={reviewerId:backupReviewer.id,entries:batchIds.map(id=>({id,expectedVersion:1})),confirmed:true};
    assert.equal((await call('PUT',batchPath,resident,batch)).statusCode,403);
    assert.equal((await call('PUT',batchPath,manager,{...batch,reviewerId:resident.id})).statusCode,404);
    assert.equal((await call('PUT',batchPath,manager,{...batch,entries:[batch.entries[0],{...batch.entries[1],expectedVersion:2}]})).statusCode,409);
    for(const caseId of batchIds)assert.equal((await call('GET','/'+caseId+'/review',backupReviewer)).statusCode,404);
    const batchWrites=await Promise.all([call('PUT',batchPath,manager,batch),call('PUT',batchPath,manager,batch)]);
    const expectedBatch={requestId:batchId,reviewerId:backupReviewer.id,assignments:[...batchIds].sort().map(id=>({id,version:2}))};
    for(const saved of batchWrites){assert.equal(saved.statusCode,200,saved.body);assert.deepEqual(saved.json(),expectedBatch);}
    for(const caseId of batchIds){
      assert.equal((await call('GET','/'+caseId+'/review',backupReviewer)).statusCode,200);
      assert.equal((await call('GET','/'+caseId+'/review',reviewer)).statusCode,404);
      assert.equal((await call('GET','/'+caseId,resident)).json().version,2);
    }
    const batchAudit=await databasePool.query<{n:number}>(`SELECT count(*)::int n FROM hoa_case_audit WHERE tenant_id=$1
      AND actor_id=$2 AND case_id=ANY($3::uuid[]) AND event='reviewer_assigned' AND case_version=2`,[tenant,manager.id,batchIds]);
    assert.equal(batchAudit.rows[0].n,2);
    const batchMarkers=await databasePool.query<{id:string;data:Record<string,unknown>}>(`SELECT id,data FROM module_workflow_items
       WHERE tenant_id=$1 AND item_type='private_hoa_case_batch_assignment_v1'`,[tenant]);
    assert.equal(batchMarkers.rows.length,1);
    assert.equal(batchMarkers.rows[0].data.requestId,batchId);
    assert.deepEqual(Object.keys(batchMarkers.rows[0].data).sort(),['digest','requestId']);
    assert.ok(!(await readGeneric(manager,'industry-operations')).body.includes(batchMarkers.rows[0].id));
    assert.equal((await call('PUT',batchPath,manager,{...batch,reviewerId:reviewer.id})).statusCode,409);
    const startId=randomUUID(),startPath='/review-start-batch/'+startId;
    const startBatch={entries:batchIds.map(id=>({id,expectedVersion:2})),confirmed:true};
    assert.equal((await call('PUT',startPath,reviewer,startBatch)).statusCode,404);
    assert.equal((await call('PUT',startPath,resident,startBatch)).statusCode,404);
    assert.equal((await call('PUT',startPath,backupReviewer,{...startBatch,entries:[startBatch.entries[0],{...startBatch.entries[1],expectedVersion:1}]})).statusCode,409);
    for(const caseId of batchIds)assert.equal((await call('GET','/'+caseId,resident)).json().status,'received');
    const startResults=await Promise.all([call('PUT',startPath,backupReviewer,startBatch),call('PUT',startPath,backupReviewer,startBatch)]);
    const startedUpdate='A reviewer has begun reviewing your report.';
    const expectedStart={requestId:startId,reviews:[...batchIds].sort().map(id=>({id,version:3,status:'under_review',update:startedUpdate}))};
    for(const response of startResults){assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json(),expectedStart);}
    for(const caseId of batchIds){
      assert.deepEqual((await call('GET','/'+caseId,resident)).json(),{id:caseId,status:'under_review',version:3,update:startedUpdate});
      assert.equal((await call('GET','/'+caseId+'/review',backupReviewer)).json().internalNote,null);
    }
    const startAudit=await databasePool.query<{n:number}>(`SELECT count(*)::int n FROM hoa_case_audit WHERE tenant_id=$1
      AND actor_id=$2 AND case_id=ANY($3::uuid[]) AND event='review_updated' AND case_version=3`,[tenant,backupReviewer.id,batchIds]);
    assert.equal(startAudit.rows[0].n,2);
    assert.equal((await call('PATCH','/'+batchIds[0]+'/review',backupReviewer,{expectedVersion:3,status:'under_review',residentUpdate:'Prior public repair update',internalNote:'Retained sensitive staff note'})).statusCode,200);
    const progress={confirmed:true,entries:[{id:batchIds[0],expectedVersion:4,stage:'visit_planning'},{id:batchIds[1],expectedVersion:3,stage:'verification_pending'}]};
    assert.equal((await call('PUT','/review-progress',reviewer,progress)).statusCode,404);
    assert.equal((await call('PUT','/review-progress',resident,progress)).statusCode,404);
    assert.equal((await call('PUT','/review-progress',backupReviewer,{...progress,entries:[progress.entries[0],{...progress.entries[1],expectedVersion:1}]})).statusCode,409);
    assert.equal((await call('GET','/'+batchIds[0],resident)).json().update,'Prior public repair update');
    const savedProgress=await call('PUT','/review-progress',backupReviewer,progress);
    assert.equal(savedProgress.statusCode,200,savedProgress.body);
    assert.deepEqual((await call('GET','/'+batchIds[0],resident)).json(),{id:batchIds[0],version:5,status:'under_review',update:'The reviewer is working on a suitable visit window.'});
    assert.deepEqual((await call('GET','/'+batchIds[1],resident)).json(),{id:batchIds[1],version:4,status:'under_review',update:'The repair is awaiting follow-up verification.'});
    assert.equal((await call('GET','/'+batchIds[0]+'/review',backupReviewer)).json().internalNote,'Retained sensitive staff note');
    assert.ok(!savedProgress.body.includes('Retained sensitive staff note'));
    assert.equal((await call('PUT','/review-progress',backupReviewer,progress)).statusCode,409);
    assert.equal((await call('PUT','/'+batchIds[0]+'/reviewer',manager,{expectedVersion:5,reviewerId:null})).statusCode,200);
    assert.equal((await call('PUT',startPath,backupReviewer,startBatch)).statusCode,404);
    assert.equal((await call('PUT',batchPath,manager,batch)).statusCode,409);
    // Existing assigned cases can move together, with current reviewer and version pinned per row.
    const reroutePath='/routing-batch/'+randomUUID(),reroute={reviewerId:reviewer.id,confirmed:true,
      entries:[{id:batchIds[0],expectedVersion:6,expectedReviewerId:null},{id:batchIds[1],expectedVersion:4,expectedReviewerId:backupReviewer.id}]};
    assert.equal((await call('PUT',reroutePath,backupReviewer,reroute)).statusCode,403);
    assert.equal((await call('PUT',reroutePath,manager,{...reroute,entries:[reroute.entries[0],{...reroute.entries[1],expectedReviewerId:null}]})).statusCode,409);
    assert.equal((await call('GET','/'+batchIds[0]+'/review',reviewer)).statusCode,404);
    assert.equal((await call('GET','/'+batchIds[1]+'/review',backupReviewer)).statusCode,200);
    const moved=await Promise.all([call('PUT',reroutePath,manager,reroute),call('PUT',reroutePath,manager,reroute)]);
    for(const r of moved)assert.equal(r.statusCode,200,r.body);assert.deepEqual(moved[0].json(),moved[1].json());
    assert.ok(!moved[0].body.includes('Retained sensitive staff note'));
    const rerouted=await call('GET','/'+batchIds[0]+'/review',reviewer);assert.equal(rerouted.statusCode,200);assert.equal(rerouted.json().internalNote,'Retained sensitive staff note');
    assert.deepEqual((await call('GET','/'+batchIds[1],resident)).json(),{id:batchIds[1],version:5,status:'under_review',update:'The repair is awaiting follow-up verification.'});
    assert.equal((await call('GET','/'+batchIds[1]+'/review',backupReviewer)).statusCode,404);
    assert.equal((await call('PUT',reroutePath,manager,{...reroute,reviewerId:backupReviewer.id})).statusCode,409);
    const recoveryId=randomUUID(),unavailableReviewerPath='/'+recoveryId+'/replace-unavailable-reviewer';
    assert.equal((await call('PUT','/'+recoveryId,resident,{unitId:unit.id,description:'Private synthetic stranded reviewer case.'})).statusCode,201);
    assert.equal((await call('PUT','/'+recoveryId+'/reviewer',manager,{expectedVersion:1,reviewerId:backupReviewer.id})).statusCode,200);
    const recoveryBody={expectedVersion:2,expectedReviewerId:backupReviewer.id,reviewerId:reviewer.id,confirmed:true};
    assert.equal((await call('PUT',unavailableReviewerPath,manager,recoveryBody)).statusCode,409);
    await db.update(tenantUsers).set({role:'viewer'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,backupReviewer.id)));
    const unavailable=await call('GET','/routing?attention=unavailable',manager);
    assert.equal(unavailable.statusCode,200,unavailable.body);
    assert.ok(unavailable.json().some((r:any)=>r.id===recoveryId&&r.reviewerId===backupReviewer.id&&r.update===null));
    assert.doesNotMatch(unavailable.body,/Private synthetic stranded reviewer case/);
    assert.equal((await call('GET','/routing?attention=unavailable',resident)).statusCode,403);
    assert.equal((await call('PUT',unavailableReviewerPath,manager,{...recoveryBody,expectedVersion:1})).statusCode,409);
    const unavailableReviewerRecovered=await call('PUT',unavailableReviewerPath,manager,recoveryBody);
    assert.equal(unavailableReviewerRecovered.statusCode,200,unavailableReviewerRecovered.body);
    assert.deepEqual(unavailableReviewerRecovered.json(),{id:recoveryId,status:'received',version:3,update:null,reviewerId:reviewer.id});
    assert.equal((await call('GET','/'+recoveryId+'/review',reviewer)).json().description,'Private synthetic stranded reviewer case.');
    await db.update(tenantUsers).set({role:'member'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,backupReviewer.id)));
    assert.equal((await call('GET','/'+recoveryId+'/review',backupReviewer)).statusCode,404);
    assert.equal((await call('PUT',unavailableReviewerPath,manager,recoveryBody)).statusCode,409);
    assert.ok(!(await call('GET','/routing?attention=unavailable',manager)).json().some((r:any)=>r.id===recoveryId));
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(
      eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,backupReviewer.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.equal((await call('PUT',command,backupReviewer,{expectedVersion:6,returnConfirmed:true})).statusCode,403);
    assert.equal((await call('PUT','/portal-only/'+reviewer.id,manager,{})).statusCode,200);
    assert.equal((await readGeneric(reviewer,'work-items')).json().code,'HOA_PORTAL_ONLY');
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(
      eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,reviewer.id),eq(tenantUserModuleAccess.moduleId,module.id),
    ));
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
    assert.equal((await call('GET',ackPath,reviewer)).statusCode,404);
    assert.equal((await call('GET','/assigned',reviewer)).statusCode,404);
    assert.equal((await call('GET','/access',reviewer)).json().followups,undefined);
    assert.equal((await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:3,status:'closed',residentUpdate:'Not allowed',internalNote:null,
    })).statusCode,403);
    assert.equal((await call('GET',path,reviewer)).statusCode,404);
    const [secondUnit]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Second synthetic unit',status:'active',data:{propertyName:'Synthetic property',unitCode:'TEST-2'}}).returning();
    assert.equal((await call('PUT','/residency/'+secondUnit.id+'/'+resident.id,manager,{active:true})).statusCode,200);
    const maskedId=randomUUID();assert.equal((await call('PUT','/'+maskedId,resident,{unitId:secondUnit.id,description:'Synthetic report with a masked reviewer assignment.'})).statusCode,201);
    assert.equal((await call('PUT','/'+maskedId+'/reviewer',manager,{expectedVersion:1,reviewerId:vendor.id})).statusCode,200);
    assert.equal((await call('GET','/'+maskedId+'/review',vendor)).statusCode,200);
    assert.equal((await call('PUT','/residency/'+secondUnit.id+'/'+vendor.id,manager,{active:true})).statusCode,200);
    assert.equal((await call('GET','/'+maskedId+'/review',vendor)).statusCode,404);
    const ledgerPath='/residency-ledger/'+secondUnit.id,ledger=await call('GET',ledgerPath,manager);
    assert.equal(ledger.statusCode,200,ledger.body);assert.equal(ledger.json().grants.length,2);
    assert.equal((await call('GET',ledgerPath,vendor)).statusCode,403);
    const revoke={entries:ledger.json().grants.map((g:{userId:string;epoch:string})=>({userId:g.userId,epoch:g.epoch})),revocationConfirmed:true};
    assert.equal((await call('PUT',ledgerPath+'/revoke',manager,{...revoke,entries:[revoke.entries[0],{...revoke.entries[1],epoch:'stale exact epoch'}]})).statusCode,409);
    assert.ok((await call('GET',ledgerPath,manager)).json().grants.every((g:{active:boolean})=>g.active));
    const result=await call('PUT',ledgerPath+'/revoke',manager,revoke);assert.equal(result.statusCode,200,result.body);
    assert.equal(result.json().revoked.find((r:{userId:string})=>r.userId===vendor.id).reviewerAssignmentsRemoved,1);
    assert.ok((await call('GET',ledgerPath,manager)).json().grants.every((g:{active:boolean})=>!g.active));
    assert.equal((await call('GET','/'+maskedId+'/review',vendor)).statusCode,404);
    assert.equal((await call('GET','/'+maskedId,resident)).statusCode,404);
    assert.equal((await call('GET','/'+id,resident)).statusCode,200);
    assert.equal((await readGeneric(vendor,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await call('PUT',ledgerPath+'/revoke',manager,revoke)).statusCode,409);
    const operationalReviewer=await createTestUser();users.push(operationalReviewer);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:operationalReviewer.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:operationalReviewer.id,moduleId:module.id,accessLevel:'manager'});
    const operationalCaseId=randomUUID(),operationalCasePath='/'+operationalCaseId,privateConcern='Synthetic confidential resident report for separately authored work.';
    assert.equal((await call('PUT',operationalCasePath,resident,{unitId:unit.id,description:privateConcern})).statusCode,201);
    assert.equal((await call('PUT',operationalCasePath+'/reviewer',manager,{expectedVersion:1,reviewerId:operationalReviewer.id})).statusCode,200);
    assert.equal((await call('PATCH',operationalCasePath+'/review',operationalReviewer,{expectedVersion:2,status:'under_review',residentUpdate:'Review is in progress.',internalNote:'Separate private operational review note.'})).statusCode,200);
    const operationalSource=(await call('GET',operationalCasePath+'/review',operationalReviewer)).json();assert.equal(operationalSource.canCreateMaintenance,true);
    const operationalCommand={expectedVersion:3,title:'Inspect exterior latch',description:'Inspect the latch hardware and record the observed defect.',category:'exterior',priority:'standard',dueDate:'2027-01-15',operationalOnlyConfirmed:true};
    const operationalCreate=operationalCasePath+'/create-maintenance';
    assert.equal((await call('PUT',operationalCreate,resident,operationalCommand)).statusCode,403);
    assert.equal((await call('PUT',operationalCreate,manager,operationalCommand)).statusCode,404);
    assert.equal((await call('POST',operationalCreate+'/recover',operationalReviewer,operationalCommand)).statusCode,409);
    assert.equal((await call('PUT',operationalCreate,operationalReviewer,{...operationalCommand,expectedVersion:2})).statusCode,409);
    assert.equal((await call('PUT',operationalCreate,operationalReviewer,{...operationalCommand,description:privateConcern})).statusCode,409);
    const operationalCreated=await Promise.all([call('PUT',operationalCreate,operationalReviewer,operationalCommand),call('PUT',operationalCreate,operationalReviewer,operationalCommand)]);
    assert.deepEqual(operationalCreated.map(r=>r.statusCode).sort(),[200,201],operationalCreated.map(r=>r.body).join('\n'));
    const operationalReceipt=operationalCreated[0].json();assert.equal(operationalReceipt.caseId,operationalCaseId);assert.equal(operationalReceipt.sourceVersion,3);assert.equal(operationalReceipt.workStatus,'reported');
    assert.deepEqual(operationalCreated[1].json(),operationalReceipt);
    const operationalNative=(await readGeneric(manager,'industry-operations')).json().records.find((r:{id:string})=>r.id===operationalReceipt.workId);
    assert.ok(operationalNative);assert.equal(operationalNative.status,'reported');assert.equal(operationalNative.data.unitId,unit.id);assert.equal(operationalNative.data.description,operationalCommand.description);assert.equal(operationalNative.data.assignee,null);
    assert.ok(!JSON.stringify(operationalNative).includes(privateConcern));assert.ok(!JSON.stringify(operationalNative).includes(operationalCaseId));
    const operationalCurrent=(await call('GET',operationalCasePath+'/review',operationalReviewer)).json();assert.equal(operationalCurrent.version,3);assert.equal(operationalCurrent.internalNote,operationalSource.internalNote);assert.deepEqual(operationalCurrent.maintenanceLink,{workId:operationalReceipt.workId,workStatus:'reported'});
    assert.equal((await call('GET',operationalCasePath,resident)).json().update,'Review is in progress.');
    assert.deepEqual((await call('POST',operationalCreate+'/recover',operationalReviewer,operationalCommand)).json(),operationalReceipt);
    assert.equal((await call('PUT',operationalCreate,operationalReviewer,{...operationalCommand,title:'Different scope'})).statusCode,409);
    const operationalAcceptPath=operationalCasePath+'/accepted-native-review';
    assert.equal((await call('GET',operationalAcceptPath,operationalReviewer)).statusCode,409);
    const nativeRepairStaff=await createTestUser();users.push(nativeRepairStaff);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:nativeRepairStaff.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:nativeRepairStaff.id,moduleId:module.id,accessLevel:'user'});
    const nativeRepairPath='/v1/modules/'+slug+'/industry-operations/'+operationalReceipt.workId;
    let nativeRepairVersion=operationalNative.version;
    for(const step of [{status:'assigned',data:{assignee:'Synthetic internal worker'},user:manager},{status:'scheduled',data:{scheduledDate:'2027-01-05'},user:manager},{status:'awaiting_acceptance',data:{resolution:'Actual fictional hardware inspected and repaired.'},user:nativeRepairStaff},{status:'accepted',data:{reviewNote:'Independent manager verified the exact fictional work evidence.'},user:manager}]){
      const response=await api.inject({method:'PATCH',url:nativeRepairPath,headers:signed(step.user),payload:{expectedVersion:nativeRepairVersion,status:step.status,data:step.data}});
      assert.equal(response.statusCode,200,response.body);nativeRepairVersion=response.json().version;
    }
    assert.equal((await call('GET',operationalAcceptPath,manager)).statusCode,404);
    assert.equal((await call('GET',operationalAcceptPath,resident)).statusCode,403);
    const acceptedNativePreview=await call('GET',operationalAcceptPath,operationalReviewer);assert.equal(acceptedNativePreview.statusCode,200,acceptedNativePreview.body);
    const acceptedNativePin=acceptedNativePreview.json();
    assert.equal(acceptedNativePin.workId,operationalReceipt.workId);assert.equal(acceptedNativePin.workVersion,nativeRepairVersion);assert.equal(acceptedNativePin.sourceVersion,3);
    assert.ok(acceptedNativePin.preview.includes('Management reviewed the completed internal maintenance work.'));assert.ok(!JSON.stringify(acceptedNativePin).includes('Actual fictional hardware'));
    assert.equal((await call('GET',operationalCasePath,resident)).json().update,'Review is in progress.');
    const acceptedNativeCommand={workId:acceptedNativePin.workId,workVersion:acceptedNativePin.workVersion,workDigest:acceptedNativePin.workDigest,sourceVersion:acceptedNativePin.sourceVersion,reviewDigest:acceptedNativePin.reviewDigest,residentStatusOnlyConfirmed:true};
    assert.equal((await call('PUT',operationalAcceptPath,operationalReviewer,{...acceptedNativeCommand,workDigest:'0'.repeat(64)})).statusCode,409);
    const verifiedNativeStatus=await Promise.all([call('PUT',operationalAcceptPath,operationalReviewer,acceptedNativeCommand),call('PUT',operationalAcceptPath,operationalReviewer,acceptedNativeCommand)]);
    assert.deepEqual(verifiedNativeStatus.map(r=>r.statusCode).sort(),[200,201],verifiedNativeStatus.map(r=>r.body).join('\n'));assert.deepEqual(verifiedNativeStatus[0].json(),verifiedNativeStatus[1].json());
    const acceptedNativeReceipt=verifiedNativeStatus[0].json();assert.equal(acceptedNativeReceipt.publishedVersion,4);
    assert.deepEqual((await call('GET',operationalAcceptPath,operationalReviewer)).json(),acceptedNativeReceipt);
    const residentNativeReview=(await call('GET',operationalCasePath,resident)).json();assert.equal(residentNativeReview.status,'under_review');assert.equal(residentNativeReview.update,acceptedNativePin.preview);assert.equal(residentNativeReview.version,4);
    const privateNativeReview=(await call('GET',operationalCasePath+'/review',operationalReviewer)).json();assert.equal(privateNativeReview.internalNote,operationalSource.internalNote);
    assert.equal((await call('PATCH',operationalCasePath+'/review',operationalReviewer,{expectedVersion:4,status:'under_review',residentUpdate:'Separate later reviewed update.',internalNote:operationalSource.internalNote})).statusCode,200);
    assert.equal((await call('GET',operationalAcceptPath,operationalReviewer)).json().current,false);
    assert.equal((await call('PUT',operationalAcceptPath,operationalReviewer,acceptedNativeCommand)).json().current,false);
    assert.equal((await call('GET',operationalCasePath,resident)).json().update,'Separate later reviewed update.');

    assert.equal((await call('PUT',operationalCasePath+'/reviewer',manager,{expectedVersion:5,reviewerId:null})).statusCode,200);
    assert.equal((await call('POST',operationalCreate+'/recover',operationalReviewer,operationalCommand)).statusCode,404);
    const currentClosed=(await call('GET','/'+id,resident)).json();assert.equal(currentClosed.status,'closed');assert.equal(currentClosed.version,7);
    const removed=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:currentClosed.version,reviewerId:null});
    assert.equal(removed.statusCode,200,removed.body);
    assert.equal(removed.json().reviewerId,null);
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:false})).statusCode,200);
    assert.equal((await call('GET','/'+id,resident)).statusCode,404);
    assert.equal((await call('GET',path,resident)).statusCode,404);
    assert.equal((await call('GET','/access',resident)).json().followups,undefined);
    assert.equal((await call('PUT',path+'/'+followupId,resident,{note})).statusCode,404);
    await db.update(accounts).set({platformRole:'super_admin'}).where(eq(accounts.id,outsider.id));
    assert.equal((await call('GET','/access',outsider,undefined,tenant)).statusCode,404);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:outsider.id,role:'member'});
    const boundSupport=await call('GET','/access',outsider,undefined,tenant);
    assert.equal(boundSupport.statusCode,200,boundSupport.body);
    assert.deepEqual(boundSupport.json(),{portalOnly:false,canRoute:false,canReview:false});
    assert.equal((await call('GET','/routing',outsider,undefined,tenant)).statusCode,403);
    await db.update(accounts).set({platformRole:'user'}).where(eq(accounts.id,outsider.id));
    assert.equal((await readGeneric(resident,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(resident,'work-items')).json().code,'HOA_PORTAL_ONLY');
  } finally {
    await app?.close();
    if(tenants.length) {
      await databasePool.query('DELETE FROM shared_search_documents WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_audit WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_private_cases WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_residents WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_portal_principals WHERE tenant_id=ANY($1)',[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse()) await cleanupUser(user.id);
    for(const id of modules.reverse()) await cleanupModule(id);
  }
});
