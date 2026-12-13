import assert from 'node:assert/strict';
import test from 'node:test';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import {fixtureReturnCreditKind,fixtureReturnCreditPath,registerSyntheticReturnCreditFixture,
  type VerifiedSyntheticReturnCredit} from './fixtures/consignment-store-credit-return-entitlement.js';

test('signed disposable native return credit evidence is default-off and cannot double-attribute or consume',async()=>{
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
    off=Fastify();registerSyntheticReturnCreditFixture(off);await off.ready();
    assert.equal((await off.inject({method:'POST',url:fixtureReturnCreditPath,payload:{}})).statusCode,404);
    let trusted:Awaited<ReturnType<VerifiedSyntheticReturnCredit>>=null;
    const proof:VerifiedSyntheticReturnCredit=async(_tx,scope)=>scope.tenantId===tenantId?trusted:null;
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    registerSyntheticReturnCreditFixture(app,{enabled:true,syntheticOnly:true,tenantId,readVerifiedSource:proof});
    await app.ready();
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
