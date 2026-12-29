import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyTimeZoneSchema,verifyPropertyTimeZoneSchema} from '../../src/lib/industry/property-time-zone.js';
import {mountPropertyManagedUnitTimeZonesIfEnabled} from '../../src/lib/industry/property-time-zone-integration.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/managed-unit-time-zones';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed exact-unit local zone history serializes changes without broadening access', async ()=>{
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
  const Fastify=(await import('fastify')).default;
  const incomplete=Fastify();
  const enabled={OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED:'1'};
  try{
    assert.equal(await mountPropertyManagedUnitTimeZonesIfEnabled(incomplete,enabled),'schema_unavailable');
    assert.equal((await incomplete.inject({url:base+'/access'})).statusCode,404);
  }finally{await incomplete.close();}
  await applyPropertyTimeZoneSchema(databasePool);
  await applyPropertyTimeZoneSchema(databasePool);
  await verifyPropertyTimeZoneSchema(databasePool);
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
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    const disabled=Fastify();
    try{
      assert.equal(await mountPropertyManagedUnitTimeZonesIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({url:base+'/access'})).statusCode,404);
      assert.equal((await disabled.inject({url:base+'/'+unit.id})).statusCode,404);
    }finally{await disabled.close();}
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    assert.equal(await mountPropertyManagedUnitTimeZonesIfEnabled(app,enabled),'registered');
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);

    const access=await call('GET','/access',manager);
    assert.equal(access.statusCode,200);
    assert.equal(access.headers['cache-control'],'no-store');
    assert.deepEqual(access.json(),{enabled:true});
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    assert.equal((await call('GET','/access',resident)).statusCode,403);
    const path='/'+unit.id;
    const declare=(id:string,body:Record<string,unknown>,person=manager,tenantId=tenant)=>
      call('PUT',path+'/declarations/'+id,person,body,tenantId);
    assert.deepEqual((await call('GET',path,manager)).json(),{current:null,history:[]});
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,resident)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const first={zone:'America/New_York',expectedPreviousHash:null,locationZoneConfirmed:true};
    for(const zone of ['+05:30','US/Eastern123','EST','Etc/GMT+5','Mars/Olympus'])assert.equal((await declare(randomUUID(),{...first,zone})).statusCode,400);
    assert.equal((await declare(randomUUID(),{...first,address:'Do not accept address'})).statusCode,400);
    assert.equal((await declare(randomUUID(),first,vendor)).statusCode,403);
    const firstId=randomUUID();
    const initial=await declare(firstId,first);
    assert.equal(initial.statusCode,201,initial.body);
    const original=initial.json();
    assert.equal(original.zone,'America/New_York');
    assert.equal(initial.headers['cache-control'],'no-store');
    const editA={...first,zone:'America/Chicago',expectedPreviousHash:original.eventHash};
    const editB={...editA,zone:'America/Denver'};
    const raced=await Promise.all([declare(randomUUID(),editA),declare(randomUUID(),editB)]);
    assert.deepEqual(raced.map(r=>r.statusCode).sort(),[201,409],raced.map(r=>r.body).join('\n'));
    const winner=raced.find(r=>r.statusCode===201)!.json();
    assert.equal(winner.version,2);
    assert.equal(winner.priorHash,original.eventHash);
    assert.deepEqual((await declare(firstId,first)).json(),original);
    assert.deepEqual((await call('GET',path,manager)).json(),{current:winner,history:[winner,original]});
    assert.doesNotMatch((await call('GET',path,manager)).body,/address|booking|actor_key/);
    const zoneUnits=await db.insert(moduleWorkflowItems).values(['ZONE-A','ZONE-B'].map(code=>({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Fictional location '+code,status:'active',data:{propertyName:'Synthetic property',unitCode:code}}))).returning();
    const zoneBatchPath='/initial-batches/'+randomUUID(),zoneBatch={zone:'America/New_York',entries:zoneUnits.map(u=>({unitId:u.id,unitVersion:u.version,eventId:randomUUID()})),eachLocationZoneConfirmed:true};
    assert.equal((await call('GET','/undeclared-options',vendor)).statusCode,403);
    const undeclared=await call('GET','/undeclared-options',manager);assert.equal(undeclared.statusCode,200,undeclared.body);assert.ok(zoneUnits.every(u=>undeclared.json().units.some((x:any)=>x.id===u.id&&x.version===u.version)));assert.ok(!undeclared.json().units.some((x:any)=>x.id===unit.id));
    assert.equal((await call('PUT',zoneBatchPath,manager,{...zoneBatch,entries:[zoneBatch.entries[0],{...zoneBatch.entries[1],unitVersion:99}]})).statusCode,409);
    assert.equal((await call('GET','/'+zoneUnits[0].id,manager)).json().current,null);
    const zoneProof=await call('PUT',zoneBatchPath,manager,zoneBatch);assert.equal(zoneProof.statusCode,201,zoneProof.body);
    assert.equal(zoneProof.json().declarations.length,2);
    for(const e of zoneBatch.entries){const recorded=zoneProof.json().declarations.find((r:any)=>r.unitId===e.unitId);assert.equal(recorded.id,e.eventId);assert.equal(recorded.version,1);assert.equal((await call('GET','/'+e.unitId,manager)).json().current.eventHash,recorded.eventHash);}
    assert.deepEqual((await call('POST',zoneBatchPath+'/recover',manager,zoneBatch)).json(),zoneProof.json());
    assert.equal((await call('PUT','/initial-batches/'+randomUUID(),manager,zoneBatch)).statusCode,409);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_unit_time_zone_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
