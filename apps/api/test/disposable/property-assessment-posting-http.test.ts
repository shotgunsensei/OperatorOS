import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOwnershipSchema,verifyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAssessmentReviewSchema,verifyPropertyAssessmentReviewSchema} from '../../src/lib/industry/property-assessment-review.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyAssessmentPostingSchema} from '../../src/lib/industry/property-assessment-posting.js';
import {registerPropertyAssessmentPostingRoutes} from '../../src/routes/property-assessment-posting-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/assessment-reviews';
const ownership='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed synthetic posting is independent, once-only, exact, and rejects stale owner pins', async ()=>{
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
  await applyPropertyAssessmentPostingSchema(databasePool);
  await applyPropertyAssessmentPostingSchema(databasePool);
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
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    registerPropertyOwnershipRoutes(app);
    registerPropertyAssessmentReviewRoutes(app);
    assert.equal(await registerPropertyAssessmentPostingRoutes(app),'disabled');
    assert.equal(await registerPropertyAssessmentPostingRoutes(app,{syntheticTraining:true}),'registered');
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

    const activate=(reviewId:string,by:FixtureUser,reviewDigest:string,tenantId=tenant,confirm=true)=>api.inject({
      method:'PUT',url:'/v1/modules/'+slug+'/synthetic-assessment-posting/'+reviewId+'/activate',
      headers:signed(by,tenantId),payload:{reviewDigest,syntheticOnlyConfirmed:confirm},
    });
    const input={effectiveOn:'2025-08-01',label:'Synthetic exact source',centsPerUnit:4267,unitIds:[unit.id,unit2.id]};
    async function createReview(id:string){
      const preview=await call('PUT','/'+id,manager,input);
      assert.equal(preview.statusCode,201,preview.body);
      const digest:string=preview.json().reviewDigest;
      const approval=await call('PUT','/'+id+'/confirm',reviewer,{reviewDigest:digest,internalOnlyConfirmed:true});
      assert.equal(approval.statusCode,200,approval.body);
      return digest;
    }
    const good=randomUUID(), stale=randomUUID();
    const goodDigest=await createReview(good), staleDigest=await createReview(stale);
    const probe=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/synthetic-assessment-posting/'+good,headers:signed(poster)});
    assert.equal(probe.statusCode,404,probe.body);
    for(const denied of [manager,reviewer,resident,vendor]){
      const response=await activate(good,denied,goodDigest);
      assert.equal(response.statusCode,403,response.body);
    }
    assert.equal((await activate(good,outsider,goodDigest,outsider.currentTenantId)).statusCode,404);
    assert.equal((await activate(good,poster,goodDigest,tenant,false)).statusCode,400);
    assert.equal((await activate(good,poster,'f'.repeat(64))).statusCode,409);
    const simultaneous=await Promise.all([activate(good,poster,goodDigest),activate(good,poster,goodDigest)]);
    assert.deepEqual(simultaneous.map(result=>result.statusCode).sort(),[200,201],simultaneous.map(result=>result.body).join('\n'));
    assert.deepEqual(simultaneous[0].json(),simultaneous[1].json());
    const receipt=simultaneous[0].json();
    assert.equal(receipt.totalCents,8534);
    assert.equal(receipt.lineCount,2);
    assert.equal(receipt.syntheticOnly,true);
    assert.equal(receipt.reviewDigest,goodDigest);
    assert.ok(!simultaneous[0].body.includes(resident.id));
    assert.equal(simultaneous[0].headers['cache-control'],'no-store');
    const exact=await databasePool.query<{unit_id:string;owner_user_id:string;ownership_receipt_id:string;cents:number}>(`
       SELECT unit_id,owner_user_id,ownership_receipt_id,cents FROM hoa_synthetic_assessment_liabilities
       WHERE tenant_id=$1 AND review_id=$2 ORDER BY unit_id`,[tenant,good]);
    assert.deepEqual(exact.rows,[[unit.id,source1],[unit2.id,source2]].sort(([a],[b])=>a.localeCompare(b))
      .map(([unit_id,ownership_receipt_id])=>({unit_id,ownership_receipt_id,owner_user_id:resident.id,cents:4267})));
    const move=await setOwner(unit.id,randomUUID(),reviewer.id,'2025-05-01',source1);
    assert.equal(move.statusCode,201,move.body);
    assert.equal((await activate(stale,poster,staleDigest)).statusCode,409);
    assert.equal((await activate(good,poster,goodDigest)).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_synthetic_assessment_posts WHERE tenant_id=$1',[tenant])).rowCount,1);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_assessment_reviews','hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
