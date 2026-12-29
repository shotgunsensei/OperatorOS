import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('exact separately released class request remains pending until native manager seat/waitlist review',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const user=await createTestUser();people.push(user);return user;};
 let moduleId:string|undefined;
 try{
  const manager=await create(),viewer=await create(),neighbor=await create(),otherManager=await create();
  const tenant=manager.currentTenantId;const mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},
   {tenantId:otherManager.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:viewer.id,role:'viewer'},{tenantId:tenant,userId:neighbor.id,role:'viewer'},{tenantId:tenant,userId:otherManager.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},
   {tenantId:tenant,userId:viewer.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:neighbor.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:otherManager.id,moduleId:mod.id,accessLevel:'manager'}]);
  process.env.OPERATOROS_PET_OWNER_CLASS_ENABLED='1';process.env.OPERATOROS_PET_OWNER_OFFER_ENABLED='1';process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/owner-class';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
    app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const patch=async(row:any,payload:Record<string,unknown>)=>check(await call('PATCH',base+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
  const mine=async(a=viewer)=>check(await call('GET',path,a),200);
  const ordinary=async()=>check(await call('GET',base),200).records as any[];
  const house=await post('household','Synthetic household',{handoff:'PRIVATE household note'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE behavior'});
  const pet=await makePet('Synthetic pet'),second=await makePet('Second pet'),filler=await makePet('Filler pet'),uncleared=await makePet('Uncleared pet');
  const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  const makeSeries=async(title:string,extra:Record<string,unknown>={})=>{
   const draft=await post('class_series',title,{classLabel:title,startsOn:date,startTime:'09:00',duration:45,capacity:1,sessions:2,timeZone:'America/New_York',...extra});
   await patch(draft,{status:'published'});return (await ordinary()).filter(r=>r.kind==='group_class'&&r.data.seriesId===draft.id).sort((a,b)=>a.data.date.localeCompare(b.data.date));
  };
  const [firstClass,secondClass]=await makeSeries('Native group skills');
  const pair=(p:any,session:any,recipientId=viewer.id)=>({householdId:house.id,householdVersion:house.version,petId:p.id,petVersion:p.version,
   classId:session.id,classVersion:session.version,recipientId});
  const q=(p:Record<string,unknown>)=>path+'/admin?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const preview=async(p:any)=>check(await call('GET',q(p)),200);
  const release=async(p:any)=>{const reviewed=await preview(p);assert.equal(reviewed.state,'available');
   const cmd={action:'grant',...p,membershipId:reviewed.recipient.membershipId,accessId:reviewed.recipient.accessId,sourceDigest:reviewed.sourceDigest,confirmed:true};
   const receipt=check(await call('POST',path+'/admin',manager,cmd),200);
   assert.deepEqual(check(await call('POST',path+'/admin',manager,cmd),200),receipt);return receipt.grantId;};
  const submit=async(grantId:string)=>{const p={grantId,confirmed:true};const r=check(await call('POST',path,viewer,p),200);
   assert.equal(r.request.state,'pending');assert.deepEqual(check(await call('POST',path,viewer,p),200),r);return r.request;};
  const action=(grantId:string,req:any,decision:string)=>({action:'review',grantId,requestId:req.id,requestDigest:req.digest,decision,confirmed:true});
  const p1=pair(pet,firstClass),p2=pair(second,secondClass);
  assert.deepEqual((await mine()).grants,[]);check(await call('GET',q(p1),viewer),403);
  check(await call('GET',q(p1),otherManager,undefined,otherManager.currentTenantId),404);
  check(await call('POST',path,viewer,{grantId:'00000000-0000-4000-8000-000000000001',confirmed:true}),404);
  const grant1=await release(p1),grant2=await release(p2);
  assert.deepEqual((await mine(neighbor)).grants,[]);
  check(await call('POST',path,neighbor,{grantId:grant1,confirmed:true}),404);
  const own=await call('GET',path,viewer);assert.equal(own.headers['cache-control'],'private, no-store');
  assert.doesNotMatch(own.body,/PRIVATE|householdId|petId|classId|membershipId|accessId|capacity|roster|recipientId.*neighbor/);
  const entry=check(await call('GET',path+'?entry=1',viewer),200);assert.deepEqual(entry,{tenantId:tenant,recipientId:viewer.id,active:2,attention:2,pending:0});
  const request1=await submit(grant1),request2=await submit(grant2);
  assert.equal((await ordinary()).some(r=>['class_enrollment','class_waitlist'].includes(r.kind)),false);
  const before=(await ordinary()).filter(r=>/package|credit|payment/.test(r.kind));
  check(await call('POST',path+'/admin',viewer,action(grant1,request1,'seat')),403);
  const reserved=check(await call('POST',path+'/admin',manager,action(grant1,request1,'seat')),200);
  assert.equal(reserved.request.receipt.currentStage,'reserved');
  assert.deepEqual(check(await call('POST',path+'/admin',manager,action(grant1,request1,'seat')),200),reserved);
  check(await call('POST',path+'/admin',manager,action(grant1,request1,'waitlist')),409);
  check(await call('POST',path+'/admin',otherManager,action(grant1,request1,'seat')),409);
  const fillSeat=await post('class_enrollment','Fill second class',{classId:secondClass.id,petId:filler.id});
  check(await call('POST',path+'/admin',manager,action(grant2,request2,'seat')),409);
  const queued=check(await call('POST',path+'/admin',manager,action(grant2,request2,'waitlist')),200);
  assert.equal(queued.request.receipt.currentStage,'queued');assert.equal(queued.request.receipt.decision,'waitlist');
  const rows=await ordinary();assert.equal(rows.filter(r=>r.kind==='class_enrollment'&&r.data.petId===pet.id).length,1);
  assert.equal(rows.filter(r=>r.kind==='class_enrollment'&&r.data.petId===second.id).length,0);
  assert.equal(rows.filter(r=>r.kind==='class_waitlist'&&r.data.petId===second.id).length,1);assert.deepEqual(rows.filter(r=>/package|credit|payment/.test(r.kind)),before);
  assert.equal(rows.some(r=>r.kind.includes('private_owner_class')),false);
  const view=(await mine()).grants;assert.equal(view.find((x:any)=>x.grantId===grant2).request.receipt.currentStage,'queued');
  assert.equal(Object.hasOwn(view.find((x:any)=>x.grantId===grant2).request.receipt,'nativeId'),false);
  // Native staff offers an opening, but the class request itself does not
  // authorize a household decision. Manager releases this exact offer only.
  await patch(fillSeat,{status:'cancelled'});
  const waitRow=rows.find(r=>r.kind==='class_waitlist'&&r.data.petId===second.id);
  const offered=await patch(waitRow,{status:'offered'});
  assert.equal((await mine()).grants.find((x:any)=>x.grantId===grant2).offer,null);
  const offerPreview=(await preview(p2)).offer;
  assert.equal(offerPreview.state,'available');assert.equal(offerPreview.expiresAt,offered.data.offerExpiresAt);
  const releaseOffer={action:'release_offer',grantId:grant2,offerDigest:offerPreview.offerDigest,confirmed:true};
  check(await call('POST',path+'/admin',manager,{...releaseOffer,offerDigest:'0'.repeat(64)}),409);
  check(await call('POST',path+'/admin',viewer,releaseOffer),403);
  const offerReleased=check(await call('POST',path+'/admin',manager,releaseOffer),200);
  assert.equal(offerReleased.offer.state,'released');
  assert.deepEqual(check(await call('POST',path+'/admin',manager,releaseOffer),200),offerReleased);
  const mineOffer=(await mine()).grants.find((x:any)=>x.grantId===grant2).offer;
  assert.deepEqual(mineOffer,offerReleased.offer);
  assert.deepEqual((await mine(neighbor)).grants,[]);
  const respond={grantId:grant2,offerId:mineOffer.offerId,offerDigest:mineOffer.offerDigest,decision:'accept',confirmed:true};
  check(await call('POST',path+'/offer',neighbor,respond),404);
  check(await call('POST',path+'/offer',viewer,{...respond,offerDigest:'9'.repeat(64)}),404);
  check(await call('POST',path+'/offer',viewer,{...respond,confirmed:false}),400);
  // Concurrent requests use the existing native advisory lock and one receipt.
  const [firstResponse,replayResponse]=await Promise.all([call('POST',path+'/offer',viewer,respond),call('POST',path+'/offer',viewer,respond)]);
  const accepted=check(firstResponse,200);assert.deepEqual(check(replayResponse,200),accepted);
  assert.equal(accepted.offer.state,'accepted');assert.equal(accepted.offer.enrollmentStage,'reserved');
  assert.deepEqual((await mine()).grants.find((x:any)=>x.grantId===grant2).offer,accepted.offer);
  check(await call('POST',path+'/offer',viewer,{...respond,decision:'decline'}),409);
  const afterOffer=await ordinary();
  assert.equal(afterOffer.filter(r=>r.kind==='class_enrollment'&&r.data.classId===secondClass.id&&r.status==='reserved').length,1);
  assert.equal(afterOffer.find(r=>r.id===offered.id).status,'accepted');
  assert.equal(afterOffer.some(r=>r.kind.includes('private_owner_class')),false);
  assert.deepEqual(afterOffer.filter(r=>/package|credit|payment/.test(r.kind)),before);
  // A different exact native offer can be declined without enrollment.
  const [declineClass]=await makeSeries('Decline training',{startTime:'12:30'});
  const declinePair=pair(filler,declineClass),declineGrant=await release(declinePair),declineRequest=await submit(declineGrant);
  const declineQueued=check(await call('POST',path+'/admin',manager,action(declineGrant,declineRequest,'waitlist')),200);
  const declineNative=(await ordinary()).find(r=>r.id===declineQueued.request.receipt.nativeId);
  await patch(declineNative,{status:'offered'});
  const declinePreview=(await preview(declinePair)).offer;
  const declineReleased=check(await call('POST',path+'/admin',manager,{action:'release_offer',grantId:declineGrant,offerDigest:declinePreview.offerDigest,confirmed:true}),200).offer;
  const declineCommand={grantId:declineGrant,offerId:declineReleased.offerId,offerDigest:declineReleased.offerDigest,decision:'decline',confirmed:true};
  const declined=check(await call('POST',path+'/offer',viewer,declineCommand),200);
  assert.equal(declined.offer.state,'declined');assert.equal(declined.offer.enrollmentStage,null);
  assert.deepEqual(check(await call('POST',path+'/offer',viewer,declineCommand),200),declined);
  assert.equal((await ordinary()).some(r=>r.kind==='class_enrollment'&&r.data.classId===declineClass.id),false);
  assert.equal((await ordinary()).find(r=>r.id===declineNative.id).status,'withdrawn');
  // Expiry is enforced by DB clock; elapsed offers stay unconsumed.
  const [elapsedClass]=await makeSeries('Elapsed seat offer',{startTime:'14:30'});
  const elapsedPair=pair(second,elapsedClass),elapsedGrant=await release(elapsedPair),elapsedRequest=await submit(elapsedGrant);
  const elapsedQueued=check(await call('POST',path+'/admin',manager,action(elapsedGrant,elapsedRequest,'waitlist')),200);
  const elapsedNative=(await ordinary()).find(r=>r.id===elapsedQueued.request.receipt.nativeId);
  const elapsedOffered=await patch(elapsedNative,{status:'offered'});
  await db.update(moduleWorkflowItems).set({data:sql`${moduleWorkflowItems.data}||jsonb_build_object('offerExpiresAt',${new Date(Date.now()+5000).toISOString()}::text)`}).where(eq(moduleWorkflowItems.id,elapsedOffered.id));
  const elapsedPreview=(await preview(elapsedPair)).offer;
  const elapsedReleased=check(await call('POST',path+'/admin',manager,{action:'release_offer',grantId:elapsedGrant,offerDigest:elapsedPreview.offerDigest,confirmed:true}),200).offer;
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(elapsedReleased.expiresAt)-Date.now()+100)));
  check(await call('POST',path+'/offer',viewer,{grantId:elapsedGrant,offerId:elapsedReleased.offerId,offerDigest:elapsedReleased.offerDigest,decision:'accept',confirmed:true}),409);
  assert.equal((await ordinary()).find(r=>r.id===elapsedOffered.id).status,'offered');
  assert.equal((await ordinary()).some(r=>r.kind==='class_enrollment'&&r.data.classId===elapsedClass.id),false);
  const revoke={action:'revoke',grantId:grant1,classId:firstClass.id,recipientId:viewer.id,expectedVersion:1,confirmed:true};
  check(await call('POST',path+'/admin',manager,revoke),200);assert.equal((await mine()).grants.some((x:any)=>x.grantId===grant1),false);
  const revocation=path+'/admin/revocation?'+new URLSearchParams({grantId:grant1,classId:firstClass.id,recipientId:viewer.id,expectedVersion:'1'});
  assert.deepEqual(check(await call('GET',revocation,manager),200),{tenantId:tenant,grantId:grant1,classId:firstClass.id,recipientId:viewer.id,version:2,state:'revoked'});
  check(await call('GET',revocation,viewer),403);
  check(await call('POST',path,viewer,{grantId:grant1,confirmed:true}),404);
  // Changed exact household membership never grants access to original receipt.
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,viewer.id)));
  check(await call('GET',path,viewer),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:viewer.id,role:'viewer'});
  const [access]=await db.select().from(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,viewer.id),eq(tenantUserModuleAccess.moduleId,mod.id)));
  if(!access)await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:viewer.id,moduleId:mod.id,accessLevel:'none'});
  assert.deepEqual((await mine()).grants,[]);
  check(await call('POST',path,viewer,{grantId:grant2,confirmed:true}),404);
  // Require manager to re-read a currently eligible pet for a distinct class.
  const [thirdClass]=await makeSeries('Other training',{startTime:'11:00'});
  await post('eligibility_review','Hold',{petId:uncleared.id,decision:'hold',effectiveFrom:date,validThrough:null,reviewNote:'PRIVATE hold'});
  check(await call('GET',q(pair(uncleared,thirdClass))),409);
  const grant3=await release(pair(pet,thirdClass)),request3=await submit(grant3);
  await post('eligibility_review','New hold',{petId:pet.id,decision:'hold',effectiveFrom:date,validThrough:null,reviewNote:'PRIVATE hold'});
  check(await call('POST',path+'/admin',manager,action(grant3,request3,'seat')),409);
  const prerequisite=await post('group_class','Prior class',{classLabel:'Prior class',date:'2026-01-01',startTime:'09:00',duration:30,capacity:3});
  await patch(prerequisite,{status:'completed'});
  const [requiredClass]=await makeSeries('Prerequisite class',{startTime:'13:00',prerequisiteId:prerequisite.id});
  check(await call('GET',q(pair(filler,requiredClass))),409);
  const [expiringClass]=await makeSeries('Expiry class',{startTime:'15:00'});
  const expiring=await release(pair(filler,expiringClass));
  assert.equal((await mine()).grants.some((x:any)=>x.grantId===expiring),true);
  await db.update(moduleWorkflowItems).set({data:sql`${moduleWorkflowItems.data}||jsonb_build_object('issuedAt',${new Date(Date.now()-8*86400000).toISOString()}::text,'expiresAt',${new Date(Date.now()-86400000).toISOString()}::text)`})
   .where(eq(moduleWorkflowItems.id,expiring));
  assert.equal((await mine()).grants.some((x:any)=>x.grantId===expiring),false);
  check(await call('POST',path,viewer,{grantId:expiring,confirmed:true}),404);
  const standalone=await post('group_class','Standalone workshop',{classLabel:'Standalone workshop',date,startTime:'17:00',duration:45,capacity:2,timeZone:'America/New_York'});
  const legacy=await post('group_class','Unzoned workshop',{classLabel:'Unzoned workshop',date,startTime:'18:00',duration:45,capacity:2});
  check(await call('GET',q(pair(filler,legacy))),409);
  const standalonePair=pair(filler,standalone),standaloneGrant=await release(standalonePair),standaloneRequest=await submit(standaloneGrant);
  assert.equal((await ordinary()).some(r=>r.kind==='class_enrollment'&&r.data.classId===standalone.id),false);
  check(await call('POST',path+'/admin',manager,action(standaloneGrant,standaloneRequest,'seat')),200);
  assert.equal((await ordinary()).filter(r=>r.kind==='class_enrollment'&&r.data.classId===standalone.id&&r.data.petId===filler.id&&r.status==='reserved').length,1);
  assert.deepEqual((await mine(neighbor)).grants,[]);

 }finally{
  delete process.env.OPERATOROS_PET_OWNER_CLASS_ENABLED;delete process.env.OPERATOROS_PET_OWNER_OFFER_ENABLED;delete process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
