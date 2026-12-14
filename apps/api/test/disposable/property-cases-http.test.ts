import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess, users as accounts } from '../../src/schema.js';
import { applyPropertyCasesSchema, applyPropertyCaseFollowupSchema, verifyPropertyCaseFollowupSchema } from '../../src/lib/industry/property-cases-db.js';
import { applyPropertyVendorWorkSchema } from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/private-cases';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('private HOA case HTTP boundary rejects unrelated and revoked sessions and never shares review notes', async ()=>{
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
  await applyPropertyCaseFollowupSchema(databasePool);
  await applyPropertyCaseFollowupSchema(databasePool);
  await verifyPropertyCaseFollowupSchema(databasePool);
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
    const otherModule=await createTestModule('consignment');
    modules.push(otherModule.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantModules).values({tenantId:tenant,moduleId:otherModule.id,status:'enabled',source:'admin',allowAllMembers:true});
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
    const {registerSharedPlatformRoutes}=await import('../../src/routes/shared-platform-routes.js');
    await registerSharedPlatformRoutes(app);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const savedResidentHeaders=signed(resident);
    const readGeneric=(user:FixtureUser,kind:'industry-operations'|'work-items',moduleSlug=slug)=>
      api.inject({method:'GET',url:'/v1/modules/'+moduleSlug+'/'+kind,headers:user===resident?savedResidentHeaders:signed(user)});
    const shared='/v1/tenants/'+tenant+'/shared-platform/';
    const {upsertSharedSearchDocument}=await import('../../src/lib/shared-platform-control-plane.js');
    await upsertSharedSearchDocument({tenantId:tenant,moduleId:module.id,objectType:'test',objectId:'hoa',title:'Synthetic scope marker HOA',deepLink:'/private-hoa'});
    await upsertSharedSearchDocument({tenantId:tenant,moduleId:otherModule.id,objectType:'test',objectId:'consignment',title:'Synthetic scope marker consignment',deepLink:'/consignment'});
    const search=()=>api.inject({method:'GET',url:shared+'search?q=scope%20marker',headers:savedResidentHeaders});
    const legacy=()=>api.inject({method:'GET',url:shared+'legacy-reference?moduleSlug='+slug,headers:savedResidentHeaders});
    const call=(method:'GET'|'PUT'|'PATCH',path:string,user?:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:user?signed(user,tenantId):{}});
    const description='Synthetic private concern for only the named reviewer.';
    const id=randomUUID();
    assert.equal((await call('GET','/'+id)).statusCode,401);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,vendor,{active:true})).statusCode,403);
    const genericBefore=await readGeneric(resident,'industry-operations');
    assert.equal(genericBefore.statusCode,200,genericBefore.body);
    assert.equal(genericBefore.json().records[0].id,unit.id);
    assert.equal((await readGeneric(resident,'work-items')).statusCode,200);
    assert.deepEqual((await search()).json().results.map((row:{module_slug:string})=>row.module_slug).sort(),['consignment',slug]);
    assert.equal((await call('PUT','/portal-only/'+manager.id,manager,{})).statusCode,409);
    assert.equal((await call('PUT','/portal-only/'+vendor.id,manager,{})).statusCode,200);
    assert.equal((await readGeneric(vendor,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(vendor,'work-items')).json().code,'HOA_PORTAL_ONLY');
    assert.deepEqual((await call('GET','/access',vendor)).json(),{portalOnly:true,canRoute:false,canReview:false});
    const grant=await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:true});
    assert.equal(grant.statusCode,200,grant.body);
    assert.deepEqual((await call('GET','/access',resident)).json(),{portalOnly:true,canRoute:false,canReview:false,followups:true});
    assert.equal((await readGeneric(resident,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(resident,'work-items')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(manager,'industry-operations')).statusCode,200);
    assert.equal((await call('GET','/routing-options',resident)).statusCode,403);
    assert.equal((await call('GET','/routing-options',vendor)).statusCode,403);
    const options=await call('GET','/routing-options',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().units,[{id:unit.id,name:'Synthetic property · TEST-1'}]);
    for(const key of ['residents','reviewers']){
      const picks=options.json()[key] as Array<{id:string;name:string}>;
      assert.ok(picks.some(person=>person.id===resident.id));
      assert.ok(picks.every(person=>person.id!==outsider.id&&person.id!==manager.id));
      assert.ok(picks.every(person=>Object.keys(person).sort().join(',')==='id,name'));
    }
    assert.equal((await readGeneric(resident,'industry-operations','consignment')).statusCode,200);
    const filtered=await search();
    assert.equal(filtered.statusCode,200,filtered.body);
    assert.equal(filtered.headers['cache-control'],'no-store');
    assert.deepEqual(filtered.json().results.map((row:{module_slug:string})=>row.module_slug),['consignment']);
    assert.equal((await legacy()).json().code,'HOA_PORTAL_ONLY');
    // A later promotion or a retained token cannot remove the module fence.
    await db.update(tenantUsers).set({role:'admin'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,resident.id)));
    const exportAttempt=await api.inject({method:'POST',url:shared+'exports',
      headers:{...savedResidentHeaders,'idempotency-key':'hoa-export-guard-fixture'},
      payload:{moduleSlug:slug,exportType:'control-plane-history'},
    });
    assert.equal(exportAttempt.statusCode,403,exportAttempt.body);
    assert.equal(exportAttempt.json().code,'HOA_PORTAL_ONLY');
    assert.equal((await call('GET','/routing',resident)).statusCode,403);
    await db.update(tenantUsers).set({role:'member'}).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,resident.id)));
    const intake=await call('PUT','/'+id,resident,{unitId:unit.id,description});
    assert.equal(intake.statusCode,201,intake.body);
    assert.equal(intake.headers['cache-control'],'no-store');
    assert.deepEqual(intake.json(),{id,status:'received',version:1,update:null});
    assert.equal((await call('GET','/'+id,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('GET','/'+id+'/review',vendor)).statusCode,404);
    const mine=await call('GET','/mine',resident);
    assert.equal(mine.statusCode,200,mine.body);
    assert.deepEqual(mine.json(),{
      units:[{id:unit.id,property:'Synthetic property',code:'TEST-1'}],
      reports:[{id,status:'received',version:1,update:null}],
    });
    assert.deepEqual((await call('GET','/mine',vendor)).json(),{units:[],reports:[]});
    const assigned=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id});
    assert.equal(assigned.statusCode,200,assigned.body);
    assert.equal((await call('GET','/access',reviewer)).json().followups,true);
    assert.deepEqual((await call('GET','/assigned',reviewer)).json(),{
      assigned:[{id,status:'received',version:2,update:null}],
    });
    assert.deepEqual((await call('GET','/assigned',vendor)).json(),{assigned:[]});
    const evidence=await call('GET','/'+id+'/review',reviewer);
    assert.equal(evidence.statusCode,200,evidence.body);
    assert.equal(evidence.json().description,description);
    const review=await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:2,status:'under_review',residentUpdate:'Review underway',internalNote:'Synthetic board-only detail',
    });
    assert.equal(review.statusCode,200,review.body);
    const status=await call('GET','/'+id,resident);
    assert.deepEqual(status.json(),{id,status:'under_review',version:3,update:'Review underway'});
    const followupId=randomUUID();
    const path='/'+id+'/follow-ups';
    const note='Synthetic follow-up: issue persists after the rain stopped.';
    const wrote=await call('PUT',path+'/'+followupId,resident,{note});
    assert.equal(wrote.statusCode,201,wrote.body);
    assert.equal(wrote.headers['cache-control'],'no-store');
    const replay=await call('PUT',path+'/'+followupId,resident,{note});
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),wrote.json());
    assert.equal((await call('PUT',path+'/'+followupId,resident,{note:'Different synthetic details'})).statusCode,409);
    assert.equal((await call('GET',path,vendor)).statusCode,404);
    assert.equal((await call('GET',path,manager)).statusCode,404);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.deepEqual((await call('GET',path,reviewer)).json(),(await call('GET',path,resident)).json());
    assert.deepEqual((await call('GET',path,reviewer)).json().followups,[wrote.json()]);
    assert.equal((await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:3,status:'closed',residentUpdate:'Did not read follow-up',internalNote:null,
    })).statusCode,409);
    const closure='/'+id+'/review', closurePath=path+'?forClosure=1';
    const proposed={expectedVersion:4,status:'closed',residentUpdate:'Synthetic repair reviewed.',internalNote:'Private close note.'};
    assert.equal((await call('PATCH',closure,reviewer,proposed)).statusCode,409);
    const firstRead=await call('GET',closurePath,reviewer);
    assert.equal(firstRead.statusCode,200,firstRead.body);
    assert.equal(firstRead.headers['cache-control'],'no-store');
    const priorBasis=firstRead.json().closureBasis;
    assert.deepEqual([priorBasis.caseId,priorBasis.caseVersion,priorBasis.noteCount],[id,4,1]);
    assert.match(priorBasis.digest,/^[a-f0-9]{64}$/);
    assert.equal((await call('GET',closurePath,resident)).statusCode,404);
    assert.equal((await call('GET',closurePath,manager)).statusCode,404);
    assert.equal((await call('GET',closurePath,vendor)).statusCode,404);
    assert.equal((await call('GET',closurePath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const later=await call('PUT',path+'/'+randomUUID(),resident,{note:'Synthetic later detail before the reviewer closes.'});
    assert.equal(later.statusCode,201,later.body);
    const confirm={...proposed,expectedVersion:5,followupReview:{digest:priorBasis.digest,confirmed:true}};
    assert.equal((await call('PATCH',closure,reviewer,confirm)).statusCode,409);
    const currentBasis=(await call('GET',closurePath,reviewer)).json().closureBasis;
    assert.equal(currentBasis.noteCount,2);
    assert.equal(currentBasis.caseVersion,5);
    assert.notEqual(currentBasis.digest,priorBasis.digest);
    assert.equal((await call('PATCH',closure,reviewer,{...confirm,followupReview:{digest:currentBasis.digest,confirmed:false}})).statusCode,400);
    const closed=await call('PATCH',closure,reviewer,{...confirm,followupReview:{digest:currentBasis.digest,confirmed:true}});
    assert.equal(closed.statusCode,200,closed.body);
    assert.deepEqual((await call('GET','/'+id,resident)).json(),{id,status:'closed',version:6,update:'Synthetic repair reviewed.'});
    assert.doesNotMatch(closed.body,/digest|Private close note/);
    assert.equal((await call('GET',path,resident)).json().closureBasis,undefined);
    assert.equal((await call('PUT','/portal-only/'+reviewer.id,manager,{})).statusCode,200);
    assert.equal((await readGeneric(reviewer,'work-items')).json().code,'HOA_PORTAL_ONLY');
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(
      eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,reviewer.id),eq(tenantUserModuleAccess.moduleId,module.id),
    ));
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
    assert.equal((await call('GET','/assigned',reviewer)).statusCode,404);
    assert.equal((await call('GET','/access',reviewer)).json().followups,undefined);
    assert.equal((await call('PATCH','/'+id+'/review',reviewer,{
      expectedVersion:3,status:'closed',residentUpdate:'Not allowed',internalNote:null,
    })).statusCode,403);
    assert.equal((await call('GET',path,reviewer)).statusCode,404);
    const removed=await call('PUT','/'+id+'/reviewer',manager,{expectedVersion:6,reviewerId:null});
    assert.equal(removed.statusCode,200,removed.body);
    assert.equal((await call('GET','/'+id+'/review',reviewer)).statusCode,404);
    assert.equal((await call('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:false})).statusCode,200);
    assert.equal((await call('GET','/'+id,resident)).statusCode,404);
    assert.equal((await call('GET',path,resident)).statusCode,404);
    assert.equal((await call('GET','/access',resident)).json().followups,undefined);
    assert.equal((await call('PUT',path+'/'+followupId,resident,{note})).statusCode,404);
    await db.update(accounts).set({platformRole:'super_admin'}).where(eq(accounts.id,outsider.id));
    assert.equal((await call('GET','/access',outsider,undefined,tenant)).statusCode,404);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:outsider.id,role:'member'});
    const boundSupport=await call('GET','/access',outsider,undefined,tenant);
    assert.equal(boundSupport.statusCode,200,boundSupport.body);
    assert.deepEqual(boundSupport.json(),{portalOnly:false,canRoute:false,canReview:false});
    assert.equal((await call('GET','/routing',outsider,undefined,tenant)).statusCode,403);
    await db.update(accounts).set({platformRole:'user'}).where(eq(accounts.id,outsider.id));
    assert.equal((await readGeneric(resident,'industry-operations')).json().code,'HOA_PORTAL_ONLY');
    assert.equal((await readGeneric(resident,'work-items')).json().code,'HOA_PORTAL_ONLY');
  } finally {
    await app?.close();
    if(tenants.length) {
      await databasePool.query('DELETE FROM shared_search_documents WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_audit WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_private_cases WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_residents WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query('DELETE FROM hoa_case_portal_principals WHERE tenant_id=ANY($1)',[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse()) await cleanupUser(user.id);
    for(const id of modules.reverse()) await cleanupModule(id);
  }
});
