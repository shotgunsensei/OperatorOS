import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact roster volunteer cannot staff overlapping elapsed windows across differently zoned campuses',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-cross-campus-duration-disposable-only';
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
    const call=(path:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:self+path,headers:headers(owner),payload});
    const candidate=new Date(Date.now()+14*86_400_000);
    candidate.setUTCDate(candidate.getUTCDate()+((7-candidate.getUTCDay())%7));
    const date=candidate.toISOString().slice(0,10),tomorrow=new Date(candidate.getTime()+86_400_000).toISOString().slice(0,10);
    const east=check(await post('church_campus','East campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const central=check(await post('church_campus','Central campus',{code:'CENTRAL',timeZone:'America/Chicago'}),201);
    async function plan(campusId:string,title:string,time:string,durationMinutes:string) {
      const series=check(await post('church_service_series',title,{campusId}),201);
      check(await post('church_series_version','Immutable version',{seriesId:series.id,effectiveFrom:date,
        weeklyDay:'0',time,durationMinutes,location:'Synthetic hall',serviceName:title}),201);
      const args={seriesId:series.id,date};
      const preview=check(await call('/preview',args),200).review;
      assert.equal(preview.durationMinutes,durationMinutes);
      return check(await call('/materialize',{...args,digest:preview.digest}),200).serviceId as string;
    }
    const early=await plan(east.id,'East first service','10:00','60');
    const clash=await plan(central.id,'Central overlapping service','09:30','30');
    const adjacent=await plan(central.id,'Central adjacent service','10:00','30');
    const one=check(await post('volunteer','Synthetic exact volunteer',{team:'Fixture',roleNotes:''}),201);
    const two=check(await post('volunteer','Unrelated volunteer',{team:'Fixture',roleNotes:''}),201);
    const role=async(serviceId:string)=>check(await post('coverage','Audio',{serviceId,volunteerId:'',assignment:'',handoff:''}),201);
    const enabled=(item:{id:string;version:number},data:{id:string;title:string},roleOwner=owner)=>
      patch(item,'assigned',roleOwner,{volunteerId:data.id,assignment:data.title});
    const primary=check(await enabled(await role(early),one,staff),200);
    check(await patch(primary,'confirmed',staff),200);
    const challenged=await role(clash);
    const refusal=check(await enabled(challenged,one,staff),409);
    assert.match(refusal.error,/overlapping staffing window/);
    check(await enabled(challenged,two,staff),200);
    check(await enabled(await role(adjacent),one,staff),200);
    const current=check(await list(),200).records as Array<{id:string;kind:string;version:number;data:Record<string,unknown>}>;
    const saved=current.find(r=>r.id===early)!;
    const receipts=current.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===primary.id);
    check(await patch(saved,'planned',staff,{durationMinutes:'61'}),409);
    const unchanged=check(await list(),200).records as typeof current;
    assert.equal(unchanged.find(row=>row.id===early)?.data.durationMinutes,'60');
    assert.deepEqual(unchanged.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===primary.id),receipts);
    const night=check(await post('service','Overnight manual staffing',{date,time:'23:30',durationMinutes:'90',location:'Hall',handoff:''}),201);
    check(await post('volunteer_blackout','Next day unavailable',{volunteerId:one.id,from:tomorrow,through:tomorrow}),201);
    const blackout=check(await enabled(await role(night.id),one),409);
    assert.match(blackout.error,/unavailable dates during/);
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
