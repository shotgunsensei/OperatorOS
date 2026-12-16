import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops';
const path='/v1/modules/'+slug+'/industry-operations';
test('church template writes require a manager and stay tenant-scoped; retirement preserves created service', async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'operatoros-church-template-disposable-fixture-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await createTestUser();actors.push(owner);
    const staff=await createTestUser();actors.push(staff);
    const other=await createTestUser();actors.push(other);
    const tenantId=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values({tenantId,userId:staff.id,role:'member'});
    await db.insert(tenantModules).values([tenantId,other.currentTenantId].map(id=>({
      tenantId:id,moduleId:module.id,source:'admin',allowAllMembers:true,status:'enabled',
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId,userId:staff.id,moduleId:module.id,accessLevel:'user'});
    const headers=(actor:Actor)=>({authorization:'Bearer '+signToken({
      userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':actor.id===staff.id?tenantId:actor.currentTenantId});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const defaults={serviceName:'Sunday Worship',time:'09:15',location:'Main campus'};
    const command={kind:'service_template',title:'Sunday defaults',data:defaults};
    const post=(actor:Actor,payload:Record<string,unknown>)=>app.inject({method:'POST',url:path,headers:headers(actor),payload});
    const patch=(actor:Actor,id:string,expectedVersion:number,data:Record<string,unknown>)=>app.inject({
      method:'PATCH',url:path+'/'+id,headers:headers(actor),payload:{...data,expectedVersion},
    });
    const list=(actor:Actor)=>app.inject({method:'GET',url:path,headers:headers(actor)});
    function check(result:{ statusCode:number;body:string;json:()=>any },code:number) {
      assert.equal(result.statusCode,code,result.body);return result.json();
    }
    assert.equal(check(await post(staff,command),403).code,'INDUSTRY_MANAGER_REQUIRED');
    check(await post(owner,{...command,data:{...defaults,handoff:'Private previous note'}}),400);
    const template=check(await post(owner,command),201);
    assert.equal(template.status,'active');
    assert.deepEqual(check(await list(staff),200).records[0].data,defaults);
    assert.equal(check(await list(staff),200).capabilities.manager,false);
    assert.equal(check(await patch(staff,template.id,template.version,{status:'retired'}),403).code,'INDUSTRY_MANAGER_REQUIRED');
    check(await patch(other,template.id,template.version,{status:'retired'}),404);
    assert.deepEqual(check(await list(other),200).records,[]);
    const serviceData={date:'2027-01-10',time:defaults.time,location:defaults.location,handoff:'Dated note'};
    const service=check(await post(staff,{kind:'service',title:defaults.serviceName,data:serviceData}),201);
    const edited=check(await patch(owner,template.id,template.version,{data:{time:'10:00'}}),200);
    assert.equal(check(await patch(owner,template.id,template.version,{status:'retired'}),409).code,'INDUSTRY_VERSION_CONFLICT');
    const retired=check(await patch(owner,template.id,edited.version,{status:'retired'}),200);
    check(await patch(owner,retired.id,retired.version,{title:'Do not rewrite history'}),409);
    const persisted=check(await list(owner),200).records as Array<{id:string;data:Record<string,unknown>;status:string}>;
    assert.deepEqual(persisted.find(row=>row.id===service.id)?.data,serviceData);
    assert.equal(persisted.find(row=>row.id===template.id)?.status,'retired');
  } finally {
    await app.close();
    const ids=actors.map(actor=>actor.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));
      }
    }
    for(const actor of actors.reverse())await cleanupUser(actor.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
