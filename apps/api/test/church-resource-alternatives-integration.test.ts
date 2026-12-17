import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Manager reviews exact same-campus alternatives while source and blocked holds remain unchanged',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-resource-outage-disposable-only';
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
    const date=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const resource=check(await post('church_resource','Room with clock',{code:'ROOM-OUT',category:'room',location:'Hall',
      campusId:campus.id,campusTimeZone:'America/New_York'}),201);
    const alt=(code:string,campusId=campus.id,category='room')=>post('church_resource',code,{
      code,category,location:'Hall',campusId,campusTimeZone:'America/New_York',
    });
    const free=check(await alt('ALT-FREE'),201),occupied=check(await alt('ALT-HELD'),201);
    const unavailable=check(await alt('ALT-OUTAGE'),201);
    check(await alt('ALT-EQUIP',campus.id,'equipment'),201);
    const west=check(await post('church_campus','Second campus',{code:'SECOND',timeZone:'America/New_York'}),201);
    check(await alt('ALT-OTHER',west.id),201);
    const legacy=check(await post('church_resource','Legacy room',{code:'LEGACY',category:'room',location:'Hall'}),201);
    const data={resourceId:resource.id,date,setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'};
    const reserve=(title:string,fields=data)=>post('resource_reservation',title,fields,staff);
    const earlier=check(await reserve('Previously approved'),201);
    const approval=check(await patch(earlier,'approved'),200);
    const hold=check(await reserve('Occupied only during reset',{...data,resourceId:occupied.id,setupStart:'10:15',useStart:'10:30',useEnd:'11:00',resetEnd:'11:30'}),201);
    check(await patch(hold,'approved'),200);
    const pending=check(await reserve('Was pending'),201);
    const period={resourceId:resource.id,startDate:date,startTime:'10:15',endDate:date,endTime:'12:00',reason:'maintenance'};
    const outage=(fields:Record<string,unknown>=period,user=owner)=>post('church_resource_outage','Temporary resource outage',fields,user);
    check(await outage(period,staff),403);
    check(await outage(period,outsider),404);
    check(await outage({...period,resourceId:legacy.id}),409);
    check(await outage({...period,startDate:'2020-01-01',endDate:'2020-01-01'}),409);
    check(await outage({...period,startEpoch:'1796000000000'}),409);
    const closed=check(await outage(),201);
    assert.equal(closed.data.conflictsAtCreate,'1');
    check(await outage({...period,resourceId:unavailable.id}),201);
    const review=(user=owner,reservationVersion=approval.version,outageId=closed.id,outageVersion=closed.version)=>
      app.inject({method:'GET',url:base+'/resource-alternatives?'+new URLSearchParams({
        reservationId:approval.id,reservationVersion:String(reservationVersion),outageId,outageVersion:String(outageVersion),
      }),headers:headers(user)});
    const verified=await review();
    assert.equal(verified.headers['cache-control'],'no-store');
    const read=check(verified,200);
    assert.equal(read.reservationId,approval.id);
    assert.deepEqual(read.alternatives.map((row:{id:string;status:string})=>[row.id,row.status]).sort(),[
      [free.id,'clear'],[occupied.id,'unavailable'],[unavailable.id,'unavailable'],
    ].sort());
    assert.match(read.alternatives.find((row:{id:string})=>row.id===occupied.id).reason,/overlaps setup, use or reset/);
    assert.match(read.alternatives.find((row:{id:string})=>row.id===unavailable.id).reason,/out of service/);
    check(await review(staff),404);
    check(await review(outsider),404);
    check(await review(owner,approval.version-1),409);
    check(await review(owner,approval.version,crypto.randomUUID()),404);
    assert.ok(closed.data.startEpoch);
    check(await outage(period),409);
    const refused=check(await reserve('Blocked new request'),409);
    assert.match(refused.error,/out of service.*maintenance.*not changed/i);
    check(await patch(pending,'approved'),409);
    const boundary=check(await reserve('At outage boundary',{...data,setupStart:'12:00',useStart:'12:15',useEnd:'12:30',resetEnd:'13:00'}),201);
    check(await patch(boundary,'approved'),200);
    const before=check(await list(),200).records as Array<{id:string;status:string;data:Record<string,unknown>}>;
    assert.deepEqual(before.find(row=>row.id===approval.id)?.data,approval.data);
    assert.equal(before.find(row=>row.id===approval.id)?.status,'approved');
    check(await patch(closed,'released',owner,{endTime:'11:15'}),409);
    const released=check(await patch(closed,'released'),200);
    check(await review(),409);
    check(await review(owner,approval.version,released.id,released.version),409);
    assert.ok(released.data.releasedEpoch);
    assert.ok(Number(released.data.releasedEpoch)<Number(closed.data.startEpoch));
    assert.equal(released.data.startDate,closed.data.startDate);
    assert.equal(released.data.endEpoch,closed.data.endEpoch);
    assert.equal(released.data.conflictsAtCreate,'1');
    check(await patch(released,'released'),409);
    const allowed=check(await reserve('Former future outage now free',{...data,setupStart:'10:30',useStart:'10:45',useEnd:'11:30',resetEnd:'12:00'}),201);
    check(await patch(allowed,'approved'),200);
    const after=check(await list(),200).records as typeof before;
    assert.equal(after.find(row=>row.id===approval.id)?.status,'approved');
    assert.deepEqual(after.find(row=>row.id===approval.id)?.data,approval.data);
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
