import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Campus weekly versions and one-date overrides create exactly one reviewed service without rewriting coverage receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-campus-schedule-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId:module.id,accessLevel:'user'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/campus-schedule';
    const call=(path:string,payload:Record<string,unknown>,user=owner)=>app.inject({
      method:'POST',url:self+path,headers:headers(user),payload});
    const candidate=new Date(Date.now()+14*86_400_000);
    candidate.setUTCDate(candidate.getUTCDate()+((7-candidate.getUTCDay())%7));
    const day=(weeks:number)=>new Date(candidate.getTime()+weeks*7*86_400_000).toISOString().slice(0,10);
    const first=day(0),second=day(1),third=day(2),fourth=day(3);
    const campus=(title:string,code:string,timeZone:string,user=owner)=>post('church_campus',title,{code,timeZone},user);
    check(await campus('Forbidden','NO','America/New_York',staff),403);
    const main=check(await campus('Main','MAIN','America/New_York'),201);
    check(await campus('Duplicate','MAIN','America/Chicago'),409);
    const west=check(await campus('West','WEST','America/Phoenix'),201);
    const series=(campusId:string,title:string,user=owner)=>post('church_service_series',title,{campusId},user);
    check(await series(main.id,'Foreign',outsider),404);
    const early=check(await series(main.id,'Main weekly'),201),westSeries=check(await series(west.id,'West weekly'),201);
    const version=(seriesId:string,effectiveFrom:string,time:string,serviceName:string)=>post('church_series_version','Immutable version',
      {seriesId,effectiveFrom,weeklyDay:'0',time,location:'Main Hall',serviceName});
    const v1=check(await version(early.id,first,'09:00','Morning service'),201);
    const v2=check(await version(early.id,second,'10:00','Later morning service'),201);
    check(await version(early.id,second,'11:00','Duplicate effective day'),409);
    check(await version(westSeries.id,first,'13:00','West weekly service'),201);
    const review=(seriesId:string,date:string,user=owner)=>call('/preview',{seriesId,date},user);
    check(await review(early.id,first,staff),403);
    check(await review(early.id,first,outsider),404);
    const regular=check(await review(early.id,first),200).review;
    assert.equal(regular.versionId,v1.id);
    assert.equal(regular.time,'09:00');
    assert.equal(check(await review(westSeries.id,first),200).review.timeZone,'America/Phoenix');
    assert.equal(check(await review(early.id,second),200).review.versionId,v2.id);
    const exception=(date:string,mode:'skip'|'override',time='',location='')=>post('church_series_exception','One-date exception',
      {seriesId:early.id,date,mode,time,location});
    check(await exception(first,'override','09:15','Side Hall'),201);
    check(await call('/materialize',{seriesId:early.id,date:first,digest:regular.digest}),409);
    const adjusted=check(await review(early.id,first),200).review;
    assert.equal(adjusted.time,'09:15');
    assert.equal(adjusted.location,'Side Hall');
    const input={seriesId:early.id,date:first,digest:adjusted.digest};
    const writes=await Promise.all([call('/materialize',input),call('/materialize',input)]);
    assert.deepEqual(writes.map(result=>result.statusCode).sort(),[200,409]);
    const saved=writes.find(result=>result.statusCode===200)!.json();
    assert.deepEqual(saved,{serviceId:saved.serviceId,campusId:main.id,seriesId:early.id,versionId:v1.id,
      exceptionId:adjusted.exceptionId,digest:adjusted.digest,date:first,time:'09:15'});
    check(await exception(first,'skip'),409);
    check(await post('service','Spoofed series provenance',{date:first,time:'10:00',location:'Hall',handoff:'',
      recurringCampusId:main.id,recurringSeriesId:early.id,recurringVersionId:v1.id,recurringDate:first}),409);
    const skip=check(await exception(third,'skip'),201);
    check(await review(early.id,third),409);
    check(await patch(skip,'withdrawn'),200);
    assert.equal(check(await review(early.id,third),200).review.time,'10:00');
    const volunteer=check(await post('volunteer','Synthetic volunteer',{team:'Audio',roleNotes:''}),201);
    const role=check(await post('coverage','Audio',{serviceId:saved.serviceId,volunteerId:'',assignment:'',handoff:''}),201);
    const assigned=check(await patch(role,'assigned',owner,{volunteerId:volunteer.id,assignment:'Synthetic volunteer'}),200);
    check(await patch(assigned,'confirmed'),200);
    const firstRead=check(await list(),200).records as Array<{id:string;kind:string;data:Record<string,unknown>}>;
    const receipts=firstRead.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===role.id);
    assert.ok(receipts.length>0);
    check(await version(early.id,fourth,'11:15','Fourth Sunday update'),201);
    const after=check(await list(),200).records as Array<{id:string;kind:string;data:Record<string,unknown>}>;
    assert.deepEqual(after.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===role.id),receipts);
    const existing=after.find(row=>row.id===saved.serviceId);
    assert.deepEqual(existing?.data,{date:first,time:'09:15',location:'Side Hall',handoff:'',
      recurringCampusId:main.id,recurringSeriesId:early.id,recurringVersionId:v1.id,recurringDate:first});
  } finally {
    await app.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
