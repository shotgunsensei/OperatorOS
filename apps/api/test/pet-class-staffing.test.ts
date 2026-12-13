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

test('signed Pet trainer staffing reserves no seat and blocks exact overlapping schedules',async()=>{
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
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const date='2027-06-10';
    const worker=await post('worker_qualification','Synthetic trainer',{workerId:workerAccount.id,effectiveFrom:date,validThrough:'2027-06-30'});
    const classSeries=async(classLabel:string,startTime:string)=>{
      const series=await post('class_series',classLabel,{classLabel,startsOn:date,startTime,duration:45,capacity:2,sessions:2,timeZone:'America/New_York'});
      await patch(series,{status:'published'});
      return check(await req('GET',ops),200).records.find((row:any)=>row.kind==='group_class'&&row.data.seriesId===series.id&&row.data.date===date);
    };
    const first=await classSeries('Synthetic first session','09:00');
    const second=await classSeries('Synthetic overlapping session','09:30');
    const exact=(cls:any,version=cls.version)=>({classId:cls.id,classVersion:version});
    const url=(cls:any,version=cls.version)=>ops+'/class-staffing?'+new URLSearchParams({classId:cls.id,classVersion:String(version)});
    const endpoint=ops+'/class-staffing';
    const confirm=(cls:any,qualificationVersion=worker.version,actor=manager)=>req('POST',endpoint,actor,{
      ...exact(cls),action:'confirm',qualificationId:worker.id,qualificationVersion});
    check(await req('GET',url(first),otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url(first),viewer)).statusCode));
    check(await req('GET',url(first),otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',url(first,999)),409);
    const initial=await req('GET',url(first));
    assert.equal(initial.headers['cache-control'],'private, no-store');
    assert.equal(check(initial,200).state,'unconfirmed');
    check(await confirm(first,worker.version+1),409);
    const legacy=await post('group_class','Synthetic legacy occurrence',{classLabel:'Synthetic legacy occurrence',date,startTime:'15:00',duration:30,capacity:1});
    assert.equal(check(await req('GET',url(legacy)),200).state,'unverified_time');
    check(await confirm(legacy),409);
    const race=await Promise.all([confirm(first),confirm(first)]);
    assert.deepEqual(race.map(x=>x.statusCode).sort(),[200,201]);
    const receipt=race[0].json();
    assert.equal(receipt.staffingId,race[1].json().staffingId);
    assert.equal(receipt.qualificationId,worker.id);
    assert.doesNotMatch(race[0].body,/workerId|email|household|trainerAccount/);
    check(await confirm(second),409);
    const home=await post('household','Synthetic household',{handoff:'PRIVATE handoff'});
    const pet=await post('pet_profile','Synthetic pet',{householdId:home.id,species:'Dog',handling:'PRIVATE handling'});
    const book=(startTime:string)=>req('POST',ops,manager,{kind:'service_booking',title:'Synthetic visit',data:{petId:pet.id,date,startTime,
      duration:30,staff:workerAccount.name,workerQualificationId:worker.id,location:'Synthetic location',instruction:'',followUp:''}});
    check(await book('09:15'),409);
    check(await book('09:45'),201);
    const release={...exact(first),action:'release',staffingId:receipt.staffingId};
    const releases=await Promise.all([req('POST',endpoint,manager,release),req('POST',endpoint,manager,release)]);
    assert.deepEqual(releases.map(x=>x.statusCode).sort(),[200,201]);
    assert.equal(check(await req('GET',url(first)),200).state,'unconfirmed');
    check(await book('09:00'),201);
    check(await confirm(first),409);
    check(await confirm(second),409); // Overlaps the legitimate 09:45 visit, not the released claim.
    const records=check(await req('GET',ops),200).records;
    assert.equal(records.some((row:any)=>row.kind==='class_enrollment'||String(row.kind).startsWith('private_class_staffing')),false);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,first.id));
    assert.deepEqual(unchanged.data,first.data);
    assert.equal(unchanged.version,first.version);
    const ledger=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:private_class_staffing','industry_v1:private_class_staffing_release'])));
    assert.equal(ledger.length,2);
    assert.equal(ledger.find(row=>row.status==='confirmed')?.id,receipt.staffingId);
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
