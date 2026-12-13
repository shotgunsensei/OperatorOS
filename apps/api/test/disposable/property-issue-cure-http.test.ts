import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyIssueCureSchema,verifyPropertyIssueCureSchema} from '../../src/lib/industry/property-issue-cure.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/issue-cure';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA issue cure pins represented owner, immutable references and separate resolution', async ()=>{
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
  await applyPropertyIssueCureSchema(databasePool);
  await applyPropertyIssueCureSchema(databasePool);
  await verifyPropertyIssueCureSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,alternate]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,alternate].map(user=>({
      tenantId:tenant,userId:user.id,role:user===vendor?'member' as const:'admin' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,alternate].map(user=>({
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
    const {registerPropertyIssueCureRoutes}=await import('../../src/routes/property-issue-cure-routes.js');
    registerPropertyIssueCureRoutes(app);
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
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const ownerId=randomUUID(),asOf='2026-02-01';
    const owner=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/primary-owner-ledger/'+unit.id+'/transfers/'+ownerId,
      headers:signed(manager),payload:{ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true}});
    assert.equal(owner.statusCode,201,owner.body);
    const lookup=await call('GET','/designation/'+unit.id+'?asOf='+asOf,manager);
    assert.equal(lookup.statusCode,200,lookup.body);
    assert.deepEqual(lookup.json(),{receiptId:ownerId,asOf});
    assert.equal((await call('GET','/designation/'+unit.id+'?asOf='+asOf,vendor)).statusCode,403);
    const id=randomUUID(),path='/'+id;
    const body={unitId:unit.id,title:'Synthetic guard rail observation',summary:'Internal record of a fictional guard rail observation.',
      dueOn:'2026-12-31',representation:{asOf,receiptId:ownerId,confirmed:true}};
    assert.equal((await call('PUT',path,manager,{...body,representation:{asOf,receiptId:randomUUID(),confirmed:true}})).statusCode,409);
    assert.equal((await call('PUT',path,manager,{...body,representation:{...body.representation,confirmed:false}})).statusCode,400);
    const opened=await call('PUT',path,manager,body);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',path,manager,body)).json(),opened.json());
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',path,reviewer)).json().current.summary,undefined);
    const route={revision:1,investigatorId:alternate.id,reviewerId:reviewer.id};
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:manager.id})).statusCode,409);
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT',path+'/route',manager,{...route,reviewerId:alternate.id})).statusCode,409);
    const routed=await call('PUT',path+'/route',manager,route);
    assert.equal(routed.statusCode,200,routed.body);
    const ev=path+'/evidence/'+randomUUID();
    const evidence={kind:'observation',sourceRef:'SYNTHETIC-LOG-1',notes:'Initial observation only, not a completion check.'};
    assert.equal((await call('PUT',ev,reviewer,evidence)).statusCode,404);
    assert.equal((await call('PUT',ev,alternate,{...evidence,sourceRef:'https://example.test/private'})).statusCode,400);
    const recorded=await call('PUT',ev,alternate,evidence);
    assert.equal(recorded.statusCode,201,recorded.body);
    assert.deepEqual((await call('PUT',ev,alternate,evidence)).json(),recorded.json());
    assert.equal((await call('PUT',ev,alternate,{...evidence,notes:'Attempt to overwrite observation notes.'})).statusCode,409);
    const before=(await call('GET',path,reviewer)).json().current;
    const close={revision:before.revision,digest:before.digest,outcome:'cure_recorded',reason:'The fictional unit was rechecked.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',path+'/resolve',reviewer,close)).statusCode,409);
    const cured=await call('PUT',path+'/evidence/'+randomUUID(),alternate,{...evidence,kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-2'});
    assert.equal(cured.statusCode,201,cured.body);
    assert.equal((await call('PUT',path+'/resolve',reviewer,close)).statusCode,409);
    const updated=(await call('GET',path,reviewer)).json().current;
    assert.equal(updated.ownerReceiptId,ownerId);
    assert.equal(updated.ownerAccountId,undefined);
    const fresh={...close,revision:updated.revision,digest:updated.digest};
    assert.equal((await call('PUT',path+'/resolve',alternate,fresh)).statusCode,404);
    const reviewed=await Promise.all([1,2].map(()=>call('PUT',path+'/resolve',reviewer,fresh)));
    assert.ok(reviewed.every(r=>r.statusCode===200),reviewed.map(r=>r.body).join('\n'));
    assert.deepEqual(reviewed[0].json(),reviewed[1].json());
    assert.match(reviewed[0].json().resolutionHash,/^[a-f0-9]{64}$/);
    assert.equal((await call('PUT',path+'/resolve',reviewer,{...fresh,reason:'Attempt to revise the signed receipt.'})).statusCode,409);
    assert.equal((await call('PUT',path+'/evidence/'+randomUUID(),alternate,evidence)).statusCode,409);
    assert.equal((await call('GET','',manager)).json().issues[0].summary,undefined);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_internal_issues','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
