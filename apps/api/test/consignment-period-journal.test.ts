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
    await db.update(moduleWorkflowItems).set({data:{...returned.data,consignorShareReversalCents:6000}}).where(eq(moduleWorkflowItems.id,returned.id));
    assert.equal((await call('GET',path+query)).statusCode,409);
  } finally {
    await app?.close();const ids=people.map(u=>u.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
    if(people[0])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);
  }
});
