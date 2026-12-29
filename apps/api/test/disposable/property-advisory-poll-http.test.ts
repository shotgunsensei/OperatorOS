import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyAdvisoryPollSchema,verifyPropertyAdvisoryPollSchema} from '../../src/lib/industry/property-advisory-poll.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/advisory-polls';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA nonbinding poll freezes officers and suppresses low-turnout and small-bucket results', async ()=>{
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
  await applyPropertyAdvisoryPollSchema(databasePool);
  await applyPropertyAdvisoryPollSchema(databasePool);
  await verifyPropertyAdvisoryPollSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<9;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,officerA,officerB,late,alsoUnlisted]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,officerA,officerB,late,alsoUnlisted].map(user=>({
      tenantId:tenant,userId:user.id,role:user===vendor||user===late?'member' as const:'admin' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,officerA,officerB,late,alsoUnlisted].map(user=>({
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_ADVISORY_POLLS_ENABLED:'1'});
    const {mountPropertyAdvisoryPollIfEnabled}=await import('../../src/lib/industry/property-advisory-poll-integration.js');
    const isolated=Fastify();
    try{
      assert.equal(await mountPropertyAdvisoryPollIfEnabled(isolated,{}, {verify:async()=>{throw new Error('must not check disabled schema');}}),'disabled');
      assert.equal(await mountPropertyAdvisoryPollIfEnabled(isolated,{OPERATOROS_HOA_ADVISORY_POLLS_ENABLED:'1'},
        {verify:async()=>{throw new Error('fixture missing schema');}}),'schema_unavailable');
      await isolated.ready();
      assert.equal((await isolated.inject({method:'GET',url:base+'/access'})).statusCode,404);
    }finally{await isolated.close();}
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    assert.deepEqual((await call('GET','/access',manager)).json(),{enabled:true});
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,vendor.id)));
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    const directGeneric=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(vendor)});
    assert.equal(directGeneric.json().code,'HOA_PORTAL_ONLY');
    const id=randomUUID(),choices=[{id:randomUUID(),label:'Weekday'} ,{id:randomUUID(),label:'Weekend'}];
    const picked=[manager,resident,reviewer,officerA,officerB];
    const input={question:'Which maintenance review window should staff explore?',choices,officerIds:picked.map(u=>u.id),advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+id,manager,{...input,advisoryOnlyConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT','/'+id,manager,{...input,officerIds:[manager.id,reviewer.id,officerA.id,officerB.id,vendor.id]})).statusCode,409);
    const opened=await call('PUT','/'+id,manager,input);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT','/'+id,manager,{...input,officerIds:[...input.officerIds].reverse()})).json(),opened.json());
    assert.equal((await call('GET','/'+id,vendor)).statusCode,403);
    assert.equal((await call('GET','/'+id,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,late.id)));
    assert.equal((await call('GET','/'+id,late)).statusCode,404);
    assert.deepEqual((await call('GET','',alsoUnlisted)).json().polls,[]);
    const vote=(pollId:string,user:FixtureUser,choiceId:string)=>call('PUT','/'+pollId+'/ballot',user,{choiceId});
    const close=(pollId:string,user:FixtureUser)=>call('PUT','/'+pollId+'/close',user,{advisoryOnlyConfirmed:true});
    assert.equal((await vote(id,late,choices[0].id)).statusCode,404);
    await db.update(tenantUsers).set({role:'viewer'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,officerB.id)));
    assert.equal((await vote(id,officerB,choices[1].id)).statusCode,403);
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,officerB.id)));
    const duplicate=await Promise.all([1,2].map(()=>vote(id,manager,choices[0].id)));
    assert.deepEqual(duplicate.map(r=>r.statusCode).sort(),[200,201],duplicate.map(r=>r.body).join('\n'));
    assert.deepEqual(duplicate[0].json(),{pollId:id,submitted:true});
    assert.equal((await vote(id,manager,choices[1].id)).statusCode,409);
    for(const [i,u] of picked.slice(1).entries()){
      const cast=await vote(id,u,choices[i===0?0:1].id);
      assert.equal(cast.statusCode,201,cast.body);
    }
    const internal=await call('GET','/'+id,manager);
    assert.equal(internal.json().poll.result,null);
    assert.deepEqual(Object.keys(internal.json()).sort(),['canClose','canVote','poll','submitted']);
    assert.equal((await close(id,reviewer)).statusCode,404);
    const done=await close(id,manager);
    assert.equal(done.statusCode,200,done.body);
    assert.deepEqual(done.json().result,{suppressed:false,counts:[{choiceId:choices[0].id,count:2},{choiceId:choices[1].id,count:3}]});
    assert.deepEqual((await close(id,manager)).json(),done.json());
    assert.equal((await vote(id,manager,choices[0].id)).statusCode,200);
    for(const votes of [1,5]){
      const hiddenId=randomUUID();
      assert.equal((await call('PUT','/'+hiddenId,manager,input)).statusCode,201);
      for(const [i,u] of picked.slice(0,votes).entries())assert.equal((await vote(hiddenId,u,choices[i===0?0:1].id)).statusCode,201);
      const hidden=await close(hiddenId,manager);
      assert.equal(hidden.statusCode,200,hidden.body);
      assert.deepEqual(hidden.json().result,{suppressed:true,counts:null});
      assert.equal(hidden.json().result.turnout,undefined);
    }
    const draftId=randomUUID(),draftPath='/drafts/'+draftId;
    const proposal={...input,question:'What internal service review should we explore?',reviewerId:reviewer.id,expectedVersion:0};
    assert.equal((await call('PUT',draftPath,manager,{...proposal,reviewerId:manager.id})).statusCode,409);
    const saved=await call('PUT',draftPath,manager,proposal);
    assert.equal(saved.statusCode,200,saved.body);
    const firstDraft=saved.json();assert.equal(firstDraft.version,1);assert.equal(firstDraft.status,'draft');
    assert.deepEqual((await call('PUT',draftPath,manager,proposal)).json(),firstDraft);
    assert.equal((await call('GET','/'+draftId,manager)).statusCode,404);
    assert.equal((await vote(draftId,manager,choices[0].id)).statusCode,404);
    assert.equal((await call('PUT','/'+draftId,manager,input)).statusCode,409);
    assert.deepEqual((await call('GET','/drafts',alsoUnlisted)).json(),{drafts:[]});
    assert.deepEqual((await call('GET','/drafts',outsider,undefined,outsider.currentTenantId)).json(),{drafts:[]});
    assert.equal((await call('GET','/drafts',vendor)).statusCode,403);
    const firstReview={expectedVersion:1,digest:firstDraft.digest,advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT',draftPath+'/review',manager,firstReview)).statusCode,404);
    assert.equal((await call('PUT',draftPath+'/freeze',manager,firstReview)).statusCode,409);
    const reviewed=await call('PUT',draftPath+'/review',reviewer,firstReview);
    assert.equal(reviewed.statusCode,200,reviewed.body);assert.equal(reviewed.json().version,2);assert.equal(reviewed.json().status,'reviewed');
    assert.deepEqual((await call('PUT',draftPath+'/review',reviewer,firstReview)).json(),reviewed.json());
    const revised=await call('PUT',draftPath,manager,{...proposal,expectedVersion:2,question:'Revised internal service review proposal?'});
    assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.json().status,'draft');assert.equal(revised.json().version,3);
    assert.equal((await call('PUT',draftPath+'/freeze',manager,{...firstReview,expectedVersion:2})).statusCode,409);
    const secondReview={expectedVersion:3,digest:revised.json().digest,advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT',draftPath+'/review',reviewer,secondReview)).json().status,'reviewed');
    const freeze={...secondReview,expectedVersion:4};
    await db.update(tenantUsers).set({role:'viewer'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,officerB.id)));
    assert.equal((await call('PUT',draftPath+'/freeze',manager,freeze)).statusCode,409);
    assert.equal((await call('GET','/'+draftId,manager)).statusCode,404);
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,officerB.id)));
    const frozen=await call('PUT',draftPath+'/freeze',manager,freeze);
    assert.equal(frozen.statusCode,200,frozen.body);assert.equal(frozen.json().draft.status,'frozen');
    assert.equal(frozen.json().poll.id,draftId);assert.equal(frozen.json().poll.result,null);
    assert.deepEqual((await call('PUT',draftPath+'/freeze',manager,freeze)).json(),frozen.json());
    assert.equal((await call('PUT',draftPath,manager,{...proposal,expectedVersion:5})).statusCode,409);
    assert.equal((await vote(draftId,alsoUnlisted,choices[0].id)).statusCode,404);
    for(const [i,u] of picked.entries())assert.equal((await vote(draftId,u,choices[i<2?0:1].id)).statusCode,201);
    assert.equal((await call('GET','/'+draftId,reviewer)).json().poll.result,null);
    const closedDraftPoll=await close(draftId,manager);
    assert.deepEqual(closedDraftPoll.json().result,{suppressed:false,counts:[{choiceId:choices[0].id,count:2},{choiceId:choices[1].id,count:3}]});
    assert.doesNotMatch(closedDraftPoll.body,/officerIds|accountId|officer_key|reviewerId/);
    const followSource=await call('GET','/'+draftId+'/follow-up-source',manager);
    assert.equal(followSource.statusCode,200,followSource.body);
    assert.deepEqual(followSource.json().choiceLabels,choices.map(c=>c.label));
    assert.doesNotMatch(followSource.body,/officerIds|ballot|result|reviewerId|counts/);
    assert.equal((await call('GET','/'+draftId+'/follow-up-source',reviewer)).statusCode,404);
    const nextDraftId=randomUUID(),nextPath='/drafts/'+nextDraftId;
    const nextChoices=choices.map(c=>({id:randomUUID(),label:c.label}));
    const sourcePin={pollId:draftId,digest:followSource.json().digest};
    const nextProposal={...proposal,expectedVersion:0,question:'Follow-up advisory service priorities?',choices:nextChoices,followUpOf:sourcePin};
    assert.equal((await call('PUT',nextPath,manager,{...nextProposal,followUpOf:{...sourcePin,digest:'0'.repeat(64)}})).statusCode,409);
    assert.equal((await call('PUT',nextPath,manager,{...nextProposal,choices})).statusCode,409);
    const followDraft=await call('PUT',nextPath,manager,nextProposal);
    assert.equal(followDraft.statusCode,200,followDraft.body);
    assert.deepEqual(followDraft.json().followUpOf,sourcePin);
    assert.equal((await call('GET','/'+nextDraftId,manager)).statusCode,404);
    const revisedFollow=await call('PUT',nextPath,manager,{...nextProposal,expectedVersion:1,question:'Revised follow-up advisory priority?'});
    assert.equal(revisedFollow.statusCode,200,revisedFollow.body);assert.deepEqual(revisedFollow.json().followUpOf,sourcePin);
    const nextReview={expectedVersion:2,digest:revisedFollow.json().digest,advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT',nextPath+'/review',reviewer,nextReview)).statusCode,200);
    const nextFreeze=await call('PUT',nextPath+'/freeze',manager,{...nextReview,expectedVersion:3});
    assert.equal(nextFreeze.statusCode,200,nextFreeze.body);assert.equal(nextFreeze.json().poll.result,null);
    assert.deepEqual((await call('GET','/'+draftId,manager)).json().poll.result,closedDraftPoll.json().result);
    assert.equal((await call('GET','/'+nextDraftId,picked[0])).json().submitted,false);
    const cancelledId=randomUUID(),cancelInput={...input,officerIds:[...input.officerIds,late.id]};
    assert.equal((await call('PUT','/'+cancelledId,manager,cancelInput)).statusCode,201);
    for(const [i,u] of picked.entries())assert.equal((await vote(cancelledId,u,choices[i<2?0:1].id)).statusCode,201);
    const cancelledDigest=createHash('sha256').update(JSON.stringify(['hoa-advisory-cancel-v1',cancelledId,input.question,choices.map(c=>[c.id,c.label])])).digest('hex');
    const cancel={expectedDigest:cancelledDigest,reason:'scope_changed',advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+cancelledId+'/cancel',reviewer,cancel)).statusCode,404);
    assert.equal((await call('PUT','/'+cancelledId+'/cancel',manager,{...cancel,expectedDigest:'0'.repeat(64)})).statusCode,409);
    const cancelled=await call('PUT','/'+cancelledId+'/cancel',manager,cancel);assert.equal(cancelled.statusCode,200,cancelled.body);
    assert.deepEqual(cancelled.json().result,{suppressed:true,counts:null,cancelled:true,cancellationReason:'scope_changed'});
    assert.deepEqual((await call('PUT','/'+cancelledId+'/cancel',manager,cancel)).json(),cancelled.json());
    assert.equal((await close(cancelledId,manager)).statusCode,409);
    assert.equal((await vote(cancelledId,late,choices[0].id)).statusCode,409);
    assert.equal((await call('GET','/'+cancelledId,late)).json().canVote,false);
    assert.deepEqual((await call('GET','/'+cancelledId,reviewer)).json().poll.result,cancelled.json().result);
    const retainedVotes=await databasePool.query<{n:number}>('SELECT count(*)::int n FROM hoa_advisory_ballots WHERE tenant_id=$1 AND poll_id=$2',[tenant,cancelledId]);assert.equal(retainedVotes.rows[0].n,5);
    const correctionId=randomUUID(),correctionPath='/drafts/'+correctionId;
    const correctionProposal={...proposal,question:'Which internal service correction is appropriate?'};
    const correctionDraft=await call('PUT',correctionPath,manager,correctionProposal);
    assert.equal(correctionDraft.statusCode,200,correctionDraft.body);
    const returnCommand={expectedVersion:1,digest:correctionDraft.json().digest,reason:'Clarify the nonbinding question before review.',advisoryOnlyConfirmed:true};
    assert.equal((await call('PUT',correctionPath+'/return',manager,returnCommand)).statusCode,404);
    assert.equal((await call('PUT',correctionPath+'/return',alsoUnlisted,returnCommand)).statusCode,404);
    assert.equal((await call('PUT',correctionPath+'/return',reviewer,{...returnCommand,digest:'0'.repeat(64)})).statusCode,409);
    const requested=await call('PUT',correctionPath+'/return',reviewer,returnCommand);
    assert.equal(requested.statusCode,200,requested.body);
    assert.deepEqual(requested.json(),{...correctionDraft.json(),version:2,status:'returned',canEdit:false,canWithdraw:false,canReview:false,canFreeze:false,returnReason:returnCommand.reason});
    assert.deepEqual((await call('PUT',correctionPath+'/return',reviewer,returnCommand)).json(),requested.json());
    assert.equal((await call('PUT',correctionPath+'/return',reviewer,{...returnCommand,reason:'Changed reason must not overwrite.'})).statusCode,409);
    const authorView=(await call('GET','/drafts',manager)).json().drafts.find((d:{id:string})=>d.id===correctionId);
    assert.equal(authorView.canEdit,true);assert.equal(authorView.returnReason,returnCommand.reason);
    assert.equal((await call('PUT',correctionPath+'/freeze',manager,{expectedVersion:2,digest:returnCommand.digest,advisoryOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('PUT',correctionPath,manager,{...correctionProposal,expectedVersion:2})).statusCode,409);
    assert.equal((await call('GET','/'+correctionId,manager)).statusCode,404);
    const fixed=await call('PUT',correctionPath,manager,{...correctionProposal,expectedVersion:2,question:'Which clarified operational service option should be considered?'});
    assert.equal(fixed.statusCode,200,fixed.body);assert.equal(fixed.json().status,'draft');assert.equal(fixed.json().version,3);assert.equal(fixed.json().returnReason,undefined);
    assert.equal((await call('PUT',correctionPath+'/review',reviewer,{expectedVersion:1,digest:returnCommand.digest,advisoryOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('PUT',correctionPath+'/review',reviewer,{expectedVersion:3,digest:fixed.json().digest,advisoryOnlyConfirmed:true})).json().status,'reviewed');
    assert.equal((await call('GET','/'+correctionId,manager)).statusCode,404);
    const returnHistory=await databasePool.query<{data:Record<string,unknown>}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1
      AND item_type='private_hoa_advisory_draft_return_v1' AND data->>'draftId'=$2`,[tenant,correctionId]);
    assert.equal(returnHistory.rows.length,1);assert.equal(returnHistory.rows[0].data.reason,returnCommand.reason);
    assert.equal(returnHistory.rows[0].data.digest,returnCommand.digest);assert.equal(returnHistory.rows[0].data.officerIds,undefined);
    const withdrawCommand={expectedVersion:4,digest:fixed.json().digest,reason:'The internal proposal is no longer needed.',withdrawalConfirmed:true};
    assert.equal((await call('PUT',correctionPath+'/withdraw',reviewer,withdrawCommand)).statusCode,404);
    assert.equal((await call('PUT',correctionPath+'/withdraw',manager,{...withdrawCommand,expectedVersion:3})).statusCode,409);
    const withdrawnDrafts=await Promise.all([1,2].map(()=>call('PUT',correctionPath+'/withdraw',manager,withdrawCommand)));
    assert.deepEqual(withdrawnDrafts.map(r=>r.statusCode),[200,200]);assert.deepEqual(withdrawnDrafts[0].json(),withdrawnDrafts[1].json());
    const withdrawnView=withdrawnDrafts[0].json();assert.equal(withdrawnView.status,'withdrawn');assert.equal(withdrawnView.version,5);assert.equal(withdrawnView.canEdit,false);assert.equal(withdrawnView.canFreeze,false);assert.equal(withdrawnView.canWithdraw,false);assert.equal(withdrawnView.withdrawalReason,withdrawCommand.reason);
    assert.equal((await call('GET','/drafts',reviewer)).json().drafts.some((d:{id:string})=>d.id===correctionId),false);
    assert.equal((await call('PUT',correctionPath+'/withdraw',manager,{...withdrawCommand,reason:'Attempt to replace retained reason.'})).statusCode,409);
    assert.equal((await call('PUT',correctionPath,manager,{...correctionProposal,expectedVersion:5})).statusCode,409);
    assert.equal((await call('PUT',correctionPath+'/review',reviewer,{expectedVersion:5,digest:withdrawCommand.digest,advisoryOnlyConfirmed:true})).statusCode,404);
    assert.equal((await call('PUT',correctionPath+'/freeze',manager,{expectedVersion:4,digest:withdrawCommand.digest,advisoryOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('PUT','/'+correctionId,manager,input)).statusCode,409);assert.equal((await call('GET','/'+correctionId,manager)).statusCode,404);
    const withdrawnDb=await databasePool.query<{status:string;data:Record<string,unknown>}>(`SELECT status,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2`,[tenant,correctionId]);
    assert.equal(withdrawnDb.rows[0].status,'withdrawn');assert.equal(withdrawnDb.rows[0].data.approvedDigest,withdrawCommand.digest);
    const returnedWithdrawId=randomUUID(),returnedWithdrawPath='/drafts/'+returnedWithdrawId;
    const returnCandidate=await call('PUT',returnedWithdrawPath,manager,proposal);
    assert.equal((await call('PUT',returnedWithdrawPath+'/return',reviewer,{...returnCommand,digest:returnCandidate.json().digest})).statusCode,200);
    const returnedWithdraw=await call('PUT',returnedWithdrawPath+'/withdraw',manager,{...withdrawCommand,expectedVersion:2,digest:returnCandidate.json().digest});
    assert.equal(returnedWithdraw.statusCode,200,returnedWithdraw.body);assert.equal(returnedWithdraw.json().returnReason,returnCommand.reason);
    const reviewerRecoveryDraftId=randomUUID(),reviewerRecoveryDraftPath='/drafts/'+reviewerRecoveryDraftId;
    const reviewerRecoveryProposal={...proposal,reviewerId:alsoUnlisted.id,question:'Which fictional internal maintenance option should officers review?'};
    const recoveryDraft=await call('PUT',reviewerRecoveryDraftPath,manager,reviewerRecoveryProposal);assert.equal(recoveryDraft.statusCode,200,recoveryDraft.body);
    const recoveryApproval=await call('PUT',reviewerRecoveryDraftPath+'/review',alsoUnlisted,{expectedVersion:1,digest:recoveryDraft.json().digest,advisoryOnlyConfirmed:true});
    assert.equal(recoveryApproval.statusCode,200,recoveryApproval.body);assert.equal(recoveryApproval.json().status,'reviewed');
    const reviewerRecoveryPath=reviewerRecoveryDraftPath+'/replace-unavailable-reviewer',reviewerRecoveryCommand={requestId:randomUUID(),expectedVersion:2,expectedDigest:recoveryApproval.json().digest,previousReviewerId:alsoUnlisted.id,replacementReviewerId:reviewer.id,reason:'Original independent reviewer is no longer currently eligible.',unchangedProposalConfirmed:true};
    assert.equal((await call('PUT',reviewerRecoveryPath,manager,reviewerRecoveryCommand)).statusCode,409);
    await db.update(tenantUsers).set({role:'member'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,alsoUnlisted.id)));
    const recoverable=(await call('GET','/drafts',manager)).json().drafts.find((d:{id:string})=>d.id===reviewerRecoveryDraftId);assert.equal(recoverable.canReplaceUnavailable,true);assert.equal(recoverable.canFreeze,false);
    assert.equal((await call('PUT',reviewerRecoveryPath,reviewer,reviewerRecoveryCommand)).statusCode,404);
    assert.equal((await call('GET',reviewerRecoveryPath+'/'+reviewerRecoveryCommand.requestId,manager)).statusCode,404);
    assert.equal((await call('PUT',reviewerRecoveryPath,manager,{...reviewerRecoveryCommand,expectedDigest:'f'.repeat(64)})).statusCode,409);
    const reviewerRecoveryRace=await Promise.all([call('PUT',reviewerRecoveryPath,manager,reviewerRecoveryCommand),call('PUT',reviewerRecoveryPath,manager,reviewerRecoveryCommand)]);
    assert.deepEqual(reviewerRecoveryRace.map(r=>r.statusCode).sort(),[200,201],reviewerRecoveryRace.map(r=>r.body).join('\n'));assert.deepEqual(reviewerRecoveryRace[0].json(),reviewerRecoveryRace[1].json());
    const recoveredReviewer=reviewerRecoveryRace[0].json();assert.equal(recoveredReviewer.previousStatus,'reviewed');assert.equal(recoveredReviewer.newVersion,3);assert.equal(recoveredReviewer.replacementReviewerId,reviewer.id);assert.notEqual(recoveredReviewer.newDigest,reviewerRecoveryCommand.expectedDigest);
    assert.deepEqual((await call('GET',reviewerRecoveryPath+'/'+reviewerRecoveryCommand.requestId,manager)).json(),recoveredReviewer);
    assert.equal((await call('PUT',reviewerRecoveryPath,manager,{...reviewerRecoveryCommand,reason:'Changed retained reason is not an exact retry.'})).statusCode,409);
    const unchangedDraft=(await call('GET','/drafts',manager)).json().drafts.find((d:{id:string})=>d.id===reviewerRecoveryDraftId);
    assert.equal(unchangedDraft.status,'draft');assert.equal(unchangedDraft.canFreeze,false);assert.equal(unchangedDraft.question,recoveryDraft.json().question);assert.deepEqual(unchangedDraft.choices,recoveryDraft.json().choices);assert.deepEqual(unchangedDraft.officerIds,recoveryDraft.json().officerIds);assert.deepEqual(unchangedDraft.reviewerRecoveryHistory,[recoveredReviewer]);
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,alsoUnlisted.id)));
    assert.equal((await call('GET','/drafts',alsoUnlisted)).json().drafts.some((d:{id:string})=>d.id===reviewerRecoveryDraftId),false);
    assert.equal((await call('GET',reviewerRecoveryPath+'/'+reviewerRecoveryCommand.requestId,reviewer)).statusCode,404);
    assert.equal((await call('PUT',reviewerRecoveryDraftPath+'/freeze',manager,{expectedVersion:3,digest:recoveredReviewer.newDigest,advisoryOnlyConfirmed:true})).statusCode,409);
    assert.equal((await call('GET','/'+reviewerRecoveryDraftId,manager)).statusCode,404);
    const replacementApproval=await call('PUT',reviewerRecoveryDraftPath+'/review',reviewer,{expectedVersion:3,digest:recoveredReviewer.newDigest,advisoryOnlyConfirmed:true});
    assert.equal(replacementApproval.statusCode,200,replacementApproval.body);assert.equal(replacementApproval.json().status,'reviewed');
    assert.deepEqual((await call('GET',reviewerRecoveryPath+'/'+reviewerRecoveryCommand.requestId,manager)).json(),recoveredReviewer);
    assert.equal((await call('GET','/'+reviewerRecoveryDraftId,manager)).statusCode,404);



  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_advisory_polls','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
