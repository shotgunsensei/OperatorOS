import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertySyntheticBankPreviewSchema} from '../../src/lib/industry/property-synthetic-bank-preview.js';
import {registerPropertySyntheticBankPreviewRoutes} from '../../src/routes/property-synthetic-bank-preview-routes.js';
import {applyPropertySyntheticBankMatchingSchema} from '../../src/lib/industry/property-synthetic-bank-matching.js';
import {registerPropertySyntheticBankMatchingRoutes} from '../../src/routes/property-synthetic-bank-matching-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/synthetic-bank-previews';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed fixture-only candidates distinguish duplicate, ambiguous, unsupported and absent evidence', async ()=>{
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
  await applyPropertySyntheticBankPreviewSchema(databasePool);
  await applyPropertySyntheticBankPreviewSchema(databasePool);
  await applyPropertySyntheticBankMatchingSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,poster]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,poster].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,poster].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:user===vendor?'user' as const:'manager' as const,
    })));
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    assert.equal(await registerPropertySyntheticBankPreviewRoutes(app),'disabled');
    assert.equal(await registerPropertySyntheticBankPreviewRoutes(app,{syntheticTraining:true}),'registered');
    assert.equal(await registerPropertySyntheticBankMatchingRoutes(app),'disabled');
    assert.equal(await registerPropertySyntheticBankMatchingRoutes(app,{syntheticTraining:true}),'registered');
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

    const fixture=readFileSync(new URL('./fixtures/hoa-synthetic-bank-candidate-matrix.csv',import.meta.url),'utf8');
    const inputs={syntheticOnlyConfirmed:true,fixtureCsv:fixture};
    const id=randomUUID();

    const created=await call('PUT','/'+id,manager,inputs);
    assert.equal(created.statusCode,201,created.body);
    const fingerprint=created.json().fingerprint;
    const addFixture=(at:string,direction:string,cents:number,kind='fixture-bank-direction',tenantId=tenant,first=reviewer,last=poster)=>
      databasePool.query(`INSERT INTO hoa_synthetic_bank_match_fixtures
        (tenant_id,evidence_id,occurred_on,direction,cents,fixture_kind,prepared_by,independent_witness,witnessed_at)
        VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,now())`,[tenantId,randomUUID(),at,direction,cents,kind,first.id,last.id]);
    await addFixture('2025-01-03','credit',101);
    await addFixture('2025-01-04','debit',102);
    await addFixture('2025-01-04','debit',102);
    await addFixture('2025-01-05','credit',103);
    await addFixture('2025-01-06','credit',104,'fixture-operational-only');
    await addFixture('2025-01-07','debit',105,'fixture-bank-direction',outsider.currentTenantId);
    await addFixture('2025-01-07','debit',105,'fixture-bank-direction',tenant,manager,poster);
    await addFixture('2025-01-07','debit',105,'fixture-bank-direction',tenant,vendor,poster);
    await addFixture('2025-01-08','debit',105);
    const match=(by:FixtureUser,tenantId=tenant,hash=fingerprint,from='2025-01-01',to='2025-01-31')=>
      api.inject({method:'GET',url:'/v1/modules/'+slug+'/synthetic-bank-candidates/'+id+'?from='+from+'&to='+to+'&fingerprint='+hash,
        headers:signed(by,tenantId)});
    const result=await match(manager);
    assert.equal(result.statusCode,200,result.body);
    assert.equal(result.headers['cache-control'],'no-store');
    assert.deepEqual(result.json().rows.map((row:{ordinal:number;reason:string;testCandidateCount:number})=>
     [row.ordinal,row.reason,row.testCandidateCount]),[
      [1,'duplicate-bank-row',0],[2,'duplicate-bank-row',0],[3,'one-exact-candidate-only',1],
      [4,'multiple-equal-candidates',2],[5,'wrong-direction',0],[6,'non-bank-source-only',0],
      [7,'no-eligible-exact-evidence',0],[8,'out-of-window',0],
    ]);
    assert.equal(result.json().noSettlementOrMatchingApplied,true);
    assert.deepEqual(Object.keys(result.json().rows[2]).sort(),['ordinal','reason','testCandidateCount']);
    assert.doesNotMatch(result.body,/witness|vendor|account|reference|sourceId|evidenceId/);
    assert.equal((await match(reviewer)).statusCode,404);
    assert.equal((await match(vendor)).statusCode,403);
    assert.equal((await match(outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await match(manager,tenant,'f'.repeat(64))).statusCode,409);
    assert.equal((await match(manager,tenant,fingerprint,'2025-01-01','2025-02-01')).statusCode,409);
    assert.equal((await match(manager,tenant,fingerprint,'2025-01-31','2025-01-01')).statusCode,409);
    assert.deepEqual((await match(manager)).json(),result.json());
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_synthetic_bank_match_fixtures','hoa_synthetic_bank_previews','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
