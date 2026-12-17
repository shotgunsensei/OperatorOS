import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops', base='/v1/modules/'+slug+'/industry-operations';
test('direct Church coverage writes guard blackout, exact-start conflicts and dated rescheduling',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-scheduling-disposable-fixture-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await createTestUser();actors.push(owner);
    const outsider=await createTestUser();actors.push(outsider);
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantModules).values(actors.map(actor=>({tenantId:actor.currentTenantId,moduleId:module.id,
      source:'admin' as const,allowAllMembers:true,status:'enabled' as const})));
    const headers=(actor:Actor)=>({authorization:'Bearer '+signToken({
      userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':actor.currentTenantId});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,actor=owner)=>
      app.inject({method:'POST',url:base,headers:headers(actor),payload:{kind,title,data}});
    const patch=(row:{id:string;version:number},data:Record<string,unknown>,actor=owner)=>
      app.inject({method:'PATCH',url:base+'/'+row.id,headers:headers(actor),payload:{...data,expectedVersion:row.version}});
    const list=()=>app.inject({method:'GET',url:base,headers:headers(owner)});
    function check(result:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(result.statusCode,status,result.body);return result.json();
    }
    const date='2027-10-17';
    const service=(title:string,time:string)=>post('service',title,{date,time,location:'Main',handoff:''});
    const one=check(await service('Early worship A','09:00'),201);
    const two=check(await service('Early worship B','09:00'),201);
    const later=check(await service('Later service','10:00'),201);
    const role=(id:string)=>post('coverage','Greeter',{serviceId:id,assignment:'',volunteerId:'',handoff:''});
    const a=check(await role(one.id),201),b=check(await role(two.id),201),c=check(await role(later.id),201);
    const alice=check(await post('volunteer','Alex Example',{team:'Doors',roleNotes:''}),201);
    const bob=check(await post('volunteer','Morgan Example',{team:'Doors',roleNotes:''}),201);
    const blocked=()=>post('volunteer_blackout','Volunteer unavailable',{volunteerId:alice.id,from:date,through:date});
    const block=check(await blocked(),201);
    const assignment=(actor:{id:string;title:string})=>({status:'assigned',data:{volunteerId:actor.id,assignment:actor.title}});
    const reopen={status:'open',data:{volunteerId:'',assignment:''}};
    const started=check(await patch(a,{data:{handoff:'Unaffected while open'}}),200);
    assert.match(check(await patch(started,assignment(alice)),409).error,/unavailable dates/i);
    check(await patch(started,assignment(alice),outsider),404);
    const before=check(await list(),200).records as Array<{kind:string;data:Record<string,unknown>}>;
    assert.equal(before.filter(row=>row.kind==='coverage_receipt').length,0);
    check(await patch(block,{status:'withdrawn'}),200);
    const racing=await Promise.all([patch(started,assignment(alice)),patch(b,assignment(alice))]);
    assert.deepEqual(racing.map(r=>r.statusCode).sort(),[200,409]);
    const winningIndex=racing[0].statusCode===200?0:1;
    const fixed=racing[winningIndex].json();
    assert.match(racing[1-winningIndex].json().error,/same start/i);
    const losing=winningIndex===0?b:started;
    const otherPlan=winningIndex===0?two:one;
    const second=check(await patch(losing,assignment(bob)),200);
    const confirmedOther=check(await patch(second,{status:'confirmed'}),200);
    assert.match(check(await patch(confirmedOther,assignment(alice)),409).error,/same start/i);
    const laterAssignment=check(await patch(c,assignment(alice)),200);
    assert.equal(laterAssignment.data.volunteerId,alice.id);
    assert.match(check(await patch(later,{data:{time:'09:00'}}),409).error,/same start/i);

    const laterBlock=check(await blocked(),201);
    assert.match(check(await patch(fixed,{status:'confirmed'}),409).error,/unavailable dates/i);
    check(await patch(fixed,reopen),200);
    check(await patch(otherPlan,{status:'cancelled'}),200);
    check(await patch(laterBlock,{status:'withdrawn'}),200);
    check(await patch(later,{data:{time:'09:00'}}),200);
    const saved=check(await list(),200).records as Array<{id:string;status:string;data:Record<string,unknown>}>;
    assert.equal(saved.find(row=>row.id===later.id)?.data.time,'09:00');
    assert.equal(saved.find(row=>row.id===confirmedOther.id)?.status,'confirmed');
    assert.equal(saved.find(row=>row.id===fixed.id)?.status,'open');
  } finally {
    await app.close();
    const ids=actors.map(actor=>actor.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),
        inArray(tenantModules.moduleId,[fixture.id])));
    }
    for(const actor of actors.reverse())await cleanupUser(actor.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
