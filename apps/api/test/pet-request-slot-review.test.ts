import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed staff slot review applies existing Pet checks without reserving or mutating the booking',async()=>{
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
    const household=await post('household','Synthetic home',{handoff:'PRIVATE details'});
    const primary=await post('pet_profile','Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const secondary=await post('pet_profile','Pine',{householdId:household.id,species:'Dog',handling:''});
    const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
    const qualification=await post('worker_qualification','Assigned manager test',{workerId:manager.id,effectiveFrom:'2027-06-01',validThrough:'2027-06-30'});
    const make=(petId:string,date:string,startTime:string,managed=true)=>post('service_booking','Original visit',{petId,date,startTime,
      duration:30,staff:managed?manager.name:'Legacy name only',location:managed?'Managed room':'Unmanaged address',
      instruction:'PRIVATE note',followUp:'',...(managed?{roomId:room.id,workerQualificationId:qualification.id}:{})});
    const original=await make(primary.id,'2027-06-10','09:00');
    await make(secondary.id,'2027-06-12','13:00');
    const staffRequest=(visit:any,requestType='alternate_time')=>post('staff_request_intake','Staff request',{
      householdId:household.id,petId:visit.data.petId,visitId:visit.id,visitVersion:visit.version,requestType,source:'in_person_verified',
      staffVerified:true,preferredDate:requestType==='alternate_time'?'2027-06-12':null,preferredWindow:requestType==='alternate_time'?'afternoon':null});
    const request=await staffRequest(original);
    const intent=randomUUID();
    const data={requestId:request.id,requestVersion:request.version,reviewIntentId:intent,firstTime:'13:15',secondTime:'14:00'};
    const run=(input:Record<string,unknown>=data,actor=manager,tenant=tenantId)=>
      req('POST',ops,actor,{kind:'request_slot_review',title:'Safe slot check',data:input},tenant);
    check(await run(data,viewer),403);
    check(await run(data,otherManager,otherManager.currentTenantId),404);
    check(await run({...data,requestVersion:request.version+1}),409);
    check(await run({...data,firstTime:'09:00'}),409);
    check(await run({...data,results:'fake'}),409);
    const concurrent=await Promise.all([run(),run()]);
    assert.deepEqual(concurrent.map(result=>result.statusCode).sort(),[201,409]);
    const receipt=concurrent.find(result=>result.statusCode===201)!.json();
    assert.equal(receipt.data.visitVersion,original.version);
    assert.equal(receipt.data.checkedDate,'2027-06-12');
    assert.doesNotMatch(JSON.stringify(receipt.data),/PRIVATE|Managed room|Unmanaged address|employee/);
    assert.deepEqual(JSON.parse(receipt.data.results),[
      {time:'13:15',verdict:'blocked',blocked:['schedule_conflict','room_blocked'],unknown:[]},
      {time:'14:00',verdict:'recorded_checks_passed',blocked:[],unknown:[]}]);
    check(await req('PATCH',ops+'/'+receipt.id,manager,{title:'Rewrite',expectedVersion:receipt.version}),409);
    const [originalAfter]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));
    assert.equal(originalAfter.status,'booked');
    assert.equal(originalAfter.version,original.version);
    assert.deepEqual(originalAfter.data,original.data);
    const issued=await post('visit_package','Dated synthetic package',{
      petId:primary.id,credits:1,noShowPolicy:'release',serviceType:'training',validFrom:'2027-06-01',validThrough:'2027-06-12'});
    const packaged=await post('service_booking','Existing held credit',{petId:primary.id,packageId:issued.id,date:'2027-06-11',
      startTime:'09:00',duration:30,staff:manager.name,location:'Managed room',roomId:room.id,workerQualificationId:qualification.id,
      serviceType:'training',instruction:'',followUp:''});
    const held=await staffRequest(packaged);
    const reviewPackage=(row:any)=>run({requestId:row.id,requestVersion:row.version,reviewIntentId:randomUUID(),firstTime:'16:30',secondTime:null});
    const firstPackage=check(await reviewPackage(held),201);
    assert.deepEqual(JSON.parse(firstPackage.data.results)[0],{time:'16:30',verdict:'recorded_checks_passed',blocked:[],unknown:[],
      packageCoverage:{state:'existing_reservation',validThrough:'2027-06-12',unreservedCredits:0}});
    await patch(held,{status:'declined',data:{reviewReason:'not_proceeding'}});
    const outside=await post('staff_request_intake','Later request',{householdId:household.id,petId:primary.id,
      visitId:packaged.id,visitVersion:packaged.version,requestType:'alternate_time',source:'in_person_verified',staffVerified:true,
      preferredDate:'2027-06-13',preferredWindow:'afternoon'});
    const expiry=check(await reviewPackage(outside),201);
    assert.deepEqual(JSON.parse(expiry.data.results)[0],{time:'16:30',verdict:'blocked',blocked:['package_blocked'],unknown:[],
      packageCoverage:{state:'after_expiry',validThrough:'2027-06-12',unreservedCredits:0}});
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,packaged.id));
    assert.equal(unchanged.version,packaged.version);
    assert.deepEqual(unchanged.data,packaged.data);
    await post('eligibility_review','New eligibility hold',{petId:primary.id,effectiveFrom:'2027-06-12',decision:'hold',
      validThrough:null,reviewNote:'PRIVATE eligibility reason'});
    const blocked=check(await run({...data,reviewIntentId:randomUUID(),firstTime:'14:00',secondTime:null}),201);
    assert.deepEqual(JSON.parse(blocked.data.results)[0].blocked,['eligibility_blocked']);
    const legacy=await make(secondary.id,'2027-06-11','12:00',false);
    const legacyRequest=await staffRequest(legacy);
    const unknown=check(await run({...data,requestId:legacyRequest.id,requestVersion:legacyRequest.version,
      reviewIntentId:randomUUID(),firstTime:'16:00',secondTime:null}),201);
    assert.deepEqual(JSON.parse(unknown.data.results)[0],{time:'16:00',verdict:'unknown',blocked:[],unknown:['named_worker_only','unmanaged_location']});
    assert.equal(check(await req('GET',ops,viewer),200).records.some((row:any)=>row.kind==='request_slot_review'),false);
    await patch(original,{status:'cancelled'});
    check(await run({...data,reviewIntentId:randomUUID()}),409);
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
