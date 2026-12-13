import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyVendorOfferSchema,verifyPropertyVendorOfferSchema} from '../../src/lib/industry/property-vendor-offers.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyVendorVisitHandoffSchema,verifyPropertyVendorVisitHandoffSchema} from '../../src/lib/industry/property-vendor-visit-handoff.js';
import {registerPropertyVendorVisitHandoffRoutes} from '../../src/routes/property-vendor-visit-handoff-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-offers';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed manager records an exact vendor visit hold with no clock guess', async ()=>{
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
  await applyPropertyVendorWorkSchema(databasePool);
  await applyPropertyVendorOfferSchema(databasePool);
  await applyPropertyVendorOfferSchema(databasePool);
  await verifyPropertyVendorOfferSchema(databasePool);
  await applyPropertyVendorVisitHandoffSchema(databasePool);
  await verifyPropertyVendorVisitHandoffSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,replacement]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,replacement].map(user=>({
      tenantId:tenant,userId:user.id,role:user===reviewer?'admin' as const:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,replacement].map(user=>({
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
    const {mountPropertyVendorOffersIfEnabled}=await import('../../src/lib/industry/property-vendor-offers-integration.js');
    const disabled=Fastify();
    try{
      registerPropertyVendorVisitHandoffRoutes(disabled);
      assert.equal((await disabled.inject({url:'/v1/modules/'+slug+'/vendor-visit-handoff'})).statusCode,404);
      assert.equal(await mountPropertyVendorOffersIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({url:base+'/vendor/access'})).statusCode,404);
    }finally{await disabled.close();}
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_VENDOR_OFFERS_ENABLED:'1'});
    registerPropertyVendorVisitHandoffRoutes(app,true);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const work='/v1/modules/'+slug+'/vendor-work';
    const task=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>)=>
      api.inject({method,url:work+path,payload,headers:signed(user)});
    for(const person of [vendor,replacement]){
      const fenced=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+person.id,headers:signed(manager),payload:{}});
      assert.equal(fenced.statusCode,200,fenced.body);
    }
    const id=randomUUID(),path='/'+id;
    const workBody={unitId:unit.id,vendorId:vendor.id,instructions:'Synthetic work: inspect a shared exterior latch.'};
    assert.deepEqual((await call('GET','/vendor/access',vendor)).json(),{enabled:true});
    assert.deepEqual((await call('GET','/manager/access',manager)).json(),{enabled:true});
    assert.equal((await call('GET','/manager/access',vendor)).statusCode,403);
    assert.equal((await call('GET','/vendor/access',resident)).statusCode,404);
    const dispatched=await task('PUT',path,manager,workBody);
    assert.equal(dispatched.statusCode,201,dispatched.body);
    const originalTime=dispatched.json().dispatchedAt;
    const offers=await call('GET','/mine',vendor);
    assert.equal(offers.statusCode,200,offers.body);
    assert.equal(offers.headers['cache-control'],'no-store');
    const [offer]=offers.json().offers;
    assert.equal(offer.id,id);
    assert.equal(offer.revision,0);
    assert.equal(offer.unitId,undefined);
    assert.deepEqual((await call('GET','/mine',replacement)).json(),{offers:[]});
    assert.equal((await call('GET','/management'+path,vendor)).statusCode,403);
    assert.equal((await call('GET','/management'+path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const response=(jobId:string,eventId:string,actor:FixtureUser,payload:Record<string,unknown>)=>
      call('PUT','/'+jobId+'/responses/'+eventId,actor,payload);

    const handoff=(method:'GET'|'PUT',suffix:string,who:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>api.inject({
      method,url:'/v1/modules/'+slug+'/vendor-visit-handoff'+suffix,headers:signed(who,tenantId),payload,
    });
    assert.deepEqual((await handoff('GET','',manager)).json(),{jobs:[],history:[]});
    const accepted=await response(id,randomUUID(),vendor,{revision:0,offerDigest:offer.digest,decision:'acknowledged',reason:null});
    assert.equal(accepted.statusCode,201,accepted.body);
    const offerHash=accepted.json().receiptHash;
    const payload={offerHash,internalHoldConfirmed:true};
    const initial=await handoff('GET','',manager);
    assert.deepEqual(initial.json(),{jobs:[{jobId:id,offerHash,missing:['verified-property-timezone','local-start-and-end'],hold:null}],history:[]});
    assert.equal(initial.headers['cache-control'],'no-store');
    assert.equal((await handoff('GET','',vendor)).statusCode,403);
    assert.equal((await handoff('PUT',path+'/hold',vendor,payload)).statusCode,403);
    assert.equal((await handoff('PUT',path+'/hold',outsider,payload,outsider.currentTenantId)).statusCode,404);
    assert.equal((await handoff('PUT',path+'/hold',manager,{...payload,entryCode:'fictional'})).statusCode,400);
    assert.equal((await handoff('PUT',path+'/hold',manager,{...payload,offerHash:'0'.repeat(64)})).statusCode,409);
    const saved=await Promise.all([1,2].map(()=>handoff('PUT',path+'/hold',manager,payload)));
    assert.deepEqual(saved.map(r=>r.statusCode).sort(),[200,201],saved.map(r=>r.body).join('\n'));
    assert.deepEqual(saved[0].json(),saved[1].json());
    assert.doesNotMatch(saved[0].body,/instructions|vendorId|unitId|startAt|endsAt/);
    assert.equal((await task('PUT',path+'/revoke',manager,{})).statusCode,200);
    assert.equal((await handoff('PUT',path+'/hold',manager,payload)).statusCode,409);
    assert.deepEqual((await handoff('GET','',manager)).json(),{jobs:[],history:[saved[0].json()]});
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_vendor_offer_events','hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
