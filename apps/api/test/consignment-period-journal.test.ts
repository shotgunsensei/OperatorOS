import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const scope='/v1/modules/consignment/industry-operations';
test('signed native sales and outside returns period journal pins exact evidence without altering registers or inventory',async()=>{
  await ensureSchemaReady();process.env.SESSION_SECRET||='period-journal-disposable-secret';
  const originalFlag=process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
  delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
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
    const today=new Date().toISOString().slice(0,10),query=`?from=${today}&through=${today}`,path=scope+'/period-journal';
    const seller=await success('POST',scope,{kind:'consignor',title:'Synthetic seller',data:{reference:'PERIOD-SYNTH'}});
    async function stock(sku:string,askingPriceCents:number){const row=await success('POST',scope,{kind:'stock_item',title:'Private synthetic item',data:{consignorId:seller.id,sku,askingPriceCents,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
      const floor=await success('PATCH',scope+'/'+row.id,{expectedVersion:row.version,status:'on_floor'});return success('PATCH',scope+'/'+row.id,{expectedVersion:floor.version,status:'held'});}
    async function sale(item:{id:string;version:number},tenderReference:string,tenderMethod:string,amount:number,tax=0,drawerShiftId?:string){return success('POST',scope,{kind:'recorded_cart',title:'Synth checkout',data:{tenderReference,tenderMethod,recordedOn:today,itemRefs:JSON.stringify([{id:item.id,version:item.version,askingCents:amount}]),externalTaxCents:tax,recordedTenderCents:amount+tax,...(drawerShiftId?{drawerShiftId}:{})}});}
    const a=await stock('PERIOD-A',10001),b=await stock('PERIOD-B',3000),c=await stock('PERIOD-C',600);
    const original=await sale(a,'PRIVATE-CARD','external_card',10001),shiftId=randomUUID();
    await success('POST',scope+'/cash-shift/open',{shiftId,openingCents:1000,verified:true});
    await sale(b,'PRIVATE-DRAWER','cash',3000,200,shiftId);await sale(c,'PRIVATE-UNLINKED','cash',600);
    const sealed=await success('POST',scope+'/cash-shift/'+shiftId+'/close',{countedCents:4200,verified:true,note:'Synthetic blind count'});
    const returned=await success('POST',scope,{kind:'checkout_line_return',title:'Synthetic outside refund',data:{checkoutId:original.id,stockId:a.id,expectedVersion:a.version+1,originalReference:'PRIVATE-CARD',refundReference:'PRIVATE-REFUND',returnDate:today,refundedItemCents:10001,disposition:'quarantine',reason:'Verified synthetic original refund.',reviewed:true}});
    assert.equal((await call('GET',path+query,undefined,staff)).statusCode,403);
    const foreign=await success('GET',path+query,undefined,outsider,outsider.currentTenantId);assert.equal(foreign.totals.sales,0);assert.equal(foreign.totals.returns,0);
    const first=await success('GET',path+query);
    assert.deepEqual(first.totals,{sales:3,returns:1,saleBasisCents:13601,externalTaxCents:200,drawerLinkedCashCents:3200,unlinkedCashCents:600,externalCardCents:10001,refundCents:10001,refundCashCents:0,refundCardCents:0,refundCreditCents:0,refundUnknownCents:10001,consignorReversalCents:6001,shopReversalCents:4000});
    await success('POST',scope,{kind:'return_medium_review',title:'Independent synthetic review',data:{returnId:returned.id,returnVersion:returned.version,cents:10001,refundReference:'PRIVATE-REFUND',medium:'external_cash',evidenceReference:'PRIVATE-OUTSIDE-REVIEW',reason:'Verified outside cash refund independently.',priorReviewId:null,reviewed:true}},reviewer);
    const originals=async()=> (await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment')))).sort((x,y)=>x.id.localeCompare(y.id));
    const before=await originals();const current=await success('GET',path+query);
    assert.equal(current.totals.refundCashCents,10001);assert.equal(current.totals.refundUnknownCents,0);assert.notEqual(current.digest,first.digest);
    assert.equal((await call('GET',path+'.csv'+query+'&digest='+first.digest)).statusCode,409);
    const csv=await call('GET',path+'.csv'+query+'&digest='+current.digest);assert.equal(csv.statusCode,200,csv.body);assert.equal(csv.headers['x-consignment-journal-digest'],current.digest);
    assert.match(csv.body,/outside_return,.*external_cash,,,,10001,6001,4000/);assert.doesNotMatch(csv.body,/PRIVATE-|PERIOD-A|Synthetic item/);
    assert.equal((await call('GET',path+'.csv'+query+'&digest='+current.digest,undefined,outsider,outsider.currentTenantId)).statusCode,409);
    assert.deepEqual(await originals(),before);assert.equal(sealed.varianceCents,0);
    // Manager pricing is an actual held-item sale, not a quote or edited original.
    const x=await stock('PRICE-A',1001), y=await stock('PRICE-B',875),newShift=randomUUID();
    const refs=[{id:x.id,version:x.version,askingCents:1001},{id:y.id,version:y.version,askingCents:875}];
    const pricingReview=JSON.stringify({taxRateBps:725,reason:'approved_promotion',discounts:[{id:x.id,cents:1},{id:y.id,cents:125}]});
    const command={kind:'recorded_cart',title:'Manager reviewed prices',data:{tenderReference:'SYNTH-MANAGER',tenderMethod:'cash',recordedOn:today,
      itemRefs:JSON.stringify(refs),pricingReview,externalTaxCents:127,recordedTenderCents:1877}};
    const noManager=await call('POST',scope,command,staff);
    assert.equal(noManager.statusCode,409,noManager.body);assert.match(noManager.body,/authorized manager/);
    assert.equal((await success('GET',scope)).capabilities.consignmentPricingReview,false);
    const unavailable=await call('POST',scope,command);assert.equal(unavailable.statusCode,409,unavailable.body);assert.match(unavailable.body,/pricing review is unavailable/);
    process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW='1';
    assert.equal((await call('POST',scope,command,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await success('GET',scope)).capabilities.consignmentPricingReview,true);
    assert.equal((await success('GET',scope,undefined,staff)).capabilities.consignmentPricingReview,false);
    assert.equal((await call('POST',scope,{...command,data:{...command.data,externalTaxCents:126,recordedTenderCents:1876}})).statusCode,409);
    await success('POST',scope+'/cash-shift/open',{shiftId:newShift,openingCents:1000,verified:true});
    const linked={...command,data:{...command.data,drawerShiftId:newShift}};
    const priced=await success('POST',scope,linked);
    assert.equal(priced.data.proceedsCents,1750);
    const lines=JSON.parse(priced.data.receiptLines);
    assert.deepEqual(lines.find((l:{id:string})=>l.id===x.id),{id:x.id,title:x.title,sku:'PRICE-A',askingCents:1001,discountCents:1,proceedsCents:1000,consignorShareBps:6000});
    assert.equal(lines.find((l:{id:string})=>l.id===y.id).proceedsCents,750);
    const sold=(await originals()).find(row=>row.id===y.id)!;
    assert.equal(sold.data.askingPriceCents,875);assert.equal(sold.data.saleCents,750);assert.equal(sold.data.consignorShareBps,6000);
    const readback=await call('POST',scope+'/checkout-recovery',linked.data);assert.equal(readback.statusCode,200,readback.body);
    assert.deepEqual(readback.json(),{id:priced.id,tenderReference:'SYNTH-MANAGER'});
    const lookupPath=scope+'/checkout-receipt-lookup',lookupBefore=await originals();
    const lookup=await call('POST',lookupPath,{mode:'external_reference',reference:'synth-manager'},staff);assert.equal(lookup.statusCode,200,lookup.body);const found=lookup.json();
    assert.equal(found.receipt.id,priced.id);assert.equal(found.receipt.data.recordedTenderCents,1877);assert.equal(found.receipt.data.proceedsCents,1750);assert.ok(!Object.hasOwn(found.receipt.data,'drawerShiftId'));
    assert.ok(JSON.parse(found.receipt.data.receiptLines).every((l:any)=>!Object.hasOwn(l,'consignorShareBps')));
    const byId=await call('POST',lookupPath,{mode:'receipt_id',reference:priced.id},staff);assert.equal(byId.statusCode,200,byId.body);assert.equal(byId.headers['cache-control'],'private, no-store');assert.deepEqual(byId.json(),found);
    assert.equal((await call('POST',lookupPath,{mode:'receipt_id',reference:priced.id},outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',lookupPath,{mode:'external_reference',reference:'SYNTH-NOT-FOUND'},staff)).statusCode,404);
    assert.deepEqual(await originals(),lookupBefore);

    assert.equal((await call('POST',scope,linked)).json().id,priced.id);
    const closed=await success('POST',scope+'/cash-shift/'+newShift+'/close',{countedCents:2877,verified:true,note:'Synthetic net sale blind count'});
    assert.equal(closed.varianceCents,0);
    const dayPath=scope+'/drawer-day-review',dayQuery='?date='+today;
    assert.equal((await call('GET',dayPath+dayQuery,undefined,staff)).statusCode,403);
    const foreignDay=await success('GET',dayPath+dayQuery,undefined,outsider,outsider.currentTenantId);assert.equal(foreignDay.complete,false);assert.equal(foreignDay.totals,null);
    const originalDay=await success('GET',dayPath+dayQuery);assert.equal(originalDay.complete,true);assert.deepEqual(originalDay.totals,{drawerCount:2,receiptCount:2,itemCount:3,saleBasisCents:4750,externalTaxCents:327,cashTenderCents:5077,shortageCents:0,overageCents:0});
    const shortShift=randomUUID();await success('POST',scope+'/cash-shift/open',{shiftId:shortShift,openingCents:1000,verified:true});
    const incompleteDay=await success('GET',dayPath+dayQuery);assert.equal(incompleteDay.complete,false);assert.equal(incompleteDay.totals,null);assert.ok(incompleteDay.rows.some((r:any)=>r.state==='open'));assert.equal((await call('GET',dayPath+'.csv'+dayQuery+'&digest='+originalDay.digest)).statusCode,409);
    await success('POST',scope+'/cash-shift/'+shortShift+'/close',{countedCents:950,verified:true,note:'Synthetic short blind count'});
    const overShift=randomUUID();await success('POST',scope+'/cash-shift/open',{shiftId:overShift,openingCents:1000,verified:true});await success('POST',scope+'/cash-shift/'+overShift+'/close',{countedCents:1050,verified:true,note:'Synthetic over blind count'});
    const dayBefore=await originals(),newDay=await success('GET',dayPath+dayQuery);assert.equal(newDay.complete,true);assert.equal(newDay.totals.drawerCount,4);assert.equal(newDay.totals.cashTenderCents,5077);assert.equal(newDay.totals.shortageCents,50);assert.equal(newDay.totals.overageCents,50);
    const dayCsv=await call('GET',dayPath+'.csv'+dayQuery+'&digest='+newDay.digest);assert.equal(dayCsv.statusCode,200);assert.equal(dayCsv.headers['x-consignment-day-digest'],newDay.digest);assert.doesNotMatch(dayCsv.body,/PRIVATE-|Synthetic|count note/);assert.match(dayCsv.body,/day_summary,.*5077,,,,,50,50/);assert.deepEqual(await originals(),dayBefore);

    const pricedJournal=await success('GET',path+query);
    assert.equal(pricedJournal.totals.saleBasisCents,current.totals.saleBasisCents+1750);
    assert.equal(pricedJournal.totals.externalTaxCents,current.totals.externalTaxCents+127);
    const untaxed=await stock('PRICE-RETURN',2001);
    const untaxedReceipt=await success('POST',scope,{kind:'recorded_cart',title:'Reviewed zero tax sale',data:{tenderReference:'SYNTH-UNTAXED',tenderMethod:'external_card',
      recordedOn:today,itemRefs:JSON.stringify([{id:untaxed.id,version:untaxed.version,askingCents:2001}]),
      pricingReview:JSON.stringify({taxRateBps:0,reason:'agreed_discount',discounts:[{id:untaxed.id,cents:1001}]}),externalTaxCents:0,recordedTenderCents:1000}});
    delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
    const journal=await success('GET',scope+'/drawer-source-review/'+closed.id+'/journal?version=1&receiptDigest='+closed.receiptDigest);
    assert.equal(journal.totals.saleBasisCents,1750);assert.equal(journal.totals.externalTaxCents,127);assert.equal(journal.totals.cashTenderCents,1877);
    const exactReturn=await success('POST',scope,{kind:'checkout_line_return',title:'Synthetic exact net refund',data:{checkoutId:untaxedReceipt.id,stockId:untaxed.id,
      expectedVersion:untaxed.version+1,originalReference:'SYNTH-UNTAXED',refundReference:'SYNTH-UNTAXED-RETURN',returnDate:today,
      refundedItemCents:1000,disposition:'quarantine',reason:'Verified exact discounted outside refund.',reviewed:true}});
    assert.equal(exactReturn.data.consignorShareReversalCents,600);assert.equal(exactReturn.data.shopShareReversalCents,400);
    assert.equal((await success('GET',path+query)).totals.refundCents,current.totals.refundCents+1000);
    assert.equal((await call('POST',scope+'/checkout-recovery',linked.data)).statusCode,200);
    assert.equal((await call('POST',lookupPath,{mode:'receipt_id',reference:untaxedReceipt.id},staff)).statusCode,200); // retained original after unrelated return
    assert.deepEqual((await call('POST',lookupPath,{mode:'receipt_id',reference:priced.id},staff)).json(),found);
    const ledgerPath=path+'/tender-ledger',ledgerBefore=await originals();
    assert.equal((await call('GET',ledgerPath+query,undefined,staff)).statusCode,403);
    const ledger=await success('GET',ledgerPath+query);
    assert.equal(ledger.totals.listedCents,17478);assert.equal(ledger.totals.discountCents,1127);assert.equal(ledger.totals.saleBasisCents,16351);
    assert.equal(ledger.totals.consignorSalesCents,9811);assert.equal(ledger.totals.shopSalesCents,6540);assert.equal(ledger.totals.netConsignorMovementCents,3210);assert.equal(ledger.totals.netShopMovementCents,2140);
    assert.deepEqual(ledger.consignors,[{consignorId:seller.id,saleCents:16351,refundCents:11001,shareSalesCents:9811,shareReversalCents:6601,netShareMovementCents:3210}]);
    const full=await call('GET',ledgerPath+'.csv'+query+'&digest='+ledger.digest);assert.equal(full.statusCode,200,full.body);
    assert.equal(full.headers['x-consignment-ledger-digest'],ledger.digest);assert.doesNotMatch(full.body,/PRIVATE-|SYNTH-MANAGER|PRICE-A|Synthetic item/);
    assert.equal(full.body.split('\r\n').filter(l=>l.startsWith('sale_allocation,')).length,6);
    assert.equal(full.body.split('\r\n').filter(l=>l.startsWith('return_allocation,')).length,2);
    assert.equal(full.body.split('\r\n').filter(l=>l.startsWith('sale_receipt,')).length,5);
    assert.equal((await call('GET',ledgerPath+'.csv'+query+'&digest='+ledger.digest,undefined,outsider,outsider.currentTenantId)).statusCode,409);
    assert.deepEqual(await originals(),ledgerBefore);
    const [changedStock]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,y.id));
    await db.update(moduleWorkflowItems).set({data:{...changedStock.data,consignorShareBps:5999}}).where(eq(moduleWorkflowItems.id,y.id));
    assert.equal((await call('GET',ledgerPath+query)).statusCode,409);assert.equal((await call('GET',ledgerPath+'.csv'+query+'&digest='+ledger.digest)).statusCode,409);
    await db.update(moduleWorkflowItems).set({data:changedStock.data}).where(eq(moduleWorkflowItems.id,y.id));
    assert.equal((await success('GET',ledgerPath+query)).digest,ledger.digest);
    await db.update(moduleWorkflowItems).set({data:{...returned.data,consignorShareReversalCents:6000}}).where(eq(moduleWorkflowItems.id,returned.id));
    assert.equal((await call('GET',path+query)).statusCode,409);
  } finally {
    if(originalFlag===undefined)delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
    else process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW=originalFlag;
    await app?.close();const ids=people.map(u=>u.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
    if(people[0])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);
  }
});
