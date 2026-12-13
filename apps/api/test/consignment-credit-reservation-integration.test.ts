import assert from 'node:assert/strict';
import test from 'node:test';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import {fixtureReturnCreditKind,fixtureReturnCreditPath,registerSyntheticReturnCreditFixture,
  type VerifiedSyntheticReturnCredit} from './fixtures/consignment-store-credit-return-entitlement.js';

import {registerSyntheticReservationFixture,reservationPath,type ReadSyntheticBuyerEvidence} from './fixtures/consignment-credit-reservation.js';
test('signed native evidence can reserve once and release exactly, with no consumption',async()=>{
  await ensureSchemaReady();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:FastifyInstance|undefined,off:FastifyInstance|undefined,moduleId:string|undefined;
  try{
    const owner=await createTestUser();people.push(owner);
    const clerk=await createTestUser();people.push(clerk);
    const outsider=await createTestUser();people.push(outsider);
    const tenantId=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(user=>({
      tenantId:user.currentTenantId,moduleId:mod.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({tenantId,userId:clerk.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId,userId:clerk.id,moduleId:mod.id,accessLevel:'user'});
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    off=Fastify();registerSyntheticReservationFixture(off);registerSyntheticReturnCreditFixture(off);await off.ready();
    assert.equal((await off.inject({method:'POST',url:fixtureReturnCreditPath,payload:{}})).statusCode,404);
    let trusted:Awaited<ReturnType<VerifiedSyntheticReturnCredit>>=null;
    const proof:VerifiedSyntheticReturnCredit=async(_tx,scope)=>scope.tenantId===tenantId?trusted:null;
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    registerSyntheticReturnCreditFixture(app,{enabled:true,syntheticOnly:true,tenantId,readVerifiedSource:proof});
    let buyer:Awaited<ReturnType<ReadSyntheticBuyerEvidence>>=null;
    registerSyntheticReservationFixture(app,{enabled:true,syntheticOnly:true,tenantId,readBuyer:async()=>buyer});
    await app.ready();
    assert.equal((await off.inject({method:'POST',url:reservationPath,payload:{}})).statusCode,404);
    const industry='/v1/modules/consignment/industry-operations';
    const send=(method:'GET'|'POST'|'PATCH',url:string,data?:object,user=owner,target=user.currentTenantId)=>app!.inject({
      method,url,payload:data,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      })},
    });
    async function ok(method:'GET'|'POST'|'PATCH',url:string,data?:object){
      const res=await send(method,url,data);assert.equal(res.statusCode,method==='POST'?201:200,res.body);return res.json();
    }
    const supplier=await ok('POST',industry,{kind:'consignor',title:'Synthetic return supplier',data:{reference:'SYNTH-NATIVE-SUPPLIER'}});
    const received=await ok('POST',industry,{kind:'stock_item',title:'Synthetic single stock item',data:{
      consignorId:supplier.id,sku:'SYNTH-NATIVE-RETURN-ITEM',askingPriceCents:2001,consignorShareBps:6000,
      saleCents:null,saleDate:null,settledDate:null,settlementReference:null,
    }});
    const floor=await ok('PATCH',industry+'/'+received.id,{status:'on_floor',expectedVersion:received.version});
    const held=await ok('PATCH',industry+'/'+received.id,{status:'held',expectedVersion:floor.version});
    const today=new Date().toISOString().slice(0,10);
    const checkout=await ok('POST',industry,{kind:'recorded_cart',title:'Synthetic completed outside checkout',data:{
      tenderReference:'SYNTH-ORIGINAL-NATIVE-SALE',tenderMethod:'external_card',recordedOn:today,
      itemRefs:JSON.stringify([{id:held.id,version:held.version,askingCents:2001}]),externalTaxCents:0,recordedTenderCents:2001,
    }});
    const nativeReturn=await ok('POST',industry,{kind:'checkout_line_return',title:'Synthetic native line return',data:{
      checkoutId:checkout.id,stockId:held.id,expectedVersion:held.version+1,originalReference:'SYNTH-ORIGINAL-NATIVE-SALE',
      refundReference:'SYNTH-VERIFIED-OUTSIDE-CREDIT',returnDate:today,refundedItemCents:2001,disposition:'quarantine',
      reason:'Native disposable original return evidence.',reviewed:true,
    }});
    const command={returnId:nativeReturn.id,returnVersion:nativeReturn.version,stockVersion:held.version+2,receiptVersion:checkout.version,
      externalReference:'SYNTH-VERIFIED-OUTSIDE-CREDIT',cents:2001,reviewed:true};
    const readNative=async()=>((await ok('GET',industry)).records as Array<{id:string}>)
      .filter(row=>[received.id,checkout.id,nativeReturn.id].includes(row.id));
    const before=await readNative();
    assert.equal((await send('POST',fixtureReturnCreditPath,command,clerk,tenantId)).statusCode,403);
    assert.equal((await send('POST',fixtureReturnCreditPath,command,outsider)).statusCode,404);
    assert.equal((await send('POST',fixtureReturnCreditPath,{...command,externalVerified:true})).statusCode,400);
    const noProof=await send('POST',fixtureReturnCreditPath,command);
    assert.equal(noProof.statusCode,409,noProof.body);
    assert.match(noProof.body,/does not identify the refund medium/);
    trusted={tenantId,returnId:nativeReturn.id,returnVersion:nativeReturn.version,externalReference:command.externalReference,cents:2001,
      verified:true,classification:'synthetic_credit_already_observed_in_lieu',anyFundsMoved:false};
    const actual=trusted;
    trusted={...actual,anyFundsMoved:true} as never;
    assert.equal((await send('POST',fixtureReturnCreditPath,command)).statusCode,409);
    trusted={...actual,cents:2000};
    assert.equal((await send('POST',fixtureReturnCreditPath,command)).statusCode,409);
    trusted=actual;
    for(const mismatch of [{cents:2000},{stockVersion:held.version+1},{receiptVersion:checkout.version+1},
      {externalReference:'SYNTH-DIFFERENT-CREDIT'}])
      assert.equal((await send('POST',fixtureReturnCreditPath,{...command,...mismatch})).statusCode,409);
    const race=await Promise.all([send('POST',fixtureReturnCreditPath,command),send('POST',fixtureReturnCreditPath,command)]);
    assert.deepEqual(race.map(res=>res.statusCode).sort(),[200,201],race.map(res=>res.body).join(' '));
    const attested=race[0].json();
    assert.equal(race[1].json().id,attested.id);
    assert.equal(attested.observedSyntheticCents,2001);
    assert.equal(attested.redemptionEnabled,false);
    assert.equal(attested.instrumentCreated,false);
    assert.equal(attested.consignorLedgerChanged,false);
    assert.equal((await send('POST',fixtureReturnCreditPath+'/redeem',command)).statusCode,404);
    assert.deepEqual(await readNative(),before);
    const recorded=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,fixtureReturnCreditKind)));
    assert.equal(recorded.length,1);
    assert.equal(recorded[0].data.returnId,nativeReturn.id);
    const r={sourceId:recorded[0].id,sourceVersion:recorded[0].version,action:'reserve',cents:1800,before:null,
      reference:'SYNTH-RESERVE-A',reviewed:true};
    const op=(payload:object,user=owner,target=user.currentTenantId)=>send('POST',reservationPath,payload,user,target);
    assert.equal((await app.inject({method:'POST',url:reservationPath,payload:r})).statusCode,401);
    assert.equal((await op(r,outsider)).statusCode,404);
    assert.equal((await op(r,clerk,tenantId)).statusCode,403);
    assert.equal((await op(r)).statusCode,409);
    assert.equal((await op({...r,buyerKey:'SYNTH-NOT-AUTHORITY'})).statusCode,400);
    buyer={tenantId,sourceId:r.sourceId,sourceVersion:r.sourceVersion,buyerKey:'SYNTH-BUYER-A',claimVersion:9,
      cents:2001,synthetic:true,active:true};
    const claim=buyer;
    buyer={...claim,cents:2000};
    assert.equal((await op(r)).statusCode,409);
    buyer={...claim,tenantId:outsider.currentTenantId};
    assert.equal((await op(r)).statusCode,409);
    buyer=claim;
    assert.equal((await op({...r,cents:2002})).statusCode,409);
    const reserveRace=await Promise.all([op(r),op({...r,reference:'SYNTH-RESERVE-B'})]);
    assert.deepEqual(reserveRace.map(x=>x.statusCode).sort(),[201,409],reserveRace.map(x=>x.body).join(' '));
    const winning=reserveRace[0].statusCode===201?r:{...r,reference:'SYNTH-RESERVE-B'};
    const holdReceipt=reserveRace.find(x=>x.statusCode===201)!.json();
    assert.deepEqual(holdReceipt,{id:holdReceipt.id,syntheticHeldCentsAfterReceipt:1800,spendable:false,
      instrumentCreated:false,paymentMade:false,consignorLedgerChanged:false});
    assert.equal((await op(winning)).json().id,holdReceipt.id);
    const release={...r,action:'release',before:holdReceipt.id,reference:'SYNTH-RELEASE-A'};
    assert.equal((await op({...release,cents:1799})).statusCode,409);
    assert.equal((await op({...release,before:null})).statusCode,409);
    buyer={...claim,claimVersion:10};
    assert.equal((await op(release)).statusCode,409);
    buyer=claim;
    const end=await Promise.all([op(release),op(release)]);
    assert.deepEqual(end.map(x=>x.statusCode).sort(),[200,201],end.map(x=>x.body).join(' '));
    assert.equal(end[0].json().id,end[1].json().id);
    assert.equal(end[0].json().syntheticHeldCentsAfterReceipt,0);
    assert.equal((await op(winning)).json().syntheticHeldCentsAfterReceipt,1800);
    assert.equal((await send('POST',reservationPath+'/redeem',release)).statusCode,404);
    assert.deepEqual(await readNative(),before);
    const reserveEvents=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'synthetic-credit-reservation-v1')));
    assert.equal(reserveEvents.length,2);
    assert.equal(reserveEvents.find(row=>row.id===holdReceipt.id)?.data.held,1800);
    const audits=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityType,fixtureReturnCreditKind)));
    assert.equal(audits.length,1);
    assert.equal(audits[0].userId,owner.id);
  }finally{
    await app?.close();await off?.close();
    const ids=people.map(user=>user.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0]&&people[1])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),eq(tenantUsers.userId,people[1].id)));
    for(const user of people)await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
