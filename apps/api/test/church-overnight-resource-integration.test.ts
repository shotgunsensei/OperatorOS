import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Campus overnight resource holds protect real setup/use/reset and reject ambiguous DST phases',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-overnight-resources-disposable-only';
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
    const east=check(await post('church_campus','Eastern campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const foreignCampus=check(await post('church_campus','Foreign campus',{code:'EAST',timeZone:'America/New_York'},outsider),201);
    const asset=(code:string,campusId?:string,zone='America/New_York')=>post('church_resource',code,{
      code,category:'room',location:'Hall',...(campusId?{campusId,campusTimeZone:zone}:{}),
    });
    const legacy=check(await asset('LEGACY'),201);
    const resource=check(await asset('MAIN',east.id),201);
    check(await asset('FOREIGN',foreignCampus.id),404);
    check(await asset('WRONG-CLOCK',east.id,'America/Chicago'),409);
    check(await patch(legacy,'active',owner,{campusId:east.id,campusTimeZone:'America/New_York'}),409);
    const date='2027-12-05',next='2027-12-06';
    const overnight={resourceId:resource.id,date,setupStart:'22:30',useStart:'23:00',useEnd:'00:30',
      resetEnd:'01:00',useEndDate:next,resetDate:next};
    const request=(title:string,data:Record<string,unknown>,user=staff)=>post('resource_reservation',title,data,user);
    check(await request('Legacy overnight rejected',{...overnight,resourceId:legacy.id}),409);
    check(await request('Third date rejected',{...overnight,resetDate:'2027-12-07'}),409);
    const first=check(await request('Overnight sound setup',overnight),201);
    const spill=check(await request('Start during previous reset',{resourceId:resource.id,date:next,
      setupStart:'00:45',useStart:'01:00',useEnd:'01:15',resetEnd:'01:30'}),201);
    check(await patch(first,'approved',staff),403);
    const winner=check(await patch(first,'approved'),200);
    const denied=check(await patch(spill,'approved'),409);
    assert.match(denied.error,/overlaps setup, use or reset/i);
    const adjacent=check(await request('Exact boundary',{resourceId:resource.id,date:next,
      setupStart:'01:00',useStart:'01:15',useEnd:'01:45',resetEnd:'02:00'}),201);
    const accepted=check(await patch(adjacent,'approved'),200);
    const dst={resourceId:resource.id,date:'2027-03-14',setupStart:'01:00',useStart:'02:30',useEnd:'03:30',resetEnd:'04:00'};
    const gap=check(await request('Spring missing time',dst),409);
    assert.match(gap.error,/does not exist/);
    const repeated=check(await request('Unclear autumn time',{...dst,date:'2027-11-07',setupStart:'00:30',useStart:'01:30'}),409);
    assert.match(repeated.error,/repeats/);
    const actual=check(await request('Valid spring elapsed time',{...dst,useStart:'01:30'}),201);
    check(await patch(actual,'approved'),200);
    check(await patch(winner,'completed'),200);
    check(await patch(accepted,'completed'),200);
    const saved=check(await list(),200).records as Array<{id:string;status:string;data:Record<string,unknown>}>;
    assert.deepEqual(saved.find(row=>row.id===winner.id)?.data,overnight);
    assert.equal(saved.find(row=>row.id===winner.id)?.status,'completed');
    assert.deepEqual(saved.find(row=>row.id===legacy.id)?.data,{code:'LEGACY',category:'room',location:'Hall'});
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
