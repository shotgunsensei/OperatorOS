import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;const old=process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE,oldBatch=process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH;delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH;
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
    const storagePath=path+'/storage',placement={returnVersion:original.version,stockVersion:2,priorId:null,destination:'BACK/Q1',condition:'inspection_pending',movedOn:today,reference:'00000000-0000-4000-8000-000000000011',reviewed:true};
    delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE;
    assert.equal((await call('POST',storagePath,placement,reviewer)).statusCode,409);
    process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE='1';
    assert.equal((await call('POST',storagePath,placement,staff)).statusCode,403);
    assert.equal((await call('POST',storagePath,placement,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',storagePath,placement)).statusCode,409);
    assert.equal((await call('POST',storagePath,{...placement,stockVersion:3},reviewer)).statusCode,409);
    const first=await call('POST',storagePath,placement,reviewer);assert.equal(first.statusCode,201,first.body);
    const firstReceipt=first.json().storage.history[0];assert.equal(firstReceipt.destination,'BACK/Q1');
    assert.equal((await call('POST',storagePath,placement,reviewer)).statusCode,200);
    const move={...placement,priorId:firstReceipt.id,destination:'BACK/Q2',condition:'ready_for_consignor',reference:'00000000-0000-4000-8000-000000000012'};
    assert.equal((await call('POST',storagePath,{...move,priorId:null},reviewer)).statusCode,409);
    const second=await call('POST',storagePath,move,reviewer);assert.equal(second.statusCode,201,second.body);
    const secondReceipt=second.json().storage.history[1];assert.equal(secondReceipt.previousBin,'BACK/Q1');
    assert.equal((await call('POST',path,{returnVersion:original.version,stockVersion:2,handoffOn:today,reference,reviewed:true,storageId:firstReceipt.id},reviewer)).statusCode,409);
    delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE;
    assert.equal((await call('GET',path,undefined,reviewer)).json().storage.history.length,2);
    assert.equal((await call('POST',storagePath,move,reviewer)).statusCode,200);
    const command={returnVersion:original.version,stockVersion:2,handoffOn:today,reference,reviewed:true,storageId:secondReceipt.id,physicalTag:'SYNTH-RET-TAG',consignorReference:'SYNTH-CUSTODY-SELLER'};
    assert.equal((await call('POST',path,{...command,physicalTag:'WRONG-TAG'},reviewer)).statusCode,409);
    assert.equal((await call('POST',path,{...command,consignorReference:'WRONG-OWNER'},reviewer)).statusCode,409);
    assert.deepEqual((await call('GET',path,undefined,reviewer)).json().physicalBasis,{sku:command.physicalTag,consignorReference:command.consignorReference});
    assert.equal((await call('POST',path,command)).statusCode,409);
    assert.equal((await call('POST',path,{...command,stockVersion:3},reviewer)).statusCode,409);
    assert.equal((await call('POST',path,{...command,handoffOn:'2020-01-01'},reviewer)).statusCode,409);
    const pair=await Promise.all([call('POST',path,command,reviewer),call('POST',path,command,reviewer)]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,201],pair.map(r=>r.body).join(' '));
    const get=await call('GET',path);assert.equal(get.headers['cache-control'],'private, no-store');
    assert.equal(get.json().handoff.reference,reference);assert.equal(get.json().handoff.physicalTag,command.physicalTag);assert.equal(get.json().handoff.consignorReference,command.consignorReference);
    assert.equal(get.json().returnId,original.id);assert.equal(get.json().storage.canRecord,false);
    process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE='1';assert.equal((await call('POST',storagePath,{...move,priorId:secondReceipt.id,destination:'BACK/Q3',reference:'00000000-0000-4000-8000-000000000013'},reviewer)).statusCode,409);
    assert.equal(get.json().handoff.recordedByCurrentManager,false);
    assert.equal((await call('GET',path,undefined,reviewer)).json().handoff.recordedByCurrentManager,true);
    assert.equal((await call('POST',path,{...command,reference:'00000000-0000-4000-8000-000000000004'},reviewer)).statusCode,409);
    assert.equal((await call('PATCH',scope+'/'+get.json().handoff.id,{expectedVersion:1,title:'Rewrite'},reviewer)).statusCode,404);
    assert.deepEqual(await originalRows(),before);
    const group=[];
    for(const i of [1,2,3]){
      const stockId=randomUUID(),checkoutId=randomUUID(),sku='GROUP-RET-'+i,tender='GROUP-SALE-'+i;
      await db.insert(moduleWorkflowItems).values([{id:stockId,tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:stock_item',title:'Synthetic group returned item',status:'sold',data:{consignorId:seller.id,sku,askingPriceCents:1000,consignorShareBps:6000,saleCents:1000,saleDate:today,settledDate:null,settlementReference:null,checkoutReceiptId:checkoutId,checkoutTenderRef:tender}},{id:checkoutId,tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:recorded_cart',title:'Synthetic group tender',status:'recorded',data:{externalTaxCents:0,tenderReference:tender,itemCount:1,proceedsCents:1000,recordedTenderCents:1000,recordedOn:today,receiptLines:JSON.stringify([{id:stockId,sku,proceedsCents:1000}])}}]);
      const ret=await call('POST',scope,{kind:'checkout_line_return',title:'Synthetic group outside return',data:{checkoutId,stockId,expectedVersion:1,originalReference:tender,refundReference:'GROUP-REFUND-'+i,returnDate:today,refundedItemCents:1000,disposition:'quarantine',reason:'Verified original full return.',reviewed:true}});assert.equal(ret.statusCode,201,ret.body);const r=ret.json();
      const ready=await call('POST',scope+'/return-quarantine/'+r.id+'/storage',{returnVersion:r.version,stockVersion:2,priorId:null,destination:'BACK/Q3',condition:i===3?'inspection_pending':'ready_for_consignor',movedOn:today,reference:randomUUID(),reviewed:true},reviewer);assert.equal(ready.statusCode,201,ready.body);
      group.push({returnId:r.id,returnVersion:r.version,stockVersion:2,storageId:ready.json().storage.history[0].id,reference:randomUUID()});
    }
    const placementBatchPath=scope+'/return-quarantine-placement-batch',placementQuery={returnIds:group.slice(0,2).map(r=>r.returnId)},placementBefore=await originalRows();
    const preview=await call('POST',placementBatchPath+'/review',placementQuery,reviewer);assert.equal(preview.statusCode,200,preview.body);assert.equal(preview.json().writeEnabled,false);
    const moveGroup={destination:'BACK/Q4',movedOn:today,reviewed:true,selection:group.slice(0,2).map(r=>({returnId:r.returnId,returnVersion:r.returnVersion,stockVersion:r.stockVersion,priorId:r.storageId,condition:'ready_for_consignor',reference:randomUUID()}))};
    assert.equal((await call('POST',placementBatchPath,moveGroup,reviewer)).statusCode,409);process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH='1';
    assert.equal((await call('POST',placementBatchPath,moveGroup,owner)).statusCode,409);assert.equal((await call('POST',placementBatchPath,moveGroup,staff)).statusCode,403);
    assert.equal((await call('POST',placementBatchPath,{...moveGroup,selection:[moveGroup.selection[0],{...moveGroup.selection[1],priorId:randomUUID()}]},reviewer)).statusCode,409);
    assert.equal((await call('GET',scope+'/return-quarantine/'+group[0].returnId,undefined,reviewer)).json().storage.history.length,1);
    const moved=await call('POST',placementBatchPath,moveGroup,reviewer);assert.equal(moved.statusCode,201,moved.body);assert.equal(moved.json().records.length,2);
    delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH;const movedReplay=await call('POST',placementBatchPath,moveGroup,reviewer);assert.equal(movedReplay.statusCode,200,movedReplay.body);assert.deepEqual(movedReplay.json().records.map((r:any)=>r.placement),moved.json().records.map((r:any)=>r.placement));
    for(let i=0;i<2;i++)group[i].storageId=moved.json().records[i].placement.id;assert.deepEqual(await originalRows(),placementBefore);
    const batchPath=scope+'/return-quarantine-batch',returnedIds=group.map(r=>r.returnId),q={consignorId:seller.id,returnIds:returnedIds};
    const available=await call('POST',batchPath+'/ready',q,reviewer);assert.equal(available.statusCode,200);assert.deepEqual(available.json().readyIds,returnedIds.slice(0,2));assert.equal((await call('POST',batchPath+'/ready',q,staff)).statusCode,403);
    assert.equal((await call('POST',batchPath+'/review',q,reviewer)).statusCode,409);const exact=await call('POST',batchPath+'/review',{...q,returnIds:returnedIds.slice(0,2)},reviewer);assert.equal(exact.statusCode,200);
    const batch={consignorId:seller.id,handoffOn:today,selection:group.slice(0,2),reviewed:true},groupBefore=await originalRows();
    assert.equal((await call('POST',batchPath,batch,staff)).statusCode,403);assert.equal((await call('POST',batchPath,batch,owner)).statusCode,409);assert.equal((await call('POST',batchPath,{...batch,consignorId:randomUUID()},reviewer)).statusCode,409);
    assert.equal((await call('POST',batchPath,{...batch,selection:[batch.selection[0],{...batch.selection[1],storageId:randomUUID()}]},reviewer)).statusCode,409);
    assert.equal((await call('GET',scope+'/return-quarantine/'+group[0].returnId,undefined,reviewer)).json().handoff,null);
    delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE;assert.equal((await call('POST',batchPath,batch,reviewer)).statusCode,409);process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE='1';
    const grouped=await call('POST',batchPath,batch,reviewer);assert.equal(grouped.statusCode,201,grouped.body);assert.equal(grouped.json().records.length,2);
    delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE;const same=await call('POST',batchPath,batch,reviewer);assert.equal(same.statusCode,200);assert.deepEqual(same.json().records.map((r:any)=>r.handoff),grouped.json().records.map((r:any)=>r.handoff));
    assert.equal((await call('POST',batchPath,{...batch,selection:[...batch.selection].reverse()},reviewer)).statusCode,409);assert.deepEqual(await originalRows(),groupBefore);

  }finally{
    if(oldBatch===undefined)delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH;else process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH=oldBatch;
    if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE;else process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE=old;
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
