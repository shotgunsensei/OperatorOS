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

test('signed Pet completing worker proposes one exact internal correction and independent manager approves without changing reports',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,workerAccount,otherWorker]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},
      {tenantId,userId:workerAccount.id,role:'member'},{tenantId,userId:otherWorker.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,actor:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,actor,
      {expectedVersion:row.version,...payload}),200);
    const household=await post('household','Synthetic home',{handoff:'PRIVATE household data'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const date=new Date().toISOString().slice(0,10),through=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const worker=await post('worker_qualification','Assigned account',{workerId:workerAccount.id,effectiveFrom:date,validThrough:through});
    const booked=await post('service_booking','Synthetic visit',{petId:pet.id,date,startTime:'09:00',duration:30,
      staff:workerAccount.name,location:'PRIVATE address',instruction:'PRIVATE note',followUp:'',workerQualificationId:worker.id});
    const arrived=await patch(booked,workerAccount,{status:'arrived'});
    const done=await patch(arrived,workerAccount,{status:'completed',data:{followUp:'PRIVATE follow-up',careWater:'offered',
      careActivity:'completed',careCondition:'settled',shareCareChecklist:true,ownerSummary:'Historical owner summary',careOutcome:'as_planned'}});
    const endpoint=ops+'/completed-care-handoff/correction',args={visitId:done.id,expectedVersion:done.version};
    const url=endpoint+'?'+new URLSearchParams({visitId:done.id,expectedVersion:String(done.version)});
    assert.equal((await app.inject(url)).statusCode,401);
    check(await req('GET',url,otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url,viewer)).statusCode));
    check(await req('GET',url,otherManager,undefined,otherManager.currentTenantId),404);
    const read=await req('GET',url,workerAccount);
    assert.equal(read.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(read,200).original,{water:'offered',activity:'completed',condition:'settled'});
    assert.doesNotMatch(read.body,/PRIVATE|Historical owner summary|workerId|household|notes/);
    const proposed={...args,action:'propose',field:'activity',value:'adapted',verified:true};
    check(await req('POST',endpoint,manager,proposed),404);
    check(await req('POST',endpoint,otherWorker,proposed),404);
    check(await req('POST',endpoint,workerAccount,{...proposed,value:'settled'}),400);
    check(await req('POST',endpoint,workerAccount,{...proposed,value:'completed'}),400);
    check(await req('POST',endpoint,workerAccount,{...proposed,expectedVersion:arrived.version}),404);
    const moduleWorker=(payload:Record<string,unknown>)=>app.inject({method:'POST',url:endpoint,payload,headers:{
      'x-tenant-id':tenantId,authorization:'Bearer '+signToken({userId:workerAccount.id,email:workerAccount.email,role:workerAccount.role,
        tokenVersion:workerAccount.tokenVersion,sessionType:'module',tenantId,moduleId:'pet-service-manager'})}});
    const race=await Promise.all([moduleWorker(proposed),moduleWorker(proposed)]);
    assert.deepEqual(race.map(x=>x.statusCode).sort(),[200,201]);
    const pending=race[0].json(),proposalId=pending.proposal.id;
    assert.deepEqual(race[1].json(),pending);
    assert.deepEqual(pending.proposal,{id:proposalId,field:'activity',original:'completed',corrected:'adapted'});
    assert.equal(pending.canApprove,false);
    const addendum=(id=proposalId,rev=done.version)=>endpoint+'?'+new URLSearchParams({
      visitId:done.id,expectedVersion:String(rev),ownerAddendumProposal:id});
    check(await req('GET',addendum()),404);
    const verification=check(await req('GET',url),200);
    assert.equal(verification.canApprove,true);assert.equal(verification.canPropose,false);
    const review={...args,action:'decide',proposalId,outcome:'approved'};
    check(await moduleWorker(review),404);
    check(await req('POST',endpoint,manager,{...review,proposalId:done.id}),404);
    const approvals=await Promise.all([req('POST',endpoint,manager,review),req('POST',endpoint,manager,review)]);
    assert.deepEqual(approvals.map(x=>x.statusCode).sort(),[200,201]);
    check(await req('POST',endpoint,manager,{...review,outcome:'declined'}),409);
    check(await moduleWorker({...proposed,field:'condition',value:'needs_followup'}),409);
    assert.equal(check(await req('GET',url,workerAccount),200).state,'approved');
    assert.equal(check(await req('GET',url),200).canDownloadOwnerAddendum,true);
    check(await req('GET',addendum(),workerAccount),404);
    check(await req('GET',addendum(),otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',addendum(done.id)),404);
    check(await req('GET',addendum(proposalId,arrived.version)),404);
    const download=await req('GET',addendum());
    assert.equal(download.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(download,200),{visitId:done.id,visitVersion:done.version,proposalId,content:
      'Visit checklist correction\nVisit date: '+date+'\nPlanned activity: Completed → Adapted\n'+
      'This addendum corrects one checklist observation. Keep the original visit report with it.\n'});
    assert.doesNotMatch(download.body,/PRIVATE|Historical owner summary|workerId|household|notes/);
    const records=check(await req('GET',ops,manager),200).records;
    assert.equal(records.some((row:any)=>String(row.kind).startsWith('private_care_correction')),false);
    check(await req('PATCH',ops+'/'+proposalId,manager,{expectedVersion:1,title:'Unsafe edit'}),404);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,done.id));
    assert.equal(unchanged.version,done.version);assert.deepEqual(unchanged.data,done.data);
    assert.equal(unchanged.data.careActivity,'completed');assert.equal(unchanged.data.shareCareChecklist,true);
    const saved=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:private_care_correction','industry_v1:private_care_correction_decision'])));
    assert.equal(saved.length,2);assert.doesNotMatch(JSON.stringify(saved.map(row=>row.data)),/PRIVATE|Historical owner summary/);
    const privateBooking=await post('service_booking','Synthetic unshared visit',{petId:pet.id,date,startTime:'10:00',duration:30,
      staff:workerAccount.name,location:'PRIVATE address',instruction:'',followUp:'',workerQualificationId:worker.id});
    const privateArrived=await patch(privateBooking,workerAccount,{status:'arrived'});
    const privateDone=await patch(privateArrived,workerAccount,{status:'completed',data:{followUp:'No follow-up needed.',careWater:'offered',
      careActivity:'completed',careCondition:'settled',shareCareChecklist:false}});
    const privateArgs={visitId:privateDone.id,expectedVersion:privateDone.version};
    const privateProposal=check(await moduleWorker({...proposed,...privateArgs}),201).proposal.id;
    const privateApproved=check(await req('POST',endpoint,manager,{...review,...privateArgs,proposalId:privateProposal}),201);
    assert.equal(privateApproved.canDownloadOwnerAddendum,false);
    check(await req('GET',endpoint+'?'+new URLSearchParams({visitId:privateDone.id,
      expectedVersion:String(privateDone.version),ownerAddendumProposal:privateProposal})),404);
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
