import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {CONSIGNMENT_MAPPED_POS_MAPPING,encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('signed excluded POS row review preserves its original source and native sales',async()=>{
 await ensureSchemaReady();
 process.env.SESSION_SECRET||='pos-source-exception-disposable-only';
 const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
 try{
  for(let i=0;i<3;i++)people.push(await createTestUser());
  const [owner,member,outsider]=people,tenant=owner.currentTenantId;
  const mod=await createTestModule('consignment');moduleId=mod.id;
  await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,
    moduleId:mod.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:member.id,role:'member'});
  await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:member.id,moduleId:mod.id,accessLevel:'user'});
  const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
  app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const path='/v1/modules/consignment/industry-operations';
  const call=(method:'GET'|'POST'|'PATCH',payload?:object,user=owner,tenantId=tenant,url=path)=>app!.inject({method,url,payload,
    headers:{'x-tenant-id':tenantId,authorization:'Bearer '+signToken({
     userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
   })}});
  const source={kind:'pos_evidence_review',status:'recorded',title:'Synthetic reviewed mapped register file',data:{
    ...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:2003},{line:3,reason:'invalid',basis:0},{line:4,reason:'changed',basis:0}]),
    mappingVersion:CONSIGNMENT_MAPPED_POS_MAPPING,sourceProfile:'item_detail',mappingSha256:'b'.repeat(64),
    normalizedRowsSha256:'c'.repeat(64),sourceSha256:'a'.repeat(64),totalRows:3,reviewed:1,duplicates:0,conflicts:1,
    invalid:1,unresolved:0,saleBasisCents:2003,refundBasisCents:0,
  }};
  const recorded=await call('POST',source);assert.equal(recorded.statusCode,201,recorded.body);
  const row=recorded.json(),url=path+'/pos-exceptions/'+row.id+'/3',ref='00000000-0000-4000-8000-000000000001';
  const command={expectedVersion:row.version,sourceSha256:'a'.repeat(64),sourceReason:'invalid',reference:ref,
    disposition:'source_reexport_required',reviewed:true};
  assert.equal((await call('GET',undefined,member,tenant,url)).statusCode,403);
  assert.equal((await call('GET',undefined,outsider,outsider.currentTenantId,url)).statusCode,404);
  assert.equal((await call('GET',undefined,owner,tenant,url.replace(/3$/,'2'))).statusCode,404);
  assert.equal((await call('POST',{...command,sourceSha256:'d'.repeat(64)},owner,tenant,url)).statusCode,409);
  assert.equal((await call('POST',{...command,disposition:'promote_to_sale'},owner,tenant,url)).statusCode,409);
  assert.equal((await call('POST',{...command,rawRow:'private source'},owner,tenant,url)).statusCode,400);
  const two=await Promise.all([call('POST',command,owner,tenant,url),call('POST',command,owner,tenant,url)]);
  assert.deepEqual(two.map(r=>r.statusCode).sort(),[200,201],two.map(r=>r.body).join(' '));
  const get=await call('GET',undefined,owner,tenant,url);
  assert.equal(get.headers['cache-control'],'private, no-store');assert.equal(get.json().receipt.disposition,'source_reexport_required');
  assert.equal((await call('POST',{...command,sourceReason:'changed'},owner,tenant,url.replace(/3$/,'4'))).statusCode,409);
  assert.equal((await call('PATCH',{expectedVersion:1,title:'Rewrite'},owner,tenant,path+'/'+get.json().receipt.id)).statusCode,404);
  const rows=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
    eq(moduleWorkflowItems.moduleSlug,'consignment')));
  assert.equal(rows.length,1);assert.deepEqual(rows[0].data,source.data);assert.equal(rows[0].version,row.version);
 }finally{
  await app?.close();
  const ids=people.map(u=>u.currentTenantId);
  if(ids.length){
   await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
   await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
   await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
  }
  if(people[0]&&people[1])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,people[0].currentTenantId),eq(tenantUsers.userId,people[1].id)));
  for(const u of people)await cleanupUser(u.id);
  if(moduleId)await cleanupModule(moduleId);
 }
});
