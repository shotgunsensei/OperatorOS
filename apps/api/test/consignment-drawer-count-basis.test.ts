import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const scope='/v1/modules/consignment/industry-operations';
test('signed drawer count preserves original no-drop seals and verifies native custody drops, role boundaries and read-only credit readiness',async()=>{
  await ensureSchemaReady();process.env.SESSION_SECRET||='period-journal-disposable-secret';
  const originalFlag=process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW,originalVoid=process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;
  delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
  const pilotFlags=['OPERATOROS_CONSIGNMENT_NATIVE_CASH_DROP','OPERATOROS_CONSIGNMENT_RETURN_FINANCE_CASE','OPERATOROS_CONSIGNMENT_CREDIT_ACCOUNT_DIRECTORY'] as const;
  const originalPilots=Object.fromEntries(pilotFlags.map(key=>[key,process.env[key]]));for(const key of pilotFlags)delete process.env[key];
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<4;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const call=(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant)=>app!.inject({method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});
    async function success(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant){const r=await call(method,url,payload,user,target);assert.equal(r.statusCode,method==='POST'?201:200,r.body);return r.json();}
    const today=new Date().toISOString().slice(0,10),shiftId=randomUUID(),path=scope+'/cash-shift/'+shiftId;const seller=await success('POST',scope,{kind:'consignor',title:'Synthetic seller',data:{reference:'COUNT-BASIS-SYNTH'}});
    const item=await success('POST',scope,{kind:'stock_item',title:'Synthetic count item',data:{consignorId:seller.id,sku:'COUNT-BASIS',askingPriceCents:2000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
    const floor=await success('PATCH',scope+'/'+item.id,{expectedVersion:item.version,status:'on_floor'}),held=await success('PATCH',scope+'/'+item.id,{expectedVersion:floor.version,status:'held'});
    const mistaken=randomUUID(),mistakenPath=scope+'/cash-shift/'+mistaken,voidInput={openingCents:500,shiftOn:today,reference:'OPEN-ERROR-01',reason:'Incorrect original counted float entry',confirmedNoCashMovement:true};await success('POST',scope+'/cash-shift/open',{shiftId:mistaken,openingCents:500,verified:true});
    assert.equal((await success('GET',mistakenPath+'/empty-opening')).canVoid,false);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput)).statusCode,409);process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID='1';assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput,staff)).statusCode,404);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput,outsider,outsider.currentTenantId)).statusCode,404);
    const voided=await success('POST',mistakenPath+'/empty-opening',voidInput);assert.equal(voided.openingCents,500);assert.equal(voided.reference,voidInput.reference);delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;assert.deepEqual((await success('GET',mistakenPath+'/empty-opening')).voided,voided);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput)).statusCode,200);assert.equal((await call('POST',mistakenPath+'/close',{countedCents:500,note:'Must not close voided shift',verified:true})).statusCode,409);assert.equal((await call('POST',scope+'/cash-shift/open',{shiftId:mistaken,openingCents:500,verified:true})).statusCode,409);
    await success('POST',scope+'/cash-shift/open',{shiftId,openingCents:1000,verified:true});const initial=await success('GET',path+'/count-basis');assert.deepEqual(Object.keys(initial).sort(),['countBasis','shiftId','shiftOn']);assert.match(initial.countBasis,/^[a-f0-9]{64}$/);assert.equal((await call('GET',path+'/count-basis',undefined,staff)).statusCode,409);assert.equal((await call('GET',path+'/count-basis',undefined,outsider,outsider.currentTenantId)).statusCode,409);
    const cart=await success('POST',scope,{kind:'recorded_cart',title:'Synthetic linked cash',data:{tenderReference:'COUNT-SYNTH',tenderMethod:'cash',recordedOn:today,itemRefs:JSON.stringify([{id:held.id,version:held.version,askingCents:2000}]),externalTaxCents:0,recordedTenderCents:2000,drawerShiftId:shiftId}});
    process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID='1';assert.equal((await call('POST',path+'/empty-opening',{...voidInput,openingCents:1000,reference:'OPEN-ERROR-02'})).statusCode,409);
    const before=()=>db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment'))).orderBy(moduleWorkflowItems.id),snapshot=await before();const close={countedCents:1000,note:'Original before concurrent sale',verified:true,countBasis:initial.countBasis};const stale=await call('POST',path+'/close',close);assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().code,'CONSIGNMENT_COUNT_BASIS_CHANGED');assert.deepEqual(await before(),snapshot);
    const fresh=await success('GET',path+'/count-basis');assert.notEqual(fresh.countBasis,initial.countBasis);const exact={...close,countBasis:fresh.countBasis,countedCents:3000,note:'Independent physical recount'};const sealed=await success('POST',path+'/close',exact);assert.equal(sealed.expectedCents,3000);assert.equal(sealed.varianceCents,0);assert.equal(sealed.receiptDigest,fresh.countBasis);
    const newer=randomUUID();await success('POST',scope+'/cash-shift/open',{shiftId:newer,openingCents:0,verified:true});await success('POST',scope+'/cash-shift/'+newer+'/close',{countedCents:0,note:'Newer separate drawer count',verified:true});assert.deepEqual(await success('GET',path+'/sealed-close'),sealed);assert.equal((await call('GET',path+'/sealed-close',undefined,staff)).statusCode,404);assert.equal((await call('GET',path+'/sealed-close',undefined,outsider,outsider.currentTenantId)).statusCode,404);const replay=await call('POST',path+'/close',exact);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json(),sealed);assert.equal((await call('POST',path+'/close',{...exact,countBasis:initial.countBasis})).statusCode,409);
    const dayReview=await success('GET',scope+'/drawer-day-review?date='+today);assert.equal(dayReview.complete,true);assert.equal(dayReview.rows.find((r:any)=>r.shiftId===mistaken).state,'voided');assert.equal(dayReview.totals.drawerCount,2);assert.equal(dayReview.totals.cashTenderCents,2000);assert.equal(dayReview.totals.shortageCents,0);assert.equal(dayReview.totals.overageCents,0);const dayCsv=await call('GET',scope+'/drawer-day-review.csv?date='+today+'&digest='+dayReview.digest);assert.equal(dayCsv.statusCode,200,dayCsv.body);assert.match(dayCsv.body,/voided_empty_opening/);const historyPath=scope+'/cash-shift/history?from='+today+'&through='+today;
    const history=await success('GET',historyPath);assert.equal(history.truncated,false);assert.equal(history.unverifiedCount,0);assert.equal(history.rows.length,2);assert.ok(history.rows.some((r:any)=>r.closeId===sealed.id&&r.shiftId===shiftId));assert.ok(history.rows.some((r:any)=>r.shiftId===newer));assert.ok(history.rows.every((r:any)=>Object.keys(r).sort().join(',')==='closeId,closedOn,shiftId,shiftOn'));assert.equal((await success('GET',historyPath,undefined,staff)).rows.length,0);assert.equal((await success('GET',historyPath,undefined,outsider,outsider.currentTenantId)).rows.length,0);
    assert.equal((await call('GET',scope+'/cash-shift/history?from=2020-01-01&through='+today)).statusCode,400);const activeNew=randomUUID();await success('POST',scope+'/cash-shift/open',{shiftId:activeNew,openingCents:777,verified:true});assert.deepEqual((await success('GET',historyPath)).rows,history.rows);assert.deepEqual(await success('GET',path+'/sealed-close'),sealed);
    // Reuse the same signed tenant, cashier, independent manager, staff, stock and ledger fixtures.
    // A no-movement request must not change native books; only an independently received exact bag reduces the drawer seal.
    const dropPath=scope+'/cash-drops',nextDrawer=scope+'/cash-shift/'+activeNew,oldBasis=await success('GET',nextDrawer+'/count-basis');
    const prepare={commandId:randomUUID(),shiftId:activeNew,shiftOn:today,amountCents:200,bagReference:randomUUID(),cashierEvidenceReference:randomUUID(),preparedNoMovement:true};
    assert.equal((await call('POST',dropPath,prepare)).statusCode,409);
    process.env.OPERATOROS_CONSIGNMENT_NATIVE_CASH_DROP='1';
    const pending=await success('POST',dropPath,prepare);assert.equal(pending.status,'pending');
    assert.equal((await call('POST',dropPath,prepare)).statusCode,200);
    assert.equal((await call('GET',nextDrawer+'/count-basis')).statusCode,409);
    assert.equal((await call('GET',dropPath+'?shiftId='+activeNew,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    const receive={dropId:pending.id,requestDigest:pending.requestDigest,decision:'received',receivedAmountCents:200,evidenceReference:randomUUID(),reviewed:true};
    assert.equal((await call('POST',dropPath+'/decision',receive)).statusCode,409);
    assert.equal((await call('POST',dropPath+'/decision',receive,staff)).statusCode,409);
    assert.equal((await call('POST',dropPath+'/decision',{...receive,receivedAmountCents:199},reviewer)).statusCode,409);
    assert.equal((await success('GET',dropPath+'/pending',undefined,reviewer)).rows[0].id,pending.id);
    const received=await call('POST',dropPath+'/decision',receive,reviewer);assert.equal(received.statusCode,200,received.body);assert.equal(received.json().status,'received');
    assert.deepEqual((await call('POST',dropPath+'/decision',receive,reviewer)).json(),received.json());
    assert.equal((await call('POST',dropPath,{...prepare,commandId:randomUUID()})).statusCode,409);
    const actual={countedCents:577,note:'Synthetic independently counted remainder',verified:true};
    assert.equal((await call('POST',nextDrawer+'/close',actual)).statusCode,409);
    assert.equal((await call('POST',nextDrawer+'/close',{...actual,countBasis:oldBasis.countBasis})).statusCode,409);
    const updatedBasis=await success('GET',nextDrawer+'/count-basis');assert.equal(updatedBasis.cashDropCount,1);assert.notEqual(updatedBasis.countBasis,oldBasis.countBasis);
    const confirmedClose=await success('POST',nextDrawer+'/close',{...actual,countBasis:updatedBasis.countBasis});
    assert.equal(confirmedClose.expectedCents,577);assert.equal(confirmedClose.cashDropCents,200);assert.equal(confirmedClose.cashDropCount,1);assert.equal(confirmedClose.varianceCents,0);assert.equal(confirmedClose.receiptDigest,updatedBasis.countBasis);
    assert.deepEqual(await success('GET',nextDrawer+'/sealed-close'),confirmedClose);assert.deepEqual(await success('GET',path+'/sealed-close'),sealed);
    assert.equal(Object.hasOwn(sealed,'cashDropCents'),false);
    const sourceUrl=scope+'/drawer-source-review/'+confirmedClose.id;
    const journal=await success('GET',sourceUrl+'/journal?version=1&receiptDigest='+confirmedClose.receiptDigest);
    assert.equal(journal.totals.cashDropCents,200);assert.equal(journal.totals.expectedCents,577);
    const afterDay=await success('GET',scope+'/drawer-day-review?date='+today);assert.equal(afterDay.complete,true);assert.equal(afterDay.totals.cashTenderCents,2000);
    assert.equal(afterDay.rows.find((r:{shiftId:string})=>r.shiftId===activeNew).close.totals.cashDropCents,200);
    const afterCsv=await call('GET',scope+'/drawer-day-review.csv?date='+today+'&digest='+afterDay.digest);assert.equal(afterCsv.statusCode,200,afterCsv.body);assert.match(afterCsv.body,/cash_drop_count,cash_drop_cents/);

    const rolePath=scope+'/role-matrix',staffMatrix=await success('GET',rolePath,undefined,staff);
    assert.equal(staffMatrix.capabilities.counterWrites,true);assert.equal(staffMatrix.capabilities.independentManagerReview,false);
    assert.equal((await call('POST',rolePath+'/lookup',{email:reviewer.email},staff)).statusCode,403);
    const looked=await call('POST',rolePath+'/lookup',{email:reviewer.email});assert.equal(looked.statusCode,200,looked.body);assert.equal(looked.json().capabilities.independentManagerReview,true);assert.equal(looked.json().capabilities.bookkeeperOnlyGrantAvailable,false);

    // One real native drawer-linked sale is not eligible for automatic refund; the isolated case records only finance follow-up.
    const [sold]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,held.id)).limit(1);
    const finance=scope+'/return-finance-cases',financeSourceResponse=await call('POST',finance+'/prepare',{stockId:sold.id,stockVersion:sold.version,receiptId:cart.id,receiptVersion:cart.version},staff);
    assert.equal(financeSourceResponse.statusCode,200,financeSourceResponse.body);const financeSource=financeSourceResponse.json().source;
    assert.ok(financeSource.reasons.includes('drawer_linked'));const financeCommand={commandId:randomUUID(),source:financeSource,finding:'customer_requested_review',observedOn:today,reference:randomUUID(),reviewed:true};
    assert.equal((await call('POST',finance,financeCommand,staff)).statusCode,409);
    process.env.OPERATOROS_CONSIGNMENT_RETURN_FINANCE_CASE='1';
    const openedCase=await success('POST',finance,financeCommand,staff);
    const review={caseId:openedCase.id,version:openedCase.version,sourceDigest:financeSource.digest,reference:randomUUID(),outcome:'finance_followup_required',reviewed:true};
    assert.equal((await call('POST',finance+'/review',review,staff)).statusCode,403);
    const financeReviewed=await success('POST',finance+'/review',review,reviewer);assert.equal(financeReviewed.state,'reviewed');
    assert.deepEqual((await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,sold.id)).limit(1))[0],sold);

    // Native credit readiness authenticates neither customer nor payment: same manager/held stock only, and no ledger revision changes.
    process.env.OPERATOROS_CONSIGNMENT_CREDIT_ACCOUNT_DIRECTORY='1';
    const acct=await success('POST',scope+'/store-credit-accounts',{requestId:randomUUID(),externalReference:randomUUID(),reviewedNoBalance:true});
    const credit=scope+'/store-credit/'+acct.accountCode;
    await success('POST',credit,{kind:'issue',reference:randomUUID(),cents:4000,originalId:null,revision:0,reason:'approved_adjustment',reviewed:true});
    const nextItem=await success('POST',scope,{kind:'stock_item',title:'Synthetic credit readiness item',data:{consignorId:seller.id,sku:'CREDIT-READY',askingPriceCents:1000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
    const nextFloor=await success('PATCH',scope+'/'+nextItem.id,{expectedVersion:nextItem.version,status:'on_floor'}),nextHeld=await success('PATCH',scope+'/'+nextItem.id,{expectedVersion:nextFloor.version,status:'held'});
    const [heldRecord]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,nextHeld.id)).limit(1);
    const creditCommand={selection:[{id:heldRecord.id,version:heldRecord.version,sku:heldRecord.data.sku,askingPriceCents:heldRecord.data.askingPriceCents,holdUntil:heldRecord.data.holdUntil}],taxCents:80,holderEvidenceReference:randomUUID(),taxEvidenceReference:randomUUID(),reviewed:true},originalLedger=await success('GET',credit);
    assert.equal((await call('POST',credit+'/native-tender-readiness',creditCommand,staff)).statusCode,403);
    const readiness=await call('POST',credit+'/native-tender-readiness',creditCommand);assert.equal(readiness.statusCode,200,readiness.body);
    assert.equal(readiness.json().canPost,false);assert.equal(readiness.json().proposedTenderCents,1080);assert.equal(readiness.json().balanceAfterProposedTender,2920);assert.deepEqual(await success('GET',credit),originalLedger);
    assert.deepEqual((await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,heldRecord.id)).limit(1))[0],heldRecord);
  } finally {
    for(const key of pilotFlags){const value=originalPilots[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}
    if(originalVoid===undefined)delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;else process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID=originalVoid;
    if(originalFlag===undefined)delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
    else process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW=originalFlag;
    await app?.close();const ids=people.map(u=>u.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
    if(people[0])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);await (await import('../src/db.js')).databasePool.end();
  }
});
