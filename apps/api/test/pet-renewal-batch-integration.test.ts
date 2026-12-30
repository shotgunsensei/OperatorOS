import {randomUUID} from 'node:crypto';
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

test('signed manager atomically pauses, resumes or voids exact unissued native renewal drafts without touching package credits or visits',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,assigned]=await Promise.all([create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},{tenantId,userId:assigned.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);

    const house=await post('household','Synthetic home',{handoff:'PRIVATE contact'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const pack=await post('visit_package','Six visits',{petId:pet.id,credits:6,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});

    const secondPet=await post('pet_profile','Synthetic Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE second pet'});
    const pack2=await post('visit_package','Four visits',{petId:secondPet.id,credits:4,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const draft=await post('package_renewal','Pending next cycle',{packageId:pack.id,successorLabel:'Next six visits',credits:6,validFrom:day(31),validThrough:day(60)});
    const draft2=await post('package_renewal','Pending second cycle',{packageId:pack2.id,successorLabel:'Next four visits',credits:4,validFrom:day(31),validThrough:day(60)});
    const worker=await post('worker_qualification',assigned.name,{workerId:assigned.id,effectiveFrom:day(0),validThrough:day(30)});
    const visit=await post('service_booking','Synthetic reserved visit',{petId:pet.id,packageId:pack.id,serviceType:'walking',date:day(12),startTime:'09:00',duration:30,staff:assigned.name,workerQualificationId:worker.id,location:'PRIVATE address',instruction:'PRIVATE note',followUp:''});
    const endpoint=ops+'/renewal-batch',p={from:day(30),through:day(30)},query='?'+new URLSearchParams(p);
    const read=async()=>check(await req('GET',endpoint+query),200);
    const source=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,pack2.id,visit.id])).orderBy(moduleWorkflowItems.id);
    const original=await source(),preview=await read();assert.equal(preview.entries.length,2);assert.doesNotMatch(JSON.stringify(preview),/PRIVATE|workerQualificationId|householdId/);
    assert.equal(preview.entries.find((r:any)=>r.packageId===pack.id).verifiedBalance.unallocated,5);
    const chosen=(v:any)=>v.entries.map((r:any)=>({packageId:r.packageId,packageVersion:r.packageVersion,renewalId:r.renewalId,renewalVersion:r.renewalVersion,sourceDigest:r.sourceDigest}));
    const selected=chosen(preview),cmd={...p,commandId:randomUUID(),action:'pause',reason:'customer_review_pending',selected,confirmed:true};
    check(await req('POST',endpoint,assigned,cmd),404);
    check(await req('POST',endpoint,otherManager,cmd,otherManager.currentTenantId),404);
    check(await req('POST',endpoint,manager,{...cmd,selected:[selected[0],{...selected[1],renewalVersion:2}]}),409);
    assert.ok((await read()).entries.every((r:any)=>r.renewalStatus==='draft'));
    const both=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]);
    const paused=check(both[0],200).receipt;assert.deepEqual(check(both[1],200).receipt,paused);assert.ok(paused.entries.every((r:any)=>r.newStatus==='paused'));
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200).receipt,paused);
    const [nativeDraft]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,draft.id));
    assert.equal(nativeDraft.status,'paused');assert.deepEqual(nativeDraft.data,draft.data);
    const ready=await read();assert.ok(ready.entries.every((r:any)=>r.resumeEligible===true));
    const resumeCmd={...p,commandId:randomUUID(),action:'resume',reason:'review_ready',selected:chosen(ready),confirmed:true};
    check(await req('POST',endpoint,assigned,resumeCmd),404);
    check(await req('POST',endpoint,manager,{...resumeCmd,selected:[resumeCmd.selected[0],{...resumeCmd.selected[1],renewalVersion:1}]}),409);
    assert.ok((await read()).entries.every((r:any)=>r.renewalStatus==='paused'));
    const resumedBoth=await Promise.all([req('POST',endpoint,manager,resumeCmd),req('POST',endpoint,manager,resumeCmd)]);
    const resumed=check(resumedBoth[0],200).receipt;assert.deepEqual(check(resumedBoth[1],200).receipt,resumed);
    assert.ok(resumed.entries.every((r:any)=>r.newStatus==='draft'&&r.oldStatus==='paused'&&r.newVersion===3));
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+resumeCmd.commandId),200).receipt,resumed);
    const reopened=check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200).receipt;
    assert.equal(reopened.entries.find((r:any)=>r.renewalId===draft.id).currentStatus,'draft');
    const second=await read(),voidCmd={...p,commandId:randomUUID(),action:'void',reason:'renewal_not_requested',selected:chosen(second),confirmed:true};
    const voided=check(await req('POST',endpoint,manager,voidCmd),200).receipt;assert.equal(voided.entries.length,2);assert.ok(voided.entries.every((r:any)=>r.currentStatus==='voided'));
    assert.deepEqual(await source(),original);
    const all=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenantId));
    assert.equal(all.filter(r=>r.itemType==='industry_v1:visit_package').length,2);assert.equal(all.filter(r=>r.itemType==='industry_v1:private_renewal_batch_disposition').length,3);
    assert.deepEqual(all.find(r=>r.id===draft2.id)?.data,draft2.data);
    assert.equal((await read()).entries.length,0);assert.doesNotMatch(JSON.stringify(check(await req('GET',ops),200)),/private_renewal_batch_disposition/);
    const next=await post('package_renewal','Another proposal',{packageId:pack.id,successorLabel:'Proposed six visits',credits:6,validFrom:day(31),validThrough:day(60)});
    const pending=await read();
    check(await req('POST',endpoint,manager,{...cmd,commandId:randomUUID(),selected:chosen(pending)}),200);
    const beforeConflict=await read();assert.equal(beforeConflict.entries[0].resumeEligible,true);
    // A separate issued package now makes the exact proposed dates overlap.
    const overlapping=await post('visit_package','Separately issued visits',{petId:pet.id,credits:2,noShowPolicy:'release',serviceType:'walking',validFrom:day(35),validThrough:day(40)});
    const blocked=await read();assert.equal(blocked.entries[0].resumeEligible,false);
    check(await req('POST',endpoint,manager,{...resumeCmd,commandId:randomUUID(),selected:chosen(beforeConflict)}),409);
    check(await req('POST',endpoint,manager,{...resumeCmd,commandId:randomUUID(),selected:chosen(blocked)}),409);
    const [stillPaused]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,next.id));assert.equal(stillPaused.status,'paused');assert.deepEqual(stillPaused.data,next.data);
    const [intact]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,overlapping.id));assert.deepEqual(intact.data,overlapping.data);assert.deepEqual(await source(),original);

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
