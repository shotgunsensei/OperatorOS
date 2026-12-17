import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed manager schedule moves persist once under a race; old planned date and authority attempt remain historical',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const now=new Date();
    const day=(offset:number)=>new Date(now.getTime()+offset*86_400_000).toISOString().slice(0,10);
    const permit=expectStatus(await add('permit','Synthetic scheduled permit',{projectId:project.id,authority:'Recorded synthetic authority',
      number:'',nextDate:day(2),note:''}),201);
    const inspection=expectStatus(await add('inspection','Scheduled structural check',{permitId:permit.id,date:day(2),inspector:'',result:''}),201);
    const prior=expectStatus(await add('inspection_attempt','Earlier authority visit',{inspectionId:inspection.id,occurred:day(-1),inspector:'Synthetic inspector',
      outcome:'corrections_required',findings:'Synthetic bracket needs recheck.',correctionDue:day(1),reference:'AUTH-VISIT-SYN-1'}),201);
    const path='/projects/'+project.id+'/inspections/'+inspection.id+'/schedule-moves';
    const invalid='/projects/'+neighborJob.id+'/inspections/'+inspection.id+'/schedule-moves';
    const view=expectStatus(await call(owner,'GET',path),200);
    assert.equal(view.current.date,day(2));
    assert.equal(view.current.authorityRecord.reference,'AUTH-VISIT-SYN-1');
    expectStatus(await call(other,'GET',path),404);
    expectStatus(await call(staff,'GET',path),404);
    const windows=[{startsAt:day(3)+'T10:00:00.000Z',endsAt:day(3)+'T11:00:00.000Z'},
      {startsAt:day(3)+'T11:00:00.000Z',endsAt:day(3)+'T12:00:00.000Z'}];
    const comparison={assigneeId:staff.id,expectedVersion:inspection.version,expectedPermitVersion:permit.version,expectedDate:day(2),
      expectedAuthorityAttemptId:prior.id,expectedAuthorityAttemptVersion:prior.version,windows};
    const compare=path+'/compare';
    await db.insert(moduleWorkflowItems).values({tenantId:owner.currentTenantId,moduleSlug:'permit-warranty',itemType:'construction_crew_dispatch_v1',
      title:'Synthetic active crew assignment',status:'acknowledged',createdByUserId:owner.id,data:{assigneeId:staff.id,projectId:neighborJob.id,...windows[0]}});
    for(let i=0;i<2;i++){
      const checked=expectStatus(await call(owner,'POST',compare,comparison),200);
      assert.deepEqual(checked.windows.map((w:{status:string;crew:number})=>[w.status,w.crew]),[['overlap',1],['no_recorded_overlap',0]]);
      assert.deepEqual(checked.scope,{projectId:project.id,inspectionId:inspection.id,assigneeId:staff.id,
        inspectionVersion:inspection.version,permitVersion:permit.version,authorityAttemptId:prior.id,authorityAttemptVersion:prior.version});
      assert.equal(checked.currentDate,day(2));
      assert.equal(checked.holdsCreated,0);
      assert.equal(checked.authorityBookingVerified,false);
    }
    expectStatus(await call(staff,'POST',compare,comparison),404);
    expectStatus(await call(other,'POST',compare,comparison),404);
    expectStatus(await call(owner,'POST',invalid+'/compare',comparison),404);
    expectStatus(await call(owner,'POST',compare,{...comparison,expectedAuthorityAttemptVersion:prior.version+1}),409);
    expectStatus(await call(owner,'POST',compare,{...comparison,windows:[windows[0],windows[0]]}),409);
    const move={requestId:randomUUID(),expectedVersion:inspection.version,expectedPermitVersion:permit.version,expectedDate:day(2),expectedAuthorityAttemptId:prior.id,newDate:day(4),
      reason:'Internal crew became unavailable. Authority rebooking is not confirmed.'};
    expectStatus(await call(staff,'POST',path,move),403);
    expectStatus(await call(owner,'POST',invalid,move),404);
    expectStatus(await call(other,'POST',path,move),404);
    expectStatus(await call(owner,'POST',path,{...move,expectedPermitVersion:permit.version+1}),409);
    expectStatus(await call(owner,'POST',path,{...move,newDate:day(-2)}),409);
    expectStatus(await call(owner,'POST',path,{...move,expectedAuthorityAttemptId:null}),409);
    const direct=(id:string,payload:Record<string,unknown>)=>call(owner,'PATCH','/industry-operations/'+id,payload);
    const editDate=await direct(inspection.id,{expectedVersion:inspection.version,data:{date:day(5)}});
    assert.match(editDate.body,/reviewed inspection schedule move/);
    assert.ok([400,409].includes(editDate.statusCode),editDate.body);
    const bundled=await direct(inspection.id,{expectedVersion:inspection.version,status:'failed',data:{date:day(5),result:'Bypass attempt'}});
    assert.match(bundled.body,/reviewed inspection schedule move/);
    assert.ok([400,409].includes(bundled.statusCode),bundled.body);
    const next={...move,requestId:randomUUID(),newDate:day(6)};
    const race=await Promise.all([call(owner,'POST',path,move),call(owner,'POST',path,next)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const winner=race[0].statusCode===201?move:next;
    const record=race.find(r=>r.statusCode===201)!.json().move;
    assert.equal(record.originalDate,day(2));
    assert.equal(record.newDate,winner.newDate);
    assert.equal(record.inspectionVersionBefore,inspection.version);
    assert.equal(record.inspectionVersionAfter,inspection.version+1);
    assert.equal(record.authorityRecord.reference,'AUTH-VISIT-SYN-1');
    assert.equal(record.authorityRecord.id,prior.id);
    assert.equal(record.authorityBookingRecorded,false);
    assert.equal(expectStatus(await call(owner,'POST',path,winner),200).move.id,record.id);
    expectStatus(await call(owner,'POST',compare,comparison),409);
    const after=expectStatus(await call(owner,'GET',path),200);
    assert.equal(after.current.date,winner.newDate);
    assert.equal(after.history.length,1);
    assert.equal(after.history[0].id,record.id);
    const all=expectStatus(await call(owner,'GET','/industry-operations'),200).records as Array<{id:string;data:{date?:string;reference?:string};status:string}>;
    assert.equal(all.find(row=>row.id===inspection.id)?.data.date,winner.newDate);
    assert.equal(all.find(row=>row.id===inspection.id)?.status,'scheduled');
    assert.equal(all.find(row=>row.id===prior.id)?.data.reference,'AUTH-VISIT-SYN-1');
    expectStatus(await call(owner,'PATCH','/industry-operations/'+record.id,{expectedVersion:1,title:'Rewrite history'}),404);
    const renamed=expectStatus(await direct(inspection.id,{expectedVersion:record.inspectionVersionAfter,title:'Valid unrelated title edit'}),200);
    assert.equal(renamed.title,'Valid unrelated title edit');
    const before=expectStatus(await add('inspection','Separate existing reinspection flow',{permitId:permit.id,date:day(3),inspector:'',result:''}),201);
    const failed=expectStatus(await direct(before.id,{expectedVersion:before.version,status:'failed',data:{result:'Synthetic existing failure'}}),200);
    const scheduled=expectStatus(await direct(before.id,{expectedVersion:failed.version,status:'scheduled',data:{date:day(8)}}),200);
    assert.equal(scheduled.status,'scheduled');
    assert.equal(scheduled.data.date,day(8));
    const permitFollow=expectStatus(await direct(permit.id,{expectedVersion:permit.version,data:{nextDate:day(9)}}),200);
    assert.equal(permitFollow.data.nextDate,day(9));
  }finally{
    await app.close();
    if(membership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
