import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { eq,inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess,users as usersTable } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOwnershipSchema,verifyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAssessmentReviewSchema,verifyPropertyAssessmentReviewSchema} from '../../src/lib/industry/property-assessment-review.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyReceivableReviewSchema} from '../../src/lib/industry/property-receivable-review.js';
import {mountPropertyReceivableReviewIfEnabled} from '../../src/lib/industry/property-receivable-review-integration.js';
import {applyPropertyPolicyRecordsSchema} from '../../src/lib/industry/property-policy-records.js';
import {mountPropertyAgingReviewIfEnabled} from '../../src/routes/property-aging-review-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/assessment-reviews';
const ownership='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed exact policy aging reference never infers balance, recipient or collection state', async ()=>{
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
  await applyPropertyOwnershipSchema(databasePool);
  await verifyPropertyOwnershipSchema(databasePool);
  await applyPropertyAssessmentReviewSchema(databasePool);
  await applyPropertyAssessmentReviewSchema(databasePool);
  await verifyPropertyAssessmentReviewSchema(databasePool);
  await applyPropertyReceivableReviewSchema(databasePool);
  await applyPropertyReceivableReviewSchema(databasePool);
  await applyPropertyPolicyRecordsSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,poster]=users;
    await db.update(usersTable).set({platformRole:'super_admin'}).where(eq(usersTable.id,outsider.id));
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
    const [unit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-1'},
    }).returning();
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    const {registerPropertyOwnershipRoutes}=await import('../../src/routes/property-ownership-routes.js');
    const {registerPropertyAssessmentReviewRoutes}=await import('../../src/routes/property-assessment-review-routes.js');
    const disabled=Fastify();
    try{assert.equal(await mountPropertyReceivableReviewIfEnabled(disabled,{}),'disabled');assert.equal((await disabled.inject({url:'/v1/modules/'+slug+'/receivable-source-review/'+randomUUID()+'/units/'+unit.id})).statusCode,404);}
    finally{await disabled.close();}
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    registerPropertyOwnershipRoutes(app);
    registerPropertyAssessmentReviewRoutes(app);
    assert.equal(await mountPropertyReceivableReviewIfEnabled(app,{OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED:'1'}),'registered');
    const {registerPropertyPolicyRecordsRoutes}=await import('../../src/routes/property-policy-records-routes.js');
    registerPropertyPolicyRecordsRoutes(app);
    assert.equal(await mountPropertyAgingReviewIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyAgingReviewIfEnabled(app,{OPERATOROS_HOA_AGING_REVIEW_ENABLED:'1',OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED:'1'}),'registered');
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
    const [unit2,unowned]=await db.insert(moduleWorkflowItems).values(['TEST-2','TEST-3'].map(unitCode=>({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',
      status:'active',data:{propertyName:'Synthetic Pines',unitCode},
    }))).returning();
    const setOwner=(unitId:string,id:string,ownerAccountId:string,effectiveOn:string,expectedPriorId:string|null)=>
      api.inject({method:'PUT',url:ownership+'/'+unitId+'/transfers/'+id,headers:signed(manager),
        payload:{ownerAccountId,effectiveOn,expectedPriorId,sourceConfirmed:true}});
    const source1=randomUUID(),source2=randomUUID();
    const first=await setOwner(unit.id,source1,resident.id,'2025-01-01',null);
    const second=await setOwner(unit2.id,source2,resident.id,'2025-01-01',null);
    assert.equal(first.statusCode,201,first.body);
    assert.equal(second.statusCode,201,second.body);


    const specific='/v1/modules/'+slug+'/receivable-source-review/';
    const scope=(reviewId:string,unitId=unit.id)=>specific+reviewId+'/units/'+unitId;
    const hit=(method:'GET'|'PUT',url:string,by:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url,headers:signed(by,tenantId),payload});
    const good=randomUUID(),stale=randomUUID(),input={effectiveOn:'2025-08-01',label:'Synthetic exact review',
      centsPerUnit:4267,unitIds:[unit.id,unit2.id]};
    async function createReview(id:string){
      const preview=await call('PUT','/'+id,manager,input);
      assert.equal(preview.statusCode,201,preview.body);
      assert.equal(preview.json().receivableSourceReviewAvailable,undefined);
      const digest:string=preview.json().reviewDigest;
      const approval=await call('PUT','/'+id+'/confirm',reviewer,{reviewDigest:digest,internalOnlyConfirmed:true});
      assert.equal(approval.statusCode,200,approval.body);
      assert.equal(approval.json().receivableSourceReviewAvailable,true);
      assert.equal((await call('GET','/'+id,manager)).json().receivableSourceReviewAvailable,true);
      assert.equal((await call('GET','/'+id,vendor)).statusCode,403);
      assert.equal((await call('GET','/'+id,outsider)).statusCode,404);
      return digest;
    }
    const digest=await createReview(good),staleDigest=await createReview(stale);
    const evidence={reviewDigest:digest,referenceToken:'REF-FIXTURE11',enteredCents:4267,historicalSourceAttested:true};
    const selected=scope(good);
    const asOf=new Date().toISOString().slice(0,10);
    const policyId=randomUUID();
    const policyRoute='/v1/modules/'+slug+'/policy-records/documents/'+policyId+'/versions/';
    async function recordPolicy(expectedRevision:number|null,note:string){
      const response=await hit('PUT',policyRoute+randomUUID(),manager,{title:'Synthetic aging policy',expectedRevision,
        sourceRef:'Synthetic policy source '+String(expectedRevision??0),note});
      assert.equal(response.statusCode,201,response.body);
      return response.json();
    }
    const choices=(by:FixtureUser)=>hit('GET','/v1/modules/'+slug+'/assessment-aging-review/'+good+'/units/'+unit.id+'?mode=choices',by);
    assert.deepEqual((await choices(manager)).json(),{currentEvidence:false,policies:[]});
    assert.deepEqual((await call('GET','/routing-options',manager)).json().agingAssessments,[]);
    const policy=await recordPolicy(null,'aging-review-cutoff-days=30');
    const inspect=(by:FixtureUser,digest=policy.digest,tenantId=tenant)=>
      hit('GET','/v1/modules/'+slug+'/assessment-aging-review/'+good+'/units/'+unit.id+
        '?asOf='+asOf+'&policyDocumentId='+policyId+'&policyDigest='+digest,by,undefined,tenantId);
    const unresolved=await inspect(manager);
    assert.equal(unresolved.statusCode,200,unresolved.body);
    assert.equal(unresolved.json().assessmentEvidence,null);
    assert.equal((await inspect(vendor)).statusCode,403);
    assert.equal((await inspect(resident)).statusCode,403);
    assert.equal((await inspect(outsider,policy.digest,outsider.currentTenantId)).statusCode,404);
    const before=await hit('GET',selected,manager);
    assert.equal(before.statusCode,200,before.body);
    assert.equal(before.json().projection,'unresolved');
    assert.equal(before.json().attestation,null);
    assert.equal((await hit('GET',selected,vendor)).statusCode,403);
    assert.equal((await hit('GET',selected,resident)).statusCode,403);
    assert.equal((await hit('GET',selected,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await hit('GET',scope(good,unowned.id),manager)).statusCode,404);
    assert.equal((await hit('PUT',selected+'/entries/'+randomUUID(),manager,{...evidence,enteredCents:4266})).statusCode,409);
    const key=randomUUID();
    const concurrent=await Promise.all([1,2].map(()=>hit('PUT',selected+'/entries/'+key,manager,evidence)));
    assert.deepEqual(concurrent.map(result=>result.statusCode).sort(),[200,201],concurrent.map(result=>result.body).join('\n'));
    assert.deepEqual(concurrent[0].json(),concurrent[1].json());
    const receipt=concurrent[0].json();
    assert.equal(receipt.cents,4267);
    assert.equal(receipt.projection,'unresolved');
    assert.ok(!concurrent[0].body.includes(resident.id));
    assert.equal(concurrent[0].headers['cache-control'],'no-store');
    const duplicateRef=await hit('PUT',scope(stale)+'/entries/'+randomUUID(),manager,{...evidence,reviewDigest:staleDigest});
    assert.equal(duplicateRef.statusCode,409);
    const witness={receiptHash:receipt.receiptHash,independentEvidenceReviewed:true};
    assert.equal((await hit('PUT',selected+'/review',manager,witness)).statusCode,403);
    const reviewed=await hit('PUT',selected+'/review',poster,witness);
    assert.equal(reviewed.statusCode,200,reviewed.body);
    assert.ok(reviewed.json().reviewHash);
    const options=await choices(manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().policies.map((p:Record<string,unknown>)=>Object.keys(p).sort()),
     [['cutoffDays','digest','id','indexedOn','revision','title']]);
    assert.equal(options.json().policies[0].id,policyId);
    assert.equal(options.json().policies[0].digest,policy.digest);
    assert.equal((await choices(vendor)).statusCode,403);
    assert.equal((await hit('GET',selected,manager)).json().agingWorksheetAvailable,true);
    assert.deepEqual((await call('GET','/routing-options',manager)).json().agingAssessments.map((row:{id:string})=>row.id),[good]);
    assert.deepEqual((await call('GET','/routing-options',resident)).json().agingAssessments,[]);
    const worksheet=await inspect(manager);
    assert.equal(worksheet.statusCode,200,worksheet.body);
    assert.equal(worksheet.json().assessmentEvidence.sourceCents,4267);
    assert.equal(worksheet.json().assessmentEvidence.cutoffBand,'at-or-beyond-reference-cutoff');
    assert.equal(worksheet.json().position,'unresolved');
    assert.deepEqual(Object.keys(worksheet.json().evidenceCoverage).sort(),['partial','returned','unresolved','waived']);
    assert.equal(worksheet.json().noBalanceOrRecipientDetermined,true);
    assert.ok(!worksheet.body.includes(resident.id));
    const replaced=await recordPolicy(1,'This indexed document has no typed cutoff.');
    assert.deepEqual((await choices(manager)).json(),{currentEvidence:true,policies:[]});
    assert.equal((await inspect(manager)).statusCode,409);
    assert.equal((await inspect(manager,replaced.digest)).statusCode,409);
    assert.equal(reviewed.json().projection,'unresolved');
    assert.equal((await hit('PUT',selected+'/review',reviewer,witness)).statusCode,409);
    const old=await hit('PUT',scope(stale)+'/entries/'+randomUUID(),manager,{...evidence,
      reviewDigest:staleDigest,referenceToken:'REF-FIXTURE12'});
    assert.equal(old.statusCode,201,old.body);
    const move=await setOwner(unit.id,randomUUID(),reviewer.id,'2025-05-01',source1);
    assert.equal(move.statusCode,201,move.body);
    assert.equal((await hit('PUT',scope(stale)+'/review',poster,{...witness,receiptHash:old.json().receiptHash})).statusCode,409);
    const archived=(await hit('GET',selected,poster)).json();
    assert.equal(archived.source,null);
    assert.equal(archived.sourceCurrent,false);
    assert.equal(archived.attestation.reviewHash,reviewed.json().reviewHash);
    assert.equal(archived.projection,'unresolved');
    assert.ok(!/openingCents|balanceCents|refundTotal/.test(JSON.stringify(archived)));
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_policy_index','hoa_assessment_reviews','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
