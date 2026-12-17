import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {buildPetRoomUsage} from '../../web/src/components/industry/pet-room-usage-report.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed managed room booking evidence agrees with exact turnaround rejection and excludes private fields',async()=>{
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
    const house=await post('household','Synthetic household',{handoff:'PRIVATE household contact note'});
    const firstPet=await post('pet_profile','Practice dog',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const secondPet=await post('pet_profile','Second dog',{householdId:house.id,species:'Dog',handling:''});
    const room=await post('pet_room','Managed synthetic room',{roomLabel:'Managed synthetic room',capacity:1,turnaroundMinutes:15});
    const day='2027-06-10';
    const payload=(petId:string,startTime:string,title:string)=>({kind:'service_booking',title,
      data:{petId,roomId:room.id,date:day,startTime,duration:30,location:'Managed synthetic room',
        staff:'PRIVATE Worker Name',instruction:'PRIVATE care note',followUp:''}});
    const visit=check(await req('POST',ops,manager,payload(firstPet.id,'09:00','First room booking')),201);
    const blocked=await req('POST',ops,manager,payload(secondPet.id,'09:40','Buffer overlap'));
    check(blocked,409);assert.match(blocked.body,/at capacity during the visit or its turnaround/);
    const adjacent=check(await req('POST',ops,manager,payload(secondPet.id,'09:45','Exactly adjacent after buffer')),201);
    const omitted=check(await req('POST',ops,manager,payload(firstPet.id,'10:45','Cancelled booking')),201);
    await patch(omitted,{status:'cancelled'});
    const roomCheck=(startTime:string,extra:Record<string,string>={},actor=manager,workspace=tenantId)=>req('GET',
      ops+'/reschedule-room-check?'+new URLSearchParams({visitId:visit.id,expectedVersion:String(visit.version),
        roomId:room.id,date:day,startTime,duration:'30',...extra}),actor,undefined,workspace);
    const fitting=await roomCheck('10:30');
    assert.equal(fitting.headers['cache-control'],'private, no-store');
    assert.equal(check(fitting,200).state,'fits_recorded_capacity');
    assert.doesNotMatch(fitting.body,/PRIVATE|Worker|petId|household|note|location|package|title/);
    assert.equal(check(await roomCheck('09:40'),200).state,'at_capacity');
    assert.equal(check(await roomCheck('23:40'),200).state,'does_not_fit_day');
    check(await roomCheck('09:00',{expectedVersion:'999'}),404);
    check(await roomCheck('09:00',{},viewer),404);
    check(await roomCheck('09:00',{},otherManager,otherManager.currentTenantId),404);
    const own=check(await req('GET',ops),200);
    assert.equal(own.capabilities.manager,true);
    const {days}=buildPetRoomUsage(room,own.records,{from:day,through:day,start:'09:30',end:'10:00'});
    assert.deepEqual(days[0].blocks.map(block=>[block.id,block.version,block.title,block.serviceFrom,block.serviceThrough,
      block.turnaroundThrough,block.serviceInWindow,block.turnaroundInWindow,block.turnaroundMinutesAtCapacity]),[
      [visit.id,1,'First room booking','09:00','09:30','09:45',0,15,15],
      [adjacent.id,1,'Exactly adjacent after buffer','09:45','10:15','10:30',15,0,0]]);
    assert.doesNotMatch(JSON.stringify(days[0].blocks),/PRIVATE|petId|household|care|location|staff|package/);
    assert.equal(check(await req('GET',ops,viewer),200).capabilities.manager,false);
    const alien=check(await req('GET',ops,otherManager,undefined,otherManager.currentTenantId),200);
    assert.equal(alien.records.some((row:any)=>row.id===visit.id||row.id===room.id),false);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,visit.id));
    assert.equal(unchanged.version,visit.version);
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
