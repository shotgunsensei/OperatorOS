import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed equipment warranty dates bind an exact turnover source and retain prior editions',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let secondMembership:typeof membership;
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
    const secondAccount=await createTestUser();actors.push(secondAccount);
    const second={...secondAccount,currentTenantId:owner.currentTenantId};
    secondMembership={tenantId:owner.currentTenantId,userId:second.id};
    await db.insert(tenantUsers).values({...secondMembership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...secondMembership,moduleId:fixtureModule.id,accessLevel:'manager'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const path='/projects/'+project.id+'/closeout-packets';
    const firstCommand={requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:'0'.repeat(64)};
    expectStatus(await call(staff,'POST',path,firstCommand),403);
    expectStatus(await call(other,'POST',path,firstCommand),404);
    expectStatus(await call(owner,'POST',path,{...firstCommand,attestedBy:other.id}),400);
    expectStatus(await call(owner,'POST',path,firstCommand),409);
    const signoff=expectStatus(await add('closeout','Verify turnover',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SYN-CHECKLIST'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+signoff.id,{status:'signed',expectedVersion:signoff.version,data:{signedBy:'Example delegate'}}),200);
    expectStatus(await call(staff,'GET',path),404);
    expectStatus(await call(other,'GET',path+'/review'),404);
    const preview=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.match(preview.sourceSha256,/^[a-f0-9]{64}$/);
    assert.equal(preview.expectedVersion,0);
    const dirty=expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:project.version,
      data:{targetDate:'2026-12-24'}}),200);
    assert.notEqual(dirty.version,project.version);
    expectStatus(await call(owner,'POST',path,{...firstCommand,expectedSourceSha256:preview.sourceSha256}),409);
    const refreshed=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.notEqual(refreshed.sourceSha256,preview.sourceSha256);
    const approvedCommand={...firstCommand,requestId:randomUUID(),expectedSourceSha256:refreshed.sourceSha256};
    const firstReply=await call(owner,'POST',path,approvedCommand);
    assert.equal(firstReply.headers['cache-control'],'private, no-store');
    const first=expectStatus(firstReply,201).packet;
    assert.equal(first.attestedBy,owner.id);
    assert.equal(first.serial,1);
    assert.equal(first.previousDigest,null);
    assert.match(first.manifest,/SYN-CHECKLIST/);
    const register='/projects/'+project.id+'/equipment-warranty-register';
    const cmd={requestId:randomUUID(),expectedVersion:0,assetTag:'AHU-17',equipment:'Roof air handler',warrantyReference:'SYN-MFG-77',
      startsOn:'2026-12-23',endsOn:'2028-12-22',sourceId:first.id,sourceSha256:first.digest,reviewNote:'Reviewed turnover and written terms.'};
    expectStatus(await call(staff,'GET',register),404);
    expectStatus(await call(staff,'POST',register,cmd),403);
    expectStatus(await call(other,'POST',register,cmd),404);
    expectStatus(await call(owner,'POST',register,{...cmd,startsOn:'2026-02-30'}),400);
    expectStatus(await call(owner,'POST',register,{...cmd,sourceSha256:'a'.repeat(64)}),409);
    expectStatus(await call(owner,'POST','/projects/'+neighborJob.id+'/equipment-warranty-register',cmd),404);
    const edition=expectStatus(await call(owner,'POST',register,cmd),201).edition;
    assert.equal(edition.data.sourceSha256,first.digest);
    assert.equal(edition.data.reviewerId,owner.id);
    assert.equal(edition.data.sourceAttestedAt,first.attestedAt);
    assert.match(edition.recordedAt,/Z$/);
    assert.equal(expectStatus(await call(owner,'POST',register,cmd),200).edition.id,edition.id);
    expectStatus(await call(owner,'POST',register,{...cmd,requestId:randomUUID(),assetTag:'ahu-17'}),409);
    const correction={...cmd,requestId:randomUUID(),expectedVersion:1,endsOn:'2028-12-23',reviewNote:'Corrected from the signed supplier terms.'};
    const amended=expectStatus(await call(owner,'POST',register,correction),201).edition;
    expectStatus(await call(owner,'POST',register,{...correction,requestId:randomUUID()}),409);
    assert.equal(amended.data.previousId,edition.id);
    assert.equal(amended.data.previousSha256,edition.data.editionSha256);
    const moved=expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{
      expectedVersion:dirty.version,data:{targetDate:'2026-12-26'}
    }),200);
    assert.ok(moved.version>dirty.version);
    const renewal={...cmd,requestId:randomUUID(),expectedVersion:2,startsOn:amended.data.startsOn,endsOn:amended.data.endsOn,
      reviewNote:'Reviewed the latest turnover for the same stated dates.'};
    expectStatus(await call(owner,'POST',register,renewal),409);
    const successorReview=expectStatus(await call(owner,'GET',path+'/review'),200);
    const successor=expectStatus(await call(owner,'POST',path,{
      requestId:randomUUID(),expectedVersion:1,expectedSourceSha256:successorReview.sourceSha256,expectedPreviousSha256:first.digest
    }),201).packet;
    expectStatus(await call(owner,'POST',register,renewal),409);
    const rebound=expectStatus(await call(owner,'POST',register,{...renewal,sourceId:successor.id,sourceSha256:successor.digest}),201).edition;
    assert.equal(rebound.data.previousId,amended.id);
    assert.equal(rebound.data.sourceId,successor.id);
    assert.deepEqual([rebound.data.startsOn,rebound.data.endsOn],[amended.data.startsOn,amended.data.endsOn]);
    assert.equal(expectStatus(await call(owner,'POST',register,cmd),200).edition.id,edition.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',register),200).editions.find((v:{id:string})=>v.id===amended.id),amended);
    const relDay=(n:number)=>new Date(Date.now()+n*86400_000).toISOString().slice(0,10);
    const near=expectStatus(await call(owner,'POST',register,{...cmd,requestId:randomUUID(),expectedVersion:0,assetTag:'AHU-NEAR',
      startsOn:relDay(-5),endsOn:relDay(10),sourceId:successor.id,sourceSha256:successor.digest}),201).edition;
    const workbench='/equipment-warranty-expiry-workbench';
    const foreign=expectStatus(await call(other,'GET',workbench),200);
    assert.deepEqual(foreign.rows,[]);
    expectStatus(await call(staff,'GET',workbench),404);
    const neighborSignoff=expectStatus(await add('closeout','Verify neighboring turnover',{projectId:neighborJob.id,due:'2026-12-20',signedBy:'',note:'SYN-NEIGHBOR-PRIVATE'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+neighborSignoff.id,{status:'signed',expectedVersion:neighborSignoff.version,data:{signedBy:'Synthetic delegate'}}),200);
    const neighborPackets='/projects/'+neighborJob.id+'/closeout-packets';
    const neighborReview=expectStatus(await call(owner,'GET',neighborPackets+'/review'),200);
    const neighborPacket=expectStatus(await call(owner,'POST',neighborPackets,{requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:neighborReview.sourceSha256}),201).packet;
    const neighborRegister='/projects/'+neighborJob.id+'/equipment-warranty-register';
    const neighborEdition=expectStatus(await call(owner,'POST',neighborRegister,{...cmd,requestId:randomUUID(),assetTag:'NBR-NEAR',startsOn:relDay(-2),endsOn:relDay(6),sourceId:neighborPacket.id,sourceSha256:neighborPacket.digest}),201).edition;
    const neighborFollow=neighborRegister+'/'+neighborEdition.id+'/expiry-followup';
    const neighborPlan={action:'plan',requestId:randomUUID(),expectedEditionSha256:neighborEdition.data.editionSha256,expectedEndsOn:neighborEdition.data.endsOn,expectedSourceSha256:neighborEdition.data.sourceSha256,reviewOn:relDay(1)};
    const initially=await call(owner,'GET',workbench);
    assert.equal(initially.headers['cache-control'],'private, no-store');
    assert.deepEqual(expectStatus(initially,200).rows.map((r:{editionId:string})=>r.editionId),[neighborEdition.id,near.id]);
    assert.doesNotMatch(initially.body,/SYN-MFG-77|SYN-NEIGHBOR-PRIVATE|Example address|Example contractor/);
    const savedNeighborPlan=expectStatus(await call(owner,'POST',neighborFollow,neighborPlan),201).receipt;
    assert.deepEqual(expectStatus(await call(second,'GET',workbench),200).rows.map((r:{editionId:string})=>r.editionId),[near.id]);
    assert.equal(expectStatus(await call(owner,'GET',workbench),200).rows[0].state,'planned');
    const neighborDone={action:'reviewed',requestId:randomUUID(),expectedEditionSha256:neighborEdition.data.editionSha256,expectedEndsOn:neighborEdition.data.endsOn,expectedSourceSha256:neighborEdition.data.sourceSha256,planId:savedNeighborPlan.id};
    expectStatus(await call(second,'POST',neighborFollow,neighborDone),403);
    expectStatus(await call(owner,'POST',neighborFollow,neighborDone),201);
    assert.deepEqual(expectStatus(await call(owner,'GET',workbench),200).rows.map((r:{editionId:string})=>r.editionId),[near.id]);
    const follow=register+'/'+near.id+'/expiry-followup';
    const cmdPlan={action:'plan',requestId:randomUUID(),expectedEditionSha256:near.data.editionSha256,
      expectedEndsOn:near.data.endsOn,expectedSourceSha256:near.data.sourceSha256,reviewOn:relDay(3)};
    assert.equal(expectStatus(await call(owner,'GET',follow),200).state,'unplanned');
    expectStatus(await call(staff,'POST',follow,cmdPlan),403);
    expectStatus(await call(other,'GET',follow),404);
    expectStatus(await call(owner,'POST',follow,{...cmdPlan,reviewOn:relDay(11)}),409);
    expectStatus(await call(owner,'POST',follow,{...cmdPlan,expectedSourceSha256:first.digest}),409);
    const plans=await Promise.all([call(owner,'POST',follow,cmdPlan),call(owner,'POST',follow,cmdPlan)]);
    assert.deepEqual(plans.map(r=>r.statusCode).sort(),[200,201]);
    const planId=plans[0].json().receipt.id;
    assert.equal(planId,plans[1].json().receipt.id);
    const nextRead=await call(second,'GET',follow);
    assert.equal(nextRead.headers['cache-control'],'private, no-store');
    const awaiting=expectStatus(nextRead,200);
    assert.equal(awaiting.state,'planned');
    assert.equal(awaiting.canComplete,false);
    assert.doesNotMatch(nextRead.body,new RegExp(owner.id));
    const done={action:'reviewed',requestId:randomUUID(),expectedEditionSha256:near.data.editionSha256,
      expectedEndsOn:near.data.endsOn,expectedSourceSha256:near.data.sourceSha256,planId};
    expectStatus(await call(second,'POST',follow,done),403);
    expectStatus(await call(owner,'POST',follow,done),201);
    assert.equal(expectStatus(await call(owner,'GET',follow),200).state,'reviewed');
    assert.deepEqual(expectStatus(await call(owner,'GET',workbench),200).rows,[]);
    const nextEdition=expectStatus(await call(owner,'POST',register,{...cmd,requestId:randomUUID(),expectedVersion:1,assetTag:'AHU-NEAR',
      startsOn:relDay(-5),endsOn:relDay(12),sourceId:successor.id,sourceSha256:successor.digest}),201).edition;
    expectStatus(await call(owner,'POST',follow,{...done,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'POST',follow,done),200).replayed,true);
    assert.equal(expectStatus(await call(owner,'GET',follow),200).state,'historical');
    assert.equal(expectStatus(await call(owner,'GET',register+'/'+nextEdition.id+'/expiry-followup'),200).state,'unplanned');
    assert.deepEqual(expectStatus(await call(owner,'GET',workbench),200).rows.map((r:{editionId:string})=>r.editionId),[nextEdition.id]);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:moved.version,data:{targetDate:'2026-12-28'}}),200);
    const stale=expectStatus(await call(owner,'GET',workbench),200);assert.deepEqual(stale.rows,[]);assert.equal(stale.withheld,1);
    const list=expectStatus(await call(owner,'GET',register),200);
    assert.deepEqual(list.editions.find((v:{id:string})=>v.id===near.id),near);
    assert.deepEqual(list.editions.find((v:{id:string})=>v.id===edition.id),edition);
    assert.equal(list.editions.find((v:{id:string})=>v.id===amended.id).data.endsOn,'2028-12-23');
    const clock='/projects/'+neighborJob.id+'/warranty-clock';
    assert.equal(expectStatus(await call(owner,'GET',clock),200).source,null);
    expectStatus(await call(staff,'GET',clock),404);expectStatus(await call(other,'GET',clock),404);
    const handoff=expectStatus(await call(second,'POST',neighborPackets+'/'+neighborPacket.id+'/handoff',{digest:neighborPacket.digest,requestId:randomUUID(),confirmedInternalReview:true}),201).receipt;
    const eventDate=handoff.reviewedAt.slice(0,10),end=relDay(90);
    const term=expectStatus(await add('warranty_term','HVAC workmanship',{projectId:neighborJob.id,starts:eventDate,expires:end,provider:'Synthetic contractor',reference:'CLOCK-HVAC',terms:'Written workmanship coverage and exclusions'}),201);
    const badTerm=expectStatus(await add('warranty_term','Incorrect date',{projectId:neighborJob.id,starts:relDay(-1),expires:end,provider:'Synthetic contractor',reference:'CLOCK-BAD',terms:'Separate written dates'}),201);
    const clockAsset=expectStatus(await call(owner,'POST',neighborRegister,{...cmd,requestId:randomUUID(),assetTag:'CLOCK-ASSET',startsOn:eventDate,endsOn:end,warrantyReference:'CLOCK-HVAC',sourceId:neighborPacket.id,sourceSha256:neighborPacket.digest}),201).edition;
    const index=expectStatus(await call(owner,'GET',clock),200);assert.equal(index.source.handoff.id,handoff.id);assert.equal(index.source.events[0].date,eventDate);
    const choice={termId:term.id,expectedTermVersion:term.version,targetKind:'trade',assetEditionId:null,packetId:neighborPacket.id,packetDigest:neighborPacket.digest,eventId:handoff.id,note:'Verified written trade term starts at independent internal handoff'};
    expectStatus(await call(owner,'POST',clock+'/review',{...choice,termId:badTerm.id,expectedTermVersion:badTerm.version}),409);
    expectStatus(await call(owner,'POST',clock+'/review',{...choice,eventId:neighborPacket.id}),409);
    expectStatus(await call(staff,'POST',clock+'/review',choice),404);
    const trade=expectStatus(await call(owner,'POST',clock+'/review',choice),200).review;
    assert.equal(trade.startsOn,eventDate);assert.equal(trade.endsOn,end);assert.equal(trade.target.kind,'trade');
    const request={choice,requestId:randomUUID(),expectedSha256:trade.sha256,confirmedInternalClock:true};
    expectStatus(await call(owner,'POST',clock,{...request,expectedSha256:'0'.repeat(64)}),409);
    const copies=await Promise.all([call(owner,'POST',clock,request),call(owner,'POST',clock,request)]);assert.deepEqual(copies.map(r=>r.statusCode).sort(),[200,201]);
    const clockReceipt=copies[0].json().receipt;assert.deepEqual(copies[1].json().receipt,clockReceipt);
    expectStatus(await call(owner,'POST',clock,{...request,requestId:randomUUID()}),409);
    const reportedInput={activationId:clockReceipt.id,activationSha256:clockReceipt.receiptSha256,title:'Synthetic HVAC callback',reported:eventDate,due:relDay(1),contact:'Synthetic verified contact',note:'Synthetic reported noisy air handler',reportReference:'REPORT-CLOCK-001'};
    const callbackReview=clock+'/callback-review',callbackCreate=clock+'/callback-create';
    expectStatus(await call(staff,'POST',callbackReview,reportedInput),404);
    expectStatus(await call(owner,'POST',callbackReview,{...reportedInput,reported:relDay(1),due:relDay(2)}),409);
    const callbackBasis=expectStatus(await call(owner,'POST',callbackReview,reportedInput),200).review;
    assert.equal(callbackBasis.dateFinding,'within_recorded_dates');assert.equal(callbackBasis.legalCoverageDetermined,false);
    const callbackCommand={input:reportedInput,requestId:randomUUID(),expectedSha256:callbackBasis.sha256,confirmedReportedOnly:true};
    expectStatus(await call(owner,'POST',callbackCreate,{...callbackCommand,expectedSha256:'0'.repeat(64)}),409);
    const callbackRace=await Promise.all([call(owner,'POST',callbackCreate,callbackCommand),call(owner,'POST',callbackCreate,callbackCommand)]);
    assert.deepEqual(callbackRace.map(r=>r.statusCode).sort(),[200,201]);
    const linked=callbackRace[0].json().receipt;assert.deepEqual(callbackRace[1].json().receipt,linked);
    assert.equal(linked.snapshot.legalCoverageDetermined,false);assert.equal(linked.snapshot.dispatchRecorded,false);
    assert.ok(!JSON.stringify(linked).includes(reportedInput.contact));assert.ok(!JSON.stringify(linked).includes(reportedInput.note));
    const [nativeCallback]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,linked.claimId));
    assert.equal(nativeCallback.itemType,'industry_v1:warranty');assert.equal(nativeCallback.status,'reported');assert.equal(nativeCallback.data.projectId,neighborJob.id);assert.equal(nativeCallback.data.contact,reportedInput.contact);
    assert.deepEqual(expectStatus(await call(owner,'GET',clock+'/callback-receipts/'+callbackCommand.requestId),200).receipt,linked);
    expectStatus(await call(second,'GET',clock+'/callback-receipts/'+callbackCommand.requestId),404);
    expectStatus(await call(owner,'POST',callbackReview,reportedInput),409);
    const priorDate=expectStatus(await call(owner,'POST',callbackReview,{...reportedInput,reported:relDay(-1),reportReference:'REPORT-NEW-2'}),200).review;
    assert.equal(priorDate.dateFinding,'before_recorded_start');assert.equal(priorDate.legalCoverageDetermined,false);

    const assetChoice={...choice,targetKind:'asset',assetEditionId:clockAsset.id};
    const assetReview=expectStatus(await call(owner,'POST',clock+'/review',assetChoice),200).review;assert.equal(assetReview.target.asset.id,clockAsset.id);
    const assetReceipt=expectStatus(await call(owner,'POST',clock,{choice:assetChoice,requestId:randomUUID(),expectedSha256:assetReview.sha256,confirmedInternalClock:true}),201).receipt;
    assert.equal(assetReceipt.review.target.kind,'asset');assert.equal(assetReceipt.review.source.handoff.id,handoff.id);
    const correctedTerm=expectStatus(await add('warranty_term','HVAC workmanship',{projectId:neighborJob.id,starts:eventDate,expires:relDay(120),provider:'Synthetic contractor',reference:'CLOCK-CORRECTED',terms:'Corrected written expiry'}),201);
    const correctionChoice={...choice,termId:correctedTerm.id,expectedTermVersion:correctedTerm.version,note:'Corrected written expiry from retained handoff'};
    const correctionReview=expectStatus(await call(owner,'POST',clock+'/review',correctionChoice),200).review;assert.equal(correctionReview.previousId,clockReceipt.id);
    const corrected=expectStatus(await call(owner,'POST',clock,{choice:correctionChoice,requestId:randomUUID(),expectedSha256:correctionReview.sha256,confirmedInternalClock:true}),201).receipt;
    assert.equal(corrected.review.previousSha256,clockReceipt.receiptSha256);
    expectStatus(await call(owner,'POST',callbackReview,{...reportedInput,reportReference:'REPORT-CLOCK-OLD'}),409);
    assert.deepEqual(expectStatus(await call(owner,'POST',callbackCreate,callbackCommand),200).receipt,linked);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+neighborJob.id,{expectedVersion:neighborJob.version,data:{targetDate:'2026-12-29'}}),200);
    const historical=expectStatus(await call(owner,'GET',clock),200);assert.equal(historical.source,null);assert.equal(historical.activations.length,3);assert.deepEqual(historical.activations.find((r:{id:string})=>r.id===clockReceipt.id),clockReceipt);
    assert.deepEqual(expectStatus(await call(owner,'POST',clock,request),200).receipt,clockReceipt);
    const installJob=expectStatus(await add('project','Documented install job',data),201);
    const installDate=relDay(-2),milestone=expectStatus(await add('crew_milestone','Installed air handler',{projectId:installJob.id,crew:'HVAC',workArea:'Roof',start:relDay(-3),due:installDate,blocker:'',completed:'',completionNote:'',proofRef:''}),201);
    const progressing=expectStatus(await call(owner,'PATCH','/industry-operations/'+milestone.id,{expectedVersion:milestone.version,status:'in_progress'}),200);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+milestone.id,{expectedVersion:progressing.version,status:'complete',data:{completed:installDate,completionNote:'Recorded installation complete',proofRef:'INSTALL-REF'}}),200);
    const installSignoff=expectStatus(await add('closeout','Confirm installation turnover',{projectId:installJob.id,due:relDay(0),signedBy:'',note:'INSTALL-SIGNOFF'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+installSignoff.id,{expectedVersion:installSignoff.version,status:'signed',data:{signedBy:'Synthetic manager'}}),200);
    const installPath='/projects/'+installJob.id+'/closeout-packets',installPreview=expectStatus(await call(owner,'GET',installPath+'/review'),200);
    const installPacket=expectStatus(await call(owner,'POST',installPath,{requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:installPreview.sourceSha256}),201).packet;
    expectStatus(await call(second,'POST',installPath+'/'+installPacket.id+'/handoff',{digest:installPacket.digest,requestId:randomUUID(),confirmedInternalReview:true}),201);
    const installTerm=expectStatus(await add('warranty_term','Installation workmanship',{projectId:installJob.id,starts:installDate,expires:end,provider:'Synthetic contractor',reference:'INSTALL-WARRANTY',terms:'Written install-based clock'}),201);
    const installClock='/projects/'+installJob.id+'/warranty-clock';const installIndex=expectStatus(await call(owner,'GET',installClock),200);
    const event=installIndex.source.events.find((x:{kind:string})=>x.kind==='installation');assert.equal(event.date,installDate);assert.equal(event.reference,'INSTALL-REF');
    const installChoice={...choice,termId:installTerm.id,expectedTermVersion:installTerm.version,packetId:installPacket.id,packetDigest:installPacket.digest,eventId:event.id,note:'Verified actual completed installation proof and written dates'};
    const installReview=expectStatus(await call(owner,'POST',installClock+'/review',installChoice),200).review;assert.equal(installReview.startsOn,installDate);assert.equal(installReview.event.kind,'installation');
    const secondTerm=expectStatus(await add('warranty_term','Electrical installation',{projectId:installJob.id,starts:installDate,expires:end,provider:'Synthetic contractor',reference:'INSTALL-WARRANTY-2',terms:'Second actual documented term'}),201);
    const secondChoice={...installChoice,termId:secondTerm.id,expectedTermVersion:secondTerm.version,note:'Actual retained written term and recorded installation'};
    const secondReview=expectStatus(await call(owner,'POST',installClock+'/review',secondChoice),200).review;
    const batch={confirmedInternalClock:true,items:[{choice:installChoice,requestId:randomUUID(),expectedSha256:installReview.sha256},{choice:secondChoice,requestId:randomUUID(),expectedSha256:secondReview.sha256}]};
    expectStatus(await call(staff,'POST',installClock+'/batch',batch),404);
    expectStatus(await call(owner,'POST',installClock+'/batch',{...batch,items:[batch.items[0],{...batch.items[1],expectedSha256:'0'.repeat(64)}]}),409);
    assert.equal(expectStatus(await call(owner,'GET',installClock),200).activations.length,0);
    const group=expectStatus(await call(owner,'POST',installClock+'/batch',batch),201);
    assert.deepEqual(group.receipts.map((r:{review:{endsOn:string}})=>r.review.endsOn),[end,end]);
    assert.deepEqual(expectStatus(await call(owner,'POST',installClock+'/batch',batch),200).receipts,group.receipts);
    assert.equal(expectStatus(await call(owner,'GET',installClock),200).activations.length,2);

  }finally{
    await app.close();
    if(secondMembership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,secondMembership.tenantId),eq(tenantUserModuleAccess.userId,secondMembership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,secondMembership.tenantId),eq(tenantUsers.userId,secondMembership.userId)));
    }
    if(membership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
