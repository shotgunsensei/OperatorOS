import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const slugs=['consignment','hoa-property-management'] as const;
const root='/v1/modules/';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;
type Payload=Record<string,unknown>;
type IndustryRow={id:string;status:string;version:number;data:Record<string,unknown>};

test('consignment and property workflows persist, reject tenant crossover and preserve the legacy lane', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'industry-consignment-property-disposable-test-only';
  const actors:FixtureUser[]=[];
  const addedModules:string[]=[];
  const tenantIds:string[]=[];
  let app:FastifyInstance|undefined;
  try {
    const staff=await createTestUser();
    actors.push(staff);tenantIds.push(staff.currentTenantId);
    const outsider=await createTestUser();
    actors.push(outsider);tenantIds.push(outsider.currentTenantId);
    const viewer=await createTestUser();
    actors.push(viewer);tenantIds.push(viewer.currentTenantId);
    const coworker=await createTestUser();
    actors.push(coworker);tenantIds.push(coworker.currentTenantId);
    const independentReviewer=await createTestUser();
    actors.push(independentReviewer);tenantIds.push(independentReviewer.currentTenantId);
    await db.insert(tenantUsers).values([viewer,coworker,independentReviewer].map(user=>({tenantId:staff.currentTenantId,userId:user.id,role:'member' as const})));
    for (const slug of slugs) {
      // The release gate intentionally leaves the native catalog off.
      // Exercise explicitly granted access without activating the real catalog.
      const module=await createTestModule(slug);
      addedModules.push(module.id);
      await db.insert(tenantModules).values([staff,outsider].map(user=>({
        tenantId:user.currentTenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true,
      })));
      await db.insert(tenantUserModuleAccess).values({
        tenantId:staff.currentTenantId,userId:viewer.id,moduleId:module.id,accessLevel:'viewer',
      });
      await db.insert(tenantUserModuleAccess).values({
        tenantId:staff.currentTenantId,userId:coworker.id,moduleId:module.id,accessLevel:'user',
      });
      if(slug==='consignment')await db.insert(tenantUserModuleAccess).values({
        tenantId:staff.currentTenantId,userId:independentReviewer.id,moduleId:module.id,accessLevel:'manager',
      });
    }
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const instance=app;
    const call=(
      method:'GET'|'POST'|'PATCH',url:string,payload?:Payload,user=staff,tenantId=user.currentTenantId,
    ) => instance.inject({method,url,payload,headers:{
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    }});
    const checked=async(method:'GET'|'POST'|'PATCH',url:string,payload?:Payload) => {
      const res=await call(method,url,payload);
      assert.equal(res.statusCode,method==='POST'?201:200,res.body);
      return res.json();
    };
    const stage=async(url:string,record:IndustryRow,status:string,data?:Payload):Promise<IndustryRow> =>
      checked('PATCH',url+'/'+record.id,{expectedVersion:record.version,status,...(data?{data}:{})});

    const inventory=root+'consignment/industry-operations';
    const consignmentLegacy=root+'consignment/work-items';
    const legacy=await checked('POST',consignmentLegacy,{title:'Prior intake item',data:{consignorReference:'LEGACY-S1',askingPriceCents:1100}});
    const consignor=await checked('POST',inventory,{kind:'consignor',title:'Ada Shop',data:{reference:'AD-002'}});
    const stockData={consignorId:consignor.id,sku:'ST-14',askingPriceCents:9500,consignorShareBps:6_025,saleCents:null,saleDate:null,settledDate:null,settlementReference:null};
    const foreignStock=await call('POST',inventory,{kind:'stock_item',title:'Foreign stock',data:stockData},outsider);
    assert.equal(foreignStock.statusCode,404,foreignStock.body);
    const saved=await checked('POST',inventory,{kind:'stock_item',title:'Reading lamp',data:stockData});
    const onFloor=await stage(inventory,saved,'on_floor');
    const reprintPath=inventory+'/tag-reprint';
    const requestTag={id:onFloor.id,version:onFloor.version,sku:onFloor.data.sku};
    const denialAnonymous=await instance.inject({method:'POST',url:reprintPath,payload:requestTag});
    assert.equal(denialAnonymous.statusCode,401);
    const viewerReprint=await call('POST',reprintPath,requestTag,viewer,staff.currentTenantId);
    assert.equal(viewerReprint.statusCode,403);
    assert.equal((await call('POST',reprintPath,requestTag,outsider)).statusCode,409);
    assert.equal((await call('POST',reprintPath,requestTag,outsider,staff.currentTenantId)).statusCode,404);
    for(const wrong of [{version:saved.version},{sku:'ST-140'},{id:consignor.id}]){
      assert.equal((await call('POST',reprintPath,{...requestTag,...wrong})).statusCode,409);
    }
    const printed=await call('POST',reprintPath,requestTag,coworker,staff.currentTenantId);
    assert.equal(printed.statusCode,200,printed.body);
    assert.equal(printed.headers['cache-control'],'no-store');
    assert.deepEqual(printed.json(),{id:onFloor.id,version:onFloor.version,sku:'ST-14',title:'Reading lamp',askingCents:9500});
    const unchanged=(await checked('GET',inventory)).records.find((item:IndustryRow)=>item.id===onFloor.id);
    assert.deepEqual(unchanged,onFloor);
    const rejected=await call('PATCH',inventory+'/'+saved.id,{expectedVersion:onFloor.version,status:'sold'});
    assert.equal(rejected.statusCode,409,rejected.body);
    const sold=await stage(inventory,onFloor,'sold',{saleDate:'2026-12-04',saleCents:9041});
    assert.equal((await call('POST',reprintPath,{...requestTag,version:sold.version})).statusCode,409);
    const paid=await stage(inventory,sold,'settled',{settledDate:'2026-12-05',settlementReference:'EXTERNAL-33'});
    assert.equal(paid.data.saleCents,9041);
    const list=await checked('GET',inventory);
    assert.deepEqual(list.records.find((record:IndustryRow)=>record.id===paid.id),paid);
    assert(!list.records.some((record:IndustryRow)=>record.id===legacy.id));
    const legacyOnly=await checked('GET',consignmentLegacy);
    assert.deepEqual(legacyOnly.items.map((record:IndustryRow)=>record.id),[legacy.id]);
    const foreignRead=await call('GET',inventory,undefined,outsider);
    assert.equal(foreignRead.statusCode,200,foreignRead.body);
    assert.equal(foreignRead.json().records.length,0);
    const viewerWrite=await call('POST',inventory,{kind:'consignor',title:'Do not save',data:{reference:'VIEWER'}},viewer,staff.currentTenantId);
    assert.equal(viewerWrite.statusCode,403,viewerWrite.body);

    const createCycleItem=async(title:string,sku:string):Promise<IndustryRow>=>{
      const intake=await checked('POST',inventory,{kind:'stock_item',title,data:{...stockData,sku}});
      return stage(inventory,intake,'on_floor');
    };
    const observed=await createCycleItem('Count observed fixture','COUNT-FOUND');
    const missing=await createCycleItem('Count missing fixture','COUNT-ABSENT');
    const floorLabelPath=inventory+'/tag-print-batch';
    const labelRef=(r:IndustryRow)=>({id:r.id,version:r.version,sku:r.data.sku});
    const selectedLabels={selection:[labelRef(missing),labelRef(observed)],reviewed:true};
    assert.equal((await call('POST',floorLabelPath,selectedLabels,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',floorLabelPath,selectedLabels,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',floorLabelPath,selectedLabels,outsider)).statusCode,409);
    assert.equal((await call('POST',floorLabelPath,{...selectedLabels,reviewed:false})).statusCode,400);
    assert.equal((await call('POST',floorLabelPath,{...selectedLabels,selection:[labelRef(missing),labelRef(missing)]})).statusCode,400);
    for(const wrong of [{id:saved.id},{version:observed.version+1},{sku:'COUNT-FOUND-CHANGED'}]){
      const result=await call('POST',floorLabelPath,{...selectedLabels,selection:[labelRef(missing),{...labelRef(observed),...wrong}]});
      assert.equal(result.statusCode,409,result.body);
      assert.equal(result.json().lines,undefined);
    }
    const preparedLabels=await call('POST',floorLabelPath,selectedLabels);
    assert.equal(preparedLabels.statusCode,200,preparedLabels.body);
    assert.equal(preparedLabels.headers['cache-control'],'no-store');
    assert.deepEqual(preparedLabels.json().lines,[missing,observed].map((item,index)=>({
      id:item.id,version:item.version,sku:item.data.sku,title:['Count missing fixture','Count observed fixture'][index],
      askingCents:item.data.askingPriceCents,
    })));
    const pricedLabels={...selectedLabels,selection:[missing,observed].map(item=>({...labelRef(item),askingCents:item.data.askingPriceCents}))};
    const exactPriced=await call('POST',floorLabelPath,pricedLabels);
    assert.equal(exactPriced.statusCode,200,exactPriced.body);
    assert.deepEqual(exactPriced.json().lines,preparedLabels.json().lines);
    const priceDisagrees=await call('POST',floorLabelPath,{...pricedLabels,selection:[pricedLabels.selection[0],
      {...pricedLabels.selection[1],askingCents:Number(observed.data.askingPriceCents)-1}]});
    assert.equal(priceDisagrees.statusCode,409);
    assert.equal(priceDisagrees.json().lines,undefined);
    const afterPrint=(await checked('GET',inventory)).records as IndustryRow[];
    for(const item of [observed,missing])assert.deepEqual(afterPrint.find(r=>r.id===item.id),item);

    const observedLine=[observed.id,observed.version,'seen'],missingLine=[missing.id,missing.version,'missing'];
    const cycleBody=(reference:string,lines:unknown[],discrepancy='')=>({
      kind:'cycle_count',title:'Count review fixture',
      data:{reference,discrepancy,selection:JSON.stringify(lines),reviewed:true},
    });
    const count=cycleBody('COUNT-FIX-001',[missingLine,observedLine],'Check fitting-room shelf; opened correction work.');
    assert.equal((await call('POST',inventory,count,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,count,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,cycleBody('COUNT-VERSION-STALE',[
      [observed.id,observed.version-1,'seen'],
    ]))).statusCode,409);
    const heldCountItem=await createCycleItem('Count held fixture','COUNT-HELD');
    const reservedDuringCount=await stage(inventory,heldCountItem,'held');
    assert.equal((await call('POST',inventory,cycleBody('COUNT-STAGE-HELD',[
      [reservedDuringCount.id,reservedDuringCount.version,'seen'],
    ]))).statusCode,409);
    await createCycleItem('Count duplicate label fixture A','COUNT-DUPE');
    const reprintTwin=(await checked('GET',inventory)).records.find((item:IndustryRow)=>item.data.sku==='COUNT-DUPE');
    const ambiguous=await createCycleItem('Count duplicate label fixture B','count-dupe');
    assert.equal((await call('POST',floorLabelPath,{selection:[labelRef(observed),labelRef(ambiguous)],reviewed:true})).statusCode,409);

    assert.equal((await call('POST',reprintPath,{id:reprintTwin.id,version:reprintTwin.version,sku:'COUNT-DUPE'})).statusCode,409);
    assert.equal((await call('POST',inventory,cycleBody('COUNT-AMBIGUOUS',[
      [ambiguous.id,ambiguous.version,'seen'],
    ]))).statusCode,409);
    const seals=await Promise.all([call('POST',inventory,count),call('POST',inventory,{
      ...count,data:{...count.data,reference:'count-fix-001',selection:JSON.stringify([observedLine,missingLine])},
    })]);
    assert.deepEqual(seals.map(res=>res.statusCode).sort(),[200,201],seals.map(res=>res.body).join(' '));
    const countSaved=seals[0].json();
    assert.equal(seals[1].json().id,countSaved.id);
    assert.equal(countSaved.data.expectedCount,2);
    assert.equal(countSaved.data.seenCount,1);
    assert.equal(countSaved.data.missingCount,1);
    assert.deepEqual(JSON.parse(countSaved.data.lines).map((line:{sku:string;observation:string})=>[line.sku,line.observation]).sort(),
      [['COUNT-ABSENT','missing'],['COUNT-FOUND','seen']]);
    const conflict={...count,data:{...count.data,discrepancy:'Different reported reason.'}};
    assert.equal((await call('POST',inventory,conflict)).statusCode,409);
    const rewrite=await call('PATCH',inventory+'/'+countSaved.id,{expectedVersion:countSaved.version,title:'Rewrite count'});
    assert.equal(rewrite.statusCode,409,rewrite.body);
    const afterCount=await checked('GET',inventory);
    assert.deepEqual(afterCount.records.find((r:IndustryRow)=>r.id===observed.id),observed);
    assert.deepEqual(afterCount.records.find((r:IndustryRow)=>r.id===missing.id),missing);
    assert.equal(afterCount.records.filter((r:{kind:string})=>r.kind==='cycle_count').length,1);
    const coworkerList=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert.equal(coworkerList.statusCode,200,coworkerList.body);
    assert(!coworkerList.json().records.some((r:IndustryRow)=>r.id===countSaved.id));
    const countAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,countSaved.id),eq(activityFeed.action,'consignment_cycle_count_recorded')));
    assert.equal(countAudit.length,1);
    assert.equal(countAudit[0].userId,staff.id);

    const recountBody=(sealed:IndustryRow,line:IndustryRow,reference:string,outcome='located')=>({
      kind:'cycle_discrepancy_review',title:'Independent recount fixture',data:{
        countId:sealed.id,stockId:line.id,expectedVersion:line.version,outcome,reference,
        reason:'Checked the original floor location and count paperwork.',reviewed:true,
      },
    });
    const recountPacket=recountBody(countSaved,missing,'RECOUNT-EVIDENCE-01');
    const signedReview=(payload:Payload)=>call('POST',inventory,payload,independentReviewer,staff.currentTenantId);
    const authorDenied=await call('POST',inventory,recountPacket);
    assert.equal(authorDenied.statusCode,409,authorDenied.body);
    assert.match(authorDenied.body,/different manager/);
    assert.equal((await call('POST',inventory,recountPacket,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,recountPacket,outsider)).statusCode,404);
    const seenDenied=await signedReview(recountBody(countSaved,observed,'REVIEW-ALREADY-SEEN'));
    assert.equal(seenDenied.statusCode,409,seenDenied.body);
    const sourceWithAuthor=(await checked('GET',inventory)).records.find((r:IndustryRow)=>r.id===countSaved.id);
    assert.equal(sourceWithAuthor.data.sealedByMe,true);
    const sourceWithReviewer=await call('GET',inventory,undefined,independentReviewer,staff.currentTenantId);
    assert.equal(sourceWithReviewer.statusCode,200,sourceWithReviewer.body);
    assert.equal(sourceWithReviewer.json().records.find((r:IndustryRow)=>r.id===countSaved.id).data.sealedByMe,false);
    const recountTwin=await createCycleItem('Duplicate after sealed count','count-absent');
    const ambiguousRecount=await signedReview(recountPacket);
    assert.equal(ambiguousRecount.statusCode,409,ambiguousRecount.body);
    assert.match(ambiguousRecount.body,/recount tag is ambiguous/i);
    const unrecorded=await db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,staff.currentTenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:cycle_discrepancy_review')));
    assert.equal(unrecorded.length,0);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,recountTwin.id));
    const reviewRace=await Promise.all([signedReview(recountPacket),signedReview({
      ...recountPacket,data:{...recountPacket.data,reference:'recount-evidence-01'},
    })]);
    assert.deepEqual(reviewRace.map(r=>r.statusCode).sort(),[200,201],reviewRace.map(r=>r.body).join(' '));
    const recountSaved=reviewRace[0].json();
    assert.equal(recountSaved.id,reviewRace[1].json().id);
    assert.equal(recountSaved.data.reviewerId,independentReviewer.id);
    assert.equal(recountSaved.data.reference,'RECOUNT-EVIDENCE-01');
    assert.equal(recountSaved.data.outcome,'located');
    assert.equal((await signedReview(recountBody(countSaved,missing,'RECOUNT-SECOND-02','still_missing'))).statusCode,409);
    const rewriteRecount=await call('PATCH',inventory+'/'+recountSaved.id,{expectedVersion:recountSaved.version,title:'Rewrite independent evidence'},
      independentReviewer,staff.currentTenantId);
    assert.equal(rewriteRecount.statusCode,409,rewriteRecount.body);
    const recountAgain=await createCycleItem('Second discrepancy fixture','COUNT-SECOND-DISCREPANCY');
    const sealAgain=await checked('POST',inventory,cycleBody('COUNT-SECOND-001',[
      [recountAgain.id,recountAgain.version,'missing'],
    ],'Counter check is still outstanding.'));
    assert.equal((await signedReview(recountBody(sealAgain,recountAgain,'RECOUNT-EVIDENCE-01'))).statusCode,409);
    const secondRecount=await signedReview(recountBody(sealAgain,recountAgain,'RECOUNT-EVIDENCE-02','still_missing'));
    assert.equal(secondRecount.statusCode,201,secondRecount.body);
    assert.equal(secondRecount.json().data.outcome,'still_missing');
    const originalMissingReview=secondRecount.json();
    assert.equal(originalMissingReview.data.reviewedByMe,true);
    const recoveryPayload={...recountBody(sealAgain,recountAgain,'RECOUNT-LOCATED-LATER'),
      data:{...recountBody(sealAgain,recountAgain,'RECOUNT-LOCATED-LATER').data,outcome:'located_after_recount',
        originalReviewId:originalMissingReview.id,originalReviewVersion:originalMissingReview.version}};
    assert.equal((await signedReview(recoveryPayload)).statusCode,409);
    assert.equal((await call('POST',inventory,recoveryPayload,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,recoveryPayload,outsider)).statusCode,404);
    for(const changed of [{originalReviewVersion:2},{originalReviewId:recountSaved.id},{expectedVersion:recountAgain.version+1}]){
      const denied=await call('POST',inventory,{...recoveryPayload,data:{...recoveryPayload.data,...changed}});
      assert.equal(denied.statusCode,409);
    }
    const [beforeRecovery]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,recountAgain.id));
    const recoveryRace=await Promise.all([call('POST',inventory,recoveryPayload),call('POST',inventory,recoveryPayload)]);
    assert.deepEqual(recoveryRace.map(result=>result.statusCode).sort(),[200,201]);
    assert.equal(recoveryRace[0].json().id,recoveryRace[1].json().id);
    assert.equal(recoveryRace[0].json().data.originalReviewId,originalMissingReview.id);
    const [afterRecovery]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,recountAgain.id));
    const [retainedMissingReview]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,originalMissingReview.id));
    assert.deepEqual(afterRecovery,beforeRecovery);
    assert.equal(retainedMissingReview.data.outcome,'still_missing');
    const changedRecount=await createCycleItem('Stale discrepancy fixture','COUNT-STALE-DISCREPANCY');
    const staleSource=await checked('POST',inventory,cycleBody('COUNT-STALE-DISCREPANCY',[
      [changedRecount.id,changedRecount.version,'missing'],
    ],'Location checked before a cashier hold.'));
    const changedRecountHeld=await stage(inventory,changedRecount,'held');
    await stage(inventory,changedRecountHeld,'on_floor');
    const staleRecount=await signedReview(recountBody(staleSource,changedRecount,'RECOUNT-EVIDENCE-03'));
    assert.equal(staleRecount.statusCode,409,staleRecount.body);
    assert.match(staleRecount.body,/Run a fresh count/);
    const recountView=await checked('GET',inventory);
    assert.deepEqual(recountView.records.find((r:IndustryRow)=>r.id===missing.id),missing);
    assert.deepEqual(recountView.records.find((r:IndustryRow)=>r.id===recountAgain.id),recountAgain);
    assert.deepEqual(recountView.records.find((r:IndustryRow)=>r.id===countSaved.id),sourceWithAuthor);
    const recountAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,recountSaved.id),eq(activityFeed.action,'consignment_cycle_discrepancy_reviewed')));
    assert.equal(recountAudit.length,1);
    assert.equal(recountAudit[0].userId,independentReviewer.id);

    const now=new Date(), today=now.toISOString().slice(0,10);
    const tomorrow=new Date(now.getTime()+86_400_000).toISOString().slice(0,10);
    const yesterday=new Date(now.getTime()-86_400_000).toISOString().slice(0,10);
    const markdownFixture=await createCycleItem('Markdown fixture current','MARKDOWN-LIVE');
    const markdownBody={kind:'markdown_plan',title:'Markdown schedule fixture',data:{
      stockId:markdownFixture.id,expectedVersion:markdownFixture.version,oldCents:9500,newCents:7901,
      effectiveOn:tomorrow,reference:'MARKDOWN-001',reason:'Scheduled seasonal clearance.',reviewed:true,
    }};
    const action=(planId:string)=>({kind:'markdown_application',title:'Apply fixture markdown',data:{planId,reviewed:true}});
    const unauthorized=await call('POST',inventory,markdownBody,coworker,staff.currentTenantId);
    assert.equal(unauthorized.statusCode,403,unauthorized.body);
    assert.equal((await call('POST',inventory,markdownBody,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{...markdownBody,data:{...markdownBody.data,effectiveOn:today}})).statusCode,409);
    assert.equal((await call('POST',inventory,{...markdownBody,data:{...markdownBody.data,expectedVersion:1}})).statusCode,409);
    {
      const batchA=await createCycleItem('First selected markdown','MARKDOWN-BATCH-A');
      const batchB=await createCycleItem('Second selected markdown','MARKDOWN-BATCH-B');
      const batchRows=(b:IndustryRow)=>JSON.stringify([batchA,b].map(row=>({stockId:row.id,
        expectedVersion:row.version,oldCents:9500,newCents:7901})));
      const batch={kind:'markdown_batch_plan',title:'Reviewed clearance batch',data:{
        effectiveOn:tomorrow,reference:'MARKDOWN-WINTER',reason:'Reviewed selected seasonal stock.',reviewed:true,lines:batchRows(batchB),
      }};
      const heldBatch=await stage(inventory,batchB,'held');
      assert.equal((await call('POST',inventory,batch,coworker,staff.currentTenantId)).statusCode,403);
      assert.equal((await call('POST',inventory,batch)).statusCode,409);
      const beforeBatch=await checked('GET',inventory);
      assert.equal(beforeBatch.records.filter((r:IndustryRow)=>String(r.data.reference).startsWith('MARKDOWN-WINTER')).length,0);
      const returnedBatch=await stage(inventory,heldBatch,'on_floor');
      const approvedBatch={...batch,data:{...batch.data,lines:batchRows(returnedBatch)}};
      const batchResults=await Promise.all([call('POST',inventory,approvedBatch),call('POST',inventory,approvedBatch)]);
      assert.deepEqual(batchResults.map(r=>r.statusCode).sort(),[200,201],batchResults.map(r=>r.body).join(' '));
      const batchReceipt=batchResults[0].json();
      assert.equal(batchResults[1].json().id,batchReceipt.id);
      assert.equal((await call('POST',inventory,{...approvedBatch,data:{...approvedBatch.data,reason:'Changed historical reason.'}})).statusCode,409);
      const afterBatch=await checked('GET',inventory);
      const planned=afterBatch.records.filter((r:IndustryRow)=>r.kind==='markdown_plan'&&String(r.data.reference).startsWith('MARKDOWN-WINTER/'));
      assert.equal(planned.length,2);
      assert.equal(planned.find((r:IndustryRow)=>r.data.stockId===batchA.id)?.data.newCents,7901);
      assert.deepEqual(afterBatch.records.find((r:IndustryRow)=>r.id===batchA.id),batchA);
      assert.deepEqual(afterBatch.records.find((r:IndustryRow)=>r.id===returnedBatch.id),returnedBatch);
      assert.equal((await call('POST',inventory,action(planned[0].id))).statusCode,409);
      assert.equal((await call('PATCH',inventory+'/'+batchReceipt.id,{expectedVersion:batchReceipt.version,title:'Rewrite batch evidence'})).statusCode,409);

    }
    const intent=await checked('POST',inventory,markdownBody);
    const replayedIntent=await call('POST',inventory,{...markdownBody,data:{...markdownBody.data,reference:'markdown-001'}});
    assert.equal(replayedIntent.statusCode,200,replayedIntent.body);
    assert.equal(replayedIntent.json().id,intent.id);
    assert.equal((await call('POST',inventory,{...markdownBody,data:{...markdownBody.data,newCents:7801}})).statusCode,409);
    assert.equal((await call('POST',inventory,action(intent.id))).statusCode,409);
    assert.equal((await call('POST',inventory,action(intent.id),coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('PATCH',inventory+'/'+intent.id,{expectedVersion:intent.version,title:'Rewrite plan'})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+markdownFixture.id,{
      expectedVersion:markdownFixture.version,data:{askingPriceCents:8900},
    })).statusCode,409);
    // Seed a synthetic previously-scheduled plan as if UTC advanced. Never
    // mutate the API-created intent's audited date or the machine clock.
    const seedDue=async(stock:IndustryRow,reference:string,price:number)=>{
      const [row]=await db.insert(moduleWorkflowItems).values({
        tenantId:staff.currentTenantId,createdByUserId:staff.id,moduleSlug:'consignment',
        itemType:'industry_v1:markdown_plan',status:'scheduled',title:'Previously scheduled fixture',
        data:{...intent.data,stockId:stock.id,expectedVersion:stock.version,oldCents:stock.data.askingPriceCents as number,
          newCents:price,effectiveOn:yesterday,reference,sku:String(stock.data.sku),stockTitle:'Previously scheduled fixture'},
      }).returning({id:moduleWorkflowItems.id});
      return row.id;
    };
    const clashStock=await createCycleItem('Same floor version planning race','MD-SCHEDULE-CLASH');
    const clashData={...markdownBody.data,stockId:clashStock.id,expectedVersion:clashStock.version};
    const clashes=await Promise.all([
      call('POST',inventory,{...markdownBody,data:{...clashData,reference:'MD-CLASH-ONE'}}),
      call('POST',inventory,{...markdownBody,data:{...clashData,reference:'MD-CLASH-TWO',newCents:7601}}),
    ]);
    assert.deepEqual(clashes.map(r=>r.statusCode).sort(),[201,409],clashes.map(r=>r.body).join(' '));
    assert.match(clashes.find(r=>r.statusCode===409)!.body,/open markdown already covers/);
    const stagedFirst=await createCycleItem('First line in rejected overlapping batch','MD-BATCH-PARTIAL');
    const rejectedBatch=await call('POST',inventory,{kind:'markdown_batch_plan',title:'Overlapping markdown batch',data:{
      effectiveOn:tomorrow,reference:'MD-BATCH-CLASH',reason:'Check exact stock revision.',reviewed:true,
      lines:JSON.stringify([stagedFirst,clashStock].map(stock=>({stockId:stock.id,expectedVersion:stock.version,oldCents:9500,newCents:7500}))),
    }});
    assert.equal(rejectedBatch.statusCode,409,rejectedBatch.body);
    assert.equal((await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,staff.currentTenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:markdown_plan','industry_v1:markdown_batch_plan']),
      sql`${moduleWorkflowItems.data}->>'reference' IN ('MD-BATCH-CLASH', 'MD-BATCH-CLASH/1', 'MD-BATCH-CLASH/2')`))).length,0);
    const historicalOverlap=await createCycleItem('Legacy competing dated prices','MD-LEGACY-CLASH');
    const [legacyA,legacyB]=[await seedDue(historicalOverlap,'MD-LEGACY-A',7801),await seedDue(historicalOverlap,'MD-LEGACY-B',7601)];
    for(const id of [legacyA,legacyB]){
      const blocked=await call('POST',inventory,action(id));
      assert.equal(blocked.statusCode,409);
      assert.match(blocked.body,/Multiple open markdowns/);
    }
    const [untouchedOverlap]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,historicalOverlap.id));
    assert.equal(untouchedOverlap.version,historicalOverlap.version);
    assert.deepEqual(untouchedOverlap.data,historicalOverlap.data);
    const dueStock=await createCycleItem('Previously reviewed current floor price','MARKDOWN-DUE-STOCK');
    const dueId=await seedDue(dueStock,'MARKDOWN-DUE',7901);
    assert.equal((await call('POST',inventory,action(dueId),outsider)).statusCode,404);
    const reserved=await createCycleItem('Markdown fixture held','MARKDOWN-HELD');
    const oldId=await seedDue(reserved,'MARKDOWN-STALE',7101);
    const reservedResult=await stage(inventory,reserved,'held');
    assert.equal((await call('POST',inventory,action(oldId))).statusCode,409);
    const releasedResult=await stage(inventory,reservedResult,'on_floor');
    assert.equal((await call('POST',inventory,action(oldId))).statusCode,409);
    const settledPrice=await createCycleItem('Markdown fixture sold','MARKDOWN-SOLD');
    const oldSoldId=await seedDue(settledPrice,'MARKDOWN-STALE-SALE',7101);
    const recordedOriginalSale=await stage(inventory,settledPrice,'sold',{saleCents:9300,saleDate:today});
    assert.equal((await call('POST',inventory,action(oldSoldId))).statusCode,409);
    const applied=await Promise.all([call('POST',inventory,action(dueId)),call('POST',inventory,action(dueId))]);
    assert.deepEqual(applied.map(r=>r.statusCode).sort(),[200,201],applied.map(r=>r.body).join(' '));
    const auditEvent=applied[0].json();
    assert.equal(applied[1].json().id,auditEvent.id);
    assert.equal(auditEvent.data.appliedOn,today);
    assert.equal(auditEvent.data.oldCents,9500);
    assert.equal(auditEvent.data.newCents,7901);
    assert.equal((await call('PATCH',inventory+'/'+auditEvent.id,{expectedVersion:auditEvent.version,title:'Rewrite event'})).statusCode,409);
    const markdownRows=(await checked('GET',inventory)).records as Array<IndustryRow & {kind:string}>;
    assert.equal(markdownRows.filter(row=>row.kind==='markdown_application').length,1);
    assert.deepEqual(markdownRows.find(row=>row.id===intent.id),intent);
    assert.deepEqual(markdownRows.find(row=>row.id===releasedResult.id),releasedResult);
    assert.deepEqual(markdownRows.find(row=>row.id===recordedOriginalSale.id),recordedOriginalSale);
    const markdownAlteredStock=markdownRows.find(row=>row.id===dueStock.id)!;
    assert.equal(markdownAlteredStock.status,'on_floor');
    assert.equal(markdownAlteredStock.version,dueStock.version+1);
    assert.deepEqual(markdownAlteredStock.data,{...dueStock.data,askingPriceCents:7901});
    const changedShelfTag={id:dueStock.id,version:markdownAlteredStock.version,sku:dueStock.data.sku,markdownApplicationId:auditEvent.id};
    const verifiedShelfTag=await call('POST',reprintPath,changedShelfTag);
    assert.equal(verifiedShelfTag.statusCode,200,verifiedShelfTag.body);
    assert.equal(verifiedShelfTag.json().askingCents,7901);
    assert.equal((await call('POST',reprintPath,changedShelfTag,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',reprintPath,changedShelfTag,outsider)).statusCode,409);
    for(const patch of [{markdownApplicationId:intent.id},{version:dueStock.version},
      {id:markdownFixture.id,sku:'MARKDOWN-LIVE',version:markdownFixture.version}]){
      assert.equal((await call('POST',reprintPath,{...changedShelfTag,...patch})).statusCode,409);
    }
    const [afterShelfDownload]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,dueStock.id));
    assert.equal(afterShelfDownload.version,markdownAlteredStock.version);
    assert.deepEqual(afterShelfDownload.data,markdownAlteredStock.data);
    const markdownAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,auditEvent.id),eq(activityFeed.action,'consignment_markdown_applied')));
    assert.equal(markdownAudit.length,1);
    assert.equal(markdownAudit[0].userId,staff.id);

    const futureStockForWithdrawal=await createCycleItem('Withdrawal fixture stock','WITHDRAW-FUTURE');
    const futurePlanForWithdrawal=await checked('POST',inventory,{...markdownBody,data:{...markdownBody.data,
      stockId:futureStockForWithdrawal.id,expectedVersion:futureStockForWithdrawal.version,reference:'MD-WITHDRAW-FUTURE',
    }});
    const withdrawMarkdown=(planId:string,stock:IndustryRow,effectiveOn:string,newCents:number,reference:string)=>({
      kind:'markdown_withdrawal',title:'Reviewed markdown withdrawal fixture',data:{
        planId,stockId:stock.id,expectedVersion:stock.version,oldCents:Number(stock.data.askingPriceCents),newCents,
        effectiveOn,reference,reason:'Manager reviewed the original price and stopped this plan.',reviewed:true,
      },
    });
    const futureWithdrawal=withdrawMarkdown(futurePlanForWithdrawal.id,futureStockForWithdrawal,tomorrow,7901,'MD-WITHDRAW-001');
    assert.equal((await call('POST',inventory,futureWithdrawal,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,futureWithdrawal,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,futureWithdrawal,outsider)).statusCode,404);
    for(const patch of [{newCents:7900},{expectedVersion:3},{effectiveOn:today},{reference:'MD-WITHDRAW-FUTURE'}]){
      const result=await call('POST',inventory,{...futureWithdrawal,data:{...futureWithdrawal.data,...patch}});
      assert.equal(result.statusCode,409,result.body);
    }
    const withdrawRace=await Promise.all([
      call('POST',inventory,futureWithdrawal),
      call('POST',inventory,{...futureWithdrawal,data:{...futureWithdrawal.data,reference:'md-withdraw-001'}}),
    ]);
    assert.deepEqual(withdrawRace.map(r=>r.statusCode).sort(),[200,201],withdrawRace.map(r=>r.body).join(' '));
    const savedWithdrawal=withdrawRace[0].json();
    assert.equal(savedWithdrawal.id,withdrawRace[1].json().id);
    assert.equal(savedWithdrawal.data.oldCents,9500);
    assert.equal(savedWithdrawal.data.effectiveOn,tomorrow);
    assert.equal((await call('POST',inventory,action(futurePlanForWithdrawal.id))).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+savedWithdrawal.id,{expectedVersion:savedWithdrawal.version,title:'Rewrite audit'})).statusCode,409);
    const replacement=await call('POST',inventory,{...markdownBody,data:{...markdownBody.data,
      stockId:futureStockForWithdrawal.id,expectedVersion:futureStockForWithdrawal.version,reference:'MD-REPLACEMENT-AFTER-WITHDRAW',
    }});
    assert.equal(replacement.statusCode,201,replacement.body);
    const alreadyApplied=await call('POST',inventory,withdrawMarkdown(dueId,dueStock,yesterday,7901,'MD-WITHDRAW-APPLIED'));
    assert.equal(alreadyApplied.statusCode,409,alreadyApplied.body);
    assert.match(alreadyApplied.body,/was applied/);
    const reservedWithdrawal=await call('POST',inventory,withdrawMarkdown(oldId,reserved,yesterday,7101,'MD-WITHDRAW-STOCK-CHANGED'));
    assert.equal(reservedWithdrawal.statusCode,409,reservedWithdrawal.body);
    const soldWithdrawal=await call('POST',inventory,withdrawMarkdown(oldSoldId,settledPrice,yesterday,7101,'MD-WITHDRAW-SOLD'));
    assert.equal(soldWithdrawal.statusCode,409,soldWithdrawal.body);
    const raceMarkdownStock=await createCycleItem('Apply versus withdraw inventory','MD-TERMINAL-RACE');
    const raceMarkdownPlan=await seedDue(raceMarkdownStock,'MD-TERMINAL-RACE-PLAN',7601);
    const competing=await Promise.all([
      call('POST',inventory,action(raceMarkdownPlan)),
      call('POST',inventory,withdrawMarkdown(raceMarkdownPlan,raceMarkdownStock,yesterday,7601,'MD-TERMINAL-RACE-WITHDRAW')),
    ]);
    assert.deepEqual(competing.map(r=>r.statusCode).sort(),[201,409],competing.map(r=>r.body).join(' '));
    const allAfterWithdrawal=(await checked('GET',inventory)).records as Array<IndustryRow & {kind:string}>;
    assert.deepEqual(allAfterWithdrawal.find(row=>row.id===futureStockForWithdrawal.id),futureStockForWithdrawal);
    assert.deepEqual(allAfterWithdrawal.find(row=>row.id===futurePlanForWithdrawal.id),futurePlanForWithdrawal);
    assert.deepEqual(allAfterWithdrawal.find(row=>row.id===recordedOriginalSale.id),recordedOriginalSale);
    const finalMarkdownStock=allAfterWithdrawal.find(row=>row.id===raceMarkdownStock.id)!;
    assert.equal(finalMarkdownStock.data.askingPriceCents,competing[0].statusCode===201?7601:9500);
    assert.equal(allAfterWithdrawal.filter(row=>row.data.planId===raceMarkdownPlan).length,1);
    const withdrawnAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,savedWithdrawal.id),eq(activityFeed.action,'consignment_markdown_withdrawn')));
    assert.equal(withdrawnAudit.length,1);
    assert.equal(withdrawnAudit[0].userId,staff.id);

    const binOwner=await checked('POST',inventory,{kind:'consignor',title:'Bin fixture consignee',data:{reference:'BIN-SCOPE'}});
    const binFixtureData={...stockData,consignorId:binOwner.id,sku:'BIN-STOCK'};
    const binStock=await checked('POST',inventory,{kind:'stock_item',title:'Storage fixture',data:binFixtureData});
    const binBody=(item:IndustryRow,from:string|null,destination:string,reference:string)=>({
      kind:'bin_transfer',title:'Fixture move',data:{
        stockId:item.id,expectedVersion:item.version,expectedFrom:from,destination,sku:String(item.data.sku),
        reference,reason:'Moved to the verified shelf.',reviewed:true,
      },
    });
    const listBin=async(id:string)=>{
      const {records}=await checked('GET',inventory);
      return records.find((r:IndustryRow)=>r.id===id) as IndustryRow;
    };
    const binPlacement=binBody(binStock,null,'Shop/Intake/B1','BIN-PLACE-001');
    assert.equal((await call('POST',inventory,binPlacement,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,binPlacement,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{kind:'stock_item',title:'Raw bin stock',data:{
      ...binFixtureData,sku:'RAW-BIN',binCode:'SHOP/INTAKE/B1',
    }})).statusCode,400);
    assert.equal((await call('PATCH',inventory+'/'+binStock.id,{expectedVersion:binStock.version,data:{binCode:'SHOP/INTAKE/C1'}})).statusCode,400);
    const firstBin=await checked('POST',inventory,binPlacement);
    assert.equal(firstBin.data.expectedFrom,null);
    assert.equal(firstBin.data.destination,'SHOP/INTAKE/B1');
    const placedBinStock=await listBin(binStock.id);
    assert.equal(placedBinStock.version,binStock.version+1);
    assert.equal(placedBinStock.status,'received');
    assert.deepEqual(placedBinStock.data,{...binStock.data,binCode:'SHOP/INTAKE/B1',binTransferId:firstBin.id});
    const binOnFloor=await stage(inventory,placedBinStock,'on_floor');
    assert.equal(binOnFloor.data.binTransferId,firstBin.id);
    const binMove=binBody(binOnFloor,'SHOP/INTAKE/B1','SHOP/FLOOR/A2','BIN-TRANSFER-001');
    const wrongBinSource={...binMove,data:{...binMove.data,expectedFrom:'SHOP/INTAKE/Z1'}};
    assert.equal((await call('POST',inventory,wrongBinSource)).statusCode,409);
    const binRace=await Promise.all([
      call('POST',inventory,binMove),
      call('POST',inventory,{...binMove,data:{...binMove.data,reference:'bin-transfer-001',sku:'bin-stock'}}),
    ]);
    assert.deepEqual(binRace.map(r=>r.statusCode).sort(),[200,201],binRace.map(r=>r.body).join(' '));
    const movedBinEvent=binRace[0].json();
    assert.equal(binRace[1].json().id,movedBinEvent.id);
    assert.equal(movedBinEvent.data.sku,'BIN-STOCK');
    assert.equal(movedBinEvent.data.stageAtMove,'on_floor');
    assert.equal((await call('POST',inventory,{...binMove,data:{...binMove.data,destination:'SHOP/FLOOR/B3'}})).statusCode,409);
    assert.equal((await call('POST',inventory,{...binMove,data:{...binMove.data,reference:'BIN-STALE-001'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+movedBinEvent.id,{
      expectedVersion:movedBinEvent.version,title:'Rewrite move',
    })).statusCode,409);
    const keptBinStock=await listBin(binStock.id);
    assert.deepEqual(keptBinStock.data,{...binOnFloor.data,binCode:'SHOP/FLOOR/A2',binTransferId:movedBinEvent.id});
    assert.equal(keptBinStock.version,binOnFloor.version+1);
    await checked('POST',inventory,{kind:'stock_item',title:'Duplicate bin marker',data:{...binFixtureData,sku:'bin-stock'}});
    assert.equal((await call('POST',inventory,binBody(keptBinStock,'SHOP/FLOOR/A2','SHOP/FLOOR/A3','BIN-AMBIGUOUS'))).statusCode,409);
    const binHeld=await stage(inventory,keptBinStock,'held');
    assert.equal(binHeld.data.binTransferId,movedBinEvent.id);
    const deniedHeldMove=await call('POST',inventory,binBody(binHeld,'SHOP/FLOOR/A2','SHOP/FLOOR/A3','BIN-HELD-001'));
    assert.equal(deniedHeldMove.statusCode,409,deniedHeldMove.body);
    const binSold=await stage(inventory,binHeld,'sold',{saleDate:today,saleCents:8100});
    assert.equal(binSold.data.binCode,'SHOP/FLOOR/A2');
    assert.equal(binSold.data.binTransferId,movedBinEvent.id);
    assert.equal(binSold.data.saleCents,8100);
    assert.equal((await call('POST',inventory,binBody(binSold,'SHOP/FLOOR/A2','SHOP/ARCHIVE/A3','BIN-SOLD-001'))).statusCode,409);
    const binAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,movedBinEvent.id),eq(activityFeed.action,'consignment_bin_transferred')));
    assert.equal(binAudit.length,1);
    assert.equal(binAudit[0].userId,staff.id);
    const fixable=await createCycleItem('Correction fixture stock','BIN-CORRECTION');
    const named=await checked('POST',inventory,binBody(fixable,null,'SHOP/BACK/B1','BIN-CORRECTION-NAMED'));
    const currentAt=(result:IndustryRow,binCode:string,version:number)=>({...fixable,version,data:{...fixable.data,binCode,binTransferId:result.id}});
    const atFirst=currentAt(named,'SHOP/BACK/B1',fixable.version+1);
    const unsupported=binBody(atFirst,'SHOP/BACK/B1','SHOP/BACK/Z9','BIN-CORRECTION-FIRST');
    assert.equal((await call('POST',inventory,{...unsupported,data:{...unsupported.data,correctsId:named.id}})).statusCode,409);
    const moved=await checked('POST',inventory,binBody(atFirst,'SHOP/BACK/B1','SHOP/FLOOR/F3','BIN-CORRECTION-MOVE'));
    const atSecond=currentAt(moved,'SHOP/FLOOR/F3',fixable.version+2);
    const backBody=binBody(atSecond,'SHOP/FLOOR/F3','SHOP/BACK/B1','BIN-CORRECTION-EVIDENCE');
    const binCorrection={...backBody,data:{...backBody.data,correctsId:moved.id}};
    assert.equal((await call('POST',inventory,binCorrection,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,binCorrection,outsider)).statusCode,404);
    for(const wrong of [{correctsId:named.id},{destination:'SHOP/BACK/B2'},{expectedVersion:atFirst.version}]){
      const denied=await call('POST',inventory,{...binCorrection,data:{...binCorrection.data,...wrong}});
      assert.equal(denied.statusCode,409,denied.body);
    }
    const fixes=await Promise.all([call('POST',inventory,binCorrection),call('POST',inventory,binCorrection)]);
    assert.deepEqual(fixes.map(r=>r.statusCode).sort(),[200,201],fixes.map(r=>r.body).join(' '));
    const fixed=fixes[0].json();
    assert.equal(fixes[1].json().id,fixed.id);
    assert.equal(fixed.data.correctsId,moved.id);
    const [physical]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,fixable.id));
    assert.equal(physical.version,atSecond.version+1);
    assert.equal(physical.status,fixable.status);
    assert.deepEqual(physical.data,{...fixable.data,binCode:'SHOP/BACK/B1',binTransferId:fixed.id});
    const reundo=binBody(currentAt(fixed,'SHOP/BACK/B1',physical.version),'SHOP/BACK/B1','SHOP/FLOOR/F3','BIN-CORRECTION-THIRD');
    assert.equal((await call('POST',inventory,{...reundo,data:{...reundo.data,correctsId:fixed.id}})).statusCode,409);
    const retained=await checked('GET',inventory);
    assert.deepEqual(retained.records.find((item:IndustryRow)=>item.id===moved.id),moved);

    const revision={kind:'consignor_agreement',title:'Shop agreement',data:{
      consignorId:consignor.id,effectiveOn:today,consignorShareBps:6_500,
    }};
    assert.equal((await call('POST',inventory,revision,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,revision,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,{...revision,data:{...revision.data,effectiveOn:yesterday}})).statusCode,400);
    const races=await Promise.all([call('POST',inventory,revision),call('POST',inventory,revision)]);
    assert.deepEqual(races.map(r=>r.statusCode).sort(),[201,409]);
    const current=races.find(r=>r.statusCode===201)!.json();
    const future=await checked('POST',inventory,{...revision,data:{...revision.data,effectiveOn:tomorrow,consignorShareBps:7_000}});
    assert.notEqual(future.id,current.id);
    assert.equal((await call('PATCH',inventory+'/'+current.id,{expectedVersion:current.version,data:{consignorShareBps:2_500}})).statusCode,409);
    const stockNew={kind:'stock_item',title:'Frozen split lamp',data:{...stockData,sku:'ST-15',consignorShareBps:6_500}};
    assert.equal((await call('POST',inventory,{...stockNew,data:{...stockNew.data,consignorShareBps:7_000}})).statusCode,409);
    assert.equal((await call('POST',inventory,{...stockNew,data:{...stockNew.data,agreementId:future.id,agreementEffectiveOn:tomorrow}})).statusCode,400);
    const frozen=await checked('POST',inventory,stockNew);
    assert.equal(frozen.data.agreementId,current.id);
    assert.equal(frozen.data.agreementEffectiveOn,today);
    const old=await checked('GET',inventory);
    assert.equal(old.records.find((r:IndustryRow)=>r.id===saved.id).data.consignorShareBps,6_025);
    assert.equal((await call('PATCH',inventory+'/'+frozen.id,{expectedVersion:frozen.version,data:{consignorShareBps:7_000}})).statusCode,409);
    const nextFloor=await stage(inventory,frozen,'on_floor');
    const nextSold=await stage(inventory,nextFloor,'sold',{saleDate:today,saleCents:9_011});
    assert.equal(nextSold.data.agreementId,current.id);
    assert.equal(nextSold.data.consignorShareBps,6_500);

    const stockForHold=await checked('POST',inventory,{...stockNew,data:{...stockNew.data,sku:'HOLD-ME'}});
    const available=await stage(inventory,stockForHold,'on_floor');
    const holdPath=inventory+'/'+available.id;
    const requests=[staff,coworker].map(user=>call('PATCH',holdPath,{expectedVersion:available.version,status:'held'},user,staff.currentTenantId));
    const holdResults=await Promise.all(requests);
    assert.deepEqual(holdResults.map(r=>r.statusCode).sort(),[200,409],holdResults.map(r=>r.body).join(' '));
    const winnerIndex=holdResults.findIndex(r=>r.statusCode===200);
    const owner=[staff,coworker][winnerIndex],other=[coworker,staff][winnerIndex];
    const held=holdResults[winnerIndex].json();
    assert.equal(held.data.heldByMe,true);
    assert.equal(held.data.holdBy,undefined);
    const otherView=await call('GET',inventory,undefined,other,staff.currentTenantId);
    const visibleHold=otherView.json().records.find((r:IndustryRow)=>r.id===held.id);
    assert.equal(visibleHold.data.heldByMe,false);
    assert.equal(visibleHold.data.holdBy,undefined);
    const sell={expectedVersion:held.version,status:'sold',data:{saleCents:8_000,saleDate:today}};
    assert.equal((await call('PATCH',holdPath,sell,other,staff.currentTenantId)).statusCode,409);
    assert.equal((await call('PATCH',holdPath,{expectedVersion:held.version,status:'on_floor'},other,staff.currentTenantId)).statusCode,409);
    assert.equal((await call('PATCH',holdPath,{...sell,data:{...sell.data,holdBy:other.id}},owner,staff.currentTenantId)).statusCode,400);
    // Force expiry in the isolated fixture without advancing or mocking the API clock.
    const [internal]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,staff.currentTenantId),eq(moduleWorkflowItems.id,held.id)));
    await db.update(moduleWorkflowItems).set({data:{...internal.data,holdUntil:new Date(0).toISOString()}})
      .where(and(eq(moduleWorkflowItems.tenantId,staff.currentTenantId),eq(moduleWorkflowItems.id,held.id)));
    assert.equal((await call('PATCH',holdPath,sell,owner,staff.currentTenantId)).statusCode,409);
    const released=await call('PATCH',holdPath,{expectedVersion:held.version,status:'on_floor'},other,staff.currentTenantId);
    assert.equal(released.statusCode,200,released.body);
    assert.equal(released.json().data.holdUntil,undefined);
    const reheld=await call('PATCH',holdPath,{expectedVersion:released.json().version,status:'held'},other,staff.currentTenantId);
    assert.equal(reheld.statusCode,200,reheld.body);
    const purchase={...sell,expectedVersion:reheld.json().version};
    const purchases=await Promise.all([call('PATCH',holdPath,purchase,other,staff.currentTenantId),call('PATCH',holdPath,purchase,other,staff.currentTenantId)]);
    assert.deepEqual(purchases.map(r=>r.statusCode).sort(),[200,409],purchases.map(r=>r.body).join(' '));
    const completed=purchases.find(r=>r.statusCode===200)!.json();
    assert.equal(completed.data.saleCents,8_000);
    assert.equal(completed.data.holdUntil,undefined);
    assert.equal(completed.data.agreementId,current.id);

    const reverse={expectedVersion:completed.version,status:'sale_returned',data:{
      returnDate:today,saleReceiptReference:'SALE-42/01',refundReceiptReference:'REFUND-92/01',
      refundedItemCents:8_000,returnDisposition:'quarantine',
    }};
    assert.equal((await call('PATCH',holdPath,reverse,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('PATCH',holdPath,reverse,outsider)).statusCode,404);
    assert.equal((await call('PATCH',holdPath,{...reverse,data:{...reverse.data,returnConsignorCents:0}})).statusCode,400);
    assert.equal((await call('PATCH',holdPath,{...reverse,data:{...reverse.data,refundedItemCents:7_999}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+paid.id,{...reverse,expectedVersion:paid.version})).statusCode,409);
    const refunds=await Promise.all([call('PATCH',holdPath,reverse),call('PATCH',holdPath,reverse)]);
    assert.deepEqual(refunds.map(r=>r.statusCode).sort(),[200,409],refunds.map(r=>r.body).join(' '));
    const returned=refunds.find(r=>r.statusCode===200)!.json();
    assert.equal(returned.status,'sale_returned');
    assert.equal(returned.data.saleCents,8_000);
    assert.equal(returned.data.returnConsignorCents,5_200);
    assert.equal(returned.data.returnShopCents,2_800);
    assert.equal(returned.data.returnDisposition,'quarantine');
    assert.equal(returned.data.agreementId,current.id);
    assert.equal((await call('PATCH',holdPath,{expectedVersion:returned.version,status:'settled'})).statusCode,409);
    assert.equal((await call('PATCH',holdPath,{expectedVersion:returned.version,data:{returnDisposition:'returned_to_consignor'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+nextSold.id,{...reverse,expectedVersion:nextSold.version,data:{
      ...reverse.data,refundReceiptReference:'refund-92/01',refundedItemCents:9_011,
    }})).statusCode,409);
    const returnsView=await checked('GET',inventory);
    assert.deepEqual(returnsView.records.find((r:IndustryRow)=>r.id===returned.id),returned);

    const cutoff=await checked('POST',inventory,{kind:'consignor',title:'Statement holder',data:{reference:'S-A'}});
    const relative=(offset:number,day:number)=>new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,day)).toISOString().slice(0,10);
    const endMonth=relative(-3,1).slice(0,7);
    const k1=relative(-4,15),k2=relative(-3,4),k3=relative(-3,5);
    async function closedFixture(title:string,cents:number,on:string){
      const record=await checked('POST',inventory,{kind:'stock_item',title,data:{...stockData,consignorId:cutoff.id,sku:title,consignorShareBps:6000}});
      return stage(inventory,await stage(inventory,record,'on_floor'),'sold',{saleDate:on,saleCents:cents});
    }
    const left=await closedFixture('Prior open item',1000,k1);
    await stage(inventory,left,'settled',{settledDate:k2,settlementReference:'EXTERNAL-PAYOUT-1'});
    const inside=await closedFixture('Returned within period',3000,k2);
    await stage(inventory,inside,'sale_returned',{returnDate:k3,saleReceiptReference:'EXTERNAL-SALE-X',
      refundReceiptReference:'EXTERNAL-REFUND-X',refundedItemCents:3000,returnDisposition:'quarantine'});
    const carried=await closedFixture('Carry into next month',2000,k3);
    const request={kind:'period_statement',title:'Closed statement',data:{consignorId:cutoff.id,month:endMonth}};
    assert.equal((await call('POST',inventory,request,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,request,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{...request,data:{...request.data,month:today.slice(0,7)}})).statusCode,409);
    const closures=await Promise.all([call('POST',inventory,request),call('POST',inventory,request)]);
    assert.deepEqual(closures.map(r=>r.statusCode).sort(),[200,201],closures.map(r=>r.body).join(' '));
    const statement=closures[0].json();
    assert.equal(statement.id,closures[1].json().id);
    assert.equal(statement.data.openingCents,600);
    assert.equal(statement.data.salePayableCents,3000);
    assert.equal(statement.data.recordedPaidCents,600);
    assert.equal(statement.data.recordedReturnCents,1800);
    assert.equal(statement.data.closingCents,1200);
    assert.match(statement.data.sourceDigest,/^[0-9a-f]{64}$/);
    assert.equal((await call('PATCH',inventory+'/'+statement.id,{expectedVersion:statement.version,title:'Rewrite closed'})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+carried.id,{expectedVersion:carried.version,status:'settled',
      data:{settledDate:k3,settlementReference:'BACKDATED'}})).statusCode,409);
    await stage(inventory,carried,'settled',{settledDate:today,settlementReference:'AFTER-CLOSE'});
    const replay=await call('POST',inventory,request);
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),statement);
    assert.equal((await call('POST',inventory,{...request,data:{...request.data,month:relative(-1,1).slice(0,7)}})).statusCode,409);
    const correction={kind:'period_adjustment',title:'Closed sale correction',data:{
      consignorId:cutoff.id,statementId:statement.id,saleId:carried.id,
      adjustmentCents:-245,externalDate:k3,reference:'SYNTH-ADJ-104',reason:'Record evidenced consignor payable correction',
    }};
    assert.equal((await call('POST',inventory,correction,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,correction,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{...correction,data:{...correction.data,saleId:left.id}})).statusCode,409);
    assert.equal((await call('POST',inventory,{...correction,data:{...correction.data,effectiveOn:k3}})).statusCode,400);
    const corrections=await Promise.all([call('POST',inventory,correction),call('POST',inventory,correction)]);
    assert.deepEqual(corrections.map(r=>r.statusCode).sort(),[200,201],corrections.map(r=>r.body).join(' '));
    const adjustment=corrections[0].json();
    assert.equal(adjustment.id,corrections[1].json().id);
    assert.equal(adjustment.data.adjustmentCents,-245);
    assert.equal(adjustment.data.effectiveOn,relative(-2,1));
    assert.equal(adjustment.data.originalShareCents,1200);
    assert.equal((await call('POST',inventory,{...correction,data:{...correction.data,adjustmentCents:245}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+adjustment.id,{expectedVersion:adjustment.version,title:'Rewrite correction'})).statusCode,409);
    const originalAfter=await call('POST',inventory,request);
    assert.deepEqual(originalAfter.json(),statement);
    const follow=await checked('POST',inventory,{...request,data:{...request.data,month:relative(-2,1).slice(0,7)}});
    assert.equal(follow.data.openingCents,1200);
    assert.equal(follow.data.adjustmentCents,-245);
    assert.equal(follow.data.adjustmentCount,1);
    assert.equal(follow.data.closingCents,955);
    const payableProofPath=(id:string)=>inventory+'/payable-proof/'+id;
    const firstProofResponse=await call('GET',payableProofPath(statement.id));
    assert.equal(firstProofResponse.statusCode,200,firstProofResponse.body);
    assert.equal(firstProofResponse.headers['cache-control'],'no-store');
    const firstProof=firstProofResponse.json();
    assert.equal(firstProof.archive.sourceDigest,statement.data.sourceDigest);
    assert.equal(firstProof.archive.openingCents,600);
    assert.equal(firstProof.archive.closingCents,1200);
    assert.equal(firstProof.proof.verified,true);
    assert.deepEqual(firstProof.proof.basis,{kind:'retained_preperiod_facts'});
    assert.equal(firstProof.proof.totalSources,5);
    const payableLine=(line:{kind:string;id:string},kind:string,id:string)=>line.kind===kind&&line.id===id;
    assert.deepEqual(firstProof.proof.lines.find((line:{kind:string;id:string})=>payableLine(line,'paid',left.id)),{
      id:left.id,sourceType:'stock_item',kind:'paid',on:k2,scope:'movement',signedCents:-600,
    });
    assert.deepEqual(firstProof.proof.lines.find((line:{kind:string;id:string})=>payableLine(line,'refund',inside.id)),{
      id:inside.id,sourceType:'stock_item',kind:'refund',on:k3,scope:'movement',signedCents:-1800,
    });
    const followingProof=await call('GET',payableProofPath(follow.id)+'?offset=0');
    assert.equal(followingProof.statusCode,200,followingProof.body);
    const nextProof=followingProof.json();
    assert.equal(nextProof.archive.openingCents,1200);
    assert.equal(nextProof.archive.closingCents,955);
    assert.deepEqual(nextProof.proof.basis,{kind:'prior_statement',id:statement.id});
    assert.deepEqual(nextProof.proof.lines.find((line:{kind:string;id:string})=>payableLine(line,'adjustment',adjustment.id)),{
      id:adjustment.id,sourceType:'period_adjustment',kind:'adjustment',on:relative(-2,1),scope:'movement',signedCents:-245,
    });
    assert.equal((await call('GET',payableProofPath(follow.id),undefined,outsider)).statusCode,404);
    assert.equal((await call('GET',payableProofPath(follow.id),undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',payableProofPath(follow.id),undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',payableProofPath(follow.id)+'?offset=1')).statusCode,400);
    const [unprovableArchive]=await db.insert(moduleWorkflowItems).values({
      tenantId:outsider.currentTenantId,createdByUserId:outsider.id,moduleSlug:'consignment',
      itemType:'industry_v1:period_statement',status:'closed',title:'Synthetic unsupported history',
      data:{...statement.data,consignorId:cutoff.id,sourceDigest:'b'.repeat(64)},
    }).returning({id:moduleWorkflowItems.id});
    const mismatch=await call('GET',payableProofPath(unprovableArchive.id),undefined,outsider);
    assert.equal(mismatch.statusCode,200,mismatch.body);
    const unprovable=mismatch.json();
    assert.equal(unprovable.archive.closingCents,1200);
    assert.equal(unprovable.proof.verified,false);
    assert.deepEqual(unprovable.proof.lines,[]);
    assert.deepEqual((await call('POST',inventory,request)).json(),statement);

    const listClerk=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert(!listClerk.json().records.some((record:IndustryRow)=>record.id===statement.id));

    const frozenParty=await checked('POST',inventory,{kind:'consignor',title:'Written custody terms fixture',data:{reference:'CUSTODY-TERMS-FIX'}});
    const seedCustodyStock=(title:string,sku:string)=>checked('POST',inventory,{kind:'stock_item',title,
      data:{...stockData,consignorId:frozenParty.id,sku}});
    const legacyWithoutTerms=await seedCustodyStock('Earlier item without terms','CUSTODY-LEGACY');
    const currentCustodyTerms={kind:'custody_terms',title:'Recorded externally approved terms',data:{
      consignorId:frozenParty.id,effectiveOn:today,saleWindowDays:30,minimumNoticeDays:7,donationAllowed:false,
      sourceReference:'POLICY-FIX-TERMS-01',reviewed:true,
    }};
    assert.equal((await call('POST',inventory,currentCustodyTerms,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,currentCustodyTerms,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{
      ...currentCustodyTerms,data:{...currentCustodyTerms.data,effectiveOn:yesterday},
    })).statusCode,409);
    const storedCustodyTerms=await checked('POST',inventory,currentCustodyTerms);
    const retryTerms=await call('POST',inventory,currentCustodyTerms);
    assert.equal(retryTerms.statusCode,200,retryTerms.body);
    assert.equal(retryTerms.json().id,storedCustodyTerms.id);
    const futureCustodyTerms=await checked('POST',inventory,{
      ...currentCustodyTerms,data:{...currentCustodyTerms.data,effectiveOn:tomorrow,donationAllowed:true,
        sourceReference:'POLICY-FIX-TERMS-02'},
    });
    const frozenIntake=await seedCustodyStock('Intake with frozen terms','CUSTODY-FROZEN');
    assert.equal(frozenIntake.data.custodyTermsId,storedCustodyTerms.id);
    assert.notEqual(frozenIntake.data.custodyTermsId,futureCustodyTerms.id);
    assert.deepEqual(JSON.parse(frozenIntake.data.custodyTermsSnapshot),{
      intakeOn:today,expiresOn:new Date(Date.now()+30*86_400_000).toISOString().slice(0,10),
      minimumNoticeDays:7,donationAllowed:false,
    });
    assert.equal((await call('PATCH',inventory+'/'+storedCustodyTerms.id,{expectedVersion:storedCustodyTerms.version,title:'Rewrite terms'})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+legacyWithoutTerms.id,{expectedVersion:legacyWithoutTerms.version,
      data:{custodyTermsId:storedCustodyTerms.id,custodyTermsSnapshot:frozenIntake.data.custodyTermsSnapshot},
    })).statusCode,400);
    const earlyExpiry=await call('PATCH',inventory+'/'+frozenIntake.id,{expectedVersion:frozenIntake.version,status:'withdrawn',data:{
      custodyCause:'expiry_reviewed',noticeSentOn:today,noticeReference:'STORED-EXTERNAL-NOTICE',pickupDueOn:tomorrow,
    }});
    assert.equal(earlyExpiry.statusCode,409,earlyExpiry.body);
    assert.match(earlyExpiry.body,/Frozen expiry terms/);
    // A synthetic past intake exercises the matured date boundary without
    // changing the real clock or rewriting the normal intake above.
    const offsetDay=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const [matureTerms]=await db.insert(moduleWorkflowItems).values({
      tenantId:staff.currentTenantId,createdByUserId:staff.id,moduleSlug:'consignment',itemType:'industry_v1:custody_terms',
      title:'Historical accepted policy fixture',status:'recorded',
      data:{...storedCustodyTerms.data,effectiveOn:offsetDay(-50),sourceReference:'POLICY-HISTORICAL-001'},
    }).returning({id:moduleWorkflowItems.id});
    const [matureStock]=await db.insert(moduleWorkflowItems).values({
      tenantId:staff.currentTenantId,createdByUserId:staff.id,moduleSlug:'consignment',itemType:'industry_v1:stock_item',
      title:'Matured policy fixture',status:'on_floor',
      data:{...frozenIntake.data,sku:'CUSTODY-MATURED',custodyTermsId:matureTerms.id,
        custodyTermsSnapshot:JSON.stringify({intakeOn:offsetDay(-45),expiresOn:offsetDay(-15),minimumNoticeDays:7,donationAllowed:false})},
    }).returning({id:moduleWorkflowItems.id,version:moduleWorkflowItems.version,status:moduleWorkflowItems.status,data:moduleWorkflowItems.data});
    const shortNotice={custodyCause:'expiry_reviewed',noticeSentOn:offsetDay(-10),noticeReference:'ACTUAL-HISTORICAL-NOTICE',pickupDueOn:offsetDay(-4)};
    const rejectShortNotice=await call('PATCH',inventory+'/'+matureStock.id,{expectedVersion:matureStock.version,status:'withdrawn',data:shortNotice});
    assert.equal(rejectShortNotice.statusCode,409,rejectShortNotice.body);
    const acceptedTermsWithdrawal=await stage(inventory,matureStock,'withdrawn',{...shortNotice,pickupDueOn:offsetDay(-3)});
    assert.equal(acceptedTermsWithdrawal.data.pickupDueOn,offsetDay(-3));
    const deniedPolicyDonation=await call('PATCH',inventory+'/'+matureStock.id,{
      expectedVersion:acceptedTermsWithdrawal.version,status:'donated',data:{handoffOn:today,handoffReference:'ATTEMPTED-SYNTH-DONATION',
        handoffRecipient:'Synthetic destination',donationAuthorization:'SEPARATE-SYNTH-APPROVAL'},
    });
    assert.equal(deniedPolicyDonation.statusCode,409,deniedPolicyDonation.body);
    assert.match(deniedPolicyDonation.body,/do not allow donation/);
    const termsWitness=await stage(inventory,acceptedTermsWithdrawal,'picked_up',{
      handoffOn:today,handoffReference:'ACTUAL-SYNTH-PICKUP',handoffRecipient:'Owner receipt fixture',
    });
    assert.equal(termsWitness.data.custodyTermsId,matureTerms.id);
    assert.equal(termsWitness.data.custodyTermsSnapshot,matureStock.data.custodyTermsSnapshot);
    const afterTerms=await checked('GET',inventory);
    assert.deepEqual(afterTerms.records.find((r:IndustryRow)=>r.id===legacyWithoutTerms.id),legacyWithoutTerms);
    const termsAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,storedCustodyTerms.id),eq(activityFeed.action,'consignment_custody_terms_recorded')));
    assert.equal(termsAudit.length,1);
    assert.equal(termsAudit[0].userId,staff.id);

    const batchAgreement=await checked('POST',inventory,{kind:'consignor_agreement',title:'Batch intake written split',data:{
      consignorId:frozenParty.id,effectiveOn:today,consignorShareBps:6025,
    }});
    const exception={kind:'intake_split_exception',title:'Reviewed one-item split exception',data:{
      consignorId:frozenParty.id,agreementId:batchAgreement.id,agreementVersion:batchAgreement.version,baseShareBps:6025,
      exceptionShareBps:5750,sku:'EXCEPTION-TAG-01',itemTitle:'Synthetic exception item',askingCents:2501,
      reference:'SYNTH-EXCEPTION-RCP',reason:'Reviewed the special one-item intake terms.',verified:true,
    }};
    assert.equal((await call('POST',inventory,exception,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,exception,outsider)).statusCode,404);
    for(const altered of [{agreementVersion:batchAgreement.version+1},{baseShareBps:6000},{agreementId:legacyWithoutTerms.id}]){
      assert.equal((await call('POST',inventory,{...exception,data:{...exception.data,...altered}})).statusCode,409);
    }
    const exceptionRace=await Promise.all([call('POST',inventory,exception),call('POST',inventory,exception)]);
    assert.deepEqual(exceptionRace.map(r=>r.statusCode).sort(),[200,201],exceptionRace.map(r=>r.body).join(' '));
    const exceptionReceipt=exceptionRace[0].json();
    assert.equal(exceptionReceipt.id,exceptionRace[1].json().id);
    const sampleStock=(await checked('GET',inventory)).records.find((r:IndustryRow)=>r.id===exceptionReceipt.data.stockId);
    assert.equal(sampleStock.status,'received');
    assert.equal(sampleStock.data.intakeSplitExceptionId,exceptionReceipt.id);
    assert.equal(sampleStock.data.consignorShareBps,5750);
    assert.equal(sampleStock.data.custodyTermsId,storedCustodyTerms.id);
    assert.equal(sampleStock.data.saleCents,null);
    assert.equal(sampleStock.data.settlementReference,null);
    assert.equal((await call('POST',inventory,{...exception,data:{...exception.data,reference:'SYNTH-EXCEPTION-DUP'}})).statusCode,409);
    assert.equal((await call('POST',inventory,{kind:'stock_item',title:'Ordinary duplicate',data:{
      ...stockData,consignorId:frozenParty.id,sku:'exception-tag-01',consignorShareBps:6025,
    }})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+sampleStock.id,{expectedVersion:sampleStock.version,data:{intakeSplitExceptionId:legacyWithoutTerms.id}})).statusCode,400);
    assert.equal((await call('PATCH',inventory+'/'+sampleStock.id,{expectedVersion:sampleStock.version,data:{sku:'OTHER'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+exceptionReceipt.id,{expectedVersion:exceptionReceipt.version,title:'Do not rewrite'})).statusCode,409);
    const floorException=await stage(inventory,sampleStock,'on_floor');
    assert.equal(floorException.data.consignorShareBps,5750);
    assert.equal(floorException.data.intakeSplitExceptionId,exceptionReceipt.id);
    const batchItem=(sku:string)=>({title:'Synthetic intake '+sku.toUpperCase(),sku,askingCents:2001,condition:'excellent',category:'Home'});
    const batchRequest=(reference:string,items:ReturnType<typeof batchItem>[],consignorShareBps=6025)=>({
      kind:'batch_intake',title:'Reviewed batch fixture',data:{consignorId:frozenParty.id,reference,consignorShareBps,
        rowsA:JSON.stringify(items.slice(0,4)),rowsB:JSON.stringify(items.slice(4)),verified:true},
    });
    const batchGood=batchRequest('BATCH-FIXTURE-001',[batchItem('BATCH-TAG-A'),batchItem('BATCH-TAG-B')]);
    assert.equal((await call('POST',inventory,batchGood,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,batchGood,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,batchRequest('BATCH-INTERNAL-DUP',[batchItem('SAME-SKU'),batchItem('same-sku')]))).statusCode,400);
    assert.equal((await call('POST',inventory,batchRequest('BATCH-CONFLICT',[batchItem('SHOULD-NOT-BE-RECEIVED'),batchItem('custody-legacy')]))).statusCode,409);
    assert.equal((await call('POST',inventory,batchRequest('BATCH-WRONG-SPLIT',[batchItem('WRONG-SPLIT-SKU')],6024))).statusCode,409);
    const beforeBatchIntake=await checked('GET',inventory);
    assert(!beforeBatchIntake.records.some((row:IndustryRow)=>row.data.sku==='SHOULD-NOT-BE-RECEIVED'||row.data.sku==='WRONG-SPLIT-SKU'));
    assert(!beforeBatchIntake.records.some((row:IndustryRow)=>row.data.reference==='BATCH-CONFLICT'));
    const intakeRace=await Promise.all([
      call('POST',inventory,batchGood),
      call('POST',inventory,batchRequest('batch-fixture-001',[batchItem('batch-tag-a'),batchItem('batch-tag-b')])),
    ]);
    assert.deepEqual(intakeRace.map(res=>res.statusCode).sort(),[200,201],intakeRace.map(res=>res.body).join(' '));
    const batchReceipt=intakeRace[0].json();
    assert.equal(batchReceipt.id,intakeRace[1].json().id);
    assert.equal(batchReceipt.data.itemCount,2);
    assert.equal(batchReceipt.data.agreementId,batchAgreement.id);
    assert.equal(batchReceipt.data.custodyTermsId,storedCustodyTerms.id);
    assert.equal((await call('POST',inventory,batchRequest('BATCH-FIXTURE-001',[batchItem('BATCH-TAG-C')]))).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+batchReceipt.id,{expectedVersion:batchReceipt.version,title:'Rewrite reviewed intake'})).statusCode,409);
    const batchReceiptRows=JSON.parse(batchReceipt.data.receiptRows) as Array<{id:string;sku:string;askingCents:number}>;
    const nativeBatchRead=(await checked('GET',inventory)).records as Array<IndustryRow & {kind:string}>;
    const batchStock=nativeBatchRead.filter(row=>row.kind==='stock_item'&&row.data.batchIntakeId===batchReceipt.id);
    assert.equal(batchStock.length,2);
    for(const line of batchReceiptRows){
      const stock=nativeBatchRead.find(row=>row.id===line.id)!;
      assert.equal(stock.status,'received');
      assert.equal(stock.data.sku,line.sku);
      assert.equal(stock.data.askingPriceCents,line.askingCents);
      assert.equal(stock.data.consignorShareBps,6025);
      assert.equal(stock.data.agreementId,batchAgreement.id);
      assert.equal(stock.data.custodyTermsId,storedCustodyTerms.id);
      assert.equal(stock.data.batchCondition,'excellent');
      assert.equal(stock.data.batchCategory,'Home');
      assert.equal(stock.data.saleCents,null);
      assert.equal(stock.data.settlementReference,null);
    }
    assert.equal((await call('POST',inventory,{kind:'stock_item',title:'Manual duplicate into batch lane',
      data:{...stockData,consignorId:frozenParty.id,sku:'batch-tag-a'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+legacyWithoutTerms.id,{expectedVersion:legacyWithoutTerms.version,data:{sku:'batch-tag-b'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+batchStock[0].id,{expectedVersion:batchStock[0].version,data:{sku:'BATCH-RENAMED'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+batchStock[0].id,{expectedVersion:batchStock[0].version,data:{batchCondition:'new'}})).statusCode,400);
    const checkedHandoffRows=batchStock.map((item,i)=>({id:item.id,version:item.version,result:i===0?'damaged':'present'}));
    const inspectBatch={kind:'intake_review',title:'Reviewed handoff fixture',data:{batchId:batchReceipt.id,batchVersion:batchReceipt.version,
      reference:'SYNTH-HANDOFF-01',observationsA:JSON.stringify(checkedHandoffRows),observationsB:'[]',verified:true}};
    assert.equal((await call('POST',inventory,inspectBatch,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,inspectBatch,outsider)).statusCode,404);
    for(const altered of [checkedHandoffRows.slice(0,1),[{...checkedHandoffRows[0],version:99999},checkedHandoffRows[1]]]){
      assert.equal((await call('POST',inventory,{...inspectBatch,data:{...inspectBatch.data,observationsA:JSON.stringify(altered)}})).statusCode,409);
    }
    const handoffResults=await Promise.all([call('POST',inventory,inspectBatch),call('POST',inventory,inspectBatch)]);
    assert.deepEqual(handoffResults.map(x=>x.statusCode).sort(),[200,201],handoffResults.map(x=>x.body).join(' '));
    const handoffReceipt=handoffResults[0].json();
    assert.equal(handoffReceipt.id,handoffResults[1].json().id);
    assert.equal(handoffReceipt.data.discrepancies,1);
    assert.equal((await call('POST',inventory,{...inspectBatch,data:{...inspectBatch.data,reference:'SYNTH-CANNOT-RESEAL'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+handoffReceipt.id,{expectedVersion:handoffReceipt.version,title:'Must not rewrite'})).statusCode,409);
    const reviewedNative=(await checked('GET',inventory)).records as Array<IndustryRow & {kind:string}>;
    assert.deepEqual(reviewedNative.find(r=>r.id===batchReceipt.id),batchReceipt);
    for(const item of batchStock)assert.deepEqual(reviewedNative.find(r=>r.id===item.id),item);
    const handoffAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,handoffReceipt.id),eq(activityFeed.action,'consignment_intake_handoff_reviewed')));
    assert.equal(handoffAudit.length,1);
    const damagedLine=batchStock[0],presentLine=batchStock[1];
    assert.equal((await call('PATCH',inventory+'/'+damagedLine.id,{expectedVersion:damagedLine.version,status:'on_floor'},
      coworker,staff.currentTenantId)).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+damagedLine.id,{expectedVersion:damagedLine.version,status:'on_floor'})).statusCode,409);
    const cleanStaged=await call('PATCH',inventory+'/'+presentLine.id,{expectedVersion:presentLine.version,status:'on_floor'},coworker,staff.currentTenantId);
    assert.equal(cleanStaged.statusCode,200,cleanStaged.body);
    const release={kind:'intake_floor_resolution',title:'Reviewed floor release after intake discrepancy',data:{
      handoffId:handoffReceipt.id,handoffVersion:handoffReceipt.version,stockId:damagedLine.id,stockVersion:damagedLine.version,
      expectedFinding:'damaged',reference:'SYNTH-FLOOR-RESOLVE-01',reason:'Verified exact original item and tag after physical inspection.',verified:true,
    }};
    assert.equal((await call('POST',inventory,release,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,release,outsider)).statusCode,404);
    for(const altered of [{stockVersion:damagedLine.version+1},{handoffVersion:handoffReceipt.version+1},{expectedFinding:'not_located'}])
      assert.equal((await call('POST',inventory,{...release,data:{...release.data,...altered}})).statusCode,409);
    const resolution=await Promise.all([call('POST',inventory,release),call('POST',inventory,release)]);
    assert.deepEqual(resolution.map(r=>r.statusCode).sort(),[200,201],resolution.map(r=>r.body).join(' '));
    assert.equal(resolution[0].json().id,resolution[1].json().id);
    const sealedResolution=resolution[0].json();
    assert.equal(sealedResolution.data.resultingVersion,damagedLine.version+1);
    assert.equal((await call('PATCH',inventory+'/'+sealedResolution.id,{expectedVersion:sealedResolution.version,title:'Do not rewrite'})).statusCode,409);
    assert.equal((await call('POST',inventory,{...release,data:{...release.data,reference:'SYNTH-CANNOT-RESOLVE-TWICE'}})).statusCode,409);
    const afterFloor=(await checked('GET',inventory)).records as IndustryRow[];
    const stagedBatchItem=afterFloor.find(r=>r.id===damagedLine.id)!;
    assert.equal(stagedBatchItem.status,'on_floor');
    assert.deepEqual(stagedBatchItem.data,damagedLine.data);
    assert.deepEqual(afterFloor.find(r=>r.id===handoffReceipt.id),handoffReceipt);
    assert.equal(stagedBatchItem.data.batchIntakeId,batchReceipt.id);
    assert.equal(stagedBatchItem.data.custodyTermsSnapshot,batchReceipt.data.custodyTermsSnapshot);
    const batchReceiptFinal=(await checked('GET',inventory)).records.find((r:IndustryRow)=>r.id===batchReceipt.id);
    assert.deepEqual(batchReceiptFinal,batchReceipt);
    const batchAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,batchReceipt.id),eq(activityFeed.action,'consignment_batch_intake_recorded')));
    assert.equal(batchAudit.length,1);
    assert.equal(batchAudit[0].userId,staff.id);

    const prepareCustody=async(title:string,sku=title)=>stage(inventory,await checked('POST',inventory,{
      kind:'stock_item',title,data:{...stockData,consignorId:cutoff.id,sku,consignorShareBps:6000},
    }),'on_floor');
    const departure=await prepareCustody('Awaiting pickup chair');
    const stockPath=inventory+'/'+departure.id;
    const notice={custodyCause:'expiry_reviewed',noticeSentOn:relative(-1,20),noticeReference:'SYNTH-NOTICE-1',pickupDueOn:relative(-1,25)};
    const withdraw={expectedVersion:departure.version,status:'withdrawn',data:notice};
    assert.equal((await call('PATCH',stockPath,withdraw,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('PATCH',stockPath,withdraw,outsider)).statusCode,404);
    const frozenCustody=await stage(inventory,departure,'withdrawn',notice);
    assert.equal((await call('PATCH',stockPath,{expectedVersion:frozenCustody.version,status:'sold',data:{saleDate:today,saleCents:1000}})).statusCode,409);
    const followPickup=(reference:string,lastReviewId:string|null=null)=>({
      kind:'pickup_queue_review',title:'Fixture internal follow-up',data:{
        stockId:departure.id,expectedVersion:frozenCustody.version,lastReviewId,nextCheckOn:today,
        outcome:'awaiting_pickup',reference,reason:'Reviewed the original notice and pickup desk records.',reviewed:true,
      },
    });
    const firstPickupReview=followPickup('PICKUP-QUEUE-001');
    assert.equal((await call('POST',inventory,firstPickupReview,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,firstPickupReview,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{
      ...firstPickupReview,data:{...firstPickupReview.data,expectedVersion:1},
    })).statusCode,409);
    assert.equal((await call('POST',inventory,{
      ...firstPickupReview,data:{...firstPickupReview.data,nextCheckOn:yesterday},
    })).statusCode,409);
    const firstPickupRace=await Promise.all([
      call('POST',inventory,firstPickupReview),
      call('POST',inventory,{...firstPickupReview,data:{...firstPickupReview.data,reference:'pickup-queue-001'}}),
    ]);
    assert.deepEqual(firstPickupRace.map(res=>res.statusCode).sort(),[200,201],firstPickupRace.map(res=>res.body).join(' '));
    const persistedPickupReview=firstPickupRace[0].json();
    assert.equal(firstPickupRace[1].json().id,persistedPickupReview.id);
    assert.equal(persistedPickupReview.data.pickupDueOn,notice.pickupDueOn);
    assert.equal(persistedPickupReview.data.noticeReference,notice.noticeReference);
    assert.equal(persistedPickupReview.data.reviewNumber,1);
    assert.equal(persistedPickupReview.data.reviewerId,staff.id);
    assert.equal((await call('POST',inventory,followPickup('PICKUP-QUEUE-STALE'))).statusCode,409);
    const nextPickup=followPickup('PICKUP-QUEUE-002',persistedPickupReview.id);
    const secondPickupReview=await checked('POST',inventory,{...nextPickup,data:{...nextPickup.data,outcome:'verify_documents'}});
    assert.equal(secondPickupReview.data.reviewNumber,2);
    assert.equal(secondPickupReview.data.outcome,'verify_documents');
    assert.equal((await call('PATCH',inventory+'/'+persistedPickupReview.id,{expectedVersion:persistedPickupReview.version,title:'Rewrite queue record'})).statusCode,409);
    const afterPickup=await checked('GET',inventory);
    assert.deepEqual(afterPickup.records.find((r:IndustryRow)=>r.id===departure.id),frozenCustody);
    const unprivilegedQueue=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert.equal(unprivilegedQueue.statusCode,200,unprivilegedQueue.body);
    assert(!unprivilegedQueue.json().records.some((r:IndustryRow)=>r.id===secondPickupReview.id));
    const queueAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,persistedPickupReview.id),eq(activityFeed.action,'consignment_pickup_followup_recorded')));
    assert.equal(queueAudit.length,1);
    assert.equal(queueAudit[0].userId,staff.id);

    const currentCustody=await checked('GET',inventory);
    assert.equal(currentCustody.records.find((r:IndustryRow)=>r.id===departure.id).status,'withdrawn');
    const handoff={handoffOn:today,handoffReference:'SYNTH-HANDOFF-2',handoffRecipient:'Charity desk receipt'};
    assert.equal((await call('PATCH',stockPath,{expectedVersion:frozenCustody.version,status:'donated',data:handoff})).statusCode,409);
    const authorized={expectedVersion:frozenCustody.version,status:'donated',data:{...handoff,donationAuthorization:'SYNTH-CONSENT-17'}};
    const duplicateDonation=await Promise.all([call('PATCH',stockPath,authorized),call('PATCH',stockPath,authorized)]);
    assert.deepEqual(duplicateDonation.map(r=>r.statusCode).sort(),[200,409],duplicateDonation.map(r=>r.body).join(' '));
    const donated=duplicateDonation.find(r=>r.statusCode===200)!.json();
    const completedPickup=followPickup('PICKUP-QUEUE-CLOSED',secondPickupReview.id);
    assert.equal((await call('POST',inventory,{...completedPickup,data:{...completedPickup.data,expectedVersion:donated.version}})).statusCode,409);
    assert.equal(donated.data.donationAuthorization,'SYNTH-CONSENT-17');
    assert.equal(donated.data.consignorShareBps,6000);
    assert.equal((await call('PATCH',stockPath,{expectedVersion:donated.version,data:{handoffReference:'REWRITE'}})).statusCode,409);
    const recall=await prepareCustody('Recalled stock pickup');
    const recalled=await stage(inventory,recall,'withdrawn',{...notice,custodyCause:'recall',noticeReference:'SYNTH-RECALL-110'});
    assert.equal((await call('PATCH',inventory+'/'+recall.id,{...authorized,expectedVersion:recalled.version})).statusCode,409);
    const collected=await stage(inventory,recalled,'picked_up',{...handoff,handoffReference:'SYNTH-PICKUP-110',handoffRecipient:'Owner handoff receipt'});
    assert.equal(collected.status,'picked_up');
    assert.equal(collected.data.donationAuthorization,undefined);

    const rec={kind:'pos_review',title:'POS review / synthetic',data:{sourceSha256:'a'.repeat(64),totalRows:2,reviewed:2,duplicates:0,conflicts:0,invalid:0,unresolved:0,saleBasisCents:10001,refundBasisCents:2000}};
    const concurrent=await Promise.all([call('POST',inventory,rec),call('POST',inventory,rec)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201],concurrent.map(r=>r.body).join(' '));
    const receipt=concurrent[0].json();
    assert.equal(receipt.id,concurrent[1].json().id);
    const drift=await call('POST',inventory,{...rec,data:{...rec.data,refundBasisCents:1000}});
    assert.equal(drift.statusCode,409,drift.body);
    const editReceipt=await call('PATCH',inventory+'/'+receipt.id,{expectedVersion:receipt.version,title:'Rewrite receipt'});
    assert.equal(editReceipt.statusCode,409,editReceipt.body);
    const viewerReceipts=await call('GET',inventory,undefined,viewer,staff.currentTenantId);
    assert.equal(viewerReceipts.statusCode,200,viewerReceipts.body);
    assert(!viewerReceipts.json().records.some((r:IndustryRow)=>r.id===receipt.id));
    const otherReceipt=await call('POST',inventory,rec,outsider);
    assert.equal(otherReceipt.statusCode,201,otherReceipt.body);
    assert.notEqual(otherReceipt.json().id,receipt.id);
    const proof={kind:'pos_evidence_review',title:'Normalized register evidence',data:{
      sourceSha256:rec.data.sourceSha256,mappingVersion:'normalized-pos-v1',evidenceA:'M+00002sU+000000D+000000C+000000',
      evidenceB:'',evidenceC:'',evidenceD:'',totalRows:4,reviewed:1,duplicates:1,conflicts:1,invalid:0,unresolved:1,saleBasisCents:100,refundBasisCents:0,
    }};
    assert.equal((await call('POST',inventory,proof,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,{...proof,data:{...proof.data,saleBasisCents:101}})).statusCode,400);
    const durable=await Promise.all([call('POST',inventory,proof),call('POST',inventory,proof)]);
    assert.deepEqual(durable.map(r=>r.statusCode).sort(),[200,201],durable.map(r=>r.body).join(' '));
    const storedProof=durable[0].json();
    assert.equal(storedProof.id,durable[1].json().id);
    assert.notEqual(storedProof.id,receipt.id);
    assert.deepEqual(storedProof.data,proof.data);
    const different=await call('POST',inventory,{...proof,data:{...proof.data,evidenceA:'M+00002sA+000000D+000000C+000000'}});
    assert.equal(different.statusCode,409,different.body);
    assert.equal((await call('PATCH',inventory+'/'+storedProof.id,{expectedVersion:storedProof.version,title:'rewrite'})).statusCode,409);
    const refreshed=await checked('GET',inventory);
    assert.deepEqual(refreshed.records.find((r:IndustryRow)=>r.id===storedProof.id),storedProof);
    const staffRead=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert(!staffRead.json().records.some((r:IndustryRow)=>r.id===storedProof.id));
    const outsiderRead=await call('GET',inventory,undefined,outsider);
    assert(!outsiderRead.json().records.some((r:IndustryRow)=>r.id===storedProof.id));
    const newlyKnown=await prepareCustody('Previously missing POS fixture','POS-NOW-KNOWN');
    const unknownPacket={kind:'pos_unknown_resolution',title:'Reviewed missing SKU fixture',data:{
      sourceId:storedProof.id,sourceSha256:storedProof.data.sourceSha256,rowNumber:3,stockId:newlyKnown.id,
      expectedVersion:newlyKnown.version,observedSku:'POS-NOW-KNOWN',reference:'UNKNOWN-POS-EVIDENCE-01',
      reason:'Original file fingerprint and newly received tag match.',reviewed:true,
    }};
    assert.equal((await call('POST',inventory,unknownPacket,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,unknownPacket,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,unknownPacket,outsider)).statusCode,404);
    for(const patch of [{rowNumber:2},{rowNumber:4},{sourceSha256:'b'.repeat(64)},{expectedVersion:newlyKnown.version-1},
      {observedSku:'POS-TAG-ALIAS'}]){
      const denied=await call('POST',inventory,{...unknownPacket,data:{...unknownPacket.data,...patch}});
      assert.equal(denied.statusCode,409,denied.body);
    }
    const heldUnknown=await stage(inventory,await prepareCustody('Held POS identity fixture','POS-HELD-TAG'),'held');
    const reserveDenied=await call('POST',inventory,{...unknownPacket,data:{...unknownPacket.data,stockId:heldUnknown.id,
      observedSku:'POS-HELD-TAG',expectedVersion:heldUnknown.version}});
    assert.equal(reserveDenied.statusCode,409,reserveDenied.body);
    const collision=await prepareCustody('Duplicate POS barcode fixture A','POS-COLLISION');
    await prepareCustody('Duplicate POS barcode fixture B','pos-collision');
    const collisionDenied=await call('POST',inventory,{...unknownPacket,data:{...unknownPacket.data,stockId:collision.id,
      observedSku:'POS-COLLISION',expectedVersion:collision.version}});
    assert.equal(collisionDenied.statusCode,409,collisionDenied.body);
    assert.match(collisionDenied.body,/ambiguous/);
    const resolveRace=await Promise.all([
      call('POST',inventory,unknownPacket),
      call('POST',inventory,{...unknownPacket,data:{...unknownPacket.data,reference:'unknown-pos-evidence-01',observedSku:'pos-now-known'}}),
    ]);
    assert.deepEqual(resolveRace.map(result=>result.statusCode).sort(),[200,201],resolveRace.map(result=>result.body).join(' '));
    const savedUnknownResolution=resolveRace[0].json();
    assert.equal(resolveRace[1].json().id,savedUnknownResolution.id);
    assert.equal(savedUnknownResolution.data.observedSku,'POS-NOW-KNOWN');
    assert.equal(savedUnknownResolution.data.originalDisposition,'missing_sku');
    assert.equal(savedUnknownResolution.data.stageAtReview,'on_floor');
    assert.equal(savedUnknownResolution.data.reviewerId,staff.id);
    assert.equal((await call('POST',inventory,{...unknownPacket,data:{...unknownPacket.data,reference:'SECOND-UNKNOWN-RESOLUTION'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+savedUnknownResolution.id,{expectedVersion:savedUnknownResolution.version,title:'Rewrite resolution'})).statusCode,409);
    const completeUnknownReview=(await checked('GET',inventory)).records as IndustryRow[];
    assert.deepEqual(completeUnknownReview.find(item=>item.id===storedProof.id),storedProof);
    assert.deepEqual(completeUnknownReview.find(item=>item.id===newlyKnown.id),newlyKnown);
    const memberUnknownView=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert(!memberUnknownView.json().records.some((item:IndustryRow)=>item.id===savedUnknownResolution.id));
    const unknownAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,savedUnknownResolution.id),eq(activityFeed.action,'consignment_pos_unknown_sku_resolved')));
    assert.equal(unknownAudit.length,1);
    assert.equal(unknownAudit[0].userId,staff.id);

    const cartA=await stage(inventory,await prepareCustody('Cart lamp'),'held');
    const cartB=await stage(inventory,await prepareCustody('Cart vase'),'held');
    const entries=[cartA,cartB].map(row=>({id:row.id,version:row.version,askingCents:Number(row.data.askingPriceCents)}));
    const cart={kind:'recorded_cart',title:'Record cash checkout',data:{
      tenderReference:'SYNTH-OUTSIDE-CASH-28',tenderMethod:'cash',recordedOn:today,itemRefs:JSON.stringify(entries),
      externalTaxCents:123,recordedTenderCents:19_123,
    }};
    assert.equal((await call('POST',inventory,cart,coworker,staff.currentTenantId)).statusCode,409);
    assert.equal((await call('POST',inventory,cart,outsider)).statusCode,404);
    assert.equal((await call('POST',inventory,{...cart,data:{...cart.data,recordedTenderCents:19_122}})).statusCode,409);
    const badSecond=await call('POST',inventory,{...cart,data:{...cart.data,itemRefs:JSON.stringify([
      entries[0],{...entries[1],version:entries[1].version-1},
    ])}});
    assert.equal(badSecond.statusCode,409,badSecond.body);
    const before=await checked('GET',inventory);
    assert.equal(before.records.find((r:IndustryRow)=>r.id===cartA.id).status,'held');
    assert.equal(before.records.find((r:IndustryRow)=>r.id===cartB.id).status,'held');
    assert(!before.records.some((r:IndustryRow)=>r.data.tenderReference===cart.data.tenderReference));
    const originalCheckoutRecovery=inventory+'/checkout-recovery';
    assert.equal((await call('POST',originalCheckoutRecovery,cart.data)).statusCode,404);
    const attempts=await Promise.all([call('POST',inventory,cart),call('POST',inventory,cart)]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201],attempts.map(r=>r.body).join(' '));
    const checkout=attempts[0].json();
    assert.equal(checkout.id,attempts[1].json().id);
    assert.equal(checkout.data.proceedsCents,19_000);
    assert.equal(checkout.data.recordedTenderCents,19_123);
    assert.equal(JSON.parse(checkout.data.receiptLines).length,2);
    const exactOriginal=await call('POST',originalCheckoutRecovery,cart.data);
    assert.equal(exactOriginal.statusCode,200,exactOriginal.body);
    assert.equal(exactOriginal.headers['cache-control'],'private, no-store');
    assert.deepEqual(exactOriginal.json(),{id:checkout.id,tenderReference:cart.data.tenderReference});
    assert.equal((await call('POST',originalCheckoutRecovery,cart.data,coworker,staff.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',originalCheckoutRecovery,cart.data,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',originalCheckoutRecovery,cart.data,outsider)).statusCode,404);
    assert.equal((await call('POST',originalCheckoutRecovery,{...cart.data,externalTaxCents:124,recordedTenderCents:19_124})).statusCode,404);
    assert.equal((await call('POST',originalCheckoutRecovery,{...cart.data,itemRefs:JSON.stringify([
      entries[0],{...entries[1],version:entries[1].version+1},
    ])})).statusCode,404);
    const altered=await call('POST',inventory,{...cart,data:{...cart.data,externalTaxCents:124,recordedTenderCents:19_124}});
    assert.equal(altered.statusCode,409,altered.body);
    assert.equal((await call('PATCH',inventory+'/'+checkout.id,{expectedVersion:checkout.version,title:'Rewrite receipt'})).statusCode,409);
    const after=await checked('GET',inventory);
    for(const item of [cartA,cartB]){
      const savedLine=after.records.find((r:IndustryRow)=>r.id===item.id);
      assert.equal(savedLine.status,'sold');
      assert.equal(savedLine.data.checkoutReceiptId,checkout.id);
      assert.equal(savedLine.data.consignorShareBps,item.data.consignorShareBps);
      assert.equal(savedLine.data.saleCents,item.data.askingPriceCents);
      assert.equal(savedLine.data.holdUntil,undefined);
    }
    assert.equal(after.records.filter((r:IndustryRow)=>r.data.tenderReference===cart.data.tenderReference).length,1);
    const posWire='M+'+(9500).toString(36).padStart(6,'0')+'M+'+(9500).toString(36).padStart(6,'0')+
      'M-'+(100).toString(36).padStart(6,'0')+'U+000000';
    const linkableEvidence={kind:'pos_evidence_review',title:'POS matched basis fixture',data:{
      sourceSha256:'e'.repeat(64),mappingVersion:'normalized-pos-v1',evidenceA:posWire,evidenceB:'',evidenceC:'',evidenceD:'',
      totalRows:4,reviewed:3,duplicates:0,conflicts:0,invalid:0,unresolved:1,saleBasisCents:19000,refundBasisCents:100,
    }};
    const sourceForLink=await checked('POST',inventory,linkableEvidence);
    const alternateSourceForLink=await checked('POST',inventory,{
      ...linkableEvidence,data:{...linkableEvidence.data,sourceSha256:'d'.repeat(64)},
    });
    const soldLinkA=after.records.find((r:IndustryRow)=>r.id===cartA.id) as IndustryRow;
    const soldLinkB=after.records.find((r:IndustryRow)=>r.id===cartB.id) as IndustryRow;
    const linkPacket={kind:'pos_sale_association',title:'Attested association fixture',data:{
      sourceId:sourceForLink.id,sourceSha256:sourceForLink.data.sourceSha256,rowNumber:2,
      stockId:soldLinkA.id,expectedVersion:soldLinkA.version,sourceSku:String(soldLinkA.data.sku),sourceSaleOn:today,
      externalReference:String(checkout.data.tenderReference),reason:'Verified original POS file fingerprint and receipt.',reviewed:true,
    }};
    assert.equal((await call('POST',inventory,linkPacket,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,linkPacket,outsider)).statusCode,404);
    for(const patch of [{rowNumber:4},{rowNumber:5},{sourceSha256:'a'.repeat(64)},{sourceSaleOn:yesterday},
      {sourceSku:'UNRELATED-SKU'},{externalReference:'NOT-THE-ORIGINAL'},{expectedVersion:soldLinkA.version-1}]){
      const wrong=await call('POST',inventory,{...linkPacket,data:{...linkPacket.data,...patch}});
      assert.equal(wrong.statusCode,409,wrong.body);
    }
    const assocRace=await Promise.all([
      call('POST',inventory,linkPacket),
      call('POST',inventory,{...linkPacket,data:{...linkPacket.data,sourceSku:String(soldLinkA.data.sku).toLowerCase()}}),
    ]);
    assert.deepEqual(assocRace.map(r=>r.statusCode).sort(),[200,201],assocRace.map(r=>r.body).join(' '));
    const association=assocRace[0].json();
    assert.equal(association.id,assocRace[1].json().id);
    assert.equal(association.data.checkoutId,checkout.id);
    assert.equal(association.data.basisCents,9500);
    const reuseRow=await call('POST',inventory,{...linkPacket,data:{...linkPacket.data,stockId:soldLinkB.id,
      expectedVersion:soldLinkB.version,sourceSku:String(soldLinkB.data.sku)}});
    assert.equal(reuseRow.statusCode,409,reuseRow.body);
    const reuseSale=await call('POST',inventory,{...linkPacket,data:{...linkPacket.data,sourceId:alternateSourceForLink.id,
      sourceSha256:alternateSourceForLink.data.sourceSha256,rowNumber:3}});
    assert.equal(reuseSale.statusCode,409,reuseSale.body);
    assert.equal((await call('PATCH',inventory+'/'+association.id,{expectedVersion:association.version,title:'Rewrite link'})).statusCode,409);
    const withAssociation=await checked('GET',inventory);
    assert.deepEqual(withAssociation.records.find((r:IndustryRow)=>r.id===sourceForLink.id),sourceForLink);
    assert.deepEqual(withAssociation.records.find((r:IndustryRow)=>r.id===soldLinkA.id),soldLinkA);
    assert.deepEqual(withAssociation.records.find((r:IndustryRow)=>r.id===soldLinkB.id),soldLinkB);
    assert.deepEqual(withAssociation.records.find((r:IndustryRow)=>r.id===checkout.id),checkout);
    const linkAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,association.id),eq(activityFeed.action,'consignment_pos_sale_associated')));
    assert.equal(linkAudit.length,1);
    assert.equal(linkAudit[0].userId,staff.id);

    const reportedBack=await call('PATCH',inventory+'/'+cartA.id,{expectedVersion:cartA.version+1,status:'sale_returned',data:{
      returnDate:today,saleReceiptReference:'ANOTHER-SALE',refundReceiptReference:'CART-REFUND-1',refundedItemCents:9500,returnDisposition:'quarantine',
    }});
    assert.equal(reportedBack.statusCode,409,reportedBack.body);
    const partialCartA=await stage(inventory,await prepareCustody('Return basket first item'),'held');
    const partialCartB=await stage(inventory,await prepareCustody('Return basket untouched item'),'held');
    const untaxedReturnBasket=await checked('POST',inventory,{...cart,data:{
      ...cart.data,tenderReference:'PARTIAL-ORIGINAL-BASKET',externalTaxCents:0,recordedTenderCents:19000,
      itemRefs:JSON.stringify([partialCartA,partialCartB].map(item=>({id:item.id,version:item.version,askingCents:9500}))),
    }});
    const untaxedStockBefore=(await checked('GET',inventory)).records as IndustryRow[];
    const originalLineA=untaxedStockBefore.find(row=>row.id===partialCartA.id)!;
    const originalLineB=untaxedStockBefore.find(row=>row.id===partialCartB.id)!;
    const externalLineReturn={kind:'checkout_line_return',title:'Exact basket line return fixture',data:{
      checkoutId:untaxedReturnBasket.id,stockId:originalLineA.id,expectedVersion:originalLineA.version,
      originalReference:'PARTIAL-ORIGINAL-BASKET',refundReference:'PARTIAL-REFUND-LINE-01',
      returnDate:today,refundedItemCents:9500,disposition:'quarantine',reason:'Verified original receipt and actual external refund.',reviewed:true,
    }};
    assert.equal((await call('POST',inventory,externalLineReturn,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,externalLineReturn,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,externalLineReturn,outsider)).statusCode,404);
    const taxedReturn=await call('POST',inventory,{...externalLineReturn,data:{...externalLineReturn.data,
      checkoutId:checkout.id,stockId:cartA.id,expectedVersion:cartA.version+1,originalReference:checkout.data.tenderReference,
    }});
    assert.equal(taxedReturn.statusCode,409,taxedReturn.body);
    assert.match(taxedReturn.body,/taxed basket/);
    for(const patch of [{originalReference:'WRONG-BASKET'},{refundedItemCents:9499},{expectedVersion:originalLineA.version-1},
      {returnDate:relative(-2,1)},{stockId:cartB.id},{refundReference:'EXTERNAL-REFUND-X'}]){
      const rejectedLine=await call('POST',inventory,{...externalLineReturn,data:{...externalLineReturn.data,...patch}});
      assert.equal(rejectedLine.statusCode,409,rejectedLine.body);
    }
    const legacyBypass=await call('PATCH',inventory+'/'+originalLineA.id,{expectedVersion:originalLineA.version,status:'sale_returned',data:{
      returnDate:today,saleReceiptReference:'PARTIAL-ORIGINAL-BASKET',refundReceiptReference:'OTHER-NATIVE-BYPASS',
      refundedItemCents:9500,returnDisposition:'quarantine',
    }});
    assert.equal(legacyBypass.statusCode,409,legacyBypass.body);
    const lineReturnRace=await Promise.all([call('POST',inventory,externalLineReturn),call('POST',inventory,externalLineReturn)]);
    assert.deepEqual(lineReturnRace.map(r=>r.statusCode).sort(),[200,201],lineReturnRace.map(r=>r.body).join(' '));
    const savedLineReturn=lineReturnRace[0].json();
    assert.equal(lineReturnRace[1].json().id,savedLineReturn.id);
    assert.equal(savedLineReturn.data.basketSize,2);
    assert.equal(savedLineReturn.data.consignorShareReversalCents,5700);
    assert.equal(savedLineReturn.data.shopShareReversalCents,3800);
    assert.equal((await call('POST',inventory,{...externalLineReturn,data:{...externalLineReturn.data,
      stockId:originalLineB.id,expectedVersion:originalLineB.version,
    }})).statusCode,409);
    assert.equal((await call('POST',inventory,{...externalLineReturn,data:{...externalLineReturn.data,
      refundReference:'PARTIAL-SECOND-REFUND',
    }})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+savedLineReturn.id,{expectedVersion:savedLineReturn.version,title:'Rewrite receipt line return'})).statusCode,409);
    const afterLineReturn=(await checked('GET',inventory)).records as IndustryRow[];
    const changedNativeLine=afterLineReturn.find(row=>row.id===originalLineA.id)!;
    assert.equal(changedNativeLine.status,'sale_returned');
    assert.equal(changedNativeLine.data.returnReceiptId,savedLineReturn.id);
    assert.equal(changedNativeLine.data.saleCents,originalLineA.data.saleCents);
    assert.equal(changedNativeLine.data.returnConsignorCents,5700);
    assert.deepEqual(afterLineReturn.find(row=>row.id===originalLineB.id),originalLineB);
    assert.deepEqual(afterLineReturn.find(row=>row.id===untaxedReturnBasket.id),untaxedReturnBasket);
    assert.deepEqual(afterLineReturn.find(row=>row.id===statement.id),statement);
    const returnLineAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,savedLineReturn.id),eq(activityFeed.action,'consignment_checkout_line_return_recorded')));
    assert.equal(returnLineAudit.length,1);
    assert.equal(returnLineAudit[0].userId,staff.id);

    const medium={kind:'return_medium_review',title:'Reviewed original refund medium',data:{returnId:savedLineReturn.id,
      returnVersion:savedLineReturn.version,cents:9500,refundReference:savedLineReturn.data.refundReference,
      medium:'unresolved',evidenceReference:'SYNTH-MEDIUM-REVIEW',reason:'Reviewed original refund source; medium not yet known.',
      priorReviewId:null,reviewed:true}};
    const independentMedium=(command:Payload)=>call('POST',inventory,command,independentReviewer,staff.currentTenantId);
    assert.equal((await call('POST',inventory,medium)).statusCode,409);
    assert.equal((await call('POST',inventory,medium,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,medium,outsider)).statusCode,404);
    for(const mismatch of [{cents:9501},{refundReference:'UNKNOWN-REFUND'},{returnVersion:savedLineReturn.version+1}]){
      const incorrect=await independentMedium({...medium,data:{...medium.data,...mismatch}});
      assert.equal(incorrect.statusCode,409,incorrect.body);
    }
    const firstMedium=await Promise.all([independentMedium(medium),independentMedium(medium)]);
    assert.deepEqual(firstMedium.map(r=>r.statusCode).sort(),[200,201],firstMedium.map(r=>r.body).join(' '));
    const previousMedium=firstMedium[0].json();
    const resolveMedium={...medium,data:{...medium.data,medium:'documented_external_store_credit',
      priorReviewId:previousMedium.id,evidenceReference:'SYNTH-OUTSIDE-PROOF-02'}};
    assert.equal((await independentMedium({...resolveMedium,data:{...resolveMedium.data,priorReviewId:null}})).statusCode,409);
    const resolvedMedium=await independentMedium(resolveMedium);
    assert.equal(resolvedMedium.statusCode,201,resolvedMedium.body);
    assert.equal(resolvedMedium.json().data.creditIssued,false);
    assert.equal(resolvedMedium.json().data.fundsMoved,false);
    assert.equal((await independentMedium({...resolveMedium,data:{...resolveMedium.data,evidenceReference:'SYNTH-CANNOT-RESOLVE-TWICE'}})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+previousMedium.id,{expectedVersion:previousMedium.version,title:'No rewriting'},
      independentReviewer,staff.currentTenantId)).statusCode,409);
    const staffMediumList=await call('GET',inventory,undefined,coworker,staff.currentTenantId);
    assert.equal(staffMediumList.statusCode,200,staffMediumList.body);
    assert.ok(!staffMediumList.json().records.some((row:IndustryRow)=>row.id===previousMedium.id||row.id===resolvedMedium.json().id));
    const afterMedium=(await checked('GET',inventory)).records as IndustryRow[];
    for(const native of [savedLineReturn,changedNativeLine,untaxedReturnBasket,statement])
      assert.deepEqual(afterMedium.find(r=>r.id===native.id),native);
    const drawerPath=inventory+'/cash-shift';
    const drawerId='d3200000-0000-4000-8000-000000000001';
    const cashierRequest=(method:'GET'|'POST'|'PATCH',url:string,payload?:Payload)=>call(method,url,payload,coworker,staff.currentTenantId);
    const opening={shiftId:drawerId,openingCents:1000,verified:true};
    const openDenied=await call('POST',drawerPath+'/open',opening,viewer,staff.currentTenantId);
    assert.equal(openDenied.statusCode,403,openDenied.body);
    const opens=await Promise.all([cashierRequest('POST',drawerPath+'/open',opening),cashierRequest('POST',drawerPath+'/open',opening)]);
    assert.deepEqual(opens.map(res=>res.statusCode).sort(),[200,201],opens.map(res=>res.body).join(' '));
    assert.equal(opens[0].json().id,drawerId);
    assert.equal((await cashierRequest('POST',drawerPath+'/open',{...opening,shiftId:'d3200000-0000-4000-8000-000000000002'})).statusCode,409);
    const blindState=await cashierRequest('GET',drawerPath);
    assert.equal(blindState.statusCode,200,blindState.body);
    assert.equal(blindState.headers['cache-control'],'no-store');
    assert.deepEqual(blindState.json(),{active:{id:drawerId,shiftOn:today,openingCents:1000},lastClose:null});
    assert.deepEqual((await call('GET',drawerPath)).json(),{active:null,lastClose:null});
    async function drawerItem(title:string){
      const received=await prepareCustody(title);
      const res=await cashierRequest('PATCH',inventory+'/'+received.id,{expectedVersion:received.version,status:'held'});
      assert.equal(res.statusCode,200,res.body);
      return res.json() as IndustryRow;
    }
    const linkedStock=await drawerItem('Drawer linked cash');
    const outsideStock=await drawerItem('Drawer unlinked cash');
    const cardStock=await drawerItem('Drawer outside card');
    const lateStock=await drawerItem('Drawer late cash');
    function taggedTender(item:IndustryRow,reference:string,method='cash',shift:string|null=drawerId){
      return {kind:'recorded_cart',title:'Cash-shift fixture receipt',data:{
        tenderReference:reference,tenderMethod:method,recordedOn:today,
        itemRefs:JSON.stringify([{id:item.id,version:item.version,askingCents:9500}]),
        externalTaxCents:125,recordedTenderCents:9625,...(shift?{drawerShiftId:shift}:{}),
      }};
    }
    const linkedCash=taggedTender(linkedStock,'DRAWER-CASH-001');
    assert.equal((await call('POST',inventory,linkedCash)).statusCode,409);
    const unsafeCard=await cashierRequest('POST',inventory,taggedTender(cardStock,'DRAWER-CARD-001','external_card'));
    assert.equal(unsafeCard.statusCode,400,unsafeCard.body);
    for(const command of [linkedCash,taggedTender(outsideStock,'DRAWER-OUTSIDE-001','cash',null),taggedTender(cardStock,'DRAWER-CARD-001','external_card',null)]){
      const result=await cashierRequest('POST',inventory,command);
      assert.equal(result.statusCode,201,result.body);
    }
    const savedLinked=(await cashierRequest('POST',inventory,linkedCash)).json();
    assert.equal(savedLinked.data.drawerShiftId,drawerId);
    const alteredLink=await cashierRequest('POST',inventory,taggedTender(linkedStock,'DRAWER-CASH-001','cash',null));
    assert.equal(alteredLink.statusCode,409,alteredLink.body);
    assert.equal((await cashierRequest('GET',drawerPath)).json().active.expectedCents,undefined);
    const countedDrawer={countedCents:10619,note:'Blind counted cash at shift end.',verified:true};
    const drawerClosePath=drawerPath+'/'+drawerId+'/close';
    assert.equal((await call('POST',drawerClosePath,countedDrawer)).statusCode,404);
    assert.equal((await call('POST',drawerClosePath,countedDrawer,outsider)).statusCode,404);
    const closeRace=await Promise.all([cashierRequest('POST',drawerClosePath,countedDrawer),cashierRequest('POST',drawerClosePath,countedDrawer)]);
    assert.deepEqual(closeRace.map(res=>res.statusCode).sort(),[200,201],closeRace.map(res=>res.body).join(' '));
    const blindClose=closeRace[0].json();
    assert.equal(blindClose.id,closeRace[1].json().id);
    assert.equal(blindClose.receiptCount,1);
    assert.equal(blindClose.recordedCashCents,9625);
    assert.equal(blindClose.expectedCents,10625);
    assert.equal(blindClose.countedCents,10619);
    assert.equal(blindClose.varianceCents,-6);
    assert.match(blindClose.receiptDigest,/^[a-f0-9]{64}$/);
    assert.equal((await cashierRequest('POST',drawerClosePath,{...countedDrawer,countedCents:10625})).statusCode,409);
    assert.equal((await cashierRequest('POST',inventory,taggedTender(lateStock,'DRAWER-LATE-001'))).statusCode,409);
    assert.equal((await cashierRequest('POST',inventory,linkedCash)).json().id,savedLinked.id);
    assert.deepEqual((await cashierRequest('GET',drawerPath)).json(),{active:null,lastClose:blindClose});
    assert.deepEqual((await call('GET',drawerPath)).json(),{active:null,lastClose:null});
    const drawerAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,blindClose.id),eq(activityFeed.action,'consignment_cash_shift_blind_closed')));
    assert.equal(drawerAudit.length,1);
    assert.equal(drawerAudit[0].userId,coworker.id);
    const drawerReviews=inventory+'/drawer-discrepancies';
    const reviewsBefore=await call('GET',drawerReviews);
    assert.equal(reviewsBefore.statusCode,200,reviewsBefore.body);
    assert.equal(reviewsBefore.headers['cache-control'],'no-store');
    const openDiscrepancy=reviewsBefore.json().records.find((entry:{id:string})=>entry.id===blindClose.id);
    assert.equal(openDiscrepancy.closed.cashierId,coworker.id);
    assert.equal(openDiscrepancy.closed.varianceCents,-6);
    assert.equal(openDiscrepancy.canReview,true);
    assert.equal(openDiscrepancy.review,null);
    assert.equal((await cashierRequest('GET',drawerReviews)).statusCode,403);
    assert.equal((await call('GET',drawerReviews,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.deepEqual((await call('GET',drawerReviews,undefined,outsider)).json().records,[]);
    const drawerManagerReview={closeId:blindClose.id,expectedVersion:1,expectedCents:10625,countedCents:10619,varianceCents:-6,
      receiptDigest:blindClose.receiptDigest,outcome:'unexplained',reference:'DRAWER-REVIEW-001',
      reason:'Independently reviewed exact signed cashier count and linked receipt digest.',reviewed:true};
    assert.equal((await cashierRequest('POST',drawerReviews,drawerManagerReview)).statusCode,403);
    assert.equal((await call('POST',drawerReviews,drawerManagerReview,outsider)).statusCode,404);
    for(const patch of [{expectedVersion:2},{receiptDigest:'c'.repeat(64)},{countedCents:10618,varianceCents:-7}]){
      const wrong=await call('POST',drawerReviews,{...drawerManagerReview,...patch});
      assert.equal(wrong.statusCode,409,wrong.body);
    }
    const reviewedDrawer=await Promise.all([
      call('POST',drawerReviews,drawerManagerReview),
      call('POST',drawerReviews,{...drawerManagerReview,reference:'drawer-review-001'}),
    ]);
    assert.deepEqual(reviewedDrawer.map(r=>r.statusCode).sort(),[200,201],reviewedDrawer.map(r=>r.body).join(' '));
    const managerReviewedDrawer=reviewedDrawer[0].json();
    assert.equal(managerReviewedDrawer.id,reviewedDrawer[1].json().id);
    assert.equal(managerReviewedDrawer.reviewerId,staff.id);
    assert.equal(managerReviewedDrawer.cashierId,coworker.id);
    assert.equal((await call('POST',drawerReviews,{...drawerManagerReview,reference:'SECOND-EXPLANATION'},
      independentReviewer,staff.currentTenantId)).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+managerReviewedDrawer.id,{expectedVersion:1,title:'Rewrite drawer variance'})).statusCode,404);
    const preservedDrawer=(await cashierRequest('GET',drawerPath)).json().lastClose;
    assert.deepEqual(preservedDrawer,blindClose);
    const reviewedView=(await call('GET',drawerReviews)).json().records.find((entry:{id:string})=>entry.id===blindClose.id);
    assert.equal(reviewedView.canReview,false);
    assert.equal(reviewedView.review.id,managerReviewedDrawer.id);

    const selfShift='d3200000-0000-4000-8000-000000000004';
    await checked('POST',drawerPath+'/open',{shiftId:selfShift,openingCents:2000,verified:true});
    const selfClose=await checked('POST',drawerPath+'/'+selfShift+'/close',{
      countedCents:1990,note:'Counted manager drawer independently.',verified:true,
    });
    const selfAttest={...drawerManagerReview,closeId:selfClose.id,expectedCents:2000,countedCents:1990,varianceCents:-10,
      receiptDigest:selfClose.receiptDigest,reference:'DRAWER-MANAGER-SELF'};
    const selfDenied=await call('POST',drawerReviews,selfAttest);
    assert.equal(selfDenied.statusCode,409,selfDenied.body);
    assert.match(selfDenied.body,/different manager/);
    const balancedShift='d3200000-0000-4000-8000-000000000005';
    await checked('POST',drawerPath+'/open',{shiftId:balancedShift,openingCents:1000,verified:true});
    const balancedClose=await checked('POST',drawerPath+'/'+balancedShift+'/close',{
      countedCents:1000,note:'Balanced second manager drawer.',verified:true,
    });
    const balancedAttempt=await call('POST',drawerReviews,{...drawerManagerReview,closeId:balancedClose.id,
      receiptDigest:balancedClose.receiptDigest,reference:'DRAWER-BALANCED-REVIEW'},independentReviewer,staff.currentTenantId);
    assert.equal(balancedAttempt.statusCode,409,balancedAttempt.body);
    assert(!(await call('GET',drawerReviews)).json().records.some((entry:{id:string})=>entry.id===balancedClose.id));
    const discrepancyAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,managerReviewedDrawer.id),eq(activityFeed.action,'consignment_cash_drawer_discrepancy_reviewed')));
    assert.equal(discrepancyAudit.length,1);
    assert.equal(discrepancyAudit[0].userId,staff.id);

    const sourceReview=inventory+'/drawer-source-review';
    const archiveList=await call('GET',sourceReview);
    assert.equal(archiveList.statusCode,200,archiveList.body);
    assert.equal(archiveList.headers['cache-control'],'no-store');
    assert(archiveList.json().records.some((entry:{id:string})=>entry.id===balancedClose.id));
    const exactDrawer=sourceReview+'/'+blindClose.id+'?version=1';
    assert.equal((await cashierRequest('GET',sourceReview)).statusCode,403);
    assert.equal((await call('GET',exactDrawer,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',exactDrawer,undefined,outsider)).statusCode,404);
    assert.equal((await call('GET',sourceReview+'/'+blindClose.id+'?version=2')).statusCode,409);
    const verifiedSource=await call('GET',exactDrawer);
    assert.equal(verifiedSource.statusCode,200,verifiedSource.body);
    assert.equal(verifiedSource.json().proof.status,'verified');
    assert.deepEqual(verifiedSource.json().proof.lines,[{id:savedLinked.id,recordedOn:today,tenderReference:'DRAWER-CASH-001',cents:9625}]);
    assert.equal(verifiedSource.json().archive.archive.countedCents,10619);
    assert.equal(verifiedSource.json().archive.archive.receiptDigest,blindClose.receiptDigest);
    assert.equal(archiveList.json().records.find((entry:{id:string})=>entry.id===blindClose.id).archive.receiptDigest,undefined);
    assert.equal(verifiedSource.json().archive.archive.note,undefined);
    assert.equal(verifiedSource.json().archive.archive.cashierId,undefined);
    const balancedSource=await call('GET',sourceReview+'/'+balancedClose.id+'?version=1');
    assert.equal(balancedSource.json().proof.status,'verified');
    assert.deepEqual(balancedSource.json().proof.lines,[]);
    const missingShift='d3200000-0000-4000-8000-000000000006';
    const baseSource={tenantId:staff.currentTenantId,createdByUserId:staff.id,moduleSlug:'consignment'};
    await db.insert(moduleWorkflowItems).values({...baseSource,id:missingShift,itemType:'industry_v1:cash_shift',
      status:'closed',title:'Disposable missing evidence opening',data:{shiftOn:today,openingCents:1000}});
    const {id:_blindCloseId,...sealedData}=blindClose;
    const [missingSource]=await db.insert(moduleWorkflowItems).values({...baseSource,itemType:'industry_v1:cash_shift_close',
      status:'closed',title:'Disposable missing evidence close',data:{...sealedData,shiftId:missingShift}}).returning({id:moduleWorkflowItems.id});
    const shortage=await call('GET',sourceReview+'/'+missingSource.id+'?version=1');
    assert.equal(shortage.statusCode,200,shortage.body);
    assert.deepEqual(shortage.json().proof,{status:'sources_missing',receiptCount:1,foundCount:0,missingCount:1,lines:[],nextOffset:null});
    assert.deepEqual((await cashierRequest('GET',drawerPath)).json().lastClose,blindClose);
    const [unchangedDrawerSale]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,linkedStock.id));
    assert.equal(unchangedDrawerSale.data.saleCents,9500);
    assert.equal(unchangedDrawerSale.data.consignorShareBps,linkedStock.data.consignorShareBps);

    async function makePayoutFixture(name:string){
      const seller=await checked('POST',inventory,{kind:'consignor',title:name,data:{reference:name}});
      async function forPayout(title:string,cents:number){
        const record=await checked('POST',inventory,{kind:'stock_item',title,data:{...stockData,consignorId:seller.id,sku:title}});
        return stage(inventory,await stage(inventory,record,'on_floor'),'sold',{saleDate:k2,saleCents:cents});
      }
      const p1=await forPayout(name+' lamp',1001),p2=await forPayout(name+' table',2000);
      const monthBody={kind:'period_statement',title:'Payout fixture close',data:{consignorId:seller.id,month:endMonth}};
      const close=await checked('POST',inventory,monthBody);
      const worksheetBody={kind:'payout_worksheet',title:'Payout worksheet',data:{consignorId:seller.id,statementId:close.id}};
      return {p1,p2,close,worksheetBody,monthBody};
    }
    const payout=await makePayoutFixture('Payout seller');
    const previewPath=inventory+'/consignor-document-preview/'+payout.close.id+'?version='+payout.close.version;
    const previewItem=await checked('POST',inventory,{kind:'stock_item',title:'Display-safe lamp',data:{
      ...stockData,consignorId:payout.p1.data.consignorId,sku:'PREVIEW-01',askingPriceCents:2521,
    }});
    assert.equal((await call('GET',previewPath,undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',previewPath,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',previewPath,undefined,outsider)).statusCode,404);
    assert.equal((await call('GET',previewPath+'&consignorId='+consignor.id)).statusCode,400);
    assert.equal((await call('GET',previewPath+'&offset=25')).statusCode,400);
    const preview=await call('GET',previewPath);
    assert.equal(preview.statusCode,200,preview.body);
    assert.equal(preview.headers['cache-control'],'private, no-store');
    assert.deepEqual(preview.json().scope,{statementId:payout.close.id,version:payout.close.version,offset:0});
    assert.deepEqual(preview.json().statement,{month:endMonth,periodStart:payout.close.data.periodStart,
      periodThrough:payout.close.data.periodThrough,name:'Payout seller',openingCents:0,salePayableCents:1808,
      recordedPaidCents:0,recordedReturnCents:0,adjustmentCents:0,closingCents:1808});
    assert.deepEqual(preview.json().inventory.lines,[{label:'Display-safe lamp',sku:'PREVIEW-01',stage:'Received',askingCents:2521}]);
    assert.equal(preview.json().inventory.knownActive,1);
    assert(!preview.body.includes(payout.p1.id));assert(!preview.body.includes(previewItem.id));assert(!preview.body.includes(staff.id));
    await stage(inventory,previewItem,'on_floor');
    const expiredPreview=await call('GET',previewPath+'&offset=0&snapshot='+preview.json().inventory.snapshot);
    assert.equal(expiredPreview.statusCode,409,expiredPreview.body);
    const recentPreview=(await call('GET',previewPath)).json();
    assert.equal(recentPreview.inventory.lines[0].stage,'On floor');
    assert.deepEqual(recentPreview.statement,preview.json().statement);
    assert.deepEqual((await checked('GET',inventory)).records.find((r:IndustryRow)=>r.id===payout.close.id),payout.close);

    const subPath=inventory+'/payout-subset-preview';
    const subInput={statementId:payout.close.id,version:payout.close.version,selection:[{id:payout.p1.id,version:payout.p1.version}]};
    assert.equal((await call('POST',subPath,subInput,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',subPath,subInput,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',subPath,subInput,outsider)).statusCode,404);
    assert.equal((await call('POST',subPath,{...subInput,version:payout.close.version+1})).statusCode,409);
    assert.equal((await call('POST',subPath,{...subInput,selection:[{id:payout.p1.id,version:payout.p1.version+1}]})).statusCode,409);
    assert.equal((await call('POST',subPath,{...subInput,selection:[...subInput.selection,...subInput.selection]})).statusCode,400);
    const firstPreview=await call('POST',subPath,subInput);
    assert.equal(firstPreview.statusCode,200,firstPreview.body);
    assert.equal(firstPreview.headers['cache-control'],'no-store');
    assert.deepEqual(firstPreview.json().totals,{closingCents:1808,openCents:1808,selectedCents:603,leftCents:1205,
      recordedAfterCents:0,reversedAfterCents:0,unreconciledCents:0,unresolvedCount:0});
    assert.deepEqual(firstPreview.json().selectedIds,[payout.p1.id]);
    const afterPreview=await checked('GET',inventory);
    for(const original of [payout.close,payout.p1,payout.p2])
      assert.deepEqual(afterPreview.records.find((r:IndustryRow)=>r.id===original.id),original);

    assert.equal((await call('POST',inventory,payout.worksheetBody,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',inventory,payout.worksheetBody,outsider)).statusCode,404);
    // A corrupt duplicate closed archive must not be selected arbitrarily.
    const [duplicateArchive]=await db.insert(moduleWorkflowItems).values({...baseSource,
      itemType:'industry_v1:period_statement',status:'closed',title:'Disposable duplicate payout archive',
      data:payout.close.data as Record<string,string|number|boolean|null>,
    }).returning({id:moduleWorkflowItems.id});
    for(const id of [payout.close.id,duplicateArchive.id]){
      const refused=await call('POST',inventory,{...payout.worksheetBody,data:{...payout.worksheetBody.data,statementId:id}});
      assert.equal(refused.statusCode,409,refused.body);
      assert.match(refused.body,/ambiguous/i);
    }
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,duplicateArchive.id));
    const worksheetRace=await Promise.all([call('POST',inventory,payout.worksheetBody),call('POST',inventory,payout.worksheetBody)]);
    assert.deepEqual(worksheetRace.map(r=>r.statusCode).sort(),[200,201],worksheetRace.map(r=>r.body).join(' '));
    const sheet=worksheetRace[0].json();
    assert.equal(sheet.id,worksheetRace[1].json().id);
    assert.equal(sheet.data.totalCents,1808);
    assert.equal(sheet.data.itemCount,2);
    const beforeBatch=await checked('GET',inventory);
    assert.equal(beforeBatch.records.find((r:IndustryRow)=>r.id===payout.p1.id).status,'sold');
    assert.equal(beforeBatch.records.find((r:IndustryRow)=>r.id===payout.p2.id).status,'sold');
    const batch={kind:'recorded_batch_payout',title:'Outside payout',data:{
      worksheetId:sheet.id,externalPayoutRef:'SYNTH-EXTERNAL-CHECK-87',externalPaidOn:today,recordedPayoutCents:1808,externalMethod:'external_check',
    }};
    assert.equal((await call('POST',inventory,{...batch,data:{...batch.data,recordedPayoutCents:1807}})).statusCode,409);
    const [racingArchive]=await db.insert(moduleWorkflowItems).values({...baseSource,
      itemType:'industry_v1:period_statement',status:'closed',title:'Disposable competing payout archive',
      data:payout.close.data as Record<string,string|number|boolean|null>,
    }).returning({id:moduleWorkflowItems.id});
    const refusedPayout=await call('POST',inventory,batch);
    assert.equal(refusedPayout.statusCode,409,refusedPayout.body);
    assert.match(refusedPayout.body,/ambiguous/i);
    const ambiguousPayoutReadback=await checked('GET',inventory);
    for(const original of [payout.p1,payout.p2])
      assert.deepEqual(ambiguousPayoutReadback.records.find((r:IndustryRow)=>r.id===original.id),original);
    assert(!ambiguousPayoutReadback.records.some((r:IndustryRow)=>r.data.externalPayoutRef===batch.data.externalPayoutRef));
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,racingArchive.id));
    const batchRace=await Promise.all([call('POST',inventory,batch),call('POST',inventory,batch)]);
    assert.deepEqual(batchRace.map(r=>r.statusCode).sort(),[200,201],batchRace.map(r=>r.body).join(' '));
    const posted=batchRace[0].json();
    const witnessPath=inventory+'/settlement-witnesses/'+payout.close.id+'?version='+payout.close.version;
    assert.equal((await call('GET',witnessPath,undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',witnessPath,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',witnessPath,undefined,outsider)).statusCode,404);
    assert.equal((await call('GET',witnessPath+'&consignorId='+consignor.id)).statusCode,400);
    const retainedWitnesses=await call('GET',witnessPath);
    assert.equal(retainedWitnesses.statusCode,200,retainedWitnesses.body);
    assert.equal(retainedWitnesses.headers['cache-control'],'private, no-store');
    const {lines:witnessLines,nextOffset,...witnessPin}=retainedWitnesses.json();
    assert.deepEqual(witnessPin,{statementId:payout.close.id,version:payout.close.version,sourceDigest:payout.close.data.sourceDigest,
      periodThrough:payout.close.data.periodThrough,consignorId:payout.close.data.consignorId,offset:0});
    assert.equal(nextOffset,null);
    const laterWitnesses=await call('GET',witnessPath+'&offset=25');
    assert.equal(laterWitnesses.statusCode,200,laterWitnesses.body);
    assert.deepEqual(laterWitnesses.json(),{...witnessPin,offset:25,lines:[],nextOffset:null});
    assert.equal((await call('GET',inventory+'/settlement-witnesses/'+payout.close.id+'?version='+(payout.close.version+1))).statusCode,409);
    assert.deepEqual(witnessLines.map((line:{status:string})=>line.status),['batch_matched','batch_matched']);
    const lampWitness=witnessLines.find((line:{itemId:string})=>line.itemId===payout.p1.id);
    assert.equal(lampWitness.expectedShareCents,603);
    assert.deepEqual(lampWitness.source,{receiptId:posted.id,worksheetId:sheet.id,shareCents:603});
    assert.equal(lampWitness.reference,'SYNTH-EXTERNAL-CHECK-87');

    assert.equal(posted.id,batchRace[1].json().id);
    const afterBatch=await checked('GET',inventory);
    for(const original of [payout.p1,payout.p2]){
      const line=afterBatch.records.find((r:IndustryRow)=>r.id===original.id);
      assert.equal(line.status,'settled');assert.equal(line.data.payoutReceiptId,posted.id);
      assert.equal(line.data.saleCents,original.data.saleCents);
    }
    assert.deepEqual(afterBatch.records.find((r:IndustryRow)=>r.id===payout.close.id),payout.close);
    assert.equal((await call('POST',subPath,subInput)).statusCode,409);
    const alreadyRecorded=await call('POST',subPath,{...subInput,selection:[]});
    assert.equal(alreadyRecorded.statusCode,200,alreadyRecorded.body);
    assert.deepEqual(alreadyRecorded.json().totals,{closingCents:1808,openCents:0,selectedCents:0,leftCents:0,
      recordedAfterCents:1808,reversedAfterCents:0,unreconciledCents:0,unresolvedCount:0});

    assert.equal((await call('PATCH',inventory+'/'+posted.id,{expectedVersion:posted.version,title:'rewrite payout'})).statusCode,409);
    const stalePayout=await makePayoutFixture('Stale payout seller');
    const staleSheet=await checked('POST',inventory,stalePayout.worksheetBody);
    const reused=await call('PATCH',inventory+'/'+stalePayout.p1.id,{expectedVersion:stalePayout.p1.version,status:'settled',data:{
      settledDate:today,settlementReference:'synth-external-check-87',
    }});
    assert.equal(reused.statusCode,409,reused.body);
    await stage(inventory,stalePayout.p1,'settled',{settledDate:today,settlementReference:'STALE-MANUAL-1'});
    const short=await call('POST',inventory,{...batch,data:{...batch.data,worksheetId:staleSheet.id,externalPayoutRef:'SYNTH-NO-PARTIAL'}});
    assert.equal(short.statusCode,409,short.body);
    const manualWitness=await call('GET',inventory+'/settlement-witnesses/'+stalePayout.close.id+'?version='+stalePayout.close.version);
    assert.equal(manualWitness.statusCode,200,manualWitness.body);
    assert.deepEqual(manualWitness.json().lines.map((line:{status:string})=>line.status),['manual_only']);
    assert.equal(manualWitness.json().lines[0].expectedShareCents,603);
    assert.equal(manualWitness.json().lines[0].source,null);
    const retryView=await checked('GET',inventory);
    assert.equal(retryView.records.find((r:IndustryRow)=>r.id===stalePayout.p2.id).status,'sold');
    assert(!retryView.records.some((r:IndustryRow)=>r.data.externalPayoutRef==='SYNTH-NO-PARTIAL'));
    // Dedicated disposable tenant isolates exact cohort totals from older fixtures.
    const reportDay=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const reportNow=reportDay(0),reportFrom=reportDay(-61),reportThrough=reportDay(-30);
    const setDate=(day:string)=>new Date(day+'T12:00:00Z');
    const reportSeed=async(sku:string,status:string,intake:string,data:Record<string,string|number|null>={},
      scope:{slug?:string;kind?:string;deletedAt?:Date}={})=>{
      const [record]=await db.insert(moduleWorkflowItems).values({
        tenantId:outsider.currentTenantId,createdByUserId:outsider.id,moduleSlug:scope.slug??'consignment',
        itemType:scope.kind??'industry_v1:stock_item',status,title:sku,createdAt:setDate(intake),
        deletedAt:scope.deletedAt,data:{sku,...data},version:2,
      }).returning({id:moduleWorkflowItems.id});
      return record.id;
    };
    const ageOnly=await reportSeed('REPORT-OLDER','held',reportDay(-110));
    const floorSource=await reportSeed('REPORT-FLOOR','on_floor',reportDay(-45),{binCode:'SHOP/REPORT'});
    const soldSource=await reportSeed('REPORT-SOLD','sold',reportDay(-40),{saleDate:reportDay(-18),saleCents:2001});
    await reportSeed('REPORT-FULL-RETURN','sale_returned',reportDay(-42),{
      saleDate:reportDay(-20),saleCents:1001,returnDate:reportDay(-19),refundedItemCents:1001,
      saleReceiptReference:'REPORT-SALE',refundReceiptReference:'REPORT-RETURN',
    });
    await reportSeed('REPORT-DONATED','donated',reportDay(-50));
    await reportSeed('REPORT-LEGACY','sold',reportDay(-45),{saleDate:reportDay(-18),saleCents:9000},{kind:'legacy_intake'});
    await reportSeed('REPORT-OTHER-MODULE','on_floor',reportDay(-45),{},{slug:'church-ops'});
    await reportSeed('REPORT-DELETED','on_floor',reportDay(-45),{},{deletedAt:new Date()});
    const reportPath=inventory+'/stock-report?from='+reportFrom+'&through='+reportThrough;
    const cleanReport=await call('GET',reportPath,undefined,outsider);
    assert.equal(cleanReport.statusCode,200,cleanReport.body);
    assert.equal(cleanReport.headers['cache-control'],'no-store');
    const cleanReportData=cleanReport.json();
    assert.deepEqual(cleanReportData.sellThrough,{sold:1,intake:4});
    assert.deepEqual(cleanReportData.agingCounts,{'0 to 29 days':0,'30 to 59 days':1,'60 to 89 days':0,'90+ days':1,'Unknown intake date':0});
    assert.equal(cleanReportData.counts.reversed,1);
    assert.equal(cleanReportData.lines.length,5);
    assert.equal(cleanReportData.lines.find((line:{id:string})=>line.id===soldSource).saleCents,2001);
    assert.equal(cleanReportData.lines.find((line:{id:string})=>line.id===floorSource).bin,'SHOP/REPORT');
    assert.equal(cleanReportData.lines.find((line:{id:string})=>line.id===ageOnly).inCohort,false);
    assert.equal((await call('GET',reportPath,undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',reportPath,undefined,viewer,staff.currentTenantId)).statusCode,403);
    const otherReport=await call('GET',reportPath);
    assert.equal(otherReport.statusCode,200,otherReport.body);
    assert(!otherReport.json().lines.some((line:{id:string})=>line.id===soldSource));
    assert.equal((await call('GET',reportPath+'&through='+reportNow,undefined,outsider)).statusCode,400);
    assert.equal((await call('GET',reportPath+'&unsupported=1',undefined,outsider)).statusCode,400);
    const unresolvedSource=await reportSeed('REPORT-UNRESOLVED','sold',reportDay(-45),{saleCents:1001});
    const unknownCohortSource=await reportSeed('REPORT-FUTURE','on_floor',reportDay(2));
    const unresolvedReport=await call('GET',reportPath,undefined,outsider);
    assert.equal(unresolvedReport.statusCode,200,unresolvedReport.body);
    const unresolvedData=unresolvedReport.json();
    assert.equal(unresolvedData.sellThrough,null);
    assert.equal(unresolvedData.counts.verifiedSold,1);
    assert.equal(unresolvedData.counts.unresolved,1);
    assert.equal(unresolvedData.counts.unknownCohort,1);
    assert.equal(unresolvedData.lines.find((line:{id:string})=>line.id===unresolvedSource).saleCents,null);
    assert.equal(unresolvedData.lines.find((line:{id:string})=>line.id===unknownCohortSource).outcome,'Unresolved');
    const [unchangedReportSource]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,soldSource));
    assert.equal(unchangedReportSource.version,2);
    assert.equal(unchangedReportSource.data.saleCents,2001);

    const csvFixtureStock=await stage(inventory,await checked('POST',inventory,{
      kind:'stock_item',title:'=SUM(1,2) fixture',data:{...stockData,consignorId:frozenParty.id,sku:'CSV-FORMULA-FIXTURE'},
    }),'on_floor');
    const csvMarkdownPlan=await seedDue(csvFixtureStock,'CSV-EXACT-MARKDOWN',7001);
    const csvMarkdown=await checked('POST',inventory,action(csvMarkdownPlan));
    const activeCsvPath=inventory+'/stock-export?consignorId='+frozenParty.id+'&mode=active&from='+today+'&through='+today;
    const activeCsv=await call('GET',activeCsvPath);
    assert.equal(activeCsv.statusCode,200,activeCsv.body);
    assert.match(String(activeCsv.headers['content-type']),/^text\/csv/);
    assert.match(String(activeCsv.headers['content-disposition']),/attachment; filename="consignment-stock-active-/);
    assert.equal(activeCsv.headers['cache-control'],'no-store');
    assert.equal(activeCsv.headers['x-content-type-options'],'nosniff');
    assert(activeCsv.body.includes('"active_age_days"'));
    assert(activeCsv.body.includes('"CSV-FORMULA-FIXTURE","\'=SUM(1,2) fixture"'));
    assert(activeCsv.body.includes(csvMarkdown.id));
    assert(activeCsv.body.includes(batchAgreement.id));
    assert(activeCsv.body.includes(storedCustodyTerms.id));
    assert(activeCsv.body.includes(',7001,6025,'));
    assert(!activeCsv.body.includes('PARTIAL-ORIGINAL-BASKET'));
    assert(!activeCsv.body.includes(cutoff.id));
    const soldCsvPath=inventory+'/stock-export?consignorId='+cutoff.id+'&mode=sold&from='+today+'&through='+today;
    const soldCsv=await call('GET',soldCsvPath);
    assert.equal(soldCsv.statusCode,200,soldCsv.body);
    assert(soldCsv.body.includes('"recorded_sale_cents"'));
    assert(soldCsv.body.includes(untaxedReturnBasket.id));
    assert(soldCsv.body.includes(savedLineReturn.id));
    assert(soldCsv.body.includes('"full_return_recorded",9500'));
    assert(soldCsv.body.includes('"unsettled_sale"'));
    assert(!soldCsv.body.includes('PARTIAL-ORIGINAL-BASKET'));
    assert(!soldCsv.body.includes('PARTIAL-REFUND-LINE-01'));
    assert(!soldCsv.body.includes('CSV-FORMULA-FIXTURE'));
    assert.equal((await call('GET',activeCsvPath,undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',activeCsvPath,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',activeCsvPath,undefined,outsider)).statusCode,404);
    assert.equal((await call('GET',activeCsvPath+'&redirect=elsewhere')).statusCode,400);
    assert.equal((await call('GET',activeCsvPath.replace('mode=active','mode=settlement'))).statusCode,400);
    const exactEmpty=await call('GET',activeCsvPath.replace('from='+today+'&through='+today,'from='+yesterday+'&through='+yesterday));
    assert.equal(exactEmpty.statusCode,200,exactEmpty.body);
    assert.equal(exactEmpty.body.trim().split('\r\n').length,1);
    const afterCsv=(await checked('GET',inventory)).records as IndustryRow[];
    assert.deepEqual(afterCsv.find(row=>row.id===untaxedReturnBasket.id),untaxedReturnBasket);
    assert.deepEqual(afterCsv.find(row=>row.id===statement.id),statement);

    const upcomingDay=(n:number)=>new Date(Date.now()+n*86_400_000).toISOString().slice(0,10);
    const datedPickup=(item:IndustryRow,pickupDueOn:string,reference:string)=>stage(inventory,item,'withdrawn',{
      custodyCause:'consignor_request',noticeSentOn:today,noticeReference:reference,pickupDueOn,
    });
    const windowWithTerms=await datedPickup(frozenIntake,upcomingDay(8),'WINDOW-ORIGINAL-TERMS');
    const windowMissingTerms=await datedPickup(legacyWithoutTerms,upcomingDay(4),'WINDOW-MISSING-TERMS');
    const windowAlreadyDue=await datedPickup(await prepareCustody('Pickup due today excluded'),today,'WINDOW-DUE-TODAY');
    const windowBeyond=await datedPickup(await prepareCustody('Pickup after window excluded'),upcomingDay(25),'WINDOW-LATER');
    const reviewPickupWindowCase=(item:IndustryRow,reference:string,lastReviewId:string|null=null)=>checked('POST',inventory,{
      kind:'pickup_queue_review',title:'Window fixture original individual review',data:{
        stockId:item.id,expectedVersion:item.version,lastReviewId,nextCheckOn:upcomingDay(2),outcome:'verify_documents',
        reference,reason:'Reviewed records; one pickup remains outstanding.',reviewed:true,
      },
    });
    const originalWindowFollowup=await reviewPickupWindowCase(windowWithTerms,'WINDOW-ITEM-REVIEW-001');
    const pickupWorklist=inventory+'/pickup-worklist',pickupWindowUrl=pickupWorklist+'?through='+upcomingDay(10);
    const signedUpcoming=await call('GET',pickupWindowUrl);
    assert.equal(signedUpcoming.statusCode,200,signedUpcoming.body);
    assert.equal(signedUpcoming.headers['cache-control'],'no-store');
    const upcomingList=signedUpcoming.json();
    assert.equal(upcomingList.window.start,upcomingDay(1));
    const exactWithTerms=upcomingList.cases.find((row:{id:string})=>row.id===windowWithTerms.id);
    const unknownWindowTerms=upcomingList.cases.find((row:{id:string})=>row.id===windowMissingTerms.id);
    assert.equal(exactWithTerms.stage,'withdrawn');
    assert.equal(exactWithTerms.pickupDueOn,upcomingDay(8));
    assert.equal(exactWithTerms.terms.id,storedCustodyTerms.id);
    assert.equal(exactWithTerms.terms.minimumNoticeDays,7);
    assert.equal(exactWithTerms.latest.id,originalWindowFollowup.id);
    assert.equal(exactWithTerms.latest.outcome,'verify_documents');
    assert.equal(unknownWindowTerms.terms,null);
    assert.equal(unknownWindowTerms.caseState,'frozen_terms_unavailable');
    assert(!upcomingList.cases.some((row:{id:string})=>row.id===windowAlreadyDue.id||row.id===windowBeyond.id));
    assert.equal((await call('GET',pickupWindowUrl,undefined,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',pickupWindowUrl,undefined,viewer,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('GET',pickupWindowUrl,undefined,outsider,staff.currentTenantId)).statusCode,404);
    assert.deepEqual((await call('GET',pickupWindowUrl,undefined,outsider)).json().cases,[]);
    assert.equal((await call('GET',pickupWorklist+'?through='+today)).statusCode,400);
    const workReview={...upcomingList.window,cases:[
      [windowWithTerms.id,windowWithTerms.version,originalWindowFollowup.id],[windowMissingTerms.id,windowMissingTerms.version,null]],
      reference:'DATED-PICKUP-REVIEW-001',reason:'Reviewed the exact deadlines and two unresolved pickups.',reviewed:true};
    const newerWindowFollowup=await reviewPickupWindowCase(windowWithTerms,'WINDOW-ITEM-REVIEW-002',originalWindowFollowup.id);
    const staleWindowReceipt=await call('POST',pickupWorklist,workReview);
    assert.equal(staleWindowReceipt.statusCode,409,staleWindowReceipt.body);
    assert.match(staleWindowReceipt.body,/latest internal review changed/);
    const currentWindowReview={...workReview,cases:[
      [windowWithTerms.id,windowWithTerms.version,newerWindowFollowup.id],[windowMissingTerms.id,windowMissingTerms.version,null]]};
    assert.equal((await call('POST',pickupWorklist,currentWindowReview,coworker,staff.currentTenantId)).statusCode,403);
    assert.equal((await call('POST',pickupWorklist,{...currentWindowReview,start:today})).statusCode,409);
    const sealWindow=await Promise.all([call('POST',pickupWorklist,currentWindowReview),
      call('POST',pickupWorklist,{...currentWindowReview,cases:[...currentWindowReview.cases].reverse()})]);
    assert.deepEqual(sealWindow.map(res=>res.statusCode).sort(),[200,201],sealWindow.map(res=>res.body).join(' '));
    const windowReceipt=sealWindow[0].json();
    assert.equal(windowReceipt.id,sealWindow[1].json().id);
    assert.equal(windowReceipt.caseCount,2);
    assert(JSON.parse(windowReceipt.snapshot).some((caseRow:{latest?:{id:string}})=>caseRow.latest?.id===newerWindowFollowup.id));
    assert(JSON.parse(windowReceipt.snapshot).some((caseRow:{caseState:string})=>caseRow.caseState==='frozen_terms_unavailable'));
    assert.equal((await call('POST',pickupWorklist,{...currentWindowReview,reason:'Different evidence for the same reference.'})).statusCode,409);
    assert.equal((await call('PATCH',inventory+'/'+windowReceipt.id,{expectedVersion:1,title:'Rewrite review'})).statusCode,404);
    const afterWindow=(await checked('GET',inventory)).records as IndustryRow[];
    assert.deepEqual(afterWindow.find(row=>row.id===windowWithTerms.id),windowWithTerms);
    assert.deepEqual(afterWindow.find(row=>row.id===windowMissingTerms.id),windowMissingTerms);
    const sealedWindowAudit=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,staff.currentTenantId),
      eq(activityFeed.entityId,windowReceipt.id),eq(activityFeed.action,'consignment_pickup_window_review_recorded')));
    assert.equal(sealedWindowAudit.length,1);
    assert.equal(sealedWindowAudit[0].userId,staff.id);

    const property=root+'hoa-property-management/industry-operations';
    const unit=await checked('POST',property,{kind:'unit',title:'Redwood HOA / B2',data:{propertyName:'Redwood HOA',unitCode:'B2'}});
    const reported=await checked('POST',property,{kind:'maintenance',title:'Check exterior supply',data:{
      unitId:unit.id,category:'plumbing',priority:'urgent',description:'Drip under hose fitting',dueDate:'2026-12-05',assignee:null,scheduledDate:null,resolution:null,reviewNote:null,
    }});
    const link={kind:'board_decision',title:'Board decision: R-09',data:{workOrderId:reported.id,reference:'R-09',decidedOn:'2026-12-04',outcome:'authorized',direction:'Replace the fitting.'}};
    const crossDecision=await call('POST',property,link,outsider);
    assert.equal(crossDecision.statusCode,404,crossDecision.body);
    const decision=await checked('POST',property,link);
    const changedDecision=await call('PATCH',property+'/'+decision.id,{expectedVersion:decision.version,data:{direction:'Replace everything.'}});
    assert.equal(changedDecision.statusCode,409,changedDecision.body);
    const decisions=await checked('GET',property);
    assert(decisions.records.some((r:IndustryRow)=>r.id===decision.id&&r.data.workOrderId===reported.id));
    const viewerDecisions=await call('GET',property,undefined,viewer,staff.currentTenantId);
    assert.equal(viewerDecisions.statusCode,200,viewerDecisions.body);
    assert(!viewerDecisions.json().records.some((r:IndustryRow)=>r.id===decision.id));
    const assigned=await stage(property,reported,'assigned',{assignee:'Holt Plumbing'});
    const scheduled=await stage(property,assigned,'scheduled',{scheduledDate:'2026-12-05'});
    const submittedByStaff=await call('PATCH',property+'/'+scheduled.id,{expectedVersion:scheduled.version,status:'awaiting_acceptance',data:{resolution:'Valve fitted.'}},coworker,staff.currentTenantId);
    assert.equal(submittedByStaff.statusCode,200,submittedByStaff.body);
    const reviewed:IndustryRow=submittedByStaff.json();
    for(const attempt of [{status:'accepted',data:{reviewNote:'Not manager'}},{status:'scheduled',data:{resolution:null,reviewNote:'Not manager'}},
      {status:'awaiting_acceptance',data:{resolution:'Rewrite during review'}}]){
      const denied=await call('PATCH',property+'/'+reviewed.id,{expectedVersion:reviewed.version,...attempt},coworker,staff.currentTenantId);
      assert.equal(denied.statusCode,403,denied.body);
    }
    assert.deepEqual((await checked('GET',property)).records.find((record:IndustryRow)=>record.id===reviewed.id),reviewed);
    const rework=await stage(property,reviewed,'scheduled',{resolution:null,reviewNote:'Add pressure test.'});
    const secondReview=await stage(property,rework,'awaiting_acceptance',{resolution:'Valve fitted and pressure checked.'});
    const accepted=await stage(property,secondReview,'accepted',{reviewNote:'No leak after pressure check.'});
    const rewriteAccepted=await call('PATCH',property+'/'+accepted.id,{expectedVersion:accepted.version,title:'Rewrite accepted'});
    assert.equal(rewriteAccepted.statusCode,409,rewriteAccepted.body);
    const history=await checked('GET',property);
    assert.deepEqual(history.records.find((record:IndustryRow)=>record.id===accepted.id),accepted);
    const stale=await call('PATCH',property+'/'+accepted.id,{expectedVersion:secondReview.version,status:'accepted',data:{reviewNote:'stale'}});
    assert.equal(stale.statusCode,409,stale.body);
  } finally {
    await app?.close();
    if(tenantIds.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,tenantIds));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,tenantIds));
    }
    if(actors[0]&&actors.length>2) await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,actors[0].currentTenantId),inArray(tenantUsers.userId,actors.slice(2).map(user=>user.id)),
    ));
    for (const user of actors) await cleanupUser(user.id);
    for (const id of addedModules) await cleanupModule(id);
  }
});
