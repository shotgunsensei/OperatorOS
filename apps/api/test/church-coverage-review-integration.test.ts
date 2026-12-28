import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact campus coverage review reports only bounded unresolved roles and relevant proof without touching receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-role-qualification-disposable-only';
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
    const code='AUDIO-DESK';
    const nextSunday=new Date(Date.now()+14*86_400_000);
    nextSunday.setUTCDate(nextSunday.getUTCDate()+((7-nextSunday.getUTCDay())%7));
    const date=nextSunday.toISOString().slice(0,10);
    const after=(days:number)=>new Date(nextSunday.getTime()+days*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern fixture campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Synthetic services',{campusId:campus.id}),201);
    check(await post('church_series_version','Exact version',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',
      time:'23:30',durationMinutes:'90',location:'Synthetic hall',serviceName:'Sunday overnight'}),201);
    const schedule=(path:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+path,headers:headers(owner),payload});
    const preview=check(await schedule('/preview',{seriesId:series.id,date}),200).review;
    const serviceId=check(await schedule('/materialize',{seriesId:series.id,date,digest:preview.digest}),200).serviceId;
    const legacy=check(await post('service','No proven campus clock',{date,time:'23:30',durationMinutes:'90',location:'Legacy',handoff:''}),201);
    const slot=(title:string,qualificationCode=code)=>post('coverage',title,{serviceId,assignment:'',handoff:'',volunteerId:'',qualificationCode});
    const vacant=check(await slot('Open lights'),201);
    const proofNeeded=check(await slot('Sound confirmation'),201);
    const ending=check(await slot('Projection'),201);
    const robust=check(await slot('Well covered'),201);
    const operator=(title:string)=>post('volunteer',title,{team:'Audio',roleNotes:'PRIVATE-NOT-IN-REVIEW'});
    const first=check(await operator('First synthetic adult'),201),second=check(await operator('Second synthetic adult'),201);
    const third=check(await operator('Third synthetic adult'),201);
    const grant=(volunteerId:string,through:string,proofRef:string,exactCode=code)=>post('volunteer_qualification','Verified operational role qualification',{
      volunteerId,code:exactCode,from:after(-2),through,proofRef,adultAttestation:'verified',
    });
    const short=check(await grant(first.id,date,'QF-FIRSTSHORT'),201);
    const broad=check(await grant(first.id,after(4),'QF-FIRSTBROAD'),201);
    check(await grant(first.id,after(5),'QF-UNRELATED','DIFFERENT'),201);
    check(await grant(second.id,after(1),'QF-SECONDEND'),201);
    check(await grant(third.id,after(5),'QF-THIRDBROAD'),201);
    const assign=(record:{id:string;version:number},person:{id:string;title:string})=>patch(record,'assigned',staff,{volunteerId:person.id,assignment:person.title});
    const assigned=check(await assign(proofNeeded,first),200);
    const projection=check(await assign(ending,second),200);
    check(await patch(projection,'confirmed',staff),200);
    const good=check(await assign(robust,third),200);
    check(await patch(good,'confirmed',staff),200);
    const query=(user=owner,id=serviceId,version=1)=>app.inject({method:'GET',url:base+'/coverage-review?'+
      new URLSearchParams({serviceId:id,serviceVersion:String(version)}),headers:headers(user)});
    check(await query(staff),404);
    check(await query(outsider),404);
    check(await query(owner,serviceId,2),409);
    check(await query(owner,legacy.id),409);
    const initial=check(await query(),200);
    assert.deepEqual(initial.attention.find((row:{id:string})=>row.id===assigned.id).flags,['awaiting-confirmation']);
    const receipts=(body:{records:Array<{kind:string;data:Record<string,unknown>}>})=>body.records.filter(row=>row.kind==='coverage_receipt');
    const originals=receipts(check(await list(),200));
    assert.ok(originals.length>=3);
    check(await patch(broad,'revoked'),200);
    await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:slug,
      itemType:'industry_v1:volunteer_qualification',status:'verified',title:'Malformed legacy proof',
      data:{volunteerId:first.id,code,from:after(-2),through:'9999-02-30',proofRef:'QF-LEGACY'}});

    const result=await query();
    assert.equal(result.headers['cache-control'],'no-store');
    const review=check(result,200);
    assert.equal(review.campus,'Eastern fixture campus');
    assert.equal(review.timeZone,'America/New_York');
    assert.equal(review.from,date);
    assert.equal(review.through,after(1));
    const flags=Object.fromEntries(review.attention.map((row:{id:string;flags:string[]})=>[row.id,row.flags]));
    assert.deepEqual(flags,{[vacant.id]:['open'],[projection.id]:['proof-ends-final-day'],
      [assigned.id]:['awaiting-confirmation','proof-expires-before-end']});
    assert.doesNotMatch(result.body,/QF-|PRIVATE-NOT-IN-REVIEW|Third synthetic adult/);
    check(await patch(short,'revoked'),200);
    const missing=check(await query(),200);
    assert.deepEqual(missing.attention.find((row:{id:string})=>row.id===assigned.id).flags,['awaiting-confirmation','proof-missing']);
    assert.deepEqual(receipts(check(await list(),200)),originals);
    const targetDate=after(7),targetPreview=check(await schedule('/preview',{seriesId:series.id,date:targetDate}),200).review;
    const targetId=check(await schedule('/materialize',{seriesId:series.id,date:targetDate,digest:targetPreview.digest}),200).serviceId;
    const template=(path:string,payload?:object,user=owner)=>app.inject({method:payload?'POST':'GET',url:base+'/role-template'+path,headers:headers(user),...(payload?{payload}:{})});
    const pair={sourceId:serviceId,sourceVersion:1,targetId,targetVersion:1};
    check(await template('/review',pair,staff),404);
    check(await template('/review',pair,outsider),404);
    check(await template('/review',{...pair,sourceVersion:2}),409);
    const response=await template('/review',pair),copyReview=check(response,200);
    assert.equal(response.headers['cache-control'],'no-store');
    assert.equal(copyReview.roles.length,4);
    assert.doesNotMatch(response.body,/PRIVATE-NOT-IN-REVIEW|First synthetic adult|QF-/);
    const cmd={...pair,digest:copyReview.digest,requestId:randomUUID(),selected:[assigned.id,projection.id],confirmed:true};
    check(await template('/confirm',{...cmd,digest:'f'.repeat(64)}),409);
    const copied=check(await template('/confirm',cmd),201);
    assert.equal(copied.roles.length,2);
    assert.deepEqual(check(await template('/confirm',cmd),200),copied);
    assert.deepEqual(check(await template('/receipt/'+cmd.requestId),200),copied);
    check(await template('/receipt/'+cmd.requestId,undefined,staff),404);
    check(await template('/confirm',{...cmd,requestId:randomUUID()}),409);
    const created=check(await list(),200).records.filter((row:{kind:string;data:Record<string,unknown>})=>row.kind==='coverage'&&row.data.serviceId===targetId);
    assert.equal(created.length,2);
    assert.ok(created.every((row:{status:string;data:Record<string,unknown>})=>row.status==='open'&&row.data.assignment===''&&row.data.volunteerId===''&&row.data.handoff===''&&row.data.qualificationCode===code));
    assert.deepEqual(receipts(check(await list(),200)),originals);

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
