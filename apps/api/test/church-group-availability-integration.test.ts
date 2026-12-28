import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Default-off exact adult planned meeting release and personal availability intent preserve scoped attendance separation',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-small-group-join-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),leader=await actor(),applicant=await actor(),other=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([leader,applicant,other].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    const {registerChurchGroupAvailability}=await import('../src/routes/church-group-availability-routes.js');
    const disabled=(await import('fastify')).default();
    registerChurchGroupAvailability(disabled,{});
    assert.equal((await disabled.inject({method:'GET',url:base+'/small-group-availability/member/'+randomUUID()})).statusCode,404);
    await disabled.close();
    const previous=process.env.OPERATOROS_CHURCH_GROUP_AVAILABILITY_PILOT_ENABLED;
    process.env.OPERATOROS_CHURCH_GROUP_AVAILABILITY_PILOT_ENABLED='1';
    try{await registerIndustryOperationsRoutes(app);}finally{if(previous===undefined)delete process.env.OPERATOROS_CHURCH_GROUP_AVAILABILITY_PILOT_ENABLED;else process.env.OPERATOROS_CHURCH_GROUP_AVAILABILITY_PILOT_ENABLED=previous;}
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/small-group-joins';
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const group=(title:string,open=false)=>post('church_small_group',title,{leaderUserId:leader.id,...(open?{joinRequests:'on'}:{})});
    const closed=check(await group('Private group'),201),open=check(await group('Opt-in adult group',true),201);
    const candidate=check(await post('volunteer','Verified adult roster',{team:'Fixture',roleNotes:'Private roster evidence'}),201);
    const alternate=check(await post('volunteer','Alternate verified adult',{team:'Fixture',roleNotes:'Private alternate evidence'}),201);
    const apply=(row:{id:string;version:number},adultAttested=true,user=applicant)=>
      api(user,'/apply',{groupId:row.id,groupVersion:row.version,adultAttested});
    check(await apply(closed),404);
    check(await apply(open,false),400);
    check(await apply(open,true,outsider),404);
    check(await list(applicant),403);
    assert.deepEqual(check(await api(applicant),200).groups,[{id:open.id,title:'Opt-in adult group',version:open.version}]);
    const saved=check(await apply(open),200);
    assert.deepEqual(check(await apply(open),200),saved);
    assert.equal(saved.status,'pending');
    assert.deepEqual(check(await api(other),200).requests,[]);
    check(await api(other,'/'+open.id+'/leader'),404);
    check(await api(applicant,'/'+open.id+'/leader'),404);
    const leaderQueue=check(await api(leader,'/'+open.id+'/leader'),200).requests;
    assert.deepEqual(leaderQueue,[{id:saved.requestId,version:saved.version,accountId:applicant.id,rosterName:null,rosterId:null,
      groupVersion:open.version,canApprove:false}]);
    const decision={requestId:saved.requestId,expectedVersion:saved.version,action:'approve',expectedRosterId:candidate.id,expectedGroupVersion:open.version};
    check(await api(applicant,'/action',decision),404);
    check(await api(leader,'/action',decision),409);
    const link=(action:string,volunteerId:string)=>app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),
      payload:{action,volunteerId,userId:applicant.id}});
    check(await link('link',candidate.id),200);
    assert.equal(check(await api(leader,'/'+open.id+'/leader'),200).requests[0].rosterId,candidate.id);
    check(await link('revoke',candidate.id),200);
    check(await link('link',alternate.id),200);
    check(await api(leader,'/action',decision),409);
    const reopen=check(await patch(open,'active',owner,{joinRequests:'off'}),200);
    const finalGroup=check(await patch(reopen,'active',owner,{joinRequests:'on'}),200);
    const replacement={...decision,expectedRosterId:alternate.id};
    check(await api(leader,'/action',replacement),409);
    const approved={...replacement,expectedGroupVersion:finalGroup.version};
    const exact=await Promise.all([api(leader,'/action',approved),api(leader,'/action',approved)]);
    assert.deepEqual(check(exact[0],200),check(exact[1],200));
    check(await api(leader,'/action',{requestId:saved.requestId,expectedVersion:saved.version,action:'decline'}),409);
    const managerRecords=check(await list(),200).records as Array<{kind:string;data:Record<string,unknown>}>;
    assert.equal(managerRecords.filter(row=>row.kind==='church_small_group_member'&&row.data.groupId===open.id).length,1);
    assert.equal(managerRecords.find(row=>row.kind==='church_small_group_member'&&row.data.groupId===open.id)?.data.volunteerId,alternate.id);
    assert.equal(managerRecords.some(row=>row.kind==='church_small_group_join'),false);
    const own=check(await api(applicant),200).requests[0];
    assert.equal(own.status,'approved');
    assert.deepEqual(Object.keys(own).sort(),['groupId','id','status','title','version']);
    check(await list(applicant),403);
    check(await app.inject({method:'GET',url:base+'/small-groups/'+open.id,headers:headers(applicant)}),404);
    const p=base+'/small-group-availability';
    const availability=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',url:p+path,headers:headers(user),...(payload?{payload}:{})});
    const meetingDay=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
    const m=check(await post('church_group_meeting','Private leadership meeting title',{groupId:open.id,date:meetingDay,time:'09:00'}),201);
    const otherMeeting=check(await post('church_group_meeting','Unreleased internal title',{groupId:open.id,date:meetingDay,time:'10:00'}),201);
    const leaderPath='/leader/'+open.id+'/'+m.id,memberPath='/member/'+own.id;
    check(await availability(applicant,memberPath),404);check(await availability(applicant,leaderPath),404);
    check(await availability(other,memberPath),404);check(await availability(outsider,memberPath),404);
    const accessLeader='/access?'+new URLSearchParams({role:'leader',groupId:open.id,meetingId:m.id});
    const accessMember='/access?'+new URLSearchParams({role:'member',groupId:open.id,approvalId:own.id});
    assert.equal(check(await availability(leader,accessLeader),200).actorId,leader.id);
    assert.equal(check(await availability(applicant,accessMember),200).actorId,applicant.id);
    check(await availability(other,accessLeader),404);check(await availability(other,accessMember),404);check(await availability(outsider,accessMember),404);
    const current=check(await availability(leader,leaderPath),200);assert.equal(current.actorId,leader.id);
    assert.equal(current.members.length,1);assert.equal(current.members[0].approvalId,own.id);assert.equal(current.recordedDate,meetingDay);
    const eligible=current.members[0],release={groupId:open.id,groupVersion:finalGroup.version,meetingId:m.id,meetingVersion:m.version,
      approvalId:eligible.approvalId,approvalVersion:eligible.approvalVersion,memberId:eligible.memberId,memberVersion:eligible.memberVersion,
      requestId:randomUUID(),deadline:new Date(Date.now()+3600000).toISOString(),confirmed:true};
    check(await availability(other,'/release',release),404);
    check(await availability(owner,'/release',release),404);
    check(await availability(leader,'/release',{...release,memberVersion:eligible.memberVersion+1}),409);
    check(await availability(leader,'/release',{...release,deadline:new Date(Date.now()+9*86400000).toISOString()}),409);
    const issued=check(await availability(leader,'/release',release),201).receipt;
    assert.deepEqual(check(await availability(leader,'/leader-receipt/'+release.requestId),200).receipt,issued);
    assert.deepEqual(check(await availability(leader,'/release',release),200).receipt,issued);
    check(await availability(leader,'/release',{...release,requestId:randomUUID()}),409);
    check(await availability(other,'/leader-receipt/'+release.requestId),404);
    const ownView=await availability(applicant,memberPath);
    assert.equal(ownView.headers['cache-control'],'private, no-store');
    const view=check(ownView,200);
    assert.equal(view.activeMembership,true);assert.equal(view.groupTitle,finalGroup.title);
    assert.equal(view.meetings.length,1);assert.equal(view.meetings[0].meetingId,m.id);
    assert.equal(view.meetings[0].recordedDate,meetingDay);assert.equal(view.meetings[0].recordedTime,'09:00');
    assert.doesNotMatch(ownView.body,/Private leadership meeting title|Unreleased internal title|Alternate verified adult|Private alternate evidence|leaderId|memberUserId|location|rosterName/);
    check(await availability(other,memberPath),404);check(await list(applicant),403);
    const intent={grantId:issued.id,grantVersion:issued.version,requestId:randomUUID(),intent:'plan-to-attend',confirmed:true};
    check(await availability(leader,'/intent',intent),404);check(await availability(other,'/intent',intent),404);
    const race=await Promise.all([availability(applicant,'/intent',intent),availability(applicant,'/intent',intent)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=race[0].json().receipt;assert.deepEqual(race[1].json().receipt,receipt);
    assert.deepEqual(check(await availability(applicant,memberPath),200).meetings[0].intent,receipt);
    check(await availability(applicant,'/intent',{...intent,requestId:randomUUID(),intent:'cannot-attend'}),409);
    assert.deepEqual(check(await availability(leader,leaderPath),200).members[0].release.intent,receipt);
    const groupsPath=base+'/small-groups';
    const groupsApi=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',url:groupsPath+path,headers:headers(user),...(payload?{payload}:{})});
    assert.deepEqual(check(await groupsApi(leader,'/'+open.id+'/'+m.id),200).history,[]);
    const revoke={grantId:issued.id,grantVersion:issued.version,requestId:randomUUID(),confirmed:true};
    check(await availability(applicant,'/revoke',revoke),404);
    const revoked=check(await availability(leader,'/revoke',revoke),200).receipt;
    assert.deepEqual(check(await availability(leader,'/leader-receipt/'+revoke.requestId),200).receipt,revoked);
    check(await availability(applicant,memberPath),404);check(await availability(applicant,'/intent',intent),404);
    // A re-release must be deliberate; old personal intent remains but is not displayed by the new grant.
    const fresh=check(await availability(leader,'/release',{...release,requestId:randomUUID()}),201).receipt;
    assert.equal(check(await availability(applicant,memberPath),200).meetings[0].intent,null);
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,applicant.id)));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:applicant.id,role:'member'});
    check(await availability(applicant,memberPath),404);
    assert.equal(check(await availability(leader,leaderPath),200).members[0].release.current,false);
    const rejoinRevoke={grantId:fresh.id,grantVersion:fresh.version,requestId:randomUUID(),confirmed:true};
    check(await availability(leader,'/revoke',rejoinRevoke),200);
    const expired=check(await availability(leader,'/release',{...release,requestId:randomUUID()}),201).receipt;
    // Disposable DB only: model passage beyond the explicit expiry without waiting.
    const [stored]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,expired.id));
    await db.update(moduleWorkflowItems).set({data:{...stored.data,deadline:new Date(Date.now()-1000).toISOString()}}).where(eq(moduleWorkflowItems.id,expired.id));
    check(await availability(applicant,memberPath),404);
    check(await availability(applicant,'/intent',{...intent,grantId:expired.id,requestId:randomUUID()}),404);
    const second=check(await availability(leader,'/release',{...release,meetingId:otherMeeting.id,meetingVersion:otherMeeting.version,requestId:randomUUID()}),201).receipt;
    check(await groupsApi(leader,'/record',{groupId:open.id,meetingId:otherMeeting.id,meetingVersion:otherMeeting.version,requestId:randomUUID(),action:'close'}),200);
    check(await availability(applicant,memberPath),404);
    check(await availability(applicant,'/intent',{...intent,grantId:second.id,requestId:randomUUID()}),404);
    const generic=check(await list(),200).records;assert.equal(generic.some((row:any)=>row.id===receipt.id||row.id===issued.id),false);
    assert.deepEqual(check(await groupsApi(leader,'/'+open.id+'/'+m.id),200).history,[]);
  }finally{
    await app.close();
    const ids=actors.map(a=>a.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
    for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
  }
});