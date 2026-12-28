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

test('signed package reconciliation uses native recorded history, not visit dates or presumed prior status',async t=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,assigned,backup]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},{tenantId,userId:assigned.id,role:'member'},{tenantId,userId:backup.id,role:'member'}]);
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
    const house=await post('household','Synthetic home',{handoff:'PRIVATE contact data'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const pack=await post('visit_package','Five visits',{petId:pet.id,credits:5,noShowPolicy:'release'});
    const serviceDay='2027-06-10';
    const now=new Date().toISOString().slice(0,10);
    const yesterday=new Date(Date.parse(now+'T00:00:00Z')-86400000).toISOString().slice(0,10);
    const tomorrow=new Date(Date.parse(now+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    // Redate this disposable issuance and its actual matching event together.
    const issuance=new Date(yesterday+'T12:00:00Z');
    await db.update(moduleWorkflowItems).set({createdAt:issuance}).where(eq(moduleWorkflowItems.id,pack.id));
    await db.update(activityFeed).set({createdAt:issuance}).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,pack.id)));
    const visit=(startTime:string)=>post('service_booking','PRIVATE visit title',{
      petId:pet.id,packageId:pack.id,date:serviceDay,startTime,duration:30,staff:'PRIVATE worker',
      location:'PRIVATE address',instruction:'PRIVATE care notes',followUp:''});
    const used=await patch(await patch(await visit('09:00'),{status:'arrived'}),
      {status:'completed',data:{followUp:'PRIVATE follow-up'}});
    const released=await patch(await visit('10:00'),{status:'no_show'});
    const reserved=await visit('11:00');
    await post('package_adjustment','Restore one',{packageId:pack.id,visitId:used.id,visitVersion:used.version,action:'restore',reason:'service_recovery'});
    await post('package_adjustment','Reverse restore',{packageId:pack.id,visitId:used.id,visitVersion:used.version,action:'reverse',reason:'reverse_error'});
    const url=(from=now,through=now,version=pack.version)=>ops+'/package-reconciliation?'+
      new URLSearchParams({packageId:pack.id,expectedVersion:String(version),from,through});
    assert.equal((await app.inject(url())).statusCode,401);
    check(await req('GET',url(),viewer),404);
    check(await req('GET',url(),otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',url()+'&petId='+pet.id),400);
    check(await req('GET',url(now,yesterday)),400);
    check(await req('GET',url(now,now,2)),409);
    const future=check(await req('GET',url(now,tomorrow)),200);
    assert.equal(future.state,'prospective');
    assert.equal(future.packageId,pack.id);
    assert.equal(future.openingCredits,undefined);
    const response=await req('GET',url());
    assert.equal(response.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(response.body,/PRIVATE|Synthetic Moss|petId|visitId|account|amount|currency|dollars/);
    const seen=check(response,200);
    assert.equal(seen.packageId,pack.id);
    assert.equal(seen.complete,true,JSON.stringify(seen));
    assert.equal(seen.issuedCredits,5);
    assert.equal(seen.openingCredits,5);
    assert.equal(seen.closingCredits,3);
    assert.equal(seen.currentUnallocated,3);
    assert.deepEqual(seen.period,{issued:0,reserved:3,consumed:1,released:1,restored:1,reversed:1});
    assert.deepEqual(seen.current,{reserved:1,consumed:1,released:1});
    const older=check(await req('GET',url(yesterday,yesterday)),200);
    assert.equal(older.openingCredits,0);
    assert.equal(older.closingCredits,5);
    assert.equal(older.period.issued,5);
    assert.equal(older.period.reserved,0);
    const unchanged=await db.select({id:moduleWorkflowItems.id,version:moduleWorkflowItems.version}).from(moduleWorkflowItems)
      .where(inArray(moduleWorkflowItems.id,[used.id,released.id,reserved.id]));
    assert.deepEqual(new Map(unchanged.map(r=>[r.id,r.version])),new Map([[used.id,used.version],[released.id,released.version],[reserved.id,reserved.version]]));
    // Native manager dispatch changes worker only. Its booking revision must be part of
    // the package history chain, without introducing another reservation or credit event.
    const first=await post('worker_qualification','Assigned qualification',{workerId:assigned.id,effectiveFrom:serviceDay,validThrough:serviceDay});
    const second=await post('worker_qualification','Backup qualification',{workerId:backup.id,effectiveFrom:serviceDay,validThrough:serviceDay});
    const dispatchPack=await post('visit_package','Dispatch credit package',{petId:pet.id,credits:2,noShowPolicy:'release'});
    const booked=await post('service_booking','Package-covered appointment',{petId:pet.id,packageId:dispatchPack.id,date:serviceDay,startTime:'12:00',duration:30,staff:assigned.name,
      workerQualificationId:first.id,location:'PRIVATE dispatch location',instruction:'PRIVATE dispatch instruction',followUp:''});
    const dispatchUrl=ops+'/package-reconciliation?'+new URLSearchParams({packageId:dispatchPack.id,expectedVersion:String(dispatchPack.version),from:now,through:now});
    const before=check(await req('GET',dispatchUrl),200);
    assert.equal(before.complete,true);assert.equal(before.currentUnallocated,1);
    const incident=await post('visit_dispatch','Coverage incident',{visitId:booked.id,expectedVisitVersion:booked.version,incident:'late',incidentNote:'Assigned worker unavailable.'});
    const decision={status:'reassigned',data:{resolutionNote:'Qualified backup confirmed.',replacementQualificationId:second.id}};
    const raced=await Promise.all([req('PATCH',ops+'/'+incident.id,manager,{expectedVersion:incident.version,...decision}),req('PATCH',ops+'/'+incident.id,manager,{expectedVersion:incident.version,...decision})]);
    assert.deepEqual(raced.map(r=>r.statusCode).sort(),[200,409]);
    const [current]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booked.id));
    assert.equal(current.version,booked.version+1);
    assert.equal(current.status,'booked');assert.equal(current.data.workerQualificationId,second.id);
    for(const key of ['petId','date','startTime','duration','packageId','location','instruction'])assert.equal(current.data[key],booked.data[key]);
    const evidence=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,booked.id),eq(activityFeed.action,'pet-service-manager_industry_updated')));
    assert.equal(evidence.length,1);
    assert.equal(evidence[0].metadata?.version,current.version);assert.equal(evidence[0].metadata?.from,'booked');assert.equal(evidence[0].metadata?.status,'booked');
    assert.equal(evidence[0].metadata?.source,'backup_dispatch');assert.equal(evidence[0].metadata?.incidentId,incident.id);
    const after=check(await req('GET',dispatchUrl),200);
    assert.equal(after.complete,true,JSON.stringify(after));
    assert.deepEqual(after.period,before.period);assert.deepEqual(after.current,before.current);assert.equal(after.currentUnallocated,before.currentUnallocated);
    // Historical incomplete dispatch receipts remain withheld, never reconstructed from current state.
    await db.update(activityFeed).set({metadata:{moduleSlug:'pet-service-manager',status:'booked',source:'backup_dispatch',incidentId:incident.id}}).where(eq(activityFeed.id,evidence[0].id));
    const oldDispatch=check(await req('GET',dispatchUrl),200);
    assert.equal(oldDispatch.complete,false);assert.equal(oldDispatch.excludes.visit,1);assert.equal(oldDispatch.currentUnallocated,null);
    const unavailable=t.mock.method(db,'transaction',async()=>{throw new Error('PRIVATE underlying query evidence');});
    try{
      const temporary=await req('GET',url());
      check(temporary,503);
      assert.doesNotMatch(temporary.body,/PRIVATE|underlying query/);
    }finally{unavailable.mock.restore();}
    // This missing transition cannot be reconstructed from the final row.
    await db.delete(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,used.id),
      eq(activityFeed.action,'pet-service-manager_industry_updated')));
    const incomplete=check(await req('GET',url()),200);
    assert.equal(incomplete.complete,false);
    assert.deepEqual(incomplete.excludes,{issue:0,visit:1,adjustment:2});
    assert.deepEqual([incomplete.openingCredits,incomplete.closingCredits,incomplete.currentUnallocated],[null,null,null]);
    await db.update(moduleWorkflowItems).set({deletedAt:new Date()}).where(eq(moduleWorkflowItems.id,reserved.id));
    const inactive=check(await req('GET',url()),200);
    assert.equal(inactive.excludes.visit,2);
    assert.equal(inactive.currentUnallocated,null);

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
