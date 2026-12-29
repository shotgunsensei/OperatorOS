import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet standalone zoned staffing and native manager bulk closeout preserve exact scope and capacity',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const [manager,worker,other]=await Promise.all([create(),create(),create()]);const tenant=manager.currentTenantId;const module=await createTestModule('pet-service-manager');moduleId=module.id;
  await db.insert(tenantModules).values({tenantId:tenant,moduleId,status:'enabled',source:'admin',allowAllMembers:true});await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);const base='/v1/modules/pet-service-manager/industry-operations',staffing=base+'/class-staffing',closeout=base+'/class-closeout';
  const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>)=>app.inject({method,url,payload,headers:{'x-tenant-id':tenant,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',base,manager,{kind,title,data}),201);
  const day=(diff:number)=>new Date(Date.now()+diff*86400000).toISOString().slice(0,10),future=day(3),past=day(-2);
  const q=await post('worker_qualification','Synthetic standalone trainer',{workerId:worker.id,effectiveFrom:future,validThrough:future});
  const slot={date:future,startTime:'09:00',duration:45,capacity:2,timeZone:'UTC'};
  const cls=await post('group_class','Standalone staffed class',{...slot,classLabel:'Standalone staffed class'});
  const overlapping=await post('group_class','Overlapping standalone class',{...slot,classLabel:'Overlapping standalone class',startTime:'09:15'});
  const legacy=await post('group_class','Unzoned class',{classLabel:'Legacy',date:future,startTime:'15:00',duration:45,capacity:2});
  const pin=(s:any)=>({classId:s.id,classVersion:s.version}),query=(s:any)=>'?'+new URLSearchParams({classId:s.id,classVersion:String(s.version)});
  const confirm=(s:any,actor=manager)=>req('POST',staffing,actor,{...pin(s),action:'confirm',qualificationId:q.id,qualificationVersion:q.version});
  assert.equal(check(await req('GET',staffing+query(legacy)),200).state,'unverified_time');check(await confirm(legacy),409);check(await confirm(cls,worker),404);
  const race=await Promise.all([confirm(cls),confirm(cls)]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);const saved=race[0].json();assert.equal(race[1].json().staffingId,saved.staffingId);check(await confirm(overlapping),409);
  const mine=staffing+'/mine?date='+future;assert.deepEqual(check(await req('GET',mine,other),200).assignments,[]);const mineView=check(await req('GET',mine,worker),200);assert.equal(mineView.assignments.length,1);assert.equal(mineView.assignments[0].staffingId,saved.staffingId);
  const response={...pin(cls),staffingId:saved.staffingId,decision:'acknowledged',confirmed:true};check(await req('POST',staffing+'/mine',other,response),409);check(await req('POST',staffing+'/mine',worker,response),200);
  const arrival=check(await req('GET',staffing+'/check-in'+query(cls),worker),200);assert.equal(arrival.trainerAcknowledged,true);assert.equal(arrival.withinCheckInWindow,false);assert.deepEqual(arrival.entries,[]);
  check(await req('GET',closeout+'/preview'+query(cls)),409);
  const house=await post('household','Synthetic household',{handoff:'PRIVATE'}),a=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE'}),b=await post('pet_profile','Bee',{householdId:house.id,species:'Dog',handling:'PRIVATE'});
  const c=await post('pet_profile','Clover',{householdId:house.id,species:'Dog',handling:'PRIVATE'}),d=await post('pet_profile','Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE'});
  const prior=await post('group_class','Required prior class',{...slot,date:day(-4),capacity:3,classLabel:'Required prior class'});
  const priorSeats=await Promise.all([a,b,c].map(p=>post('class_enrollment','Prior native enrollment',{classId:prior.id,petId:p.id})));
  for(const seat of priorSeats)check(await req('PATCH',base+'/'+seat.id,manager,{expectedVersion:seat.version,status:'attended'}),200);
  const priorDone=check(await req('PATCH',base+'/'+prior.id,manager,{expectedVersion:prior.version,status:'completed'}),200);
  assert.equal(priorDone.status,'completed');
  const futureSeat=await post('class_enrollment','Future native enrollment',{classId:cls.id,petId:a.id});
  const early=await req('PATCH',base+'/'+futureSeat.id,manager,{expectedVersion:futureSeat.version,status:'attended'});check(early,409);assert.match(early.body,/at or after the published class start/);
  check(await req('PATCH',base+'/'+cls.id,manager,{expectedVersion:cls.version,status:'completed'}),409);
  const ended=await post('group_class','Past standalone',{...slot,date:past,classLabel:'Past standalone',prerequisiteId:prior.id});
  const denied=await req('POST',base,manager,{kind:'class_enrollment',title:'Unqualified enrollment',data:{classId:ended.id,petId:d.id}});check(denied,409);assert.match(denied.body,/prerequisite/);
  const firstSeat=await post('class_enrollment','Native enrollment',{classId:ended.id,petId:a.id});
  const contender=async(p:any)=>req('POST',base,manager,{kind:'class_enrollment',title:'Native enrollment',data:{classId:ended.id,petId:p.id}});
  const claims=await Promise.all([contender(b),contender(c)]);assert.deepEqual(claims.map(r=>r.statusCode).sort(),[201,409]);assert.match(claims.find(r=>r.statusCode===409)!.body,/class is full/);
  const seats=[firstSeat,claims.find(r=>r.statusCode===201)!.json()];
  const premature=await req('PATCH',base+'/'+ended.id,manager,{expectedVersion:ended.version,status:'completed'});check(premature,409);assert.match(premature.body,/Resolve all reservations/);
  const read=await req('GET',closeout+'/preview'+query(ended));const preview=check(read,200);assert.equal(preview.seats.length,2);assert.equal(read.headers['cache-control'],'private, no-store');assert.doesNotMatch(read.body,/PRIVATE|workerId|membershipId/);
  check(await req('GET',closeout+'/preview'+query(ended),worker),404);
  const cmd={...pin(ended),reviewDigest:preview.reviewDigest,commandId:randomUUID(),confirmed:true,choices:preview.seats.map((s:any,i:number)=>({seatId:s.seatId,version:s.version,outcome:i?'no_show':'attended'}))};
  check(await req('POST',closeout,manager,{...cmd,choices:cmd.choices.slice(0,1)}),409);
  const [first,replay]=await Promise.all([req('POST',closeout,manager,cmd),req('POST',closeout,manager,cmd)]);const receipt=check(first,200).receipt;assert.deepEqual(check(replay,200).receipt,receipt);assert.equal(receipt.classCompletedVersion,ended.version+1);
  const state=check(await req('GET',base),200).records;assert.equal(state.find((r:any)=>r.id===ended.id).status,'completed');assert.equal(state.find((r:any)=>r.id===cls.id).status,'open');for(const seat of seats){const actual=state.find((r:any)=>r.id===seat.id);assert.equal(actual.status,cmd.choices.find((c:any)=>c.seatId===seat.id).outcome);assert.equal(actual.version,seat.version+1);}
  const history=check(await req('GET',closeout+'/history'+query({...ended,version:ended.version+1})),200);assert.deepEqual(history.receipt,receipt);
 }finally{await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);}
});

