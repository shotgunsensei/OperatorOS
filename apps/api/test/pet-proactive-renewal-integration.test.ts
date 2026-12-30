import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed proactive Pet clearance renewal before any booking without overriding dated holds or intake',async()=>{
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

    const days=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const h=await mkHouse(),pet=await mkPet(h),held=await mkPet(await mkHouse()),future=await mkPet(await mkHouse()),pendingHome=await mkHouse(),pending=await mkPet(pendingHome);
    const review=(petId:string,decision:string,effectiveFrom:string,validThrough:string|null)=>post('eligibility_review',{petId,decision,effectiveFrom,validThrough,reviewNote:'PRIVATE evidence'});
    const initial=check(await review(pet,'cleared',days(-10),days(2)),201);
    check(await review(held,'hold',days(-2),null),201);
    check(await review(future,'cleared',days(-10),days(2)),201);
    check(await review(pending,'cleared',days(-10),days(2)),201);
    const waiver=check(await post('waiver_edition',{revision:1,terms:'Private terms'}),201);
    check(await post('household_intake',{householdId:pendingHome,waiverId:waiver.id,petIds:JSON.stringify([pending]),service:'training',contactName:'Private contact',contactPhone:'555-010-1234',privateNote:'Private intake'}),201);
    const endpoint=path+'/proactive-renewal',p={petId:pet,petVersion:1,validThrough:days(60),source:'written_record_reviewed'};
    check(await req('POST',endpoint+'/preview',member,p),404);check(await req('POST',endpoint+'/preview',outsider,p,outsider.currentTenantId),404);
    check(await req('POST',endpoint+'/preview',manager,{...p,petId:held}),409);
    check(await req('POST',endpoint+'/preview',manager,{...p,petId:pending}),409);
    const inspect=async(payload=p)=>check(await req('POST',endpoint+'/preview',manager,payload),200);
    const stale=await inspect({...p,petId:future});check(await review(future,'hold',days(15),null),201);
    check(await req('POST',endpoint,manager,{...p,petId:future,reviewDigest:stale.reviewDigest,commandId:randomUUID(),confirmed:true}),409);
    const first=await inspect();assert.equal(first.previousExpiry,days(2));assert.equal(first.effectiveFrom,days(3));assert.doesNotMatch(JSON.stringify(first),/PRIVATE/);
    const book=()=>post('service_booking',{petId:pet,date:days(30),startTime:'10:00',duration:30,staff:'Synthetic staff',location:'Private location',instruction:'',followUp:''});
    check(await book(),409); // Expiry blocks this future date even without existing appointment.
    const cmd={...p,reviewDigest:first.reviewDigest,commandId:randomUUID(),confirmed:true};
    const replies=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]);
    const saved=check(replies[0],200).receipt;assert.deepEqual(check(replies[1],200).receipt,saved);
    assert.equal(saved.currentState,'renewal_current');assert.equal(saved.priorReviewId,initial.id);assert.equal(saved.effectiveFrom,days(3));assert.equal(saved.validThrough,days(60));
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200).receipt,saved);
    const originals=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,initial.id));assert.equal(originals[0].version,1);assert.equal(originals[0].data.validThrough,days(2));
    check(await book(),201);
    assert.doesNotMatch(JSON.stringify(check(await req('GET',path),200)),/private_proactive_eligibility_renewal/);
    const groupHome=await mkHouse(),groupA=await mkPet(groupHome),groupB=await mkPet(groupHome),groupC=await mkPet(groupHome);
    const aPrior=check(await review(groupA,'cleared',days(-10),days(4)),201),bPrior=check(await review(groupB,'cleared',days(-10),days(6)),201),cPrior=check(await review(groupC,'cleared',days(-10),days(5)),201);
    const groupInput={householdId:groupHome,householdVersion:1,entries:[{...p,petId:groupA,validThrough:days(62)},{...p,petId:groupB,validThrough:days(70),source:'in_person_reviewed'}]};
    check(await req('POST',endpoint+'/cohort-preview',member,groupInput),404);
    const groupPreview=check(await req('POST',endpoint+'/cohort-preview',manager,groupInput),200);assert.equal(groupPreview.entries.length,2);
    const groupCommand={...groupInput,commandId:randomUUID(),confirmed:true,entries:groupInput.entries.map((e,i)=>({...e,reviewDigest:groupPreview.entries[i].reviewDigest}))};
    check(await review(groupB,'hold',days(15),null),201);check(await req('POST',endpoint+'/cohort',manager,groupCommand),409);
    const notRenewed=check(await req('GET',path),200).records;assert.equal(notRenewed.filter((r:any)=>r.kind==='eligibility_review'&&r.data.petId===groupA).length,1);
    const freshInput={...groupInput,entries:[groupInput.entries[0],{...p,petId:groupC,validThrough:days(75)}]},freshPreview=check(await req('POST',endpoint+'/cohort-preview',manager,freshInput),200);
    const freshCommand={...freshInput,commandId:randomUUID(),confirmed:true,entries:freshInput.entries.map((e,i)=>({...e,reviewDigest:freshPreview.entries[i].reviewDigest}))};
    const groupSaved=check(await req('POST',endpoint+'/cohort',manager,freshCommand),200).receipt;assert.equal(groupSaved.entries.length,2);assert.deepEqual(groupSaved.entries.map((e:any)=>e.priorReviewId),[aPrior.id,cPrior.id]);assert.deepEqual(check(await req('POST',endpoint+'/cohort',manager,freshCommand),200).receipt,groupSaved);assert.deepEqual(check(await req('GET',endpoint+'/cohort-receipt?commandId='+freshCommand.commandId),200).receipt,groupSaved);
    const groupRows=check(await req('GET',path),200).records;for(const original of [aPrior,bPrior,cPrior])assert.deepEqual(groupRows.find((r:any)=>r.id===original.id),original);assert.equal(groupRows.filter((r:any)=>r.kind==='eligibility_review'&&r.data.petId===groupB&&r.data.decision==='hold').length,1);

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
