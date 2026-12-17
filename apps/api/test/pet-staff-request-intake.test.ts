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

test('signed staff intake pins an exact Pet booking while authorizing no booking, bill, or owner access',async()=>{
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
    const unrelated=await post('household','Different household',{handoff:''});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const visit=await post('service_booking','Synthetic booking',{petId:pet.id,date:'2027-06-10',startTime:'09:00',
      duration:30,staff:'PRIVATE schedule staff',location:'PRIVATE address',instruction:'PRIVATE note',followUp:''});
    const terms={householdId:household.id,petId:pet.id,visitId:visit.id,visitVersion:visit.version,
      requestType:'alternate_time',source:'in_person_verified',preferredDate:'2027-06-12',preferredWindow:'afternoon',staffVerified:true};
    const send=(data:Record<string,unknown>=terms,actor=manager,tenant=tenantId)=>
      req('POST',ops,actor,{kind:'staff_request_intake',title:'Staff-recorded request',data},tenant);
    check(await send(terms,viewer),403);
    check(await send(terms,otherManager,otherManager.currentTenantId),404);
    check(await send({...terms,householdId:unrelated.id}),404);
    check(await send({...terms,visitVersion:visit.version+1}),409);
    check(await send({...terms,staffVerified:false}),400);
    check(await send({...terms,source:'owner_login'}),400);
    check(await send({...terms,preferredDate:'2027-07-01'}),409);
    check(await send({...terms,recordedAt:'2027-06-10T10:00:00Z'}),409);
    const race=await Promise.all([send(),send()]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const recorded=race.find(r=>r.statusCode===201)!.json();
    assert.equal(recorded.status,'pending');
    assert.equal(recorded.data.recordedBy,manager.id);
    assert.equal(recorded.data.originalDate,'2027-06-10');
    assert.doesNotMatch(JSON.stringify(recorded.data),/PRIVATE|phone|email|address|ownerId/);
    assert.equal(check(await req('GET',ops,viewer),200).records.some((row:any)=>row.kind==='staff_request_intake'),false);
    const choose=(status='follow_up_reviewed',extra:Record<string,unknown>={})=>req('PATCH',ops+'/'+recorded.id,manager,{
      status,expectedVersion:recorded.version,data:{reviewReason:'staff_follow_up_needed',...extra}});
    check(await choose('follow_up_reviewed',{preferredWindow:'morning'}),409);
    check(await choose('follow_up_reviewed',{reviewedBy:viewer.id}),409);
    const twice=await Promise.all([choose(),choose()]);
    assert.deepEqual(twice.map(r=>r.statusCode).sort(),[200,409]);
    const reviewed=twice.find(r=>r.statusCode===200)!.json();
    assert.equal(reviewed.status,'follow_up_reviewed');
    assert.equal(reviewed.data.reviewedBy,manager.id);
    assert.doesNotMatch(JSON.stringify(reviewed),/accepted|application secure link|billed|confirmed/);
    check(await req('PATCH',ops+'/'+reviewed.id,manager,{title:'Rewrite',expectedVersion:reviewed.version}),409);
    const [original]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,visit.id));
    assert.equal(original.version,visit.version);
    assert.equal(original.status,'booked');
    const safety=check(await send({...terms,requestType:'previsit_safety_review',preferredDate:null,preferredWindow:null}),201);
    await patch(visit,{status:'cancelled'});
    check(await req('PATCH',ops+'/'+safety.id,manager,{status:'declined',expectedVersion:safety.version,
      data:{reviewReason:'not_proceeding'}}),409);
    const closed=await patch(safety,{status:'closed_stale',data:{reviewReason:'booking_changed'}});
    assert.equal(closed.status,'closed_stale');
    assert.equal(closed.data.visitVersion,visit.version);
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
