import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {eq} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const path='/v1/modules/consignment/industry-operations';
test('signed location cohort seals only complete exact tags and records independent variance without stock mutation',async()=>{
 await ensureSchemaReady();const people:Awaited<ReturnType<typeof createTestUser>>[]=[];let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
 const old=process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;
 try{
  for(let i=0;i<4;i++)people.push(await createTestUser());const [owner,reviewer,clerk,foreign]=people,tenant=owner.currentTenantId;moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values([reviewer,clerk].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId,accessLevel:'manager'},{tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'}]);
  const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default,{signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=async(method:'GET'|'POST'|'PATCH',expected:number,suffix='',payload?:object,user=owner,scope=tenant)=>{const r=await app!.inject({method,url:path+suffix,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r.json();};
  const post=(kind:string,data:object)=>({kind,title:'Synthetic '+kind,data});
  const preview='/location-count-preview?bin=RECV%2FA1&stage=received';
  delete process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;assert.equal((await call('GET',200,preview)).state,'disabled');
  process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT='1';assert.equal((await call('GET',200,preview)).state,'empty');await call('GET',403,preview,undefined,clerk);await call('GET',404,preview,undefined,foreign,tenant);
  const party=await call('POST',201,'',post('consignor',{reference:'LOC-TEST'}));
  async function receive(sku:string){const s=await call('POST',201,'',post('stock_item',{consignorId:party.id,sku,askingPriceCents:1000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}));await call('POST',201,'',post('bin_transfer',{stockId:s.id,expectedVersion:s.version,expectedFrom:null,destination:'RECV/A1',sku,reference:'BIN-'+sku,reason:'Verified physical receiving bin',reviewed:true}));return s.id;}
  await receive('LOC-A');await receive('LOC-B');const first=await call('GET',200,preview);assert.equal(first.rows.length,2);
  const count=(cohort:{digest:string;rows:Array<{id:string;version:number;sku:string}>},rows=cohort.rows)=>post('location_cycle_count',{bin:'RECV/A1',stage:'received',cohortDigest:cohort.digest,reference:'LOC-COUNT-01',reason:'Two independent variances observed',observations:JSON.stringify(rows.map(r=>[r.id,r.version,r.sku,r.sku==='LOC-A'?'seen':r.sku==='LOC-B'?'misplaced':'missing',r.sku==='LOC-A'?'RECV/A1':r.sku==='LOC-B'?'RECV/B2':null])),verified:true});
  await receive('LOC-C');await call('POST',409,'',count(first));const cohort=await call('GET',200,preview);assert.equal(cohort.rows.length,3);await call('POST',409,'',count(cohort,cohort.rows.slice(0,2)));await call('POST',403,'',count(cohort),clerk);
  const before=(await call('GET',200)).records.filter((r:{kind:string})=>r.kind==='stock_item');const sealed=await call('POST',201,'',count(cohort));assert.equal(sealed.data.expectedCount,3);assert.equal(sealed.data.seenCount,1);assert.equal(sealed.data.missingCount,1);assert.equal(sealed.data.misplacedCount,1);
  const b=cohort.rows.find((r:{sku:string})=>r.sku==='LOC-B'),c=cohort.rows.find((r:{sku:string})=>r.sku==='LOC-C');
  const review=(r:{id:string;version:number},reference:string,outcome:string,observedBin:string|null)=>post('location_count_review',{countId:sealed.id,stockId:r.id,expectedVersion:r.version,reference,outcome,observedBin,reason:'Independent physical investigation',verified:true});
  const quarantine=review(b,'LOC-Q-01','physically_quarantined','HOLD/Q1');await call('POST',409,'',quarantine);await call('POST',403,'',quarantine,clerk);
  const reviewed=await call('POST',201,'',quarantine,reviewer);assert.equal(reviewed.data.outcome,'physically_quarantined');await call('POST',201,'',review(c,'LOC-MISSING-01','still_missing',null),reviewer);
  await call('PATCH',409,'/'+sealed.id,{expectedVersion:sealed.version,title:'Rewrite'});await call('PATCH',409,'/'+reviewed.id,{expectedVersion:reviewed.version,title:'Rewrite'},reviewer);
  delete process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;assert.equal((await call('POST',200,'',count(cohort))).id,sealed.id);assert.equal((await call('POST',200,'',quarantine,reviewer)).id,reviewed.id);
  const after=(await call('GET',200)).records.filter((r:{kind:string})=>r.kind==='stock_item');assert.deepEqual(after,before);
  process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT='1';await receive('LOC-D');const newCohort=await call('GET',200,preview),d=newCohort.rows.find((r:any)=>r.sku==='LOC-D');
  const second=await call('POST',201,'',post('location_cycle_count',{bin:newCohort.bin,stage:newCohort.stage,cohortDigest:newCohort.digest,reference:'LOC-COUNT-02',reason:'Original item physically located elsewhere',observations:JSON.stringify(newCohort.rows.map((r:any)=>[r.id,r.version,r.sku,r.id===d.id?'misplaced':'seen',r.id===d.id?'RECV/B2':newCohort.bin])),verified:true}));
  const finding=await call('POST',201,'',post('location_count_review',{countId:second.id,stockId:d.id,expectedVersion:d.version,reference:'LOC-CORRECT-01',outcome:'located_elsewhere',observedBin:'RECV/B2',reason:'Independent physical verification of actual wrong bin',verified:true}),reviewer);
  const correctionPath='/location-count-bin-correction',correction={requestId:randomUUID(),countId:second.id,reviewId:finding.id,stockId:d.id,expectedVersion:d.version,sku:d.sku,from:'RECV/A1',to:'RECV/B2',reason:'Verified physical tag and found bin again',reviewed:true};
  await call('POST',403,correctionPath,correction,clerk);await call('POST',409,correctionPath,correction,owner);await call('POST',409,correctionPath,correction,foreign,foreign.currentTenantId);await call('POST',409,correctionPath,{...correction,to:'RECV/B3'},reviewer);
  const beforeMove=(await call('GET',200)).records.find((r:any)=>r.id===d.id);const corrected=await call('POST',201,correctionPath,correction,reviewer);assert.equal(corrected.newVersion,d.version+1);assert.ok(corrected.movementId);
  const moved=(await call('GET',200)).records.find((r:any)=>r.id===d.id);assert.equal(moved.status,beforeMove.status);assert.deepEqual(moved.data,{...beforeMove.data,binCode:'RECV/B2',binTransferId:corrected.movementId});
  delete process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;assert.deepEqual(await call('POST',200,correctionPath,correction,reviewer),corrected);assert.deepEqual(await call('GET',200,correctionPath+'?requestId='+correction.requestId,undefined,reviewer),corrected);await call('GET',404,correctionPath+'?requestId='+correction.requestId,undefined,owner);
  const retained=(await call('GET',200,'',undefined,reviewer)).records;assert.deepEqual(retained.find((r:any)=>r.id===finding.id),finding);assert.equal(retained.find((r:any)=>r.id===second.id).data.observations,second.data.observations);

  process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT='1';const thirdCohort=await call('GET',200,preview);
  const third=await call('POST',201,'',post('location_cycle_count',{bin:thirdCohort.bin,stage:thirdCohort.stage,cohortDigest:thirdCohort.digest,reference:'LOC-COUNT-03',reason:'Two original discrepancies independently investigated',observations:JSON.stringify(thirdCohort.rows.map((r:any)=>[r.id,r.version,r.sku,r.sku==='LOC-B'?'misplaced':r.sku==='LOC-C'?'missing':'seen',r.sku==='LOC-B'?'RECV/B3':r.sku==='LOC-C'?null:thirdCohort.bin])),verified:true}));
  const batchPath='/location-count-variance-batch',batchRows=thirdCohort.rows.filter((r:any)=>['LOC-B','LOC-C'].includes(r.sku));
  const batch={requestId:randomUUID(),countId:third.id,cohortDigest:thirdCohort.digest,verified:true,lines:batchRows.map((r:any)=>({stockId:r.id,expectedVersion:r.version,sku:r.sku,outcome:r.sku==='LOC-B'?'located_elsewhere':'still_missing',observedBin:r.sku==='LOC-B'?'RECV/B3':null,reason:'Independent physical search and exact original tag verified'}))};
  const beforeBatch=(await call('GET',200)).records.filter((r:any)=>r.kind==='stock_item');
  await call('POST',403,batchPath,batch,clerk);await call('POST',409,batchPath,batch,owner);await call('POST',409,batchPath,batch,foreign,foreign.currentTenantId);
  await call('POST',409,batchPath,{...batch,lines:[batch.lines[0],{...batch.lines[1],expectedVersion:99}]},reviewer);
  assert.equal((await call('GET',200,'',undefined,reviewer)).records.filter((r:any)=>r.kind==='location_count_review'&&r.data.countId===third.id).length,0);
  const done=await call('POST',201,batchPath,batch,reviewer);assert.equal(done.lines.length,2);assert.deepEqual(await call('POST',200,batchPath,batch,reviewer),done);
  await call('GET',404,batchPath+'?requestId='+batch.requestId,undefined,owner);
  assert.deepEqual((await call('GET',200)).records.filter((r:any)=>r.kind==='stock_item'),beforeBatch);
  delete process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;assert.deepEqual(await call('GET',200,batchPath+'?requestId='+batch.requestId,undefined,reviewer),done);assert.deepEqual(await call('POST',200,batchPath,batch,reviewer),done);

 }finally{if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT;else process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT=old;await app?.close();for(const p of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,p.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,p.currentTenantId));await cleanupUser(p.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
