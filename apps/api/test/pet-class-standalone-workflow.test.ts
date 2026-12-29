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
  const ended=await post('group_class','Past standalone',{...slot,date:past,classLabel:'Past standalone'});
  const seats=await Promise.all([a,b].map(p=>post('class_enrollment','Native enrollment',{classId:ended.id,petId:p.id})));
  const read=await req('GET',closeout+'/preview'+query(ended));const preview=check(read,200);assert.equal(preview.seats.length,2);assert.equal(read.headers['cache-control'],'private, no-store');assert.doesNotMatch(read.body,/PRIVATE|workerId|membershipId/);
  check(await req('GET',closeout+'/preview'+query(ended),worker),404);
  const cmd={...pin(ended),reviewDigest:preview.reviewDigest,commandId:randomUUID(),confirmed:true,choices:preview.seats.map((s:any,i:number)=>({seatId:s.seatId,version:s.version,outcome:i?'no_show':'attended'}))};
  check(await req('POST',closeout,manager,{...cmd,choices:cmd.choices.slice(0,1)}),409);
  const [first,replay]=await Promise.all([req('POST',closeout,manager,cmd),req('POST',closeout,manager,cmd)]);const receipt=check(first,200).receipt;assert.deepEqual(check(replay,200).receipt,receipt);assert.equal(receipt.classCompletedVersion,ended.version+1);
  const state=check(await req('GET',base),200).records;assert.equal(state.find((r:any)=>r.id===ended.id).status,'completed');assert.equal(state.find((r:any)=>r.id===cls.id).status,'open');for(const seat of seats){const actual=state.find((r:any)=>r.id===seat.id);assert.equal(actual.status,cmd.choices.find((c:any)=>c.seatId===seat.id).outcome);assert.equal(actual.version,seat.version+1);}
  const history=check(await req('GET',closeout+'/history'+query({...ended,version:ended.version+1})),200);assert.deepEqual(history.receipt,receipt);
 }finally{await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);}
});
