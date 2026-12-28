import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {eq} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const path='/v1/modules/consignment/industry-operations';
test('signed manager records exact shop-owned acquisition without consignor liability and defends cross-lane SKUs',async()=>{
  await ensureSchemaReady();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  const old=process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;
  try{
    for(let i=0;i<3;i++)people.push(await createTestUser());
    const [owner,clerk,other]=people,tenant=owner.currentTenantId;moduleId=(await createTestModule('consignment')).id;
    await db.insert(tenantModules).values([owner,other].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const call=async(method:'GET'|'POST'|'PATCH',expected:number,suffix='',payload?:object,user=owner,scope=tenant)=>{const r=await app!.inject({method,url:path+suffix,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r.json();};
    const post=(kind:string,data:object)=>({kind,title:'Synthetic '+kind,data});
    const today=new Date().toISOString().slice(0,10),line=(sku:string)=>({title:'Synthetic owned '+sku,sku,condition:'good',binCode:'RECV/A1',askingCents:2000,acquisitionCostCents:400});
    const owned=(reference:string,rows=[line('OWN-A'),line('OWN-B')])=>post('owned_intake',{reference,acquiredOn:today,ownershipBasis:'purchased',rows:JSON.stringify(rows),verified:true});
    delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;
    assert.equal((await call('GET',200)).capabilities.consignmentOwnedIntake,false);
    await call('POST',409,'',owned('OWN-REF-1'));
    process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE='1';
    await call('POST',403,'',owned('OWN-REF-1'),clerk);await call('POST',404,'',owned('OWN-REF-1'),other,tenant);
    const party=await call('POST',201,'',post('consignor',{reference:'SYN-CONSIGNOR'}));
    const stock=(sku:string)=>post('stock_item',{consignorId:party.id,sku,askingPriceCents:1500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
    await call('POST',201,'',stock('CONSIGNED-A'));
    await call('POST',409,'',owned('COLLISION',[line('OWN-WOULD-BE-NEW'),line('CONSIGNED-A')]));
    assert.equal((await call('GET',200)).records.filter((r:{kind:string})=>r.kind.startsWith('owned_')).length,0);
    const created=await call('POST',201,'',owned('OWN-REF-1'));
    const list=await call('GET',200);assert.equal(list.capabilities.consignmentOwnedIntake,true);
    const items=list.records.filter((r:{kind:string})=>r.kind==='owned_stock_item');assert.equal(items.length,2);
    for(const r of items){assert.equal(r.status,'received');assert.equal(r.data.ownership,'shop_owned');assert.equal(r.data.ownedIntakeId,created.id);assert.equal(r.data.binCode,'RECV/A1');assert.equal(r.data.consignorId,undefined);assert.equal(r.data.consignorShareBps,undefined);}
    await call('POST',409,'',stock('own-a'));
    await call('POST',409,'',post('batch_intake',{consignorId:party.id,reference:'SYN-BATCH',consignorShareBps:6000,rowsA:JSON.stringify([{title:'Clash',sku:'OWN-B',askingCents:100,condition:'good',category:'General'}]),rowsB:'[]',verified:true}));
    await call('PATCH',409,'/'+items[0].id,{expectedVersion:items[0].version,title:'Rewrite'});
    await call('POST',400,'',post('owned_stock_item',{sku:'BYPASS'}));
    assert.equal((await call('GET',200,'',undefined,clerk)).records.some((r:{kind:string})=>r.kind.startsWith('owned_')),false);
    const first=items.find((r:{data:{sku:string}})=>r.data.sku==='OWN-A');
    const tag=(r:{id:string;version:number;data:{sku:string}},version=r.version)=>({id:r.id,version,sku:r.data.sku});
    const firstTag=tag(first),tagPath='/owned-tag-reprint';
    const custodyTag=await call('POST',200,tagPath,firstTag);
    assert.deepEqual(custodyTag,{id:first.id,version:1,sku:'OWN-A',title:first.title,ownership:'shop_owned',bin:'RECV/A1',condition:'good',checkoutAllowed:false});
    await call('POST',403,tagPath,firstTag,clerk);await call('POST',409,tagPath,firstTag,other,other.currentTenantId);
    await call('POST',409,'/tag-reprint',firstTag);await call('POST',409,tagPath,tag(first,2));
    const duplicate=await db.insert(moduleWorkflowItems).values({id:randomUUID(),tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:stock_item',status:'on_floor',
      title:'Synthetic ambiguous consignment',data:{...stock('OWN-A').data,sku:' own-a '}}).returning();
    await call('POST',409,tagPath,firstTag);await call('POST',409,'/tag-reprint',{id:duplicate[0].id,version:1,sku:' own-a '});
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,duplicate[0].id));
    const [originalAcquisition]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,created.id));
    await db.update(moduleWorkflowItems).set({data:{...originalAcquisition.data,receiptRows:'[]'}}).where(eq(moduleWorkflowItems.id,created.id));
    await call('POST',409,tagPath,firstTag);await db.update(moduleWorkflowItems).set({data:originalAcquisition.data}).where(eq(moduleWorkflowItems.id,created.id));

    const movement=(reference:string,action:string,version:number,status:string,bin:string,condition:string,destination:string,nextCondition:string)=>post('owned_stock_movement',{stockId:first.id,intakeId:created.id,expectedVersion:version,expectedStatus:status,expectedBin:bin,expectedCondition:condition,action,destination,condition:nextCondition,reference,reason:'Physically verified synthetic stock action',verified:true});
    const move=movement('MOVE-OWN-1','move',1,'received','RECV/A1','good','SHOP/B2','good');
    await call('POST',403,'',move,clerk);await call('POST',404,'',move,other,other.currentTenantId);
    const moved=await call('POST',201,'',move);assert.equal(moved.data.newVersion,2);assert.equal(moved.data.newStatus,'received');
    await call('POST',409,tagPath,firstTag);assert.equal((await call('POST',200,tagPath,tag(first,2))).bin,'SHOP/B2');
    await call('POST',409,'',movement('STALE','move',1,'received','RECV/A1','good','SHOP/B3','good'));
    const quarantined=await call('POST',201,'',movement('DAMAGE-OWN','quarantine',2,'received','SHOP/B2','good','HOLD/Q1','needs_review'));assert.equal(quarantined.data.newStatus,'quarantined');await call('POST',409,tagPath,tag(first,3));
    const released=await call('POST',201,'',movement('RELEASE-OWN','release',3,'quarantined','HOLD/Q1','needs_review','SHOP/B4','fair'));assert.equal(released.data.newStatus,'received');assert.equal((await call('POST',200,tagPath,tag(first,4))).condition,'fair');
    const retired=await call('POST',201,'',movement('RETIRE-OWN','retire',4,'received','SHOP/B4','fair','SHOP/B4','fair'));assert.equal(retired.data.newStatus,'retired');await call('POST',409,tagPath,tag(first,5));
    await call('PATCH',409,'/'+moved.id,{expectedVersion:1,title:'Rewrite'});
    const final=(await call('GET',200)).records.find((r:{id:string})=>r.id===first.id);assert.equal(final.status,'retired');assert.equal(final.data.intakeBinCode,'RECV/A1');assert.equal(final.data.intakeCondition,'good');assert.equal(final.data.acquisitionCostCents,400);assert.equal(final.data.askingPriceCents,2000);
    await call('POST',409,'',movement('RETIRED-MOVE','move',5,'received','SHOP/B4','fair','SHOP/B5','fair'));
    delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;
    const retained=items.find((r:{data:{sku:string}})=>r.data.sku==='OWN-B');assert.equal((await call('POST',200,tagPath,tag(retained))).checkoutAllowed,false);
    const originalMove=await call('POST',200,'',move);assert.equal(originalMove.id,moved.id);
    const replay=await call('POST',200,'',owned('OWN-REF-1'));assert.equal(replay.id,created.id);
    await call('POST',409,'',owned('OWN-REF-1',[line('OWN-C')]));
    const after=await call('GET',200);assert.equal(after.records.filter((r:{kind:string})=>r.kind==='owned_stock_item').length,2);assert.equal(after.records.filter((r:{kind:string})=>r.kind==='stock_item').length,1);
    assert.equal(after.records.some((r:{kind:string})=>r.kind==='period_statement'||r.kind==='recorded_cart'||r.kind==='recorded_batch_payout'),false);
  }finally{
    if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;else process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE=old;
    await app?.close();for(const p of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,p.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,p.currentTenantId));await cleanupUser(p.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();
  }
});
