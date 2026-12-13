import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/private-cases';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('private HOA case HTTP boundary rejects unrelated and revoked sessions and never shares review notes', async ()=>{
  await ensureSchemaReady();
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await applyPropertyCasesSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  let moduleId:string | undefined;
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<5;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    moduleId=module.id;
    await db.insert(tenantUsers).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'user' as const,
    })));
    const [unit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-1'},
    }).returning();
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    await app.ready();
    const api=app;
    const call=(method:'GET'|'PUT'|'PATCH',path:string,user?:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:user?{
        authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
        'x-tenant-id':tenantId,
      }:{}});
    const description='Synthetic private concern for only the named reviewer.';
    const id=randomUUID();
    assert.equal((await call('GET','/'+id)).statusCode,401);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,vendor,{active:true})).statusCode,403);
    const grant=await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:true});
    assert.equal(grant.statusCode,200,grant.body);
    const intake=await call('PUT','/'+id,resident,{unitId:unit.id,description});
    assert.equal(intake.statusCode,201,intake.body);
    assert.equal(intake.headers['cache-control'],'no-store');
    assert.deepEqual(intake.json(),{id,status:'received',version:1,update:null});
    assert.equal((await call('GET','/'+id,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET','/'+id+'/review',vendor)).statusCode,404);
    const mine=await call('GET','/mine',resident);
    assert.equal(mine.statusCode,200,mine.body);
    assert.deepEqual(mine.json(),{
      units:[{id:unit.id,property:'Synthetic property',code:'TEST-1'}],
      reports:[{id,status:'received',version:1,update:null}],
    });
    assert.deepEqual((await call('GET','/mine',vendor)).json(),{units:[],reports:[]});
    const assigned=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id});
    assert.equal(assigned.statusCode,200,assigned.body);
    assert.deepEqual((await call('GET','/assigned',reviewer)).json(),{
      assigned:[{id,status:'received',version:2,update:null}],
    });
    assert.deepEqual((await call('GET','/assigned',vendor)).json(),{assigned:[]});
    const evidence=await call('GET','/'+id+'/review',reviewer);
    assert.equal(evidence.statusCode,200,evidence.body);
    assert.equal(evidence.json().description,description);
    const review=await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:2,status:'under_review',residentUpdate:'Review underway',internalNote:'Synthetic board-only detail',
    });
    assert.equal(review.statusCode,200,review.body);
    const status=await call('GET','/'+id,resident);
    assert.deepEqual(status.json(),{id,status:'under_review',version:3,update:'Review underway'});
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(
      eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,reviewer.id),eq(tenantUserModuleAccess.moduleId,module.id),
    ));
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
    assert.equal((await call('GET','/assigned',reviewer)).statusCode,404);
    assert.equal((await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:3,status:'closed',residentUpdate:'Not allowed',internalNote:null,
    })).statusCode,403);
    const removed=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:3,reviewerId:null});
    assert.equal(removed.statusCode,200,removed.body);
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
  } finally {
    await app?.close();
    if(tenants.length) {
      await databasePool.query('DELETE FROM hoa_case_audit WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_private_cases WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_residents WHERE tenant_id=ANY($1)',[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse()) await cleanupUser(user.id);
    if(moduleId) await cleanupModule(moduleId);
  }
});
