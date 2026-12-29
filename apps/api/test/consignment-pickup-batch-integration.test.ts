import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {eq,inArray} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {signToken} from '../src/lib/auth.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';

test('signed manager confirms exact same-consignor same-bin pickups atomically and reopens original receipt without another write',async t=>{
 await ensureSchemaReady();const app=Fastify(),people=await Promise.all([createTestUser(),createTestUser(),createTestUser()]);
 const [owner,staff,foreign]=people,tenant=owner.currentTenantId,base='/v1/modules/consignment/industry-operations';let moduleId:string|undefined;const oldFlag=process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH;
 try{
  moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId,accessLevel:'user'});
  await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=(method:'GET'|'POST'|'PATCH',path:string,payload?:object,user=owner,target=tenant)=>app.inject({method,url:base+path,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});
  const create=async(kind:string,data:object)=>{const r=await call('POST','',{kind,title:'Synthetic '+kind,data});assert.equal(r.statusCode,201,r.body);return r.json();};
  const today=new Date().toISOString().slice(0,10),party=await create('consignor',{reference:'SYN-PICKUP-A'}),other=await create('consignor',{reference:'SYN-PICKUP-B'});
  for(const p of [party,other])await create('custody_terms',{consignorId:p.id,effectiveOn:today,saleWindowDays:30,minimumNoticeDays:7,donationAllowed:false,sourceReference:'SYN-TERMS-'+p.id.slice(-8),reviewed:true});
  async function item(n:number,consignorId=party.id,destination='BACK/A1',pickupDueOn=today){
   const sku='PICKUP-BATCH-'+n,s=await create('stock_item',{consignorId,sku,askingPriceCents:1000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
   await create('bin_transfer',{stockId:s.id,expectedVersion:s.version,expectedFrom:null,destination,sku,reference:'SYN-BIN-'+n,reason:'Verified original bin',reviewed:true});
   const result=await call('PATCH','/'+s.id,{expectedVersion:s.version+1,status:'withdrawn',data:{custodyCause:'consignor_request',noticeSentOn:today,noticeReference:'SYN-NOTICE-'+n,pickupDueOn}});assert.equal(result.statusCode,200,result.body);
   return {id:s.id,version:result.json().version,sku};
  }
  const a=await item(1),b=await item(2),c=await item(3,other.id),d=await item(4,party.id,'BACK/A2');
  const command={requestId:randomUUID(),consignorId:party.id,bin:'BACK/A1',handoffOn:today,handoffReference:'SYN-HANDBACK',handoffRecipient:'Synthetic authorized recipient',selection:[a,b]};
  const path='/pickup-batch',read=path+'?requestId='+command.requestId,preview=()=>call('POST',path+'/preview',command);
  const stock=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[a.id,b.id,c.id,d.id])).orderBy(moduleWorkflowItems.id);
  const before=await stock();const count=async()=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.moduleSlug,'consignment-pickup-batch-private'))).filter(r=>r.tenantId===tenant).length;
  assert.equal((await call('GET',read)).statusCode,404);assert.equal((await call('POST',path+'/preview',command,staff)).statusCode,403);assert.equal((await call('POST',path+'/preview',command,foreign,foreign.currentTenantId)).statusCode,409);
  for(const line of [c,d,{...b,version:b.version+1}])assert.equal((await call('POST',path+'/preview',{...command,selection:[a,line]})).statusCode,409);
  const p=await preview();assert.equal(p.statusCode,200,p.body);const digest=p.json().previewDigest;assert.deepEqual(await stock(),before);assert.equal(await count(),0);
  const save={command,previewDigest:digest,confirmed:true};assert.equal((await call('POST',path,{...save,confirmed:false})).statusCode,400);
  assert.equal((await call('POST',path,{...save,command:{...command,handoffRecipient:'Another recipient'}})).statusCode,409);
  assert.equal((await call('POST',path,{...save,command:{...command,selection:[a,{...b,version:b.version+1}]}})).statusCode,409);assert.deepEqual(await stock(),before);
  await db.update(moduleWorkflowItems).set({version:b.version+1}).where(eq(moduleWorkflowItems.id,b.id));
  const afterConcurrent=await stock();assert.equal((await call('POST',path,save)).statusCode,409);assert.deepEqual(await stock(),afterConcurrent);assert.equal(await count(),0);
  await db.update(moduleWorkflowItems).set({version:b.version}).where(eq(moduleWorkflowItems.id,b.id));
  const results=await Promise.all([call('POST',path,save),call('POST',path,save)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201],results.map(r=>r.body).join(' '));assert.deepEqual(results[0].json(),results[1].json());const receipt=results[0].json();assert.equal(await count(),1);
  for(const row of await stock()){const old=before.find(x=>x.id===row.id)!;const changed=[a.id,b.id].includes(row.id);assert.equal(row.status,changed?'picked_up':'withdrawn');assert.equal(row.version,old.version+(changed?1:0));assert.deepEqual(row.data,changed?{...old.data,handoffOn:today,handoffReference:command.handoffReference,handoffRecipient:command.handoffRecipient}:old.data);}
  assert.equal((await call('POST',path,{...save,command:{...command,requestId:randomUUID()}})).statusCode,409);
  assert.equal((await call('GET',read,undefined,staff)).statusCode,403);assert.equal((await call('GET',read,undefined,foreign,foreign.currentTenantId)).statusCode,404);assert.deepEqual((await call('GET',read)).json(),receipt);assert.equal(await count(),1);
  const byTag=(line:{id:string;version:number},resultVersion=line.version+1)=>path+'?stockId='+line.id+'&stockVersion='+resultVersion;
  const completedStock=await stock();assert.deepEqual((await call('GET',byTag(a))).json(),receipt);assert.deepEqual((await call('GET',byTag(b))).json(),receipt);
  assert.equal((await call('GET',byTag(a,a.version))).statusCode,404);assert.equal((await call('GET',byTag(c,c.version))).statusCode,404);
  assert.equal((await call('GET',byTag(a),undefined,staff)).statusCode,403);assert.equal((await call('GET',byTag(a),undefined,foreign,foreign.currentTenantId)).statusCode,404);
  assert.deepEqual(await stock(),completedStock);assert.equal(await count(),1);
  const stocked=[];for(const n of [9,10]){const sku='WITHDRAW-'+n,s=await create('stock_item',{consignorId:party.id,sku,askingPriceCents:2000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});const move=await create('bin_transfer',{stockId:s.id,expectedVersion:s.version,expectedFrom:null,destination:'SHOP/A1',sku,reference:'SYN-WD-BIN-'+n,reason:'Verified floor bin',reviewed:true});const floor=await call('PATCH','/'+s.id,{expectedVersion:s.version+1,status:'on_floor'});assert.equal(floor.statusCode,200,floor.body);stocked.push({id:s.id,version:floor.json().version,sku,from:'SHOP/A1',movementId:move.id});}
  const wdPath='/withdraw-to-pickup-bin',wd={requestId:randomUUID(),consignorId:party.id,destination:'BACK/A9',cause:'consignor_request',noticeOn:today,noticeReference:'SYN-WD-NOTICE',pickupDueOn:today,selection:stocked,reviewed:true};const wdRows=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,stocked.map(p=>p.id))).orderBy(moduleWorkflowItems.id),wdBefore=await wdRows();
  assert.equal((await call('POST',wdPath,wd,staff)).statusCode,403);assert.equal((await call('POST',wdPath,wd,foreign,foreign.currentTenantId)).statusCode,409);assert.equal((await call('POST',wdPath,{...wd,selection:[stocked[0],{...stocked[1],version:99}]})).statusCode,409);assert.deepEqual(await wdRows(),wdBefore);
  const withdrawal=await call('POST',wdPath,wd);assert.equal(withdrawal.statusCode,201,withdrawal.body);const proof=withdrawal.json();assert.equal(proof.lines.length,2);for(const r of await wdRows()){const prior=wdBefore.find(p=>p.id===r.id)!;assert.equal(r.status,'withdrawn');assert.equal(r.version,prior.version+2);const line=proof.lines.find((p:any)=>p.id===r.id);assert.deepEqual(r.data,{...prior.data,binCode:wd.destination,binTransferId:line.movementId,custodyCause:wd.cause,noticeSentOn:wd.noticeOn,noticeReference:wd.noticeReference,pickupDueOn:wd.pickupDueOn});}
  assert.deepEqual((await call('GET',wdPath+'?requestId='+wd.requestId)).json(),proof);assert.deepEqual((await call('POST',wdPath,wd)).json(),proof);assert.equal((await call('POST',wdPath,{...wd,destination:'BACK/A8'})).statusCode,409);
  const rebinPath='/pickup-bin-relocation',rebinBefore=await wdRows(),rebin={requestId:randomUUID(),consignorId:party.id,destination:'BACK/A10',reason:'Physically reorganized the existing pickup shelf',reviewed:true,selection:rebinBefore.map(r=>({id:r.id,version:r.version,sku:String(r.data.sku),from:String(r.data.binCode),movementId:String(r.data.binTransferId),noticeOn:String(r.data.noticeSentOn),noticeReference:String(r.data.noticeReference),pickupDueOn:String(r.data.pickupDueOn),termsId:String(r.data.custodyTermsId)}))};
  const firstRebin=rebin.selection[0];assert.equal((await call('POST','',{kind:'bin_transfer',title:'Generic rejected withdrawn move',data:{stockId:firstRebin.id,expectedVersion:firstRebin.version,expectedFrom:firstRebin.from,destination:rebin.destination,sku:firstRebin.sku,reference:'GENERIC-REBIN',reason:rebin.reason,reviewed:true}})).statusCode,409);
  assert.equal((await call('POST',rebinPath,rebin,staff)).statusCode,403);assert.equal((await call('POST',rebinPath,rebin,foreign,foreign.currentTenantId)).statusCode,409);
  assert.equal((await call('POST',rebinPath,{...rebin,selection:[rebin.selection[0],{...rebin.selection[1],noticeReference:'CHANGED'}]})).statusCode,409);assert.deepEqual(await wdRows(),rebinBefore);
  const moved=await call('POST',rebinPath,rebin);assert.equal(moved.statusCode,201,moved.body);const relocated=moved.json();assert.equal(relocated.lines.length,2);
  for(const r of await wdRows()){const old=rebinBefore.find(p=>p.id===r.id)!,line=relocated.lines.find((p:any)=>p.id===r.id);assert.equal(r.status,'withdrawn');assert.equal(r.version,old.version+1);assert.deepEqual(r.data,{...old.data,binCode:rebin.destination,binTransferId:line.newMovementId});}
  assert.deepEqual((await call('GET',rebinPath+'?requestId='+rebin.requestId)).json(),relocated);assert.deepEqual((await call('POST',rebinPath,rebin)).json(),relocated);assert.equal((await call('POST',rebinPath,{...rebin,destination:'BACK/A11'})).statusCode,409);
  const rebinPickup={...command,requestId:randomUUID(),bin:rebin.destination,selection:relocated.lines.map((l:any)=>({id:l.id,version:l.newVersion,sku:l.sku}))};
  const duplicateHandoff=await call('POST',path+'/preview',rebinPickup);assert.equal(duplicateHandoff.statusCode,409,duplicateHandoff.body);
  const relocatedPreview=await call('POST',path+'/preview',{...rebinPickup,handoffReference:'SYN-HANDBACK-REBIN'});assert.equal(relocatedPreview.statusCode,200,relocatedPreview.body);
  const donor=await create('consignor',{reference:'SYN-DONOR'});
  await create('custody_terms',{consignorId:donor.id,effectiveOn:today,saleWindowDays:3,minimumNoticeDays:7,donationAllowed:true,sourceReference:'SYN-DONATION-TERMS',reviewed:true});
  const due=new Date(Date.now()+8*86400000).toISOString().slice(0,10);
  const deniedA=await item(7,party.id,'BACK/A1',due),deniedB=await item(8,party.id,'BACK/A1',due);
  const e=await item(5,donor.id,'BACK/A1',due),f=await item(6,donor.id,'BACK/A1',due);
  const donation={...command,requestId:randomUUID(),consignorId:donor.id,handoffOn:due,handoffReference:'SYN-DONATED',handoffRecipient:'Synthetic recipient',selection:[e,f],donationAuthorization:'SYN-AUTH-ALL-TAGS'};
  delete process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH;
  assert.equal((await call('POST',path+'/preview',donation)).statusCode,409);
  process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH='1';
  assert.equal((await call('POST',path+'/preview',donation)).statusCode,409); // future handoff
  t.mock.timers.enable({apis:['Date'],now:new Date(due+'T12:00:00Z')});
  const original=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[e.id,f.id])).orderBy(moduleWorkflowItems.id);
  assert.equal((await call('POST',path+'/preview',{...donation,donationAuthorization:donation.handoffReference})).statusCode,409);
  assert.equal((await call('POST',path+'/preview',{...donation,donationAuthorization:'SYN-DONATION-TERMS'})).statusCode,409);
  assert.equal((await call('POST',path+'/preview',{...donation,consignorId:party.id,selection:[deniedA,deniedB]})).statusCode,409);
  assert.equal((await call('POST',path+'/preview',donation,staff)).statusCode,403);
  const donationPreview=await call('POST',path+'/preview',donation);assert.equal(donationPreview.statusCode,200,donationPreview.body);
  const dp=donationPreview.json();assert.equal(dp.disposition,'donated');assert.equal(dp.donationAuthorization,donation.donationAuthorization);assert.equal(dp.lines[0].termsReference,'SYN-DONATION-TERMS');
  const donationSave={command:donation,previewDigest:dp.previewDigest,confirmed:true};
  assert.equal((await call('POST',path,{...donationSave,command:{...donation,donationAuthorization:'SYN-OTHER-AUTH'}})).statusCode,409);
  assert.deepEqual(await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[e.id,f.id])).orderBy(moduleWorkflowItems.id),original);
  const savedDonation=await call('POST',path,donationSave);assert.equal(savedDonation.statusCode,201,savedDonation.body);
  const newRows=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[e.id,f.id])).orderBy(moduleWorkflowItems.id);
  for(const [i,row] of newRows.entries()){assert.equal(row.status,'donated');assert.equal(row.version,original[i].version+1);assert.deepEqual(row.data,{...original[i].data,handoffOn:due,handoffReference:donation.handoffReference,handoffRecipient:donation.handoffRecipient,donationAuthorization:donation.donationAuthorization});}
  delete process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH;
  assert.deepEqual((await call('GET',path+'?requestId='+donation.requestId)).json(),savedDonation.json()); assert.deepEqual((await call('GET',byTag(e))).json(),savedDonation.json());
  assert.deepEqual((await call('POST',path,donationSave)).json(),savedDonation.json());
  assert.equal(await count(),2);

 }finally{t.mock.timers.reset();if(oldFlag===undefined)delete process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH;else process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH=oldFlag;await app.close();for(const u of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));}for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
