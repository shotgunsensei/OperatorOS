import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyReconciliationEvidenceSchema,verifyPropertyReconciliationEvidenceSchema} from '../../src/lib/industry/property-reconciliation-evidence.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAccountingEvidenceSchema} from '../../src/lib/industry/property-accounting-evidence.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/synthetic-reconciliation';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('Synthetic reconciliation acknowledges one exact or different row without posting or settling', async ()=>{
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
  await applyPropertyReconciliationEvidenceSchema(databasePool);
  await applyPropertyReconciliationEvidenceSchema(databasePool);
  await verifyPropertyReconciliationEvidenceSchema(databasePool);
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
    const {registerPropertyReconciliationEvidenceRoutes}=await import('../../src/routes/property-reconciliation-evidence-routes.js');
    const dormant=Fastify();
    try {
      assert.equal(await registerPropertyReconciliationEvidenceRoutes(dormant),'disabled');
      assert.equal(await registerPropertyReconciliationEvidenceRoutes(dormant,{syntheticTraining:true,environment:{}}),'disabled');
      await dormant.ready();
      assert.equal((await dormant.inject({method:'GET',url:base})).statusCode,404);
    } finally {await dormant.close();}
    assert.equal(await registerPropertyReconciliationEvidenceRoutes(app,{syntheticTraining:true}),'registered');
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
    const manage=(path:string,data:Record<string,unknown>,person:FixtureUser=manager)=>
      api.inject({method:'PUT',url:'/v1/modules/'+slug+path,headers:signed(person),payload:data});
    assert.equal((await manage('/private-cases/portal-only/'+vendor.id,{})).statusCode,200);
    const ownerReceiptId=randomUUID(),intakeId=randomUUID(),asOf='2026-02-01';
    const ownership=await manage('/primary-owner-ledger/'+unit.id+'/transfers/'+ownerReceiptId,{
      ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true});
    assert.equal(ownership.statusCode,201,ownership.body);
    const intake=await manage('/accounting-evidence/'+intakeId,{unitId:unit.id,asOf,receiptId:ownerReceiptId,syntheticOnlyConfirmed:true});
    assert.equal(intake.statusCode,201,intake.body);
    const evidence='/accounting-evidence/'+intakeId+'/entries/';
    const record=async(id:string,data:Record<string,unknown>)=>{
      const proposed=await manage(evidence+id,data);
      assert.equal(proposed.statusCode,201,proposed.body);
      return proposed.json();
    };
    const seal=async(id:string,digest:string)=>{
      const sealed=await manage(evidence+id+'/seal',{digest,internalOnlyConfirmed:true},reviewer);
      assert.equal(sealed.statusCode,200,sealed.body);
    };
    const baseFacts={kind:'obligation',relatedId:null,amountCents:10001,method:null,sourceRef:'SYNTH-BASE-OBLIGATION',
      recordedOn:'2026-02-10',note:'Fictional sources only. Nothing posted.',syntheticOnlyConfirmed:true};
    const baseId=randomUUID();
    await seal(baseId,(await record(baseId,baseFacts)).digest);
    const firstId=randomUUID(),secondId=randomUUID(),thirdId=randomUUID();
    const facts={...baseFacts,kind:'historical_credit',relatedId:baseId,amountCents:4250,method:'check',
      sourceRef:'SYNTH-FIRST-CHECK',recordedOn:'2026-02-11'};
    await seal(firstId,(await record(firstId,facts)).digest);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    const selected=(await call('GET','',manager)).json().candidates.find((r:{evidenceId:string})=>r.evidenceId===firstId);
    assert.ok(selected);
    assert.equal(selected.unitId,unit.id);
    assert.equal(selected.ownerReceiptId,ownerReceiptId);
    assert.equal(selected.sourceRef,undefined);
    assert.equal(selected.ownerAccountId,undefined);
    const id=randomUUID(),path='/'+id;
    const input={intakeId,evidenceId:firstId,sourceDigest:selected.sourceDigest,rowToken:'FIXTURE-ROW-A01',rowCents:4250,rowOn:'2026-02-11',syntheticOnlyConfirmed:true};
    assert.equal((await call('PUT',path,manager,{...input,rowToken:'10001123456000'})).statusCode,400);
    assert.equal((await call('PUT',path,manager,{...input,accountNumber:'123000'})).statusCode,400);
    assert.equal((await call('PUT',path,manager,{...input,rowCents:42.5})).statusCode,400);
    assert.equal((await call('PUT',path,manager,{...input,sourceDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',path,manager,{...input,rowOn:'2099-01-01'})).statusCode,409);
    const first=await call('PUT',path,manager,input);
    assert.equal(first.statusCode,201,first.body);
    assert.equal(first.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',path,manager,input)).json(),first.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,input)).statusCode,409);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const ack=(comparisonId:string,user:FixtureUser,digest:string,outcome:string,reason:string|null)=>
      call('PUT','/'+comparisonId+'/acknowledge',user,{digest,outcome,reason,syntheticOnlyConfirmed:true});
    assert.equal((await ack(id,manager,first.json().digest,'exact',null)).statusCode,409);
    assert.equal((await ack(id,resident,first.json().digest,'exact',null)).statusCode,409);
    const same=await Promise.all([1,2].map(()=>ack(id,reviewer,first.json().digest,'exact',null)));
    assert.ok(same.every(r=>r.statusCode===200),same.map(r=>r.body).join('\n'));
    assert.deepEqual(same[0].json(),same[1].json());
    assert.equal(same[0].json().differenceCents,0);
    assert.equal(same[0].json().noSettlement,true);
    assert.equal(same[0].json().accountNumber,undefined);
    await seal(secondId,(await record(secondId,{...facts,amountCents:2000,sourceRef:'SYNTH-SECOND-CHECK'})).digest);
    const selectedSecond=(await call('GET','',manager)).json().candidates.find((r:{evidenceId:string})=>r.evidenceId===secondId);
    const varianceId=randomUUID(),secondInput={...input,evidenceId:secondId,sourceDigest:selectedSecond.sourceDigest,rowCents:1999,rowOn:'2026-02-12'};
    assert.equal((await call('PUT','/'+varianceId,manager,secondInput)).statusCode,409);
    const variance=await call('PUT','/'+varianceId,manager,{...secondInput,rowToken:'FIXTURE-ROW-A02'});
    assert.equal(variance.statusCode,201,variance.body);
    assert.equal(variance.json().differenceCents,-1);
    assert.equal(variance.json().dateMatches,false);
    assert.equal((await ack(varianceId,reviewer,variance.json().digest,'exact',null)).statusCode,409);
    const reviewed=await ack(varianceId,reviewer,variance.json().digest,'exception','Fictional one-cent and date difference retained.');
    assert.equal(reviewed.statusCode,200,reviewed.body);
    assert.equal(reviewed.json().outcome,'exception');
    assert.match(reviewed.json().acknowledgmentHash,/^[a-f0-9]{64}$/);
    await seal(thirdId,(await record(thirdId,{...facts,amountCents:1000,sourceRef:'SYNTH-THIRD-CHECK'})).digest);
    const selectedThird=(await call('GET','',manager)).json().candidates.find((r:{evidenceId:string})=>r.evidenceId===thirdId);
    const third=await call('PUT','/'+randomUUID(),manager,{...input,evidenceId:thirdId,sourceDigest:selectedThird.sourceDigest,
      rowCents:1000,rowToken:'FIXTURE-ROW-A03'});
    assert.equal(third.statusCode,201,third.body);
    const reversal=randomUUID();
    await seal(reversal,(await record(reversal,{...baseFacts,kind:'reversal',relatedId:thirdId,amountCents:null,
      sourceRef:'SYNTH-THIRD-REVERSAL',recordedOn:'2026-02-12'})).digest);
    assert.equal((await ack(third.json().id,reviewer,third.json().digest,'exact',null)).statusCode,409);
    assert.equal((await call('GET','/'+third.json().id,manager)).json().sourceCurrent,false);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_synthetic_reconciliation_comparisons','hoa_accounting_intakes','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
