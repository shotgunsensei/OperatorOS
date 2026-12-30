import assert from 'node:assert/strict';
import test from 'node:test';
import {eq,and} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('signed manager receives exact distinct split cohort all-or-none and recovers original frozen item receipts',async()=>{
 await ensureSchemaReady();const users:Awaited<ReturnType<typeof createTestUser>>[]=[];let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;const old=process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT;
 try{
  for(let i=0;i<3;i++)users.push(await createTestUser());const [owner,clerk,foreign]=users,tenant=owner.currentTenantId;moduleId=(await createTestModule('consignment')).id;
  await db.insert(tenantModules).values([owner,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
  const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default,{signToken}=await import('../src/lib/auth.js'),{registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
  app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const base='/v1/modules/consignment/industry-operations',call=async(method:'GET'|'POST'|'PATCH',expected:number,payload?:object,path='',user=owner,scope=tenant)=>{
   const r=await app!.inject({method,url:base+path,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});assert.equal(r.statusCode,expected,r.body);return r.json();};
  const create=(kind:string,data:object)=>call('POST',201,{kind,title:'Synthetic '+kind,data});
  const today=new Date().toISOString().slice(0,10),party=await create('consignor',{reference:'SYN-COHORT'}),agreement=await create('consignor_agreement',{consignorId:party.id,effectiveOn:today,consignorShareBps:6000});
  const terms=await create('custody_terms',{consignorId:party.id,effectiveOn:today,saleWindowDays:60,minimumNoticeDays:14,donationAllowed:false,sourceReference:'SYN-CUSTODY',reviewed:true});
  const oldStock=await create('stock_item',{consignorId:party.id,sku:'OLD-ITEM',askingPriceCents:1500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
  const lines=[{sku:'SYN-COHORT-A',itemTitle:'Synthetic item A',askingCents:1201,exceptionShareBps:5500},{sku:'SYN-COHORT-B',itemTitle:'Synthetic item B',askingCents:3200,exceptionShareBps:6500}];
  const cmd={kind:'intake_split_cohort',title:'Synthetic reviewed cohort',data:{consignorId:party.id,agreementId:agreement.id,agreementVersion:agreement.version,baseShareBps:6000,reference:'SYN-COHORT-REF',reason:'Reviewed distinct written item exception terms.',rows:JSON.stringify(lines),verified:true}};
  delete process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT;await call('POST',409,cmd);process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT='1';
  await call('POST',403,cmd,'',clerk);await call('POST',404,cmd,'',foreign,foreign.currentTenantId);
  await call('POST',409,{...cmd,data:{...cmd.data,agreementVersion:agreement.version+1}});
  await call('POST',400,{...cmd,data:{...cmd.data,rows:JSON.stringify([lines[0],{...lines[1],sku:lines[0].sku}])}});
  await call('POST',409,{...cmd,data:{...cmd.data,rows:JSON.stringify([lines[0],{...lines[1],sku:'OLD-ITEM'}])}});
  const rows=()=>db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment')));
  assert.equal((await rows()).filter(r=>r.itemType==='industry_v1:stock_item').length,1);
  assert.equal((await rows()).filter(r=>r.itemType==='industry_v1:intake_split_exception').length,0);
  const saved=await call('POST',201,cmd);assert.equal(saved.data.itemCount,2);
  const links=JSON.parse(saved.data.receiptRows);const records=(await call('GET',200)).records;
  for(const [i,link] of links.entries()){
   const child=records.find((r:{id:string})=>r.id===link.receiptId),stock=records.find((r:{id:string})=>r.id===link.stockId);
   assert.equal(child.data.reference,'SYN-COHORT-REF/'+(i+1));assert.equal(child.data.stockId,stock.id);assert.equal(stock.status,'received');
   assert.equal(stock.data.intakeSplitExceptionId,child.id);assert.equal(stock.data.agreementId,agreement.id);assert.equal(stock.data.custodyTermsId,terms.id);
   assert.equal(stock.data.consignorShareBps,lines[i].exceptionShareBps);assert.equal(stock.data.askingPriceCents,lines[i].askingCents);assert.equal(stock.data.saleCents,null);
  }
  assert.deepEqual(records.find((r:{id:string})=>r.id===oldStock.id),oldStock);
  assert.deepEqual(records.find((r:{id:string})=>r.id===agreement.id),agreement);
  await call('PATCH',409,{expectedVersion:1,title:'Rewrite cohort'},'/'+saved.id);
  await call('POST',409,{...cmd,data:{...cmd.data,reason:'Changed purported intake authority.'}});
  delete process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT;assert.deepEqual(await call('POST',200,cmd),saved);
  assert.equal((await rows()).filter(r=>r.itemType==='industry_v1:stock_item').length,3);
 }finally{
  if(old===undefined)delete process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT;else process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT=old;
  await app?.close();for(const u of users){await db.delete(activityFeed).where(eq(activityFeed.tenantId,u.currentTenantId));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,u.currentTenantId));await cleanupUser(u.id);}if(moduleId)await cleanupModule(moduleId);await databasePool.end();
 }
});
