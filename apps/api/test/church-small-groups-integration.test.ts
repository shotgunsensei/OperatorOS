import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Assigned adult small-group leader can close attendance and correct only their own roster without the generic grant',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-small-groups-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),a=await actor(),b=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([a,b].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/small-groups';
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const group=(user:Actor,title:string)=>post('church_small_group',title,{leaderUserId:user.id});
    check(await group(outsider,'Foreign leader'),404);
    const lookup='/coordinator/leader-lookup';
    check(await api(a,lookup,{email:a.email}),403);
    check(await api(outsider,lookup,{email:a.email}),403);
    check(await api(owner,lookup,{email:outsider.email}),404);
    const leader=check(await api(owner,lookup,{email:a.email.toUpperCase()}),200);
    assert.equal(leader.userId,a.id);assert.ok(leader.membershipId);assert.ok(leader.name);
    assert.doesNotMatch(JSON.stringify(leader),/@/);

    const primary=check(await group(a,'Synthetic Group A'),201),other=check(await group(b,'Synthetic Group B'),201);
    const person=check(await post('volunteer','Synthetic A Member',{team:'Fixture',roleNotes:'Private roster note'}),201);
    const alternate=check(await post('volunteer','Synthetic B Member',{team:'Fixture',roleNotes:'Private other note'}),201);
    const enroll=(groupId:string,volunteerId:string)=>post('church_small_group_member','Fixture enrollment',{groupId,volunteerId});
    const aMember=check(await enroll(primary.id,person.id),201);
    check(await enroll(primary.id,person.id),409);
    const bMember=check(await enroll(other.id,alternate.id),201);
    const meet=(groupId:string)=>post('church_group_meeting','Synthetic meeting',{groupId,date:'2027-12-05',time:'09:00'});
    const meeting=check(await meet(primary.id),201),otherMeeting=check(await meet(other.id),201);
    check(await meet(primary.id),409);
    check(await list(a),403);
    assert.deepEqual(check(await api(a),200).groups,[{id:primary.id,title:'Synthetic Group A'}]);
    check(await api(a,'/'+other.id),404);
    check(await api(b,'/'+primary.id+'/'+meeting.id),404);
    check(await api(outsider,'/'+primary.id),404);
    check(await api(a,'/'+primary.id+'/'+otherMeeting.id),404);
    const dates=[20,21,22].map(offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10));
    const changing=check(await post('church_group_meeting','Reschedule fixture',{groupId:primary.id,date:dates[0],time:'10:00'}),201);
    const duplicate=check(await post('church_group_meeting','Another fixture',{groupId:primary.id,date:dates[1],time:'10:00'}),201);
    const scheduleBase=base+'/small-group-schedule-changes';
    const schedule=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',url:scheduleBase+path,headers:headers(user),...(payload?{payload}:{})});
    const leaderView='/leader/'+primary.id+'/'+changing.id;
    const basis=check(await schedule(a,leaderView),200).basis;
    check(await schedule(b,leaderView),404);
    check(await schedule(outsider,leaderView),404);
    const proposal={...basis,requestId:randomUUID(),date:dates[1],time:'10:00',confirmed:true};
    check(await schedule(a,'/leader/request',proposal),409);
    const command={...proposal,requestId:randomUUID(),date:dates[2],time:'11:15'};
    const request=check(await schedule(a,'/leader/request',command),200).change;
    assert.deepEqual(check(await schedule(a,'/leader/request',command),200).change,request);
    check(await schedule(a,'/leader/request',{...command,requestId:randomUUID()}),409);
    check(await schedule(b,'/leader/request',command),404);
    const queue=check(await schedule(owner,'/manager'),200).changes;
    assert.equal(queue.find((r:any)=>r.id===request.id).canApprove,true);
    assert.doesNotMatch(JSON.stringify(queue),/Private roster note|Synthetic A Member/);
    check(await schedule(a,'/manager'),403);
    const review={changeId:request.id,changeVersion:request.version,requestId:randomUUID(),action:'approve',confirmed:true};
    check(await schedule(a,'/manager/decision',review),403);
    check(await schedule(owner,'/manager/decision',{...review,changeVersion:request.version+1}),409);
    const pair=await Promise.all([schedule(owner,'/manager/decision',review),schedule(owner,'/manager/decision',{...review,requestId:randomUUID()})]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,409]);
    const savedChange=check(pair.find(r=>r.statusCode===200)!,200).receipt;
    assert.equal(savedChange.originalMeetingVersion,changing.version);
    assert.equal(savedChange.resultMeetingVersion,changing.version+1);
    assert.equal(savedChange.oldDate,dates[0]);assert.equal(savedChange.date,dates[2]);
    assert.deepEqual(check(await schedule(owner,'/manager/receipt/'+savedChange.requestId),200).receipt,savedChange);
    const revised=check(await api(a,'/'+primary.id+'/'+changing.id),200);
    assert.equal(revised.meeting.version,changing.version+1);assert.equal(revised.meeting.date,dates[2]);assert.equal(revised.meeting.time,'11:15');
    assert.deepEqual(revised.history,[]);
    assert.equal(check(await schedule(a,leaderView),200).requests[0].status,'approved');
    // A meeting with recorded attendance cannot be rescheduled even if planned.
    const marked=check(await api(a,'/record',{groupId:primary.id,meetingId:duplicate.id,meetingVersion:duplicate.version,
      action:'mark',memberId:aMember.id,state:'present',requestId:randomUUID()}),200);
    assert.ok(marked.receiptId);
    const withAttendance=check(await schedule(a,'/leader/'+primary.id+'/'+duplicate.id),200);
    assert.equal(withAttendance.canRequest,false);
    check(await schedule(a,'/leader/request',{...withAttendance.basis,requestId:randomUUID(),date:dates[2],time:'13:00',confirmed:true}),409);
    // An exact leader can schedule a new meeting only through independent review.
    const newBase='/new-meeting', newView=check(await schedule(a,newBase+'/leader/'+primary.id),200);
    check(await schedule(b,newBase+'/leader/'+primary.id),404);
    check(await schedule(a,newBase+'/manager'),403);
    const createMeeting={groupId:primary.id,groupVersion:newView.groupVersion,requestId:randomUUID(),date:dates[1],time:'10:00',confirmed:true};
    check(await schedule(a,newBase+'/leader/request',createMeeting),409);
    const createCommand={...createMeeting,requestId:randomUUID(),time:'15:30'};
    const proposed=check(await schedule(a,newBase+'/leader/request',createCommand),200).proposal;
    assert.deepEqual(check(await schedule(a,newBase+'/leader/request',createCommand),200).proposal,proposed);
    check(await schedule(a,newBase+'/leader/request',{...createCommand,requestId:randomUUID()}),409);
    const before=check(await api(a,'/'+primary.id),200).meetings;
    assert.equal(before.some((m:any)=>m.date===dates[1]&&m.time==='15:30'),false);
    assert.equal(check(await schedule(owner,newBase+'/manager'),200).proposals.find((p:any)=>p.id===proposed.id).canApprove,true);
    const newDecision={proposalId:proposed.id,proposalVersion:proposed.version,requestId:randomUUID(),action:'approve',confirmed:true};
    check(await schedule(a,newBase+'/manager/decision',newDecision),403);
    const newPair=await Promise.all([schedule(owner,newBase+'/manager/decision',newDecision),schedule(owner,newBase+'/manager/decision',{...newDecision,requestId:randomUUID()})]);
    assert.deepEqual(newPair.map(r=>r.statusCode).sort(),[200,409]);
    const approved=check(newPair.find(r=>r.statusCode===200)!,200).proposal;
    assert.equal(approved.status,'approved');assert.ok(approved.meetingId);
    const newMeeting=check(await api(a,'/'+primary.id+'/'+approved.meetingId),200);
    assert.equal(newMeeting.meeting.date,dates[1]);assert.equal(newMeeting.meeting.time,'15:30');assert.deepEqual(newMeeting.history,[]);
    assert.equal(check(await api(a,'/'+primary.id),200).meetings.filter((m:any)=>m.date===dates[1]&&m.time==='15:30').length,1);
    assert.equal(check(await schedule(a,newBase+'/leader/'+primary.id),200).proposals[0].meetingId,approved.meetingId);
    // A leader may request exact future cancellation, not silently delete a scheduled record.
    const cancelPath='/leader/'+primary.id+'/'+approved.meetingId;
    const cancelBasis=check(await schedule(a,cancelPath),200).basis;
    const cancel={...cancelBasis,requestId:randomUUID(),date:dates[1],time:'15:30',cancelReason:'venue-unavailable',confirmed:true};
    check(await schedule(b,'/leader/request',cancel),404);
    check(await schedule(a,'/leader/request',{...cancel,time:'15:31'}),409);
    check(await schedule(a,'/leader/request',{...withAttendance.basis,requestId:randomUUID(),date:dates[1],time:'10:00',cancelReason:'venue-unavailable',confirmed:true}),409);
    const cancellation=check(await schedule(a,'/leader/request',cancel),200).change;
    assert.equal(cancellation.cancelReason,'venue-unavailable');
    assert.equal(check(await api(a,'/'+primary.id+'/'+approved.meetingId),200).meeting.status,'planned');
    const cancelCmd={changeId:cancellation.id,changeVersion:cancellation.version,requestId:randomUUID(),action:'approve',confirmed:true};
    check(await schedule(a,'/manager/decision',cancelCmd),403);
    const cancelled=check(await schedule(owner,'/manager/decision',cancelCmd),200).receipt;
    assert.equal(cancelled.resultMeetingStatus,'cancelled');assert.equal(cancelled.cancelReason,'venue-unavailable');
    assert.deepEqual(check(await schedule(owner,'/manager/receipt/'+cancelCmd.requestId),200).receipt,cancelled);
    const oldMeeting=check(await api(a,'/'+primary.id+'/'+approved.meetingId),200);
    assert.equal(oldMeeting.meeting.status,'cancelled');assert.equal(oldMeeting.meeting.version,newMeeting.meeting.version+1);assert.deepEqual(oldMeeting.history,[]);
    check(await api(a,'/record',{groupId:primary.id,meetingId:approved.meetingId,meetingVersion:oldMeeting.meeting.version,action:'mark',memberId:aMember.id,state:'present',requestId:randomUUID()}),409);
    check(await api(a,'/record',{groupId:primary.id,meetingId:approved.meetingId,meetingVersion:oldMeeting.meeting.version,action:'close',requestId:randomUUID()}),409);
    const replacementMeeting=check(await post('church_group_meeting','Separately scheduled replacement',{groupId:primary.id,date:dates[1],time:'15:30'}),201);
    assert.notEqual(replacementMeeting.id,approved.meetingId);
    assert.equal(check(await api(a,'/'+primary.id+'/'+approved.meetingId),200).meeting.status,'cancelled');

    const candidatesPath='/leader/cancellation-candidates/'+primary.id;
    check(await schedule(b,candidatesPath),404);
    const candidates=check(await schedule(a,candidatesPath),200);
    assert.equal(candidates.candidates.some((r:any)=>r.meetingId===duplicate.id),false);
    assert.equal(candidates.candidates.some((r:any)=>r.meetingId===approved.meetingId),false);
    const first=candidates.candidates.find((r:any)=>r.meetingId===changing.id),second=candidates.candidates.find((r:any)=>r.meetingId===replacementMeeting.id);
    assert.ok(first);assert.ok(second);
    const cancellationBatch={groupId:primary.id,groupVersion:candidates.groupVersion,batchId:randomUUID(),entries:[first,second].map(({meetingId,meetingVersion,date,time}:any)=>({meetingId,meetingVersion,date,time,requestId:randomUUID(),cancelReason:'venue-unavailable',confirmed:true}))};
    check(await schedule(b,'/leader/cancellation-batch',cancellationBatch),404);
    check(await schedule(a,'/leader/cancellation-batch',{...cancellationBatch,entries:[cancellationBatch.entries[0],{...cancellationBatch.entries[1],meetingVersion:cancellationBatch.entries[1].meetingVersion+1}]}),409);
    assert.equal(check(await schedule(a,leaderView),200).requests.filter((r:any)=>r.status==='pending').length,0);
    const batchResults=await Promise.all([schedule(a,'/leader/cancellation-batch',cancellationBatch),schedule(a,'/leader/cancellation-batch',cancellationBatch)]);
    assert.deepEqual(batchResults.map(r=>r.statusCode),[200,200]);
    const savedBatch=check(batchResults[0],200);assert.deepEqual(check(batchResults[1],200),savedBatch);
    assert.equal(savedBatch.changes.length,2);
    check(await schedule(a,'/leader/cancellation-batch',{...cancellationBatch,entries:[cancellationBatch.entries[0],{...cancellationBatch.entries[1],cancelReason:'leader-unavailable'}]}),409);
    for(const entry of savedBatch.changes){
      assert.equal(check(await api(a,'/'+primary.id+'/'+entry.meetingId),200).meeting.status,'planned');
      assert.equal(check(await schedule(owner,'/manager'),200).changes.find((r:any)=>r.id===entry.id).canApprove,true);
    }

    const separateCancellationMeetings=[check(await post('church_group_meeting','Closure fixture one',{groupId:primary.id,date:dates[1],time:'16:40'}),201),check(await post('church_group_meeting','Closure fixture two',{groupId:primary.id,date:dates[1],time:'17:40'}),201)];
    const separateCandidates=check(await schedule(a,candidatesPath),200),selectedCandidates=separateCandidates.candidates.filter((r:any)=>separateCancellationMeetings.some(x=>x.id===r.meetingId));assert.equal(selectedCandidates.length,2);
    const separateBatch={groupId:primary.id,groupVersion:separateCandidates.groupVersion,batchId:randomUUID(),entries:selectedCandidates.map(({meetingId,meetingVersion,date,time}:any)=>({meetingId,meetingVersion,date,time,requestId:randomUUID(),cancelReason:'venue-unavailable',confirmed:true}))};
    const decisionSources=check(await schedule(a,'/leader/cancellation-batch',separateBatch),200).changes;
    const approvalGroup={batchId:randomUUID(),entries:decisionSources.map((r:any)=>({changeId:r.id,changeVersion:r.version,requestId:randomUUID(),action:'approve',confirmed:true})).sort((a:any,b:any)=>a.changeId.localeCompare(b.changeId))};
    check(await schedule(a,'/manager/approval-batch',approvalGroup),403);
    check(await schedule(owner,'/manager/approval-batch',{...approvalGroup,entries:[approvalGroup.entries[0],{...approvalGroup.entries[1],changeVersion:approvalGroup.entries[1].changeVersion+1}]}),409);
    for(const entry of decisionSources)assert.equal(check(await api(a,'/'+primary.id+'/'+entry.meetingId),200).meeting.status,'planned');
    const approvals=await Promise.all([schedule(owner,'/manager/approval-batch',approvalGroup),schedule(owner,'/manager/approval-batch',approvalGroup)]);
    const approvedGroup=check(approvals[0],200);assert.deepEqual(check(approvals[1],200),approvedGroup);assert.equal(approvedGroup.receipts.length,2);
    check(await schedule(owner,'/manager/approval-batch',{...approvalGroup,batchId:randomUUID()}),409);
    for(const entry of decisionSources){const record=check(await api(a,'/'+primary.id+'/'+entry.meetingId),200);assert.equal(record.meeting.status,'cancelled');assert.equal(record.meeting.version,entry.meetingVersion+1);assert.deepEqual(record.history,[]);}
    for(const entry of approvalGroup.entries)assert.deepEqual(check(await schedule(owner,'/manager/receipt/'+entry.requestId),200).receipt,approvedGroup.receipts.find((r:any)=>r.requestId===entry.requestId));

    const path='/'+primary.id+'/'+meeting.id;
    assert.deepEqual(check(await api(a,path),200).members,[{id:aMember.id,name:'Synthetic A Member'}]);
    const keys={groupId:primary.id,meetingId:meeting.id,meetingVersion:meeting.version};
    const attendance={...keys,action:'mark',memberId:aMember.id,state:'present',requestId:randomUUID()};
    check(await api(a,'/record',{...attendance,memberId:bMember.id}),404);
    check(await api(b,'/record',attendance),404);
    const receipt=check(await api(a,'/record',attendance),200);
    assert.deepEqual(check(await api(a,'/record',attendance),200),receipt);
    check(await api(a,'/record',{...attendance,requestId:randomUUID()}),409);
    const saved=check(await api(a,path),200).history[0];
    check(await api(a,'/record',{...keys,action:'close',requestId:randomUUID()}),200);
    const locked=check(await api(a,path),200);
    assert.equal(locked.meeting.status,'closed');
    check(await api(a,'/record',{...attendance,meetingVersion:locked.meeting.version,requestId:randomUUID()}),409);
    const correction={...keys,meetingVersion:locked.meeting.version,action:'correct',memberId:aMember.id,
      state:'absent',previousId:saved.id,reason:'Corrected mistaken roll call',requestId:randomUUID()};
    const race=await Promise.all([api(a,'/record',correction),api(a,'/record',{...correction,requestId:randomUUID()})]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409]);
    const history=check(await api(a,path),200).history;
    assert.deepEqual(history.map((row:{state:string})=>row.state),['present','absent']);
    assert.equal(history[1].previousId,saved.id);
    assert.equal(history[1].reason,'Corrected mistaken roll call');
    // Exact working-sheet close: prior marks unchanged, unobserved adults stay unmarked.
    const third=check(await post('volunteer','Synthetic C Member',{team:'Fixture',roleNotes:''}),201);
    const fourth=check(await post('volunteer','Synthetic D Member',{team:'Fixture',roleNotes:''}),201);
    const cMember=check(await enroll(primary.id,third.id),201);
    const dMember=check(await enroll(primary.id,fourth.id),201);
    const checkpoint={groupId:primary.id,meetingId:replacementMeeting.id,meetingVersion:replacementMeeting.version,requestId:randomUUID(),confirmed:true,
      entries:[{memberId:aMember.id,previousId:null,state:'present'},{memberId:cMember.id,previousId:null,state:'absent'}]};
    check(await api(b,'/save-roll-call',checkpoint),404);
    check(await api(a,'/save-roll-call',{...checkpoint,entries:[checkpoint.entries[0],{...checkpoint.entries[1],memberId:bMember.id}]}),409);
    check(await api(a,'/save-roll-call',{...checkpoint,entries:[checkpoint.entries[0],{...checkpoint.entries[1],state:'unmarked'}]}),409);
    const checkpointSaved=check(await api(a,'/save-roll-call',checkpoint),200);
    assert.deepEqual([checkpointSaved.present,checkpointSaved.absent,checkpointSaved.unmarked,checkpointSaved.resultVersion],[1,1,0,replacementMeeting.version]);
    assert.deepEqual(check(await api(a,'/save-roll-call',checkpoint),200),checkpointSaved);
    check(await api(a,'/save-roll-call',{...checkpoint,requestId:randomUUID()}),409);
    const checkpointView=check(await api(a,'/'+primary.id+'/'+replacementMeeting.id),200);
    assert.equal(checkpointView.meeting.status,'planned');assert.equal(checkpointView.history.length,2);
    assert.ok(!checkpointView.history.some((r:any)=>r.memberId===dMember.id));
    const rollPath='/'+primary.id+'/'+duplicate.id;
    const oldMark=check(await api(a,rollPath),200).history[0];
    const roll={groupId:primary.id,meetingId:duplicate.id,meetingVersion:duplicate.version,requestId:randomUUID(),confirmed:true,
      entries:[{memberId:aMember.id,previousId:oldMark.id,state:'present'},{memberId:cMember.id,previousId:null,state:'absent'},
        {memberId:dMember.id,previousId:null,state:'unmarked'}]};
    check(await api(b,'/close-roll-call',roll),404);
    check(await api(a,'/close-roll-call',{...roll,entries:roll.entries.slice(0,2)}),409);
    check(await api(a,'/close-roll-call',{...roll,entries:[{...roll.entries[0],state:'absent'},...roll.entries.slice(1)]}),409);
    assert.equal(check(await api(a,rollPath),200).meeting.status,'planned');
    const close=check(await api(a,'/close-roll-call',roll),200);
    assert.deepEqual([close.present,close.absent,close.unmarked,close.resultVersion],[1,1,1,duplicate.version+1]);
    assert.deepEqual(check(await api(a,'/close-roll-call',roll),200),close);
    check(await api(a,'/close-roll-call',{...roll,requestId:randomUUID()}),409);
    const finalRoll=check(await api(a,rollPath),200);
    assert.equal(finalRoll.meeting.status,'closed');
    assert.equal(finalRoll.history.length,2);
    assert.ok(finalRoll.history.some((r:any)=>r.id===oldMark.id));
    assert.ok(finalRoll.history.some((r:any)=>r.memberId===cMember.id&&r.state==='absent'));
    assert.ok(!finalRoll.history.some((r:any)=>r.memberId===dMember.id));
    assert.deepEqual(finalRoll.lateObservationEligibleIds,[dMember.id]);
    const late={groupId:primary.id,meetingId:duplicate.id,meetingVersion:finalRoll.meeting.version,requestId:randomUUID(),action:'late-mark',memberId:dMember.id,state:'present',reason:'observed-outcome-omitted',confirmed:true};
    check(await api(b,'/record',late),404);
    check(await api(a,'/record',{...late,memberId:aMember.id}),409);
    check(await api(a,'/record',{...late,meetingVersion:duplicate.version}),409);
    // An adult enrolled only after close cannot receive retrospective attendance.
    const newAdult=check(await post('volunteer','Synthetic later enrollee',{team:'Fixture',roleNotes:''}),201);
    const newMember=check(await enroll(primary.id,newAdult.id),201);
    check(await api(a,'/record',{...late,memberId:newMember.id,requestId:randomUUID()}),409);
    const lateRace=await Promise.all([api(a,'/record',late),api(a,'/record',{...late,requestId:randomUUID()})]);
    assert.deepEqual(lateRace.map(r=>r.statusCode).sort(),[200,409]);
    const final=check(await api(a,rollPath),200);
    assert.equal(final.meeting.status,'closed');assert.deepEqual(final.lateObservationEligibleIds,[]);
    const observation=final.history.find((r:any)=>r.memberId===dMember.id);
    assert.equal(observation.state,'present');assert.equal(observation.lateObservation,true);
    assert.equal(observation.previousId,null);assert.equal(observation.reason,'observed-outcome-omitted');
    assert.deepEqual(check(await api(a,'/close-roll-call',roll),200),close); // immutable original totals.
    check(await patch(newMember,'removed'),200);

    check(await patch(cMember,'removed'),200);
    check(await patch(dMember,'removed'),200);
    check(await patch(aMember,'removed'),200);
    const reduced=check(await api(a,path),200);
    assert.deepEqual(reduced.members,[]);
    assert.deepEqual(reduced.history,[]);
    const seriesDate=new Date(Date.now()+60*86400000).toISOString().slice(0,10);
    const seriesPlan={groupId:primary.id,groupVersion:primary.version,title:'Weekly adult meeting',startDate:seriesDate,time:'16:00',count:4,interval:1};
    check(await schedule(a,'/manager/series/review',seriesPlan),403);
    const seriesReview=check(await schedule(owner,'/manager/series/review',seriesPlan),200);
    const occurrenceDates=seriesReview.occurrences.map((o:any)=>o.date);
    assert.equal(occurrenceDates.length,4);assert.ok(seriesReview.occurrences.every((o:any)=>o.issue===null));
    check(await post('church_group_meeting','New conflicting meeting',{groupId:primary.id,date:occurrenceDates[1],time:seriesPlan.time}),201);
    const selected={...seriesPlan,requestId:randomUUID(),dates:occurrenceDates.slice(0,3),confirmed:true};
    check(await schedule(owner,'/manager/series/confirm',selected),409);
    const secondReview=check(await schedule(owner,'/manager/series/review',seriesPlan),200);
    assert.ok(secondReview.occurrences[1].issue);
    const commandSeries={...selected,dates:[occurrenceDates[0],occurrenceDates[2]]};
    const savedSeries=check(await schedule(owner,'/manager/series/confirm',commandSeries),200);
    assert.deepEqual(savedSeries.meetings.map((m:any)=>m.date),commandSeries.dates);
    assert.deepEqual(check(await schedule(owner,'/manager/series/confirm',commandSeries),200),savedSeries);
    const legacySeries=await db.execute(sql`UPDATE module_workflow_items SET data=(data-'meetingsJson')||jsonb_build_object('meetings',(data->>'meetingsJson')::jsonb)
      WHERE tenant_id=${owner.currentTenantId} AND module_slug=${slug} AND item_type='industry_v1:church_group_meeting_series_receipt'
        AND data->>'requestId'=${commandSeries.requestId} AND jsonb_typeof(data->'meetingsJson')='string' RETURNING id`);
    assert.equal(legacySeries.rows.length,1);
    assert.deepEqual(check(await schedule(owner,'/manager/series/confirm',commandSeries),200),savedSeries);
    check(await schedule(owner,'/manager/series/confirm',{...commandSeries,dates:[occurrenceDates[2],occurrenceDates[3]]}),409);
    check(await schedule(owner,'/manager/series/confirm',{...commandSeries,requestId:randomUUID()}),409);
    for(const saved of savedSeries.meetings){const read=check(await api(a,'/'+primary.id+'/'+saved.id),200);assert.equal(read.meeting.date,saved.date);assert.equal(read.meeting.status,'planned');}
    const leaderSeriesPlan={groupId:primary.id,groupVersion:primary.version,startDate:seriesDate,time:'17:00',count:4,interval:1};
    const leaderSeriesPath='/new-meeting/leader/series';
    check(await schedule(b,leaderSeriesPath+'/review',leaderSeriesPlan),404);
    check(await schedule(outsider,leaderSeriesPath+'/review',leaderSeriesPlan),404);
    const leaderPreview=check(await schedule(a,leaderSeriesPath+'/review',leaderSeriesPlan),200);
    const leaderDates=leaderPreview.occurrences.map((o:any)=>o.date);
    assert.ok(leaderPreview.occurrences.every((o:any)=>o.issue===null));
    check(await post('church_group_meeting','Conflict after preview',{groupId:primary.id,date:leaderDates[1],time:leaderSeriesPlan.time}),201);
    const leaderCommand={...leaderSeriesPlan,dates:leaderDates.slice(0,3),confirmed:true,requestId:randomUUID()};
    check(await schedule(a,leaderSeriesPath+'/confirm',leaderCommand),409);
    const exactCommand={...leaderCommand,dates:[leaderDates[0],leaderDates[2]]};
    const proposals=check(await schedule(a,leaderSeriesPath+'/confirm',exactCommand),200);
    assert.deepEqual(proposals.proposals.map((p:any)=>p.date),exactCommand.dates);
    assert.deepEqual(check(await schedule(a,leaderSeriesPath+'/confirm',exactCommand),200),proposals);
    check(await schedule(a,leaderSeriesPath+'/confirm',{...exactCommand,requestId:randomUUID()}),409);
    check(await schedule(a,leaderSeriesPath+'/confirm',{...exactCommand,dates:[leaderDates[0],leaderDates[3]]}),409);
    const leaderSeriesQueue=check(await schedule(owner,'/new-meeting/manager'),200).proposals;
    const reviewed=leaderSeriesQueue.find((r:any)=>r.id===proposals.proposals[0].id);
    const otherSeriesProposal=leaderSeriesQueue.find((r:any)=>r.id===proposals.proposals[1].id);
    assert.equal(reviewed.status,'pending');assert.equal(otherSeriesProposal.status,'pending');
    assert.equal(reviewed.meetingId,null);assert.equal(otherSeriesProposal.meetingId,null);
    const approval=check(await schedule(owner,'/new-meeting/manager/decision',{proposalId:reviewed.id,proposalVersion:reviewed.version,requestId:randomUUID(),action:'approve',confirmed:true}),200).proposal;
    assert.equal(approval.status,'approved');
    assert.equal(check(await api(a,'/'+primary.id+'/'+approval.meetingId),200).meeting.status,'planned');
    assert.ok(check(await schedule(owner,'/new-meeting/manager'),200).proposals.some((r:any)=>r.id===otherSeriesProposal.id&&r.status==='pending'));
    assert.deepEqual(check(await schedule(a,leaderSeriesPath+'/confirm',exactCommand),200),proposals);
    check(await patch(primary,'retired'),200);
    check(await api(a,path),404);
    const groupBatch=check(await group(b,'Reviewed roster batch fixture'),201);
    const plan={groupId:groupBatch.id,groupVersion:groupBatch.version,people:[{volunteerId:person.id,version:person.version},{volunteerId:alternate.id,version:alternate.version}],adultRosterReviewed:true};
    const batchPath='/coordinator/roster-batch';
    check(await api(a,batchPath+'/review',plan),403);check(await api(outsider,batchPath+'/review',plan),403);
    const preview=check(await api(owner,batchPath+'/review',plan),200);
    assert.equal(preview.facts.currentMembers,0);assert.equal(preview.facts.people.length,2);assert.doesNotMatch(JSON.stringify(preview),/Private roster note|Private other note/);
    const batch={plan,digest:preview.digest,requestId:randomUUID(),confirmed:true};
    check(await api(owner,batchPath+'/confirm',{...batch,digest:'0'.repeat(64)}),409);
    const races=await Promise.all([api(owner,batchPath+'/confirm',batch),api(owner,batchPath+'/confirm',batch)]);
    const firstBatch=check(races[0],200);assert.deepEqual(check(races[1],200),firstBatch);
    assert.equal(firstBatch.assignments.length,2);assert.equal(new Set(firstBatch.assignments.map((r:any)=>r.id)).size,2);
    check(await api(owner,batchPath+'/confirm',{...batch,requestId:randomUUID()}),409);
    check(await api(owner,batchPath+'/confirm',{...batch,digest:'1'.repeat(64)}),409);
    check(await api(a,'/'+groupBatch.id),404);
    const named=check(await api(b,'/'+groupBatch.id),200);
    assert.deepEqual(named.members.map((r:any)=>r.name).sort(),[person.title,alternate.title].sort());
    const batchMeeting=check(await meet(groupBatch.id),201);
    check(await api(b,'/record',{groupId:groupBatch.id,meetingId:batchMeeting.id,meetingVersion:batchMeeting.version,action:'mark',memberId:firstBatch.assignments[0].id,state:'present',requestId:randomUUID()}),200);
    const historyRows=await db.execute(sql`SELECT id,data FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='industry_v1:church_group_attendance' AND data->>'meetingId'=${batchMeeting.id}`);
    assert.equal(historyRows.rows.length,1);
    const endPath='/coordinator/roster-end',endPlan={groupId:groupBatch.id,groupVersion:groupBatch.version,members:firstBatch.assignments.map((r:any)=>({memberId:r.id,version:r.version})),reason:'assignment-ended',confirmedAdultRoster:true};
    check(await api(a,endPath+'/review',endPlan),403);check(await api(outsider,endPath+'/review',endPlan),403);
    const endReview=check(await api(owner,endPath+'/review',endPlan),200);assert.equal(endReview.facts.remainingMembers,0);
    const endCommand={plan:endPlan,digest:endReview.digest,requestId:randomUUID(),confirmed:true};
    check(await api(owner,endPath+'/confirm',{...endCommand,digest:'0'.repeat(64)}),409);
    const endRace=await Promise.all([api(owner,endPath+'/confirm',endCommand),api(owner,endPath+'/confirm',endCommand)]);
    const ended=check(endRace[0],200);assert.deepEqual(check(endRace[1],200),ended);assert.equal(ended.ended.length,2);
    assert.deepEqual(check(await api(b,'/'+groupBatch.id),200).members,[]);
    check(await api(owner,endPath+'/confirm',{...endCommand,requestId:randomUUID()}),409);
    const afterHistory=await db.execute(sql`SELECT id,data FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='industry_v1:church_group_attendance' AND data->>'meetingId'=${batchMeeting.id}`);
    assert.deepEqual(afterHistory.rows,historyRows.rows);

  } finally {
    await app.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
