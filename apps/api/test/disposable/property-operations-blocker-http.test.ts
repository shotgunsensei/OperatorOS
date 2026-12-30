import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOperationsBlockerSchema} from '../../src/lib/industry/property-operations-blockers.js';
import {mountPropertyOperationsBlockerIfEnabled} from '../../src/routes/property-operations-blocker-routes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/operations-blockers';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed native same-unit blocker can only clear under an independent exact-version review', async ()=>{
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
  await applyPropertyOperationsBlockerSchema(databasePool);
  await applyPropertyOperationsBlockerSchema(databasePool);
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
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    const {registerIndustryOperationsRoutes}=await import('../../src/routes/industry-operations-routes.js');
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    await registerIndustryOperationsRoutes(app);
    assert.equal(await mountPropertyOperationsBlockerIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyOperationsBlockerIfEnabled(app,{OPERATOROS_HOA_OPERATIONS_BLOCKERS_ENABLED:'1'}),'registered');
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

    const other=(await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Another unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning())[0];
    const native='/v1/modules/'+slug+'/industry-operations';
    const created=await api.inject({method:'POST',url:native,headers:signed(manager),payload:{kind:'maintenance',title:'Synthetic inspection',
      data:{unitId:unit.id,category:'other',priority:'planned',description:'Synthetic only',dueDate:'2025-08-03',
       assignee:null,scheduledDate:null,resolution:null,reviewNote:null}}});
    assert.equal(created.statusCode,201,created.body);
    const work=created.json(),scope='/'+unit.id+'/orders/'+work.id;
    const first=await call('GET',scope,manager);
    assert.equal(first.statusCode,200,first.body);
    assert.equal(first.headers['cache-control'],'no-store');
    assert.equal(first.json().workVersion,work.version);
    const request={expectedVersion:work.version,sourceDigest:first.json().sourceDigest,kind:'site-readiness',exactWorkBlockerConfirmed:true};
    const key=randomUUID(),path=scope+'/events/'+key;
    assert.equal((await call('GET',scope,vendor)).statusCode,403);
    assert.equal((await call('GET',scope,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET',scope.replace(unit.id,other.id),manager)).statusCode,404);
    assert.equal((await call('PUT',path,manager,{...request,entryCode:'not admitted'})).statusCode,400);
    const writes=await Promise.all([1,2].map(()=>call('PUT',path,manager,request)));
    assert.deepEqual(writes.map(r=>r.statusCode).sort(),[200,201],writes.map(r=>r.body).join('\n'));
    assert.deepEqual(writes[0].json(),writes[1].json());
    assert.equal((await call('PUT',scope+'/events/'+randomUUID(),reviewer,request)).statusCode,409);
    const approval={receiptHash:writes[0].json().receiptHash,independentEvidenceConfirmed:true};
    assert.equal((await call('PUT',path+'/clear',manager,approval)).statusCode,403);
    assert.equal((await call('GET',scope,reviewer)).json().canClear,true);
    const reviewed=await call('PUT',path+'/clear',reviewer,approval);
    assert.equal(reviewed.statusCode,200,reviewed.body);
    assert.deepEqual((await call('PUT',path+'/clear',reviewer,approval)).json(),reviewed.json());
    assert.ok(reviewed.json().clearanceHash);
    assert.ok(!reviewed.body.includes(manager.id)&&!reviewed.body.includes(reviewer.id));
    const same=await databasePool.query<{status:string;version:number}>(`SELECT status,version FROM module_workflow_items WHERE id=$1`,[work.id]);
    assert.deepEqual(same.rows,[{status:'reported',version:work.version}]);
    const edited=await api.inject({method:'PATCH',url:native+'/'+work.id,headers:signed(manager),payload:{expectedVersion:work.version,title:'Synthetic revised inspection'}});
    assert.equal(edited.statusCode,200,edited.body);
    assert.equal((await call('PUT',path+'/clear',reviewer,approval)).statusCode,409);
    const later=await call('GET',scope,manager);
    assert.equal(later.json().current,null);
    assert.equal(later.json().history[0].clearanceHash,reviewed.json().clearanceHash);
    assert.equal(later.json().canRecord,true);
    const second=await api.inject({method:'POST',url:native,headers:signed(manager),payload:{kind:'maintenance',title:'Second synthetic inspection',
      data:{unitId:other.id,category:'other',priority:'planned',description:'Synthetic only',dueDate:'2025-08-03',assignee:null,scheduledDate:null,resolution:null,reviewNote:null}}});
    assert.equal(second.statusCode,201,second.body);const secondWork=second.json(),secondScope='/'+other.id+'/orders/'+secondWork.id;
    const secondDesk=(await call('GET',secondScope,manager)).json();
    const selected=[{unitId:unit.id,workId:work.id,workVersion:later.json().workVersion},{unitId:other.id,workId:secondWork.id,workVersion:secondDesk.workVersion}];
    assert.equal((await call('POST','/filing-cohort/preview',vendor,{items:selected})).statusCode,403);
    const filingReview=await call('POST','/filing-cohort/preview',manager,{items:selected});assert.equal(filingReview.statusCode,200,filingReview.body);
    const filingPath='/filing-cohort/'+randomUUID(),filingInput={items:filingReview.json().items.map((r:any)=>({unitId:r.unitId,workId:r.workId,workVersion:r.workVersion,sourceDigest:r.sourceDigest,eventId:randomUUID(),kind:r.workId===work.id?'schedule-confirmation':'work-evidence',exactWorkBlockerConfirmed:true}))};
    assert.equal((await call('PUT',filingPath,manager,{items:[filingInput.items[0],{...filingInput.items[1],sourceDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.equal((await call('GET',scope,reviewer)).json().current,null);assert.equal((await call('GET',secondScope,reviewer)).json().current,null);
    const filingProof=await call('PUT',filingPath,manager,filingInput);assert.equal(filingProof.statusCode,201,filingProof.body);
    assert.deepEqual((await call('POST',filingPath+'/recover',manager,filingInput)).json(),filingProof.json());
    assert.equal((await call('POST','/clearance-cohort/preview',manager,{items:selected})).statusCode,403);
    assert.equal((await call('POST','/clearance-cohort/preview',vendor,{items:selected})).statusCode,403);
    const cohort=await call('POST','/clearance-cohort/preview',reviewer,{items:selected});assert.equal(cohort.statusCode,200,cohort.body);assert.equal(cohort.json().items.length,2);
    const pins=cohort.json().items.map((x:any)=>({unitId:x.unitId,workId:x.workId,workVersion:x.workVersion,eventId:x.blocker.id,receiptHash:x.blocker.receiptHash,independentEvidenceConfirmed:true}));
    const invalid={items:[pins[0],{...pins[1],receiptHash:'0'.repeat(64)}]};
    assert.equal((await call('PUT','/clearance-cohort',reviewer,invalid)).statusCode,409);
    assert.equal((await call('GET',scope,reviewer)).json().current.clearanceHash,null);
    assert.equal((await call('GET',secondScope,reviewer)).json().current.clearanceHash,null);
    const pair=await Promise.all([call('PUT','/clearance-cohort',reviewer,{items:pins}),call('PUT','/clearance-cohort',reviewer,{items:pins})]);
    assert.ok(pair.every(r=>r.statusCode===200));assert.deepEqual(pair.map(r=>r.json().written).sort(),[false,true]);assert.deepEqual(pair[0].json().items,pair[1].json().items);
    assert.equal((await call('POST','/clearance-cohort/recover',reviewer,{items:pins})).json().written,false);
    assert.equal((await call('POST','/clearance-cohort/recover',manager,{items:pins})).statusCode,403);
    assert.deepEqual((await call('POST',filingPath+'/recover',manager,filingInput)).json(),filingProof.json());
    const unchangedNative=await databasePool.query<{id:string;status:string;version:number}>(`SELECT id,status,version FROM module_workflow_items WHERE id=ANY($1) ORDER BY id`,[[work.id,secondWork.id]]);
    assert.deepEqual(unchangedNative.rows,[{id:work.id,status:'reported',version:later.json().workVersion},{id:secondWork.id,status:'reported',version:secondDesk.workVersion}].sort((a,b)=>a.id.localeCompare(b.id)));

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_operations_blockers','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await databasePool.query("DELETE FROM activity_feed WHERE tenant_id=ANY($1) AND entity_type='industry_v1:maintenance'",[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
