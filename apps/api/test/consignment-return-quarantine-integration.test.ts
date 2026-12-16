import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed quarantine completion records one witnessed handoff and preserves native evidence',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='return-quarantine-disposable-only';
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<4;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},
      {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    await app.ready();
    const call=(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant)=>app!.inject({
      method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      })},
    });
    const today=new Date().toISOString().slice(0,10),checkoutId='00000000-0000-4000-8000-000000000001',
      stockId='00000000-0000-4000-8000-000000000002',reference='00000000-0000-4000-8000-000000000003';
    const sellerResponse=await call('POST',scope,{kind:'consignor',title:'Synthetic seller',data:{reference:'SYNTH-CUSTODY-SELLER'}});
    assert.equal(sellerResponse.statusCode,201,sellerResponse.body);
    const seller=sellerResponse.json();
    await db.insert(moduleWorkflowItems).values({id:stockId,tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:stock_item',title:'Synthetic tagged return',status:'sold',data:{consignorId:seller.id,sku:'SYNTH-RET-TAG',
      askingPriceCents:2001,consignorShareBps:6050,saleCents:2001,saleDate:today,settledDate:null,settlementReference:null,
      checkoutReceiptId:checkoutId,checkoutTenderRef:'SYNTH-SALE'}});
    await db.insert(moduleWorkflowItems).values({id:checkoutId,tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:recorded_cart',title:'Synthetic outside tender',status:'recorded',data:{externalTaxCents:0,tenderReference:'SYNTH-SALE',
      itemCount:1,proceedsCents:2001,recordedTenderCents:2001,recordedOn:today,
      receiptLines:JSON.stringify([{id:stockId,sku:'SYNTH-RET-TAG',proceedsCents:2001}])}});
    const returned=await call('POST',scope,{kind:'checkout_line_return',title:'Synthetic outside return',data:{checkoutId,stockId,expectedVersion:1,
      originalReference:'SYNTH-SALE',refundReference:'SYNTH-RETURN',returnDate:today,refundedItemCents:2001,
      disposition:'quarantine',reason:'Verified synthetic evidence for full return.',reviewed:true}});
    assert.equal(returned.statusCode,201,returned.body);
    const original=returned.json(),path=scope+'/return-quarantine/'+original.id;
    const originalRows=async()=> (await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
      eq(moduleWorkflowItems.moduleSlug,'consignment')))).sort((a,b)=>a.id.localeCompare(b.id));
    const before=await originalRows();
    assert.equal((await call('GET',path,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',path,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    const command={returnVersion:original.version,stockVersion:2,handoffOn:today,reference,reviewed:true};
    assert.equal((await call('POST',path,command)).statusCode,409);
    assert.equal((await call('POST',path,{...command,stockVersion:3},reviewer)).statusCode,409);
    assert.equal((await call('POST',path,{...command,handoffOn:'2020-01-01'},reviewer)).statusCode,409);
    const pair=await Promise.all([call('POST',path,command,reviewer),call('POST',path,command,reviewer)]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,201],pair.map(r=>r.body).join(' '));
    const get=await call('GET',path);assert.equal(get.headers['cache-control'],'private, no-store');
    assert.equal(get.json().handoff.reference,reference);
    assert.equal(get.json().returnId,original.id);
    assert.equal(get.json().handoff.recordedByCurrentManager,false);
    assert.equal((await call('GET',path,undefined,reviewer)).json().handoff.recordedByCurrentManager,true);
    assert.equal((await call('POST',path,{...command,reference:'00000000-0000-4000-8000-000000000004'},reviewer)).statusCode,409);
    assert.equal((await call('PATCH',scope+'/'+get.json().handoff.id,{expectedVersion:1,title:'Rewrite'},reviewer)).statusCode,404);
    assert.deepEqual(await originalRows(),before);
  }finally{
    await app?.close();
    const ids=people.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0])await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));
    for(const u of people)await cleanupUser(u.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
