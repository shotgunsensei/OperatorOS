import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOpeningEvidenceSchema,verifyPropertyOpeningEvidenceSchema} from '../../src/lib/industry/property-opening-evidence.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAccountingEvidenceSchema} from '../../src/lib/industry/property-accounting-evidence.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/synthetic-opening-evidence';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('Synthetic opening cents require a locally guarded exact owner pin and independent redacted statement', async ()=>{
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
  await applyPropertyAccountingEvidenceSchema(databasePool);
  await applyPropertyOpeningEvidenceSchema(databasePool);
  await applyPropertyOpeningEvidenceSchema(databasePool);
  await verifyPropertyOpeningEvidenceSchema(databasePool);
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
    const {registerPropertyOpeningEvidenceRoutes}=await import('../../src/routes/property-opening-evidence-routes.js');
    const dormant=Fastify();
    try {
      assert.equal(await registerPropertyOpeningEvidenceRoutes(dormant),'disabled');
      assert.equal(await registerPropertyOpeningEvidenceRoutes(dormant,{syntheticTraining:true,environment:{}}),'disabled');
      await dormant.ready();
      assert.equal((await dormant.inject({method:'GET',url:base})).statusCode,404);
    } finally {await dormant.close();}
    assert.equal(await registerPropertyOpeningEvidenceRoutes(app,{syntheticTraining:true}),'registered');
    const {registerPropertyAccountingEvidenceRoutes}=await import('../../src/routes/property-accounting-evidence-routes.js');
    registerPropertyAccountingEvidenceRoutes(app,undefined,{syntheticTraining:true});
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
    const put=(path:string,data:Record<string,unknown>)=>api.inject({method:'PUT',url:'/v1/modules/'+slug+path,headers:signed(manager),payload:data});
    assert.equal((await put('/private-cases/portal-only/'+vendor.id,{})).statusCode,200);
    const [unitTwo]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Another synthetic unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning();
    const asOf='2026-02-01',first=randomUUID(),second=randomUUID(),firstIntake=randomUUID(),secondIntake=randomUUID();
    const owner=(unitId:string,id:string,ownerAccountId:string,effectiveOn:string,expectedPriorId:string|null)=>
      put('/primary-owner-ledger/'+unitId+'/transfers/'+id,{ownerAccountId,effectiveOn,expectedPriorId,sourceConfirmed:true});
    const openIntake=(intakeId:string,unitId:string,receiptId:string)=>
      put('/accounting-evidence/'+intakeId,{unitId,asOf,receiptId,syntheticOnlyConfirmed:true});
    const primary=await owner(unit.id,first,resident.id,'2026-01-01',null);
    const other=await owner(unitTwo.id,second,resident.id,'2026-01-01',null);
    assert.equal(primary.statusCode,201,primary.body);
    assert.equal(other.statusCode,201,other.body);
    assert.equal((await openIntake(firstIntake,unit.id,first)).statusCode,201);
    assert.equal((await openIntake(secondIntake,unitTwo.id,second)).statusCode,201);
    const values={expectedOwnerReceiptId:first,openingCents:-12507,sourceCode:'SYNTHETIC-OPENING-ONE',
      note:'Fictional retained opening evidence only.',syntheticOnlyConfirmed:true};
    const id=randomUUID(),secondId=randomUUID(),path='/'+id;
    const propose=(intakeId:string,openingId:string,user:FixtureUser,data:Record<string,unknown>)=>
      call('PUT','/intakes/'+intakeId+'/openings/'+openingId,user,data);
    assert.equal((await propose(firstIntake,id,vendor,values)).statusCode,403);
    assert.equal((await propose(firstIntake,id,manager,{...values,expectedOwnerReceiptId:second})).statusCode,409);
    assert.equal((await propose(firstIntake,id,manager,{...values,syntheticOnlyConfirmed:false})).statusCode,400);
    assert.equal((await propose(firstIntake,id,manager,{...values,openingCents:12.5})).statusCode,400);
    const recorded=await propose(firstIntake,id,manager,values);
    assert.equal(recorded.statusCode,201,recorded.body);
    assert.equal(recorded.headers['cache-control'],'no-store');
    assert.deepEqual((await propose(firstIntake,id,manager,values)).json(),recorded.json());
    assert.equal((await propose(firstIntake,randomUUID(),manager,values)).statusCode,409);
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',path,manager)).json().statement,null);
    const review=(key:string,user:FixtureUser,digest:string)=>call('PUT','/'+key+'/review',user,{digest,syntheticOnlyConfirmed:true});
    assert.equal((await review(id,manager,recorded.json().digest)).statusCode,409);
    assert.equal((await review(id,resident,recorded.json().digest)).statusCode,409);
    assert.equal((await review(id,reviewer,'0'.repeat(64))).statusCode,409);
    const matches=await Promise.all([1,2].map(()=>review(id,reviewer,recorded.json().digest)));
    assert.ok(matches.every(result=>result.statusCode===200),matches.map(result=>result.body).join('\n'));
    assert.deepEqual(matches[0].json(),matches[1].json());
    const statement=matches[0].json().statement;
    assert.equal(statement.kind,'SYNTHETIC_HOA_OPENING_STATEMENT');
    assert.equal(statement.nonPosting,true);
    assert.equal(statement.unitId,unit.id);
    assert.equal(statement.ownerReceiptId,first);
    assert.equal(statement.asOf,asOf);
    assert.equal(statement.openingCents,-12507);
    assert.match(statement.reviewHash,/^[a-f0-9]{64}$/);
    for(const key of ['sourceCode','note','ownerAccountId','payment','balanceDue','actual'])assert.equal(statement[key],undefined);
    assert.equal((await propose(firstIntake,id,manager,{...values,openingCents:10000})).statusCode,409);
    const zero=await propose(secondIntake,secondId,manager,{...values,expectedOwnerReceiptId:second,openingCents:0,
      sourceCode:'SYNTHETIC-OPENING-ZERO'});
    assert.equal(zero.statusCode,201,zero.body);
    assert.equal(zero.json().openingCents,0);
    const transfer=await owner(unitTwo.id,randomUUID(),alternate.id,'2026-01-15',second);
    assert.equal(transfer.statusCode,201,transfer.body);
    assert.equal((await review(secondId,reviewer,zero.json().digest)).statusCode,409);
    assert.equal((await call('GET','/'+secondId,manager)).json().statement,null);
    assert.deepEqual((await call('GET',path,manager)).json().statement,statement);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_opening_cent_evidence','hoa_accounting_intakes','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
