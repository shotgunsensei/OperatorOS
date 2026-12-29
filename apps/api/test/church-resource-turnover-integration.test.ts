import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUserModuleAccess,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations',turn=base+'/resource-turnover';
test('Signed campus resource checkout, observed return, independent completion and emergency cancellation retain native approval history',async()=>{
 await ensureSchemaReady();process.env.SESSION_SECRET||='church-turnover-disposable-only';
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
  const patch=(user:Actor,row:any,status:string)=>call(user,'PATCH',base+'/'+row.id,{status,expectedVersion:row.version});
  const campus=await create('church_campus','Synthetic UTC campus',{code:'TURN',timeZone:'Etc/UTC'});
  const asset=async(code:string)=>create('church_resource',code,{code,category:'equipment',location:'Fictional room',campusId:campus.id,campusTimeZone:'Etc/UTC'});
  const timestamp=(t:number)=>({date:new Date(t).toISOString().slice(0,10),time:new Date(t).toISOString().slice(11,16)});
  const make=async(code:string,future=false)=>{
   const resource=await asset(code),t=Date.now(),a=timestamp(t+(future?30:-15)*60000),b=timestamp(t+(future?40:-10)*60000),
    c=timestamp(t+(future?70:30)*60000),d=timestamp(t+(future?80:60)*60000);
   const details={resourceId:resource.id,date:a.date,setupStart:a.time,useDate:b.date,useStart:b.time,useEndDate:c.date,useEnd:c.time,resetDate:d.date,resetEnd:d.time};
   const requested=await create('resource_reservation','Synthetic '+code,details),reservation=check(await patch(manager,requested,'approved'),200);
   const source={resourceId:resource.id,resourceVersion:resource.version,reservationVersion:reservation.version};
   return {resource,reservation,source,url:turn+'/'+reservation.id,details};
  };
  const lookup=async(u:Actor)=>check(await call(manager,'POST',turn+'/owner-lookup',{email:u.email}),200);
  const who=await lookup(staff),me=await lookup(manager),second=await lookup(reviewer);
  const makeAssign=(b:any,recipient=who)=>({...b.source,action:'assign',requestId:randomUUID(),confirmed:true,ownerUserId:recipient.id,ownerMembershipId:recipient.membershipId});
  const action=(b:any,taskId:string,kind:string,taskVersion:number)=>({...b.source,action:kind,taskId,taskVersion,requestId:randomUUID(),confirmed:true});
  const view=(u:Actor,b:any)=>call(u,'GET',b.url+'?'+new URLSearchParams(Object.entries(b.source).map(([k,v]):[string,string]=>[k,String(v)])));
  const room=await make('AV1');
  const first=makeAssign(room);check(await call(manager,'POST',room.url,makeAssign(room,me)),409);
  check(await call(staff,'POST',room.url,first),404);check(await call(foreign,'POST',room.url,first),404);
  check(await call(manager,'POST',room.url,{...first,reservationVersion:room.reservation.version+1}),404);
  const race=await Promise.all([call(manager,'POST',room.url,first),call(manager,'POST',room.url,{...first,requestId:randomUUID()})]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
  const assigned=race.find(r=>r.statusCode===201)!.json().receipt;
  assert.deepEqual(check(await call(manager,'POST',room.url,{...first,requestId:assigned.requestId}),200).receipt,assigned);
  const queue=async(u:Actor)=>check(await call(u,'GET',turn+'/my-current'),200);
  const own=await queue(staff);
  assert.equal(own.tenantId,tenant);assert.equal(own.manager,false);
  assert.equal(own.current.length,1);assert.equal(own.current[0].reservationId,room.reservation.id);
  assert.equal(own.current[0].resourceVersion,room.resource.version);assert.equal(own.current[0].canCheckout,true);
  assert.equal(own.unavailableCount,0);assert.equal(own.current[0].ownerUserId,undefined);
  assert.equal((await queue(other)).current.length,0);assert.equal((await queue(manager)).current.length,0);
  assert.equal((await queue(foreign)).current.length,0);
  assert.equal(check(await view(staff,room),200).task.canCheckout,true);assert.equal(check(await view(other,room),200).task,null);
  check(await view(foreign,room),404);check(await patch(manager,room.reservation,'completed'),409);
  check(await call(other,'POST',room.url,action(room,assigned.taskId,'checkout',1)),404);
  check(await call(staff,'POST',room.url,action(room,assigned.taskId,'reset',1)),409);
  const checkout=action(room,assigned.taskId,'checkout',1),checked=check(await call(staff,'POST',room.url,checkout),201).receipt;
  assert.equal((await queue(staff)).current[0].canReset,true);
  assert.equal(checked.taskStatus,'checked-out');assert.equal(checked.nativeReservationVersion,room.reservation.version);
  assert.deepEqual(check(await call(staff,'GET',room.url+'/receipt/'+checkout.requestId),200).receipt,checked);
  check(await call(manager,'POST',room.url,action(room,assigned.taskId,'withdraw',2)),409);
  check(await call(manager,'POST',room.url,action(room,assigned.taskId,'complete',2)),409);
  check(await patch(manager,room.reservation,'completed'),409);
  const reset=action(room,assigned.taskId,'reset',2),returned=check(await call(staff,'POST',room.url,reset),201).receipt;
  assert.equal((await queue(staff)).current[0].status,'reset-reported');
  assert.equal(returned.taskStatus,'reset-reported');
  const [held]=await db.select().from(items).where(eq(items.id,room.reservation.id));
  assert.equal(held.status,'approved');assert.equal(held.version,room.reservation.version);assert.deepEqual(held.data,room.reservation.data);
  check(await patch(manager,room.reservation,'completed'),409);check(await call(staff,'POST',room.url,action(room,assigned.taskId,'complete',3)),404);
  const review=check(await view(reviewer,room),200);assert.equal(review.task.canReview,true);
  const complete=action(room,assigned.taskId,'complete',3),closed=check(await call(reviewer,'POST',room.url,complete),201).receipt;
  assert.equal((await queue(staff)).current.length,0);
  assert.equal(closed.taskStatus,'completed');assert.equal(closed.nativeReservationVersion,room.reservation.version+1);
  assert.deepEqual(check(await call(reviewer,'GET',room.url+'/receipt/'+complete.requestId),200).receipt,closed);
  assert.deepEqual(check(await call(reviewer,'POST',room.url,complete),200).receipt,closed);
  const [native]=await db.select().from(items).where(eq(items.id,room.reservation.id));
  assert.equal(native.status,'completed');assert.equal(native.version,room.reservation.version+1);assert.deepEqual(native.data,room.reservation.data);
  const historical=check(await view(staff,{...room,source:{...room.source,reservationVersion:native.version}}),200);
  assert.equal(historical.task.completion.receiptId,closed.id);assert.equal(historical.task.sourceCurrent,false);
  const all=check(await call(manager,'GET',base),200).records;assert.equal(all.some((r:any)=>r.id===assigned.taskId||r.id===closed.id),false);
  // Existing future cancellation and unused assignment withdrawal remain safe.
  const future=await make('AV2',true),f=check(await call(manager,'POST',future.url,makeAssign(future)),201).receipt;
  check(await call(staff,'POST',future.url,action(future,f.taskId,'checkout',1)),409);
  check(await call(manager,'POST',future.url,action(future,f.taskId,'withdraw',1)),201);
  check(await patch(manager,future.reservation,'cancelled'),200);
  // Existing emergency cancellation wins even after actual checkout. An
  // archive records only cancellation, never claims return or completion.
  const emergency=await make('AV3'),e=check(await call(manager,'POST',emergency.url,makeAssign(emergency,second)),201).receipt;
  check(await call(reviewer,'POST',emergency.url,action(emergency,e.taskId,'checkout',1)),201);
  check(await call(reviewer,'POST',emergency.url,action(emergency,e.taskId,'reset',2)),201);
  check(await call(reviewer,'POST',emergency.url,action(emergency,e.taskId,'complete',3)),409);
  const cancelled=check(await patch(manager,emergency.reservation,'cancelled'),200);
  check(await call(reviewer,'POST',emergency.url,action(emergency,e.taskId,'reset',2)),404);
  const cancelledSource={...emergency,source:{...emergency.source,reservationVersion:cancelled.version}};
  const archived=check(await call(manager,'POST',emergency.url,action(cancelledSource,e.taskId,'archive-cancelled',3)),201).receipt;
  assert.equal(archived.taskStatus,'withdrawn');assert.equal(archived.nativeReservationVersion,cancelled.version);
  const checkCancelled=check(await call(manager,'GET',base),200).records.find((r:any)=>r.id===cancelled.id);
  assert.equal(checkCancelled.status,'cancelled');
  // A known current outage refuses checkout but does not lock out emergency cancel.
  const outage=await make('AV4'),o=check(await call(manager,'POST',outage.url,makeAssign(outage)),201).receipt;
  const t=Date.now(),start=timestamp(t+60000),end=timestamp(t+25*60000);
  await create('church_resource_outage','Temporary resource outage',{resourceId:outage.resource.id,startDate:start.date,startTime:start.time,endDate:end.date,endTime:end.time,reason:'equipment-fault'});
  check(await call(staff,'POST',outage.url,action(outage,o.taskId,'checkout',1)),409);
  check(await patch(manager,outage.reservation,'cancelled'),200);
  // Future reschedule and outage replacement are not fenced by an unused
  // turnover assignment. The original is cancelled, and no task transfers.
  const move=await make('AV6',true),m=check(await call(manager,'POST',move.url,makeAssign(move)),201).receipt;
  const newDate=timestamp(Date.now()+86400000).date;
  const moveDraft={reservationId:move.reservation.id,reservationVersion:move.reservation.version,date:newDate,setupStart:'09:00',reason:'avoid-conflict'};
  const movePreview=check(await call(manager,'POST',base+'/resource-reschedule/review',moveDraft),200).review;
  const moved=check(await call(manager,'POST',base+'/resource-reschedule/confirm',{...moveDraft,digest:movePreview.digest,confirmed:true}),200).receipt;
  const movedRows=check(await call(manager,'GET',base),200).records;
  assert.equal(movedRows.find((r:any)=>r.id===move.reservation.id).status,'cancelled');
  const replacement=movedRows.find((r:any)=>r.id===moved.replacementId);
  const newSource={resourceId:move.resource.id,resourceVersion:move.resource.version,reservationVersion:replacement.version};
  assert.equal(check(await view(manager,{url:turn+'/'+replacement.id,source:newSource}),200).task,null);
  check(await call(manager,'POST',move.url,action({...move,source:{...move.source,reservationVersion:move.reservation.version+1}},m.taskId,'archive-cancelled',1)),201);
  const swap=await make('AV7',true),s=check(await call(manager,'POST',swap.url,makeAssign(swap)),201).receipt,candidate=await asset('AV8');
  const ss=timestamp(Date.now()+20*60000),se=timestamp(Date.now()+60*60000);
  const broken=await create('church_resource_outage','Temporary resource outage',{resourceId:swap.resource.id,startDate:ss.date,startTime:ss.time,endDate:se.date,endTime:se.time,reason:'equipment-fault'});
  const swapDraft={reservationId:swap.reservation.id,reservationVersion:swap.reservation.version,outageId:broken.id,outageVersion:broken.version,candidateId:candidate.id};
  const swapPreview=check(await call(manager,'POST',base+'/resource-replacement/review',swapDraft),200).review;
  const swapped=check(await call(manager,'POST',base+'/resource-replacement/confirm',{...swapDraft,reviewDigest:swapPreview.digest,confirmed:true}),200).receipt;
  const newRows=check(await call(manager,'GET',base),200).records;
  assert.equal(newRows.find((r:any)=>r.id===swap.reservation.id).status,'cancelled');
  const otherBooking=newRows.find((r:any)=>r.id===swapped.replacementId);
  assert.equal(check(await view(manager,{url:turn+'/'+otherBooking.id,source:{resourceId:candidate.id,resourceVersion:candidate.version,reservationVersion:otherBooking.version}}),200).task,null);
  check(await call(manager,'POST',swap.url,action({...swap,source:{...swap.source,reservationVersion:swap.reservation.version+1}},s.taskId,'archive-cancelled',1)),201);
  // Concurrent checkout/cancellation preserves the existing emergency path;
  // if checkout commits first the native cancellation still commits.
  const concurrent=await make('AV5'),c=check(await call(manager,'POST',concurrent.url,makeAssign(concurrent)),201).receipt;
  const lifecycle=await Promise.all([call(staff,'POST',concurrent.url,action(concurrent,c.taskId,'checkout',1)),patch(manager,concurrent.reservation,'cancelled')]);
  assert.equal(lifecycle[1].statusCode,200,lifecycle[1].body);assert.ok([201,404,409].includes(lifecycle[0].statusCode),lifecycle[0].body);
  const [cancelledNative]=await db.select().from(items).where(eq(items.id,concurrent.reservation.id));assert.equal(cancelledNative.status,'cancelled');
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,staff.id)));
  check(await call(staff,'GET',room.url+'/receipt/'+reset.requestId),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
  check(await call(staff,'GET',room.url+'/receipt/'+reset.requestId),404);
 }finally{
  await app.close();const ids=actors.map(a=>a.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));
   if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
  for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
 }
});
