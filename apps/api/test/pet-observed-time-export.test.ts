import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {timeSnapshotCsv} from '../../web/src/components/industry/pet-observed-time-csv.js';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed operational visit-time snapshots freeze exact evidence and exclude contradictions without payroll',async()=>{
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
    const household=await post('household','Synthetic home',{handoff:'PRIVATE contact'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const qualification=await post('worker_qualification','Assigned manager test',{workerId:manager.id,effectiveFrom:'2027-06-01',validThrough:'2027-06-30'});
    const day='2027-06-10';
    const visit=(date:string,startTime:string)=>post('service_booking','PRIVATE booking',{petId:pet.id,date,startTime,
      duration:30,staff:manager.name,location:'PRIVATE address',instruction:'PRIVATE instructions',followUp:'',workerQualificationId:qualification.id});
    const finish=async(date:string,time:string,open:string,close:string)=>{
      const booked=await visit(date,time);
      const arrived=await patch(booked,{status:'arrived'});
      const complete=await patch(arrived,{status:'completed',data:{followUp:'PRIVATE follow-up'}});
      // Deterministic synthetic observed times: start/finish normally use the DB clock.
      await db.update(moduleWorkflowItems).set({data:{...complete.data,actualArrivedAt:open,actualCompletedAt:close}})
        .where(eq(moduleWorkflowItems.id,complete.id));
      return complete;
    };
    const first=await finish(day,'09:00',day+'T09:00:00.000Z',day+'T09:30:01.250Z');
    await patch(await visit(day,'11:00'),{status:'arrived'}); // Missing finish.
    const data={workerId:manager.id,from:day,through:day,reviewIntentId:randomUUID()};
    const save=(input:Record<string,unknown>=data,actor=manager,workspace=tenantId)=>
      req('POST',ops,actor,{kind:'visit_time_export_review',title:'Operational visit-time receipt',data:input},workspace);
    check(await save(data,viewer),403);
    check(await save(data,otherManager,otherManager.currentTenantId),404);
    check(await save({...data,workerId:otherManager.id}),404);
    check(await save({...data,through:'2027-06-26'}),409);
    check(await save({...data,snapshotJson:'fake'}),409);
    const race=await Promise.all([save(),save()]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const frozen=race.find(r=>r.statusCode===201)!.json();
    assert.equal(frozen.data.state,'recorded');assert.equal(frozen.data.reviewedBy,manager.id);
    assert.deepEqual(JSON.parse(frozen.data.snapshotJson),[[day,1,1801250,1]]);
    const readback=check(await req('GET',ops),200);
    assert.equal(readback.capabilities.manager,true);
    const exact=readback.records.filter((row:any)=>row.kind==='visit_time_export_review'&&row.data.reviewIntentId===data.reviewIntentId);
    assert.equal(exact.length,1);
    assert.deepEqual([exact[0].id,exact[0].tenantId,exact[0].version,exact[0].status,exact[0].data.workerId,exact[0].data.from,exact[0].data.through],
      [frozen.id,tenantId,1,'recorded',manager.id,day,day]);
    const foreign=check(await req('GET',ops,otherManager,undefined,otherManager.currentTenantId),200);
    assert.equal(foreign.records.some((row:any)=>row.id===frozen.id),false);
    const scoped=(patch:Record<string,string>={},actor=manager,workspace=tenantId)=>req('GET',ops+'/visit-time-export-scope?'+
      new URLSearchParams({id:frozen.id,expectedVersion:String(frozen.version),workerId:manager.id,from:day,through:day,...patch}),
      actor,undefined,workspace);
    const verified=await scoped();
    assert.equal(verified.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(verified,200),{id:frozen.id,version:frozen.version,from:day,through:day,state:'recorded',
      snapshotJson:frozen.data.snapshotJson,unplaced:0});
    check(await scoped({expectedVersion:String(frozen.version+1)}),404);
    check(await scoped({workerId:viewer.id}),404);
    check(await scoped({through:'2027-06-11'}),404);
    check(await scoped({},otherManager,otherManager.currentTenantId),404);
    check(await scoped({},viewer),404);
    const csv=timeSnapshotCsv(frozen.data.snapshotJson);
    assert.equal(csv,'service_date,verified_visits,whole_observed_minutes,remaining_observed_milliseconds,excluded_visits\r\n2027-06-10,1,30,1250,1\r\n');
    assert.doesNotMatch(csv!,/PRIVATE|Synthetic Moss|payroll|[a-f0-9-]{36}/);
    check(await req('PATCH',ops+'/'+frozen.id,manager,{title:'Replace history',expectedVersion:frozen.version}),409);
    assert.equal(check(await req('GET',ops,viewer),200).records.some((row:any)=>row.kind==='visit_time_export_review'),false);
    const empty=check(await save({...data,from:'2027-06-14',through:'2027-06-14',reviewIntentId:randomUUID()}),201);
    assert.equal(empty.data.state,'empty');assert.equal(timeSnapshotCsv(empty.data.snapshotJson),null);
    // An overlapping observed interval on a different recorded service date still invalidates this date's time.
    await finish('2027-06-09','12:00',day+'T09:15:00.000Z',day+'T10:00:00.000Z');
    const changed=check(await save({...data,reviewIntentId:randomUUID()}),201);
    assert.equal(changed.data.state,'unknown');
    assert.notEqual(changed.data.evidenceDigest,frozen.data.evidenceDigest);
    assert.deepEqual(JSON.parse(changed.data.snapshotJson),[[day,0,0,2]]);
    assert.equal(timeSnapshotCsv(changed.data.snapshotJson),null);
    const [stillFrozen]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,frozen.id));
    assert.equal(stillFrozen.data.snapshotJson,frozen.data.snapshotJson);
    assert.equal(check(await scoped(),200).snapshotJson,frozen.data.snapshotJson);
    assert.equal(stillFrozen.data.evidenceDigest,frozen.data.evidenceDigest);
    const [unchangedVisit]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,first.id));
    assert.equal(unchangedVisit.version,first.version);
    assert.equal(unchangedVisit.data.actualCompletedAt,day+'T09:30:01.250Z');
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