test('signed Pet corrects an unused standalone class atomically and refuses any linked history',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const [manager,worker,foreign]=await Promise.all([create(),create(),create()]);const tenant=manager.currentTenantId;const module=await createTestModule('pet-service-manager');moduleId=module.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:foreign.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true}]);await db.insert(tenantUsers).values({tenantId:tenant,userId:worker.id,role:'member'});
  await app.register(cookie);await registerIndustryOperationsRoutes(app);const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/class-schedule-correction';
  const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',base,manager,{kind,title,data}),201);
  const tomorrow=new Date(Date.now()+3*86400000).toISOString().slice(0,10),later=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
  const terms={date:tomorrow,startTime:'09:00',duration:45,capacity:2},cls=await post('group_class','Synthetic correction',{...terms,classLabel:'Synthetic correction',timeZone:'America/New_York'});
  const clash=await post('group_class','Collision',{...terms,classLabel:'Synthetic correction',date:later,startTime:'12:00',timeZone:'America/New_York'});
  const pin={classId:cls.id,classVersion:cls.version},query='?'+new URLSearchParams({classId:cls.id,classVersion:String(cls.version)});
  assert.deepEqual(check(await req('GET',path+query),200).terms,terms);check(await req('GET',path+query,worker),404);check(await req('GET',path+query,foreign,undefined,foreign.currentTenantId),404);
  const command={...pin,commandId:randomUUID(),terms:{date:later,startTime:'10:15',duration:60,capacity:4},confirmed:true};
  check(await req('POST',path,manager,{...command,terms:{...command.terms,startTime:'12:00'}}),409);check(await req('POST',path,manager,{...command,terms:{...command.terms,date:'2027-03-14',startTime:'02:30'}}),409);
  check(await req('POST',path,worker,command),404);
  const attempts=await Promise.all([req('POST',path,manager,command),req('POST',path,manager,command)]);assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);const receipt=attempts[0].json().receipt;assert.equal(attempts[1].json().receipt.id,receipt.id);assert.deepEqual(receipt.next,command.terms);assert.deepEqual(receipt.prior,terms);assert.equal(receipt.savedVersion,cls.version+1);
  check(await req('POST',path,manager,{...command,terms:{...command.terms,capacity:5}}),409);assert.deepEqual(check(await req('GET',path+'/receipt?commandId='+command.commandId),200).receipt,receipt);check(await req('GET',path+'/receipt?commandId='+command.commandId,worker),404);
  const rows=check(await req('GET',base),200).records;const saved=rows.find((r:any)=>r.id===cls.id);assert.equal(saved.version,cls.version+1);assert.deepEqual({...command.terms,classLabel:'Synthetic correction',timeZone:'America/New_York',startsAtUtc:saved.data.startsAtUtc},saved.data);assert.equal(rows.some((r:any)=>r.kind==='private_class_schedule_correction'),false);assert.equal(rows.find((r:any)=>r.id===clash.id).version,clash.version);
  const household=await post('household','Household',{handoff:''}),pet=await post('pet_profile','Pet',{householdId:household.id,species:'Dog',handling:''});const seat=await post('class_enrollment','Reservation',{classId:cls.id,petId:pet.id});
  const updatedPin={classId:cls.id,classVersion:saved.version},change={...command,...updatedPin,commandId:randomUUID(),terms:{...command.terms,capacity:5}};check(await req('GET',path+'?'+new URLSearchParams({classId:cls.id,classVersion:String(saved.version)})),409);check(await req('POST',path,manager,change),409);
  check(await req('PATCH',base+'/'+seat.id,manager,{expectedVersion:seat.version,status:'cancelled'}),200);check(await req('POST',path,manager,change),409);
  assert.equal(check(await req('GET',base),200).records.find((r:any)=>r.id===cls.id).version,saved.version);
  const cancelUsed={...updatedPin,commandId:randomUUID(),action:'cancel',terms:command.terms,confirmed:true};
  check(await req('POST',path,manager,cancelUsed),409);
  check(await req('PATCH',base+'/'+cls.id,manager,{expectedVersion:saved.version,status:'cancelled'}),409);
  const unused=await post('group_class','Unused standalone',{...terms,classLabel:'Unused standalone',timeZone:'UTC'});
  const cancel={classId:unused.id,classVersion:unused.version,commandId:randomUUID(),action:'cancel',terms,confirmed:true};
  check(await req('PATCH',base+'/'+unused.id,manager,{expectedVersion:unused.version,status:'cancelled'}),409);
  check(await req('POST',path,worker,cancel),404);
  const withdrawal=check(await req('POST',path,manager,cancel),201).receipt;
  assert.equal(withdrawal.action,'cancel');assert.deepEqual(withdrawal.prior,terms);assert.deepEqual(withdrawal.next,terms);
  assert.deepEqual(check(await req('POST',path,manager,cancel),200).receipt,withdrawal);
  assert.deepEqual(check(await req('GET',path+'/receipt?commandId='+cancel.commandId),200).receipt,withdrawal);
  const closed=check(await req('GET',base),200).records.find((r:any)=>r.id===unused.id);
  assert.equal(closed.status,'cancelled');assert.equal(closed.version,unused.version+1);assert.deepEqual(closed.data,unused.data);
  const linked=await post('group_class','Linked standalone',{...terms,classLabel:'Linked standalone',timeZone:'UTC'});
  const petTwo=await post('pet_profile','Second pet',{householdId:household.id,species:'Dog',handling:''});
  const reserved=await post('class_enrollment','Reservation',{classId:linked.id,petId:pet.id});
  const queue=await post('class_waitlist','Waitlist',{classId:linked.id,petId:petTwo.id});
  const lp={classId:linked.id,classVersion:linked.version},lookup=path+'?'+new URLSearchParams({classId:linked.id,classVersion:String(linked.version),mode:'cancel'});
  const preview=check(await req('GET',lookup),200).linked;assert.equal(preview.canCancel,true);
  const choices=preview.rows.filter((r:any)=>r.action!=='retain').map((r:any)=>({id:r.id,version:r.version,action:r.action}));
  assert.deepEqual(choices.map((x:any)=>x.action).sort(),['cancel_seat','withdraw_queue']);
  const linkedCommand={...lp,commandId:randomUUID(),action:'cancel',terms,linkedDigest:preview.linkedDigest,choices,confirmed:true};
  check(await req('POST',path,manager,{...linkedCommand,choices:choices.slice(1)}),409);
  check(await req('POST',path,manager,{...linkedCommand,linkedDigest:'a'.repeat(64)}),409);
  check(await req('PATCH',base+'/'+linked.id,manager,{expectedVersion:linked.version,status:'cancelled'}),409);
  const disposition=check(await req('POST',path,manager,linkedCommand),201).receipt;assert.deepEqual(disposition.choices,choices);
  assert.deepEqual(check(await req('POST',path,manager,linkedCommand),200).receipt,disposition);
  const final=check(await req('GET',base),200).records;
  for(const [before,status] of [[linked,'cancelled'],[reserved,'cancelled'],[queue,'withdrawn']] as const){const row=final.find((x:any)=>x.id===before.id);assert.equal(row.status,status);assert.equal(row.version,before.version+1);assert.deepEqual(row.data,before.data);}
  const retainedQuery=path+'?'+new URLSearchParams({classId:cls.id,classVersion:String(saved.version),mode:'cancel'});
  const retained=check(await req('GET',retainedQuery),200).linked;assert.equal(retained.canCancel,true);assert.deepEqual(retained.rows.map((r:any)=>r.action),['retain']);
  const retainCmd={...updatedPin,commandId:randomUUID(),action:'cancel',terms:command.terms,linkedDigest:retained.linkedDigest,choices:[],confirmed:true};
  check(await req('POST',path,manager,retainCmd),201);assert.equal(check(await req('GET',base),200).records.find((x:any)=>x.id===seat.id).version,seat.version+1);
  const trainer=await post('worker_qualification','Class cancellation trainer',{workerId:worker.id,effectiveFrom:tomorrow,validThrough:tomorrow});
  const staffedTerms={...terms,startTime:'11:00'};
  const staffed=await post('group_class','Staffed standalone cancellation',{...staffedTerms,classLabel:'Staffed standalone cancellation',timeZone:'UTC'});
  const staffPin={classId:staffed.id,classVersion:staffed.version},staffUrl=base+'/class-staffing';
  const claim=check(await req('POST',staffUrl,manager,{...staffPin,action:'confirm',qualificationId:trainer.id,qualificationVersion:trainer.version}),201);
  const staffPreviewUrl=path+'?'+new URLSearchParams({classId:staffed.id,classVersion:String(staffed.version),mode:'cancel'});
  const blocked=check(await req('GET',staffPreviewUrl),200).linked;assert.equal(blocked.canCancel,false);
  check(await req('POST',path,manager,{...staffPin,commandId:randomUUID(),action:'cancel',terms:staffedTerms,linkedDigest:blocked.linkedDigest,choices:[],confirmed:true}),409);
  check(await req('POST',staffUrl+'/mine',worker,{...staffPin,staffingId:claim.staffingId,decision:'acknowledged',confirmed:true}),200);
  check(await req('POST',staffUrl,manager,{...staffPin,action:'release',staffingId:claim.staffingId}),201);
  const released=check(await req('GET',staffPreviewUrl),200).linked;assert.equal(released.canCancel,true);assert.equal(released.rows.length,3);assert.ok(released.rows.every((r:any)=>r.action==='retain'));
  check(await req('POST',path,manager,{...staffPin,commandId:randomUUID(),action:'cancel',terms:staffedTerms,linkedDigest:released.linkedDigest,choices:[],confirmed:true}),201);



 }finally{await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);}
});
