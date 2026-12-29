import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyVendorWorkSchema,verifyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-work';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('manager dispatch to fenced vendor, one completion and managed signed-off acceptance', async ()=>{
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
  await applyPropertyVendorWorkSchema(databasePool);
  await verifyPropertyVendorWorkSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<7;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,intakeVendorA,intakeVendorB]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,intakeVendorA,intakeVendorB].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,intakeVendorA,intakeVendorB].map(user=>({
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
    const apiCall=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const limit=(user:FixtureUser)=>api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+user.id,
      headers:signed(manager),payload:{}});
    assert.equal((await limit(vendor)).statusCode,200);
    assert.equal((await limit(reviewer)).statusCode,200);
    assert.equal((await limit(intakeVendorA)).statusCode,200);assert.equal((await limit(intakeVendorB)).statusCode,200);
    const markResident=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/residency/'+unit.id+'/'+resident.id,
      headers:signed(manager),payload:{active:true}});
    assert.equal(markResident.statusCode,200,markResident.body);
    const getAccess=(user:FixtureUser)=>api.inject({method:'GET',
      url:'/v1/modules/'+slug+'/private-cases/access',headers:signed(user)});
    assert.equal((await getAccess(manager)).json().canDispatchVendorWork,true);
    assert.equal((await getAccess(vendor)).json().canVendorWork,undefined);
    const id=randomUUID(), instructions='Check the exterior stair latch during authorized access.';
    const directoryPath='/directory/'+vendor.id;
    const profile={company:'Synthetic latch services',trades:'Doors and hardware',contact:'Fixture coordinator',
      phone:'555-0100',email:'fixture@example.test',privateNote:'Private dispatch planning only',sourceConfirmed:true};
    assert.equal((await apiCall('GET',directoryPath,vendor)).statusCode,403);
    assert.equal((await apiCall('GET','/directory/'+resident.id,manager)).statusCode,404);
    assert.equal((await apiCall('GET',directoryPath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await apiCall('GET',directoryPath,manager)).json().version,0);
    const intakePath='/directory-intake-batches/'+randomUUID();
    const intake={entries:[{vendorId:intakeVendorA.id,profile:{...profile,company:'Synthetic first vendor'}},{vendorId:intakeVendorB.id,profile:{...profile,company:'Synthetic second vendor'}}],verifiedEachContact:true};
    assert.equal((await apiCall('PUT',intakePath,vendor,intake)).statusCode,403);
    assert.equal((await apiCall('PUT',intakePath,manager,{...intake,entries:[intake.entries[0],{...intake.entries[1],vendorId:resident.id}]})).statusCode,404);
    assert.equal((await apiCall('GET','/directory/'+intakeVendorA.id,manager)).json().version,0);
    const batchIntake=await apiCall('PUT',intakePath,manager,intake);assert.equal(batchIntake.statusCode,201,batchIntake.body);
    assert.equal(batchIntake.json().cards.length,2);assert.deepEqual((await apiCall('POST',intakePath+'/recover',manager,intake)).json(),batchIntake.json());
    assert.equal((await apiCall('PUT','/directory-intake-batches/'+randomUUID(),manager,intake)).statusCode,409);
    for(const e of intake.entries)assert.deepEqual((await apiCall('GET','/directory/'+e.vendorId,manager)).json().profile,e.profile);
    assert.equal((await apiCall('POST',intakePath+'/recover',vendor,intake)).statusCode,403);
    const saved=await apiCall('PUT',directoryPath,manager,{expectedVersion:0,profile});
    assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().version,1);
    assert.deepEqual((await apiCall('PUT',directoryPath,manager,{expectedVersion:0,profile})).json(),saved.json());
    const revised={...profile,trades:'Doors, locks and exterior fixtures'};
    assert.equal((await apiCall('PUT',directoryPath,manager,{expectedVersion:0,profile:revised})).statusCode,409);
    assert.equal((await apiCall('PUT',directoryPath,manager,{expectedVersion:1,profile:revised})).json().version,2);
    assert.deepEqual((await apiCall('GET',directoryPath,manager)).json().profile,revised);
    const internal=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.ok(!internal.body.includes(profile.privateNote));
    const details={unitId:unit.id,vendorId:vendor.id,instructions};
    assert.equal((await apiCall('PUT','/'+id,vendor,details)).statusCode,403);
    assert.equal((await apiCall('PUT','/'+id,manager,{...details,vendorId:resident.id})).statusCode,404);
    const opened=await apiCall('PUT','/'+id,manager,details);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await apiCall('GET',directoryPath,manager)).json().counts,{open:1,awaiting:0,accepted:0});
    const dispatchReadback=await apiCall('GET','/routing',manager);
    assert.equal(dispatchReadback.statusCode,200,dispatchReadback.body);
    assert.equal(dispatchReadback.headers['cache-control'],'no-store');
    assert.deepEqual(dispatchReadback.json().work,[opened.json()]);
    const otherProperty=await apiCall('GET','/routing',outsider);
    assert.equal(otherProperty.statusCode,404,otherProperty.body);
    assert.equal(otherProperty.body.includes(id),false);
    assert.equal((await apiCall('PUT','/'+id,manager,details)).statusCode,200);
    assert.equal((await apiCall('PUT','/'+id,manager,{...details,instructions:'Changed notes after dispatch'})).statusCode,409);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,{})).statusCode,409);
    const mine=await apiCall('GET','/mine',vendor);
    assert.equal(mine.statusCode,200,mine.body);
    assert.equal(mine.json().work.length,1);
    assert.ok(!mine.body.includes(profile.privateNote));
    assert.equal((await getAccess(vendor)).json().canVendorWork,true);
    assert.deepEqual(Object.keys(mine.json().work[0]).sort(),['acceptedAt','dispatchedAt','id','instructions','proof','proofAt','state']);
    assert.deepEqual((await apiCall('GET','/mine',reviewer)).json(),{work:[]});
    assert.equal((await apiCall('GET','/mine',resident)).statusCode,404);
    assert.equal((await apiCall('GET','/routing',vendor)).statusCode,403);
    const vendorHoldPath=directoryPath+'/routing-hold';
    const pauseVendor={expectedVersion:0,paused:true,reason:'Verified vendor is temporarily unavailable for new assignments.',requestId:randomUUID(),confirmed:true};
    assert.equal((await apiCall('PUT',vendorHoldPath,vendor,pauseVendor)).statusCode,403);
    const heldVendor=await apiCall('PUT',vendorHoldPath,manager,pauseVendor);assert.equal(heldVendor.statusCode,200,heldVendor.body);
    assert.equal(heldVendor.json().paused,true);assert.equal(heldVendor.json().version,1);
    assert.deepEqual((await apiCall('PUT',vendorHoldPath,manager,pauseVendor)).json(),heldVendor.json());
    assert.equal((await apiCall('PUT',vendorHoldPath,manager,{...pauseVendor,reason:'Changed private reason.'})).statusCode,409);
    assert.ok((await apiCall('GET','/routing-options',manager)).json().pausedVendorIds.includes(vendor.id));
    assert.equal((await apiCall('PUT','/'+randomUUID(),manager,details)).statusCode,409);
    assert.equal((await apiCall('PUT','/'+id,manager,details)).statusCode,200);
    assert.equal((await apiCall('GET','/mine',vendor)).json().work.length,1);
    assert.doesNotMatch((await apiCall('GET','/mine',vendor)).body,/temporarily unavailable|routing hold/);
    const proof={proof:'Exterior latch resecured and cycled twice.'};
    assert.equal((await apiCall('PUT','/'+id+'/proof',reviewer,proof)).statusCode,404);
    assert.equal((await apiCall('PUT','/'+id+'/proof',outsider,proof,outsider.currentTenantId)).statusCode,404);
    assert.equal((await apiCall('PUT','/'+id+'/accept',vendor,{})).statusCode,403);
    const first=await apiCall('PUT','/'+id+'/proof',vendor,proof);
    assert.equal(first.statusCode,200,first.body);
    assert.equal(first.json().state,'proof_submitted');
    const resumeVendor={expectedVersion:1,paused:false,reason:'Verified vendor available again for new work.',requestId:randomUUID(),confirmed:true};
    const resumedVendor=await apiCall('PUT',vendorHoldPath,manager,resumeVendor);assert.equal(resumedVendor.statusCode,200,resumedVendor.body);
    assert.equal(resumedVendor.json().paused,false);assert.equal(resumedVendor.json().version,2);
    assert.equal((await apiCall('PUT',vendorHoldPath,manager,pauseVendor)).statusCode,409);
    assert.equal((await apiCall('GET','/routing-options',manager)).json().pausedVendorIds,undefined);

    assert.deepEqual((await apiCall('PUT','/'+id+'/proof',vendor,proof)).json(),first.json());
    assert.equal((await apiCall('PUT','/'+id+'/proof',vendor,{proof:'Cannot replace the original evidence'})).statusCode,409);
    assert.equal(Object.hasOwn(first.json(),'proofDigest'),false);
    const routing=await apiCall('GET','/routing',manager);
    const row=routing.json().work.find((item:{id:string})=>item.id===id);
    assert.match(row.proofDigest,/^[a-f0-9]{64}$/);
    const strict={proofDigest:row.proofDigest};
    assert.equal((await apiCall('PUT','/'+id+'/accept',vendor,strict)).statusCode,403);
    assert.equal((await apiCall('PUT','/'+id+'/accept',outsider,strict,outsider.currentTenantId)).statusCode,404);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,{proofDigest:'not-a-digest'})).statusCode,400);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,{proofDigest:'0'.repeat(64)})).statusCode,409);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=now() WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,strict)).statusCode,404);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,{})).statusCode,404);
    const untouched=await databasePool.query('SELECT state,accepted_at FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2',[tenant,id]);
    assert.deepEqual(untouched.rows,[{state:'proof_submitted',accepted_at:null}]);
    await databasePool.query('UPDATE module_workflow_items SET deleted_at=NULL WHERE tenant_id=$1 AND id=$2',[tenant,unit.id]);
    const accepts=await Promise.all([1,2].map(()=>apiCall('PUT','/'+id+'/accept',manager,strict)));
    const accepted=accepts[0];
    assert.ok(accepts.every(res=>res.statusCode===200),accepts.map(res=>res.body).join('\n'));
    assert.deepEqual(accepts[1].json(),accepted.json());
    assert.equal(accepted.json().state,'accepted');
    assert.equal(accepted.json().proof,proof.proof);
    assert.equal(accepted.json().proofDigest,strict.proofDigest);
    assert.deepEqual((await apiCall('PUT','/'+id+'/accept',manager,{})).json(),accepted.json());
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,{proofDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await apiCall('PUT','/'+id+'/revoke',manager,{})).statusCode,200);
    assert.equal((await apiCall('PUT','/'+id+'/accept',manager,strict)).statusCode,409);
    assert.deepEqual((await apiCall('GET','/mine',vendor)).json(),{work:[]});
    assert.deepEqual((await apiCall('GET',directoryPath,manager)).json().counts,{open:0,awaiting:0,accepted:0});
    const revokedAccess=(await getAccess(vendor)).json();
    assert.equal(revokedAccess.canVendorWork,undefined);
    assert.equal(revokedAccess.portalOnly,true);
    assert.equal((await apiCall('PUT','/'+id+'/proof',vendor,proof)).statusCode,404);
    assert.equal((await apiCall('GET','/routing',manager)).json().work[0].proof,proof.proof);
    assert.equal((await api.inject({method:'GET',url:'/v1/modules/'+slug+'/work-items',headers:signed(vendor)})).json().code,'HOA_PORTAL_ONLY');
    const redoId=randomUUID(),redo='/'+redoId,redoBrief='Inspect latch alignment and retain the new measured result.';
    assert.equal((await apiCall('PUT',redo,manager,details)).statusCode,201);
    assert.equal((await apiCall('PUT',redo+'/proof',vendor,proof)).statusCode,200);
    const basis=(await apiCall('GET','/routing',manager)).json().work.find((item:{id:string})=>item.id===redoId);
    const correction={proofDigest:basis.proofDigest,instructions:redoBrief,internalOnlyConfirmed:true};
    assert.equal((await apiCall('PUT',redo+'/return-proof',vendor,correction)).statusCode,403);
    assert.equal((await apiCall('PUT',redo+'/return-proof',manager,{...correction,proofDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await apiCall('POST',redo+'/return-proof/recover',manager,correction)).statusCode,409);
    const returned=await Promise.all([1,2].map(()=>apiCall('PUT',redo+'/return-proof',manager,correction)));
    assert.deepEqual(returned.map(r=>r.statusCode).sort(),[200,201],returned.map(r=>r.body).join('\n'));
    assert.deepEqual(returned[0].json(),returned[1].json());const retained=returned[0].json(),replacement=retained.replacement;
    assert.equal(retained.prior.proof,proof.proof);assert.equal(retained.prior.state,'proof_submitted');assert.equal(retained.prior.revokedAt,replacement.dispatchedAt);
    assert.equal(replacement.state,'dispatched');assert.equal(replacement.proof,null);assert.equal(replacement.instructions,redoBrief);assert.equal(replacement.unitId,unit.id);assert.equal(replacement.vendorId,vendor.id);
    assert.equal((await apiCall('PUT',redo+'/accept',manager,{proofDigest:basis.proofDigest})).statusCode,409);
    assert.equal((await apiCall('PUT',redo+'/proof',vendor,proof)).statusCode,404);
    const correctedMine=(await apiCall('GET','/mine',vendor)).json();assert.equal(correctedMine.work.length,1);assert.equal(correctedMine.work[0].id,replacement.id);assert.equal(correctedMine.work[0].proofDigest,undefined);
    assert.deepEqual((await apiCall('POST',redo+'/return-proof/recover',manager,correction)).json(),retained);
    assert.equal((await apiCall('POST',redo+'/return-proof/recover',manager,{...correction,instructions:'Changed corrective work instructions.'})).statusCode,409);
    assert.equal((await apiCall('PUT','/'+replacement.id+'/proof',vendor,{proof:'New latch measurement was documented during the second check.'})).statusCode,200);
    const further=randomUUID();assert.equal((await apiCall('PUT','/'+further,manager,{...details,instructions:'Second reviewed exterior hardware job.'})).statusCode,201);
    assert.equal((await apiCall('PUT','/'+further+'/proof',vendor,{proof:'Separate hardware was secured and verified.'})).statusCode,200);
    const current=(await apiCall('GET','/routing',manager)).json().work;
    const reviewedWork=[replacement.id,further].map(jobId=>({jobId,proofDigest:current.find((w:{id:string})=>w.id===jobId).proofDigest})),group={reviewedWork,eachProofReviewed:true};
    assert.equal((await apiCall('PUT','/acceptance-cohort',vendor,group)).statusCode,403);
    assert.equal((await apiCall('POST','/acceptance-cohort/recover',manager,group)).statusCode,409);
    assert.equal((await apiCall('PUT','/acceptance-cohort',manager,{...group,reviewedWork:[reviewedWork[0],{...reviewedWork[1],proofDigest:'0'.repeat(64)}]})).statusCode,409);
    const before=(await apiCall('GET','/routing',manager)).json().work;
    assert.ok(reviewedWork.every(entry=>before.find((row:{id:string})=>row.id===entry.jobId).state==='proof_submitted'));
    const cohort=await Promise.all([1,2].map(()=>apiCall('PUT','/acceptance-cohort',manager,group)));
    assert.deepEqual(cohort.map(r=>r.statusCode).sort(),[200,201],cohort.map(r=>r.body).join('\n'));
    assert.deepEqual(cohort[0].json(),cohort[1].json());assert.ok(cohort[0].json().work.every((row:{state:string})=>row.state==='accepted'));
    assert.deepEqual((await apiCall('POST','/acceptance-cohort/recover',manager,group)).json(),cohort[0].json());
    const correctionIds=[randomUUID(),randomUUID()];
    for(const [index,jobId] of correctionIds.entries()){
      assert.equal((await apiCall('PUT','/'+jobId,manager,{...details,instructions:'Independent reviewed repair '+(index+1)+' for exact unit.'})).statusCode,201);
      assert.equal((await apiCall('PUT','/'+jobId+'/proof',vendor,{proof:'Separate synthetic original proof '+(index+1)+' retained.'})).statusCode,200);
    }
    const correctionRows=(await apiCall('GET','/routing',manager)).json().work;
    const correctionGroup={reviewedWork:correctionIds.map((jobId,index)=>({jobId,proofDigest:correctionRows.find((w:{id:string})=>w.id===jobId).proofDigest,instructions:'Perform exact corrected repair '+(index+1)+' and report measured proof.'})),eachProofReviewed:true,internalOnlyConfirmed:true};
    assert.equal((await apiCall('PUT','/correction-cohort',vendor,correctionGroup)).statusCode,403);
    assert.equal((await apiCall('POST','/correction-cohort/recover',manager,correctionGroup)).statusCode,409);
    assert.equal((await apiCall('PUT','/correction-cohort',manager,{...correctionGroup,reviewedWork:[correctionGroup.reviewedWork[0],{...correctionGroup.reviewedWork[1],proofDigest:'0'.repeat(64)}]})).statusCode,409);
    const beforeCorrection=(await apiCall('GET','/routing',manager)).json().work;
    assert.ok(correctionIds.every(jobId=>beforeCorrection.find((w:{id:string})=>w.id===jobId).revokedAt===null));
    const correctedGroup=await Promise.all([1,2].map(()=>apiCall('PUT','/correction-cohort',manager,correctionGroup)));
    assert.deepEqual(correctedGroup.map(r=>r.statusCode).sort(),[200,201],correctedGroup.map(r=>r.body).join('\n'));
    assert.deepEqual(correctedGroup[0].json(),correctedGroup[1].json());
    assert.ok(correctedGroup[0].json().corrections.every((x:any)=>x.prior.proof===correctionRows.find((w:{id:string})=>w.id===x.prior.id).proof&&x.prior.revokedAt===x.replacement.dispatchedAt&&x.replacement.unitId===x.prior.unitId&&x.replacement.vendorId===x.prior.vendorId&&x.replacement.state==='dispatched'&&x.replacement.proof===null));
    assert.deepEqual((await apiCall('POST','/correction-cohort/recover',manager,correctionGroup)).json(),correctedGroup[0].json());
    assert.equal((await apiCall('POST','/correction-cohort/recover',manager,{...correctionGroup,reviewedWork:[correctionGroup.reviewedWork[0],{...correctionGroup.reviewedWork[1],instructions:'Different work instructions.'}]})).statusCode,409);
    const mineAfter=(await apiCall('GET','/mine',vendor)).json().work;assert.ok(correctionIds.every(jobId=>!mineAfter.some((w:{id:string})=>w.id===jobId)));
    const unstarted=[randomUUID(),randomUUID(),randomUUID()];
    for(const [i,jobId] of unstarted.entries())assert.equal((await apiCall('PUT','/'+jobId,manager,{...details,instructions:'Synthetic unstarted private assignment '+i+'.'})).statusCode,201);
    const unstartedRows=(await apiCall('GET','/routing',manager)).json().work;
    const groupRows=unstarted.map(jobId=>({jobId,assignmentDigest:unstartedRows.find((w:{id:string})=>w.id===jobId).assignmentDigest}));
    const withdrawPath='/revocation-cohorts/'+randomUUID(),withdraw={reviewedWork:groupRows.slice(0,2),confirmed:true};
    assert.equal((await apiCall('PUT',withdrawPath,vendor,withdraw)).statusCode,403);
    assert.equal((await apiCall('POST',withdrawPath+'/recover',manager,withdraw)).statusCode,409);
    assert.equal((await apiCall('PUT',withdrawPath,manager,{...withdraw,reviewedWork:[groupRows[0],{...groupRows[1],assignmentDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await apiCall('PUT','/'+unstarted[2]+'/proof',vendor,{proof:'Synthetic actual submitted proof.'})).statusCode,200);
    assert.equal((await apiCall('PUT',withdrawPath,manager,{...withdraw,reviewedWork:[groupRows[0],groupRows[2]]})).statusCode,409);
    const beforeWithdraw=(await apiCall('GET','/routing',manager)).json().work;assert.ok(unstarted.slice(0,2).every(jobId=>beforeWithdraw.find((w:{id:string})=>w.id===jobId).revokedAt===null));
    const withdrawn=await Promise.all([apiCall('PUT',withdrawPath,manager,withdraw),apiCall('PUT',withdrawPath,manager,withdraw)]);
    assert.deepEqual(withdrawn.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(withdrawn[0].json(),withdrawn[1].json());
    assert.ok(withdrawn[0].json().work.every((w:any)=>w.revokedAt&&w.proof===null&&w.state==='dispatched'));
    assert.deepEqual((await apiCall('POST',withdrawPath+'/recover',manager,withdraw)).json(),withdrawn[0].json());
    assert.equal((await apiCall('POST',withdrawPath+'/recover',manager,{...withdraw,reviewedWork:[groupRows[0],groupRows[2]]})).statusCode,409);
    const remaining=(await apiCall('GET','/mine',vendor)).json().work;
    assert.ok(unstarted.slice(0,2).every(jobId=>!remaining.some((w:{id:string})=>w.id===jobId)));
    assert.ok(remaining.some((w:{id:string;state:string})=>w.id===unstarted[2]&&w.state==='proof_submitted'));
    const wrongScopeId=randomUUID(),wrongScope='/'+wrongScopeId;
    const wrongBrief=await apiCall('PUT',wrongScope,manager,{...details,instructions:'Original incorrect synthetic maintenance instructions.'});assert.equal(wrongBrief.statusCode,201,wrongBrief.body);
    const scopeCommand={assignmentDigest:wrongBrief.json().assignmentDigest,instructions:'Correct the exact synthetic work scope before any prior acknowledgment.',reason:'The original assignment listed an incorrect operational scope.',confirmed:true};
    assert.equal((await apiCall('PUT',wrongScope+'/correct-unstarted-scope',vendor,scopeCommand)).statusCode,403);
    assert.equal((await apiCall('POST',wrongScope+'/correct-unstarted-scope/recover',manager,scopeCommand)).statusCode,409);
    assert.equal((await apiCall('PUT',wrongScope+'/correct-unstarted-scope',manager,{...scopeCommand,assignmentDigest:'0'.repeat(64)})).statusCode,409);
    const changedScope=await Promise.all([1,2].map(()=>apiCall('PUT',wrongScope+'/correct-unstarted-scope',manager,scopeCommand)));assert.deepEqual(changedScope.map(r=>r.statusCode).sort(),[200,201],changedScope.map(r=>r.body).join('\n'));assert.deepEqual(changedScope[0].json(),changedScope[1].json());
    const scopeReceipt=changedScope[0].json();assert.equal(scopeReceipt.prior.instructions,wrongBrief.json().instructions);assert.equal(scopeReceipt.prior.revokedAt,scopeReceipt.replacement.dispatchedAt);assert.equal(scopeReceipt.replacement.vendorId,vendor.id);assert.equal(scopeReceipt.replacement.unitId,unit.id);assert.equal(scopeReceipt.replacement.proof,null);assert.equal(scopeReceipt.reason,scopeCommand.reason);
    assert.deepEqual((await apiCall('POST',wrongScope+'/correct-unstarted-scope/recover',manager,scopeCommand)).json(),scopeReceipt);
    assert.equal((await apiCall('PUT',wrongScope+'/correct-unstarted-scope',manager,{...scopeCommand,reason:'Changed reason cannot replace exact receipt.'})).statusCode,409);
    const vendorScope=(await apiCall('GET','/mine',vendor)).json().work;assert.ok(!vendorScope.some((w:{id:string})=>w.id===wrongScopeId));assert.ok(vendorScope.some((w:{id:string;instructions:string})=>w.id===scopeReceipt.replacement.id&&w.instructions===scopeCommand.instructions));
    assert.equal((await apiCall('PUT',wrongScope+'/proof',vendor,proof)).statusCode,404);
    const [groupUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic group unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning();
    const groupPath='/dispatch-cohorts/'+randomUUID(),groupCommand={vendorId:vendor.id,instructions:'Inspect the common exterior latch at each reviewed location.',units:[{unitId:unit.id,jobId:randomUUID()},{unitId:groupUnit.id,jobId:randomUUID()}],eachUnitReviewed:true};
    assert.equal((await apiCall('PUT',groupPath,vendor,groupCommand)).statusCode,403);
    assert.equal((await apiCall('POST',groupPath+'/recover',manager,groupCommand)).statusCode,409);
    const wrongGroup={...groupCommand,units:[groupCommand.units[0],{...groupCommand.units[1],unitId:randomUUID()}]};
    assert.equal((await apiCall('PUT',groupPath,manager,wrongGroup)).statusCode,404);
    const collidedGroup={...groupCommand,units:[groupCommand.units[0],{...groupCommand.units[1],jobId:id}]};
    assert.equal((await apiCall('PUT',groupPath,manager,collidedGroup)).statusCode,409);
    assert.ok(!(await apiCall('GET','/routing',manager)).json().work.some((w:{id:string})=>w.id===groupCommand.units[0].jobId));
    const groupedDispatch=await Promise.all([apiCall('PUT',groupPath,manager,groupCommand),apiCall('PUT',groupPath,manager,groupCommand)]);
    assert.deepEqual(groupedDispatch.map(r=>r.statusCode).sort(),[200,201],groupedDispatch.map(r=>r.body).join('\n'));
    const dispatchedGroup=groupedDispatch[0].json().work;assert.equal(dispatchedGroup.length,2);
    assert.deepEqual(groupedDispatch[1].json().work,dispatchedGroup);
    assert.ok(groupCommand.units.every(entry=>dispatchedGroup.some((w:{id:string;unitId:string;vendorId:string;instructions:string})=>w.id===entry.jobId&&w.unitId===entry.unitId&&w.vendorId===vendor.id&&w.instructions===groupCommand.instructions)));
    assert.deepEqual((await apiCall('POST',groupPath+'/recover',manager,groupCommand)).json().work,dispatchedGroup);
    assert.equal((await apiCall('PUT',groupPath,manager,{...groupCommand,instructions:'Different instructions cannot overwrite the original cohort.'})).statusCode,409);
    const vendorGroupView=(await apiCall('GET','/mine',vendor)).json().work;
    assert.ok(groupCommand.units.every(entry=>vendorGroupView.some((w:{id:string})=>w.id===entry.jobId)));
    assert.equal((await apiCall('POST',groupPath+'/recover',outsider,groupCommand,outsider.currentTenantId)).statusCode,409);
    const groupHold={expectedVersion:2,paused:true,reason:'Synthetic vendor unavailable for any new group assignment.',requestId:randomUUID(),confirmed:true};
    assert.equal((await apiCall('PUT',vendorHoldPath,manager,groupHold)).statusCode,200);
    const newGroupPath='/dispatch-cohorts/'+randomUUID(),newGroupCommand={...groupCommand,units:groupCommand.units.map(entry=>({...entry,jobId:randomUUID()}))};
    assert.equal((await apiCall('PUT',newGroupPath,manager,newGroupCommand)).statusCode,409);
    assert.deepEqual((await apiCall('POST',groupPath+'/recover',manager,groupCommand)).json().work,dispatchedGroup);
    assert.ok(!(await apiCall('GET','/routing',manager)).json().work.some((w:{id:string})=>newGroupCommand.units.some(entry=>entry.jobId===w.id)));
    const checkpointJob=groupCommand.units[0].jobId,checkpointPath='/'+checkpointJob+'/progress';
    const checkpointSource=(await apiCall('GET',checkpointPath,vendor)).json();
    assert.equal(checkpointSource.canRecord,true);assert.deepEqual(checkpointSource.history,[]);
    const checkpointCommand={basis:checkpointSource.basis,requestId:randomUUID(),previousDigest:null,stage:'parts_pending',note:'Actual fictional inspection identifies replacement hardware still pending.',observedConfirmed:true};
    assert.equal((await apiCall('PUT',checkpointPath,manager,checkpointCommand)).statusCode,404);
    assert.equal((await apiCall('POST',checkpointPath+'/recover',vendor,checkpointCommand)).statusCode,409);
    assert.equal((await apiCall('PUT',checkpointPath,vendor,{...checkpointCommand,basis:'0'.repeat(64)})).statusCode,409);
    const checkpointRace=await Promise.all([apiCall('PUT',checkpointPath,vendor,checkpointCommand),apiCall('PUT',checkpointPath,vendor,checkpointCommand)]);
    assert.deepEqual(checkpointRace.map(r=>r.statusCode).sort(),[200,201],checkpointRace.map(r=>r.body).join('\n'));assert.deepEqual(checkpointRace[0].json(),checkpointRace[1].json());
    const checkpointProof=checkpointRace[0].json();assert.equal(checkpointProof.sequence,1);
    const managerCheckpoint=(await apiCall('GET',checkpointPath,manager)).json();assert.equal(managerCheckpoint.canRecord,false);assert.deepEqual(managerCheckpoint.history,[checkpointProof]);assert.equal((await apiCall('GET','/routing',manager)).json().work.find((r:{id:string})=>r.id===checkpointJob).hasProgress,true);
    assert.equal((await apiCall('GET',checkpointPath,reviewer)).statusCode,404);
    assert.equal((await apiCall('PUT',checkpointPath,vendor,{...checkpointCommand,note:'Changed historic checkpoint not allowed.'})).statusCode,409);
    const progressedGroup=(await apiCall('GET','/routing',manager)).json().work;
    const progressWithdraw={reviewedWork:groupCommand.units.map(entry=>({jobId:entry.jobId,assignmentDigest:progressedGroup.find((w:{id:string})=>w.id===entry.jobId).assignmentDigest})),confirmed:true};
    assert.equal((await apiCall('PUT','/revocation-cohorts/'+randomUUID(),manager,progressWithdraw)).statusCode,409);
    assert.equal((await apiCall('PUT','/'+checkpointJob+'/correct-unstarted-scope',manager,{assignmentDigest:progressWithdraw.reviewedWork[0].assignmentDigest,instructions:'Incorrect attempt to replace an already started fictional assignment.',reason:'Started assignment must retain progress evidence.',confirmed:true})).statusCode,409);
    const currentCheckpoint={...checkpointCommand,requestId:randomUUID(),previousDigest:checkpointProof.digest,stage:'working',note:'Observed replacement hardware now available.'};
    assert.equal((await apiCall('PUT',checkpointPath,vendor,currentCheckpoint)).statusCode,201);
    assert.equal((await apiCall('PUT','/'+checkpointJob+'/proof',vendor,{proof:'Actual synthetic completed work evidence.'})).statusCode,200);
    assert.equal((await apiCall('PUT',checkpointPath,vendor,{...currentCheckpoint,requestId:randomUUID()})).statusCode,409);
    assert.deepEqual((await apiCall('POST',checkpointPath+'/recover',vendor,checkpointCommand)).json(),checkpointProof);
    assert.equal((await apiCall('PUT','/'+checkpointJob+'/revoke',manager,{})).statusCode,200);
    assert.equal((await apiCall('GET',checkpointPath,vendor)).statusCode,404);
    assert.equal((await apiCall('POST',checkpointPath+'/recover',vendor,checkpointCommand)).statusCode,404);
    assert.equal((await apiCall('GET',checkpointPath,manager)).json().history.length,2);







  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
