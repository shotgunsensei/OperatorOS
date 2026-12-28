import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyVendorCloseoutSchema,verifyPropertyVendorCloseoutSchema} from '../../src/lib/industry/property-vendor-closeout.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-closeout-reviews';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA vendor quote/actual closeout checks acceptance, exact cents and independent review', async ()=>{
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
  await applyPropertyVendorCloseoutSchema(databasePool);
  await verifyPropertyVendorCloseoutSchema(databasePool);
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
    await registerModuleShellRoutes(app);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const work='/v1/modules/'+slug+'/vendor-work/';
    const job=(path:string,user:FixtureUser,payload:Record<string,unknown>)=>
      api.inject({method:'PUT',url:work+path,payload,headers:signed(user)});
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const id=randomUUID(),secondId=randomUUID(),jobId=randomUUID(),secondJob=randomUUID();
    const workBody={unitId:unit.id,vendorId:vendor.id,instructions:'Inspect the synthetic exterior guard and report findings.'};
    const firstDispatch=await job(jobId,manager,workBody);
    assert.equal(firstDispatch.statusCode,201,firstDispatch.body);
    const nextDispatch=await job(secondJob,manager,workBody);
    assert.equal(nextDispatch.statusCode,201,nextDispatch.body);
    const quote={jobId,quoteReference:'REFERENCE-Q01',quoteCents:10001};
    const invoice={invoiceReference:'REFERENCE-I01',invoiceCents:10789,varianceReason:'Extra fasteners documented in the signed completion.'};
    assert.equal((await call('GET','/work-options',vendor)).statusCode,403);
    assert.equal((await call('PUT','/'+id,vendor,quote)).statusCode,403);
    const choices=await call('GET','/work-options',manager);
    assert.equal(choices.statusCode,200,choices.body);
    assert.deepEqual(choices.json().jobs.map((j:{id:string})=>j.id).sort(),[jobId,secondJob].sort());
    const opened=await call('PUT','/'+id,manager,quote);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT','/'+id,manager,quote)).json(),opened.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,quote)).statusCode,409);
    assert.equal((await call('PUT','/'+id+'/invoice',manager,invoice)).statusCode,409);
    const accept=async(jobId:string)=>{
      const evidence=await job(jobId+'/proof',vendor,{proof:'Observed and retained the synthetic repair notes.'});
      assert.equal(evidence.statusCode,200,evidence.body);
      const accepted=await job(jobId+'/accept',manager,{});
      assert.equal(accepted.statusCode,200,accepted.body);
    };
    await accept(jobId);
    await accept(secondJob);
    assert.equal((await call('PUT','/'+id+'/invoice',manager,{...invoice,invoiceCents:107.89})).statusCode,400);
    assert.equal((await call('PUT','/'+id+'/invoice',manager,{...invoice,varianceReason:null})).statusCode,409);
    const recorded=await call('PUT','/'+id+'/invoice',manager,invoice);
    assert.equal(recorded.statusCode,200,recorded.body);
    assert.equal(recorded.json().varianceCents,788);
    assert.equal(recorded.json().state,'invoice_recorded');
    assert.deepEqual((await call('PUT','/'+id+'/invoice',manager,invoice)).json(),recorded.json());
    assert.equal((await call('PUT','/'+id+'/invoice',manager,{...invoice,invoiceCents:10800})).statusCode,409);
    const secondQuote=await call('PUT','/'+secondId,manager,{...quote,jobId:secondJob});
    assert.equal(secondQuote.statusCode,201,secondQuote.body);
    assert.equal((await call('PUT','/'+secondId+'/invoice',manager,{...invoice,invoiceReference:'reference-i01'})).statusCode,409);
    assert.equal((await call('GET','/'+id,manager)).json().internalCostReview,null);
    const ack={digest:recorded.json().digest,internalOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+id+'/confirm',manager,ack)).statusCode,409);
    assert.equal((await call('PUT','/'+id+'/confirm',reviewer,{...ack,digest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('GET','/'+id,vendor)).statusCode,403);
    assert.equal((await call('GET','/'+id,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const secondActual=await call('PUT','/'+secondId+'/invoice',manager,{invoiceReference:'REFERENCE-I02',invoiceCents:10001,varianceReason:null});
    assert.equal(secondActual.statusCode,200,secondActual.body);
    const batch={entries:[{id,digest:ack.digest},{id:secondId,digest:secondActual.json().digest}],internalOnlyConfirmed:true};
    assert.equal((await call('PUT','/confirm-batch',manager,batch)).statusCode,409);
    assert.equal((await call('PUT','/confirm-batch',vendor,batch)).statusCode,403);
    assert.equal((await call('PUT','/confirm-batch',reviewer,{...batch,entries:[batch.entries[0],{...batch.entries[1],digest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET','/'+id,manager)).json().review.state,'invoice_recorded');
    const batchResult=await call('PUT','/confirm-batch',reviewer,batch);
    assert.equal(batchResult.statusCode,200,batchResult.body);
    assert.equal(batchResult.json().reviews.length,2);
    assert.ok(batchResult.json().reviews.every((r:{state:string})=>r.state==='reviewed'));
    assert.equal((await call('PUT','/confirm-batch',reviewer,batch)).statusCode,409);
    const reviewed=await Promise.all([1,2].map(()=>call('PUT','/'+id+'/confirm',reviewer,ack)));
    assert.ok(reviewed.every(r=>r.statusCode===200),reviewed.map(r=>r.body).join('\n'));
    assert.deepEqual(reviewed[0].json(),reviewed[1].json());
    assert.equal(reviewed[0].json().state,'reviewed');
    assert.ok(reviewed[0].json().approvedAt);
    const final=await call('GET','/'+id,manager);
    assert.equal(final.statusCode,200,final.body);
    assert.equal(final.headers['cache-control'],'no-store');
    const packet=final.json().internalCostReview;
    assert.deepEqual(Object.keys(packet).sort(),['invoiceCents','jobId','quoteCents','reviewId','reviewedAt','sourceDigest','sourceSeal','varianceCents'].sort());
    assert.equal(packet.jobId,jobId);
    assert.equal(packet.reviewId,id);
    assert.equal(packet.quoteCents,10001);
    assert.equal(packet.invoiceCents,10789);
    assert.equal(packet.varianceCents,788);
    assert.equal(packet.sourceDigest,ack.digest);
    assert.match(packet.sourceSeal,/^[a-f0-9]{64}$/);
    assert.deepEqual((await call('GET','/'+id,reviewer)).json().internalCostReview,packet);
    for(const [user,scope] of [[vendor,tenant],[resident,tenant],[outsider,outsider.currentTenantId]] as const){
      const denial=await call('GET','/'+id,user,undefined,scope);
      assert.ok([403,404].includes(denial.statusCode),denial.body);
      assert.equal(denial.json().internalCostReview,undefined);
    }
    await databasePool.query("UPDATE module_workflow_items SET deleted_at=now() WHERE tenant_id=$1 AND id=$2",[tenant,unit.id]);
    assert.equal((await call('GET','/'+id,manager)).json().internalCostReview,null);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_vendor_closeout_reviews','hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
