import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {mountPropertyOccupancyAuditIfEnabled} from '../../src/routes/property-occupancy-audit-routes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/occupancy-audit';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed same-unit occupancy audit never treats current portal access as dated occupancy', async ()=>{
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await ensureSchemaReady();
  await applyPropertyCasesSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<5;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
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
    assert.equal(await mountPropertyOccupancyAuditIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyOccupancyAuditIfEnabled(app,{OPERATOROS_HOA_OCCUPANCY_AUDIT_ENABLED:'1'}),'registered');
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});

    const [other]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Another fictional unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning();
    async function grant(unitId:string,who:FixtureUser,active:boolean){
      const result=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/residency/'+unitId+'/'+who.id,
        headers:signed(manager),payload:{active}});
      assert.equal(result.statusCode,200,result.body);
    }
    const asOf='2025-01-01';
    const url='/'+unit.id+'?asOf='+asOf;
    let response=await call('GET',url,manager);
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().occupancy.state,'unresolved');
    assert.deepEqual(response.json().currentPortalGrants.rows,[]);
    await grant(unit.id,resident,true);
    await grant(other.id,vendor,true);
    response=await call('GET',url,manager);
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.headers['cache-control'],'no-store');
    const report=response.json();
    assert.equal(report.asOf,asOf);
    assert.equal(report.occupancy.state,'unresolved');
    assert.equal(report.currentPortalGrants.state,'access-evidence-only');
    assert.equal(report.currentPortalGrants.rows.length,1);
    assert.equal(report.currentPortalGrants.rows[0].evidence,'undated-portal-access-only');
    assert.ok(Date.parse(report.currentPortalGrants.rows[0].grantStateChangedAt)>Date.parse(asOf));
    assert.doesNotMatch(response.body,/effectiveStart|effectiveEnd|occupantCount|email|phone/);
    assert.ok(!response.body.includes(resident.id));
    assert.equal((await call('GET',url,resident)).statusCode,403);
    assert.equal((await call('GET',url,reviewer)).statusCode,403);
    assert.equal((await call('GET',url,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET','/'+unit.id+'?asOf=2025-02-29',manager)).statusCode,400);
    await grant(unit.id,resident,false);
    assert.deepEqual((await call('GET',url,manager)).json().currentPortalGrants.rows,[]);
    assert.equal((await call('GET',url,resident)).statusCode,403);
    assert.equal((await call('PUT',url,manager,{})).statusCode,404);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
