import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyBoardFollowthroughSchema,verifyPropertyBoardFollowthroughSchema} from '../../src/lib/industry/property-board-followthrough.js';
import {applyPropertyBoardMinutesSchema} from '../../src/lib/industry/property-board-minutes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/board-followthrough';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA independently reviews exact board completion evidence, keeping earlier signed actions and private history', async ()=>{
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
  await applyPropertyBoardMinutesSchema(databasePool);
  await applyPropertyBoardFollowthroughSchema(databasePool);
  await applyPropertyBoardFollowthroughSchema(databasePool);
  await verifyPropertyBoardFollowthroughSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,observer]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,observer].map(user=>({
      tenantId:tenant,userId:user.id,role:user===reviewer||user===observer?'admin' as const:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,observer].map(user=>({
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
    const {mountPropertyBoardCloseBundleIfEnabled}=await import('../../src/routes/property-board-close-bundle-routes.js');
    assert.equal(await mountPropertyBoardCloseBundleIfEnabled(app,{OPERATOROS_HOA_BOARD_CLOSE_BUNDLE_ENABLED:'1'}),'registered');
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const meetingId=randomUUID(),itemId=randomUUID(),baseMinutes='/v1/modules/'+slug+'/board-minutes/'+meetingId;
    const minutes={meetingOn:'2026-11-16',title:'Synthetic maintenance meeting',expectedRevision:null,correctionReason:null,
      items:[{id:itemId,topic:'Schedule shared gate maintenance',minutes:'The fictional discussion recorded related maintenance.',
        decision:'recorded',action:{ownerId:manager.id,description:'Plan a shared gate inspection.',dueOn:'2026-12-03'}}]};
    const board=(event:string,user:FixtureUser,data:Record<string,unknown>)=>
      api.inject({method:'PUT',url:baseMinutes+event,headers:signed(user),payload:data});
    const draft=await board('/drafts/'+randomUUID(),manager,minutes);
    assert.equal(draft.statusCode,201,draft.body);
    assert.deepEqual((await call('GET','',manager)).json().current,[]);
    const signedMinutes=await board('/revisions/1/sign',reviewer,{digest:draft.json().digest,historicalRecordConfirmed:true});
    assert.equal(signedMinutes.statusCode,200,signedMinutes.body);
    const available=await call('GET','',manager);
    assert.equal(available.statusCode,200,available.body);
    assert.equal(available.headers['cache-control'],'no-store');
    assert.equal(available.json().current.length,1);
    const [source]=available.json().current;
    assert.equal(source.sourceDueOn,'2026-12-03');
    assert.equal(source.sourceOwnerId,manager.id);
    assert.equal(source.revision,1);
    const id=randomUUID();
    const details={meetingId,itemId,revision:1,sourceDigest:source.sourceDigest,officerId:reviewer.id,dueOn:'2026-12-08',
      directive:'Write the maintenance follow-through in the operations notebook.'};
    assert.equal((await call('PUT','/'+id,vendor,details)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...details,officerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT','/'+id,manager,{...details,sourceDigest:'0'.repeat(64)})).statusCode,409);
    const handoff=await call('PUT','/'+id,manager,details);
    assert.equal(handoff.statusCode,201,handoff.body);
    assert.deepEqual((await call('PUT','/'+id,manager,details)).json(),handoff.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,details)).statusCode,409);
    const acknowledgment={sourceDigest:source.sourceDigest,notes:'The fictional gate inspection was entered in the work log.'};
    assert.equal((await call('PUT','/'+id+'/acknowledge',manager,acknowledgment)).statusCode,404);
    assert.equal((await call('PUT','/'+id+'/acknowledge',outsider,acknowledgment,outsider.currentTenantId)).statusCode,404);
    const fixes=await board('/drafts/'+randomUUID(),manager,{...minutes,expectedRevision:1,correctionReason:'The originally recorded due date needed correction.',
      items:[{...minutes.items[0],action:{...minutes.items[0].action,dueOn:'2026-12-05'}}]});
    assert.equal(fixes.statusCode,201,fixes.body);
    assert.equal((await call('GET','',reviewer)).json().current[0].revision,1);
    const approved=await board('/revisions/2/sign',reviewer,{digest:fixes.json().digest,historicalRecordConfirmed:true});
    assert.equal(approved.statusCode,200,approved.body);
    assert.equal((await call('PUT','/'+id+'/acknowledge',reviewer,acknowledgment)).statusCode,409);
    const updated=(await call('GET','',manager)).json();
    assert.equal(updated.current[0].sourceDueOn,'2026-12-05');
    assert.equal(updated.current[0].revision,2);
    assert.equal(updated.superseded[0].id,id);
    const newId=randomUUID();
    const next=await call('PUT','/'+newId,manager,{...details,revision:2,sourceDigest:updated.current[0].sourceDigest});
    assert.equal(next.statusCode,201,next.body);
    const newAck={sourceDigest:updated.current[0].sourceDigest,notes:acknowledgment.notes};
    const finished=await Promise.all([1,2].map(()=>call('PUT','/'+newId+'/acknowledge',reviewer,newAck)));
    assert.ok(finished.every(r=>r.statusCode===200),finished.map(r=>r.body).join('\n'));
    assert.deepEqual(finished[0].json(),finished[1].json());
    assert.ok(finished[0].json().acknowledgedAt);
    const tracked=(await call('GET','',reviewer)).json().current[0];
    assert.equal(tracked.timing,'acknowledged'); // Retain the existing API field for older clients.
    assert.equal(tracked.dueTiming,'overdue'); // Acknowledging never resolves the due date.
    assert.equal(tracked.followthrough.dueOn,details.dueOn);
    const progressPath='/'+newId+'/progress';assert.equal((await call('GET',progressPath,observer)).statusCode,404);
    assert.equal((await call('GET',progressPath,reviewer)).json().canRecord,true);assert.equal((await call('GET',progressPath,manager)).json().canRecord,false);
    const progress={requestId:randomUUID(),sourceDigest:tracked.sourceDigest,previousDigest:null,stage:'working',note:'Started physical inspection and documented the observed issue.',forecastOn:'2026-12-30',progressConfirmed:true};
    assert.equal((await call('PUT',progressPath,manager,progress)).statusCode,404);
    assert.equal((await call('PUT',progressPath,reviewer,{...progress,sourceDigest:'0'.repeat(64)})).statusCode,404);
    const progressed=await Promise.all([1,2].map(()=>call('PUT',progressPath,reviewer,progress)));assert.deepEqual(progressed.map(r=>r.statusCode).sort(),[200,201],progressed.map(r=>r.body).join('\n'));assert.deepEqual(progressed[0].json(),progressed[1].json());
    const step=progressed[0].json();assert.equal(step.sequence,1);assert.equal((await call('GET',progressPath,manager)).json().history[0].digest,step.digest);
    assert.equal((await call('PUT',progressPath,reviewer,{...progress,requestId:randomUUID(),stage:'blocked',note:'Awaiting verified parts delivery.'})).statusCode,409);
    const nextProgress={...progress,requestId:randomUUID(),previousDigest:step.digest,stage:'blocked',note:'Awaiting verified parts delivery.',forecastOn:'2026-12-31'};
    assert.equal((await call('PUT',progressPath,reviewer,nextProgress)).statusCode,201);assert.equal((await call('GET',progressPath,manager)).json().history.length,2);
    const blockedCheckpoint=(await call('GET',progressPath,manager)).json();assert.equal(blockedCheckpoint.canDirect,true);
    const directionPath=progressPath+'/direction',directionCommand={sourceDigest:tracked.sourceDigest,checkpointDigest:blockedCheckpoint.history[1].digest,requestId:randomUUID(),nextAction:'Confirm the correct physical parts with the internal maintenance lead.',confirmed:true};
    assert.equal((await call('PUT',directionPath,reviewer,directionCommand)).statusCode,404);
    assert.equal((await call('PUT',directionPath,manager,{...directionCommand,checkpointDigest:step.digest})).statusCode,409);
    const directed=await Promise.all([1,2].map(()=>call('PUT',directionPath,manager,directionCommand)));assert.deepEqual(directed.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(directed[0].json(),directed[1].json());
    const officerProgress=(await call('GET',progressPath,reviewer)).json();assert.equal(officerProgress.directions[0].nextAction,directionCommand.nextAction);assert.equal(officerProgress.canDirect,false);
    assert.equal((await call('PUT',directionPath,manager,{...directionCommand,requestId:randomUUID()})).statusCode,409);
    assert.equal((await call('GET',progressPath,observer)).statusCode,404);

    assert.equal((await call('GET','',manager)).json().current[0].followthrough.dueOn,details.dueOn);
    const targetPath=progressPath+'/target',targetState=(await call('GET',progressPath,manager)).json();
    assert.equal(targetState.canReviseTarget,true);assert.equal((await call('GET',progressPath,reviewer)).json().canReviseTarget,false);
    const targetCommand={sourceDigest:tracked.sourceDigest,checkpointDigest:blockedCheckpoint.history[1].digest,directionDigest:directed[0].json().digest,requestId:randomUUID(),previousDigest:null,priorDueOn:details.dueOn,targetDueOn:'2099-12-31',reason:'Verified parts delay requires a revised internal work target.',confirmed:true};
    assert.equal((await call('PUT',targetPath,reviewer,targetCommand)).statusCode,404);
    assert.equal((await call('POST',targetPath+'/recover',manager,targetCommand)).statusCode,409);
    assert.equal((await call('PUT',targetPath,manager,{...targetCommand,checkpointDigest:step.digest})).statusCode,409);
    assert.equal((await call('PUT',targetPath,manager,{...targetCommand,directionDigest:'0'.repeat(64)})).statusCode,409);
    const targetRace=await Promise.all([call('PUT',targetPath,manager,targetCommand),call('PUT',targetPath,manager,targetCommand)]);
    assert.deepEqual(targetRace.map(r=>r.statusCode).sort(),[200,201],targetRace.map(r=>r.body).join('\n'));assert.deepEqual(targetRace[0].json(),targetRace[1].json());
    const targetProof=targetRace[0].json();assert.equal(targetProof.priorDueOn,details.dueOn);assert.equal(targetProof.targetDueOn,targetCommand.targetDueOn);
    assert.deepEqual((await call('POST',targetPath+'/recover',manager,targetCommand)).json(),targetProof);
    assert.equal((await call('PUT',targetPath,manager,{...targetCommand,requestId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',targetPath,manager,{...targetCommand,reason:'Different reason for the same retained tracking change.'})).statusCode,409);
    const currentTarget=(await call('GET','',reviewer)).json().current[0];assert.equal(currentTarget.trackingDueOn,targetCommand.targetDueOn);assert.equal(currentTarget.dueTiming,'upcoming');
    assert.equal(currentTarget.followthrough.dueOn,details.dueOn);assert.equal(currentTarget.sourceDueOn,tracked.sourceDueOn);assert.equal(currentTarget.followthrough.acknowledgment,tracked.followthrough.acknowledgment);
    assert.deepEqual((await call('GET',progressPath,reviewer)).json().tracking,[targetProof]);

    const evidence={sourceDigest:tracked.sourceDigest,acknowledgmentDigest:tracked.completion?.acknowledgmentDigest??'7'.repeat(64),
      reviewerId:manager.id,evidenceReference:'OPS-PRIVATE-248',completionSummary:'Inspected the shared gate and entered internal results.',
      workPerformedConfirmed:true};
    const complete='/'+newId+'/completion', review=complete+'/verify';
    assert.equal((await call('PUT',complete,reviewer,{...evidence,workPerformedConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT',complete,manager,evidence)).statusCode,404);
    assert.equal((await call('PUT',complete,vendor,evidence)).statusCode,403);
    assert.equal((await call('PUT',complete,outsider,evidence,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',complete,reviewer,{...evidence,reviewerId:reviewer.id})).statusCode,409);
    assert.equal((await call('PUT',complete,reviewer,{...evidence,reviewerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT',complete,reviewer,{...evidence,acknowledgmentDigest:'1'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT','/'+id+'/completion',reviewer,evidence)).statusCode,409);
    const pending=await Promise.all([call('PUT',complete,reviewer,evidence),call('PUT',complete,reviewer,evidence)]);
    assert.deepEqual(pending.map(r=>r.statusCode).sort(),[200,201],pending.map(r=>r.body).join('\n'));
    assert.deepEqual(pending[0].json(),pending[1].json());
    assert.equal(pending[0].json().status,'submitted');
    assert.deepEqual((await call('POST',targetPath+'/recover',manager,targetCommand)).json(),targetProof);
    const targetReviewInbox=(await call('GET','/my-completion-reviews',manager)).json().current.find((a:{followthrough:{id:string}})=>a.followthrough.id===newId);
    assert.equal(targetReviewInbox.trackingDueOn,targetCommand.targetDueOn);assert.equal(targetReviewInbox.dueTiming,'upcoming');assert.equal(targetReviewInbox.followthrough.dueOn,details.dueOn);

    assert.equal((await call('GET',progressPath,reviewer)).json().canRecord,false);
    assert.equal((await call('PUT',progressPath,reviewer,{...nextProgress,requestId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',complete,reviewer,{...evidence,completionSummary:'Changed witness result.'})).statusCode,409);
    const savedDigest=pending[0].json().evidenceDigest;
    const browserWitness=['hoa-board-completion-evidence-v1',tenant,newId,evidence.sourceDigest,evidence.acknowledgmentDigest,
      reviewer.id,evidence.reviewerId.toLowerCase(),evidence.evidenceReference.trim(),evidence.completionSummary.trim()];
    assert.equal(savedDigest,createHash('sha256').update(JSON.stringify(browserWitness)).digest('hex'));
    const awaiting=(await call('GET','',manager)).json().current[0];
    assert.equal(awaiting.completion.canVerify,true);
    assert.equal(awaiting.completion.evidenceReference,evidence.evidenceReference);
    assert.equal(awaiting.completion.completionSummary,evidence.completionSummary);
    assert.equal(awaiting.followthrough.acknowledgment,acknowledgment.notes);
    assert.equal(awaiting.completion.status,'submitted');
    const receiptPath=(kind:'complete'|'verify',digest=savedDigest)=>complete+'/receipt?'+new URLSearchParams({kind,sourceDigest:tracked.sourceDigest,evidenceDigest:digest});
    const initialReceipt=await call('GET',receiptPath('complete'),reviewer);
    assert.equal(initialReceipt.statusCode,200,initialReceipt.body);
    assert.deepEqual(initialReceipt.json(),{followId:newId,sourceDigest:tracked.sourceDigest,status:'submitted',evidenceDigest:savedDigest,reviewedAt:null});
    assert.equal(initialReceipt.headers['cache-control'],'no-store');
    assert.ok(!initialReceipt.body.includes(evidence.evidenceReference)&&!initialReceipt.body.includes(evidence.completionSummary));
    assert.equal((await call('GET',receiptPath('verify'),manager)).statusCode,409);
    assert.equal((await call('GET',receiptPath('complete'),observer)).statusCode,404);
    assert.equal((await call('GET',receiptPath('complete','0'.repeat(64)),reviewer)).statusCode,409);
    const assignedPath='/my-completion-reviews';
    const notAssigned=await call('GET','',observer);
    assert.equal(notAssigned.statusCode,200,notAssigned.body);
    assert.equal(notAssigned.json().current[0].completion.canVerify,false);
    assert.ok(!notAssigned.body.includes(evidence.evidenceReference)&&!notAssigned.body.includes(evidence.completionSummary));
    // Real signed records beyond the general desk's historical meeting cap cannot disappear from a reviewer's work.
    const laterMeetings=Array.from({length:101},()=>randomUUID());
    try {
      for(const fixtureMeeting of laterMeetings){
        const fixturePath='/v1/modules/'+slug+'/board-minutes/'+fixtureMeeting;
        const add=await api.inject({method:'PUT',url:fixturePath+'/drafts/'+randomUUID(),headers:signed(manager),
          payload:{...minutes,meetingOn:'2026-11-17',title:'Other synthetic meeting',items:[{...minutes.items[0],id:randomUUID()}]}});
        assert.equal(add.statusCode,201,add.body);
        const sign=await api.inject({method:'PUT',url:fixturePath+'/revisions/1/sign',headers:signed(reviewer),
          payload:{digest:add.json().digest,historicalRecordConfirmed:true}});
        assert.equal(sign.statusCode,200,sign.body);
      }
      const general=(await call('GET','',manager)).json();
      assert.ok(!general.current.some((action:{meetingId:string})=>action.meetingId===meetingId));
      const assigned=await call('GET',assignedPath,manager);
      assert.equal(assigned.statusCode,200,assigned.body);
      assert.equal(assigned.headers['cache-control'],'no-store');
      const inbox=assigned.json();
      assert.deepEqual(Object.keys(inbox).sort(),['current','more']);
      assert.equal(inbox.more,false);
      assert.equal(inbox.current.length,1);
      assert.equal((await call('GET',receiptPath('complete'),reviewer)).statusCode,200,'receipt lookup reaches original older action beyond general cap');
      assert.equal(inbox.current[0].followthrough.id,newId);
      assert.equal(inbox.current[0].revision,2);
      assert.equal(inbox.current[0].sourceDigest,tracked.sourceDigest);
      assert.deepEqual(inbox.current[0].completion,{status:'submitted',canSubmit:false,canVerify:true,
        evidenceReference:evidence.evidenceReference,completionSummary:evidence.completionSummary,evidenceDigest:savedDigest});
      assert.equal((await call('GET',assignedPath+'?reviewerId='+observer.id,manager)).statusCode,400);
      for(const [actor,selectedTenant] of [[observer,tenant],[reviewer,tenant],[outsider,outsider.currentTenantId]] as const){
        const other=await call('GET',assignedPath,actor,undefined,selectedTenant);
        assert.equal(other.statusCode,200,other.body);
        assert.deepEqual(other.json(),{current:[],more:false});
        assert.ok(!other.body.includes(evidence.evidenceReference));
      }
      assert.equal((await call('GET',assignedPath,vendor)).statusCode,403);
    } finally {
      await databasePool.query('DELETE FROM hoa_board_meetings WHERE tenant_id=$1 AND meeting_id=ANY($2::uuid[])',
        [tenant,laterMeetings]);
    }
    const proof={sourceDigest:tracked.sourceDigest,evidenceDigest:savedDigest,evidenceReviewedConfirmed:true};
    assert.equal((await call('PUT',review,reviewer,proof)).statusCode,404);
    assert.equal((await call('PUT',review,observer,proof)).statusCode,404);
    assert.equal((await call('PUT',review,resident,proof)).statusCode,403);
    assert.equal((await call('PUT',review,manager,{...proof,evidenceDigest:'0'.repeat(64)})).statusCode,409);
    const formerlyAdmin = reviewer.id;
    // Revoking the performing officer before verification prevents certification by the assigned reviewer.
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,formerlyAdmin]);
    assert.equal((await call('PUT',review,manager,proof)).statusCode,409);
    assert.deepEqual((await call('GET',assignedPath,manager)).json(),{current:[],more:false});
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,formerlyAdmin]);
    const verified=await Promise.all([call('PUT',review,manager,proof),call('PUT',review,manager,proof)]);
    assert.deepEqual(verified.map(r=>r.statusCode).sort(),[200,201],verified.map(r=>r.body).join('\n'));
    assert.deepEqual(verified[0].json(),verified[1].json());
    assert.equal(verified[0].json().status,'internally-reviewed');
    const exactReview=await call('GET',receiptPath('verify'),manager);
    assert.equal(exactReview.statusCode,200,exactReview.body);
    assert.deepEqual(exactReview.json(),{followId:newId,sourceDigest:tracked.sourceDigest,...verified[0].json()});
    assert.equal((await call('GET',receiptPath('verify'),observer)).statusCode,404);
    assert.equal((await call('GET',receiptPath('verify'),outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.deepEqual((await call('GET',assignedPath,manager)).json(),{current:[],more:false});
    const privateRecords=await databasePool.query<{id:string;data:{evidenceReference:string}}>(`SELECT id,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_board_action_completion_v1'`,[tenant,slug]);
    assert.equal(privateRecords.rows.length,1);
    assert.equal(privateRecords.rows[0].data.evidenceReference,evidence.evidenceReference);
    const generic=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.equal(generic.statusCode,200,generic.body);
    assert.ok(!generic.body.includes(evidence.evidenceReference));
    const legacyWrite=await api.inject({method:'PATCH',url:'/v1/modules/'+slug+'/industry-operations/'+privateRecords.rows[0].id,
      headers:signed(manager),payload:{expectedVersion:2,title:'Not an ordinary work order'}});
    assert.equal(legacyWrite.statusCode,404,legacyWrite.body);
    const audit=async(rev:number,seal:string)=>api.inject({method:'GET',headers:signed(manager),
      url:'/v1/modules/'+slug+'/board-close-bundle/'+meetingId+'/revisions/'+rev+'?digest='+seal});
    const completedBundle=await audit(2,approved.json().digest);
    assert.equal(completedBundle.statusCode,200,completedBundle.body);
    assert.equal(completedBundle.json().items[0].followthrough,'internally-reviewed-completion');
    assert.ok(!completedBundle.body.includes(evidence.evidenceReference)&&!completedBundle.body.includes(evidence.completionSummary));
    const secondCorrection=await board('/drafts/'+randomUUID(),manager,{...minutes,expectedRevision:2,
      correctionReason:'Record a separately corrected date in the historical minutes.',
      items:[{...minutes.items[0],action:{...minutes.items[0].action,dueOn:'2026-12-11'}}]});
    const third=await board('/revisions/3/sign',reviewer,{digest:secondCorrection.json().digest,historicalRecordConfirmed:true});
    assert.equal(third.statusCode,200,third.body);
    const latest=(await call('GET','',manager)).json();
    assert.equal(latest.current[0].revision,3);
    assert.equal((await call('GET',receiptPath('verify'),manager)).statusCode,409);
    assert.equal((await call('GET',receiptPath('complete'),reviewer)).statusCode,409);
    assert.equal(latest.current[0].followthrough,null);
    assert.ok(latest.superseded.some((record:{id:string;completionStatus:string})=>record.id===newId&&record.completionStatus==='internally-reviewed'));
    assert.ok(!JSON.stringify(latest.superseded).includes(evidence.evidenceReference));
    const retained=await audit(2,approved.json().digest);
    assert.equal(retained.json().signedStatus,'historical-signed-version');
    assert.equal(retained.json().items[0].followthrough,'internally-reviewed-completion');
    assert.equal((await call('PUT',review,manager,proof)).statusCode,409);
    const handoffMeeting=randomUUID(),handoffBase='/v1/modules/'+slug+'/board-minutes/'+handoffMeeting;
    const handoffItems=[manager,reviewer,manager].map((person,index)=>({id:randomUUID(),topic:'Synthetic signed action '+(index+1),
      minutes:'Recorded internal board discussion.',decision:'recorded',action:{ownerId:person.id,description:'Perform assigned action '+(index+1)+'.',dueOn:'2027-01-0'+(index+2)}}));
    const handoffMinutes={meetingOn:'2026-12-27',title:'Synthetic board handoff',expectedRevision:null,correctionReason:null,items:handoffItems};
    const signedHandoffDraft=await api.inject({method:'PUT',url:handoffBase+'/drafts/'+randomUUID(),headers:signed(manager),payload:handoffMinutes});
    assert.equal(signedHandoffDraft.statusCode,201,signedHandoffDraft.body);
    const handoffSigned=await api.inject({method:'PUT',url:handoffBase+'/revisions/1/sign',headers:signed(reviewer),payload:{digest:signedHandoffDraft.json().digest,historicalRecordConfirmed:true}});
    assert.equal(handoffSigned.statusCode,200,handoffSigned.body);
    const availableActions=(await call('GET','',manager)).json().current.filter((row:{meetingId:string})=>row.meetingId===handoffMeeting);
    assert.equal(availableActions.length,3);
    const pins=handoffItems.map(item=>({followId:randomUUID(),itemId:item.id,sourceDigest:availableActions.find((row:{itemId:string})=>row.itemId===item.id).sourceDigest}));
    const handoffBody={meetingId:handoffMeeting,revision:1,items:pins,signedAssignmentsConfirmed:true};
    assert.equal((await call('PUT','/signed-handoff',vendor,handoffBody)).statusCode,403);
    assert.equal((await call('PUT','/signed-handoff',outsider,handoffBody,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT','/signed-handoff',manager,{...handoffBody,items:[pins[0],{...pins[1],sourceDigest:'0'.repeat(64)}]})).statusCode,409);
    const handoffCount=async()=> (await databasePool.query<{total:number}>('SELECT count(*)::int AS total FROM hoa_board_followthrough WHERE tenant_id=$1 AND meeting_id=$2',[tenant,handoffMeeting])).rows[0].total;
    assert.equal(await handoffCount(),0);
    const reserved=availableActions.find((row:{itemId:string})=>row.itemId===pins[2].itemId);
    assert.equal((await call('PUT','/'+randomUUID(),manager,{meetingId:handoffMeeting,revision:1,itemId:reserved.itemId,sourceDigest:reserved.sourceDigest,
      officerId:reserved.sourceOwnerId,dueOn:reserved.sourceDueOn,directive:reserved.sourceAction})).statusCode,201);
    assert.equal((await call('PUT','/signed-handoff',manager,handoffBody)).statusCode,409);
    assert.equal(await handoffCount(),1);
    const pair={...handoffBody,items:pins.slice(0,2)};
    assert.equal((await call('POST','/signed-handoff/recover',manager,pair)).statusCode,409);
    const actualHandoff=await Promise.all([call('PUT','/signed-handoff',manager,pair),call('PUT','/signed-handoff',manager,pair)]);
    assert.deepEqual(actualHandoff.map(r=>r.statusCode).sort(),[200,201],actualHandoff.map(r=>r.body).join('\n'));
    const written=actualHandoff.find(r=>r.statusCode===201)!.json(),readback=(await call('POST','/signed-handoff/recover',manager,pair));
    assert.equal(readback.statusCode,200,readback.body);
    assert.deepEqual(readback.json(),{...written,created:false});
    assert.equal(await handoffCount(),3);
    assert.equal((await call('POST','/signed-handoff/recover',reviewer,pair)).statusCode,409);
    assert.equal((await call('POST','/signed-handoff/recover',manager,{...pair,items:[{...pins[0],followId:randomUUID()},pins[1]]})).statusCode,409);
    assert.ok(written.entries.every((entry:{itemId:string;officerId:string;dueOn:string;directive:string;acknowledgment:null})=>{
      const original=handoffItems.find(item=>item.id===entry.itemId)?.action;
      return original&&entry.officerId===original.ownerId&&entry.dueOn===original.dueOn&&entry.directive===original.description&&entry.acknowledgment===null;
    }));
    const unchanged=await databasePool.query<{items:unknown}>('SELECT items FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 AND revision=1',[tenant,handoffMeeting]);
    assert.deepEqual(unchanged.rows[0].items,handoffItems);
    // Each independently reviewed proof is exact; no mixed partial acceptance or self-review.
    const assignedHandoff=(await call('GET','',manager)).json().current.filter((action:{meetingId:string})=>action.meetingId===handoffMeeting);
    const managerAcks={items:assignedHandoff.filter((action:{sourceOwnerId:string})=>action.sourceOwnerId===manager.id).map((action:{followthrough:{id:string};sourceDigest:string})=>({followId:action.followthrough.id,sourceDigest:action.sourceDigest,notes:'Acknowledged actual internal assignment.'})),assignmentsReviewedConfirmed:true};
    assert.equal(managerAcks.items.length,2);
    assert.equal((await call('PUT','/acknowledge-cohort',vendor,managerAcks)).statusCode,403);
    assert.equal((await call('PUT','/acknowledge-cohort',reviewer,managerAcks)).statusCode,404);
    assert.equal((await call('POST','/acknowledge-cohort/recover',manager,managerAcks)).statusCode,409);
    assert.equal((await call('PUT','/acknowledge-cohort',manager,{...managerAcks,items:[managerAcks.items[0],{...managerAcks.items[1],sourceDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.ok((await call('GET','',manager)).json().current.filter((a:{meetingId:string})=>a.meetingId===handoffMeeting).every((a:{followthrough:{acknowledgedAt:null}})=>a.followthrough.acknowledgedAt===null));
    const recordedAcks=await call('PUT','/acknowledge-cohort',manager,managerAcks);
    assert.equal(recordedAcks.statusCode,200,recordedAcks.body);
    assert.deepEqual((await call('POST','/acknowledge-cohort/recover',manager,managerAcks)).json(),recordedAcks.json());
    const completionInputs=[];
    for(const item of handoffItems){
      const action=assignedHandoff.find((row:{itemId:string})=>row.itemId===item.id);
      const performer=item.action.ownerId===manager.id?manager:reviewer,followId=action.followthrough.id;
      assert.equal((await call('PUT','/'+followId+'/acknowledge',performer,{sourceDigest:action.sourceDigest,notes:'Acknowledged actual internal assignment.'})).statusCode,200);
      const owned=(await call('GET','',performer)).json().current.find((row:{itemId:string})=>row.itemId===item.id);
      completionInputs.push({performer,input:{followId,sourceDigest:action.sourceDigest,acknowledgmentDigest:owned.completion.acknowledgmentDigest,reviewerId:observer.id,evidenceReference:'BOARD-REF-'+item.id.slice(0,8),completionSummary:'Performed the assigned internal action and retained evidence.',workPerformedConfirmed:true}});
    }
    const managerCompletion={items:completionInputs.filter(p=>p.performer.id===manager.id).map(p=>p.input)};
    assert.equal((await call('PUT','/completion-cohort',reviewer,managerCompletion)).statusCode,404);
    assert.equal((await call('PUT','/completion-cohort',vendor,managerCompletion)).statusCode,403);
    assert.equal((await call('PUT','/completion-cohort',outsider,managerCompletion,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST','/completion-cohort/recover',manager,managerCompletion)).statusCode,409);
    assert.equal((await call('PUT','/completion-cohort',manager,{items:[managerCompletion.items[0],{...managerCompletion.items[1],reviewerId:manager.id}]})).statusCode,409);
    assert.equal((await call('PUT','/completion-cohort',manager,{items:[managerCompletion.items[0],{...managerCompletion.items[1],acknowledgmentDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET',assignedPath,observer)).json().current.length,0);
    const submissionPair=await Promise.all([call('PUT','/completion-cohort',manager,managerCompletion),call('PUT','/completion-cohort',manager,managerCompletion)]);
    assert.deepEqual(submissionPair.map(r=>r.statusCode).sort(),[200,201],submissionPair.map(r=>r.body).join('\n'));
    const submittedGroup=submissionPair.find(r=>r.statusCode===201)!.json();
    assert.deepEqual((await call('POST','/completion-cohort/recover',manager,managerCompletion)).json(),{...submittedGroup,created:false});
    assert.ok(!JSON.stringify(submittedGroup).includes('BOARD-REF-'));
    assert.equal((await call('PUT','/completion-cohort',manager,{items:[managerCompletion.items[0],{...managerCompletion.items[1],completionSummary:'A changed completion claim should conflict.'}]})).statusCode,409);
    const reviewPins=[];
    for(const {performer,input} of completionInputs){
      const {followId,...body}=input;
      let digest:string;
      if(performer.id===manager.id)digest=submittedGroup.receipts.find((r:{followId:string})=>r.followId===followId).evidenceDigest;
      else{const evidenceReceipt=await call('PUT','/'+followId+'/completion',performer,body);assert.equal(evidenceReceipt.statusCode,201,evidenceReceipt.body);digest=evidenceReceipt.json().evidenceDigest;}
      reviewPins.push({followId,sourceDigest:body.sourceDigest,evidenceDigest:digest,evidenceReviewedConfirmed:true});
    }
    const correctionPins=reviewPins.filter(p=>managerCompletion.items.some(item=>item.followId===p.followId)).map(({followId,sourceDigest,evidenceDigest},index)=>({followId,sourceDigest,evidenceDigest,
      reason:index?'Attach the dated work record.':'Clarify the actual completion detail.',evidenceReturnConfirmed:true}));
    const correctionGroup={items:correctionPins};
    assert.equal((await call('PUT','/return-cohort',observer,{items:[correctionPins[0],{...correctionPins[1],evidenceDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET',assignedPath,observer)).json().current.length,3);
    assert.equal((await call('PUT','/return-cohort',manager,correctionGroup)).statusCode,404);
    const correctionRound=await call('PUT','/return-cohort',observer,correctionGroup);
    assert.equal(correctionRound.statusCode,201,correctionRound.body);
    assert.equal(correctionRound.json().receipts.length,2);
    assert.equal(new Set(correctionRound.json().receipts.map((r:any)=>r.returnedAt)).size,1);
    assert.ok(!JSON.stringify(correctionRound.json()).includes('dated work record'));
    assert.equal((await call('PUT','/return-cohort',observer,correctionGroup)).statusCode,409);
    const checkedCorrections=await call('POST','/return-cohort/recover',observer,correctionGroup);
    assert.equal(checkedCorrections.statusCode,200,checkedCorrections.body);
    assert.deepEqual(checkedCorrections.json(),{...correctionRound.json(),created:false});
    assert.equal((await call('POST','/return-cohort/recover',manager,correctionGroup)).statusCode,404);
    const correctedItems=correctionRound.json().receipts.map((receipt:any)=>{
      const {input}=completionInputs.find(x=>x.input.followId===receipt.followId)!;
      return {...input,evidenceReference:input.evidenceReference+'-CORRECTED',completionSummary:'Performed the assigned action; corrected evidence now records date and exact completion.',supersedesReturnDigest:receipt.returnDigest};
    });
    assert.equal(correctedItems.length,2);
    const correctionSubmission={items:correctedItems};
    assert.equal((await call('PUT','/correction-cohort',reviewer,correctionSubmission)).statusCode,404);
    assert.equal((await call('PUT','/correction-cohort',manager,{items:[correctedItems[0],{...correctedItems[1],supersedesReturnDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET',assignedPath,observer)).json().current.length,1);
    const correctedRound=await call('PUT','/correction-cohort',manager,correctionSubmission);
    assert.equal(correctedRound.statusCode,201,correctedRound.body);
    assert.equal(correctedRound.json().receipts.length,2);
    assert.equal(new Set(correctedRound.json().receipts.map((r:any)=>r.correctedAt)).size,1);
    assert.equal((await call('PUT','/correction-cohort',manager,correctionSubmission)).statusCode,409);
    const recoveredCorrectionRound=await call('POST','/correction-cohort/recover',manager,correctionSubmission);
    assert.equal(recoveredCorrectionRound.statusCode,200,recoveredCorrectionRound.body);
    assert.deepEqual(recoveredCorrectionRound.json(),{...correctedRound.json(),created:false});
    assert.equal((await call('POST','/correction-cohort/recover',reviewer,correctionSubmission)).statusCode,404);
    for(const receipt of correctedRound.json().receipts)reviewPins.find(p=>p.followId===receipt.followId)!.evidenceDigest=receipt.evidenceDigest;
    assert.equal((await call('POST','/return-cohort/recover',observer,correctionGroup)).statusCode,409);
    const reviewGroup={items:reviewPins};
    const assignedReviews=async()=> (await call('GET',assignedPath,observer)).json().current;
    assert.equal((await assignedReviews()).length,3);
    assert.equal((await call('PUT','/review-cohort',vendor,reviewGroup)).statusCode,403);
    assert.equal((await call('PUT','/review-cohort',manager,reviewGroup)).statusCode,404);
    assert.equal((await call('PUT','/review-cohort',outsider,reviewGroup,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT','/review-cohort',observer,{items:[reviewPins[0],{...reviewPins[1],evidenceDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await assignedReviews()).length,3);
    const {followId:thirdFollow,...individual}=reviewPins[2];
    assert.equal((await call('PUT','/'+thirdFollow+'/completion/verify',observer,individual)).statusCode,201);
    assert.equal((await call('PUT','/review-cohort',observer,reviewGroup)).statusCode,409);
    assert.equal((await assignedReviews()).length,2);
    const reviewPair={items:reviewPins.slice(0,2)};
    assert.equal((await call('POST','/review-cohort/recover',observer,reviewPair)).statusCode,409);
    const actualGroup=await Promise.all([call('PUT','/review-cohort',observer,reviewPair),call('PUT','/review-cohort',observer,reviewPair)]);
    assert.deepEqual(actualGroup.map(r=>r.statusCode).sort(),[200,201],actualGroup.map(r=>r.body).join('\n'));
    const reviewWritten=actualGroup.find(r=>r.statusCode===201)!.json(),reviewRead=await call('POST','/review-cohort/recover',observer,reviewPair);
    assert.equal(reviewRead.statusCode,200,reviewRead.body);
    assert.deepEqual(reviewRead.json(),{...reviewWritten,created:false});
    assert.equal((await assignedReviews()).length,0);
    assert.ok(reviewWritten.receipts.every((receipt:{status:string;reviewedAt:string})=>receipt.status==='internally-reviewed'&&receipt.reviewedAt));
    assert.ok(!JSON.stringify(reviewWritten).includes('BOARD-REF-'));
    assert.equal((await call('POST','/review-cohort/recover',manager,reviewPair)).statusCode,404);
    // An unavailable independent reviewer must not strand otherwise unchanged evidence.
    const replacementMeeting=randomUUID(),replacementItem={...handoffItems[0],id:randomUUID(),action:{...handoffItems[0].action,ownerId:manager.id}},replacementBase='/v1/modules/'+slug+'/board-minutes/'+replacementMeeting;
    const replacementDraft=await api.inject({method:'PUT',url:replacementBase+'/drafts/'+randomUUID(),headers:signed(manager),payload:{...handoffMinutes,items:[replacementItem]}});
    assert.equal(replacementDraft.statusCode,201,replacementDraft.body);
    assert.equal((await api.inject({method:'PUT',url:replacementBase+'/revisions/1/sign',headers:signed(reviewer),payload:{digest:replacementDraft.json().digest,historicalRecordConfirmed:true}})).statusCode,200);
    const replacementSource=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===replacementMeeting),replacementFollow=randomUUID();
    assert.equal((await call('PUT','/'+replacementFollow,manager,{meetingId:replacementMeeting,revision:1,itemId:replacementItem.id,sourceDigest:replacementSource.sourceDigest,officerId:manager.id,dueOn:replacementItem.action.dueOn,directive:replacementItem.action.description})).statusCode,201);
    assert.equal((await call('PUT','/'+replacementFollow+'/acknowledge',manager,{sourceDigest:replacementSource.sourceDigest,notes:'Actual internal assignment acknowledged.'})).statusCode,200);
    const replacementOwned=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===replacementMeeting);
    const replacementPath='/'+replacementFollow+'/completion',originalInput={sourceDigest:replacementSource.sourceDigest,acknowledgmentDigest:replacementOwned.completion.acknowledgmentDigest,reviewerId:observer.id,evidenceReference:'BOARD-REPLACEMENT-PROOF',completionSummary:'Original performed work retained without alteration.',workPerformedConfirmed:true};
    const priorProof=await call('PUT',replacementPath,manager,originalInput);assert.equal(priorProof.statusCode,201,priorProof.body);
    const replacement={sourceDigest:replacementSource.sourceDigest,evidenceDigest:priorProof.json().evidenceDigest,reviewerId:reviewer.id,reason:'The original independent officer no longer has an eligible role.',replacementConfirmed:true};
    assert.equal((await call('PUT',replacementPath+'/replace-reviewer',manager,replacement)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,observer.id]);
    const replaceQueue=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===replacementMeeting);
    assert.ok(replaceQueue.completion.replacementChoices.some((person:{id:string})=>person.id===reviewer.id));
    assert.equal((await call('PUT',replacementPath+'/replace-reviewer',reviewer,replacement)).statusCode,404);
    const replaced=await call('PUT',replacementPath+'/replace-reviewer',manager,replacement);assert.equal(replaced.statusCode,201,replaced.body);
    assert.notEqual(replaced.json().evidenceDigest,priorProof.json().evidenceDigest);
    assert.deepEqual((await call('PUT',replacementPath+'/replace-reviewer',manager,replacement)).json(),replaced.json());
    assert.equal((await call('PUT',replacementPath+'/replace-reviewer',manager,{...replacement,reason:'Different reason supplied.'})).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,observer.id]);
    const replacementVerify={sourceDigest:replacementSource.sourceDigest,evidenceDigest:replaced.json().evidenceDigest,evidenceReviewedConfirmed:true};
    assert.equal((await call('PUT',replacementPath+'/verify',observer,replacementVerify)).statusCode,404);
    const replacementReview=(await call('GET',assignedPath,reviewer)).json().current.find((a:{meetingId:string})=>a.meetingId===replacementMeeting);
    assert.equal(replacementReview.completion.evidenceReference,originalInput.evidenceReference);
    const returnedReplacement=await call('PUT',replacementPath+'/return',reviewer,{sourceDigest:replacementSource.sourceDigest,evidenceDigest:replacementVerify.evidenceDigest,reason:'Supply the referenced updated inspection record.',evidenceReturnConfirmed:true});
    assert.equal(returnedReplacement.statusCode,201,returnedReplacement.body);
    const correctedReplacement=await call('PUT',replacementPath,manager,{...originalInput,reviewerId:reviewer.id,evidenceReference:'BOARD-REPLACEMENT-CORRECTED',supersedesReturnDigest:returnedReplacement.json().returnDigest});
    assert.equal(correctedReplacement.statusCode,201,correctedReplacement.body);
    assert.equal((await call('PUT',replacementPath+'/verify',reviewer,{...replacementVerify,evidenceDigest:correctedReplacement.json().evidenceDigest})).statusCode,201);
    const replacementHistory=await databasePool.query<{data:any}>("SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND item_type=$2 AND data->>'followId'=$3",[tenant,'private_hoa_board_action_completion_v1',replacementFollow]);
    assert.equal(replacementHistory.rows[0].data.reviewerReplacement.prior.evidenceDigest,priorProof.json().evidenceDigest);
    assert.equal(replacementHistory.rows[0].data.reviewerReplacement.prior.evidenceReference,originalInput.evidenceReference);
    const recoveryMeeting=randomUUID(),recoveryItem={...handoffItems[0],id:randomUUID(),action:{...handoffItems[0].action,ownerId:reviewer.id}},recoveryBase='/v1/modules/'+slug+'/board-minutes/'+recoveryMeeting;
    const recoveryDraft=await api.inject({method:'PUT',url:recoveryBase+'/drafts/'+randomUUID(),headers:signed(manager),payload:{...handoffMinutes,items:[recoveryItem]}});
    assert.equal(recoveryDraft.statusCode,201,recoveryDraft.body);
    assert.equal((await api.inject({method:'PUT',url:recoveryBase+'/revisions/1/sign',headers:signed(observer),payload:{digest:recoveryDraft.json().digest,historicalRecordConfirmed:true}})).statusCode,200);
    const recoverySource=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===recoveryMeeting),recoveryFollow=randomUUID();
    assert.equal((await call('PUT','/'+recoveryFollow,manager,{meetingId:recoveryMeeting,revision:1,itemId:recoveryItem.id,sourceDigest:recoverySource.sourceDigest,officerId:reviewer.id,dueOn:recoveryItem.action.dueOn,directive:recoveryItem.action.description})).statusCode,201);
    const transferPath='/'+recoveryFollow+'/officer-transfer';assert.equal((await call('GET',transferPath,manager)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    const transferReview=await call('GET',transferPath,manager);assert.equal(transferReview.statusCode,200,transferReview.body);
    assert.equal((await call('GET',transferPath,observer)).statusCode,404);
    const transferCommand={sourceDigest:recoverySource.sourceDigest,basis:transferReview.json().basis,previousOfficerId:reviewer.id,officerId:observer.id,requestId:randomUUID(),reason:'Original tracking officer no longer has an eligible role.',confirmed:true};
    assert.equal((await call('PUT',transferPath,manager,{...transferCommand,basis:'0'.repeat(64)})).statusCode,409);
    const transferred=await call('PUT',transferPath,manager,transferCommand);assert.equal(transferred.statusCode,200,transferred.body);
    assert.deepEqual((await call('GET',transferPath+'/'+transferCommand.requestId,manager)).json(),transferred.json());
    assert.deepEqual((await call('PUT',transferPath,manager,transferCommand)).json(),transferred.json());
    assert.equal((await call('PUT',transferPath,manager,{...transferCommand,reason:'A different transfer reason.'})).statusCode,409);
    const transferredQueue=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===recoveryMeeting);
    assert.equal(transferredQueue.sourceOwnerId,reviewer.id);assert.equal(transferredQueue.followthrough.officerId,observer.id);assert.equal(transferredQueue.followthrough.dueOn,recoveryItem.action.dueOn);assert.equal(transferredQueue.followthrough.acknowledgedAt,null);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    assert.equal((await call('PUT','/'+recoveryFollow+'/acknowledge',reviewer,{sourceDigest:recoverySource.sourceDigest,notes:'Prior officer cannot acknowledge.'})).statusCode,404);
    assert.equal((await call('PUT','/'+recoveryFollow+'/acknowledge',observer,{sourceDigest:recoverySource.sourceDigest,notes:'New officer acknowledges exact follow-through.'})).statusCode,200);
    // Force a nonzero database sub-millisecond remainder. An exact compare
    // must use the original SQL timestamp, not the rounded JavaScript Date.
    const precision=await databasePool.query<{fraction_us:string}>("UPDATE hoa_board_followthrough SET ack_at=date_trunc('milliseconds',ack_at)+interval '123 microseconds' WHERE tenant_id=$1 AND follow_id=$2 AND ack_at IS NOT NULL RETURNING mod(extract(microseconds from ack_at)::bigint,1000)::text AS fraction_us",[tenant,recoveryFollow]);
    assert.equal(precision.rows[0]?.fraction_us,'123');
    const acknowledgedRecovery=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===recoveryMeeting);
    assert.equal((await call('GET',transferPath,manager)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,observer.id]);
    const acknowledgedTransferReview=await call('GET',transferPath,manager);
    assert.equal(acknowledgedTransferReview.statusCode,200,acknowledgedTransferReview.body);
    assert.equal(acknowledgedTransferReview.json().previousAcknowledgment.notes,'New officer acknowledges exact follow-through.');
    const acknowledgedTransferCommand={sourceDigest:recoverySource.sourceDigest,basis:acknowledgedTransferReview.json().basis,
      previousOfficerId:observer.id,officerId:reviewer.id,requestId:randomUUID(),reason:'Acknowledged tracking officer became unavailable before recorded work.',
      acknowledgmentDigest:acknowledgedTransferReview.json().acknowledgmentDigest,confirmed:true};
    assert.equal((await call('PUT',transferPath,manager,{...acknowledgedTransferCommand,acknowledgmentDigest:'f'.repeat(64)})).statusCode,409);
    const ackTransfer=await call('PUT',transferPath,manager,acknowledgedTransferCommand);
    assert.equal(ackTransfer.statusCode,200,ackTransfer.body);assert.equal(ackTransfer.json().acknowledgedTransfer,true);
    assert.deepEqual((await call('PUT',transferPath,manager,acknowledgedTransferCommand)).json(),ackTransfer.json());
    const ackTransferQueue=(await call('GET','',manager)).json().current.find((a:{meetingId:string})=>a.meetingId===recoveryMeeting);
    assert.equal(ackTransferQueue.followthrough.officerId,reviewer.id);assert.equal(ackTransferQueue.followthrough.acknowledgedAt,null);
    assert.equal(ackTransferQueue.followthrough.directive,acknowledgedRecovery.followthrough.directive);
    assert.equal(ackTransferQueue.followthrough.dueOn,acknowledgedRecovery.followthrough.dueOn);
    assert.equal(ackTransferQueue.previousAcknowledgments[0].notes,acknowledgedRecovery.followthrough.acknowledgment);
    assert.equal(ackTransferQueue.previousAcknowledgments[0].acknowledgedAt,acknowledgedRecovery.followthrough.acknowledgedAt);
    assert.equal((await call('GET','',reviewer)).json().current.find((a:{meetingId:string})=>a.meetingId===recoveryMeeting).previousAcknowledgments,undefined);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,observer.id]);
    assert.equal((await call('PUT','/'+recoveryFollow+'/acknowledge',observer,{sourceDigest:recoverySource.sourceDigest,notes:'Old officer no longer assigned.'})).statusCode,404);
    assert.equal((await call('PUT','/'+recoveryFollow+'/acknowledge',reviewer,{sourceDigest:recoverySource.sourceDigest,notes:'Fresh acknowledgment by current officer.'})).statusCode,200);
    assert.equal((await call('PUT','/'+recoveryFollow+'/progress',reviewer,{...progress,sourceDigest:recoverySource.sourceDigest,requestId:randomUUID()})).statusCode,201);
    await databasePool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    assert.equal((await call('GET',transferPath,manager)).statusCode,409);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    const correctionDraft=await api.inject({method:'PUT',url:handoffBase+'/drafts/'+randomUUID(),headers:signed(manager),payload:{...handoffMinutes,expectedRevision:1,
      correctionReason:'Correct the signed action due date.',items:[{...handoffItems[0],action:{...handoffItems[0].action,dueOn:'2027-01-12'}},...handoffItems.slice(1)]}});
    assert.equal(correctionDraft.statusCode,201,correctionDraft.body);
    assert.equal((await api.inject({method:'PUT',url:handoffBase+'/revisions/2/sign',headers:signed(reviewer),payload:{digest:correctionDraft.json().digest,historicalRecordConfirmed:true}})).statusCode,200);
    assert.equal((await call('POST','/signed-handoff/recover',manager,pair)).statusCode,409);
    assert.equal((await call('POST','/review-cohort/recover',observer,reviewPair)).statusCode,409);
    assert.equal(await handoffCount(),3);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_board_followthrough','hoa_board_meetings','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
