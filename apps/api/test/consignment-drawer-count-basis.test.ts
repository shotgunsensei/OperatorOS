import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const scope='/v1/modules/consignment/industry-operations';
test('signed original blind drawer count pins receipt set and rejects a concurrent native cash sale without sealing',async()=>{
  await ensureSchemaReady();process.env.SESSION_SECRET||='period-journal-disposable-secret';
  const originalFlag=process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW,originalVoid=process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;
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
    const today=new Date().toISOString().slice(0,10),shiftId=randomUUID(),path=scope+'/cash-shift/'+shiftId;const seller=await success('POST',scope,{kind:'consignor',title:'Synthetic seller',data:{reference:'COUNT-BASIS-SYNTH'}});
    const item=await success('POST',scope,{kind:'stock_item',title:'Synthetic count item',data:{consignorId:seller.id,sku:'COUNT-BASIS',askingPriceCents:2000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
    const floor=await success('PATCH',scope+'/'+item.id,{expectedVersion:item.version,status:'on_floor'}),held=await success('PATCH',scope+'/'+item.id,{expectedVersion:floor.version,status:'held'});
    const mistaken=randomUUID(),mistakenPath=scope+'/cash-shift/'+mistaken,voidInput={openingCents:500,shiftOn:today,reference:'OPEN-ERROR-01',reason:'Incorrect original counted float entry',confirmedNoCashMovement:true};await success('POST',scope+'/cash-shift/open',{shiftId:mistaken,openingCents:500,verified:true});
    assert.equal((await success('GET',mistakenPath+'/empty-opening')).canVoid,false);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput)).statusCode,409);process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID='1';assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput,staff)).statusCode,404);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput,outsider,outsider.currentTenantId)).statusCode,404);
    const voided=await success('POST',mistakenPath+'/empty-opening',voidInput);assert.equal(voided.openingCents,500);assert.equal(voided.reference,voidInput.reference);delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;assert.deepEqual((await success('GET',mistakenPath+'/empty-opening')).voided,voided);assert.equal((await call('POST',mistakenPath+'/empty-opening',voidInput)).statusCode,200);assert.equal((await call('POST',mistakenPath+'/close',{countedCents:500,note:'Must not close voided shift',verified:true})).statusCode,409);assert.equal((await call('POST',scope+'/cash-shift/open',{shiftId:mistaken,openingCents:500,verified:true})).statusCode,409);
    await success('POST',scope+'/cash-shift/open',{shiftId,openingCents:1000,verified:true});const initial=await success('GET',path+'/count-basis');assert.deepEqual(Object.keys(initial).sort(),['countBasis','shiftId','shiftOn']);assert.match(initial.countBasis,/^[a-f0-9]{64}$/);assert.equal((await call('GET',path+'/count-basis',undefined,staff)).statusCode,409);assert.equal((await call('GET',path+'/count-basis',undefined,outsider,outsider.currentTenantId)).statusCode,409);
    await success('POST',scope,{kind:'recorded_cart',title:'Synthetic linked cash',data:{tenderReference:'COUNT-SYNTH',tenderMethod:'cash',recordedOn:today,itemRefs:JSON.stringify([{id:held.id,version:held.version,askingCents:2000}]),externalTaxCents:0,recordedTenderCents:2000,drawerShiftId:shiftId}});
    process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID='1';assert.equal((await call('POST',path+'/empty-opening',{...voidInput,openingCents:1000,reference:'OPEN-ERROR-02'})).statusCode,409);
    const before=()=>db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment'))).orderBy(moduleWorkflowItems.id),snapshot=await before();const close={countedCents:1000,note:'Original before concurrent sale',verified:true,countBasis:initial.countBasis};const stale=await call('POST',path+'/close',close);assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().code,'CONSIGNMENT_COUNT_BASIS_CHANGED');assert.deepEqual(await before(),snapshot);
    const fresh=await success('GET',path+'/count-basis');assert.notEqual(fresh.countBasis,initial.countBasis);const exact={...close,countBasis:fresh.countBasis,countedCents:3000,note:'Independent physical recount'};const sealed=await success('POST',path+'/close',exact);assert.equal(sealed.expectedCents,3000);assert.equal(sealed.varianceCents,0);assert.equal(sealed.receiptDigest,fresh.countBasis);
    const newer=randomUUID();await success('POST',scope+'/cash-shift/open',{shiftId:newer,openingCents:0,verified:true});await success('POST',scope+'/cash-shift/'+newer+'/close',{countedCents:0,note:'Newer separate drawer count',verified:true});assert.deepEqual(await success('GET',path+'/sealed-close'),sealed);assert.equal((await call('GET',path+'/sealed-close',undefined,staff)).statusCode,404);assert.equal((await call('GET',path+'/sealed-close',undefined,outsider,outsider.currentTenantId)).statusCode,404);const replay=await call('POST',path+'/close',exact);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json(),sealed);assert.equal((await call('POST',path+'/close',{...exact,countBasis:initial.countBasis})).statusCode,409);
    const dayReview=await success('GET',scope+'/drawer-day-review?date='+today);assert.equal(dayReview.complete,true);assert.equal(dayReview.rows.find((r:any)=>r.shiftId===mistaken).state,'voided');assert.equal(dayReview.totals.drawerCount,2);assert.equal(dayReview.totals.cashTenderCents,2000);assert.equal(dayReview.totals.shortageCents,0);assert.equal(dayReview.totals.overageCents,0);const dayCsv=await call('GET',scope+'/drawer-day-review.csv?date='+today+'&digest='+dayReview.digest);assert.equal(dayCsv.statusCode,200,dayCsv.body);assert.match(dayCsv.body,/voided_empty_opening/);
  } finally {
    if(originalVoid===undefined)delete process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID;else process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID=originalVoid;
    if(originalFlag===undefined)delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
    else process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW=originalFlag;
    await app?.close();const ids=people.map(u=>u.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
    if(people[0])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);await (await import('../src/db.js')).databasePool.end();
  }
});
