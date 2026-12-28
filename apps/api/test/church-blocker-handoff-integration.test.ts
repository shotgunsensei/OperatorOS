import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUserModuleAccess,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations',work=base+'/blocker-work';
test('Internal staff escalation and coordinator handoff preserve native blocker and independent resolution',async()=>{
 await ensureSchemaReady();process.env.SESSION_SECRET||='church-blocker-disposable-only';
 const {signToken}=await import('../src/lib/auth.js'),{registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
 const app=(await import('fastify')).default(),actors:Actor[]=[];
 const actor=async()=>{const u=await createTestUser();actors.push(u);return u;};let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
 try{
  const manager=await actor(),staff=await actor(),reviewer=await actor(),other=await actor(),foreign=await actor();
  const tenant=manager.currentTenantId,mod=fixture=await createTestModule(slug);
  await db.insert(tenantUsers).values([staff,reviewer,other].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const})));
  await db.insert(tenantUserModuleAccess).values([staff,reviewer,other].map(u=>({tenantId:tenant,userId:u.id,moduleId:mod.id,accessLevel:u===reviewer?'manager' as const:'user' as const})));
  await app.register((await import('@fastify/cookie')).default);await registerIndustryOperationsRoutes(app);await app.ready();
  const call=(user:Actor,method:'GET'|'POST'|'PATCH',url:string,payload?:object)=>app.inject({method,url,headers:{
   authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
   'x-tenant-id':user===foreign?foreign.currentTenantId:tenant},...(payload?{payload}:{})});
  const check=(r:{statusCode:number;body:string;json():any},s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
  const create=async(kind:string,title:string,data:object)=>check(await call(manager,'POST',base,{kind,title,data}),201);
  const service=await create('service','Synthetic Sunday',{date:'2027-12-05',time:'09:00',location:'Main',handoff:''});
  const evidence={serviceId:service.id,owner:'AV',due:'2027-12-04',detail:'Verify fictional equipment setup',decision:''};
  const blocker=await create('service_blocker','Fictional power check',evidence);
  const source={serviceId:service.id,serviceVersion:service.version,blockerVersion:blocker.version};
  const url=work+'/'+blocker.id,query=(p=source)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v]):[string,string]=>[k,String(v)]));
  const view=(u:Actor,p=source)=>call(u,'GET',url+query(p));
  const lookup=async(u:Actor)=>check(await call(manager,'POST',work+'/owner-lookup',{email:u.email}),200);
  const owner=await lookup(staff),replacement=await lookup(other),assign={...source,action:'assign',requestId:randomUUID(),confirmed:true,ownerUserId:owner.id,ownerMembershipId:owner.membershipId};
  const assigned=check(await call(manager,'POST',url,assign),201).receipt,taskId=assigned.taskId;
  const command=(action:string,taskVersion:number,extra:Record<string,unknown>={})=>({...source,action,taskId,taskVersion,requestId:randomUUID(),confirmed:true,...extra});
  const hold=()=>call(manager,'PATCH',base+'/'+service.id,{status:'completed',expectedVersion:service.version});
  check(await call(staff,'POST',url,command('acknowledge',1)),201);
  const escal=command('escalate',2,{expectedStatus:'acknowledged',reason:'cross-team-dependency'});
  check(await call(other,'POST',url,escal),404);check(await call(staff,'POST',url,{...escal,expectedStatus:'assigned'}),409);
  const raised=check(await call(staff,'POST',url,escal),201).receipt;assert.equal(raised.taskStatus,'acknowledged');assert.equal(raised.taskVersion,3);assert.equal(raised.due,evidence.due);assert.deepEqual(check(await call(staff,'GET',url+'/receipt/'+raised.requestId),200).receipt,raised);
  assert.deepEqual(check(await call(staff,'POST',url,escal),200).receipt,raised);check(await call(staff,'POST',url,command('escalate',3,{expectedStatus:'acknowledged',reason:'deadline-risk'})),409);
  check(await call(staff,'GET',work+'/escalations'),404);const foreignQueue=check(await call(foreign,'GET',work+'/escalations'),200);assert.equal(foreignQueue.rows.length,0);
  const queue=check(await call(manager,'GET',work+'/escalations'),200);assert.equal(queue.rows.length,1);assert.equal(queue.rows[0].blockerId,blocker.id);assert.equal(queue.rows[0].due,evidence.due);assert.equal(queue.rows[0].reason,'cross-team-dependency');assert.equal(queue.rows[0].taskVersion,3);assert.equal(queue.rows[0].sourceCurrent,true);
  const handoff=command('handoff',3,{expectedStatus:'acknowledged',reason:'cross-team-dependency',ownerUserId:replacement.id,ownerMembershipId:replacement.membershipId});
  check(await call(staff,'POST',url,handoff),404);check(await call(manager,'POST',url,{...handoff,ownerMembershipId:randomUUID()}),404);check(await call(manager,'POST',url,{...handoff,taskVersion:2}),409);check(await hold(),409);
  const [firstWrite,secondWrite]=await Promise.all([call(manager,'POST',url,handoff),call(manager,'POST',url,handoff)]);assert.deepEqual([firstWrite.statusCode,secondWrite.statusCode].sort(),[200,201]);const signed=firstWrite.json().receipt;assert.deepEqual(signed,secondWrite.json().receipt);assert.equal(signed.priorTaskId,taskId);assert.equal(signed.priorTaskVersion,4);assert.notEqual(signed.taskId,taskId);assert.equal(signed.taskVersion,1);assert.equal(signed.replacementOwnerUserId,other.id);assert.equal(signed.due,evidence.due);
  assert.deepEqual(check(await call(manager,'GET',url+'/receipt/'+signed.requestId),200).receipt,signed);assert.equal(check(await call(manager,'GET',url+'/handoffs'),200).history[0].id,signed.id);check(await call(staff,'GET',url+'/handoffs'),404);
  assert.equal(check(await view(staff),200).task,null);assert.equal(check(await view(other),200).task.id,signed.taskId);assert.equal(check(await view(other),200).task.canWork,true);assert.equal(check(await call(manager,'GET',work+'/escalations'),200).rows.length,0);check(await hold(),409);
  const [native]=await db.select().from(items).where(eq(items.id,blocker.id));assert.equal(native.status,'open');assert.equal(native.version,blocker.version);assert.deepEqual(native.data,evidence);
  const [previous]=await db.select().from(items).where(eq(items.id,taskId));assert.equal(previous.status,'withdrawn');assert.equal(previous.data.escalationReason,'cross-team-dependency');
  const next=(action:string,taskVersion:number)=>({...source,action,taskId:signed.taskId,taskVersion,requestId:randomUUID(),confirmed:true});
  check(await call(staff,'POST',url,next('acknowledge',1)),404);check(await call(other,'POST',url,next('submit',1)),409);
  check(await call(other,'POST',url,next('acknowledge',1)),201);check(await call(other,'POST',url,next('submit',2)),201);check(await hold(),409);
  check(await call(other,'POST',url,next('resolve',3)),404);const resolved=check(await call(reviewer,'POST',url,next('resolve',3)),201).receipt;assert.equal(resolved.nativeBlockerVersion,blocker.version+1);check(await hold(),200);
  const secondService=await create('service','Second campus service',{date:'2027-12-06',time:'09:00',location:'Annex',handoff:''});
  const secondBlocker=await create('service_blocker','Cross-team dependency',{...evidence,serviceId:secondService.id});
  const secondSource={serviceId:secondService.id,serviceVersion:secondService.version,blockerVersion:secondBlocker.version},secondUrl=work+'/'+secondBlocker.id;
  const secondAssigned=check(await call(manager,'POST',secondUrl,{...assign,...secondSource,requestId:randomUUID()}),201).receipt;
  const taskAction=(action:string,taskVersion:number,extra:Record<string,unknown>={})=>({...secondSource,action,taskId:secondAssigned.taskId,taskVersion,requestId:randomUUID(),confirmed:true,...extra});
  check(await call(staff,'POST',secondUrl,taskAction('acknowledge',1)),201);
  const raisedAgain=check(await call(staff,'POST',secondUrl,taskAction('escalate',2,{expectedStatus:'acknowledged',reason:'cross-team-dependency'})),201).receipt;
  check(await call(staff,'POST',secondUrl,taskAction('submit',3)),409);
  const secondView=()=>call(staff,'GET',secondUrl+query(secondSource));
  const active=check(await secondView(),200).task;
  const clear=taskAction('clear-escalation',3,{expectedStatus:'acknowledged',reason:'cross-team-dependency',escalatedAt:active.escalation.recordedAt,resolution:'dependency-resolved'});
  check(await call(staff,'POST',secondUrl,clear),404);
  check(await call(reviewer,'POST',secondUrl,{...clear,resolution:'deadline-plan-confirmed'}),409);
  check(await call(reviewer,'POST',secondUrl,{...clear,escalatedAt:'2020-01-01T00:00:00.000Z'}),409);
  const clears=await Promise.all([call(reviewer,'POST',secondUrl,clear),call(reviewer,'POST',secondUrl,clear)]);
  assert.deepEqual(clears.map(r=>r.statusCode).sort(),[200,201]);
  const cleared=clears[0].json().receipt;assert.deepEqual(cleared,clears[1].json().receipt);
  assert.equal(cleared.taskVersion,4);assert.equal(cleared.taskStatus,'acknowledged');assert.equal(cleared.nativeBlockerVersion,secondBlocker.version);
  const updated=check(await secondView(),200).task;assert.equal(updated.id,secondAssigned.taskId);assert.equal(updated.escalation,undefined);
  assert.equal(updated.lastEscalationResolution.resolution,'dependency-resolved');
  assert.deepEqual(check(await call(staff,'GET',secondUrl+'/receipt/'+raisedAgain.requestId),200).receipt,raisedAgain);
  assert.deepEqual(check(await call(reviewer,'GET',secondUrl+'/receipt/'+clear.requestId),200).receipt,cleared);
  assert.equal(check(await call(manager,'GET',work+'/escalations'),200).rows.length,0);
  check(await call(staff,'POST',secondUrl,taskAction('submit',4)),201);
  check(await call(manager,'PATCH',base+'/'+secondService.id,{status:'completed',expectedVersion:secondService.version}),409);
  check(await call(reviewer,'POST',secondUrl,taskAction('resolve',5)),201);

 }finally{
  await app.close();const ids=actors.map(a=>a.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));
   if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
  for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
 }
});
