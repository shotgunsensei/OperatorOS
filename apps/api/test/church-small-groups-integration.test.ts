import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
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
    check(await patch(aMember,'removed'),200);
    const reduced=check(await api(a,path),200);
    assert.deepEqual(reduced.members,[]);
    assert.deepEqual(reduced.history,[]);
    check(await patch(primary,'retired'),200);
    check(await api(a,path),404);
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
