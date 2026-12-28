import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed original manager corrects unused imported identity and future exact source mapping without deleting or issuing credits',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const user=await createTestUser();people.push(user);return user;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),viewer=await create(),outsider=await create();
  const tenant=manager.currentTenantId,other=outsider.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:other,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:viewer.id,role:'viewer'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},
    {tenantId:tenant,userId:viewer.id,moduleId:mod.id,accessLevel:'none'},{tenantId:other,userId:outsider.id,moduleId:mod.id,accessLevel:'manager'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/native-import';
  const call=(method:'GET'|'POST',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const ordinary=async()=>check(await call('GET',base),200).records as any[];
  const native=async(kind:string,title:string,data:Record<string,unknown>,actor=manager,workspace=tenant)=>check(await call('POST',base,actor,{kind,title,data},workspace),201);
  const house=await native('household','Existing household',{handoff:'PRIVATE untouched note'}),pet=await native('pet_profile','Existing dog',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const foreign=await native('household','Foreign household',{handoff:''},outsider,other);
  const header='type,reference,household_ref,name,species,native_id';
  const source={namespace:'legacy-PET16',expectedHouseholds:2,expectedPets:3,csv:[header,
    'household,H1,,Existing household,,'+house.id,
    'pet,P1,H1,Existing dog,Dog,'+pet.id,
    'pet,P2,H1,New dog,Dog,',
    'household,H2,,"New, household",,',
    'pet,P3,H2,New cat,Cat,',
    'pet,P3,H2,New cat,Cat,'].join('\n')};

  const p=check(await call('POST',path+'/preview',manager,source),200),cmd={...source,requestId:randomUUID(),sourceDigest:p.sourceDigest,previewDigest:p.previewDigest,confirmed:true};
  const original=check(await call('POST',path+'/commit',manager,cmd),201).receipt;
  const h2=original.rows.find((r:any)=>r.ref==='H2'),p2=original.rows.find((r:any)=>r.ref==='P2'),p3=original.rows.find((r:any)=>r.ref==='P3');
  const correction=path+'/correction',h={importRequestId:cmd.requestId,nativeId:h2.nativeId,correctedName:'Corrected home',correctedSpecies:'',reason:'source_name_error'};
  check(await call('POST',correction+'/preview',secondManager,h),409);
  check(await call('POST',correction+'/preview',viewer,h),403);
  check(await call('POST',correction+'/preview',manager,{...h,nativeId:house.id}),409);
  const hv=check(await call('POST',correction+'/preview',manager,h),200);assert.equal(hv.oldName,'New, household');assert.equal(hv.retainedPets,1);
  const hc={...h,commandId:randomUUID(),reviewDigest:hv.reviewDigest,confirmed:true};
  check(await call('POST',correction,manager,{...hc,reviewDigest:'0'.repeat(64)}),409);
  const both=await Promise.all([call('POST',correction,manager,hc),call('POST',correction,manager,hc)]);
  const hr=check(both[0],200).receipt;assert.deepEqual(check(both[1],200).receipt,hr);assert.ok(hr.correctionReceiptId);assert.equal(hr.receiptId,original.receiptId);
  assert.equal(hr.nativeId,h2.nativeId);assert.equal(hr.currentName,'Corrected home');
  assert.deepEqual(check(await call('GET',correction+'/receipt?commandId='+hc.commandId),200).receipt,hr);
  assert.deepEqual(check(await call('GET',path+'/receipt?requestId='+cmd.requestId),200).receipt,original);
  const old=check(await call('POST',path+'/preview',manager,source),200);assert.ok(old.blocked>0);
  const newSource={...source,csv:source.csv.replace('"New, household"','Corrected home')};
  const same=check(await call('POST',path+'/preview',manager,newSource),200);assert.equal(same.existing,5);assert.equal(same.canCommit,false);
  const petFix={importRequestId:cmd.requestId,nativeId:p3.nativeId,correctedName:'Corrected animal',correctedSpecies:'Dog',reason:'source_name_and_species_error'};
  const pv=check(await call('POST',correction+'/preview',manager,petFix),200);assert.equal(pv.oldSpecies,'Cat');
  const pc={...petFix,commandId:randomUUID(),reviewDigest:pv.reviewDigest,confirmed:true};
  const pr=check(await call('POST',correction,manager,pc),200).receipt;assert.equal(pr.nativeId,p3.nativeId);assert.equal(pr.currentSpecies,'Dog');
  const correctedCsv={...newSource,csv:newSource.csv.replaceAll('New cat,Cat,','Corrected animal,Dog,')},after=check(await call('POST',path+'/preview',manager,correctedCsv),200);
  assert.equal(after.existing,5);assert.equal(after.blocked,0);assert.equal(after.canCommit,false);
  const today=new Date().toISOString().slice(0,10),pack=await native('visit_package','Existing balance',{petId:p2.nativeId,credits:5,noShowPolicy:'release',serviceType:'training',validFrom:today,validThrough:today});
  check(await call('POST',correction+'/preview',manager,{...petFix,nativeId:p2.nativeId,correctedName:'Cannot change used dog',correctedSpecies:'Dog',reason:'source_name_error'}),409);
  const all=await ordinary();assert.equal(all.find(r=>r.id===p3.nativeId).data.householdId,h2.nativeId);assert.equal(all.find(r=>r.id===p3.nativeId).version,2);
  assert.equal(all.find(r=>r.id===h2.nativeId).version,2);assert.equal(all.find(r=>r.id===p2.nativeId).title,'New dog');
  assert.deepEqual(all.find(r=>r.id===pack.id).data,pack.data);assert.equal(all.some(r=>r.kind.includes('private_pet_import')),false);
  const rows=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  assert.equal(rows.filter(r=>r.itemType==='industry_v1:private_pet_import_correction').length,2);
  assert.equal(rows.filter(r=>r.itemType==='industry_v1:private_pet_import_binding').length,5);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
