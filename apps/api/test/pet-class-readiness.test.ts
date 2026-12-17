import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed pre-class roster check pins an exact occurrence and does not mark attendance',async t=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer]=await Promise.all([create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId,userId:viewer.id,role:'viewer'});
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const house=await post('household','Synthetic home',{handoff:'PRIVATE household note'});
    const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const moss=await makePet('Moss'), pine=await makePet('Pine'), ash=await makePet('Ash');
    const day='2027-06-10';
    const session=(title:string,date:string,extra:Record<string,unknown>={})=>
      post('group_class',title,{classLabel:title,date,startTime:'09:00',duration:30,capacity:3,...extra});
    const prior=await session('Prior training','2027-06-01');
    const enroll=(group:any,pet:any)=>post('class_enrollment','Class reservation',{classId:group.id,petId:pet.id});
    await patch(await enroll(prior,moss),{status:'attended'});
    await patch(await enroll(prior,pine),{status:'attended'});
    await patch(prior,{status:'completed'});
    const current=await session('Current training',day,{prerequisiteId:prior.id});
    const mossSeat=await enroll(current,moss), pineSeat=await enroll(current,pine);
    // Synthetic restored legacy reservation from before prerequisite enforcement.
    const [legacySeat]=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',itemType:'industry_v1:class_enrollment',
      title:'Legacy reservation',status:'reserved',createdByUserId:manager.id,data:{classId:current.id,petId:ash.id}}).returning();
    await post('eligibility_review','Dated review',{petId:pine.id,effectiveFrom:day,decision:'hold',validThrough:null,reviewNote:'PRIVATE hold detail'});
    const url=ops+'/class-readiness?classId='+current.id+'&expectedVersion='+current.version;
    assert.equal((await app.inject(url)).statusCode,401);
    check(await req('GET',url,viewer),404);
    check(await req('GET',url,otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',url+'&petId='+ash.id),400);
    check(await req('GET',url.replace(/expectedVersion=\d+$/,'expectedVersion=2')),409);
    const result=await req('GET',url);
    assert.equal(result.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(result.body,/PRIVATE|householdId|petId|email|phone|notes/);
    const snapshot=check(result,200);
    assert.deepEqual(snapshot.time,{date:day,localTime:'09:00',timeZone:null});
    assert.equal(snapshot.version,current.version);
    assert.equal(snapshot.classId,current.id);
    const byPet=Object.fromEntries(snapshot.entries.map((item:any)=>[item.pet,item]));
    assert.deepEqual([byPet.Moss.verdict,byPet.Moss.reasons,byPet.Moss.reservationVersion],['checks_passed',[],mossSeat.version]);
    assert.deepEqual([byPet.Pine.verdict,byPet.Pine.reasons],['blocked',['eligibility_not_clear']]);
    assert.deepEqual([byPet.Ash.verdict,byPet.Ash.reasons],['blocked',['prior_attendance_missing']]);
    const statuses=await db.select({id:moduleWorkflowItems.id,status:moduleWorkflowItems.status,version:moduleWorkflowItems.version})
      .from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pineSeat.id,legacySeat.id,mossSeat.id]));
    assert.ok(statuses.every(seat=>seat.status==='reserved'&&seat.version===1));
    const failingRead=t.mock.method(db,'transaction',async()=>{throw new Error('SYNTHETIC_INTERNAL_QUERY');});
    try{
      const unavailable=await req('GET',url);
      assert.equal(unavailable.headers['cache-control'],'private, no-store');
      assert.deepEqual(check(unavailable,503),{error:'Class readiness is temporarily unavailable. No roster changes were made.'});
      assert.doesNotMatch(unavailable.body,/SYNTHETIC_INTERNAL_QUERY/);
    }finally{failingRead.mock.restore();}
    const series=await post('class_series','Synthetic zoned series',{classLabel:'Synthetic zoned series',startsOn:day,
      startTime:'10:00',duration:45,capacity:2,sessions:2,timeZone:'America/New_York'});
    await patch(series,{status:'published'});
    const materialized=check(await req('GET',ops),200).records.find((row:any)=>row.kind==='group_class'&&
      row.data.seriesId===series.id&&row.data.date===day);
    assert.deepEqual(check(await req('GET',ops+'/class-readiness?classId='+materialized.id+'&expectedVersion='+materialized.version),200).time,
      {date:day,localTime:'10:00',timeZone:'America/New_York'});
    const [badOccurrence]=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',
      itemType:'industry_v1:group_class',title:'Damaged historic schedule',status:'open',createdByUserId:manager.id,
      data:{classLabel:'Damaged historic schedule',date:'2027-02-30',startTime:'09:00',duration:30,capacity:1}}).returning();
    assert.deepEqual(check(await req('GET',ops+'/class-readiness?classId='+badOccurrence.id+'&expectedVersion=1'),200),
      {state:'unverified',classId:badOccurrence.id,version:1,reason:'occurrence_time'});
  }finally{
    await app.close();
    const ids=people.map(person=>person.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
