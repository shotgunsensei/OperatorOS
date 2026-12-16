import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';

test('two approved selections for one Church assignment version have exactly one winner',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-reviewed-substitution-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const makeActor=async()=>{const a=await createTestUser();actors.push(a);return a;};
  try {
    const owner=await makeActor(),reviewer=await makeActor(),staff=await makeActor(),outsider=await makeActor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([{tenantId:tenant,userId:staff.id,role:'member'},
      {tenantId:tenant,userId:reviewer.id,role:'admin'}]);
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values([staff,reviewer].map(actor=>({
      tenantId:tenant,userId:actor.id,moduleId:module.id,accessLevel:'user' as const,
    })));
    const headers=(actor:Actor)=>({authorization:'Bearer '+signToken({
      userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':actor.id===outsider.id?actor.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,actor=owner)=>
      app.inject({method:'POST',url:base,headers:headers(actor),payload:{kind,title,data}});
    const patch=(row:{id:string;version:number},data:Record<string,unknown>,actor=owner)=>
      app.inject({method:'PATCH',url:base+'/'+row.id,headers:headers(actor),payload:{...data,expectedVersion:row.version}});
    const list=(actor=owner)=>app.inject({method:'GET',url:base,headers:headers(actor)});
    function check(result:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(result.statusCode,status,result.body);return result.json();
    }
    const date='2027-11-07';
    const service=check(await post('service','Sunday service',{date,time:'09:00',location:'Main',handoff:''}),201);
    const volunteer=(name:string)=>post('volunteer',name,{team:'Hospitality',roleNotes:''});
    const incumbent=check(await volunteer('Taylor Example'),201),primary=check(await volunteer('Morgan Example'),201),
      alternate=check(await volunteer('Chris Example'),201);
    const slot=check(await post('coverage','Greeter',{serviceId:service.id,assignment:'',volunteerId:'',handoff:''}),201);
    const assigned=check(await patch(slot,{status:'assigned',data:{assignment:incumbent.title,volunteerId:incumbent.id}}),200);
    const confirmed=check(await patch(assigned,{status:'confirmed'}),200);
    const propose=(candidate:string,actor=staff)=>post('coverage_substitution','Substitution request',{
      coverageId:slot.id,replacementVolunteerId:candidate,coverageVersion:String(confirmed.version),
    },actor);
    check(await propose(primary.id,outsider),404);
    check(await propose(incumbent.id),409);
    const first=check(await propose(primary.id),201);
    check(await propose(primary.id),409);
    const second=check(await propose(alternate.id),201);
    assert.equal(check(await list(staff),200).records.find((row:{id:string})=>row.id===slot.id).status,'confirmed');
    assert.equal(check(await patch(first,{status:'approved'},staff),403).code,'INDUSTRY_MANAGER_REQUIRED');
    check(await patch(first,{status:'approved'},outsider),404);
    check(await patch(first,{status:'approved',data:{replacementVolunteerId:alternate.id}}),409);
    const [a,b]=await Promise.all([patch(first,{status:'approved'},owner),patch(second,{status:'approved'},reviewer)]);
    assert.deepEqual([a.statusCode,b.statusCode].sort(),[200,409]);
    const won=a.statusCode===200?first:second, lost=a.statusCode===200?second:first;
    const replacement=a.statusCode===200?primary:alternate;
    const response=check(await list(),200).records as Array<{id:string;kind:string;status:string;version:number;data:Record<string,unknown>}>;
    const updated=response.find(row=>row.id===slot.id);
    assert.equal(updated?.version,confirmed.version+1);
    assert.equal(updated?.status,'assigned');
    assert.equal(updated?.data.volunteerId,replacement.id);
    assert.equal(response.find(row=>row.id===won.id)?.status,'approved');
    assert.equal(response.find(row=>row.id===lost.id)?.status,'pending');
    const receipts=response.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id&&row.data.version===confirmed.version+1);
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].data.previousVolunteerId,incumbent.id);
    assert.equal(receipts[0].data.replacementVolunteerId,replacement.id);
    check(await patch(won,{status:'approved'}),409);
    check(await patch(lost,{status:'rejected'},reviewer),200);
    if(!updated)throw new Error('fixture slot missing');
    assert.equal(check(await patch(updated,{status:'confirmed'},staff),200).status,'confirmed');
  } finally {
    await app.close();
    const ids=actors.map(actor=>actor.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const actor of actors.reverse())await cleanupUser(actor.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
