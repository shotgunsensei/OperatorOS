import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyHistoricalVendorRefSchema,verifyPropertyHistoricalVendorRefSchema} from '../../src/lib/industry/property-vendor-historical-ref.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import {applyPropertyVendorCloseoutSchema} from '../../src/lib/industry/property-vendor-closeout.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-historical-refs';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('Historical vendor reference requires exact accepted and independently reviewed invoice and a separate verifier', async ()=>{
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
  await applyPropertyVendorWorkSchema(databasePool);
  await applyPropertyVendorCloseoutSchema(databasePool);
  await applyPropertyHistoricalVendorRefSchema(databasePool);
  await applyPropertyHistoricalVendorRefSchema(databasePool);
  await verifyPropertyHistoricalVendorRefSchema(databasePool);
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
      tenantId:tenant,userId:user.id,role:user===reviewer?'admin' as const:'member' as const,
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_VENDOR_REFERENCE_ENABLED:'1'});
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const work='/v1/modules/'+slug+'/vendor-work/';
    const closeout='/v1/modules/'+slug+'/vendor-closeout-reviews/';
    const operate=(base:string,path:string,user:FixtureUser,payload:Record<string,unknown>)=>
      api.inject({method:'PUT',url:base+path,payload,headers:signed(user)});
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const enabled=await call('GET','/access',manager);
    assert.deepEqual(enabled.json(),{enabled:true});
    assert.equal(enabled.headers['cache-control'],'no-store');
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    const {mountPropertyHistoricalVendorRefIfEnabled}=await import('../../src/lib/industry/property-vendor-historical-ref-integration.js');
    const disabled=Fastify();
    try{
      assert.equal(await mountPropertyHistoricalVendorRefIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({method:'GET',url:base+'/access'})).statusCode,404);
    }finally{await disabled.close();}

    const jobId=randomUUID(),reviewId=randomUUID(),refId=randomUUID();
    const dispatched=await operate(work,jobId,manager,{unitId:unit.id,vendorId:vendor.id,instructions:'Inspect the synthetic exterior guard.'});
    assert.equal(dispatched.statusCode,201,dispatched.body);
    const quote=await operate(closeout,reviewId,manager,{jobId,quoteReference:'FIXTURE-QUOTE-A',quoteCents:10001});
    assert.equal(quote.statusCode,201,quote.body);
    assert.deepEqual((await call('GET','',manager)).json().reviewedInvoices,[]);
    const pending={reviewId,sourceDigest:'0'.repeat(64),referenceCode:'FICTIONAL-REF-A',amountCents:10789,occurredOn:'2026-12-01',evidenceOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+refId,manager,pending)).statusCode,409);
    assert.equal((await operate(work,jobId+'/proof',vendor,{proof:'Synthetic accepted work proof.'})).statusCode,200);
    assert.equal((await operate(work,jobId+'/accept',manager,{})).statusCode,200);
    const invoice=await operate(closeout,reviewId+'/invoice',manager,{invoiceReference:'FIXTURE-INVOICE-A',invoiceCents:10789,varianceReason:'Synthetic variance.'});
    assert.equal(invoice.statusCode,200,invoice.body);
    assert.deepEqual((await call('GET','',manager)).json().reviewedInvoices,[]);
    const reviewed=await operate(closeout,reviewId+'/confirm',reviewer,{digest:invoice.json().digest,internalOnlyConfirmed:true});
    assert.equal(reviewed.statusCode,200,reviewed.body);
    const [eligible]=(await call('GET','',manager)).json().reviewedInvoices;
    assert.equal(eligible.id,reviewId);
    assert.equal(eligible.invoiceCents,10789);
    const body={...pending,sourceDigest:eligible.sourceDigest};
    assert.equal((await call('PUT','/'+refId,vendor,body)).statusCode,403);
    assert.equal((await call('PUT','/'+refId,manager,{...body,amountCents:10001})).statusCode,409);
    assert.equal((await call('PUT','/'+refId,manager,{...body,occurredOn:'2099-01-01'})).statusCode,409);
    assert.equal((await call('PUT','/'+refId,manager,{...body,referenceCode:'https://example.test/private'})).statusCode,400);
    const proposed=await call('PUT','/'+refId,manager,body);
    assert.equal(proposed.statusCode,201,proposed.body);
    assert.equal(proposed.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT','/'+refId,manager,body)).json(),proposed.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...body,referenceCode:'DIFFERENT-REFERENCE'})).statusCode,409);
    assert.equal((await call('GET','/'+refId,vendor)).statusCode,403);
    assert.equal((await call('GET','/'+refId,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const allocationPath='/'+refId+'/fund-allocation';
    assert.equal((await call('GET',allocationPath,manager)).statusCode,404);
    const verification={digest:proposed.json().digest,note:'Matched to historical synthetic reference only.',evidenceOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+refId+'/verify',manager,verification)).statusCode,409);
    assert.equal((await call('PUT','/'+refId+'/verify',reviewer,{...verification,digest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('GET','/'+refId,reviewer)).json().canVerify,true);
    const result=await Promise.all([1,2].map(()=>call('PUT','/'+refId+'/verify',reviewer,verification)));
    assert.ok(result.every(r=>r.statusCode===200),result.map(r=>r.body).join('\n'));
    assert.deepEqual(result[0].json(),result[1].json());
    assert.match(result[0].json().verificationHash,/^[a-f0-9]{64}$/);
    assert.equal(result[0].json().amountCents,10789);
    assert.equal(result[0].json().providerStatus,undefined);
    assert.equal((await call('PUT','/'+refId+'/verify',reviewer,{...verification,note:'Attempt to change the immutable verification.'})).statusCode,409);
    const initialAllocation=await call('GET',allocationPath,manager);
    assert.equal(initialAllocation.statusCode,200,initialAllocation.body);
    const basis=initialAllocation.json().basis;assert.equal(basis.amountCents,10789);
    assert.equal(basis.verificationHash,result[0].json().verificationHash);assert.equal(initialAllocation.json().allocation,null);
    assert.doesNotMatch(JSON.stringify(basis),/FIXTURE-INVOICE|FICTIONAL-REF|Synthetic accepted work proof/);
    const draft={expectedVersion:0,sourceSeal:basis.sourceSeal,operatingCents:6000,reserveCents:4789,
      reason:'Synthetic maintenance allocation planning.',planningOnlyConfirmed:true};
    assert.equal((await call('PUT',allocationPath,manager,{...draft,reserveCents:4788})).statusCode,409);
    assert.equal((await call('PUT',allocationPath,manager,{...draft,sourceSeal:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',allocationPath,manager,{...draft,planningOnlyConfirmed:false})).statusCode,400);
    assert.equal((await call('GET',allocationPath,vendor)).statusCode,403);
    assert.equal((await call('GET',allocationPath,resident)).statusCode,403);
    assert.equal((await call('GET',allocationPath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const allocated=await call('PUT',allocationPath,manager,draft);
    assert.equal(allocated.statusCode,200,allocated.body);assert.equal(allocated.json().version,1);
    assert.deepEqual((await call('PUT',allocationPath,manager,draft)).json(),allocated.json());
    assert.equal((await call('PUT',allocationPath,reviewer,{...draft,expectedVersion:1})).statusCode,404);
    const amended=await call('PUT',allocationPath,manager,{...draft,expectedVersion:1,operatingCents:7000,reserveCents:3789});
    assert.equal(amended.statusCode,200,amended.body);assert.equal(amended.json().version,2);
    const confirm={expectedVersion:2,digest:amended.json().digest,planningOnlyConfirmed:true};
    assert.equal((await call('PUT',allocationPath+'/review',manager,confirm)).statusCode,409);
    assert.equal((await call('PUT',allocationPath+'/review',reviewer,{...confirm,digest:allocated.json().digest})).statusCode,409);
    const classified=await call('PUT',allocationPath+'/review',reviewer,confirm);
    assert.equal(classified.statusCode,200,classified.body);assert.equal(classified.json().state,'reviewed');assert.equal(classified.json().version,3);
    assert.deepEqual((await call('PUT',allocationPath+'/review',reviewer,confirm)).json(),classified.json());
    assert.equal((await call('PUT',allocationPath,manager,{...draft,expectedVersion:3})).statusCode,409);
    assert.equal((await call('GET','/'+refId,manager)).json().reference.amountCents,10789);
    const native=await databasePool.query<{invoice_cents:number}>(`SELECT invoice_cents FROM hoa_vendor_closeout_reviews WHERE tenant_id=$1 AND review_id=$2`,[tenant,reviewId]);
    assert.equal(native.rows[0].invoice_cents,10789);
    const generic=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/industry-operations',headers:signed(manager)});
    assert.doesNotMatch(generic.body,/Synthetic maintenance allocation planning/);
    assert.equal((await operate(work,jobId+'/revoke',manager,{})).statusCode,200);
    assert.equal((await call('GET',allocationPath,manager)).statusCode,409);
    assert.equal((await call('PUT',allocationPath+'/review',reviewer,confirm)).statusCode,409);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_vendor_historical_refs','hoa_vendor_closeout_reviews','hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
