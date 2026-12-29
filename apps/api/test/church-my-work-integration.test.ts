import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {eq,and,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUserModuleAccess,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('My Church work reads only exact adult lane counts without granting workspace or leaking other records',async()=>{
 await ensureSchemaReady();process.env.SESSION_SECRET||='church-my-work-disposable-only';
 const {signToken}=await import('../src/lib/auth.js'),{registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
 const app=(await import('fastify')).default(),actors:Actor[]=[];
 const actor=async()=>{const a=await createTestUser();actors.push(a);return a;};
 let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
 try{
  const manager=await actor(),adult=await actor(),other=await actor(),worker=await actor(),foreign=await actor();
  const tenant=manager.currentTenantId,mod=fixture=await createTestModule(slug);
  await db.insert(tenantUsers).values([adult,other,worker].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const})));
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register((await import('@fastify/cookie')).default);await registerIndustryOperationsRoutes(app);await app.ready();
  const call=(user:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:object,session:'platform'|'module'='platform')=>app.inject({method,url:base+path,headers:{
   authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:session,...(session==='module'?{moduleId:'techdeck',tenantId:tenant}:{})}),
   'x-tenant-id':user.id===foreign.id?foreign.currentTenantId:tenant},...(payload?{payload}:{})});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const create=async(kind:string,title:string,data:object)=>check(await call(manager,'POST','',{kind,title,data}),201);
  const patch=async(r:{id:string;version:number},status:string,data?:object)=>check(await call(manager,'PATCH','/'+r.id,{status,expectedVersion:r.version,...(data?{data}:{})}),200);
  const work=async(user:Actor)=>{const r=await call(user,'GET','/my-work');assert.equal(r.headers['cache-control'],'private, no-store');return check(r,200);};
  const date='2027-12-05';
  const first=await create('service','Private service title',{date,time:'09:00',location:'Private hall',handoff:'Private leader notes'});
  const roster=await create('volunteer','Private adult A',{team:'Audio',roleNotes:'Private roster note'});
  const another=await create('volunteer','Private adult B',{team:'Audio',roleNotes:'Other private roster'});
  const slot=await create('coverage','Private role',{serviceId:first.id,volunteerId:'',assignment:'',handoff:''});
  const assigned=await patch(slot,'assigned',{volunteerId:roster.id,assignment:roster.title});
  const link=(target:Actor,volunteerId:string,action='link')=>call(manager,'POST','/volunteer-self/link',{action,userId:target.id,volunteerId});
  check(await link(adult,roster.id),200);check(await link(other,another.id),200);
  const group=await create('church_small_group','Private lead group',{leaderUserId:adult.id});
  const foreignGroup=await create('church_small_group','Other lead group',{leaderUserId:other.id});
  await create('church_group_meeting','Private meeting',{groupId:group.id,date,time:'10:00'});
  await create('church_group_meeting','Other meeting',{groupId:foreignGroup.id,date,time:'10:00'});
  const previous=await create('service','Private previous service',{date,time:'11:00',location:'Private hall',handoff:'Private archive'});
  await patch(previous,'completed');
  const follow=await create('church_service_followup','Private follow-up',{serviceId:previous.id,team:'Audio',ownerUserId:adult.id,due:date,task:'Private operational task'});
  await create('church_service_followup','Other private follow-up',{serviceId:previous.id,team:'Audio',ownerUserId:other.id,due:date,task:'Other operational task'});
  await create('church_newcomer_intake','Newcomer internal intake',{reference:'VC-MYWORKA',alias:'Private visitor',visitDate:date,due:date,ownerUserId:adult.id,contact:'opted-out'});
  await create('church_newcomer_intake','Newcomer internal intake',{reference:'VC-MYWORKB',alias:'Other visitor',visitDate:date,due:date,ownerUserId:other.id,contact:'not-recorded'});
  const blocker=await create('service_blocker','Private blocker',{serviceId:first.id,owner:'Audio',due:date,detail:'Private equipment detail',decision:''});
  const selected=check(await call(manager,'POST','/blocker-work/owner-lookup',{email:worker.email}),200);
  const command={serviceId:first.id,serviceVersion:first.version,blockerVersion:blocker.version,action:'assign',requestId:randomUUID(),confirmed:true,ownerUserId:worker.id,ownerMembershipId:selected.membershipId};
  const task=check(await call(manager,'POST','/blocker-work/'+blocker.id,command),201).receipt;
  const a=await work(adult);
  assert.equal(a.workspaceAccess,'none');
  assert.deepEqual(a.lanes,[{key:'volunteer',total:1,attention:1},{key:'groups',total:1,attention:1},{key:'service-followups',total:1,attention:1},{key:'newcomer-followups',total:1,attention:1}]);
  assert.doesNotMatch(JSON.stringify(a),/Private|Other|VC-MYWORK|visitor|@/);
  check(await call(adult,'GET',''),403);
  const b=await work(other);assert.deepEqual(b.lanes,[{key:'volunteer',total:0,attention:0},{key:'groups',total:1,attention:1},{key:'service-followups',total:1,attention:1},{key:'newcomer-followups',total:1,attention:1}]);
  const w=await work(worker);assert.deepEqual(w.lanes,[{key:'readiness',total:1,attention:1}]);assert.equal(w.workspaceAccess,'user');
  assert.deepEqual((await work(foreign)).lanes,[]);
  check(await call(adult,'GET','/my-work',undefined,'module'),403);
  const acceptance={coverageId:assigned.id,coverageVersion:assigned.version,serviceVersion:first.version,response:'accept',requestId:randomUUID()};
  check(await call(adult,'POST','/volunteer-self/respond',acceptance),200);
  assert.deepEqual((await work(adult)).lanes[0],{key:'volunteer',total:1,attention:0});
  const ack=check(await call(adult,'POST','/service-followups/'+follow.id+'/action',{action:'acknowledge',expectedVersion:follow.version}),200).task;
  assert.equal((await work(adult)).lanes.find((l:any)=>l.key==='service-followups').attention,0);
  check(await call(adult,'POST','/service-followups/'+follow.id+'/action',{action:'complete',expectedVersion:ack.version}),200);
  assert.equal((await work(adult)).lanes.some((l:any)=>l.key==='service-followups'),false);
  check(await link(adult,roster.id,'revoke'),200);
  assert.equal((await work(adult)).lanes.some((l:any)=>l.key==='volunteer'),false);
  await patch(group,'retired');
  assert.equal((await work(adult)).lanes.some((l:any)=>l.key==='groups'),false);
  const source={serviceId:first.id,serviceVersion:first.version,blockerVersion:blocker.version,taskId:task.taskId,confirmed:true};
  check(await call(worker,'POST','/blocker-work/'+blocker.id,{...source,action:'acknowledge',taskVersion:1,requestId:randomUUID()}),201);
  check(await call(worker,'POST','/blocker-work/'+blocker.id,{...source,action:'submit',taskVersion:2,requestId:randomUUID()}),201);
  assert.deepEqual((await work(worker)).lanes,[{key:'readiness',total:1,attention:0}]);
  // Revocation of the module grant with an existing task does not grant access through the landing.
  await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,worker.id)));
  assert.deepEqual((await work(worker)).lanes,[]);assert.equal((await work(worker)).workspaceAccess,'none');
 }finally{
  await app.close();const ids=actors.map(a=>a.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));
   if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
  for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
 }
});
