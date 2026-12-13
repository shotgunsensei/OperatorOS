import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyAccountingEvidenceSchema,verifyPropertyAccountingEvidenceSchema} from '../../src/lib/industry/property-accounting-evidence.js';
import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/accounting-evidence';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA accounting training intake seals scoped integer-cent evidence without posting', async ()=>{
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
  await applyPropertyAccountingEvidenceSchema(databasePool);
  await applyPropertyAccountingEvidenceSchema(databasePool);
  await verifyPropertyAccountingEvidenceSchema(databasePool);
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
    const {registerPropertyAccountingEvidenceRoutes}=await import('../../src/routes/property-accounting-evidence-routes.js');
    const dormant=Fastify();
    try {
      registerPropertyAccountingEvidenceRoutes(dormant);
      await dormant.ready();
      assert.equal((await dormant.inject({method:'GET',url:base})).statusCode,404);
    } finally {await dormant.close();}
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
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const receiptId=randomUUID(),asOf='2026-02-01';
    const owner=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/primary-owner-ledger/'+unit.id+'/transfers/'+receiptId,
      headers:signed(manager),payload:{ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true}});
    assert.equal(owner.statusCode,201,owner.body);
    const lookup=await call('GET','/designation/'+unit.id+'?asOf='+asOf,manager);
    assert.equal(lookup.statusCode,200,lookup.body);
    assert.deepEqual(lookup.json(),{receiptId,asOf});
    const intakeId=randomUUID(),path='/'+intakeId;
    const init={unitId:unit.id,asOf,receiptId,syntheticOnlyConfirmed:true};
    assert.equal((await call('PUT',path,vendor,init)).statusCode,403);
    assert.equal((await call('PUT',path,manager,{...init,receiptId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',path,manager,{...init,syntheticOnlyConfirmed:false})).statusCode,400);
    const opened=await call('PUT',path,manager,init);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const pending=(key:string,body:Record<string,unknown>)=>call('PUT',path+'/entries/'+key,manager,body);
    const seal=(key:string,user:FixtureUser,digest:string)=>call('PUT',path+'/entries/'+key+'/seal',user,{digest,internalOnlyConfirmed:true});
    const obligationId=randomUUID();
    const original={kind:'obligation',relatedId:null,amountCents:10001,method:null,sourceRef:'SYNTH-OBLIGATION-1',
      recordedOn:'2026-02-10',note:'Fictional fixed evidence only.',syntheticOnlyConfirmed:true};
    const proposed=await pending(obligationId,original);
    assert.equal(proposed.statusCode,201,proposed.body);
    assert.equal((await call('GET',path,manager)).json().statement.entries.length,0);
    assert.equal((await seal(obligationId,manager,proposed.json().digest)).statusCode,409);
    assert.equal((await seal(obligationId,resident,proposed.json().digest)).statusCode,409);
    const approved=await seal(obligationId,reviewer,proposed.json().digest);
    assert.equal(approved.statusCode,200,approved.body);
    const creditId=randomUUID();
    const credit={...original,kind:'historical_credit',relatedId:obligationId,amountCents:4250,method:'check',
      sourceRef:'SYNTH-CHECK-REFERENCE',recordedOn:'2026-02-11',note:'Fictional historical check reference.'};
    const linked=await pending(creditId,credit);
    assert.equal(linked.statusCode,201,linked.body);
    assert.equal((await seal(creditId,reviewer,linked.json().digest)).statusCode,200);
    const partial=(await call('GET',path,manager)).json();
    assert.equal(partial.statement.obligationEvidenceCents,10001);
    assert.equal(partial.statement.historicalCreditCents,4250);
    assert.equal(partial.statement.unmatchedEvidenceCents,5751);
    assert.ok(partial.statement.entries.every((e:Record<string,unknown>)=>!('sourceRef' in e)&&!('note' in e)&&!('ownerAccountId' in e)));
    const excessKey=randomUUID();
    const excess=await pending(excessKey,{...credit,amountCents:6000,sourceRef:'SYNTH-EXCESS-REFERENCE'});
    assert.equal(excess.statusCode,201,excess.body);
    assert.equal((await seal(excessKey,reviewer,excess.json().digest)).statusCode,409);
    const reversal={...original,kind:'reversal',relatedId:creditId,amountCents:null,recordedOn:'2026-02-12'};
    const reversals=await Promise.all(['SYNTH-REVERSAL-1','SYNTH-REVERSAL-2'].map(async sourceRef=>{
      const id=randomUUID(),response=await pending(id,{...reversal,sourceRef});
      assert.equal(response.statusCode,201,response.body);
      assert.equal(response.json().amountCents,4250);
      return {id,digest:response.json().digest};
    }));
    const outcomes=await Promise.all(reversals.map(r=>seal(r.id,reviewer,r.digest)));
    assert.deepEqual(outcomes.map(r=>r.statusCode).sort(),[200,409],outcomes.map(r=>r.body).join('\n'));
    const redacted=(await call('GET',path,reviewer)).json();
    assert.equal(redacted.statement.reversalEvidenceCents,4250);
    assert.equal(redacted.statement.unmatchedEvidenceCents,10001);
    assert.equal(redacted.statement.entries.length,3);
    assert.equal(redacted.intake.ownerAccountId,undefined);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_accounting_intakes','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
