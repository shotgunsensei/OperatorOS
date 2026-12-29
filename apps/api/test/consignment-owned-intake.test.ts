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
    const consigned=await call('POST',201,'',stock('CONSIGNED-A'));
    const oldCatalog=process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION;delete process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION;
    const catalogPath='/received-catalog-correction',command={stockId:consigned.id,version:consigned.version,sku:'CONSIGNED-A',originalTitle:consigned.title,originalAskingCents:1500,title:'Corrected jacket',askingCents:1501,reference:'CORRECT-CAT-1',reason:'Verified original receiving transcription'},catalog={correction:command,reviewed:true};
    let corrected;try{await call('POST',409,catalogPath,catalog);process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION='1';await call('POST',403,catalogPath,catalog,clerk);await call('POST',409,catalogPath,catalog,other,other.currentTenantId);await call('POST',409,catalogPath,{...catalog,correction:{...command,version:2}});corrected=await call('POST',201,catalogPath,catalog);assert.equal(corrected.askingCents,1501);assert.equal(corrected.newVersion,2);const current=(await call('GET',200)).records.find((r:any)=>r.id===consigned.id);assert.equal(current.title,'Corrected jacket');assert.deepEqual(current.data,{...consigned.data,askingPriceCents:1501});delete process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION;assert.deepEqual(await call('GET',200,catalogPath+'/receipt?reference=CORRECT-CAT-1'),corrected);assert.deepEqual(await call('POST',200,catalogPath,catalog),corrected);await call('GET',404,catalogPath+'/receipt?reference=CORRECT-CAT-1',undefined,other,other.currentTenantId);process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION='1';const reverse={...command,version:2,originalTitle:command.title,originalAskingCents:1501,title:command.originalTitle,askingCents:1500,reference:'CORRECT-CAT-2'};await call('POST',201,catalogPath,{correction:reverse,reviewed:true});}finally{if(oldCatalog===undefined)delete process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION;else process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION=oldCatalog;}
    const actualMove=await call('POST',201,'',post('bin_transfer',{stockId:consigned.id,expectedVersion:3,expectedFrom:null,destination:'RECV/A1',sku:'CONSIGNED-A',reference:'MANUAL-RECV-1',reason:'Receiving condition: needs_review. Verified tag and receiving area.',reviewed:true}));
    const beforeFloor=(await call('GET',200)).records.find((r:any)=>r.id===consigned.id);
    assert.equal(beforeFloor.status,'received');assert.equal(beforeFloor.version,4);assert.equal(beforeFloor.data.binTransferId,actualMove.id);
    const floorPath='/manual-floor-release',release={requestId:randomUUID(),stockId:consigned.id,version:beforeFloor.version,sku:'CONSIGNED-A',title:beforeFloor.title,askingCents:1500,consignorId:party.id,movementId:actualMove.id,binCode:'RECV/A1',condition:'good',observation:'Reinspected original item and verified condition after resolving issue.',reviewed:true};
    await call('POST',400,floorPath,{...release,condition:'needs_review'});await call('POST',403,floorPath,release,clerk);await call('POST',409,floorPath,release,other,other.currentTenantId);
    await call('POST',409,floorPath,{...release,askingCents:1499});await call('POST',409,floorPath,{...release,movementId:randomUUID()});
    const manualReleased=await call('POST',201,floorPath,release);assert.equal(manualReleased.status,'on_floor');assert.equal(manualReleased.newVersion,5);
    assert.deepEqual(await call('POST',200,floorPath,release),manualReleased);assert.deepEqual(await call('GET',200,floorPath+'?requestId='+release.requestId),manualReleased);await call('GET',404,floorPath+'?requestId='+release.requestId,undefined,other,other.currentTenantId);
    const floor=(await call('GET',200)).records.find((r:any)=>r.id===consigned.id);assert.equal(floor.status,'on_floor');assert.equal(floor.version,5);assert.deepEqual(floor.data,beforeFloor.data);
    await call('POST',409,'',owned('COLLISION',[line('OWN-WOULD-BE-NEW'),line('CONSIGNED-A')]));
    assert.equal((await call('GET',200)).records.filter((r:{kind:string})=>r.kind.startsWith('owned_')).length,0);
    const created=await call('POST',201,'',owned('OWN-REF-1'));
    const receiptPath='/owned-intake-receipt/'+created.id+'?version=1',document=await call('GET',200,receiptPath);
    assert.equal(document.receiptId,created.id);assert.equal(document.reference,'OWN-REF-1');assert.equal(document.itemCount,2);assert.deepEqual(document.items.map(({id,...line}:any)=>line),[line('OWN-A'),line('OWN-B')]);
    await call('GET',403,receiptPath,undefined,clerk);await call('GET',404,receiptPath,undefined,other,other.currentTenantId);await call('GET',400,receiptPath.replace('version=1','version=2'));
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
    const mixed={format:'thermal',reviewed:true,selection:[{...tag(floor),ownership:'consigned',askingCents:1500},{...firstTag,ownership:'shop_owned'}]};
    const mixedTags=await call('POST',200,'/mixed-tag-print-batch',mixed);assert.equal(mixedTags.lines.length,2);assert.equal(mixedTags.lines[0].askingCents,1500);assert.equal(mixedTags.lines[0].ownership,'consigned');assert.deepEqual(mixedTags.lines[1],custodyTag);
    await call('POST',403,'/mixed-tag-print-batch',mixed,clerk);await call('POST',409,'/mixed-tag-print-batch',mixed,other,other.currentTenantId);await call('POST',400,'/mixed-tag-print-batch',{...mixed,selection:[mixed.selection[0],{...mixed.selection[1],askingCents:2000}]});await call('POST',409,'/mixed-tag-print-batch',{...mixed,selection:[{...mixed.selection[0],askingCents:1499},mixed.selection[1]]});
    const duplicate=await db.insert(moduleWorkflowItems).values({id:randomUUID(),tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:stock_item',status:'on_floor',
      title:'Synthetic ambiguous consignment',data:{...stock('OWN-A').data,sku:' own-a '}}).returning();
    await call('POST',409,tagPath,firstTag);await call('POST',409,'/tag-reprint',{id:duplicate[0].id,version:1,sku:' own-a '});await call('POST',409,'/mixed-tag-print-batch',mixed);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,duplicate[0].id));
    const [originalAcquisition]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,created.id));
    await db.update(moduleWorkflowItems).set({data:{...originalAcquisition.data,receiptRows:'[]'}}).where(eq(moduleWorkflowItems.id,created.id));
    await call('GET',409,receiptPath);await call('POST',409,tagPath,firstTag);await db.update(moduleWorkflowItems).set({data:originalAcquisition.data}).where(eq(moduleWorkflowItems.id,created.id));

    const movement=(reference:string,action:string,version:number,status:string,bin:string,condition:string,destination:string,nextCondition:string)=>post('owned_stock_movement',{stockId:first.id,intakeId:created.id,expectedVersion:version,expectedStatus:status,expectedBin:bin,expectedCondition:condition,action,destination,condition:nextCondition,reference,reason:'Physically verified synthetic stock action',verified:true});
    const move=movement('MOVE-OWN-1','move',1,'received','RECV/A1','good','SHOP/B2','good');
    await call('POST',403,'',move,clerk);await call('POST',404,'',move,other,other.currentTenantId);
    const moved=await call('POST',201,'',move);assert.equal(moved.data.newVersion,2);assert.equal(moved.data.newStatus,'received');
    await call('POST',409,tagPath,firstTag);assert.equal((await call('POST',200,tagPath,tag(first,2))).bin,'SHOP/B2');
    await call('POST',409,'',movement('STALE','move',1,'received','RECV/A1','good','SHOP/B3','good'));
    const quarantined=await call('POST',201,'',movement('DAMAGE-OWN','quarantine',2,'received','SHOP/B2','good','HOLD/Q1','needs_review'));assert.equal(quarantined.data.newStatus,'quarantined');await call('POST',409,tagPath,tag(first,3));
    const released=await call('POST',201,'',movement('RELEASE-OWN','release',3,'quarantined','HOLD/Q1','needs_review','SHOP/B4','fair'));assert.equal(released.data.newStatus,'received');assert.equal((await call('POST',200,tagPath,tag(first,4))).condition,'fair');
    const retired=await call('POST',201,'',movement('RETIRE-OWN','retire',4,'received','SHOP/B4','fair','SHOP/B4','fair'));assert.equal(retired.data.newStatus,'retired');await call('POST',409,tagPath,tag(first,5));
    const custodyPath='/owned-custody-document/'+first.id+'?version=5';
    const custody=await call('GET',200,custodyPath);assert.equal(custody.status,'retired');assert.deepEqual(custody.history.map((h:any)=>h.id),[moved.id,quarantined.id,released.id,retired.id]);assert.equal(custody.originalBin,'RECV/A1');assert.equal(custody.bin,'SHOP/B4');
    await call('GET',409,custodyPath.replace('version=5','version=4'));await call('GET',403,custodyPath,undefined,clerk);await call('GET',404,custodyPath,undefined,other,other.currentTenantId);
    const [older]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,moved.id));
    await db.update(moduleWorkflowItems).set({data:{...older.data,destination:'SHOP/WRONG'}}).where(eq(moduleWorkflowItems.id,moved.id));await call('GET',409,custodyPath);
    await db.update(moduleWorkflowItems).set({data:older.data}).where(eq(moduleWorkflowItems.id,moved.id));assert.deepEqual(await call('GET',200,custodyPath),custody);
    delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;assert.deepEqual(await call('GET',200,custodyPath),custody);process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE='1';
    // Historical acquisition remains exact even after real custody changes;
    // disabling new writes does not erase original ownership evidence.
    delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;assert.deepEqual(await call('GET',200,receiptPath),document);process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE='1';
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
    process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE='1';
    const batchAcquisition=await call('POST',201,'',owned('OWN-BATCH-ACQ',[line('BATCH-A'),line('BATCH-B'),line('BATCH-C')]));
    const batchItems=(await call('GET',200)).records.filter((r:any)=>r.kind==='owned_stock_item'&&r.data.ownedIntakeId===batchAcquisition.id);
    const batch={reference:'OWN-BULK-MOVE',action:'move',destination:'SHOP/BULK',reason:'Physically reviewed synthetic group',verified:true,selection:batchItems.map((r:any)=>({stockId:r.id,intakeId:batchAcquisition.id,expectedVersion:r.version,expectedStatus:r.status,expectedBin:r.data.binCode,expectedCondition:r.data.condition}))};
    await call('POST',403,'/owned-movement-batch',batch,clerk);await call('POST',409,'/owned-movement-batch',batch,other,other.currentTenantId);
    await call('POST',409,'/owned-movement-batch',{...batch,selection:[batch.selection[0],{...batch.selection[1],expectedVersion:9},batch.selection[2]]});
    const noMove=(await call('GET',200)).records.filter((r:any)=>r.kind==='owned_stock_item'&&r.data.ownedIntakeId===batchAcquisition.id);assert.ok(noMove.every((r:any)=>r.version===1&&r.data.binCode==='RECV/A1'));
    const custodyBatch=(rows:any[])=>({intakeId:batchAcquisition.id,selection:rows.map(r=>tag(r)),reviewed:true});
    const initialLabels=await call('POST',200,'/owned-tag-print-batch',custodyBatch(batchItems));assert.equal(initialLabels.lines.length,3);assert.ok(initialLabels.lines.every((line:any)=>line.ownership==='shop_owned'&&line.checkoutAllowed===false&&!Object.hasOwn(line,'askingCents')&&!Object.hasOwn(line,'acquisitionCostCents')));
    await call('POST',403,'/owned-tag-print-batch',custodyBatch(batchItems),clerk);await call('POST',409,'/owned-tag-print-batch',custodyBatch(batchItems),other,other.currentTenantId);
    await call('POST',409,'/owned-tag-print-batch',{...custodyBatch(batchItems),intakeId:created.id});
    const group=await call('POST',201,'/owned-movement-batch',batch);assert.equal(group.records.length,3);
    const groupItems=(await call('GET',200)).records.filter((r:any)=>r.kind==='owned_stock_item'&&r.data.ownedIntakeId===batchAcquisition.id);assert.ok(groupItems.every((r:any)=>r.version===2&&r.data.binCode==='SHOP/BULK'&&r.data.intakeBinCode==='RECV/A1'&&r.data.acquisitionCostCents===400&&r.data.askingPriceCents===2000));
    await call('POST',409,'/owned-tag-print-batch',custodyBatch(batchItems));assert.ok((await call('POST',200,'/owned-tag-print-batch',custodyBatch(groupItems))).lines.every((r:any)=>r.bin==='SHOP/BULK'));
    delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;
    assert.deepEqual((await call('POST',200,'/owned-movement-batch',batch)).records,group.records);
    await call('POST',409,'/owned-movement-batch',{...batch,selection:batch.selection.slice(0,2)});
    const quarantineBatch={...batch,reference:'OWN-BULK-HOLD',action:'quarantine',destination:'HOLD/BULK',selection:groupItems.map((r:any)=>({stockId:r.id,intakeId:batchAcquisition.id,expectedVersion:r.version,expectedStatus:r.status,expectedBin:r.data.binCode,expectedCondition:r.data.condition}))};
    await call('POST',409,'/owned-movement-batch',quarantineBatch);process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE='1';
    const groupHold=await call('POST',201,'/owned-movement-batch',quarantineBatch);assert.ok(groupHold.records.every((r:any)=>r.newStatus==='quarantined'&&r.condition==='needs_review'));await call('POST',409,'/owned-tag-print-batch',custodyBatch(groupItems.map((r:any)=>({...r,version:r.version+1}))));
    const countPath='/owned-bin-count',located=await call('GET',200,countPath+'?bin=HOLD%2FBULK&stage=quarantined');assert.equal(located.lines.length,3);
    const observations=located.lines.map((l:any,i:number)=>({id:l.id,version:l.version,sku:l.sku,outcome:i===0?'seen':i===1?'missing':'misplaced',observedBin:i===0?'HOLD/BULK':i===1?null:'HOLD/OTHER'}));
    const count={requestId:randomUUID(),bin:located.bin,stage:located.stage,digest:located.digest,observations,reason:'Verified actual complete physical owned quarantine cohort.',correctMisplaced:true,reviewed:true};
    await call('POST',403,countPath,count,clerk);await call('POST',409,countPath,count,other,other.currentTenantId);await call('POST',409,countPath,{...count,observations:observations.slice(0,2)});
    const counted=await call('POST',201,countPath,count);assert.equal(counted.missingCount,1);assert.equal(counted.correctedCount,1);assert.deepEqual(await call('POST',200,countPath,count),counted);assert.deepEqual(await call('GET',200,countPath+'?requestId='+count.requestId),counted);
    const currentOwned=(await call('GET',200)).records.filter((r:any)=>observations.some((o:any)=>o.id===r.id));assert.equal(currentOwned.length,3);
    for(const row of currentOwned){const o=observations.find((o:any)=>o.id===row.id);assert.equal(row.status,'quarantined');assert.equal(row.data.condition,'needs_review');assert.equal(row.data.binCode,o.outcome==='misplaced'?'HOLD/OTHER':'HOLD/BULK');assert.equal(row.version,o.version+(o.outcome==='misplaced'?1:0));assert.equal(row.data.acquisitionCostCents,400);}
    const missingPath='/owned-count-missing',missingRow=(await call('GET',200,missingPath)).rows.find((r:any)=>r.countId===count.requestId);assert.equal(missingRow.eligible,true);assert.equal(missingRow.originalBin,'HOLD/BULK');
    const find={requestId:randomUUID(),countId:count.requestId,stockId:missingRow.stockId,version:missingRow.version,sku:missingRow.sku,foundBin:'HOLD/FOUND',observation:'Physically found and matched exact original missing custody tag.',reviewed:true};
    await call('POST',403,missingPath,find,clerk);await call('POST',409,missingPath,find,other,other.currentTenantId);await call('POST',409,missingPath,{...find,sku:'UNRELATED'});
    const found=await call('POST',201,missingPath,find);assert.ok(found.movementId);assert.equal(found.newVersion,find.version+1);assert.deepEqual(await call('POST',200,missingPath,find),found);assert.deepEqual(await call('GET',200,missingPath+'?requestId='+find.requestId),found);await call('POST',409,missingPath,{...find,requestId:randomUUID()});
    assert.equal((await call('GET',200,missingPath)).rows.some((r:any)=>r.countId===count.requestId&&r.stockId===find.stockId),false);
    assert.deepEqual(await call('GET',200,countPath+'?requestId='+count.requestId),counted);
    const foundStock=(await call('GET',200)).records.find((r:any)=>r.id===find.stockId);assert.equal(foundStock.status,'quarantined');assert.equal(foundStock.data.condition,'needs_review');assert.equal(foundStock.data.binCode,'HOLD/FOUND');assert.equal(foundStock.data.acquisitionCostCents,400);
    const manualLines=[];for(const [i,tag] of ['MANUAL-BATCH-A','MANUAL-BATCH-B'].entries()){
      const received=await call('POST',201,'',stock(tag)),move=await call('POST',201,'',post('bin_transfer',{stockId:received.id,expectedVersion:received.version,expectedFrom:null,destination:'RECV/BATCH',sku:tag,reference:'MANUAL-BATCH-RECV-'+i,reason:'Physically received item and verified named bin.',reviewed:true}));
      const current=(await call('GET',200)).records.find((r:any)=>r.id===received.id);manualLines.push({requestId:randomUUID(),stockId:current.id,version:current.version,sku:tag,title:current.title,askingCents:1500,consignorId:party.id,movementId:move.id,binCode:'RECV/BATCH',condition:'good',observation:'Observed original physical item tag and current acceptable condition.',reviewed:true});
    }
    const manualBatch={requestId:randomUUID(),lines:manualLines,reviewed:true},manualBatchPath=floorPath+'/batch';
    await call('POST',403,manualBatchPath,manualBatch,clerk);await call('POST',409,manualBatchPath,manualBatch,other,other.currentTenantId);
    await call('POST',409,manualBatchPath,{...manualBatch,lines:[manualLines[0],{...manualLines[1],askingCents:1501}]});
    const priorManual=(await call('GET',200)).records.filter((r:any)=>manualLines.some(l=>l.stockId===r.id));assert.ok(priorManual.every((r:any)=>r.status==='received'));
    const manualDone=await call('POST',201,manualBatchPath,manualBatch);assert.equal(manualDone.lines.length,2);assert.deepEqual(await call('POST',200,manualBatchPath,manualBatch),manualDone);assert.deepEqual(await call('GET',200,manualBatchPath+'?requestId='+manualBatch.requestId),manualDone);
    await call('GET',404,manualBatchPath+'?requestId='+manualBatch.requestId,undefined,other,other.currentTenantId);
    const afterManual=(await call('GET',200)).records.filter((r:any)=>manualLines.some(l=>l.stockId===r.id));for(const r of afterManual){const old=priorManual.find((p:any)=>p.id===r.id);assert.equal(r.status,'on_floor');assert.equal(r.version,old.version+1);assert.deepEqual(r.data,old.data);}
    assert.equal((await call('GET',200)).records.some((r:any)=>['recorded_cart','recorded_batch_payout','period_statement'].includes(r.kind)),false);

  }finally{
    if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE;else process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE=old;
    await app?.close();for(const p of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,p.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,p.currentTenantId));await cleanupUser(p.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();
  }
});
