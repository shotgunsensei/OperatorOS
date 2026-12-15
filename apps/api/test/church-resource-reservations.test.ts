import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Church room/equipment approval serializes the whole setup/use/reset hold and allows exact handoff',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-resource-reservation-disposable-only';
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
    const patch=(record:{id:string;version:number},status:string,user=owner)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const addRoom=(user=owner)=>post('church_resource','Main hall',{code:'HALL-1',category:'room',location:'Main'},user);
    check(await addRoom(staff),403);
    const room=check(await addRoom(),201);
    check(await addRoom(),409);
    const foreignRoom=check(await addRoom(outsider),201);
    const kit=check(await post('church_resource','Portable AV kit',{code:'AV-1',category:'equipment',location:'Main'}),201);
    const first={resourceId:room.id,date:'2027-12-05',setupStart:'08:45',useStart:'09:00',useEnd:'09:30',resetEnd:'10:15'};
    const second={...first,setupStart:'10:05',useStart:'10:20',useEnd:'10:30',resetEnd:'10:45'};
    const request=(title:string,data:Record<string,unknown>,user=staff,status?:string)=>post('resource_reservation',title,data,user,status);
    check(await request('Wrong organization',first,outsider),404);
    check(await request('Foreign equipment',{...first,resourceId:foreignRoom.id}),404);
    check(await request('Unreviewed shortcut',first,owner,'approved'),400);
    check(await request('Overnight',{...first,setupStart:'22:00',useStart:'23:00',useEnd:'01:00',resetEnd:'01:20'}),409);
    const a=check(await request('First group',first),201);
    const b=check(await request('Second group',second),201);
    assert.equal(a.status,'requested');
    check(await patch(a,'approved',staff),403);
    check(await patch(a,'approved',outsider),404);
    const races=await Promise.all([patch(a,'approved'),patch(b,'approved')]);
    assert.deepEqual(races.map(r=>r.statusCode).sort(),[200,409]);
    const i=races[0].statusCode===200?0:1;
    const winner=races[i].json(),loser=i===0?b:a;
    assert.match(races[1-i].json().error,/overlaps setup, use or reset/i);
    check(await patch(room,'retired'),409);
    const adjacent=check(await request('Exact handoff',{...first,setupStart:winner.data.resetEnd,
      useStart:winner.data.resetEnd,useEnd:'11:20',resetEnd:'11:30'}),201);
    const next=check(await patch(adjacent,'approved'),200);
    const independent=check(await request('Same time for different equipment',{...first,resourceId:kit.id}),201);
    check(await patch(independent,'approved'),200);
    const sameDateForeign=check(await request('Outside campus',{...first,resourceId:foreignRoom.id},outsider),201);
    check(await patch(sameDateForeign,'approved',outsider),200);
    check(await patch(winner,'completed'),200);
    check(await patch(next,'cancelled'),200);
    const accepted=check(await patch(loser,'approved'),200);
    check(await patch(accepted,'completed'),200);
    check(await patch(room,'retired'),200);
    check(await request('Retired room',first),409);
    const saved=check(await list(),200).records as Array<{id:string;status:string;data:Record<string,unknown>}>;
    assert.deepEqual(saved.find(row=>row.id===winner.id)?.data,winner.data);
    assert.equal(saved.find(row=>row.id===winner.id)?.status,'completed');
    assert.equal(saved.some(row=>row.id===foreignRoom.id),false);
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
