import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess,users} from '../src/schema.js';
import {CONSIGNMENT_MAPPED_POS_MAPPING,encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('signed POS witness reopens original native line without exposing reference or notes',async()=>{
 await ensureSchemaReady();
 process.env.SESSION_SECRET||='pos-native-line-disposable-only';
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
  const call=(method:'GET'|'POST',payload?:object,user=owner,tenantId=tenant,url=path)=>app!.inject({method,url,payload,
    headers:{'x-tenant-id':tenantId,authorization:'Bearer '+signToken({
     userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
   })}});
  const source={kind:'pos_evidence_review',status:'recorded',title:'Synthetic reviewed mapped register file',data:{
    ...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:2003},{line:3,reason:'invalid',basis:0}]),
    mappingVersion:CONSIGNMENT_MAPPED_POS_MAPPING,sourceProfile:'item_detail',mappingSha256:'b'.repeat(64),
    normalizedRowsSha256:'c'.repeat(64),sourceSha256:'a'.repeat(64),totalRows:2,reviewed:1,duplicates:0,conflicts:0,
    invalid:1,unresolved:0,saleBasisCents:2003,refundBasisCents:0,
  }};
  const saved=await call('POST',source);assert.equal(saved.statusCode,201,saved.body);
  const original=saved.json(),on='2026-12-10',receiptId='00000000-0000-4000-8000-000000000001',
    stockId='00000000-0000-4000-8000-000000000002',externalReference='SYNTH-EXTERNAL-PRIVATE';
  const common={tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment'};
  await db.insert(moduleWorkflowItems).values([
   {...common,id:receiptId,itemType:'industry_v1:recorded_cart',status:'recorded',title:'Synthetic native receipt',
    data:{tenderReference:externalReference,recordedOn:on,recordedTenderCents:2404,note:'private tender note',
      receiptLines:JSON.stringify([{id:stockId,sku:'TAG-ABC',proceedsCents:2003}])}},
   {...common,id:stockId,itemType:'industry_v1:stock_item',status:'settled',version:4,title:'Synthetic source stock',
    data:{sku:'TAG-ABC',saleCents:2003,saleDate:on,checkoutReceiptId:receiptId,checkoutTenderRef:externalReference}},
  ]);
  const association=await call('POST',{kind:'pos_sale_association',title:'Synthetic POS association',data:{sourceId:original.id,
    sourceSha256:source.data.sourceSha256,rowNumber:2,stockId,expectedVersion:4,sourceSku:'TAG-ABC',sourceSaleOn:on,
    externalReference,reason:'Private reconciliation note retained in original only.',reviewed:true}});
  assert.equal(association.statusCode,201,association.body);
  const link=association.json(),url=path+'/pos-native-line/'+link.id+'?sourceId='+original.id+'&sourceVersion='+original.version+
    '&associationVersion='+link.version+'&sourceSha256='+source.data.sourceSha256+'&row=2';
  assert.equal((await call('GET',undefined,member,tenant,url)).statusCode,403);
  assert.equal((await call('GET',undefined,outsider,outsider.currentTenantId,url)).statusCode,404);
  assert.equal((await call('GET',undefined,owner,tenant,url.replace('row=2','row=3'))).statusCode,404);
  assert.equal((await call('GET',undefined,owner,tenant,url.replace('sourceVersion=1','sourceVersion=2'))).statusCode,404);
  const proof=await call('GET',undefined,owner,tenant,url);
  assert.equal(proof.statusCode,200,proof.body);assert.equal(proof.headers['cache-control'],'private, no-store');
  assert.deepEqual(proof.json(),{sourceLine:2,recordedOn:on,originalItemCents:2003,originalReceiptId:receiptId,stage:'settled',sku:'TAG-ABC'});
  assert.doesNotMatch(proof.body,/SYNTH-EXTERNAL-PRIVATE|private tender note|Private reconciliation/);
  // Platform support alone must not make someone a manager of this private receipt.
  await db.update(users).set({platformRole:'super_admin'}).where(eq(users.id,outsider.id));
  let outsideSupport;
  try{
    outsideSupport=await call('GET',undefined,outsider,tenant,url);
  }finally{
    await db.update(users).set({platformRole:'user'}).where(eq(users.id,outsider.id));
  }
  assert.equal(outsideSupport.statusCode,403,outsideSupport.body);
  assert.doesNotMatch(outsideSupport.body,/TAG-ABC/);
  const memberGrant=and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,member.id),
    eq(tenantUserModuleAccess.moduleId,mod.id));
  await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(memberGrant);
  try{
    const authorizedMember=await call('GET',undefined,member,tenant,url);
    assert.equal(authorizedMember.statusCode,200,authorizedMember.body);
    assert.deepEqual(authorizedMember.json(),proof.json());
  }finally{
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(memberGrant);
  }
  const stock=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,stockId));
  assert.equal(stock[0].version,4);assert.equal(stock[0].status,'settled');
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
