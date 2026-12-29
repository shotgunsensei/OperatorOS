import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyVendorOfferSchema,verifyPropertyVendorOfferSchema} from '../../src/lib/industry/property-vendor-offers.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-offers';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('Vendor offer decline blocks old assignment and preserves a manager-routed successor', async ()=>{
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
  await applyPropertyVendorOfferSchema(databasePool);
  await applyPropertyVendorOfferSchema(databasePool);
  await verifyPropertyVendorOfferSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<7;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,replacement,readOnly]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,replacement,readOnly].map(user=>({
      tenantId:tenant,userId:user.id,role:user===reviewer?'admin' as const:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,replacement,readOnly].map(user=>({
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
      assert.equal(await mountPropertyVendorOffersIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({url:base+'/vendor/access'})).statusCode,404);
    }finally{await disabled.close();}
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_VENDOR_OFFERS_ENABLED:'1'});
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
    for(const person of [vendor,replacement,readOnly]){
      const fenced=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+person.id,headers:signed(manager),payload:{}});
      assert.equal(fenced.statusCode,200,fenced.body);
    }
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,readOnly.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    const directory=await call('GET','/management',manager);
    assert.equal(directory.statusCode,200,directory.body);
    assert.deepEqual(directory.json().vendors.map((v:{id:string})=>v.id).sort(),[vendor.id,replacement.id].sort());
    assert.ok(directory.json().vendors.every((v:object)=>Object.keys(v).sort().join(',')==='id,name'));
    assert.equal((await call('GET','/management',vendor)).statusCode,403);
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
    const declineKey=randomUUID(),decline={revision:0,offerDigest:offer.digest,decision:'declined',reason:'Synthetic scheduling conflict.'};
    assert.equal((await response(id,declineKey,replacement,decline)).statusCode,404);
    assert.equal((await response(id,declineKey,vendor,{...decline,offerDigest:'0'.repeat(64)})).statusCode,409);
    const declined=await response(id,declineKey,vendor,decline);
    assert.equal(declined.statusCode,201,declined.body);
    assert.equal(declined.json().kind,'declined');
    assert.equal(declined.json().instructions,undefined);
    assert.deepEqual((await call('GET','/mine',vendor)).json(),{offers:[]});
    assert.deepEqual((await task('GET','/mine',vendor)).json(),{work:[]});
    assert.equal((await task('PUT',path+'/proof',vendor,{proof:'The old vendor cannot submit proof.'})).statusCode,404);
    const detail=await call('GET','/management'+path,manager);
    assert.equal(detail.json().canReassign,true);
    assert.equal(detail.json().history[0].vendorId,vendor.id);
    const reassign=(key:string,actor:FixtureUser,payload:Record<string,unknown>)=>call('PUT','/management'+path+'/reassign/'+key,actor,payload);
    const move={revision:1,declineHash:declined.json().receiptHash,nextVendorId:replacement.id,reason:'Reassigned to a fictional eligible vendor.',internalOnlyConfirmed:true};
    assert.equal((await reassign(randomUUID(),vendor,move)).statusCode,403);
    assert.equal((await reassign(randomUUID(),manager,{...move,nextVendorId:resident.id})).statusCode,409);
    assert.equal((await reassign(randomUUID(),manager,{...move,declineHash:'0'.repeat(64)})).statusCode,409);
    assert.equal((await reassign(randomUUID(),manager,{...move,nextVendorId:readOnly.id})).statusCode,409);
    const replacementHoldPath='/directory/'+replacement.id+'/routing-hold';
    const replacementPause={expectedVersion:0,paused:true,reason:'Verified replacement vendor temporarily unavailable for new routing.',requestId:randomUUID(),confirmed:true};
    assert.equal((await task('PUT',replacementHoldPath,manager,replacementPause)).statusCode,200);
    assert.equal((await reassign(randomUUID(),manager,move)).statusCode,409);
    assert.ok(!(await call('GET','/management',manager)).json().vendors.some((v:{id:string})=>v.id===replacement.id));
    assert.equal((await task('PUT',replacementHoldPath,manager,{expectedVersion:1,paused:false,reason:'Verified replacement vendor ready for new work.',requestId:randomUUID(),confirmed:true})).statusCode,200);
    const ownRetry=await response(id,declineKey,vendor,decline);
    assert.equal(ownRetry.statusCode,200,ownRetry.body);
    assert.deepEqual(ownRetry.json(),declined.json());
    const routes=await Promise.all([1,2].map(()=>reassign(randomUUID(),manager,move)));
    assert.deepEqual(routes.map(r=>r.statusCode).sort(),[201,409],routes.map(r=>r.body).join('\n'));
    const nextOffer=(await call('GET','/mine',replacement)).json().offers[0];
    assert.equal(nextOffer.revision,2);
    assert.notEqual(nextOffer.digest,offer.digest);
    assert.equal((await task('GET','/mine',replacement)).json().work[0].dispatchedAt,originalTime);
    const existingDecline=await response(id,declineKey,vendor,decline);
    assert.equal(existingDecline.statusCode,404,existingDecline.body);
    assert.equal(existingDecline.json().receiptHash,undefined);
    assert.equal((await response(id,randomUUID(),vendor,decline)).statusCode,404);
    const ackKey=randomUUID(),ack={revision:2,offerDigest:nextOffer.digest,decision:'acknowledged',reason:null};
    const acknowledgments=await Promise.all([1,2].map(()=>response(id,ackKey,replacement,ack)));
    assert.deepEqual(acknowledgments.map(r=>r.statusCode).sort(),[200,201],acknowledgments.map(r=>r.body).join('\n'));
    assert.deepEqual(acknowledgments[0].json(),acknowledgments[1].json());
    assert.equal((await call('GET','/mine',replacement)).json().offers[0].canRespond,false);
    const oldHistory=(await call('GET','/management'+path,manager)).json();
    assert.deepEqual(oldHistory.history.map((row:{kind:string})=>row.kind),['acknowledged','reassigned','declined']);
    assert.equal(oldHistory.canReassign,false);
    const manual=randomUUID(),manualPath='/'+manual;
    assert.equal((await task('PUT',manualPath,manager,workBody)).statusCode,201);
    assert.equal((await task('PUT',manualPath+'/revoke',manager,{})).statusCode,200);
    assert.equal((await call('GET','/management'+manualPath,manager)).json().canReassign,false);
    assert.equal((await call('GET','/management'+manualPath,manager)).json().activeReassignDigest,null);
    // A manager can replace live open work without manufacturing a vendor decline.
    const live=randomUUID(),livePath='/'+live;
    assert.equal((await task('PUT',livePath,manager,workBody)).statusCode,201);
    const open=(await call('GET','/mine',vendor)).json().offers.find((row:{id:string})=>row.id===live);
    const firstPin=(await call('GET','/management'+livePath,manager)).json();
    assert.match(firstPin.activeReassignDigest,/^[a-f0-9]{64}$/);
    const activeAck=await response(live,randomUUID(),vendor,{revision:open.revision,offerDigest:open.digest,decision:'acknowledged',reason:null});
    assert.equal(activeAck.statusCode,201,activeAck.body);
    const pinned=(await call('GET','/management'+livePath,manager)).json();
    assert.notEqual(pinned.activeReassignDigest,firstPin.activeReassignDigest);
    const close='/v1/modules/'+slug+'/vendor-closeout-reviews';
    const quoteChoices=async()=> (await api.inject({url:close+'/work-options',headers:signed(manager)})).json().jobs;
    const beforeMoveQuotePin=(await quoteChoices()).find((row:{id:string})=>row.id===live).assignmentPin;
    const liveMove=(event:string,body:Record<string,unknown>,who=manager,tenantId=tenant)=>call('PUT','/management'+livePath+'/reassign/'+event,who,body,tenantId);
    const liveBody={revision:pinned.revision,activeOfferDigest:pinned.activeReassignDigest,nextVendorId:replacement.id,reason:'Confirmed prior vendor unavailable.',internalOnlyConfirmed:true};
    assert.equal((await liveMove(randomUUID(),{...liveBody,revision:firstPin.revision,activeOfferDigest:firstPin.activeReassignDigest})).statusCode,409);
    assert.equal((await liveMove(randomUUID(),liveBody,vendor)).statusCode,403);
    assert.equal((await liveMove(randomUUID(),liveBody,outsider,outsider.currentTenantId)).statusCode,404);
    const liveKey=randomUUID(),routed=await liveMove(liveKey,liveBody);
    assert.equal(routed.statusCode,201,routed.body);
    assert.equal(routed.json().vendorId,vendor.id);
    assert.equal(routed.json().nextVendorId,replacement.id);
    assert.deepEqual((await liveMove(liveKey,liveBody)).json(),routed.json());
    assert.equal((await task('PUT',livePath+'/proof',vendor,{proof:'Synthetic stale work evidence.'})).statusCode,404);
    assert.ok(!(await call('GET','/mine',vendor)).json().offers.some((row:{id:string})=>row.id===live));
    assert.ok(!(await task('GET','/mine',vendor)).json().work.some((row:{id:string})=>row.id===live));
    const newOffer=(await call('GET','/mine',replacement)).json().offers.find((row:{id:string})=>row.id===live);
    assert.equal(newOffer.revision,2);
    assert.deepEqual((await call('GET','/management'+livePath,manager)).json().history.map((row:{kind:string})=>row.kind),['reassigned','acknowledged']);
    const quote=async(jobId:string,assignmentPin?:string)=>api.inject({method:'PUT',url:close+'/'+randomUUID(),headers:signed(manager),
      payload:{jobId,quoteReference:'Synthetic quote',quoteCents:1000,...(assignmentPin?{assignmentPin}:{})}});
    assert.equal((await quote(live,beforeMoveQuotePin)).statusCode,409);
    assert.equal((await quote(live)).statusCode,409);
    const newQuotePin=(await quoteChoices()).find((row:{id:string})=>row.id===live).assignmentPin;
    assert.notEqual(newQuotePin,beforeMoveQuotePin);
    assert.equal((await quote(live,newQuotePin)).statusCode,201);
    // A vendor-specific quote cannot follow an unrelated replacement.
    const quoted=randomUUID(),quotedPath='/'+quoted;
    assert.equal((await task('PUT',quotedPath,manager,workBody)).statusCode,201);
    const quotePin=(await call('GET','/management'+quotedPath,manager)).json();
    assert.equal((await quote(quoted)).statusCode,201);
    const quoteDetail=(await call('GET','/management'+quotedPath,manager)).json();
    assert.equal(quoteDetail.activeReassignDigest,null);
    assert.equal(quoteDetail.reassignmentBlockedByQuote,true);
    assert.equal((await call('PUT','/management'+quotedPath+'/reassign/'+randomUUID(),manager,{...liveBody,revision:quotePin.revision,activeOfferDigest:quotePin.activeReassignDigest})).statusCode,409);
    assert.equal((await call('GET','/management'+quotedPath,manager)).json().vendorId,vendor.id);
    const progressJob=randomUUID(),progressOfferPath='/'+progressJob;
    assert.equal((await task('PUT',progressOfferPath,manager,workBody)).statusCode,201);
    const pendingOffer=(await call('GET','/mine',vendor)).json().offers.find((e:{id:string})=>e.id===progressJob);
    const pendingReassign=(await call('GET','/management'+progressOfferPath,manager)).json();
    const progressBasis=(await task('GET',progressOfferPath+'/progress',vendor)).json().basis;
    assert.equal((await task('PUT',progressOfferPath+'/progress',vendor,{basis:progressBasis,requestId:randomUUID(),previousDigest:null,stage:'working',note:'Observed actual fictional hardware inspection.',observedConfirmed:true})).statusCode,201);
    assert.equal((await response(progressJob,randomUUID(),vendor,{revision:pendingOffer.revision,offerDigest:pendingOffer.digest,decision:'declined',reason:'Attempted decline after work started.'})).statusCode,409);
    assert.equal((await call('PUT','/management'+progressOfferPath+'/reassign/'+randomUUID(),manager,{...liveBody,revision:pendingReassign.revision,activeOfferDigest:pendingReassign.activeReassignDigest})).statusCode,409);
    const progressDetail=(await call('GET','/management'+progressOfferPath,manager)).json();
    assert.equal(progressDetail.reassignmentBlockedByProgress,true);assert.equal(progressDetail.activeReassignDigest,null);assert.equal(progressDetail.vendorId,vendor.id);
    assert.equal((await task('PUT',path+'/proof',replacement,{proof:'Fictional completion evidence by the current vendor.'})).statusCode,200);
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,replacement.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    const revokedRetry=await response(id,ackKey,replacement,ack);
    assert.ok([403,404].includes(revokedRetry.statusCode),revokedRetry.body);
    assert.equal(revokedRetry.json().receiptHash,undefined);
    assert.deepEqual((await call('GET','/management',manager)).json().vendors.map((v:{id:string})=>v.id),[vendor.id]);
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
