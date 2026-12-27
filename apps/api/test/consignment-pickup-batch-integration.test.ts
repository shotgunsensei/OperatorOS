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

test('signed manager confirms exact same-consignor same-bin pickups atomically and reopens original receipt without another write',async()=>{
 await ensureSchemaReady();const app=Fastify(),people=await Promise.all([createTestUser(),createTestUser(),createTestUser()]);
 const [owner,staff,foreign]=people,tenant=owner.currentTenantId,base='/v1/modules/consignment/industry-operations';let moduleId:string|undefined;
 try{
  moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId,accessLevel:'user'});
  await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=(method:'GET'|'POST'|'PATCH',path:string,payload?:object,user=owner,target=tenant)=>app.inject({method,url:base+path,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});
  const create=async(kind:string,data:object)=>{const r=await call('POST','',{kind,title:'Synthetic '+kind,data});assert.equal(r.statusCode,201,r.body);return r.json();};
  const today=new Date().toISOString().slice(0,10),party=await create('consignor',{reference:'SYN-PICKUP-A'}),other=await create('consignor',{reference:'SYN-PICKUP-B'});
  for(const p of [party,other])await create('custody_terms',{consignorId:p.id,effectiveOn:today,saleWindowDays:30,minimumNoticeDays:7,donationAllowed:false,sourceReference:'SYN-TERMS-'+p.id.slice(-8),reviewed:true});
  async function item(n:number,consignorId=party.id,destination='BACK/A1'){
   const sku='PICKUP-BATCH-'+n,s=await create('stock_item',{consignorId,sku,askingPriceCents:1000,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
   await create('bin_transfer',{stockId:s.id,expectedVersion:s.version,expectedFrom:null,destination,sku,reference:'SYN-BIN-'+n,reason:'Verified original bin',reviewed:true});
   const result=await call('PATCH','/'+s.id,{expectedVersion:s.version+1,status:'withdrawn',data:{custodyCause:'consignor_request',noticeSentOn:today,noticeReference:'SYN-NOTICE-'+n,pickupDueOn:today}});assert.equal(result.statusCode,200,result.body);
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
 }finally{await app.close();for(const u of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));}for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
