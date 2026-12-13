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

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('manager-only effective ownership history remains non-overlapping under concurrent transfers', async ()=>{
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
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    const {registerModuleShellRoutes}=await import('../../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    registerPropertyCaseRoutes(app);
    const {registerPropertyOwnershipRoutes}=await import('../../src/routes/property-ownership-routes.js');
    registerPropertyOwnershipRoutes(app);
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
    const firstMove={ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true};
    const secondMove={ownerAccountId:vendor.id,effectiveOn:'2026-07-01',expectedPriorId:first,sourceConfirmed:true};
    assert.equal((await call('PUT',move(first),vendor,firstMove)).statusCode,403);
    assert.equal((await call('PUT',move(first),manager,{...firstMove,ownerAccountId:outsider.id})).statusCode,404);
    assert.equal((await call('PUT',move(first),manager,{...firstMove,sourceConfirmed:false})).statusCode,400);
    assert.equal((await call('GET','/routing-options',vendor)).statusCode,403);
    const options=await call('GET','/routing-options',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().units,[{id:unit.id,name:'Synthetic property · TEST-1'}]);
    const principals=options.json().principals as Array<{id:string;name:string}>;
    assert.ok(principals.some(person=>person.id===resident.id));
    assert.ok(principals.every(person=>person.id!==outsider.id&&Object.keys(person).sort().join(',')==='id,name'));
    const created=await call('PUT',move(first),manager,firstMove);
    assert.equal(created.statusCode,201,created.body);
    assert.equal(created.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',move(first),manager,firstMove)).json(),created.json());
    assert.equal((await call('PUT',move(first),manager,{...firstMove,expectedPriorId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',move(second),manager,{...secondMove,effectiveOn:'2026-01-01'})).statusCode,409);
    assert.equal((await call('PUT',move(second),manager,{...secondMove,expectedPriorId:null})).statusCode,409);
    const transferred=await call('PUT',move(second),manager,secondMove);
    assert.equal(transferred.statusCode,201,transferred.body);
    assert.equal((await call('PUT',move(randomUUID()),manager,{...secondMove,effectiveOn:'2026-03-01',expectedPriorId:second})).statusCode,409);
    const old=await call('GET',path+'?asOf=2026-06-30',manager);
    assert.equal(old.statusCode,200,old.body);
    assert.equal(old.json().primary.ownerAccountId,resident.id);
    assert.equal(old.json().primary.untilOnExclusive,'2026-07-01');
    const boundary=await call('GET',path+'?asOf=2026-07-01',manager);
    assert.equal(boundary.statusCode,200,boundary.body);
    assert.equal(boundary.json().primary.ownerAccountId,vendor.id);
    assert.equal(boundary.json().primary.untilOnExclusive,null);
    assert.equal((await call('GET',path+'?asOf=2025-12-31',manager)).json().primary,null);
    assert.equal((await call('GET',path+'?asOf=2026-07-01',vendor)).statusCode,403);
    assert.equal((await call('GET',path+'?asOf=2026-07-01',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const vendorPortal=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/private-cases/mine',headers:signed(vendor)});
    assert.deepEqual(vendorPortal.json(),{units:[],reports:[]});
    const results=await Promise.all([reviewer.id,resident.id].map(ownerAccountId=>call('PUT',move(randomUUID()),manager,{
      ownerAccountId,effectiveOn:'2026-09-01',expectedPriorId:second,sourceConfirmed:true,
    })));
    assert.deepEqual(results.map(item=>item.statusCode).sort(),[201,409],results.map(item=>item.body).join('\n'));
    const final=await call('GET',path+'?asOf=2026-09-01',manager);
    assert.equal(final.statusCode,200,final.body);
    assert.equal(final.json().timeline.length,3);
    assert.deepEqual(final.json().timeline.map((item:{effectiveOn:string;untilOnExclusive:string|null})=>
      [item.effectiveOn,item.untilOnExclusive]),[['2026-09-01',null],['2026-07-01','2026-09-01'],['2026-01-01','2026-07-01']]);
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
