import assert from 'node:assert/strict';
import test from 'node:test';
import {eq} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed clerk checkout remains usable but only existing manager may record completed settlement',async()=>{
 await ensureSchemaReady();const app=Fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 try{
  for(let i=0;i<4;i++)people.push(await createTestUser());const [owner,manager,clerk,foreign]=people,tenant=owner.currentTenantId;
  moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values([manager,clerk].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId,accessLevel:'manager'},{tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'}]);
  await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const base='/v1/modules/consignment/industry-operations',call=async(method:'GET'|'POST'|'PATCH',expected:number,path='',payload?:object,user=owner,scope=tenant)=>{const r=await app.inject({method,url:base+path,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r.json();};
  const create=(kind:string,data:object,user=owner)=>call('POST',201,'',{kind,title:'Synthetic '+kind,data},user),today=new Date().toISOString().slice(0,10);
  const party=await create('consignor',{reference:'SYN-ROLE'});await create('consignor_agreement',{consignorId:party.id,effectiveOn:today,consignorShareBps:6000});
  const stock=await create('stock_item',{consignorId:party.id,sku:'ROLE-CHECKOUT',askingPriceCents:2000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null},clerk);
  const floor=await call('PATCH',200,'/'+stock.id,{expectedVersion:stock.version,status:'on_floor'},clerk),held=await call('PATCH',200,'/'+stock.id,{expectedVersion:floor.version,status:'held'},clerk);
  const cart=await create('recorded_cart',{tenderReference:'SYN-ROLE-CART',tenderMethod:'external_card',recordedOn:today,itemRefs:JSON.stringify([{id:stock.id,version:held.version,askingCents:2000}]),externalTaxCents:0,recordedTenderCents:2000},clerk);
  assert.equal(cart.data.proceedsCents,2000);
  const getStock=async()=> (await call('GET',200,'',undefined,clerk)).records.find((r:any)=>r.id===stock.id);
  const original=await getStock(),request={expectedVersion:original.version,status:'settled',data:{settledDate:today,settlementReference:'SYN-ROLE-COMPLETED'}};
  assert.equal((await call('PATCH',403,'/'+stock.id,request,clerk)).code,'INDUSTRY_MANAGER_REQUIRED');
  await call('PATCH',404,'/'+stock.id,request,foreign,foreign.currentTenantId);assert.deepEqual(await getStock(),original);
  const saved=await call('PATCH',200,'/'+stock.id,request,manager);assert.equal(saved.status,'settled');assert.equal(saved.version,original.version+1);assert.equal(saved.data.checkoutReceiptId,cart.id);assert.equal(saved.data.settlementReference,'SYN-ROLE-COMPLETED');
  await call('PATCH',409,'/'+stock.id,request,owner);assert.deepEqual(await getStock(),saved);
 }finally{await app.close();for(const u of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));await cleanupUser(u.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
