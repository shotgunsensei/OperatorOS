import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager records one separate exact practice addendum while preserving the completed report and goal evidence',async()=>{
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
    const pet=await mkPet(await mkHouse());
    const patch=(row:any,status:string,data?:Record<string,unknown>,actor=manager)=>
      req('PATCH',path+'/'+row.id,actor,{expectedVersion:row.version,status,...(data?{data}:{})});
    const publish=async(topic:string,revision:number,instructions:string,video='')=>check(await post('homework_edition',
      {topic,label:'Quiet practice',revision,instructions,video}),201);
    const v1=await publish('quiet-practice',1,'Historical owner-safe instructions.');
    const goal=check(await post('training_goal',{petId:pet,goalLabel:'Synthetic practice target',targetPercent:70,minimumTrials:3}),201);
    const booked=check(await post('service_booking',{petId:pet,date:'2027-12-01',startTime:'11:00',duration:30,
      staff:'Private trainer label',location:'Private location',instruction:'Private handling instructions',followUp:''}),201);
    const arrived=check(await patch(booked,'arrived'),200);
    const completed=check(await patch(arrived,'completed',{followUp:'Private handoff note',careOutcome:'as_planned',
      ownerSummary:'Historical owner report summary.',homeworkEditionId:v1.id,trainingGoalId:goal.id,observedAttempts:4,
      observedSuccesses:3,shareProgress:true}),200);
    const first=check(await post('homework_handoff',{visitId:completed.id}),201);
    const acknowledged=check(await patch(first,'acknowledged'),200);
    const exportScope=(record:any,kind:string,actor=manager,workspace=tenantId,version=record.version)=>
      req('GET',path+'/practice-export-scope?'+new URLSearchParams({id:record.id,kind,expectedVersion:String(version)}),actor,undefined,workspace);
    const signature=await exportScope(acknowledged,'homework_handoff');
    assert.equal(signature.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(signature,200),{id:acknowledged.id,version:acknowledged.version,kind:'homework_handoff'});
    check(await exportScope(acknowledged,'homework_handoff',member),404);
    check(await exportScope(acknowledged,'homework_handoff',outsider,outsider.currentTenantId),404);
    check(await exportScope(acknowledged,'homework_handoff',manager,tenantId,acknowledged.version-1),404);
    const freshV2=await publish('quiet-practice',2,'Early correction draft.'),foreignTopic=await publish('different-topic',1,'Wrong practice topic.');
    const correction=(handoff=acknowledged,edition=freshV2)=>({visitId:completed.id,visitVersion:completed.version,handoffId:handoff.id,
      handoffVersion:handoff.version,editionId:edition.id,editionVersion:edition.version,reason:'incorrect_practice',managerVerified:true});
    const correct=(data=correction(),actor=manager,workspace=tenantId)=>req('POST',path,actor,
      {kind:'homework_correction',title:'Practice correction addendum',data},workspace);
    check(await correct(),409);
    const withdrawn=check(await patch(acknowledged,'withdrawn',{withdrawalReason:'record_error'}),200);
    check(await exportScope(acknowledged,'homework_handoff'),404);
    check(await exportScope(withdrawn,'homework_handoff'),404);
    const v3=await publish('quiet-practice',3,'Corrected owner-safe instruction.', 'https://vimeo.com/123456');
    check(await correct(correction(withdrawn),member),403);
    check(await correct(correction(withdrawn),outsider,outsider.currentTenantId),404);
    check(await correct({...correction(withdrawn,v3),managerVerified:false}),400);
    check(await correct({...correction(withdrawn,v3),visitVersion:completed.version+1}),409);
    check(await correct({...correction(withdrawn,v3),editionVersion:v3.version+1}),409);
    check(await correct(correction(withdrawn,foreignTopic)),409);
    check(await correct(correction(withdrawn,freshV2)),409);
    const run=await Promise.all([correct(correction(withdrawn,v3)),correct(correction(withdrawn,v3))]);
    assert.deepEqual(run.map(x=>x.statusCode).sort(),[201,409]);
    const receipt=run.find(x=>x.statusCode===201)!.json();
    assert.equal(receipt.data.originalEdition,1);
    assert.equal(receipt.data.correctedEdition,3);
    assert.deepEqual(check(await exportScope(receipt,'homework_correction'),200),{
      id:receipt.id,version:receipt.version,kind:'homework_correction'});
    check(await exportScope(receipt,'homework_handoff'),404);
    check(await exportScope(receipt,'homework_correction',member),404);
    assert.equal(receipt.data.practiceInstructions,'Corrected owner-safe instruction.');
    assert.equal(receipt.data.publicVideo,'https://vimeo.com/123456');
    assert.doesNotMatch(JSON.stringify(receipt),/Private handoff|Private location|Private trainer|Historical owner report summary|observedAttempts/);
    check(await post('homework_handoff',{visitId:completed.id}),409);
    check(await req('PATCH',path+'/'+receipt.id,manager,{title:'Attempt an edit',expectedVersion:receipt.version}),400);
    const [untouched]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,completed.id));
    assert.deepEqual(untouched.data,completed.data);
    assert.equal(untouched.version,completed.version);
    assert.equal(untouched.data.homeworkInstructionsSnapshot,'Historical owner-safe instructions.');
    assert.equal(untouched.data.observedSuccesses,3);
    const [original]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,withdrawn.id));
    assert.deepEqual(original.data,withdrawn.data);
    const [oldMaterial]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,v1.id));
    assert.deepEqual(oldMaterial.data,v1.data);
    assert.equal(check(await req('GET',path,member),200).records.some((row:any)=>row.kind==='homework_correction'),false);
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
