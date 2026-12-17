import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOwnershipSchema,verifyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {mountPropertyOwnershipEvidenceDeltaIfEnabled} from '../../src/routes/property-ownership-evidence-delta-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed redacted owner designation delta does not infer occupancy from grants', async ()=>{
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
  await applyPropertyOwnershipSchema(databasePool);
  await applyPropertyOwnershipSchema(databasePool);
  await verifyPropertyOwnershipSchema(databasePool);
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
    const {registerModuleShellRoutes}=await import('../../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    assert.equal(await mountPropertyOwnershipEvidenceDeltaIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyOwnershipEvidenceDeltaIfEnabled(app,{OPERATOROS_HOA_OWNERSHIP_EVIDENCE_DELTA_ENABLED:'1'}),'registered');
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    const first=randomUUID(), second=randomUUID(), path='/'+unit.id;
    const move=(id:string)=>path+'/transfers/'+id;
    const firstMove={ownerAccountId:resident.id,effectiveOn:'2025-01-01',expectedPriorId:null,sourceConfirmed:true};
    const secondMove={ownerAccountId:vendor.id,effectiveOn:'2025-07-01',expectedPriorId:first,sourceConfirmed:true};

    for(const [id,source] of [[first,firstMove],[second,secondMove]] as const){
      const result=await call('PUT',move(id),manager,source);
      assert.equal(result.statusCode,201,result.body);
    }
    const selected=await call('GET',path+'?asOf=2025-07-01',manager);
    assert.equal(selected.json().ownershipEvidenceDeltaAvailable,true);
    const audit=(from:string,through:string,user=manager,tenantId=tenant)=>api.inject({method:'GET',
      url:'/v1/modules/'+slug+'/ownership-evidence-delta'+path+'?from='+from+'&through='+through,headers:signed(user,tenantId)});
    const observed=await audit('2025-06-30','2025-07-01');
    assert.equal(observed.statusCode,200,observed.body);
    assert.equal(observed.headers['cache-control'],'no-store');
    const result=observed.json();
    assert.equal(result.designation.status,'designation-changed');
    assert.equal(result.designation.before.id,first);
    assert.equal(result.designation.before.untilOnExclusive,'2025-07-01');
    assert.equal(result.designation.after.id,second);
    assert.deepEqual(result.designation.changes.map((row:{id:string})=>row.id),[second]);
    assert.equal(result.occupancy.status,'unresolved-no-trusted-dated-source');
    assert.equal(result.internalDesignationNotLegalTitle,true);
    assert.ok(!observed.body.includes(resident.id)&&!observed.body.includes(vendor.id));
    assert.equal((await audit('2025-07-01','2025-07-02')).json().designation.status,'same-designation');
    assert.equal((await audit('2024-12-31','2025-01-01')).json().designation.status,'first-designation-in-window');
    assert.equal((await audit('2024-12-29','2024-12-31')).json().designation.status,'no-dated-designation');
    const access=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/residency/'+unit.id+'/'+resident.id,
      headers:signed(manager),payload:{active:true}});
    assert.equal(access.statusCode,200,access.body);
    assert.deepEqual((await audit('2025-06-30','2025-07-01')).json(),result);
    assert.equal((await audit('2025-06-30','2025-07-01',vendor)).statusCode,403);
    assert.equal((await audit('2025-06-30','2025-07-01',resident)).statusCode,403);
    assert.equal((await audit('2025-06-30','2025-07-01',outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await audit('2025-07-01','2025-07-01')).statusCode,409);
    assert.equal((await audit('2025-02-29','2025-03-01')).statusCode,400);
    assert.equal((await audit('2099-05-01','2099-06-01')).statusCode,409);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
