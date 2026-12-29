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

test('reviewed native household and pet import resolves exact relationships, deduplicates, commits atomically and reopens actor receipt',async()=>{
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
  const before=await ordinary();
  const preview=(data=source,actor=manager)=>call('POST',path+'/preview',actor,data);
  check(await preview(source,viewer),403);
  check(await call('POST',path+'/preview',manager,{...source,expectedPets:2}),409);
  check(await preview({...source,csv:source.csv.replace('pet,P3,H2,New cat,Cat,','pet,P3,H2,New cat,Other,')}),400);
  check(await preview({...source,csv:source.csv+'\nopen_credit,C1,,,,',expectedPets:3}),400);
  assert.deepEqual(await ordinary(),before);
  const p=check(await preview(),200);
  assert.deepEqual([p.households,p.pets,p.repeated,p.created,p.linked,p.existing,p.blocked,p.canCommit],[2,3,1,3,2,0,0,true]);
  assert.equal(p.rows.find((r:any)=>r.ref==='P1').recordId,pet.id);
  assert.equal(p.rows.find((r:any)=>r.ref==='P2').action,'create');assert.equal(p.rows.find((r:any)=>r.ref==='P3').householdRef,'H2');
  assert.equal((await preview()).headers['cache-control'],'private, no-store');
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE|Foreign household/);
  assert.deepEqual(await ordinary(),before);
  const mismatch=check(await preview({namespace:'foreign',expectedHouseholds:1,expectedPets:0,csv:header+'\nhousehold,H,,Foreign household,,'+foreign.id}),200);
  assert.equal(mismatch.blocked,1);assert.equal(mismatch.canCommit,false);
  const ambiguous=check(await preview({namespace:'name-match',expectedHouseholds:1,expectedPets:0,csv:header+'\nhousehold,H,,Existing household,,'}),200);
  assert.equal(ambiguous.blocked,1);assert.equal(ambiguous.canCommit,false);
  const badParent=check(await preview({namespace:'relationship',expectedHouseholds:1,expectedPets:1,csv:[header,'household,H,,New unrelated,,','pet,P,H,Existing dog,Dog,'+pet.id].join('\n')}),200);
  assert.equal(badParent.blocked,1);assert.equal(badParent.canCommit,false);
  // All-or-none: a newly created manual record after preview invalidates the
  // exact batch instead of importing the other newly proposed rows.
  const staleSource={namespace:'stale',expectedHouseholds:2,expectedPets:0,csv:[header,'household,S1,,Stale one,,','household,S2,,Stale two,,'].join('\n')};
  const stalePreview=check(await preview(staleSource),200);await native('household','Stale two',{handoff:''});
  const staleCommand={...staleSource,requestId:randomUUID(),sourceDigest:stalePreview.sourceDigest,previewDigest:stalePreview.previewDigest,confirmed:true};
  check(await call('POST',path+'/commit',manager,staleCommand),409);
  assert.equal((await ordinary()).some(r=>r.title==='Stale one'),false);
  const cmd={...source,requestId:randomUUID(),sourceDigest:p.sourceDigest,previewDigest:p.previewDigest,confirmed:true};
  check(await call('POST',path+'/commit',manager,{...cmd,confirmed:false}),400);
  check(await call('POST',path+'/commit',secondManager,cmd),409);
  const [a,b]=await Promise.all([call('POST',path+'/commit',manager,cmd),call('POST',path+'/commit',manager,cmd)]);
  assert.deepEqual([a.statusCode,b.statusCode].sort(),[200,201]);const result=a.json().receipt;
  assert.deepEqual(result,b.json().receipt);
  assert.deepEqual([result.created,result.linked,result.existing,result.repeated],[3,2,0,1]);
  assert.equal(result.rows.length,5);assert.equal(new Set(result.rows.map((r:any)=>r.nativeId)).size,5);
  assert.equal(result.rows.find((r:any)=>r.ref==='H1').nativeId,house.id);
  assert.equal(result.rows.find((r:any)=>r.ref==='P1').nativeId,pet.id);
  const after=await ordinary(),h2=after.find(r=>r.title==='New, household'),p2=after.find(r=>r.title==='New dog'),p3=after.find(r=>r.title==='New cat');
  assert.equal(p2.data.householdId,house.id);assert.equal(p3.data.householdId,h2.id);
  assert.deepEqual(after.find(r=>r.id===house.id),before.find(r=>r.id===house.id));assert.deepEqual(after.find(r=>r.id===pet.id),before.find(r=>r.id===pet.id));
  assert.equal(after.some(r=>r.kind.includes('private_pet_import')),false);
  assert.equal(after.filter(r=>r.kind==='household').length,3);assert.equal(after.filter(r=>r.kind==='pet_profile').length,3);
  assert.deepEqual(after.filter(r=>/credit|payment|package|waiver|grant/.test(r.kind)),before.filter(r=>/credit|payment|package|waiver|grant/.test(r.kind)));
  const receiptUrl=path+'/receipt?requestId='+cmd.requestId;
  assert.deepEqual(check(await call('GET',receiptUrl),200).receipt,result);
  check(await call('GET',receiptUrl,secondManager),409);check(await call('GET',receiptUrl,viewer),403);
  check(await call('GET',receiptUrl,outsider,undefined,other),404);
  check(await call('POST',path+'/commit',manager,{...cmd,previewDigest:'0'.repeat(64)}),409);
  const again=check(await preview(),200);assert.equal(again.existing,5);assert.equal(again.created,0);assert.equal(again.linked,0);assert.equal(again.canCommit,false);
  // Same source refs without IDs still use the immutable namespace mapping,
  // never names, and changed source terms are blocked.
  const repeated=check(await preview({...source,csv:source.csv.replace(house.id,'').replace(pet.id,'')}),200);
  assert.equal(repeated.existing,5);assert.equal(repeated.canCommit,false);
  const refused=check(await preview({...source,csv:source.csv.replace('New dog','Different dog')}),200);assert.equal(refused.blocked,1);
  const today=new Date().toISOString().slice(0,10),pack=await native('visit_package','Existing balance',{petId:p2.id,credits:5,noShowPolicy:'release',serviceType:'training',validFrom:today,validThrough:today});
  const creditPath=path+'/credits',creditHeader='reference,household_ref,pet_ref,package_id,service,valid_from,valid_through,opening_credits';
  const creditLine=['C1','H1','P2',pack.id,'training',today,today,3].join(',');
  const creditSource={importRequestId:cmd.requestId,asOf:today,expectedCredits:3,csv:[creditHeader,creditLine,creditLine].join('\n')};
  const creditPreview=()=>call('POST',creditPath+'/preview',manager,creditSource);
  const nativeBefore=await ordinary();
  check(await call('POST',creditPath+'/preview',viewer,creditSource),403);
  check(await call('POST',creditPath+'/preview',secondManager,creditSource),409);
  check(await call('POST',creditPath+'/preview',manager,{...creditSource,expectedCredits:4}),409);
  const reviewed=check(await creditPreview(),200);
  assert.equal(reviewed.sourceTotal,3);assert.equal(reviewed.nativeTotal,5);assert.equal(reviewed.repeated,1);
  assert.equal(reviewed.rows[0].state,'discrepancy');assert.equal(reviewed.rows[0].delta,-2);
  assert.equal(reviewed.reversal.find((r:any)=>r.ref==='P2').state,'review_dependencies');
  assert.ok(reviewed.reversal.find((r:any)=>r.ref==='P2').dependencies.some((d:any)=>d.id===pack.id));
  assert.equal(reviewed.reversal.find((r:any)=>r.ref==='H1').state,'retain_existing');
  assert.doesNotMatch(JSON.stringify(reviewed),/PRIVATE|Foreign household/);
  const unverified=check(await call('POST',creditPath+'/preview',manager,{...creditSource,csv:creditSource.csv.replaceAll('training','walking')}),200);
  assert.equal(unverified.nativeTotal,null);assert.equal(unverified.rows[0].state,'unverified');
  const creditCmd={...creditSource,requestId:randomUUID(),sourceDigest:reviewed.sourceDigest,previewDigest:reviewed.previewDigest,confirmed:true};
  const saved=check(await call('POST',creditPath+'/record',manager,creditCmd),201).receipt;
  assert.deepEqual(check(await call('POST',creditPath+'/record',manager,creditCmd),200).receipt,saved);
  check(await call('POST',creditPath+'/record',manager,{...creditCmd,csv:creditSource.csv+'\n'}),409);
  assert.deepEqual(check(await call('GET',creditPath+'/receipt?requestId='+creditCmd.requestId),200).receipt,saved);
  check(await call('GET',creditPath+'/receipt?requestId='+creditCmd.requestId,secondManager),409);
  assert.deepEqual(await ordinary(),nativeBefore);
  const pending=check(await creditPreview(),200);
  await native('visit_package','Another dependent package',{petId:p2.id,credits:2,noShowPolicy:'release',serviceType:'walking',validFrom:today,validThrough:today});
  check(await call('POST',creditPath+'/record',manager,{...creditSource,requestId:randomUUID(),sourceDigest:pending.sourceDigest,previewDigest:pending.previewDigest,confirmed:true}),409);
  const nativeReceipt=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.itemType,'industry_v1:private_pet_import_receipt'),sql`${moduleWorkflowItems.data}->>'requestId'=${cmd.requestId}`));
  assert.equal(nativeReceipt.length,1);assert.equal(nativeReceipt[0].createdByUserId,manager.id);
  // PET-16 exact reversible unused intake: no deletion, binding re-use, mixed cohort or dependent records.
  const reversal=path+'/reversal';
  check(await call('POST',reversal+'/preview',manager,{importRequestId:cmd.requestId,action:'withdraw'}),409);
  const entirelyNew=async(namespace:string,label:string)=>{const input={namespace,expectedHouseholds:1,expectedPets:1,csv:[header,`household,H,,${label} household,,`,`pet,P,H,${label} dog,Dog,`].join('\n')};const v=check(await preview(input),200);const c={...input,requestId:randomUUID(),sourceDigest:v.sourceDigest,previewDigest:v.previewDigest,confirmed:true};const imported=check(await call('POST',path+'/commit',manager,c),201).receipt;return {input,c,imported};};
  const dependent=await entirelyNew('dependency-reversal','Dependency reversal');const depPin={importRequestId:dependent.c.requestId,action:'withdraw'};
  const depReview=check(await call('POST',reversal+'/preview',manager,depPin),200);
  await native('pet_profile','Later pet',{householdId:dependent.imported.rows.find((r:any)=>r.kind==='household').nativeId,species:'Dog',handling:''});
  const depCommand={...depPin,reviewDigest:depReview.reviewDigest,commandId:randomUUID(),confirmed:true};
  check(await call('POST',reversal,manager,depCommand),409);
  assert.equal(check(await call('GET',reversal+'/receipt?commandId='+depCommand.commandId),200).receipt,null);
  const dependentRoster=await ordinary();assert.ok(dependent.imported.rows.every((r:any)=>dependentRoster.some(n=>n.id===r.nativeId&&n.version===1)));
  const clean=await entirelyNew('clean-reversal','Clean reversal'),pin={importRequestId:clean.c.requestId,action:'withdraw'};
  check(await call('POST',reversal+'/preview',secondManager,pin),409);
  const rv=check(await call('POST',reversal+'/preview',manager,pin),200);assert.equal(rv.entries.length,2);
  const withdraw={...pin,reviewDigest:rv.reviewDigest,commandId:randomUUID(),confirmed:true};
  const withdrawn=check(await call('POST',reversal,manager,withdraw),200).receipt;assert.deepEqual(check(await call('POST',reversal,manager,withdraw),200).receipt,withdrawn);
  assert.deepEqual(check(await call('GET',reversal+'/receipt?commandId='+withdraw.commandId),200).receipt,withdrawn);
  assert.equal(check(await call('GET',reversal+'/state?importRequestId='+pin.importRequestId),200).state,'withdrawn');
  const cleanIds=clean.imported.rows.map((r:any)=>r.nativeId),roster=await ordinary();assert.ok(cleanIds.every((id:string)=>!roster.some(r=>r.id===id)));
  const hidden=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,cleanIds));assert.equal(hidden.length,2);assert.ok(hidden.every(r=>r.version===2&&r.deletedAt));
  assert.deepEqual(check(await call('GET',path+'/receipt?requestId='+clean.c.requestId),200).receipt,clean.imported);
  const blockedRepeat=check(await preview(clean.input),200);assert.equal(blockedRepeat.canCommit,false);assert.ok(blockedRepeat.blocked>0);
  const restorePin={importRequestId:pin.importRequestId,action:'restore'},restoreReview=check(await call('POST',reversal+'/preview',manager,restorePin),200);
  const restore={...restorePin,reviewDigest:restoreReview.reviewDigest,commandId:randomUUID(),confirmed:true};const restored=check(await call('POST',reversal,manager,restore),200).receipt;
  assert.deepEqual(check(await call('POST',reversal,manager,restore),200).receipt,restored);
  const active=await ordinary();assert.ok(cleanIds.every((id:string)=>active.some(r=>r.id===id&&r.version===3)));
  const repeatedRestored=check(await preview(clean.input),200);assert.equal(repeatedRestored.existing,2);assert.equal(repeatedRestored.canCommit,false);
  check(await call('POST',reversal+'/preview',manager,pin),409);

 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
