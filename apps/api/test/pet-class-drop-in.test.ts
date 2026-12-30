import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet same-day class drop-in checks exact time, queue, qualification, collisions, atomic seat and replay',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='isolated-pet-parent-pilot-test';
  const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes}]=
    await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),
      import('../src/routes/industry-operations-routes.js')]);
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,member,outsider]=await Promise.all([create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('pet-service-manager');
    moduleId=module.id;
    await db.insert(tenantModules).values([
      {tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
      {tenantId:outsider.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
    ]);
    await db.insert(tenantUsers).values({tenantId,userId:member.id,role:'member'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    const path='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,tenant=tenantId)=>
      app.inject({method,url,headers:{'x-tenant-id':tenant,authorization:'Bearer '+
        signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})},payload});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=(kind:string,data:Record<string,unknown>,title=kind)=>req('POST',path,manager,{kind,data,title});
    const mkHouse=async()=>check(await post('household',{handoff:''}),201).id;
    const mkPet=async(householdId:string)=>check(await post('pet_profile',{householdId,species:'Dog',handling:''}),201).id;
    const house=await mkHouse(), primary=await mkPet(house), sibling=await mkPet(house), other=await mkPet(await mkHouse());
    // Pick a fixed offset civil timezone in which the database day is comfortably away from midnight.
    const utcHour=new Date().getUTCHours();
    const offset=12-utcHour;
    const zone=offset===0?'UTC':'Etc/GMT'+(offset<0?'+':'-')+Math.abs(offset);
    const instant=new Date(Math.floor(Date.now()/60000)*60000-60000);
    const civil=new Date(instant.getTime()+offset*3600000).toISOString();
    const date=civil.slice(0,10),startTime=civil.slice(11,16);
    const qualificationId=check(await post('worker_qualification',{workerId:manager.id,effectiveFrom:date,validThrough:date}),201).id;
    async function session(label:string,days=0,capacity=1){
      const startsOn=new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
      const draft=check(await post('class_series',{classLabel:label,startsOn,startTime,duration:45,capacity,sessions:2,timeZone:zone}),201);
      check(await req('PATCH',path+'/'+draft.id,manager,{status:'published',expectedVersion:draft.version}),200);
      const classes=check(await req('GET',path),200).records;
      return classes.find((row:any)=>row.kind==='group_class'&&row.data.seriesId===draft.id&&row.data.date===startsOn).id;
    }
    const classId=await session('Synthetic same-day class');
    const submit=(petId=primary,id=classId,day=date,actor=manager,workspace=tenantId,worker=qualificationId)=>
      req('POST',path,actor,{kind:'class_drop_in',title:'Same-day drop-in receipt',status:'recorded',
        data:{classId:id,petId,date:day,qualificationId:worker}},workspace);
    check(await submit(primary,classId,date,member),403);
    check(await submit(primary,classId,date,outsider,outsider.currentTenantId),404);
    check(await submit(primary,classId,'2099-01-01'),409);
    const classic=check(await post('group_class',{classLabel:'Synthetic unzoned',startTime,date,duration:45,capacity:1}),201);
    check(await submit(primary,classic.id),409);
    const queue=check(await post('class_waitlist',{classId,petId:other}),201);
    assert.match((await submit()).body,/waitlist/);
    check(await req('PATCH',path+'/'+queue.id,manager,{status:'withdrawn',expectedVersion:queue.version}),200);
    const visit=check(await post('service_booking',{petId:sibling,date,startTime,duration:35,staff:'Legacy named staff',
      location:'Private',instruction:'',followUp:''}),201);
    assert.match((await submit()).body,/overlaps/);
    check(await req('PATCH',path+'/'+visit.id,manager,{status:'cancelled',expectedVersion:visit.version}),200);
    check(await post('eligibility_review',{petId:other,effectiveFrom:date,decision:'hold',validThrough:null,reviewNote:'Synthetic hold'}),201);
    assert.match((await submit(other)).body,/not cleared/);
    const results=await Promise.all([submit(),submit()]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=results[0].json();
    assert.equal(results[1].json().id,receipt.id);
    assert.equal(receipt.data.workerId,manager.id);
    assert.equal(receipt.data.householdId,house);
    assert.equal(receipt.data.recordedBy,manager.id);
    assert.match(receipt.data.recordedAt,/T/);
    assert.match((await submit(sibling)).body,/class is full/);
    assert.match((await submit(sibling,await session('Synthetic colliding class'))).body,/already scheduled/);
    const laterVisit=await post('service_booking',{petId:sibling,date,startTime,duration:35,staff:'Named staff',
      location:'Private',instruction:'',followUp:''});
    check(laterVisit,409);
    assert.match(laterVisit.body,/recorded class drop-in overlaps/);
    const rows=check(await req('GET',path),200).records;
    const used=rows.filter((row:any)=>row.kind==='class_enrollment'&&row.data.classId===classId);
    assert.deepEqual(used.map((row:any)=>[row.id,row.status,row.data.petId]),[[receipt.data.enrollmentId,'attended',primary]]);
    assert.equal(check(await req('GET',path,member),200).records.some((row:any)=>row.kind==='class_drop_in'),false);
    assert.notEqual((await req('PATCH',path+'/'+receipt.id,manager,{title:'Changed',expectedVersion:receipt.version})).statusCode,200);
  }finally{
    await app.close();
    const tenantIds=people.map(user=>user.currentTenantId);
    if(tenantIds.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,tenantIds),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
test('signed Pet standalone zoned class derives exact UTC and permits only actual in-window drop-in',async()=>{
 await ensureSchemaReady();process.env.SESSION_SECRET||='isolated-pet-standalone-zoned-test';
 const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes}]=await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),import('../src/routes/industry-operations-routes.js')]);
 const app=fastify();const people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 try{
  const manager=await createTestUser();people.push(manager);const member=await createTestUser();people.push(member);const tenantId=manager.currentTenantId;
  const module=await createTestModule('pet-service-manager');moduleId=module.id;
  await db.insert(tenantModules).values({tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true});await db.insert(tenantUsers).values({tenantId,userId:member.id,role:'member'});
  await app.register(cookie);await registerIndustryOperationsRoutes(app);const path='/v1/modules/pet-service-manager/industry-operations';
  const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>)=>app.inject({method,url,headers:{'x-tenant-id':tenantId,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})},payload});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=(kind:string,data:Record<string,unknown>,actor=manager)=>req('POST',path,actor,{kind,data,title:kind});
  const house=check(await post('household',{handoff:''}),201).id;const pet=check(await post('pet_profile',{householdId:house,species:'Dog',handling:''}),201).id;
  const sibling=check(await post('pet_profile',{householdId:house,species:'Dog',handling:''}),201).id;
  const offset=12-new Date().getUTCHours(),zone=offset===0?'UTC':'Etc/GMT'+(offset<0?'+':'-')+Math.abs(offset);
  const instant=new Date(Math.floor(Date.now()/60000)*60000-60000),civil=new Date(instant.getTime()+offset*3600000).toISOString(),date=civil.slice(0,10),startTime=civil.slice(11,16);
  const qualificationId=check(await post('worker_qualification',{workerId:manager.id,effectiveFrom:date,validThrough:date}),201).id;
  const input={classLabel:'Standalone zoned drop-in',date,startTime,duration:45,capacity:1,timeZone:zone};
  const session=check(await post('group_class',input),201);assert.equal(session.data.startsAtUtc,instant.toISOString());assert.equal(session.data.timeZone,zone);assert.equal(session.data.seriesId,undefined);
  check(await post('group_class',input),409);
  assert.notEqual((await post('group_class',{...input,classLabel:'Forged instant',startsAtUtc:new Date(instant.getTime()+60000).toISOString()})).statusCode,201);
  assert.notEqual((await post('group_class',{...input,classLabel:'DST gap',date:'2027-03-14',startTime:'02:30',timeZone:'America/New_York'})).statusCode,201);
  const future=check(await post('group_class',{...input,classLabel:'Future standalone zoned',date:new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10)}),201);
  const drop=(classId:string,petId=pet,day=date,actor=manager)=>post('class_drop_in',{classId,petId,date:day,qualificationId},actor);
  check(await drop(future.id,pet,future.data.date),409);check(await drop(session.id,pet,date,member),403);
  const attempts=await Promise.all([drop(session.id),drop(session.id)]);assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);const receipt=attempts[0].json();assert.equal(attempts[1].json().id,receipt.id);assert.equal(receipt.data.startsAtUtc,instant.toISOString());
  check(await drop(session.id,sibling),409);
  const rows=check(await req('GET',path),200).records,used=rows.filter((r:any)=>r.kind==='class_enrollment'&&r.data.classId===session.id);assert.deepEqual(used.map((r:any)=>[r.id,r.status,r.data.petId]),[[receipt.data.enrollmentId,'attended',pet]]);
  const early=await req('PATCH',path+'/'+session.id,manager,{expectedVersion:session.version,status:'completed'});check(early,409);
 }finally{
  await app.close();const tenantIds=people.map(u=>u.currentTenantId);if(tenantIds.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,tenantIds),eq(tenantModules.moduleId,moduleId)));}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
