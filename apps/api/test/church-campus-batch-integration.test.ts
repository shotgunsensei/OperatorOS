import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Multi-campus batch creates exact selected recurring services with independent version and exception results',async()=>{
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
    const secondVersion=v2;const exception=(seriesId:string,date:string,mode:'skip'|'override',time='',location='')=>post('church_series_exception','One-date exception',{seriesId,date,mode,time,location});
    const override=check(await exception(early.id,second,'override','10:30','Side Hall'),201);
    check(await exception(early.id,third,'skip'),201);
    const original=check(await call('/preview',{seriesId:westSeries.id,date:first}),200).review;const existing=check(await call('/materialize',{seriesId:westSeries.id,date:first,digest:original.digest}),200);
    const draft={seriesIds:[early.id,westSeries.id],from:first,through:fourth};
    check(await call('/batch/review',draft,staff),403);check(await call('/batch/review',draft,outsider),404);
    const preview=check(await call('/batch/review',draft),200).review;assert.equal(preview.occurrences.length,8);
    const locate=(v:any,seriesId:string,date:string)=>v.occurrences.find((o:any)=>o.seriesId===seriesId&&o.date===date);
    assert.equal(locate(preview,early.id,first).review.versionId,v1.id);assert.equal(locate(preview,early.id,second).review.versionId,secondVersion.id);assert.equal(locate(preview,early.id,second).review.exceptionId,override.id);assert.equal(locate(preview,early.id,second).review.time,'10:30');assert.match(locate(preview,early.id,third).reason,/skips/);assert.equal(locate(preview,westSeries.id,first).existingServiceId,existing.serviceId);assert.equal(locate(preview,westSeries.id,second).review.timeZone,'America/Phoenix');
    const selected=[{seriesId:early.id,date:second},{seriesId:westSeries.id,date:second},{seriesId:early.id,date:fourth}];
    const command={...draft,requestId:randomUUID(),digest:preview.digest,selected,confirmed:true};
    check(await call('/batch/closure/confirm',{...command,selected:[{seriesId:early.id,date:first},{seriesId:early.id,date:second}]}),409);
    check(await call('/batch/confirm',{...command,selected:[{seriesId:early.id,date:third}]}),409);
    const changed=check(await version(early.id,fourth,'11:00','New effective service'),201);
    check(await call('/batch/confirm',command),409);
    const fresh=check(await call('/batch/review',draft),200).review;assert.equal(locate(fresh,early.id,fourth).review.versionId,changed.id);const updated={...command,digest:fresh.digest};
    const [firstWrite,secondWrite]=await Promise.all([call('/batch/confirm',updated),call('/batch/confirm',updated)]);const receipt=check(firstWrite,200).receipt;assert.deepEqual(check(secondWrite,200).receipt,receipt);assert.equal(receipt.entries.length,3);assert(receipt.entries.every((e:any)=>e.currentStatus==='planned'));
    check(await call('/batch/confirm',{...updated,selected:selected.slice(0,1)}),409);
    const get=(path:string,user=owner)=>app.inject({method:'GET',url:self+path,headers:headers(user)});
    check(await get('/batch/receipt/'+command.requestId,outsider),404);check(await get('/batch/history',staff),403);
    const current=check(await list(),200).records;assert.equal(current.filter((r:any)=>r.kind==='service').length,4);assert(current.some((r:any)=>r.id===existing.serviceId&&r.status==='planned'));assert(!current.some((r:any)=>r.id===receipt.id));
    const target=receipt.entries[0];const targetRow=current.find((r:any)=>r.id===target.serviceId);check(await patch(targetRow,'cancelled'),200);
    const reloaded=check(await get('/batch/history'),200).receipts[0];assert.equal(reloaded.entries.find((e:any)=>e.serviceId===target.serviceId).currentStatus,'cancelled');assert.equal(reloaded.entries.length,3);
    const closurePreview=check(await call('/batch/review',draft),200).review;
    const closure={...draft,requestId:randomUUID(),digest:closurePreview.digest,selected:[{seriesId:early.id,date:first},{seriesId:westSeries.id,date:third}],confirmed:true};
    check(await call('/batch/closure/confirm',closure,staff),403);
    check(await call('/batch/closure/confirm',{...closure,selected:[{seriesId:early.id,date:second}]}),409);
    check(await call('/batch/closure/confirm',{...closure,digest:preview.digest}),409);
    const [c1,c2]=await Promise.all([call('/batch/closure/confirm',closure),call('/batch/closure/confirm',closure)]);
    const closed=check(c1,200).receipt;assert.deepEqual(check(c2,200).receipt,closed);
    assert.equal(closed.entries.length,2);assert(closed.entries.every((e:any)=>e.currentStatus==='recorded'));
    check(await call('/batch/closure/confirm',{...closure,selected:closure.selected.slice(0,1)}),409);
    check(await call('/batch/confirm',closure),409);
    check(await get('/batch/closure/receipt/'+closure.requestId,outsider),404);
    check(await get('/batch/closure/history',staff),403);
    check(await call('/preview',{seriesId:early.id,date:first}),409);
    const after=check(await list(),200).records;
    assert.equal(after.filter((r:any)=>r.kind==='service').length,4);assert(after.some((r:any)=>r.id===existing.serviceId&&r.status==='planned'));assert(after.some((r:any)=>r.id===override.id&&r.status==='recorded'));
    const exceptionRow=after.find((r:any)=>r.id===closed.entries[0].exceptionId);assert.equal(exceptionRow.data.mode,'skip');
    check(await patch(exceptionRow,'withdrawn'),200);
    const restored=check(await get('/batch/closure/history'),200).receipts[0];
    assert.equal(restored.entries[0].currentStatus,'withdrawn');assert.equal(restored.entries[1].currentStatus,'recorded');
    const changes={choices:[{seriesId:early.id,date:day(5),time:'12:15',location:'Annex'},{seriesId:westSeries.id,date:day(5),time:'14:00',location:'West hall'}]};
    check(await call('/batch/override/review',changes,staff),403);
    check(await call('/batch/override/review',{choices:[{...changes.choices[0],date:second}]}),409);
    check(await call('/batch/override/review',{choices:[{...changes.choices[0],date:third}]}),409);
    const planned=check(await call('/batch/override/review',changes),200);
    assert.equal(planned.entries.length,2);
    const cmd={...changes,digest:planned.digest,requestId:randomUUID(),confirmed:true};
    check(await call('/batch/override/confirm',{...cmd,choices:[{...changes.choices[0],time:'12:30'},changes.choices[1]]}),409);
    const saved=check(await call('/batch/override/confirm',cmd),200);
    assert.deepEqual(check(await call('/batch/override/confirm',cmd),200),saved);
    for(const choice of changes.choices){const occurrence=check(await call('/preview',{seriesId:choice.seriesId,date:choice.date}),200).review;
      assert.equal(occurrence.time,choice.time);assert.equal(occurrence.location,choice.location);assert.ok(occurrence.exceptionId);}
    assert.equal(check(await list(),200).records.filter((r:any)=>r.kind==='service').length,4);
    // Resolve a spring DST gap without creating the underlying service.
    const spring=new Date(Date.UTC(new Date().getUTCFullYear()+1,2,1));
    spring.setUTCDate(1+((7-spring.getUTCDay())%7)+7);
    const springDate=spring.toISOString().slice(0,10);
    const daylightSeries=check(await series(main.id,'DST weekly'),201);
    check(await version(daylightSeries.id,first,'02:30','DST service'),201);
    check(await call('/preview',{seriesId:daylightSeries.id,date:springDate}),409);
    const daylight={choices:[{seriesId:daylightSeries.id,date:springDate,time:'03:30',location:'Main Hall'}]};
    const safe=check(await call('/batch/override/review',daylight),200);
    assert.equal(safe.entries[0].priorClockInstants,0);
    check(await call('/batch/override/confirm',{...daylight,digest:safe.digest,requestId:randomUUID(),confirmed:true}),200);
    assert.equal(check(await call('/preview',{seriesId:daylightSeries.id,date:springDate}),200).review.time,'03:30');
    // The actual future materialized occurrence may change without altering its recurring provenance.
    const source=check(await list(),200).records.find((r:any)=>r.id===existing.serviceId);
    const edit={serviceId:source.id,serviceVersion:source.version,time:'13:30',location:'West annex',durationMinutes:90};
    check(await call('/materialized-edit/review',edit,staff),403);check(await call('/materialized-edit/review',edit,outsider),404);
    const initial=check(await call('/materialized-edit/review',edit),200).review;
    const openRole=check(await post('coverage','Pristine open role',{serviceId:source.id,assignment:'',handoff:'',volunteerId:''}),201);
    const editCmd={...edit,requestId:randomUUID(),digest:initial.digest,confirmed:true};
    check(await call('/materialized-edit/confirm',editCmd),409);
    const exact=check(await call('/materialized-edit/review',edit),200).review;assert.equal(exact.openRoles,1);
    const final={...editCmd,digest:exact.digest},editRace=await Promise.all([call('/materialized-edit/confirm',final),call('/materialized-edit/confirm',final)]);
    const result=check(editRace[0],200).receipt;assert.deepEqual(check(editRace[1],200).receipt,result);
    const reopened=check(await get('/materialized-edit/receipt/'+final.requestId),200).receipt;assert.deepEqual(reopened,result);
    const records=check(await list(),200).records,revised=records.find((r:any)=>r.id===source.id);
    assert.equal(revised.version,source.version+1);assert.equal(revised.data.time,'13:30');assert.equal(revised.data.location,'West annex');assert.equal(revised.data.durationMinutes,'90');
    for(const field of ['date','recurringSeriesId','recurringCampusId','recurringVersionId','recurringDate'])assert.equal(revised.data[field],source.data[field]);
    assert.equal(records.find((r:any)=>r.id===openRole.id).version,openRole.version);
    check(await call('/preview',{seriesId:westSeries.id,date:first}),409);
    check(await post('service_blocker','Actual linked readiness dependency',{serviceId:source.id,owner:'AV',due:first,detail:'Internal fixture review',decision:''}),201);
    check(await call('/materialized-edit/review',{...edit,serviceVersion:revised.version,time:'14:00'}),409);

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
