import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact approved adult membership can be released only by its active named leader without rewriting closed history',async()=>{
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
    await registerIndustryOperationsRoutes(app);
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
    const groupsPath=base+'/small-groups';
    const groupsApi=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',
      url:groupsPath+path,headers:headers(user),...(payload?{payload}:{})});
    const load=(who=leader)=>groupsApi(who,'/'+open.id+'/roster-release');
    const older=check(await post('church_small_group_member','Legacy member',{groupId:open.id,volunteerId:candidate.id}),201);
    const source=await load();
    assert.equal(source.headers['cache-control'],'no-store');
    const options=check(source,200);
    assert.equal(options.eligible.length,1);
    const exactMember=options.eligible[0];
    assert.equal(exactMember.approvedRequestId,own.id);
    assert.equal(exactMember.approvedRequestVersion,own.version);
    check(await load(other),404);
    check(await load(outsider),404);
    check(await load(owner),404);
    const meetingA=check(await post('church_group_meeting','Historical group meeting',{groupId:open.id,date:'2027-12-05',time:'09:00'}),201);
    const meetingB=check(await post('church_group_meeting','Following group meeting',{groupId:open.id,date:'2027-12-12',time:'09:00'}),201);
    const args={groupId:open.id,meetingId:meetingA.id,meetingVersion:meetingA.version,requestId:randomUUID()};
    check(await groupsApi(leader,'/record',{...args,action:'mark',memberId:exactMember.id,state:'present'}),200);
    check(await groupsApi(leader,'/record',{...args,requestId:randomUUID(),action:'close'}),200);
    const before=check(await groupsApi(leader,'/'+open.id+'/'+meetingA.id),200);
    assert.equal(before.history[0].state,'present');
    const releaseCmd={groupId:open.id,groupVersion:options.groupVersion,memberId:exactMember.id,memberVersion:exactMember.version,
      approvedRequestId:exactMember.approvedRequestId,approvedRequestVersion:exactMember.approvedRequestVersion,
      reason:'member-request',confirmed:true,requestId:randomUUID()};
    const release=(payload=releaseCmd,user=leader)=>groupsApi(user,'/roster-release',payload);
    check(await release(releaseCmd,other),404);
    check(await release(releaseCmd,outsider),404);
    check(await release({...releaseCmd,memberId:older.id,memberVersion:older.version}),409);
    check(await release({...releaseCmd,groupVersion:options.groupVersion-1}),409);
    check(await release({...releaseCmd,approvedRequestVersion:releaseCmd.approvedRequestVersion+1}),409);
    const attempts=await Promise.all([release(),release()]);
    assert.deepEqual(attempts.map(row=>row.statusCode).sort(),[200,201]);
    assert.deepEqual(attempts[0].json().receipt,attempts[1].json().receipt);
    const releaseReceipt=attempts[0].json().receipt;
    const {memberId,memberVersion,confirmed,...expectedBasis}=releaseCmd;
    assert.deepEqual(releaseReceipt.basis,expectedBasis);
    assert.equal(releaseReceipt.memberId,memberId);
    assert.equal(releaseReceipt.formerMembershipVersion,memberVersion);
    assert.equal(releaseReceipt.releasedMembershipVersion,memberVersion+1);
    assert.equal(confirmed,true);
    assert.ok(Number.isFinite(Date.parse(releaseReceipt.releasedAt)));
    check(await release({...releaseCmd,requestId:randomUUID()}),409);
    const upcoming=check(await groupsApi(leader,'/'+open.id+'/'+meetingB.id),200);
    assert.equal(upcoming.members.some((row:{id:string})=>row.id===exactMember.id),false);
    assert.deepEqual(upcoming.releasedHistory,[]);
    check(await groupsApi(leader,'/record',{...args,meetingId:meetingB.id,meetingVersion:meetingB.version,
      requestId:randomUUID(),action:'mark',memberId:exactMember.id,state:'present'}),404);
    const old=await groupsApi(leader,'/'+open.id+'/'+meetingA.id);
    const archived=check(old,200);
    assert.deepEqual(archived.history,[]);
    assert.equal(archived.releasedHistory[0].id,before.history[0].id);
    assert.equal(archived.releasedHistory[0].state,'present');
    assert.equal(archived.releasedHistory[0].reason,undefined);
    assert.doesNotMatch(old.body,/Alternate verified adult|Private alternate evidence/);
    assert.deepEqual(check(await api(applicant),200).requests[0],own);
    const reapplication=check(await apply(finalGroup),200);
    assert.equal(reapplication.status,'pending');
    const retained=check(await list(),200).records.find((row:{id:string})=>row.id===exactMember.id);
    assert.equal(retained.status,'removed');
    assert.equal(retained.data.volunteerId,alternate.id);
    const secondApproval=check(await api(leader,'/action',{...approved,requestId:reapplication.requestId,
      expectedVersion:reapplication.version}),200);
    const minePath='/self-roster-release',target=minePath+'/'+reapplication.requestId;
    check(await groupsApi(other,target),404);
    check(await groupsApi(outsider,target),404);
    const selfView=await groupsApi(applicant,target);
    assert.equal(selfView.headers['cache-control'],'no-store');
    const basis=check(selfView,200).basis;
    assert.equal(basis.approvedRequestId,reapplication.requestId);
    assert.equal(basis.approvedRequestVersion,secondApproval.version);
    assert.notEqual(basis.memberId,exactMember.id);
    assert.deepEqual(Object.keys(basis).sort(),['approvedRequestId','approvedRequestVersion','groupId','groupVersion','memberId','memberVersion']);
    const ownRelease={...basis,confirmed:true,reason:'member-request',requestId:randomUUID()};
    check(await groupsApi(other,minePath,ownRelease),404);
    check(await groupsApi(applicant,minePath,{...ownRelease,memberId:older.id,memberVersion:older.version}),404);
    check(await groupsApi(applicant,minePath,{...ownRelease,memberVersion:ownRelease.memberVersion+1}),409);
    check(await link('revoke',alternate.id),200);
    check(await groupsApi(applicant,target),404);
    check(await groupsApi(applicant,minePath,ownRelease),404);
    check(await link('link',alternate.id),200);
    const voluntary=await Promise.all([groupsApi(applicant,minePath,ownRelease),groupsApi(applicant,minePath,ownRelease)]);
    assert.deepEqual(voluntary.map(row=>row.statusCode).sort(),[200,201]);
    const receipt=voluntary[0].json().receipt;
    assert.deepEqual(voluntary[1].json().receipt,receipt);
    assert.deepEqual(check(await groupsApi(applicant,target),200),{receipt});
    const later=check(await groupsApi(leader,'/'+open.id+'/'+meetingB.id),200);
    assert.equal(later.members.some((row:{id:string})=>row.id===basis.memberId),false);
    assert.equal(check(await api(applicant),200).requests.find((row:{id:string})=>row.id===reapplication.requestId).status,'approved');
    const history=check(await groupsApi(leader,'/'+open.id+'/'+meetingA.id),200);
    assert.deepEqual(history.releasedHistory,archived.releasedHistory);
    check(await list(applicant),403);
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
