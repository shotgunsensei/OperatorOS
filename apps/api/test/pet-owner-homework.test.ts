import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {registerPetOwnerHomeworkPilot} from '../src/routes/pet-owner-homework-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed owner acknowledges only released current homework; supersession and withdrawal retain the receipt',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,owner,unlinked,viewer]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId,userId:viewer.id,role:'viewer'});
    const stock=fastify();
    registerPetOwnerHomeworkPilot(stock);
    assert.equal((await stock.inject('/v1/pet-owner-homework-pilot')).statusCode,404);
    await stock.close();
    await app.register(cookie);await registerIndustryOperationsRoutes(app);registerPetOwnerHomeworkPilot(app,{syntheticPilot:true});
    const module='/v1/modules/pet-service-manager',ops=module+'/industry-operations',
      admin=module+'/owner-homework-pilot/releases',self='/v1/pet-owner-homework-pilot';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const makeHouse=()=>post('household','Synthetic household',{handoff:'PRIVATE household notes'});
    const house=await makeHouse(), otherHouse=await makeHouse();
    const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const otherPet=await post('pet_profile','Other pet',{householdId:otherHouse.id,species:'Dog',handling:''});
    const publish=(topic:string,revision:number)=>post('homework_edition','Synthetic approved materials',{
      topic,revision,label:'Practice card '+revision,instructions:'Try one calm step.',video:'https://vimeo.com/1234567'});
    const first=await publish('calm-step',1);
    const prepare=async(edition:any,startTime:string)=>{
      const booking=await post('service_booking','PRIVATE internal visit',{petId:pet.id,date:'2027-05-01',startTime,duration:25,
        staff:'PRIVATE staff',location:'PRIVATE location',instruction:'PRIVATE visit notes',followUp:''});
      const arrived=await patch(booking,{status:'arrived'});
      const report=await patch(arrived,{status:'completed',data:{followUp:'PRIVATE follow-up',careOutcome:'as_planned',
        ownerSummary:'Unrelated completed report summary',homeworkEditionId:edition.id}});
      const draft=await post('homework_handoff','PRIVATE staff handoff',{visitId:report.id});
      return {report,draft,review:await patch(draft,{status:'acknowledged'})};
    };
    const v1=await prepare(first,'10:00');
    const offer=(review=v1.review,target=owner,household=house,animal=pet,actor=manager,workspace=tenantId)=>
      req('POST',admin,actor,{userId:target.id,householdId:household.id,petId:animal.id,handoffId:review.id,handoffVersion:review.version,
        confirmedHouseholdIdentity:true},workspace);
    check(await req('GET',self,owner),404);
    check(await offer(v1.draft),404);
    check(await offer(v1.review,viewer),404);
    check(await offer(v1.review,owner,otherHouse),404);
    check(await offer(v1.review,owner,otherHouse,otherPet),404);
    check(await offer(v1.review,owner,house,pet,otherManager,otherManager.currentTenantId),404);
    const race=await Promise.all([offer(),offer()]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
    const release=race[0].json();
    const view=await req('GET',self,owner);
    assert.equal(view.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(view.body,/PRIVATE|Unrelated completed|householdId|editionId|visitId|staff/);
    const {material,digest}=check(view,200);
    assert.deepEqual(material,{pet:'Synthetic Moss',label:'Practice card 1',instructions:'Try one calm step.',
      video:'https://vimeo.com/1234567',revision:1});
    // Deliberately misleading workspace header cannot select another tenant or source.
    assert.deepEqual(check(await req('GET',self,owner,undefined,otherManager.currentTenantId),200).material,material);
    check(await req('GET',self+'?releaseId='+release.id,owner),400);
    check(await req('GET',self+'/'+release.id,unlinked),404);
    check(await req('GET',self,unlinked),404);
    const ack=(actor=owner,value=digest,extras:Record<string,unknown>={})=>req('POST',self+'/acknowledge',actor,{
      consent:'received_homework_edition_v1',digest:value,...extras});
    check(await ack(unlinked),404);
    check(await ack(owner,'a'.repeat(64)),409);
    check(await ack(owner,digest,{householdId:otherHouse.id}),400);
    const received=await Promise.all([ack(),ack()]);
    assert.deepEqual(received.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(received[0].json(),received[1].json());
    assert.equal(received[0].json().meaning,'receipt_only');
    const history=admin+'/'+release.id+'/receipt';
    const pinned=check(await req('GET',history),200).receipt;
    check(await req('GET',history,otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',history,owner),404);
    check(await req('GET',ops,owner),404);
    const persisted=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'pet_owner_homework_receipt_v1')));
    assert.equal(persisted.length,1);
    check(await req('PATCH',ops+'/'+persisted[0].id,manager,{title:'Mutated receipt',expectedVersion:1}),404);
    const replacement=await publish('calm-step',2);
    check(await req('GET',self,owner),404);
    check(await ack(),404);
    assert.deepEqual(check(await req('GET',history),200).receipt,pinned);
    check(await req('PATCH',admin+'/'+release.id+'/revoke',manager,{expectedVersion:1}),200);
    const v2=await prepare(replacement,'11:00');
    const second=check(await offer(v2.review),201);
    const current=check(await req('GET',self,owner),200);
    assert.equal(current.material.revision,2);
    assert.equal(current.acknowledgedAt,null);
    await patch(v2.review,{status:'withdrawn',data:{withdrawalReason:'needs_review'}});
    check(await req('GET',self,owner),404);
    check(await ack(owner,current.digest),404);
    assert.equal(check(await req('GET',admin+'/'+second.id+'/receipt'),200).receipt,null);
    assert.deepEqual(check(await req('GET',history),200).receipt,pinned);
    const [visit]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,v1.report.id));
    assert.equal(visit.version,v1.report.version);
    assert.equal(visit.status,'completed');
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
