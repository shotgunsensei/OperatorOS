import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyArcSchema,verifyPropertyArcSchema} from '../../src/lib/industry/property-arc.js';
import {applyPropertyPolicyRecordsSchema} from '../../src/lib/industry/property-policy-records.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/architectural-review';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA ARC requires a conflict-free assigned reviewer and an exact versioned reason', async ()=>{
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
  await applyPropertyArcSchema(databasePool);await applyPropertyPolicyRecordsSchema(databasePool);
  await applyPropertyArcSchema(databasePool);
  await verifyPropertyArcSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,alternate]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,alternate].map(user=>({
      tenantId:tenant,userId:user.id,role:user===vendor?'member' as const:'admin' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,alternate].map(user=>({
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
    const owner=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/primary-owner-ledger/'+unit.id+'/transfers/'+randomUUID(),
      headers:signed(manager),payload:{ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true}});
    assert.equal(owner.statusCode,201,owner.body);
    const id=randomUUID(),first=randomUUID(),path='/'+id;
    const body={unitId:unit.id,title:'Synthetic exterior improvement',expectedRevision:null,
      summary:'Private description of the proposed fictional exterior improvement.',amendmentReason:null};
    const draft=(key:string,user:FixtureUser,data:Record<string,unknown>)=>call('PUT',path+'/drafts/'+key,user,data);
    const assign=(revision:number,user:FixtureUser,reviewerId:string)=>call('PUT',path+'/revisions/'+revision+'/assign',user,{reviewerId});
    const decide=(version:number,user:FixtureUser,digest:string,reason='Fits the recorded internal review criteria.')=>
      call('PUT',path+'/revisions/'+version+'/decide',user,{digest,internalOnlyConfirmed:true,outcome:'recommended',reason});
    const created=await draft(first,manager,body);
    assert.equal(created.statusCode,201,created.body);
    assert.equal(created.headers['cache-control'],'no-store');
    assert.deepEqual((await draft(first,manager,body)).json(),created.json());
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',path,alternate)).json().current.summary,undefined);
    assert.equal((await call('GET','',reviewer)).json().requests[0].summary,undefined);
    assert.equal((await assign(1,manager,manager.id)).statusCode,409);
    assert.equal((await assign(1,manager,resident.id)).statusCode,409);
    assert.equal((await assign(1,manager,vendor.id)).statusCode,409);
    const assigned=await assign(1,manager,reviewer.id);
    assert.equal(assigned.statusCode,200,assigned.body);
    const sealed=await call('GET',path,reviewer);
    assert.equal(sealed.json().current.summary,body.summary);
    const recusal=await call('PUT',path+'/revisions/1/recuse',reviewer,{reason:'Potential personal conflict disclosed.'});
    assert.equal(recusal.statusCode,200,recusal.body);
    assert.equal((await call('GET',path,reviewer)).json().current.summary,undefined);
    assert.equal((await decide(1,reviewer,sealed.json().current.digest)).statusCode,409);
    const redraft=await draft(randomUUID(),manager,{...body,expectedRevision:1,amendmentReason:'Updated the scope before reassignment.'});
    assert.equal(redraft.statusCode,201,redraft.body);
    assert.equal((await assign(2,manager,reviewer.id)).statusCode,409);
    const routed=await assign(2,manager,alternate.id);
    assert.equal(routed.statusCode,200,routed.body);
    const second=await call('GET',path,alternate);
    assert.equal(second.json().canDecide,true);
    assert.equal((await decide(2,alternate,sealed.json().current.digest)).statusCode,409);
    assert.equal((await decide(2,manager,second.json().current.digest)).statusCode,409);
    const decisions=await Promise.all([1,2].map(()=>decide(2,alternate,second.json().current.digest)));
    assert.ok(decisions.every(r=>r.statusCode===200),decisions.map(r=>r.body).join('\n'));
    assert.deepEqual(decisions[0].json(),decisions[1].json());
    assert.match(decisions[0].json().decisionHash,/^[a-f0-9]{64}$/);
    assert.equal(decisions[0].json().unitId,unit.id);
    assert.equal((await decide(2,alternate,second.json().current.digest,'Different retrospective decision reason')).statusCode,409);
    assert.equal((await draft(randomUUID(),manager,{...body,expectedRevision:2,amendmentReason:'Cannot overwrite a final recommendation.'})).statusCode,409);
    assert.equal((await call('GET',path,manager)).json().history[0].decisionHash,decisions[0].json().decisionHash);
    assert.equal((await call('GET',path,reviewer)).json().current.decisionReason,undefined);
    assert.equal((await draft(randomUUID(),manager,{...body,expectedRevision:2,summary:'Different fictional scope cannot reopen a recommendation.',
      amendmentReason:'Try to change approved internal recommendations.',previousDecisionHash:decisions[0].json().decisionHash})).statusCode,409);

    const roundCases=[randomUUID(),randomUUID()];
    const roundDrafts=[randomUUID(),randomUUID()];
    for(let i=0;i<2;i++){const result=await call('PUT','/'+roundCases[i]+'/drafts/'+roundDrafts[i],manager,{...body,title:'Routing round '+(i+1)});assert.equal(result.statusCode,201,result.body);}
    const entries=roundCases.map((caseId,i)=>({caseId,unitId:unit.id,revision:1,draftId:roundDrafts[i],reviewerId:i?alternate.id:reviewer.id}));
    const createRound=(list:typeof entries)=>call('PUT','/routing-round',manager,{entries:list,routingOnlyConfirmed:true});
    const invalidRound=await createRound([entries[0],{...entries[1],reviewerId:resident.id}]);
    assert.equal(invalidRound.statusCode,409,invalidRound.body);
    assert.equal((await call('GET','/'+roundCases[0],manager)).json().current.status,'unassigned');
    const staleRound=await createRound([entries[0],{...entries[1],draftId:randomUUID()}]);
    assert.equal(staleRound.statusCode,409,staleRound.body);
    const actualRound=await createRound(entries);
    assert.equal(actualRound.statusCode,201,actualRound.body);
    assert.equal(actualRound.json().receipts.length,2);
    assert.ok(actualRound.json().receipts.every((r:any)=>r.assignedBy===manager.id&&!('summary' in r)));
    assert.equal((await createRound(entries)).statusCode,409);
    const verifyRound=await api.inject({method:'POST',url:base+'/routing-round/verify',headers:signed(manager),payload:{entries,routingOnlyConfirmed:true}});
    assert.equal(verifyRound.statusCode,200,verifyRound.body);
    assert.deepEqual(verifyRound.json(),actualRound.json());
    const otherManager=await api.inject({method:'POST',url:base+'/routing-round/verify',headers:signed(alternate),payload:{entries,routingOnlyConfirmed:true}});
    assert.equal(otherManager.statusCode,409,otherManager.body);
    assert.equal((await call('GET','/'+roundCases[0],reviewer)).json().current.summary,body.summary);
    assert.equal((await call('GET','/'+roundCases[0],alternate)).json().current.summary,undefined);

    const decisionCases=[randomUUID(),randomUUID()];
    for(let i=0;i<2;i++){
      const saved=await call('PUT','/'+decisionCases[i]+'/drafts/'+randomUUID(),manager,{...body,title:'Decision round '+(i+1)});
      assert.equal(saved.statusCode,201,saved.body);
      const assigned=await call('PUT','/'+decisionCases[i]+'/revisions/1/assign',manager,{reviewerId:reviewer.id});
      assert.equal(assigned.statusCode,200,assigned.body);
    }
    const ownRound=await call('GET','/decision-round',reviewer);
    assert.equal(ownRound.statusCode,200,ownRound.body);
    const roundPackets=ownRound.json().packets.filter((p:any)=>decisionCases.includes(p.id));
    assert.equal(roundPackets.length,2);
    assert.ok(roundPackets.every((p:any)=>p.summary===body.summary&&p.reviewerId===reviewer.id));
    const otherQueue=await call('GET','/decision-round',alternate);
    assert.ok(otherQueue.json().packets.every((p:any)=>!decisionCases.includes(p.id)));
    const roundDecisions=roundPackets.map((p:any,i:number)=>({caseId:p.id,unitId:p.unitId,revision:p.revision,digest:p.digest,outcome:i?'more_information':'recommended',reason:i?'Further measurements required.':'Reviewed scope fits internal criteria.',internalOnlyConfirmed:true}));
    const incorrect=await call('PUT','/decision-round',reviewer,{entries:[roundDecisions[0],{...roundDecisions[1],digest:'0'.repeat(64)}]});
    assert.equal(incorrect.statusCode,409,incorrect.body);
    assert.equal((await call('GET','/'+roundDecisions[0].caseId,reviewer)).json().current.status,'assigned');
    const roundDone=await call('PUT','/decision-round',reviewer,{entries:roundDecisions});
    assert.equal(roundDone.statusCode,201,roundDone.body);
    assert.equal(roundDone.json().receipts.length,2);
    assert.equal(new Set(roundDone.json().receipts.map((r:any)=>r.decidedAt)).size,1);
    assert.equal((await call('PUT','/decision-round',reviewer,{entries:roundDecisions})).statusCode,409);
    const recoveredRound=await api.inject({method:'POST',url:base+'/decision-round/verify',headers:signed(reviewer),payload:{entries:roundDecisions}});
    assert.equal(recoveredRound.statusCode,200,recoveredRound.body);
    assert.deepEqual(recoveredRound.json(),roundDone.json());
    const foreignReview=await api.inject({method:'POST',url:base+'/decision-round/verify',headers:signed(alternate),payload:{entries:roundDecisions}});
    assert.equal(foreignReview.statusCode,409,foreignReview.body);

    const declinedPath='/'+randomUUID();
    const draftDeclined=(key:string,user:FixtureUser,data:Record<string,unknown>,tenantId=tenant)=>
      call('PUT',declinedPath+'/drafts/'+key,user,data,tenantId);
    const prior=await draftDeclined(randomUUID(),manager,body);
    assert.equal(prior.statusCode,201,prior.body);
    assert.equal((await call('PUT',declinedPath+'/revisions/1/assign',manager,{reviewerId:alternate.id})).statusCode,200);
    const assignedDecline=await call('GET',declinedPath,alternate);
    const declined=await call('PUT',declinedPath+'/revisions/1/decide',alternate,{digest:assignedDecline.json().current.digest,
      internalOnlyConfirmed:true,outcome:'not_recommended',reason:'The fictional drawing leaves out required dimensions.'});
    assert.equal(declined.statusCode,200,declined.body);
    const decisionHash=declined.json().decisionHash;
    assert.equal((await call('GET',declinedPath,manager)).json().canResubmit,true);
    assert.equal((await call('GET',declinedPath,alternate)).json().canResubmit,false);
    const changed={...body,expectedRevision:1,summary:'Updated fictional scope now includes the required dimensions.',
      amendmentReason:'Added previously missing dimensions before independent review.'};
    assert.equal((await draftDeclined(randomUUID(),manager,changed)).statusCode,409);
    assert.equal((await draftDeclined(randomUUID(),manager,{...changed,previousDecisionHash:'0'.repeat(64)})).statusCode,409);
    assert.equal((await draftDeclined(randomUUID(),manager,{...changed,summary:body.summary,previousDecisionHash:decisionHash})).statusCode,409);
    assert.equal((await draftDeclined(randomUUID(),alternate,{...changed,previousDecisionHash:decisionHash})).statusCode,404);
    assert.equal((await draftDeclined(randomUUID(),outsider,{...changed,previousDecisionHash:decisionHash},outsider.currentTenantId)).statusCode,404);
    const command=randomUUID();
    const amendments=await Promise.all([1,2].map(()=>draftDeclined(command,manager,{...changed,previousDecisionHash:decisionHash})));
    assert.deepEqual(amendments.map(reply=>reply.statusCode).sort(),[200,201],amendments.map(reply=>reply.body).join('\n'));
    assert.deepEqual(amendments[0].json(),amendments[1].json());
    assert.equal((await draftDeclined(command,manager,changed)).statusCode,409);
    assert.equal((await draftDeclined(randomUUID(),manager,{...changed,previousDecisionHash:decisionHash})).statusCode,409);
    const current=(await call('GET',declinedPath,manager)).json();
    assert.deepEqual([current.current.revision,current.current.status,current.current.reviewerId,current.current.decisionHash],[2,'unassigned',null,null]);
    assert.equal(current.history.find((row:{revision:number})=>row.revision===1).decisionHash,decisionHash);
    assert.equal((await call('GET',declinedPath,alternate)).json().current.summary,undefined);
    const unavailablePath='/'+randomUUID();
    assert.equal((await call('PUT',unavailablePath+'/drafts/'+randomUUID(),manager,body)).statusCode,201);
    assert.equal((await call('PUT',unavailablePath+'/revisions/1/assign',manager,{reviewerId:alternate.id})).statusCode,200);
    const before=(await call('GET',unavailablePath,manager)).json();
    assert.equal(before.canReplaceUnavailable,false);
    const replacement={requestId:randomUUID(),digest:before.current.digest,replacementId:reviewer.id,reason:'Reviewer no longer holds the authorized officer role.',unchangedEvidenceConfirmed:true};
    const replacePath=unavailablePath+'/revisions/1/replace-unavailable';
    assert.equal((await call('PUT',replacePath,manager,replacement)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,alternate.id]);
    assert.equal((await call('GET',unavailablePath,manager)).json().canReplaceUnavailable,true);
    assert.equal((await call('PUT',replacePath,reviewer,replacement)).statusCode,404);
    assert.equal((await call('PUT',replacePath,manager,{...replacement,digest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',replacePath,manager,{...replacement,replacementId:resident.id})).statusCode,409);
    const replacements=await Promise.all([1,2].map(()=>call('PUT',replacePath,manager,replacement)));
    assert.deepEqual(replacements.map(r=>r.statusCode).sort(),[200,201],replacements.map(r=>r.body).join('\n'));
    assert.deepEqual(replacements[0].json(),replacements[1].json());
    const newPacket=replacements[0].json();assert.equal(newPacket.revision,2);assert.equal(newPacket.reviewerId,reviewer.id);assert.equal(newPacket.summary,before.current.summary);assert.notEqual(newPacket.digest,before.current.digest);
    assert.equal((await call('PUT',replacePath,manager,{...replacement,reason:'Different reason for this exact request.'})).statusCode,409);
    const original=(await databasePool.query('SELECT reviewer_id,recused_at,summary FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND revision=1',[tenant,unavailablePath.slice(1)])).rows[0];
    assert.equal(original.reviewer_id,alternate.id);assert.equal(original.recused_at,null);assert.equal(original.summary,before.current.summary);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,alternate.id]);
    assert.equal((await call('GET',unavailablePath,alternate)).json().current.summary,undefined);
    assert.equal((await call('PUT',unavailablePath+'/revisions/1/decide',alternate,{digest:before.current.digest,internalOnlyConfirmed:true,outcome:'recommended',reason:'Old version cannot be decided.'})).statusCode,409);
    assert.equal((await call('GET',unavailablePath,reviewer)).json().canDecide,true);
    const guidelineId=randomUUID(),guidelineVersion=randomUUID(),policyPath='/v1/modules/'+slug+'/policy-records/documents/'+guidelineId+'/versions/';
    const policyBody={title:'Synthetic architectural guidance',expectedRevision:null,sourceRef:'GUIDE-1',note:'Current indexed internal exterior fixture guidance.'};
    const policySaved=await api.inject({method:'PUT',url:policyPath+guidelineVersion,headers:signed(manager),payload:policyBody});assert.equal(policySaved.statusCode,201,policySaved.body);
    const directoryGuideline=(await call('GET','/routing-options',manager)).json().guidelines.find((g:any)=>g.documentId===guidelineId);assert.equal(directoryGuideline.digest,policySaved.json().digest);
    const guidelinePin={documentId:guidelineId,revision:1,digest:directoryGuideline.digest},pinnedPath='/'+randomUUID(),pinnedDraftId=randomUUID(),pinnedDraftPath=pinnedPath+'/drafts/'+pinnedDraftId;
    const pinnedCommand={...body,title:'Synthetic guideline-bound proposal',guideline:guidelinePin};
    assert.equal((await call('PUT',pinnedDraftPath,manager,{...pinnedCommand,guideline:{...guidelinePin,digest:'0'.repeat(64)}})).statusCode,409);
    const pinned=await call('PUT',pinnedDraftPath,manager,pinnedCommand);assert.equal(pinned.statusCode,201,pinned.body);assert.ok(pinned.json().summary.includes(guidelinePin.digest));assert.ok(pinned.json().summary.endsWith(body.summary));
    const revisedPolicy=await api.inject({method:'PUT',url:policyPath+randomUUID(),headers:signed(manager),payload:{...policyBody,expectedRevision:1,sourceRef:'GUIDE-2',note:'New indexed edition with different fixture guidance.'}});assert.equal(revisedPolicy.statusCode,201,revisedPolicy.body);
    assert.deepEqual((await call('PUT',pinnedDraftPath,manager,pinnedCommand)).json(),pinned.json());
    assert.equal((await call('PUT','/'+randomUUID()+'/drafts/'+randomUUID(),manager,pinnedCommand)).statusCode,409);
    assert.equal((await call('PUT',pinnedPath+'/revisions/1/assign',manager,{reviewerId:reviewer.id})).statusCode,200);
    const pinnedReview=(await call('GET',pinnedPath,reviewer)).json().current;assert.equal(pinnedReview.summary,pinned.json().summary);assert.ok(!pinnedReview.summary.includes('GUIDE-2'));
    const approvedPinned=await call('PUT',pinnedPath+'/revisions/1/decide',reviewer,{digest:pinnedReview.digest,internalOnlyConfirmed:true,outcome:'recommended',reason:'Independently reviewed the original recorded guideline edition.'});assert.equal(approvedPinned.statusCode,200,approvedPinned.body);assert.equal(approvedPinned.json().summary,pinnedReview.summary);
    const staffCaseId=randomUUID(),staffCasePath='/'+staffCaseId,staffDraftId=randomUUID(),staffDraftPath=staffCasePath+'/drafts/'+staffDraftId,staffDraft={...body,title:'Synthetic staff-only duplicate proposal'};
    const staffPacket=await call('PUT',staffDraftPath,manager,staffDraft);assert.equal(staffPacket.statusCode,201,staffPacket.body);
    assert.equal((await call('PUT',staffCasePath+'/revisions/1/assign',manager,{reviewerId:reviewer.id})).statusCode,200);
    const staffReview=(await call('GET',staffCasePath,reviewer)).json();assert.equal(staffReview.canDecide,true);assert.equal(staffReview.current.summary,staffDraft.summary);
    const staffWithdrawalPath=staffCasePath+'/withdraw-staff-packet',staffWithdrawal={requestId:randomUUID(),revision:1,packetDigest:staffReview.current.digest,reason:'Verified duplicate staff proposal; no resident request or decision exists.',internalOnlyConfirmed:true};
    assert.equal((await call('GET',staffCasePath,manager)).json().canWithdraw,true);
    assert.equal((await call('PUT',staffWithdrawalPath,reviewer,staffWithdrawal)).statusCode,404);
    assert.equal((await call('POST',staffWithdrawalPath+'/recover',manager,staffWithdrawal)).statusCode,409);
    assert.equal((await call('PUT',staffWithdrawalPath,manager,{...staffWithdrawal,packetDigest:'0'.repeat(64)})).statusCode,409);
    const staffWithdrawRace=await Promise.all([call('PUT',staffWithdrawalPath,manager,staffWithdrawal),call('PUT',staffWithdrawalPath,manager,staffWithdrawal)]);
    assert.deepEqual(staffWithdrawRace.map(r=>r.statusCode).sort(),[200,201],staffWithdrawRace.map(r=>r.body).join('\n'));assert.deepEqual(staffWithdrawRace[0].json(),staffWithdrawRace[1].json());
    const staffWithdrawalProof=staffWithdrawRace[0].json();assert.equal(staffWithdrawalProof.packetDigest,staffReview.current.digest);assert.equal(staffWithdrawalProof.reviewerId,reviewer.id);
    assert.deepEqual((await call('POST',staffWithdrawalPath+'/recover',manager,staffWithdrawal)).json(),staffWithdrawalProof);
    assert.equal((await call('PUT',staffWithdrawalPath,manager,{...staffWithdrawal,reason:'Another reason may not replace the retained withdrawal.'})).statusCode,409);
    const formerStaffReview=(await call('GET',staffCasePath,reviewer)).json();assert.equal(formerStaffReview.current.status,'withdrawn');assert.equal(formerStaffReview.current.summary,undefined);assert.equal(formerStaffReview.canDecide,false);assert.equal(formerStaffReview.withdrawal,undefined);
    const retainedStaff=(await call('GET',staffCasePath,manager)).json();assert.equal(retainedStaff.current.summary,staffDraft.summary);assert.equal(retainedStaff.current.revision,1);assert.deepEqual(retainedStaff.withdrawal,staffWithdrawalProof);assert.equal(retainedStaff.canEdit,false);
    assert.equal((await call('PUT',staffCasePath+'/revisions/1/decide',reviewer,{digest:staffReview.current.digest,internalOnlyConfirmed:true,outcome:'recommended',reason:'Cannot review after native staff withdrawal.'})).statusCode,409);
    assert.equal((await call('PUT',staffCasePath+'/revisions/1/recuse',reviewer,{reason:'Cannot recuse after retained withdrawal.'})).statusCode,409);
    assert.equal((await call('PUT',staffDraftPath,manager,staffDraft)).statusCode,409);
    assert.equal((await call('PUT',staffCasePath+'/drafts/'+randomUUID(),manager,{...staffDraft,expectedRevision:1,amendmentReason:'Cannot reopen withdrawn staff packet.'})).statusCode,409);
    assert.ok(!(await call('GET','/decision-round',reviewer)).json().packets.some((p:{id:string})=>p.id===staffCaseId));
    assert.equal((await call('GET','',manager)).json().requests.find((p:{id:string})=>p.id===staffCaseId).status,'withdrawn');
    assert.equal((await call('PUT',pinnedPath+'/withdraw-staff-packet',manager,{...staffWithdrawal,requestId:randomUUID(),packetDigest:pinnedReview.digest})).statusCode,409);
    const linkedCaseId=randomUUID(),linkedCasePath='/'+linkedCaseId,linkedPacket=await call('PUT',linkedCasePath+'/drafts/'+randomUUID(),manager,{...body,title:'Synthetic retained resident origin guard'});
    assert.equal(linkedPacket.statusCode,201,linkedPacket.body);
    await db.insert(moduleWorkflowItems).values({id:linkedCaseId,tenantId:tenant,createdByUserId:resident.id,moduleSlug:slug,itemType:'private_hoa_arc_resident_intake_v1',title:'Synthetic resident origin guard',status:'forwarded',data:{}}); // Presence alone fences the staff-only action, even if source evidence is invalid.
    assert.equal((await call('PUT',linkedCasePath+'/withdraw-staff-packet',manager,{...staffWithdrawal,requestId:randomUUID(),packetDigest:linkedPacket.json().digest})).statusCode,409);


  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_arc_cases','hoa_policy_index','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
