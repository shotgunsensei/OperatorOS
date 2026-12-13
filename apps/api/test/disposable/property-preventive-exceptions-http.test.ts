import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyPreventiveSchema,verifyPropertyPreventiveSchema} from '../../src/lib/industry/property-preventive.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyPreventiveExceptionsSchema,verifyPropertyPreventiveExceptionsSchema} from '../../src/lib/industry/property-preventive-exceptions.js';
import {registerPropertyPreventiveExceptionRoutes} from '../../src/routes/property-preventive-exception-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/preventive-maintenance';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed missed inspection keeps the original cadence and excludes fenced vendors', async ()=>{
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
  await applyPropertyPreventiveSchema(databasePool);
  await applyPropertyPreventiveSchema(databasePool);
  await verifyPropertyPreventiveSchema(databasePool);
  await applyPropertyPreventiveExceptionsSchema(databasePool);
  await applyPropertyPreventiveExceptionsSchema(databasePool);
  await verifyPropertyPreventiveExceptionsSchema(databasePool);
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_PREVENTIVE_EXCEPTIONS_ENABLED:'1'});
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
    assert.deepEqual((await call('GET','/missed-exceptions/access',manager)).json(),{enabled:true});
    assert.equal((await call('GET','/missed-exceptions/access',vendor)).statusCode,403);
    const {rows:[clock]}=await databasePool.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today");
    const epoch=Date.parse(clock.today+'T00:00:00Z');
    const days=(ago:number)=>new Date(epoch+ago*86_400_000).toISOString().slice(0,10);
    const id=randomUUID();
    const seed={unitId:unit.id,assetLabel:'Courtyard gate',checkScope:'Inspect the latch and record observed condition.',firstDue:days(-2),intervalDays:14};
    assert.equal((await call('PUT','/'+id,vendor,seed)).statusCode,403);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...seed,firstDue:'2026-02-30'})).statusCode,400);

    assert.equal((await call('PUT','/'+id,manager,seed)).statusCode,201);
    const path='/'+id+'/missed-exceptions/'+days(-2);
    const payload={reviewDue:days(3),reason:'Documented internal inspection follow-up.'};
    assert.equal((await call('PUT',path,vendor,payload)).statusCode,403);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',resident)).statusCode,403);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',path,manager,{...payload,reviewDue:days(0)})).statusCode,409);
    const results=await Promise.all([call('PUT',path,manager,payload),call('PUT',path,manager,payload)]);
    assert.deepEqual(results.map(item=>item.statusCode).sort(),[200,201],results.map(item=>item.body).join('\n'));
    assert.deepEqual(results[0].json(),results[1].json());
    assert.equal((await call('PUT',path,manager,{...payload,reviewDue:days(4)})).statusCode,409);
    assert.equal((await call('GET','/'+id+'/missed-exceptions',manager)).json().currentDue,days(-2));
    const completed=await call('PUT','/'+id+'/completions/'+days(-2),manager,{observation:'Observed clean operation and no loose latch hardware.'});
    assert.equal(completed.statusCode,201,completed.body);
    assert.equal(completed.json().plan.nextDue,days(12));
    const history=(await call('GET','/'+id+'/missed-exceptions',manager)).json();
    assert.deepEqual(history.exceptions,[results[0].json()]);
    assert.equal(history.currentDue,days(12));
    assert.equal((await call('PUT','/'+id+'/missed-exceptions/'+days(-1),manager,payload)).statusCode,409);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_preventive_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
