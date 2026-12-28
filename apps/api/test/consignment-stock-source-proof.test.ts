import assert from 'node:assert/strict';
import test from 'node:test';
import {eq} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const path='/v1/modules/consignment/industry-operations';
test('signed stock cohort verifies actual native sale and return sources and rejects stale redacted CSV',async()=>{
 await ensureSchemaReady();const people:Awaited<ReturnType<typeof createTestUser>>[]=[];let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
 const prior=process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;
 try{for(let i=0;i<3;i++)people.push(await createTestUser());const [owner,clerk,foreign]=people,tenant=owner.currentTenantId;moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
  const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default,{signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=async(method:'GET'|'POST'|'PATCH',expected:number,suffix='',payload?:object,user=owner,scope=tenant)=>{const r=await app!.inject({method,url:path+suffix,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r;};
  const create=async(kind:string,data:object)=>(await call('POST',201,'',{kind,title:'Synthetic '+kind,data})).json();const today=new Date().toISOString().slice(0,10),q=`?from=${today}&through=${today}`;
  const seller=await create('consignor',{reference:'STOCK-PROOF-SELLER'});
  async function held(sku:string){const a=await create('stock_item',{consignorId:seller.id,sku,askingPriceCents:2000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});const f=(await call('PATCH',200,'/'+a.id,{expectedVersion:a.version,status:'on_floor'})).json();return (await call('PATCH',200,'/'+a.id,{expectedVersion:f.version,status:'held'})).json();}
  const a=await held('PROOF-A'),b=await held('PROOF-B');process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW='1';
  const sale=await create('recorded_cart',{tenderReference:'PRIVATE-SALE',tenderMethod:'external_card',recordedOn:today,itemRefs:JSON.stringify([{id:a.id,version:a.version,askingCents:2000}]),pricingReview:JSON.stringify({taxRateBps:0,reason:'agreed_discount',discounts:[{id:a.id,cents:500}]}),externalTaxCents:0,recordedTenderCents:1500});
  const original=await create('recorded_cart',{tenderReference:'PRIVATE-RETURN-SALE',tenderMethod:'external_card',recordedOn:today,itemRefs:JSON.stringify([{id:b.id,version:b.version,askingCents:2000}]),externalTaxCents:0,recordedTenderCents:2000});
  const returned=await create('checkout_line_return',{checkoutId:original.id,stockId:b.id,expectedVersion:b.version+1,originalReference:'PRIVATE-RETURN-SALE',refundReference:'PRIVATE-REFUND',returnDate:today,refundedItemCents:2000,disposition:'quarantine',reason:'Exact synthetic external refund evidence',reviewed:true});
  await call('GET',403,'/stock-report'+q,undefined,clerk);const outside=(await call('GET',200,'/stock-report'+q,undefined,foreign,foreign.currentTenantId)).json();assert.equal(outside.lines.length,0);
  const good=(await call('GET',200,'/stock-report'+q)).json();assert.deepEqual(good.proofTotals,{nativeSales:1,nativeReturns:1,manualSalesOrReturns:0,unresolvedNative:0});assert.deepEqual(good.sellThrough,{sold:1,intake:2});assert.equal(good.lines.find((r:{id:string})=>r.id===a.id).saleCents,1500);
  const csv=await call('GET',200,'/stock-report.csv'+q+'&digest='+good.proofDigest);assert.equal(csv.headers['x-consignment-stock-report-digest'],good.proofDigest);assert.match(csv.body,/Exact retained native checkout/);assert.doesNotMatch(csv.body,/PRIVATE-SALE|PRIVATE-RETURN-SALE|PRIVATE-REFUND/);
  // Change only the retained receipt, not stock, to prove a foreign-key-shaped row cannot inflate sell-through.
  await db.update(moduleWorkflowItems).set({data:{...sale.data,receiptLines:String(sale.data.receiptLines).replace('1500','1501')}}).where(eq(moduleWorkflowItems.id,sale.id));
  await call('GET',409,'/stock-report.csv'+q+'&digest='+good.proofDigest);const broken=(await call('GET',200,'/stock-report'+q)).json();assert.equal(broken.sellThrough,null);assert.equal(broken.proofTotals.unresolvedNative,1);assert.equal(broken.lines.find((r:{id:string})=>r.id===a.id).outcome,'Unresolved');
  await db.update(moduleWorkflowItems).set({data:sale.data}).where(eq(moduleWorkflowItems.id,sale.id));await db.update(moduleWorkflowItems).set({data:{...returned.data,consignorShareReversalCents:1199}}).where(eq(moduleWorkflowItems.id,returned.id));
  const brokenReturn=(await call('GET',200,'/stock-report'+q)).json();assert.equal(brokenReturn.sellThrough,null);assert.equal(brokenReturn.lines.find((r:{id:string})=>r.id===b.id).outcome,'Unresolved');
 }finally{if(prior===undefined)delete process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW;else process.env.OPERATOROS_CONSIGNMENT_MANAGER_PRICING_REVIEW=prior;await app?.close();for(const u of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));await cleanupUser(u.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
