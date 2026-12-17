import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {CONSIGNMENT_MAPPED_POS_MAPPING,encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('signed mapped POS receipt stores exact reviewed classifications and commits no raw source or financial action',async()=>{
 await ensureSchemaReady();
 process.env.SESSION_SECRET||='mapped-pos-disposable-contract-only';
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
  const call=(method:'GET'|'POST',payload?:object,user=owner,tenantId=tenant)=>app!.inject({method,url:path,payload,
    headers:{'x-tenant-id':tenantId,authorization:'Bearer '+signToken({
     userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
   })}});
  const source={kind:'pos_evidence_review',status:'recorded',title:'Synthetic reviewed mapped register file',data:{
    ...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:2003},{line:3,reason:'invalid',basis:0}]),
    mappingVersion:CONSIGNMENT_MAPPED_POS_MAPPING,sourceProfile:'item_detail',mappingSha256:'b'.repeat(64),
    normalizedRowsSha256:'c'.repeat(64),sourceSha256:'a'.repeat(64),totalRows:2,reviewed:1,duplicates:0,conflicts:0,
    invalid:1,unresolved:0,saleBasisCents:2003,refundBasisCents:0,
  }};
  assert.equal((await call('POST',source,member)).statusCode,403);
  assert.equal((await call('POST',source,outsider)).statusCode,404);
  for(const altered of [{mappingSha256:'unexpected text'},{normalizedRowsSha256:''},{sourceProfile:'unknown'},
    {rawCustomer:'synthetic text must not persist'},{saleBasisCents:2004}]){
   assert.equal((await call('POST',{...source,data:{...source.data,...altered}})).statusCode,400);
  }
  const receipts=await Promise.all([call('POST',source),call('POST',source)]);
  assert.deepEqual(receipts.map(r=>r.statusCode).sort(),[200,201],receipts.map(r=>r.body).join(' '));
  assert.equal(receipts[0].json().id,receipts[1].json().id);
  assert.deepEqual(receipts[0].json().data,source.data);
  assert.equal((await call('POST',{...source,data:{...source.data,mappingSha256:'d'.repeat(64)}})).statusCode,409);
  const rows=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
    eq(moduleWorkflowItems.moduleSlug,'consignment')));
  assert.equal(rows.length,1);
  assert.equal(rows[0].itemType,'industry_v1:pos_evidence_review');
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
