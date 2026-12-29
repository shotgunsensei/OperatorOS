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

test('signed manager atomically releases matched batch stock, rejects stale and exception, recovers exact historical receipt',async()=>{
 await ensureSchemaReady();const app=Fastify(),people=await Promise.all([createTestUser(),createTestUser(),createTestUser()]);
 const [owner,staff,foreign]=people,tenant=owner.currentTenantId,base='/v1/modules/consignment/industry-operations';let moduleId:string|undefined;
 try{
  moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId,accessLevel:'user'});
  await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=(method:'GET'|'POST'|'PATCH',path:string,payload?:object,user=owner,target=tenant)=>app.inject({method,url:base+path,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});
  const create=async(kind:string,data:object)=>{const r=await call('POST','',{kind,title:'Synthetic '+kind,data});assert.equal(r.statusCode,201,r.body);return r.json();};
  const party=await create('consignor',{reference:'SYN-FLOOR-PARTY'});
  const batch=await create('batch_intake',{consignorId:party.id,reference:'SYN-FLOOR-BATCH',consignorShareBps:6000,verified:true,rowsB:'[]',rowsA:JSON.stringify(['good','fair','good','needs_review'].map((condition,i)=>({title:'Synthetic '+i,sku:'SYN-FLOOR-'+i,askingCents:1000+i,condition,category:'Home'})))});
  const original=JSON.parse(batch.data.receiptRows) as Array<{id:string;sku:string;askingCents:number}>;
  const handoff=await create('intake_review',{batchId:batch.id,batchVersion:batch.version,reference:'SYN-FLOOR-HANDOFF',observationsA:JSON.stringify(original.map((x,i)=>({id:x.id,version:1,result:i===2?'damaged':'present'}))),observationsB:'[]',verified:true});
  const selection=original.map(x=>({id:x.id,sku:x.sku,askingCents:x.askingCents,version:1}));const command={requestId:randomUUID(),batchVersion:batch.version,handoffId:handoff.id,handoffVersion:handoff.version,reviewed:true,selection:selection.slice(0,2)};
  const path='/intake-floor-batch/'+batch.id,read=path+'?requestId='+command.requestId;
  const stock=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,selection.map(x=>x.id)));
  const before=await stock();const count=async()=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.moduleSlug,'consignment-intake-floor-batch-private'))).filter(r=>r.tenantId===tenant).length;
  assert.equal((await call('GET',read)).statusCode,404);assert.equal(await count(),0);
  assert.equal((await call('POST',path,command,staff)).statusCode,403);assert.equal((await call('POST',path,command,foreign,foreign.currentTenantId)).statusCode,404);
  assert.equal((await call('POST',path,{...command,selection:[selection[0],{...selection[1],version:2}]})).statusCode,409);
  for(const blocked of [selection[2],selection[3]])assert.equal((await call('POST',path,{...command,selection:[selection[0],blocked]})).statusCode,409);
  assert.equal((await call('POST',path,{...command,selection:[selection[0],{...selection[1],askingCents:9999}]})).statusCode,409);
  assert.deepEqual(await stock(),before);assert.equal(await count(),0);
  const results=await Promise.all([call('POST',path,command),call('POST',path,command)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201],results.map(r=>r.body).join(' '));assert.deepEqual(results[0].json(),results[1].json());
  const result=results[0].json();assert.equal(result.lines.length,2);assert.equal(await count(),1);
  for(const after of await stock()){const old=before.find(x=>x.id===after.id)!;assert.deepEqual(after.data,old.data);assert.equal(after.status,command.selection.some(x=>x.id===after.id)?'on_floor':'received');assert.equal(after.version,old.version+(command.selection.some(x=>x.id===after.id)?1:0));}
  assert.equal((await call('POST',path,{...command,selection:[...command.selection].reverse()})).statusCode,409);
  assert.equal((await call('POST',path,{...command,requestId:randomUUID()})).statusCode,409);
  assert.equal((await call('GET',read,undefined,staff)).statusCode,403);assert.equal((await call('GET',read,undefined,foreign,foreign.currentTenantId)).statusCode,404);
  assert.deepEqual((await call('GET',read)).json(),result);assert.deepEqual((await call('GET',path)).json().receipts,[result]);
  const changed=await call('PATCH','/'+selection[0].id,{expectedVersion:2,title:'Later independent stock title'});assert.equal(changed.statusCode,200,changed.body);
  assert.deepEqual((await call('GET',read)).json(),result);assert.equal(await count(),1);
  const placementBatch=await create('batch_intake',{consignorId:party.id,reference:'SYN-FLOOR-PLACEMENT',consignorShareBps:6000,verified:true,rowsB:'[]',rowsA:JSON.stringify(['good','fair','needs_review'].map((condition,i)=>({title:'Synthetic placement '+i,sku:'SYN-PLACE-'+i,askingCents:2000+i,condition,category:'Home'})))});
  const placementOriginal=JSON.parse(placementBatch.data.receiptRows) as Array<{id:string;sku:string;askingCents:number}>;
  const placementHandoff=await create('intake_review',{batchId:placementBatch.id,batchVersion:placementBatch.version,reference:'SYN-PLACEMENT-HANDOFF',observationsA:JSON.stringify(placementOriginal.map(l=>({id:l.id,version:1,result:'present'}))),observationsB:'[]',verified:true});
  const placementLines=placementOriginal.map(l=>({id:l.id,version:1,sku:l.sku,askingCents:l.askingCents,from:null}));
  const placement={requestId:randomUUID(),batchVersion:placementBatch.version,handoffId:placementHandoff.id,handoffVersion:placementHandoff.version,reviewed:true,destination:'FLOOR/B3',reason:'Physically checked and placed exact receiving tags',selection:placementLines.slice(0,2)},placementPath='/intake-floor-placement/'+placementBatch.id;
  const placedRows=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,placementLines.map(x=>x.id))).orderBy(moduleWorkflowItems.id),placementBefore=await placedRows();
  assert.equal((await call('POST',placementPath,placement,staff)).statusCode,403);assert.equal((await call('POST',placementPath,placement,foreign,foreign.currentTenantId)).statusCode,409);
  assert.equal((await call('POST',placementPath,{...placement,selection:[placementLines[0],placementLines[2]]})).statusCode,409);
  assert.equal((await call('POST',placementPath,{...placement,selection:[placementLines[0],{...placementLines[1],from:'RECV/A1'}]})).statusCode,409);assert.deepEqual(await placedRows(),placementBefore);
  const moved=await call('POST',placementPath,placement);assert.equal(moved.statusCode,201,moved.body);const placed=moved.json();assert.equal(placed.lines.length,2);
  for(const r of await placedRows()){const old=placementBefore.find(x=>x.id===r.id)!,line=placed.lines.find((l:any)=>l.id===r.id);assert.equal(r.status,line?'on_floor':'received');assert.equal(r.version,old.version+(line?2:0));assert.deepEqual(r.data,line?{...old.data,binCode:placement.destination,binTransferId:line.movementId}:old.data);}
  assert.deepEqual((await call('POST',placementPath,placement)).json(),placed);assert.deepEqual((await call('GET',placementPath+'?requestId='+placement.requestId)).json(),placed);assert.equal((await call('POST',placementPath,{...placement,destination:'FLOOR/B4'})).statusCode,409);
 }finally{await app.close();for(const u of people){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));}for(const u of people)await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
