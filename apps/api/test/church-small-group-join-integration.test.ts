import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Adult join is private and binds exact leader decision to manager-verified roster link and group version',async()=>{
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
    const second=check(await apply(finalGroup,true,other),200);
    const withdrawn=check(await api(other,'/action',{requestId:second.requestId,expectedVersion:second.version,action:'withdraw'}),200);
    assert.equal(withdrawn.status,'withdrawn');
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
