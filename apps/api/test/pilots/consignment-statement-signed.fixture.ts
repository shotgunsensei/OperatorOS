import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { and,eq } from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { db,databasePool,closeDatabasePool } from '../../src/db.js';
import { signToken } from '../../src/lib/auth.js';
import { registerIndustryOperationsRoutes } from '../../src/routes/industry-operations-routes.js';
import { moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess } from '../../src/schema.js';
import { createTestModule,createTestUser,ensureSchemaReady } from '../_setup.js';

const root='/v1/modules/consignment', records=root+'/industry-operations';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
test('signed corrected statement is available only to matching consignor and independent bookkeeper', {timeout:90000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
    target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_consignment_statement_test');
  const app=Fastify();
  try{
    await ensureSchemaReady();
    const [manager,bookkeeper,seller,neighbor,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('consignment');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    const [bookMembership,sellerMembership,neighborMembership]=await db.insert(tenantUsers).values([
      {tenantId,userId:bookkeeper.id,role:'member'},{tenantId,userId:seller.id,role:'viewer'},{tenantId,userId:neighbor.id,role:'viewer'},
    ]).returning();
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:bookkeeper.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:seller.id,accessLevel:'none'},
      {tenantId,moduleId:module.id,userId:neighbor.id,accessLevel:'none'},
    ]);
    const [party,otherParty]=[randomUUID(),randomUUID()];
    await db.insert(moduleWorkflowItems).values([party,otherParty].map((id,i)=>({
      id,tenantId,createdByUserId:manager.id,moduleSlug:'consignment',itemType:'industry_v1:consignor',
      title:i?'OTHER SELLER':'PRIVATE SELLER',status:'active',data:{reference:i?'OTHER-REF':'PRIVATE-REF'},
    })));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // On the red revision the route file does not yet exist. Continue to
    // the actual signed HTTP assertion, rather than report an import error.
    const routePath='../../src/routes/consignment-statement-pilot-routes.js';
    let pilot:typeof import('../../src/routes/consignment-statement-pilot-routes.js')|undefined;
    try{pilot=await import(routePath);}catch(e){if(!(e instanceof Error)||!('code' in e)||e.code!=='ERR_MODULE_NOT_FOUND'||!e.message.includes('consignment-statement-pilot-routes'))throw e;}
    pilot?.registerConsignmentStatementPilotRoutes(app,{tenantId,
      bookkeeper:{userId:bookkeeper.id,membershipId:bookMembership.id},
      consignors:[{userId:seller.id,membershipId:sellerMembership.id,consignorId:party},
        {userId:neighbor.id,membershipId:neighborMembership.id,consignorId:otherParty}]});
    await app.ready();
    function call(method:'GET'|'POST'|'PATCH',url:string,payload?:Record<string,unknown>,actor:Actor=manager,tenant=tenantId,sessionModule='consignment'){
      return app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',tenantId:tenant,moduleId:sessionModule,
      }),'x-tenant-id':tenant}});
    }
    async function post(kind:string,title:string,data:Record<string,unknown>){
      const r=await call('POST',records,{kind,title,data});assert.equal(r.statusCode,201,r.body);return r.json<Row>();
    }
    async function stage(row:Row,status:string,data?:Record<string,unknown>){
      const r=await call('PATCH',records+'/'+row.id,{expectedVersion:row.version,status,...(data?{data}:{})});
      assert.equal(r.statusCode,200,r.body);return r.json<Row>();
    }
    const day=(delta:number,date:number)=>{const now=new Date();return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+delta,date)).toISOString().slice(0,10);};
    const priorMonth=day(-3,1).slice(0,7),correctedMonth=day(-2,1).slice(0,7),saleDay=day(-3,5),paidDay=day(-2,4);
    async function sale(id:string,sku:string,amount:number){
      const initial=await post('stock_item',sku,{consignorId:id,sku,askingPriceCents:amount,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
      return stage(await stage(initial,'on_floor'),'sold',{saleDate:saleDay,saleCents:amount});
    }
    const sold=await sale(party,'PRIVATE-SKU',10000);
    await sale(otherParty,'OTHER-SKU',20000);
    const prior=await post('period_statement','Original month',{consignorId:party,month:priorMonth});
    const otherPrior=await post('period_statement','Other original month',{consignorId:otherParty,month:priorMonth});
    await stage(sold,'settled',{settledDate:paidDay,settlementReference:'SECRET-EXTERNAL-REF'});
    const adjustment=await post('period_adjustment','Documented external correction',{consignorId:party,statementId:prior.id,saleId:sold.id,
      adjustmentCents:275,externalDate:saleDay,reference:'SECRET-ADJUSTMENT-REF',reason:'Synthetic finance evidence'});
    const close=await post('period_statement','Corrected month',{consignorId:party,month:correctedMonth});
    assert.equal(close.data.openingCents,6000);
    assert.equal(close.data.recordedPaidCents,6000);
    assert.equal(close.data.adjustmentCents,275);
    assert.equal(close.data.closingCents,275);
    const endpoint=(row:Row,version=row.version)=>root+'/statement-pilot/'+row.id+'?version='+version;
    // None of these principal IDs come from a browser claim. Broad module
    // viewer/manager access is deliberately not the same as external party.
    const read=(actor:Actor,row=close,version=row.version)=>call('GET',endpoint(row,version),undefined,actor);
    const before=await db.select().from(moduleWorkflowItems);
    const own=await read(seller);
    assert.equal(own.statusCode,200,own.body);
    const ownBody=own.json();
    assert.equal(own.headers['cache-control'],'private, no-store');
    assert.deepEqual(ownBody,{statementId:close.id,version:close.version,month:correctedMonth,
      openingCents:6000,salePayableCents:0,recordedPaidCents:6000,recordedReturnCents:0,adjustmentCents:275,closingCents:275,
      verified:true,role:'consignor',disposition:'archived-records-only'});
    assert.deepEqual((await read(seller)).json(),ownBody);
    const review=await read(bookkeeper);
    assert.equal(review.statusCode,200,review.body);
    assert.deepEqual(review.json(),{...ownBody,role:'bookkeeper'});
    assert.equal((await read(neighbor,otherPrior)).statusCode,200);
    for(const forbidden of [await read(neighbor),await read(seller,otherPrior),await read(outsider),await read(manager)]){
      assert.equal(forbidden.statusCode,404,forbidden.body);
      assert.ok(!forbidden.body.includes('275'));
    }
    assert.notEqual((await call('GET',records,undefined,seller)).statusCode,200);
    assert.notEqual((await call('GET',records+'/payable-proof/'+close.id,undefined,seller)).statusCode,200);
    assert.notEqual((await call('POST',endpoint(close),{consignorId:party},seller)).statusCode,200);
    assert.notEqual((await call('GET',endpoint(close),undefined,seller,seller.currentTenantId)).statusCode,200);
    assert.notEqual((await call('GET',endpoint(close),undefined,seller,tenantId,'techdeck')).statusCode,200);
    assert.equal((await read(seller,close,close.version+1)).statusCode,404);
    assert.equal((await call('GET',endpoint(close)+'&consignorId='+otherParty,undefined,seller)).statusCode,400);
    for(const privateValue of [sold.id,adjustment.id,party,'SECRET-EXTERNAL-REF','SECRET-ADJUSTMENT-REF','PRIVATE-REF','OTHER-SELLER']){
      assert.ok(!own.body.includes(privateValue));assert.ok(!review.body.includes(privateValue));
    }
    assert.deepEqual(await db.select().from(moduleWorkflowItems),before,'Reads must not change any source, close or payout evidence');
    // Source tampering cannot turn a previously seen aggregate into a new verified statement.
    await db.update(moduleWorkflowItems).set({data:{...adjustment.data,adjustmentCents:276} as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,adjustment.id));
    const corrupt=await read(seller);assert.equal(corrupt.statusCode,409,corrupt.body);assert.ok(!corrupt.body.includes('275'));
    await db.update(moduleWorkflowItems).set({data:adjustment.data as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,adjustment.id));
    assert.deepEqual((await read(seller)).json(),ownBody);
    // A withdrawn/recreated membership is not the original approved association.
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,seller.id)));
    assert.notEqual((await read(seller)).statusCode,200);
    await db.insert(tenantUsers).values({tenantId,userId:seller.id,role:'viewer'});
    assert.equal((await read(seller)).statusCode,404);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.userId,bookkeeper.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.notEqual((await read(bookkeeper)).statusCode,200);
  }finally{await app.close();await closeDatabasePool();}
});
