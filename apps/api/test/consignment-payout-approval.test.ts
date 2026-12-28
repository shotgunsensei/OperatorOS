import assert from 'node:assert/strict';
import test from 'node:test';
import {eq} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const base='/v1/modules/consignment/industry-operations';
test('signed minimum payout threshold and independent manager approval pin exact external record without moving funds',async()=>{
 await ensureSchemaReady();const users:Awaited<ReturnType<typeof createTestUser>>[]=[];let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;const old=process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL;
 try{for(let i=0;i<4;i++)users.push(await createTestUser());const [owner,bookkeeper,clerk,foreign]=users,tenant=owner.currentTenantId;moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));await db.insert(tenantUsers).values([bookkeeper,clerk].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:bookkeeper.id,moduleId,accessLevel:'manager'},{tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'}]);
  const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default,{signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const call=async(method:'GET'|'POST'|'PATCH',expected:number,path='',payload?:object,user=owner,scope=tenant)=>{const r=await app!.inject({method,url:base+path,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r.json();};
  const post=(kind:string,data:object)=>({kind,title:'Synthetic '+kind,data}),create=(kind:string,data:object)=>call('POST',201,'',post(kind,data));
  const now=new Date(),first=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-2,3)).toISOString().slice(0,10),today=now.toISOString().slice(0,10);
  async function worksheet(ref:string,cents:number){const party=await create('consignor',{reference:ref});const item=await create('stock_item',{consignorId:party.id,sku:'SKU-'+ref,askingPriceCents:2500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});const floor=await call('PATCH',200,'/'+item.id,{expectedVersion:item.version,status:'on_floor'});await call('PATCH',200,'/'+item.id,{expectedVersion:floor.version,status:'sold',data:{saleCents:cents,saleDate:first}});const statement=await create('period_statement',{consignorId:party.id,month:first.slice(0,7)});return create('payout_worksheet',{consignorId:party.id,statementId:statement.id});}
  const small=await worksheet('PAYOUT-SMALL',1000),large=await worksheet('PAYOUT-LARGE',2000);
  const request=(w:{id:string;data:{fingerprint:string;totalCents:number}},ref:string)=>post('payout_approval_request',{worksheetId:w.id,fingerprint:w.data.fingerprint,expectedCents:w.data.totalCents,minimumCents:1000,policyReference:'SHOP-MIN-10',reference:ref,reason:'Reviewed exact shop threshold and worksheet',reviewed:true});
  const payout=(w:{id:string;data:{totalCents:number}},ref:string)=>post('recorded_batch_payout',{worksheetId:w.id,recordedPayoutCents:w.data.totalCents,externalPaidOn:today,externalPayoutRef:ref,externalMethod:'external_check'});
  delete process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL;await call('POST',409,'',request(small,'REQUEST-SMALL'));process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL='1';
  const [closed]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,large.data.statementId));assert.equal(closed.status,'closed');
  const [alternative]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:period_statement',status:'draft',title:'Synthetic competing archive',data:closed.data}).returning();
  const duplicate=(status:string)=>db.update(moduleWorkflowItems).set({status}).where(eq(moduleWorkflowItems.id,alternative.id));
  const worksheetCommand=post('payout_worksheet',{consignorId:closed.data.consignorId,statementId:closed.id});
  await call('POST',404,'',post('payout_worksheet',{consignorId:closed.data.consignorId,statementId:alternative.id}));
  assert.equal((await call('POST',200,'',worksheetCommand)).id,large.id); // nonclosed alternative excluded
  await duplicate('closed');
  await call('POST',409,'',worksheetCommand);await call('POST',409,'',request(large,'REQUEST-LARGE'));
  await duplicate('draft');
  await call('POST',409,'',payout(large,'PAID-LARGE'));await call('POST',403,'',request(large,'REQUEST-LARGE'),clerk);const low=await call('POST',201,'',request(small,'REQUEST-SMALL'));assert.equal(low.data.eligible,false);const high=await call('POST',201,'',request(large,'REQUEST-LARGE'));assert.equal(high.data.eligible,true);
  const decision=(r:{id:string;data:{worksheetId:string;fingerprint:string;expectedCents:number;minimumCents:number}},ref:string,outcome:string)=>post('payout_approval_decision',{requestId:r.id,worksheetId:r.data.worksheetId,fingerprint:r.data.fingerprint,expectedCents:r.data.expectedCents,minimumCents:r.data.minimumCents,decision:outcome,reference:ref,reason:'Independent review of actual worksheet evidence',reviewed:true});
  await call('POST',409,'',decision(low,'DECIDE-SMALL','approved'),bookkeeper);const def=await call('POST',201,'',decision(low,'DECIDE-SMALL','deferred'),bookkeeper);assert.equal(def.data.decision,'deferred');await call('POST',409,'',payout(small,'PAID-SMALL'));
  await call('POST',409,'',decision(high,'DECIDE-LARGE','approved'));await call('POST',403,'',decision(high,'DECIDE-LARGE','approved'),clerk);await call('POST',404,'',decision(high,'DECIDE-LARGE','approved'),foreign,foreign.currentTenantId);
  await duplicate('closed');await call('POST',409,'',decision(high,'DECIDE-LARGE','approved'),bookkeeper);await duplicate('draft');
  const approved=await call('POST',201,'',decision(high,'DECIDE-LARGE','approved'),bookkeeper);assert.equal(approved.data.reviewedBy,bookkeeper.id);assert.equal(approved.data.requestedBy,owner.id);
  delete process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL;await call('POST',409,'',payout(large,'PAID-LARGE'));process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL='1';
  await duplicate('closed');await call('POST',409,'',payout(large,'PAID-LARGE'));await duplicate('draft');
  const paid=await call('POST',201,'',payout(large,'PAID-LARGE'));assert.equal(paid.data.payoutApprovalId,approved.id);assert.equal(paid.data.payoutApprovalRequestId,high.id);assert.equal(paid.data.payoutApprovedOn,today);
  await call('PATCH',409,'/'+high.id,{expectedVersion:1,title:'Rewrite'});await call('PATCH',409,'/'+approved.id,{expectedVersion:1,title:'Rewrite'},bookkeeper);
  delete process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL;assert.equal((await call('POST',200,'',payout(large,'PAID-LARGE'))).id,paid.id);assert.equal((await call('GET',200,'/payout-readback/'+large.id)).id,paid.id);
  const items=(await call('GET',200)).records.filter((r:{kind:string})=>r.kind==='stock_item');assert.equal(items.filter((r:{status:string})=>r.status==='settled').length,1);assert.equal(items.filter((r:{status:string})=>r.status==='sold').length,1);
 }finally{if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL;else process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL=old;await app?.close();for(const u of users){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));await cleanupUser(u.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
