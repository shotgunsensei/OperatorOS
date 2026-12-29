import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and,eq,inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess,users as usersTable } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyVendorOfferSchema,verifyPropertyVendorOfferSchema} from '../../src/lib/industry/property-vendor-offers.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyVendorVisitHandoffSchema,verifyPropertyVendorVisitHandoffSchema} from '../../src/lib/industry/property-vendor-visit-handoff.js';
import {applyPropertyTimeZoneSchema} from '../../src/lib/industry/property-time-zone.js';
import {applyPropertyVisitAcknowledgmentSchema,verifyPropertyVisitAcknowledgmentSchema,applyPropertyVisitProposalSchema,verifyPropertyVisitProposalSchema,resolvePropertyVisitLocal} from '../../src/lib/industry/property-vendor-visit-proposals.js';
import {mountPropertyVendorVisitProposalsIfEnabled} from '../../src/lib/industry/property-vendor-visit-proposal-integration.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-offers';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed pilot verifies gates and only assembles the exact scoped assignment prerequisites', async ()=>{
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
  await applyPropertyTimeZoneSchema(databasePool);
  await applyPropertyVisitProposalSchema(databasePool);
  await verifyPropertyVisitProposalSchema(databasePool);
  await applyPropertyVisitAcknowledgmentSchema(databasePool);
  await verifyPropertyVisitAcknowledgmentSchema(databasePool);
  const isolated=await databasePool.connect();
  try{
    await isolated.query('BEGIN');
    await isolated.query(`CREATE TEMP TABLE hoa_vendor_visit_proposals(
      tenant_id varchar(36) NOT NULL,job_id uuid NOT NULL,proposal_hash text NOT NULL,
      UNIQUE(tenant_id,job_id,proposal_hash));
      CREATE TEMP TABLE hoa_vendor_visit_acknowledgments(
       tenant_id varchar(36) NOT NULL,job_id uuid NOT NULL,id uuid NOT NULL,
       proposal_hash text NOT NULL,vendor_key varchar(36) NOT NULL,ack_hash text NOT NULL,recorded_at timestamptz NOT NULL,
       PRIMARY KEY(tenant_id,job_id,id),
       CONSTRAINT hoa_vendor_visit_ack_once UNIQUE(tenant_id,job_id,proposal_hash),
       CONSTRAINT hoa_vendor_visit_ack_proposal FOREIGN KEY(tenant_id,job_id,proposal_hash)
        REFERENCES hoa_vendor_visit_proposals(tenant_id,job_id,proposal_hash) ON DELETE CASCADE,
       CONSTRAINT hoa_vendor_visit_acknowledgments_ack_hash_check CHECK(ack_hash<>'')
      )`);
    await assert.rejects(verifyPropertyVisitAcknowledgmentSchema(isolated),/schema unavailable/);
  }finally{try{await isolated.query('ROLLBACK');}finally{isolated.release();}}

  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<7;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,replacement,otherManager]=users;
    await db.update(usersTable).set({platformRole:'super_admin'}).where(eq(usersTable.id,outsider.id));
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId, otherManager.currentTenantId);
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
      assert.equal(await mountPropertyVendorVisitProposalsIfEnabled(disabled,{}),'disabled');
      assert.equal(await mountPropertyVendorVisitProposalsIfEnabled(disabled,{OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED:'1',
        OPERATOROS_HOA_VENDOR_OFFERS_ENABLED:'1'}),'disabled');
      assert.equal((await disabled.inject({url:'/v1/modules/'+slug+'/vendor-visit-handoff'})).statusCode,404);
      assert.equal(await mountPropertyVendorOffersIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({url:base+'/vendor/access'})).statusCode,404);
    }finally{await disabled.close();}
    const ackOff=Fastify();
    try{
      assert.equal(await mountPropertyVendorVisitProposalsIfEnabled(ackOff,{
        OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED:'1',OPERATOROS_HOA_VENDOR_OFFERS_ENABLED:'1',
        OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED:'1',OPERATOROS_HOA_VENDOR_VISIT_ACK_ENABLED:'0',
      }),'registered');
      const old='/v1/modules/'+slug+'/vendor-visit-proposals';
      assert.ok(ackOff.hasRoute({method:'GET',url:old+'/:jobId'}));
      assert.ok(ackOff.hasRoute({method:'PUT',url:old+'/:jobId/proposals/:proposalId'}));
      for(const [method,url] of [['GET',old+'/vendor-window-access'],['GET',old+'/:jobId/vendor-window'],
        ['PUT',old+'/:jobId/vendor-window/:receiptId']] as const){
        assert.equal(ackOff.hasRoute({method,url}),false,url);
      }
    }finally{await ackOff.close();}
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED:'1',
       OPERATOROS_HOA_VENDOR_OFFERS_ENABLED:'1',OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED:'1',OPERATOROS_HOA_VENDOR_VISIT_ACK_ENABLED:'1'});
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
    assert.equal((await handoff('GET','',manager)).statusCode,404);
    assert.deepEqual((await handoff('GET',path,manager)).json(),{acceptedOffer:null});

    const accepted=await response(id,randomUUID(),vendor,{revision:0,offerDigest:offer.digest,decision:'acknowledged',reason:null});
    assert.equal(accepted.statusCode,201,accepted.body);
    const offerHash=accepted.json().receiptHash;
    const payload={offerHash,internalHoldConfirmed:true};
    const initial=await handoff('GET',path,manager);
    assert.deepEqual(initial.json(),{acceptedOffer:{unitId:unit.id,offerHash,hold:null,unitZone:null}});
    assert.equal(initial.headers['cache-control'],'no-store');
    assert.equal((await handoff('GET',path,vendor)).statusCode,403);
    assert.equal((await handoff('PUT',path+'/hold',vendor,payload)).statusCode,403);
    assert.equal((await handoff('PUT',path+'/hold',outsider,payload,outsider.currentTenantId)).statusCode,403);
    assert.equal((await handoff('PUT',path+'/hold',otherManager,payload,otherManager.currentTenantId)).statusCode,404);
    assert.equal((await handoff('PUT',path+'/hold',manager,{...payload,entryCode:'fictional'})).statusCode,400);
    assert.equal((await handoff('PUT',path+'/hold',manager,{...payload,offerHash:'0'.repeat(64)})).statusCode,409);
    const saved=await Promise.all([1,2].map(()=>handoff('PUT',path+'/hold',manager,payload)));
    assert.deepEqual(saved.map(r=>r.statusCode).sort(),[200,201],saved.map(r=>r.body).join('\n'));
    assert.deepEqual(saved[0].json(),saved[1].json());
    assert.doesNotMatch(saved[0].body,/instructions|vendorId|unitId|startAt|endsAt/);

    const jobBase='/v1/modules/'+slug+'/vendor-visit-proposals/'+id;
    const zoneBase='/v1/modules/'+slug+'/managed-unit-time-zones/'+unit.id+'/declarations/';
    const propose=(by:FixtureUser,key:string,data:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method:'PUT',url:jobBase+'/proposals/'+key,payload:data,headers:signed(by,tenantId)});
    const read=(by:FixtureUser)=>api.inject({method:'GET',url:jobBase,headers:signed(by)});
    const utc=(day:number,hour=0)=>new Date(Date.now()+(day*24+hour)*3600000).toISOString().slice(0,16);
    const mock={offerHash,holdHash:saved[0].json().holdHash,zoneHash:'0'.repeat(64),priorHash:null,
      localStart:utc(2),localEnd:utc(2,1),internalOnlyConfirmed:true};
    assert.equal((await propose(manager,randomUUID(),mock)).statusCode,409);
    const declare=(zone:string,expectedPreviousHash:string|null)=>api.inject({method:'PUT',url:zoneBase+randomUUID(),
      headers:signed(manager),payload:{zone,expectedPreviousHash,locationZoneConfirmed:true}});
    const declared=await declare('UTC',null);
    assert.equal(declared.statusCode,201,declared.body);
    const unitGate=await handoff('GET',path,manager);
    assert.equal(unitGate.statusCode,200,unitGate.body);
    assert.equal(unitGate.json().acceptedOffer.unitId,unit.id);
    assert.equal(unitGate.json().acceptedOffer.unitZone.zone,'UTC');
    assert.equal(unitGate.json().acceptedOffer.hold.holdHash,saved[0].json().holdHash);
    for(const denied of [vendor,replacement,resident])assert.equal((await handoff('GET',path,denied)).statusCode,403);
    assert.equal((await handoff('GET',path,outsider)).statusCode,404);
    assert.equal((await handoff('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,403);
    assert.equal((await handoff('GET',path,otherManager,undefined,otherManager.currentTenantId)).statusCode,404);
    const input={...mock,zoneHash:declared.json().eventHash};
    assert.equal((await read(vendor)).statusCode,403);
    assert.equal((await propose(vendor,randomUUID(),input)).statusCode,403);
    assert.equal((await propose(outsider,randomUUID(),input,outsider.currentTenantId)).statusCode,403);
    assert.equal((await propose(otherManager,randomUUID(),input,otherManager.currentTenantId)).statusCode,404);
    assert.equal((await propose(manager,randomUUID(),{...input,localEnd:input.localStart})).statusCode,409);
    assert.equal((await propose(manager,randomUUID(),{...input,accessCode:'Fictional secret'})).statusCode,400);
    const key=randomUUID();
    const results=await Promise.all([propose(manager,key,input),propose(manager,key,input)]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201],results.map(r=>r.body).join('\n'));
    assert.deepEqual(results[0].json(),results[1].json());
    const original=results[0].json();
    assert.equal(original.startAt,input.localStart+':00.000Z');
    assert.equal(original.internalProposalOnly,true);
    assert.equal(original.zoneHash,input.zoneHash);
    const vendorWindow=(method:'GET'|'PUT',who:FixtureUser,suffix='',payload?:Record<string,unknown>,scope=tenant)=>
      api.inject({method,url:jobBase+'/vendor-window'+suffix,payload,headers:signed(who,scope)});
    const ackAccess='/v1/modules/'+slug+'/vendor-visit-proposals/vendor-window-access';
    assert.deepEqual((await api.inject({url:ackAccess,headers:signed(vendor)})).json(),{enabled:true});
    assert.equal((await api.inject({url:ackAccess,headers:signed(manager)})).statusCode,404);
    const window=await vendorWindow('GET',vendor);
    assert.equal(window.statusCode,200,window.body);
    assert.equal(window.headers['cache-control'],'no-store');
    assert.equal(window.json().current.proposalHash,original.proposalHash);
    assert.doesNotMatch(window.body,/unitId|vendorId|offerHash|holdHash|instructions/);
    for(const denied of [manager,resident,replacement])assert.equal((await vendorWindow('GET',denied)).statusCode,404);
    assert.equal((await vendorWindow('GET',otherManager,'',undefined,otherManager.currentTenantId)).statusCode,404);
    const ackKey='/'+randomUUID(),ackBody={proposalHash:original.proposalHash,internalOnlyConfirmed:true};
    assert.equal((await vendorWindow('PUT',vendor,ackKey,{...ackBody,proposalHash:'f'.repeat(64)})).statusCode,409);
    const acknowledgments=await Promise.all([1,2].map(()=>vendorWindow('PUT',vendor,ackKey,ackBody)));
    assert.deepEqual(acknowledgments.map(r=>r.statusCode).sort(),[200,201],acknowledgments.map(r=>r.body).join('\n'));
    assert.deepEqual(acknowledgments[0].json(),acknowledgments[1].json());
    assert.deepEqual((await read(manager)).json().acknowledgment,acknowledgments[0].json());
    assert.equal((await vendorWindow('PUT',vendor,'/'+randomUUID(),ackBody)).statusCode,409);
    // Another accepted assignment for the same vendor cannot occupy the current acknowledged window.
    const second=randomUUID();assert.equal((await task('PUT','/'+second,manager,workBody)).statusCode,201);
    const nextOffer=(await call('GET','/mine',vendor)).json().offers.find((entry:{id:string})=>entry.id===second);
    const nextAccept=await response(second,randomUUID(),vendor,{revision:0,offerDigest:nextOffer.digest,decision:'acknowledged',reason:null});
    assert.equal(nextAccept.statusCode,201,nextAccept.body);
    const nextHold=await handoff('PUT','/'+second+'/hold',manager,{offerHash:nextAccept.json().receiptHash,internalHoldConfirmed:true});
    assert.equal(nextHold.statusCode,201,nextHold.body);
    const secondBase='/v1/modules/'+slug+'/vendor-visit-proposals/'+second;
    const nextInput={...input,offerHash:nextAccept.json().receiptHash,holdHash:nextHold.json().holdHash};
    const schedule=await api.inject({url:secondBase,headers:signed(manager)});
    assert.equal(schedule.statusCode,200,schedule.body);
    assert.deepEqual(schedule.json().busyWindows,[{startAt:original.startAt,endAt:original.endAt,localStart:original.localStart,localEnd:original.localEnd,zone:original.zone}]);
    assert.equal((await api.inject({url:secondBase,headers:signed(vendor)})).statusCode,403);
    const third=randomUUID();assert.equal((await task('PUT','/'+third,manager,{...workBody,vendorId:replacement.id})).statusCode,201);
    const replacementOffer=(await call('GET','/mine',replacement)).json().offers.find((entry:{id:string})=>entry.id===third);
    const thirdAccept=await response(third,randomUUID(),replacement,{revision:0,offerDigest:replacementOffer.digest,decision:'acknowledged',reason:null});
    assert.equal(thirdAccept.statusCode,201,thirdAccept.body);
    const thirdHold=await handoff('PUT','/'+third+'/hold',manager,{offerHash:thirdAccept.json().receiptHash,internalHoldConfirmed:true});
    assert.equal(thirdHold.statusCode,201,thirdHold.body);
    const thirdBase='/v1/modules/'+slug+'/vendor-visit-proposals/'+third;
    const thirdInput={...input,offerHash:thirdAccept.json().receiptHash,holdHash:thirdHold.json().holdHash};
    const otherWindow=(await api.inject({url:thirdBase,headers:signed(manager)})).json();
    assert.deepEqual(otherWindow.busyWindows,[]);
    assert.deepEqual(otherWindow.unitWindows,[{startAt:original.startAt,endAt:original.endAt,localStart:original.localStart,localEnd:original.localEnd,zone:original.zone}]);
    const thirdPropose=()=>api.inject({method:'PUT',url:thirdBase+'/proposals/'+randomUUID(),payload:thirdInput,headers:signed(manager)});
    const unitOverlap=await thirdPropose();assert.equal(unitOverlap.statusCode,409,unitOverlap.body);assert.equal(unitOverlap.json().code,'HOA_VISIT_UNIT_WINDOW_OVERLAP');
    const nextPropose=(data:Record<string,unknown>)=>api.inject({method:'PUT',url:secondBase+'/proposals/'+randomUUID(),payload:data,headers:signed(manager)});
    const overlap=await nextPropose(nextInput);assert.equal(overlap.statusCode,409,overlap.body);assert.equal(overlap.json().code,'HOA_VISIT_WINDOW_OVERLAP');
    assert.deepEqual((await api.inject({url:secondBase,headers:signed(manager)})).json().history,[]);
    const adjacent=await nextPropose({...nextInput,localStart:input.localEnd,localEnd:utc(2,2)});
    assert.equal(adjacent.statusCode,201,adjacent.body);
    assert.deepEqual((await read(manager)).json().acknowledgment,acknowledgments[0].json());
    const grantScope=and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,vendor.id),eq(tenantUserModuleAccess.moduleId,module.id));
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(grantScope);
    assert.equal((await vendorWindow('GET',vendor)).statusCode,404);
    assert.ok([403,404].includes((await vendorWindow('PUT',vendor,ackKey,ackBody)).statusCode));
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(grantScope);
    const retained=await task('GET','/mine',vendor);
    assert.equal(retained.json().work.find((row:{id:string})=>row.id===id)?.state,'dispatched');
    const cancel={requestId:randomUUID(),proposalHash:original.proposalHash,revision:original.revision,reason:'Internal visit window no longer needed today.',internalOnlyConfirmed:true};
    const withdraw=(method:'PUT'|'POST',who:FixtureUser,data=cancel)=>api.inject({method,url:jobBase+'/cancel'+(method==='POST'?'/recover':''),headers:signed(who),payload:data});
    assert.equal((await withdraw('PUT',vendor)).statusCode,403);
    assert.equal((await withdraw('PUT',manager,{...cancel,revision:original.revision+1})).statusCode,409);
    assert.equal((await withdraw('POST',manager)).statusCode,409);
    const withdrawn=await Promise.all([withdraw('PUT',manager),withdraw('PUT',manager)]);
    assert.deepEqual(withdrawn.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(withdrawn[0].json(),withdrawn[1].json());
    assert.deepEqual((await withdraw('POST',manager)).json(),withdrawn[0].json());
    assert.equal((await withdraw('POST',manager,{...cancel,reason:'Different internal scheduling reason.'})).statusCode,409);
    const afterCancel=(await read(manager)).json();assert.equal(afterCancel.current,null);
    assert.deepEqual(afterCancel.history,[original]);assert.equal(afterCancel.acknowledgment,null);
    assert.deepEqual(afterCancel.acknowledgmentHistory,[acknowledgments[0].json()]);
    assert.deepEqual(afterCancel.cancellationHistory,[{proposalHash:original.proposalHash,revision:original.revision,reason:cancel.reason}]);
    assert.deepEqual((await vendorWindow('GET',vendor)).json(),{current:null,acknowledgment:null});
    assert.equal((await vendorWindow('PUT',vendor,ackKey,ackBody)).statusCode,409);
    const releasedSlot=await nextPropose({...nextInput,priorHash:adjacent.json().proposalHash});
    assert.equal(releasedSlot.statusCode,201,releasedSlot.body);
    assert.equal((await task('GET','/mine',vendor)).json().work.find((row:{id:string})=>row.id===id)?.state,'dispatched');
    const declinedWindow=releasedSlot.json();
    const declineBody={requestId:randomUUID(),proposalHash:declinedWindow.proposalHash,revision:declinedWindow.revision,reason:'Cannot reach site during this window.',internalOnlyConfirmed:true};
    const decline=(method:'PUT'|'POST',who:FixtureUser,payload=declineBody)=>api.inject({method,url:secondBase+'/vendor-window/decline'+(method==='POST'?'/recover':''),payload,headers:signed(who)});
    for(const who of [manager,resident,replacement])assert.equal((await decline('PUT',who)).statusCode,404);
    assert.equal((await decline('POST',vendor)).statusCode,409);
    assert.equal((await decline('PUT',vendor,{...declineBody,revision:1})).statusCode,409);
    const declined=await Promise.all([decline('PUT',vendor),decline('PUT',vendor)]);
    assert.deepEqual(declined.map(r=>r.statusCode).sort(),[200,201],declined.map(r=>r.body).join('\n'));
    assert.deepEqual(declined[0].json(),declined[1].json());assert.equal(declined[0].json().vendorDeclined,true);
    assert.deepEqual((await decline('POST',vendor)).json(),declined[0].json());
    assert.equal((await decline('POST',vendor,{...declineBody,reason:'A different private vendor reason.'})).statusCode,409);
    const managerDecline=(await api.inject({url:secondBase,headers:signed(manager)})).json();
    assert.equal(managerDecline.current,null);assert.deepEqual(managerDecline.cancellationHistory,[{proposalHash:declinedWindow.proposalHash,revision:declinedWindow.revision,reason:declineBody.reason,vendorDeclined:true}]);
    assert.deepEqual((await api.inject({url:secondBase+'/vendor-window',headers:signed(vendor)})).json(),{current:null,acknowledgment:null});
    assert.equal((await task('GET','/mine',vendor)).json().work.find((row:{id:string})=>row.id===second)?.state,'dispatched');
    const competingUnit=await Promise.all([thirdPropose(),nextPropose({...nextInput,priorHash:declinedWindow.proposalHash})]);
    assert.deepEqual(competingUnit.map(r=>r.statusCode).sort(),[201,409],competingUnit.map(r=>r.body).join(' '));
    assert.equal(competingUnit.find(r=>r.statusCode===409)!.json().code,'HOA_VISIT_UNIT_WINDOW_OVERLAP');
    const changed=await declare('America/New_York',input.zoneHash);
    assert.equal(changed.statusCode,201,changed.body);
    assert.equal((await propose(manager,randomUUID(),{...input,priorHash:original.proposalHash})).statusCode,409);
    const after=(await read(manager)).json();
    assert.equal(after.current,null);
    assert.deepEqual(after.history,[original]);
    assert.equal(after.acknowledgment,null);
    assert.deepEqual(after.acknowledgmentHistory,[acknowledgments[0].json()]);
    assert.equal((await vendorWindow('PUT',vendor,ackKey,ackBody)).statusCode,409);
    assert.equal((await task('PUT',path+'/revoke',manager,{})).statusCode,200);
    assert.equal((await propose(manager,randomUUID(),{...input,zoneHash:changed.json().eventHash,priorHash:original.proposalHash})).statusCode,409);
    assert.deepEqual((await read(manager)).json().history,[original]);
    assert.deepEqual((await handoff('GET',path,manager)).json(),{acceptedOffer:null});
    assert.equal((await vendorWindow('GET',vendor)).statusCode,404);
    assert.equal((await vendorWindow('PUT',vendor,ackKey,ackBody)).statusCode,404);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_unit_time_zone_events','hoa_vendor_offer_events','hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});

test('DST gap and folds refuse to guess and normal zoned minutes resolve exactly',()=>{
 assert.equal(resolvePropertyVisitLocal('2027-03-14T02:30','America/New_York'),null);
 assert.equal(resolvePropertyVisitLocal('2027-11-07T01:30','America/New_York'),null);
 assert.equal(resolvePropertyVisitLocal('2027-04-04T01:45','Australia/Lord_Howe'),null);
 assert.equal(resolvePropertyVisitLocal('2027-03-14T03:30','America/New_York'),'2027-03-14T07:30:00.000Z');
 assert.equal(resolvePropertyVisitLocal('2027-02-29T08:00','UTC'),null);
});
