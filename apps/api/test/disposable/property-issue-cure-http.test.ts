import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyIssueCureSchema,verifyPropertyIssueCureSchema} from '../../src/lib/industry/property-issue-cure.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/issue-cure';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA insufficient evidence leads to one exact new internal reinspection and independently recorded cure', async ()=>{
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
  await applyPropertyIssueCureSchema(databasePool);
  await applyPropertyIssueCureSchema(databasePool);
  await verifyPropertyIssueCureSchema(databasePool);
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
    await registerModuleShellRoutes(app);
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
    const ownerId=randomUUID(),asOf='2026-02-01';
    const owner=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/primary-owner-ledger/'+unit.id+'/transfers/'+ownerId,
      headers:signed(manager),payload:{ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true}});
    assert.equal(owner.statusCode,201,owner.body);
    const lookup=await call('GET','/designation/'+unit.id+'?asOf='+asOf,manager);
    assert.equal(lookup.statusCode,200,lookup.body);
    assert.deepEqual(lookup.json(),{receiptId:ownerId,asOf});
    assert.equal((await call('GET','/designation/'+unit.id+'?asOf='+asOf,vendor)).statusCode,403);
    const id=randomUUID(),path='/'+id;
    const body={unitId:unit.id,title:'Synthetic guard rail observation',summary:'Internal record of a fictional guard rail observation.',
      dueOn:'2026-12-31',representation:{asOf,receiptId:ownerId,confirmed:true}};
    assert.equal((await call('PUT',path,manager,{...body,representation:{asOf,receiptId:randomUUID(),confirmed:true}})).statusCode,409);
    assert.equal((await call('PUT',path,manager,{...body,representation:{...body.representation,confirmed:false}})).statusCode,400);
    const opened=await call('PUT',path,manager,body);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',path,manager,body)).json(),opened.json());
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',path,reviewer)).json().current.summary,undefined);
    const route={revision:1,investigatorId:alternate.id,reviewerId:reviewer.id};
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:manager.id})).statusCode,409);
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:alternate.id})).statusCode,409);
    const routed=await call('PUT',path+'/route',manager,route);
    assert.equal(routed.statusCode,200,routed.body);
    const ev=path+'/evidence/'+randomUUID();
    const evidence={kind:'observation',sourceRef:'SYNTHETIC-LOG-1',notes:'Initial observation only, not a completion check.'};
    assert.equal((await call('PUT',ev,reviewer,evidence)).statusCode,404);
    assert.equal((await call('PUT',ev,alternate,{...evidence,sourceRef:'https://example.test/private'})).statusCode,400);
    const pinned={...evidence,revision:routed.json().revision};
    assert.equal((await call('PUT',ev,alternate,{...pinned,revision:1})).statusCode,409);
    assert.equal((await call('PUT',ev,reviewer,pinned)).statusCode,404);
    assert.equal((await call('PUT',ev,outsider,pinned,outsider.currentTenantId)).statusCode,404);
    const recorded=await call('PUT',ev,alternate,pinned);
    assert.equal(recorded.statusCode,201,recorded.body);
    const replay=await call('PUT',ev,alternate,pinned);
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),recorded.json());
    assert.equal((await call('PUT',ev,alternate,{...evidence,notes:'Attempt to overwrite observation notes.'})).statusCode,409);
    const before=(await call('GET',path,reviewer)).json().current;
    const close={revision:before.revision,digest:before.digest,outcome:'cure_recorded',reason:'The fictional unit was rechecked.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',path+'/resolve',reviewer,close)).statusCode,409);
    const cured=await call('PUT',path+'/evidence/'+randomUUID(),alternate,{...evidence,kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-2'});
    assert.equal(cured.statusCode,201,cured.body);
    assert.equal((await call('PUT',path+'/resolve',reviewer,close)).statusCode,409);
    const updated=(await call('GET',path,reviewer)).json().current;
    assert.equal(updated.ownerReceiptId,ownerId);
    assert.equal(updated.ownerAccountId,undefined);
    const fresh={...close,revision:updated.revision,digest:updated.digest};
    assert.equal((await call('PUT',path+'/resolve',alternate,fresh)).statusCode,404);
    const reviewed=await Promise.all([1,2].map(()=>call('PUT',path+'/resolve',reviewer,fresh)));
    assert.ok(reviewed.every(r=>r.statusCode===200),reviewed.map(r=>r.body).join('\n'));
    assert.deepEqual(reviewed[0].json(),reviewed[1].json());
    assert.match(reviewed[0].json().resolutionHash,/^[a-f0-9]{64}$/);
    assert.equal((await call('PUT',path+'/resolve',reviewer,{...fresh,reason:'Attempt to revise the signed receipt.'})).statusCode,409);
    assert.equal((await call('PUT',path+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,409);
    assert.equal((await call('GET','',manager)).json().issues[0].summary,undefined);
    const failedId=randomUUID(),failed='/'+failedId,clock=await databasePool.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`);
    const today=clock.rows[0].today,yesterday=new Date(Date.parse(today+'T00:00:00Z')-86_400_000).toISOString().slice(0,10);
    assert.equal((await call('PUT',failed,manager,body)).statusCode,201);
    assert.equal((await call('PUT',failed+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',failed+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const appealId=randomUUID();
    const appeal=await call('PUT',failed+'/evidence/'+appealId,alternate,{kind:'appeal_record',sourceRef:'SYNTHETIC-APPEAL-04',
      notes:'Private appeal evidence: the observation is disputed.'});
    assert.equal(appeal.statusCode,201,appeal.body);
    const unreviewed=(await call('GET',failed,reviewer)).json().current;
    const appealPath=failed+'/appeal-disposition';
    const appealCommand={revision:unreviewed.revision,digest:unreviewed.digest,appealEvidenceId:appealId,
      outcome:'insufficient_evidence',reason:'No reliable post-repair measurement is in the record.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',appealPath,reviewer,{...appealCommand,appealEvidenceId:unreviewed.evidence[0].id})).statusCode,409);
    assert.equal((await call('PUT',appealPath,reviewer,{...appealCommand,digest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',appealPath,reviewer,{...appealCommand,outcome:'cure_recorded'})).statusCode,409);
    assert.equal((await call('PUT',appealPath,reviewer,{...appealCommand,internalOnlyConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT',appealPath,alternate,appealCommand)).statusCode,404);
    assert.equal((await call('PUT',appealPath,vendor,appealCommand)).statusCode,403);
    assert.equal((await call('PUT',appealPath,outsider,appealCommand,outsider.currentTenantId)).statusCode,404);
    const marked=await call('PUT',appealPath,reviewer,appealCommand);
    assert.equal(marked.statusCode,200,marked.body);
    const beforeReinspection=marked.json().issue;
    const disposition=marked.json().appealDisposition;
    assert.equal(disposition.appealEvidenceId,appealId);assert.equal(disposition.resolutionHash,beforeReinspection.resolutionHash);
    assert.doesNotMatch(JSON.stringify(disposition),/Private appeal evidence|SYNTHETIC-APPEAL-04|No reliable|reviewerId/);
    assert.deepEqual((await call('PUT',appealPath,reviewer,appealCommand)).json(),marked.json());
    assert.equal((await call('PUT',appealPath,reviewer,{...appealCommand,reason:'Attempt to revise an internal decision.'})).statusCode,409);
    assert.deepEqual((await call('GET',failed,manager)).json().appealDisposition,disposition);
    assert.equal((await call('GET',failed,resident)).json().appealDisposition,undefined);
    assert.equal((await call('GET',failed,vendor)).statusCode,403);
    const markers=await databasePool.query<{id:string;data:unknown}>(`SELECT id,data FROM module_workflow_items WHERE tenant_id=$1
      AND module_slug=$2 AND item_type='private_hoa_issue_appeal_disposition_v1'`,[tenant,slug]);
    assert.equal(markers.rows.length,1);assert.deepEqual(markers.rows[0].data,disposition);

    const newPlan='Measure and photograph the fictional guard rail attachment during a fresh internal inspection.';
    const plan={revision:beforeReinspection.revision,digest:beforeReinspection.digest,resolutionHash:beforeReinspection.resolutionHash,
      dueOn:today,plan:newPlan,confirmed:true};
    const command=failed+'/reinspection';
    assert.equal((await call('PUT',command,manager,{...plan,confirmed:false})).statusCode,400);
    assert.equal((await call('PUT',command,reviewer,plan)).statusCode,404);
    assert.equal((await call('PUT',command,vendor,plan)).statusCode,403);
    assert.equal((await call('PUT',command,outsider,plan,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',command,manager,{...plan,resolutionHash:'1'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',command,manager,{...plan,digest:'2'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',command,manager,{...plan,dueOn:yesterday})).statusCode,409);
    assert.equal((await call('PUT',path+'/reinspection',manager,{...plan,revision:fresh.revision,digest:fresh.digest,
      resolutionHash:reviewed[0].json().resolutionHash})).statusCode,409);
    const allowed=(await call('GET',failed,manager)).json();
    assert.deepEqual(allowed.reinspection,{canOpen:true,earliestDue:today,successor:null});
    assert.equal((await call('GET',failed,reviewer)).json().reinspection,undefined);
    const reinspection=await Promise.all([call('PUT',command,manager,plan),call('PUT',command,manager,plan)]);
    assert.deepEqual(reinspection.map(response=>response.statusCode).sort(),[200,201],reinspection.map(response=>response.body).join('\n'));
    assert.deepEqual(reinspection[0].json(),reinspection[1].json());
    const created=reinspection[0].json().issue,following='/'+created.id;
    assert.equal(created.unitId,unit.id);assert.equal(created.status,'unrouted');
    assert.equal((await call('PUT',command,manager,{...plan,plan:newPlan+' Changed copy.'})).statusCode,409);
    const preserved=(await call('GET',failed,manager)).json();
    assert.deepEqual(preserved.current,beforeReinspection);
    assert.deepEqual(preserved.reinspection.successor,{id:created.id,dueOn:today});
    assert.equal(preserved.reinspection.canOpen,false);
    const freshCase=(await call('GET',following,manager)).json();
    assert.deepEqual(freshCase.predecessor,{id:failedId,resolutionHash:beforeReinspection.resolutionHash});
    assert.equal(freshCase.current.summary,newPlan);
    assert.equal(freshCase.current.ownerReceiptId,null);
    assert.equal(freshCase.current.investigatorId,null);
    assert.equal(freshCase.current.reviewerId,null);
    assert.deepEqual(freshCase.current.evidence,[]);
    assert.equal((await call('GET',following,reviewer)).json().predecessor,undefined);
    assert.equal((await call('PUT',following+'/route',manager,{...route,reviewerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT',following+'/route',manager,route)).statusCode,200);
    const firstRead=(await call('GET',following,reviewer)).json();
    assert.equal(firstRead.canResolve,false);
    assert.equal((await call('PUT',following+'/resolve',reviewer,{...fresh,revision:firstRead.current.revision,digest:firstRead.current.digest})).statusCode,409);
    const newEvidence=await call('PUT',following+'/evidence/'+randomUUID(),alternate,{kind:'cure_check',sourceRef:'SYNTHETIC-RECHECK-301',
      notes:'Recorded the new attachment check after the first unresolved review.'});
    assert.equal(newEvidence.statusCode,201,newEvidence.body);
    const finalBasis=(await call('GET',following,reviewer)).json().current;
    const found=await call('PUT',following+'/resolve',reviewer,{...fresh,revision:finalBasis.revision,digest:finalBasis.digest});
    assert.equal(found.statusCode,200,found.body);
    assert.equal(found.json().outcome,'cure_recorded');
    assert.deepEqual((await call('GET',failed,manager)).json().current,beforeReinspection);
    const links=await databasePool.query<{id:string}>(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
      AND item_type='private_hoa_issue_reinspection_v1' AND data->>'priorIssueId'=$3`,[tenant,slug,failedId]);
    assert.equal(links.rows.length,1);
    const generic=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.equal(generic.statusCode,200,generic.body);
    assert.ok(!generic.body.includes(links.rows[0].id)&&!generic.body.includes(newPlan));
    assert.ok(!generic.body.includes(markers.rows[0].id)&&!generic.body.includes(appealId));
    const genericEdit=await api.inject({method:'PATCH',url:'/v1/modules/'+slug+'/industry-operations/'+links.rows[0].id,
      headers:signed(manager),payload:{expectedVersion:1,title:'Do not alter private lineage'}});
    assert.equal(genericEdit.statusCode,404,genericEdit.body);
    const readyPath='/'+randomUUID();assert.equal((await call('PUT',readyPath,manager,body)).statusCode,201);
    assert.equal((await call('PUT',readyPath+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',readyPath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const readyBasis=(await call('GET',readyPath,reviewer)).json().current;
    const readyOutcome=await call('PUT',readyPath+'/resolve',reviewer,{...fresh,revision:readyBasis.revision,digest:readyBasis.digest,outcome:'insufficient_evidence'});
    assert.equal(readyOutcome.statusCode,200,readyOutcome.body);
    const direct={...plan,revision:readyOutcome.json().revision,digest:readyOutcome.json().digest,resolutionHash:readyOutcome.json().resolutionHash,routing:{investigatorId:alternate.id,reviewerId:reviewer.id}};
    assert.equal((await call('PUT',readyPath+'/reinspection',manager,{...direct,routing:{investigatorId:resident.id,reviewerId:reviewer.id}})).statusCode,409);
    assert.equal((await call('GET',readyPath,manager)).json().reinspection.canOpen,true);
    const assignedDirect=await Promise.all([1,2].map(()=>call('PUT',readyPath+'/reinspection',manager,direct)));
    assert.deepEqual(assignedDirect.map(r=>r.statusCode).sort(),[200,201],assignedDirect.map(r=>r.body).join('\n'));
    const directly=assignedDirect[0].json().issue;assert.equal(directly.status,'routed');assert.equal(directly.investigatorId,alternate.id);assert.equal(directly.reviewerId,reviewer.id);
    const nativeDirect=(await call('GET','/'+directly.id,manager)).json();assert.equal(nativeDirect.current.revision,2);assert.deepEqual(nativeDirect.current.evidence,[]);assert.equal(nativeDirect.predecessor.id,readyPath.slice(1));
    assert.equal((await call('GET','/'+directly.id,reviewer)).json().canResolve,false);assert.equal((await call('GET','/'+directly.id,alternate)).json().canAdd,true);
    assert.equal((await call('PUT',readyPath+'/reinspection',manager,{...direct,routing:{investigatorId:reviewer.id,reviewerId:alternate.id}})).statusCode,409);
    const active='/'+randomUUID();
    assert.equal((await call('PUT',active,manager,body)).statusCode,201);
    assert.equal((await call('PUT',active+'/route',manager,route)).statusCode,200);
    const fromTwoSources=[1,2].map(number=>({target:active+'/evidence/'+randomUUID(),
      observation:{...evidence,revision:2,sourceRef:'SYNTHETIC-CROSSOVER-'+number}}));
    const attempts=await Promise.all(fromTwoSources.map(({target,observation})=>call('PUT',target,alternate,observation)));
    assert.deepEqual(attempts.map(response=>response.statusCode).sort(),[201,409]);
    const winner=fromTwoSources[attempts.findIndex(response=>response.statusCode===201)];
    const beforeArchive=(await call('GET',active,alternate)).json();
    assert.equal(beforeArchive.current.revision,3);
    assert.equal(beforeArchive.current.evidence.length,1);
    assert.equal(beforeArchive.canAdd,true);
    const recusalId=randomUUID(),recusalPath='/'+recusalId;
    assert.equal((await call('PUT',recusalPath,manager,body)).statusCode,201);
    assert.equal((await call('PUT',recusalPath+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',recusalPath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const recusalBasis=(await call('GET',recusalPath,reviewer)).json();
    assert.equal(recusalBasis.canRecuse,true);assert.equal(recusalBasis.current.revision,3);
    const recusal={revision:3,reason:'A possible conflict requires withdrawal from independent review.',confirmed:true};
    assert.equal((await call('PUT',recusalPath+'/recuse-reviewer',manager,recusal)).statusCode,404);
    assert.equal((await call('PUT',recusalPath+'/recuse-reviewer',reviewer,{...recusal,revision:2})).statusCode,409);
    const released=await call('PUT',recusalPath+'/recuse-reviewer',reviewer,recusal);
    assert.deepEqual(released.json(),{id:recusalId,unitId:unit.id,revision:4,reviewerRecused:true});assert.equal(released.statusCode,200);
    assert.deepEqual((await call('PUT',recusalPath+'/recuse-reviewer',reviewer,recusal)).json(),released.json());
    assert.equal((await call('PUT',recusalPath+'/recuse-reviewer',reviewer,{...recusal,reason:'A changed retry must not rewrite this record.'})).statusCode,409);
    const former=(await call('GET',recusalPath,reviewer)).json();
    assert.equal(former.current.summary,undefined);assert.equal(former.current.evidence,undefined);assert.equal(former.canResolve,false);
    assert.equal((await call('GET',recusalPath,alternate)).json().recusals,undefined);
    const author=(await call('GET',recusalPath,manager)).json();
    assert.equal(author.canRoute,true);assert.equal(author.current.investigatorId,alternate.id);assert.equal(author.current.reviewerId,null);
    assert.deepEqual(author.recusals,[{reviewerId:reviewer.id,reason:recusal.reason,returnedRevision:4}]);
    assert.deepEqual(author.current.evidence,recusalBasis.current.evidence);
    assert.equal((await call('PUT',recusalPath+'/route',manager,{revision:4,investigatorId:alternate.id,reviewerId:reviewer.id})).statusCode,409);
    assert.equal((await call('PUT',recusalPath+'/route',manager,{revision:4,investigatorId:reviewer.id,reviewerId:replacement.id})).statusCode,409);
    assert.equal((await call('PUT',recusalPath+'/route',manager,{revision:4,investigatorId:alternate.id,reviewerId:replacement.id})).statusCode,200);
    const replacementView=(await call('GET',recusalPath,replacement)).json();
    assert.equal(replacementView.canResolve,true);assert.equal(replacementView.recusals,undefined);
    assert.equal(replacementView.current.reviewerId,replacement.id);assert.deepEqual(replacementView.current.evidence,recusalBasis.current.evidence);
    assert.equal((await call('GET',recusalPath,reviewer)).json().current.evidence,undefined);
    assert.deepEqual((await call('PUT',recusalPath+'/recuse-reviewer',reviewer,recusal)).json(),released.json());
    const recusalMarkers=await databasePool.query<{id:string}>(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_issue_reviewer_recusal_v1'`,[tenant]);
    assert.equal(recusalMarkers.rows.length,1);
    const genericAfterRecusal=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.ok(!genericAfterRecusal.body.includes(recusalMarkers.rows[0].id)&&!genericAfterRecusal.body.includes(recusal.reason));
    const changeId=randomUUID(),changePath='/'+changeId;
    assert.equal((await call('PUT',changePath,manager,body)).statusCode,201);
    assert.equal((await call('PUT',changePath+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',changePath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const changeBasis=(await call('GET',changePath,manager)).json();assert.equal(changeBasis.canReplaceInvestigator,true);
    const change={revision:changeBasis.current.revision,digest:changeBasis.current.digest,oldInvestigatorId:alternate.id,newInvestigatorId:replacement.id,reason:'Current investigator unavailable for correction visit.',confirmed:true};
    assert.equal((await call('PUT',changePath+'/replace-investigator',reviewer,change)).statusCode,404);
    assert.equal((await call('PUT',changePath+'/replace-investigator',manager,{...change,newInvestigatorId:reviewer.id})).statusCode,409);
    assert.equal((await call('PUT',changePath+'/replace-investigator',manager,{...change,digest:'0'.repeat(64)})).statusCode,409);
    const replaced=await call('PUT',changePath+'/replace-investigator',manager,change);assert.equal(replaced.statusCode,200,replaced.body);
    assert.deepEqual((await call('PUT',changePath+'/replace-investigator',manager,change)).json(),replaced.json());
    assert.equal((await call('GET',changePath,alternate)).json().current.evidence,undefined);
    assert.equal((await call('PUT',changePath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,404);
    const newInvestigator=(await call('GET',changePath,replacement)).json();assert.equal(newInvestigator.canAdd,true);assert.deepEqual(newInvestigator.current.evidence,changeBasis.current.evidence);
    const protectedChange=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});assert.ok(!protectedChange.body.includes(change.reason));
    assert.equal(newInvestigator.investigatorReplacements,undefined);assert.equal(newInvestigator.current.reviewerId,reviewer.id);
    assert.equal((await call('PUT',changePath+'/evidence/'+randomUUID(),replacement,{kind:'cure_check',sourceRef:'REPLACEMENT-CURE',notes:'The replacement officer observed the corrected issue.'})).statusCode,201);
    const newBasis=(await call('GET',changePath,reviewer)).json().current;
    assert.equal((await call('PUT',changePath+'/resolve',reviewer,{revision:newBasis.revision,digest:newBasis.digest,outcome:'cure_recorded',reason:'Independent review confirmed actual cure.',internalOnlyConfirmed:true})).statusCode,200);
    const draftPath='/'+randomUUID(),draftCorrection=draftPath+'/correct-initial-draft';
    assert.equal((await call('PUT',draftPath,manager,body)).statusCode,201);
    const draftBasis=(await call('GET',draftPath,manager)).json();assert.equal(draftBasis.canCorrectInitialDraft,true);
    const fixDraft={revision:1,digest:draftBasis.current.digest,title:'Correct spelling in synthetic observation',summary:'Verified corrected description of the same internal issue.',reason:'Verified original wording contained a transcription error.',confirmed:true};
    assert.equal((await call('PUT',draftCorrection,reviewer,fixDraft)).statusCode,404);
    assert.equal((await call('PUT',draftCorrection,manager,{...fixDraft,digest:'f'.repeat(64)})).statusCode,409);
    const correctionPair=await Promise.all([1,2].map(()=>call('PUT',draftCorrection,manager,fixDraft)));
    assert.deepEqual(correctionPair.map(x=>x.statusCode),[200,200]);assert.deepEqual(correctionPair[0].json(),correctionPair[1].json());
    const corrected=correctionPair[0].json().issue;assert.equal(corrected.revision,2);assert.equal(corrected.summary,fixDraft.summary);
    assert.equal(corrected.dueOn,body.dueOn);assert.equal(corrected.ownerReceiptId,ownerId);assert.equal(corrected.status,'unrouted');
    assert.equal((await call('PUT',draftCorrection,manager,{...fixDraft,reason:'Different reason for same source.'})).statusCode,409);
    const draftHistory=await databasePool.query<{data:Record<string,string>}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_issue_initial_draft_correction_v1' AND data->>'issueId'=$2`,[tenant,draftPath.slice(1)]);
    assert.equal(draftHistory.rows.length,1);assert.equal(draftHistory.rows[0].data.previousSummary,body.summary);
    assert.equal((await call('PUT',draftPath+'/route',manager,{...route,revision:2})).statusCode,200);
    assert.equal((await call('PUT',draftCorrection,manager,fixDraft)).statusCode,409);
    assert.equal((await call('GET',draftPath,reviewer)).json().current.summary,fixDraft.summary);
    const followPath='/'+randomUUID();
    assert.equal((await call('PUT',followPath,manager,body)).statusCode,201);
    assert.equal((await call('PUT',followPath+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',followPath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const followBasis=(await call('GET',followPath,manager)).json();
    assert.equal(followBasis.canRescheduleFollowUp,true);
    const followCommand={revision:followBasis.current.revision,digest:followBasis.current.digest,oldDueOn:followBasis.current.dueOn,newDueOn:'2098-01-02',reason:'Internal review rescheduled for staff availability.',internalOnlyConfirmed:true};
    const followRoute=followPath+'/internal-follow-up';
    assert.equal((await call('PUT',followRoute,reviewer,followCommand)).statusCode,404);
    assert.equal((await call('POST',followRoute+'/recover',manager,followCommand)).statusCode,409);
    assert.equal((await call('PUT',followRoute,manager,{...followCommand,digest:'0'.repeat(64)})).statusCode,409);
    const followSaved=await Promise.all([call('PUT',followRoute,manager,followCommand),call('PUT',followRoute,manager,followCommand)]);
    assert.deepEqual(followSaved.map(r=>r.statusCode),[200,200],followSaved.map(r=>r.body).join('\n'));
    assert.deepEqual(followSaved[0].json(),followSaved[1].json());
    assert.deepEqual((await call('POST',followRoute+'/recover',manager,followCommand)).json(),followSaved[0].json());
    assert.equal((await call('POST',followRoute+'/recover',manager,{...followCommand,reason:'Different internal scheduling reason.'})).statusCode,409);
    const followAfter=(await call('GET',followPath,manager)).json();
    assert.equal(followAfter.current.dueOn,followCommand.newDueOn);
    assert.equal(followAfter.current.reviewerId,followBasis.current.reviewerId);
    assert.equal(followAfter.current.investigatorId,followBasis.current.investigatorId);
    assert.deepEqual(followAfter.current.evidence,followBasis.current.evidence);
    assert.equal(followAfter.current.ownerReceiptId,followBasis.current.ownerReceiptId);
    assert.equal(followAfter.current.revision,followBasis.current.revision+1);
    assert.equal(followAfter.followUpHistory.length,1);
    assert.equal(followAfter.followUpHistory[0].reason,followCommand.reason);
    const followReviewer=(await call('GET',followPath,reviewer)).json();
    assert.equal(followReviewer.current.dueOn,followCommand.newDueOn);
    assert.equal(followReviewer.followUpHistory,undefined);
    assert.equal(followReviewer.canRescheduleFollowUp,undefined);
    assert.equal((await call('PUT',followPath+'/resolve',reviewer,{revision:followBasis.current.revision,digest:followBasis.current.digest,outcome:'insufficient_evidence',reason:'Stale reviewed source.',internalOnlyConfirmed:true})).statusCode,409);
    const followNext={revision:followAfter.current.revision,digest:followAfter.current.digest,oldDueOn:followAfter.current.dueOn,newDueOn:'2098-01-09',reason:'Internal team follow-up moved again.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',followRoute,manager,followNext)).statusCode,200);
    assert.equal((await call('POST',followRoute+'/recover',manager,followCommand)).statusCode,409);
    assert.equal((await call('GET',followPath,manager)).json().followUpHistory.length,2);
    const secondFollow='/'+randomUUID();
    assert.equal((await call('PUT',secondFollow,manager,body)).statusCode,201);
    assert.equal((await call('PUT',secondFollow+'/route',manager,route)).statusCode,200);
    const bothBasis=[(await call('GET',followPath,manager)).json().current,(await call('GET',secondFollow,manager)).json().current];
    const cohortEntries=bothBasis.map((r,i)=>({issueId:r.id,unitId:r.unitId,revision:r.revision,digest:r.digest,oldDueOn:r.dueOn,newDueOn:i===0?'2098-01-15':'2098-01-16',reason:'Separate staff capacity follow-up review '+i,internalOnlyConfirmed:true}));
    const followRound='/internal-follow-up-round',followBatch={entries:cohortEntries};
    assert.equal((await call('PUT',followRound,reviewer,followBatch)).statusCode,404);
    assert.equal((await call('POST',followRound+'/recover',manager,followBatch)).statusCode,409);
    assert.equal((await call('PUT',followRound,manager,{entries:[cohortEntries[0],{...cohortEntries[1],digest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET',followPath,manager)).json().current.revision,bothBasis[0].revision);
    const batchResults=await Promise.all([call('PUT',followRound,manager,followBatch),call('PUT',followRound,manager,followBatch)]);
    assert.ok(batchResults.every(r=>r.statusCode===200));assert.deepEqual(batchResults.map(r=>r.json().written).sort(),[false,true]);assert.deepEqual(batchResults[0].json().receipts,batchResults[1].json().receipts);
    assert.equal((await call('POST',followRound+'/recover',manager,followBatch)).json().written,false);
    assert.equal((await call('POST',followRound+'/recover',reviewer,followBatch)).statusCode,404);
    assert.equal((await call('PUT',followRound,manager,{entries:[cohortEntries[0],{...cohortEntries[1],reason:'Different retained scheduling reason'}]})).statusCode,409);
    for(const [i,path] of [followPath,secondFollow].entries()){const current=(await call('GET',path,manager)).json().current;assert.equal(current.dueOn,cohortEntries[i].newDueOn);assert.equal(current.revision,bothBasis[i].revision+1);assert.equal(current.reviewerId,bothBasis[i].reviewerId);assert.equal(current.investigatorId,bothBasis[i].investigatorId);assert.deepEqual(current.evidence,bothBasis[i].evidence);}

    const privateFollow=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.ok(!privateFollow.body.includes(followCommand.reason));
    const newRound='/'+randomUUID();
    assert.equal((await call('PUT',newRound,manager,body)).statusCode,201);
    assert.equal((await call('PUT',newRound+'/route',manager,route)).statusCode,200);
    const roundPaths=['/'+directly.id,newRound],roundRows=[];
    for(const path of roundPaths){const read=(await call('GET',path,alternate)).json();assert.equal(read.canFieldRound,true);roundRows.push(read.current);}
    const entries=roundRows.map((row,i)=>({issueId:row.id,unitId:row.unitId,revision:row.revision,digest:row.digest,evidenceId:randomUUID(),kind:i===0?'observation':'cure_check',sourceRef:'FIELD-ROUND-'+i,notes:'Separately observed physical issue '+i}));
    const round={entries,eachObservedConfirmed:true},roundPath='/field-observation-round';
    assert.equal((await call('PUT',roundPath,manager,round)).statusCode,404);
    assert.equal((await call('PUT',roundPath,reviewer,round)).statusCode,404);
    assert.equal((await call('POST',roundPath+'/recover',alternate,round)).statusCode,409);
    assert.equal((await call('PUT',roundPath,alternate,{...round,entries:[entries[0],{...entries[1],digest:'0'.repeat(64)}]})).statusCode,409);
    for(const path of roundPaths)assert.equal((await call('GET',path,alternate)).json().current.evidence.length,0);
    const savedRound=await Promise.all([call('PUT',roundPath,alternate,round),call('PUT',roundPath,alternate,round)]);
    assert.deepEqual(savedRound.map(r=>r.statusCode).sort(),[200,201],savedRound.map(r=>r.body).join('\n'));
    assert.deepEqual(savedRound[0].json(),savedRound[1].json());assert.deepEqual((await call('POST',roundPath+'/recover',alternate,round)).json(),savedRound[0].json());
    const reviewRows=[];
    for(const path of roundPaths){const reviewed=(await call('GET',path,reviewer)).json();assert.equal(reviewed.canResolve,true);assert.equal(reviewed.current.outcome,null);assert.equal(reviewed.current.evidence.length,1);reviewRows.push(reviewed.current);}
    const reviewedEntries=reviewRows.map((r,i)=>({issueId:r.id,unitId:r.unitId,revision:r.revision,digest:r.digest,outcome:i===0?'insufficient_evidence':'cure_recorded',reason:'Separate independent review '+i}));
    const reviewRound={entries:reviewedEntries,eachIndependentlyReviewed:true},reviewPath='/independent-review-round';
    assert.equal((await call('PUT',reviewPath,alternate,reviewRound)).statusCode,404);
    assert.equal((await call('POST',reviewPath+'/recover',reviewer,reviewRound)).statusCode,409);
    assert.equal((await call('PUT',reviewPath,reviewer,{...reviewRound,entries:[{...reviewedEntries[0],outcome:'cure_recorded'},reviewedEntries[1]]})).statusCode,409);
    for(const path of roundPaths)assert.equal((await call('GET',path,reviewer)).json().current.outcome,null);
    const settled=await Promise.all([call('PUT',reviewPath,reviewer,reviewRound),call('PUT',reviewPath,reviewer,reviewRound)]);
    assert.deepEqual(settled.map(r=>r.statusCode).sort(),[200,201],settled.map(r=>r.body).join('\n'));assert.deepEqual(settled[0].json(),settled[1].json());
    assert.deepEqual((await call('POST',reviewPath+'/recover',reviewer,reviewRound)).json(),settled[0].json());
    for(const [i,path] of roundPaths.entries()){const result=(await call('GET',path,reviewer)).json();assert.equal(result.current.outcome,reviewedEntries[i].outcome);assert.equal(result.current.evidence.length,1);}

    const unavailablePath='/'+randomUUID();
    assert.equal((await call('PUT',unavailablePath,manager,body)).statusCode,201);
    assert.equal((await call('PUT',unavailablePath+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',unavailablePath+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const unavailableBasis=(await call('GET',unavailablePath,manager)).json().current;
    const reviewerChange={revision:unavailableBasis.revision,digest:unavailableBasis.digest,oldReviewerId:reviewer.id,newReviewerId:replacement.id,reason:'Original reviewer no longer holds current officer eligibility.',confirmed:true};
    assert.equal((await call('PUT',unavailablePath+'/replace-unavailable-reviewer',manager,reviewerChange)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    assert.equal((await call('GET',unavailablePath,manager)).json().canReplaceReviewer,true);
    assert.equal((await call('PUT',unavailablePath+'/replace-unavailable-reviewer',manager,{...reviewerChange,newReviewerId:alternate.id})).statusCode,409);
    assert.equal((await call('PUT',unavailablePath+'/replace-unavailable-reviewer',manager,{...reviewerChange,digest:'0'.repeat(64)})).statusCode,409);
    const reviewerChanged=await Promise.all([1,2].map(()=>call('PUT',unavailablePath+'/replace-unavailable-reviewer',manager,reviewerChange)));
    assert.ok(reviewerChanged.every(r=>r.statusCode===200),reviewerChanged.map(r=>r.body).join('\n'));assert.deepEqual(reviewerChanged[0].json(),reviewerChanged[1].json());
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    const replacementReview=(await call('GET',unavailablePath,replacement)).json();assert.equal(replacementReview.canResolve,true);assert.deepEqual(replacementReview.current.evidence,unavailableBasis.evidence);assert.equal(replacementReview.current.investigatorId,alternate.id);
    assert.equal((await call('GET',unavailablePath,reviewer)).json().current.evidence,undefined);
    const replacementResolution={revision:replacementReview.current.revision,digest:replacementReview.current.digest,outcome:'insufficient_evidence',reason:'New independent reviewer examined current retained evidence.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',unavailablePath+'/resolve',reviewer,replacementResolution)).statusCode,404);
    assert.equal((await call('PUT',unavailablePath+'/resolve',replacement,replacementResolution)).statusCode,200);
    const operationalIssue='/'+randomUUID(),operationalPath=operationalIssue+'/create-maintenance';
    assert.equal((await call('PUT',operationalIssue,manager,body)).statusCode,201);
    assert.equal((await call('PUT',operationalIssue+'/route',manager,route)).statusCode,200);
    const notObserved=(await call('GET',operationalIssue,manager)).json().current;
    const createOperational={revision:notObserved.revision,digest:notObserved.digest,title:'Secure loose fixture railing',description:'Inspect and tighten the loose mounting brackets at the fixture location.',category:'other',priority:'standard',dueDate:'2026-12-30',operationalOnlyConfirmed:true};
    assert.equal((await call('PUT',operationalPath,manager,createOperational)).statusCode,409);
    assert.equal((await call('PUT',operationalIssue+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const observedOperational=(await call('GET',operationalIssue,manager)).json();assert.equal(observedOperational.canCreateMaintenance,true);
    const operationalCommand={...createOperational,revision:observedOperational.current.revision,digest:observedOperational.current.digest};
    assert.equal((await call('PUT',operationalPath,reviewer,operationalCommand)).statusCode,404);
    assert.equal((await call('PUT',operationalPath,manager,{...operationalCommand,title:body.title})).statusCode,409);
    assert.equal((await call('PUT',operationalPath,manager,createOperational)).statusCode,409);
    const operationalPair=await Promise.all([1,2].map(()=>call('PUT',operationalPath,manager,operationalCommand)));
    assert.deepEqual(operationalPair.map(r=>r.statusCode).sort(),[200,201],operationalPair.map(r=>r.body).join(' '));assert.deepEqual(operationalPair[0].json(),operationalPair[1].json());
    const nativeOrderId=operationalPair[0].json().receipt.workId;
    const nativeOrder=await databasePool.query<{data:Record<string,unknown>;title:string;status:string}>(`SELECT data,title,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND item_type='industry_v1:maintenance'`,[tenant,nativeOrderId]);
    assert.equal(nativeOrder.rows.length,1);assert.equal(nativeOrder.rows[0].status,'reported');assert.equal(nativeOrder.rows[0].title,operationalCommand.title);
    assert.equal(nativeOrder.rows[0].data.unitId,unit.id);assert.equal(nativeOrder.rows[0].data.assignee,null);
    assert.equal(nativeOrder.rows[0].data.description,operationalCommand.description);
    assert.doesNotMatch(JSON.stringify(nativeOrder.rows[0]),/SYNTHETIC-LOG-1|fictional guard rail observation|ownerReceiptId|issueId/);
    const operationalAfter=(await call('GET',operationalIssue,manager)).json();
    assert.deepEqual(operationalAfter.current,observedOperational.current);assert.deepEqual(operationalAfter.maintenance,{workId:nativeOrderId,status:'reported'});
    assert.equal((await call('GET',operationalIssue,reviewer)).json().maintenance,undefined);
    assert.equal((await call('PUT',operationalPath,manager,{...operationalCommand,description:'Different operational scope.'})).statusCode,409);
    const postRepairPath=operationalIssue+'/accepted-maintenance-check';
    const initialPostRepair={revision:operationalAfter.current.revision,issueDigest:operationalAfter.current.digest,workId:nativeOrderId,workVersion:1,
      workDigest:'a'.repeat(64),evidenceId:randomUUID(),notes:'Personally checked the mounting brackets after the actual repair.',performedConfirmed:true};
    assert.equal((await call('PUT',postRepairPath,manager,initialPostRepair)).statusCode,409);
    let nativeVersion=1;
    for(const [status,data,who] of [
      ['assigned',{assignee:'Synthetic maintenance worker'},alternate],
      ['scheduled',{scheduledDate:'2026-12-30'},alternate],
      ['awaiting_acceptance',{resolution:'Synthetic work completed and ready for independent verification.'},alternate],
      ['accepted',{reviewNote:'Separate manager reviewed the actual synthetic repair.'},replacement],
    ] as const){
      const changed=await api.inject({method:'PATCH',url:'/v1/modules/'+slug+'/industry-operations/'+nativeOrderId,headers:signed(who),
        payload:{expectedVersion:nativeVersion,status,data}});assert.equal(changed.statusCode,200,changed.body);nativeVersion=changed.json().version;
    }
    const acceptedOperational=(await call('GET',operationalIssue,manager)).json();
    assert.equal(acceptedOperational.maintenanceCheckBasis.workVersion,nativeVersion);
    assert.equal((await call('GET',operationalIssue,reviewer)).json().maintenanceCheckBasis,undefined);
    const observedRepair={...initialPostRepair,...acceptedOperational.maintenanceCheckBasis};
    assert.equal((await call('PUT',postRepairPath,reviewer,observedRepair)).statusCode,404);
    assert.equal((await call('PUT',postRepairPath,manager,{...observedRepair,workDigest:'f'.repeat(64)})).statusCode,409);
    const checkPair=await Promise.all([1,2].map(()=>call('PUT',postRepairPath,manager,observedRepair)));
    assert.deepEqual(checkPair.map(r=>r.statusCode).sort(),[200,201],checkPair.map(r=>r.body).join(' '));assert.deepEqual(checkPair[0].json(),checkPair[1].json());
    assert.equal(checkPair[0].json().evidence.kind,'cure_check');assert.equal(checkPair[0].json().evidence.notes,observedRepair.notes);
    assert.equal(checkPair[0].json().issue.status,'routed');
    assert.equal((await call('PUT',postRepairPath,manager,{...observedRepair,notes:'Different actual observation.'})).statusCode,409);
    const afterWorkCheck=(await call('GET',operationalIssue,reviewer)).json();
    assert.equal(afterWorkCheck.current.outcome,null);assert.equal(afterWorkCheck.current.evidence.length,2);assert.equal(afterWorkCheck.canResolve,true);
    assert.equal(afterWorkCheck.maintenanceCheckRecorded,undefined);
    const workUnchanged=await databasePool.query<{status:string;version:number}>(`SELECT status,version FROM module_workflow_items WHERE tenant_id=$1 AND id=$2`,[tenant,nativeOrderId]);
    assert.deepEqual(workUnchanged.rows[0],{status:'accepted',version:nativeVersion});
    const linkedBasis=afterWorkCheck.linkedMaintenanceReview;
    assert.equal(linkedBasis.workId,nativeOrderId);assert.equal(linkedBasis.evidenceId,observedRepair.evidenceId);
    assert.equal(linkedBasis.workVersion,nativeVersion);
    assert.doesNotMatch(JSON.stringify(linkedBasis),/Synthetic work completed|Separate manager reviewed|submittedBy|acceptedBy/);
    const linkedCure={revision:afterWorkCheck.current.revision,digest:afterWorkCheck.current.digest,outcome:'cure_recorded',reason:'Independently reviewed the actual linked field check.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',operationalIssue+'/resolve',reviewer,linkedCure)).statusCode,409);
    assert.equal((await call('PUT',operationalIssue+'/resolve',reviewer,{...linkedCure,reviewedMaintenanceDigest:'e'.repeat(64)})).statusCode,409);
    const anotherReview='/'+randomUUID();
    assert.equal((await call('PUT',anotherReview,manager,body)).statusCode,201);
    assert.equal((await call('PUT',anotherReview+'/route',manager,route)).statusCode,200);
    assert.equal((await call('PUT',anotherReview+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,201);
    const anotherBasis=(await call('GET',anotherReview,reviewer)).json().current;
    const linkedRound={eachIndependentlyReviewed:true,entries:[
      {issueId:operationalIssue.slice(1),unitId:unit.id,revision:linkedCure.revision,digest:linkedCure.digest,outcome:linkedCure.outcome,reason:linkedCure.reason},
      {issueId:anotherReview.slice(1),unitId:unit.id,revision:anotherBasis.revision,digest:anotherBasis.digest,outcome:'insufficient_evidence',reason:'Separate synthetic finding requires more evidence.'}]};
    assert.equal((await call('PUT','/independent-review-round',reviewer,linkedRound)).statusCode,409);
    assert.equal((await call('GET',anotherReview,reviewer)).json().current.outcome,null);
    const linkedAppealId=randomUUID();
    assert.equal((await call('PUT',operationalIssue+'/evidence/'+linkedAppealId,alternate,{kind:'appeal_record',sourceRef:'SYNTHETIC-FOLLOWUP',notes:'Retained synthetic private appeal evidence.'})).statusCode,201);
    const linkedAppealBasis=(await call('GET',operationalIssue,reviewer)).json();
    const linkedAppeal={...linkedCure,revision:linkedAppealBasis.current.revision,digest:linkedAppealBasis.current.digest,appealEvidenceId:linkedAppealId};
    assert.equal((await call('PUT',operationalIssue+'/appeal-disposition',reviewer,linkedAppeal)).statusCode,409);
    assert.equal((await call('PUT',operationalIssue+'/appeal-disposition',reviewer,{...linkedAppeal,reviewedMaintenanceDigest:linkedBasis.reviewDigest})).statusCode,409);
    const linkedReviewCommand={...linkedAppeal,reviewedMaintenanceDigest:linkedAppealBasis.linkedMaintenanceReview.reviewDigest};
    const independentLinked=await call('PUT',operationalIssue+'/appeal-disposition',reviewer,linkedReviewCommand);
    assert.equal(independentLinked.statusCode,200,independentLinked.body);
    assert.equal(independentLinked.json().issue.outcome,'cure_recorded');
    assert.deepEqual((await call('PUT',operationalIssue+'/appeal-disposition',reviewer,linkedReviewCommand)).json(),independentLinked.json());
    const linkedWitness=await databasePool.query<{created_by_user_id:string;data:Record<string,string>}>(`SELECT created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_issue_maintenance_review_v1' AND data->>'issueId'=$2`,[tenant,operationalIssue.slice(1)]);
    assert.equal(linkedWitness.rows.length,1);assert.equal(linkedWitness.rows[0].created_by_user_id,reviewer.id);
    assert.equal(linkedWitness.rows[0].data.reviewDigest,linkedReviewCommand.reviewedMaintenanceDigest);

    await databasePool.query("UPDATE module_workflow_items SET status='archived' WHERE tenant_id=$1 AND id=$2",[tenant,unit.id]);
    assert.equal((await call('PUT',command,manager,plan)).statusCode,404);
    const inactive=(await call('GET',active,alternate)).json();
    assert.equal(inactive.canAdd,false);
    assert.deepEqual(inactive.current,beforeArchive.current);
    const unrelatedReceipt=active+'/evidence/'+randomUUID();
    assert.equal((await call('PUT',unrelatedReceipt,alternate,{...evidence,revision:3})).statusCode,404);
    assert.equal((await call('PUT',unrelatedReceipt,alternate,evidence)).statusCode,404);
    const saved=await call('PUT',winner.target,alternate,winner.observation);
    assert.equal(saved.statusCode,200,saved.body);
    assert.equal(saved.json().evidence.sourceRef,winner.observation.sourceRef);
    assert.equal((await call('PUT',winner.target,alternate,{...winner.observation,sourceRef:'SYNTHETIC-CHANGED'})).statusCode,409);
    assert.deepEqual((await call('GET',active,alternate)).json().current,inactive.current);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_internal_issues','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await databasePool.query("DELETE FROM activity_feed WHERE tenant_id=ANY($1) AND entity_type='industry_v1:maintenance'",[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
