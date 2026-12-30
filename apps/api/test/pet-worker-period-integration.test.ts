import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed exact worker business odometer attestations and independent reviews reconcile only verified observed visit intervals into bounded payroll evidence',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),other=await create(),secondManager=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'},{tenantId:tenant,userId:secondManager.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/worker-period',mileage=endpoint+'/mileage';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string,a=worker)=>check(await call('PATCH',ops+'/'+row.id,a,{expectedVersion:row.version,status,...(status==='completed'?{data:{followUp:'PRIVATE completed follow-up'}}:{})}),200);
  const ordinary=async()=>check(await call('GET',ops),200).records as any[];
  const today=new Date().toISOString().slice(0,10),through=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const house=await post('household','PRIVATE household',{handoff:'PRIVATE note'}),pet=await post('pet_profile','PRIVATE pet',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const qual=await post('worker_qualification','Assigned worker',{workerId:worker.id,effectiveFrom:today,validThrough:through});
  const make=async(startTime:string)=>{
   const visit=await post('service_booking','PRIVATE visit',{petId:pet.id,date:today,startTime,duration:20,staff:worker.name,location:'PRIVATE address',instruction:'PRIVATE instruction',followUp:'',workerQualificationId:qual.id,serviceType:'walking'});
   return patch(visit,'arrived');
  };
  const first=await patch(await make('09:00'),'completed'),second=await patch(await make('10:00'),'completed'),third=await make('11:00');
  const q=(row:any)=>mileage+'?'+new URLSearchParams({visitId:row.id,visitVersion:String(row.version)});
  const key=(row:any)=>({visitId:row.id,visitVersion:row.version});
  const previewPin={workerId:worker.id,from:today,through:today};
  const period=async()=>check(await call('POST',endpoint+'/preview',manager,previewPin),200);
  check(await call('GET',q(first),other),404);check(await call('GET',q(first),foreign,undefined,foreign.currentTenantId),404);check(await call('POST',endpoint+'/preview',worker,previewPin),404);
  const before=await ordinary(),missing=await period();assert.equal(missing.canSeal,false);assert.ok(missing.rows.some((r:any)=>r.state==='time_excluded'));assert.ok(missing.rows.some((r:any)=>r.state==='mileage_missing'));
  check(await call('POST',endpoint+'/seal',manager,{...previewPin,commandId:randomUUID(),reviewDigest:missing.reviewDigest,confirmed:true}),409);
  const claim=async(row:any,mode:'odometer'|'no_travel',meterRef:string|null,startTenths:number|null,endTenths:number|null)=>{
   const v=check(await call('GET',q(row),worker),200);assert.equal(v.canClaim,true);assert.doesNotMatch(JSON.stringify(v),/PRIVATE/);
   const p={...key(row),action:'claim',sourceDigest:v.sourceDigest,mode,meterRef,startTenths,endTenths,confirmed:true};
   const c=check(await call('POST',mileage,worker,p),201);assert.equal(c.state,'pending');assert.deepEqual(check(await call('POST',mileage,worker,p),200).claim,c.claim);return c;
  };
  const originalClaim=await claim(first,'odometer','van-a',10000,10030);
  assert.equal(originalClaim.canCorrect,true);
  const correction={...key(first),action:'correct',claimId:originalClaim.claim.id,claimDigest:originalClaim.claim.digest,sourceDigest:originalClaim.sourceDigest,reason:'odometer_entry_error',mode:'odometer',meterRef:'van-a',startTenths:10000,endTenths:10035,confirmed:true};
  check(await call('POST',mileage,manager,correction),404);check(await call('POST',mileage,other,correction),404);
  check(await call('POST',mileage,worker,{...correction,endTenths:10030}),409);
  const corrections=await Promise.all([call('POST',mileage,worker,correction),call('POST',mileage,worker,correction)]);
  assert.deepEqual(corrections.map(x=>x.statusCode).sort(),[200,201]);const p1=corrections[0].json();assert.deepEqual(corrections[1].json(),p1);
  assert.equal(p1.state,'pending');assert.equal(p1.claim.revision,2);assert.notEqual(p1.claim.id,originalClaim.claim.id);assert.equal(p1.claim.milesTenths,35);assert.equal(p1.correction.previousMilesTenths,30);assert.equal(p1.correction.reason,'odometer_entry_error');
  const previousNative=(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,originalClaim.claim.id)))[0];assert.equal(previousNative.version,1);assert.equal(previousNative.data.endTenths,10030);
  check(await call('POST',mileage,manager,{...key(first),action:'decide',claimId:originalClaim.claim.id,claimDigest:originalClaim.claim.digest,outcome:'approved',confirmed:true}),404);
  const d1={...key(first),action:'decide',claimId:p1.claim.id,claimDigest:p1.claim.digest,outcome:'approved',confirmed:true};
  check(await call('POST',mileage,worker,d1),404);check(await call('POST',mileage,other,d1),404);
  assert.equal(check(await call('POST',mileage,manager,d1),201).state,'approved');assert.equal(check(await call('POST',mileage,manager,d1),200).state,'approved');
  check(await call('POST',mileage,worker,{...correction,claimId:p1.claim.id,claimDigest:p1.claim.digest,endTenths:10040}),409);

  const p2=await claim(second,'odometer','van-a',10020,10050),d2={...key(second),action:'decide',claimId:p2.claim.id,claimDigest:p2.claim.digest,outcome:'approved',confirmed:true};
  check(await call('POST',mileage,manager,d2),409);check(await call('POST',mileage,manager,{...d2,outcome:'declined'}),201);
  const p2b=await claim(second,'odometer','van-a',10035,10050);assert.equal(p2b.claim.revision,2);

  const finish=await patch(third,'completed');
  const thirdOverlap=await claim(finish,'odometer','van-a',10040,10055);
  const overlapping=await period(),overlapSelection=overlapping.rows.filter((r:any)=>r.pendingReview?.canApprove).map((r:any)=>({visitId:r.visitId,visitVersion:r.visitVersion,claimId:r.pendingReview.id,claimDigest:r.pendingReview.digest}));
  assert.equal(overlapSelection.length,2); // Both pass separately, but overlap each other.
  check(await call('POST',endpoint+'/approve-mileage',manager,{...previewPin,reviewDigest:overlapping.reviewDigest,selected:overlapSelection,confirmed:true}),409);
  assert.equal((await period()).rows.filter((r:any)=>r.state==='mileage_pending').length,2);
  const p3=check(await call('POST',mileage,worker,{...key(finish),action:'correct',claimId:thirdOverlap.claim.id,claimDigest:thirdOverlap.claim.digest,sourceDigest:thirdOverlap.sourceDigest,reason:'travel_method_correction',mode:'no_travel',meterRef:null,startTenths:null,endTenths:null,confirmed:true}),201);
  assert.equal(p3.claim.milesTenths,0);
  const incomplete=await period();assert.equal(incomplete.canSeal,false);assert.ok(incomplete.rows.some((r:any)=>r.state==='mileage_pending'));
  const decisions=incomplete.rows.filter((r:any)=>r.pendingReview?.canApprove).map((r:any)=>({visitId:r.visitId,visitVersion:r.visitVersion,claimId:r.pendingReview.id,claimDigest:r.pendingReview.digest}));
  assert.equal(decisions.length,2);
  assert.equal(incomplete.rows.find((r:any)=>r.visitId===second.id).pendingReview.milesTenths,15);
  const batch={...previewPin,reviewDigest:incomplete.reviewDigest,selected:decisions,confirmed:true};
  check(await call('POST',endpoint+'/approve-mileage',worker,batch),404);
  check(await call('POST',endpoint+'/approve-mileage',manager,{...batch,selected:[decisions[0],{...decisions[1],claimDigest:'0'.repeat(64)}]}),409);
  assert.equal((await period()).rows.filter((r:any)=>r.state==='mileage_pending').length,2);
  const completed=check(await call('POST',endpoint+'/approve-mileage',manager,batch),200);
  assert.equal(completed.canSeal,true);assert.equal(completed.verifiedMileage,50);
  check(await call('POST',endpoint+'/approve-mileage',manager,batch),409); // No replaying an old period review.
  assert.equal(check(await call('GET',q(second),manager),200).state,'approved');
  assert.equal(check(await call('GET',q(finish),manager),200).state,'approved');
  const clean=await period();assert.equal(clean.canSeal,true);assert.equal(clean.verifiedMileage,50);assert.equal(clean.rows.length,3);
  assert.equal(clean.verifiedTime,[first,second,finish].reduce((sum,row)=>sum+Date.parse(row.data.actualCompletedAt)-Date.parse(row.data.actualArrivedAt),0));
  assert.doesNotMatch(JSON.stringify(clean),/PRIVATE|meterRef|workerLabel|petId|address/);
  const cmd={...previewPin,commandId:randomUUID(),reviewDigest:clean.reviewDigest,confirmed:true};check(await call('POST',endpoint+'/seal',secondManager,cmd),409);
  const both=await Promise.all([call('POST',endpoint+'/seal',manager,cmd),call('POST',endpoint+'/seal',manager,cmd)]);
  assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201]);const receipt=both[0].json().receipt;assert.deepEqual(receipt,both[1].json().receipt);assert.equal(receipt.totalMileageTenths,50);assert.equal(receipt.totalMilliseconds,clean.verifiedTime);
  const url=endpoint+'/receipt?commandId='+cmd.commandId;assert.deepEqual(check(await call('GET',url),200).receipt,receipt);check(await call('GET',url,secondManager),409);
  check(await call('GET',url,foreign,undefined,foreign.currentTenantId),404);check(await call('POST',endpoint+'/seal',manager,{...cmd,from:through}),409);
  // An approved mileage challenge independently withholds new clean evidence,
  // while original approvals and sealed period history remain exact.
  const approvedFirst=check(await call('GET',q(first),worker),200);
  const challenge={...key(first),action:'challenge',claimId:approvedFirst.claim.id,claimDigest:approvedFirst.claim.digest,approvalId:approvedFirst.decision.id,reason:'odometer_entry_error',confirmed:true};
  check(await call('POST',mileage,manager,challenge),404);
  check(await call('POST',mileage,other,challenge),404);
  check(await call('POST',mileage,worker,{...challenge,approvalId:randomUUID()}),409);
  const challenged=check(await call('POST',mileage,worker,challenge),201);
  assert.deepEqual(check(await call('POST',mileage,worker,challenge),200),challenged);
  const blockedMileage=await period();assert.equal(blockedMileage.canSeal,false);assert.equal(blockedMileage.verifiedMileage,15);
  assert.equal(blockedMileage.rows.find((r:any)=>r.visitId===first.id).state,'mileage_challenge_pending');
  check(await call('POST',endpoint+'/seal',manager,{...cmd,commandId:randomUUID(),reviewDigest:clean.reviewDigest}),409);
  assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  const resolve={...key(first),action:'resolve_challenge',claimId:challenge.claimId,claimDigest:challenge.claimDigest,approvalId:challenge.approvalId,challengeId:challenged.challenge.id,outcome:'retain',confirmed:true};
  check(await call('POST',mileage,worker,resolve),404);check(await call('POST',mileage,manager,resolve),404);
  const mileageRetained=check(await call('POST',mileage,secondManager,resolve),201);
  assert.equal(mileageRetained.challenge.resolution.outcome,'retain');assert.deepEqual(check(await call('POST',mileage,secondManager,resolve),200),mileageRetained);
  const restoredMileage=await period();assert.equal(restoredMileage.canSeal,true);assert.equal(restoredMileage.verifiedMileage,50);assert.notEqual(restoredMileage.reviewDigest,clean.reviewDigest);
  // PET-15 operational clock question changes *new* verified evidence, never recorded timestamps or sealed historical snapshots.
  const dispute=ops+'/visit-time-dispute',disputeUrl=(row:any)=>dispute+'?'+new URLSearchParams({visitId:row.id,visitVersion:String(row.version)});
  check(await call('GET',disputeUrl(first),other),404);
  const flag={...key(first),action:'flag',commandId:randomUUID(),reason:'arrival_clock_question',confirmed:true};
  check(await call('POST',dispute,manager,flag),404);
  const disputed=check(await call('POST',dispute,worker,flag),200);assert.equal(disputed.excludedFromCurrentTimeReview,true);
  assert.deepEqual(check(await call('POST',dispute,worker,flag),200),disputed);
  const flagged=await period();assert.equal(flagged.canSeal,false);assert.equal(flagged.rows.find((r:any)=>r.visitId===first.id).state,'time_excluded');assert.notEqual(flagged.reviewDigest,clean.reviewDigest);
  check(await call('POST',endpoint+'/seal',manager,{...previewPin,commandId:randomUUID(),reviewDigest:flagged.reviewDigest,confirmed:true}),409);
  assert.deepEqual(check(await call('GET',url),200).receipt,receipt); // exact historical snapshot immutable
  const retain={...key(first),action:'review',commandId:randomUUID(),disputeId:disputed.dispute.id,decision:'retain_original_evidence',confirmed:true};
  check(await call('POST',dispute,worker,retain),404);const retained=check(await call('POST',dispute,manager,retain),200);assert.equal(retained.excludedFromCurrentTimeReview,false);assert.deepEqual(check(await call('POST',dispute,manager,retain),200),retained);
  const afterReview=await period();assert.equal(afterReview.canSeal,true);assert.notEqual(afterReview.reviewDigest,clean.reviewDigest);assert.equal(afterReview.verifiedTime,clean.verifiedTime);
  const nextFlag={...key(second),action:'flag',commandId:randomUUID(),reason:'completion_clock_question',confirmed:true},secondQuestion=check(await call('POST',dispute,worker,nextFlag),200);
  const exclude={...key(second),action:'review',commandId:randomUUID(),disputeId:secondQuestion.dispute.id,decision:'exclude_unverified_interval',confirmed:true};
  assert.equal(check(await call('POST',dispute,manager,exclude),200).excludedFromCurrentTimeReview,true);assert.equal((await period()).canSeal,false);
  check(await call('POST',dispute,manager,{...exclude,decision:'retain_original_evidence'}),409);
  const [unchangedClock]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,second.id));assert.equal(unchangedClock.version,second.version);assert.equal(unchangedClock.data.actualArrivedAt,second.data.actualArrivedAt);assert.equal(unchangedClock.data.actualCompletedAt,second.data.actualCompletedAt);

  const approvedLast=check(await call('GET',q(finish),worker),200);
  const lastChallenge={...key(finish),action:'challenge',claimId:approvedLast.claim.id,claimDigest:approvedLast.claim.digest,approvalId:approvedLast.decision.id,reason:'travel_method_correction',confirmed:true};
  const lastQuestion=check(await call('POST',mileage,worker,lastChallenge),201);
  const lastResolve={...key(finish),action:'resolve_challenge',claimId:lastChallenge.claimId,claimDigest:lastChallenge.claimDigest,approvalId:lastChallenge.approvalId,challengeId:lastQuestion.challenge.id,outcome:'exclude',confirmed:true};
  const mileageExcluded=check(await call('POST',mileage,secondManager,lastResolve),201);
  assert.equal(mileageExcluded.challenge.resolution.outcome,'exclude');
  assert.equal((await period()).rows.find((r:any)=>r.visitId===finish.id).state,'mileage_challenge_excluded');
  assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  check(await call('POST',mileage,secondManager,{...lastResolve,outcome:'retain'}),409);
  const after=await ordinary();assert.equal(after.length,before.length);for(const row of before){const current=after.find(r=>r.id===row.id);if(row.id!==third.id)assert.deepEqual(current,row);}
  assert.equal(after.some(r=>r.kind.startsWith('private_worker_period')||r.kind.startsWith('private_visit_mileage')),false);
  const ownFirst=await patch(await make('12:00'),'completed'),ownSecond=await patch(await make('13:00'),'completed'),ownPath=endpoint+'/my-mileage-day';
  const own=check(await call('GET',ownPath+'?date='+today,worker),200).entries.filter((e:any)=>e.canClaim);
  assert.equal(own.length,2);assert.doesNotMatch(JSON.stringify(own),/PRIVATE|address|petId|workerId/);
  const byId=(id:string)=>own.find((e:any)=>e.visitId===id),pin=(e:any)=>({visitId:e.visitId,visitVersion:e.visitVersion,sourceDigest:e.sourceDigest});
  const ownGroup={date:today,commandId:randomUUID(),selection:[{...pin(byId(ownFirst.id)),mode:'no_travel',meterRef:null,startTenths:null,endTenths:null},{...pin(byId(ownSecond.id)),mode:'odometer',meterRef:'van-a',startTenths:10080,endTenths:10090}],confirmed:true};
  check(await call('POST',ownPath,manager,ownGroup),409);
  check(await call('POST',ownPath,worker,{...ownGroup,selection:[ownGroup.selection[0],{...ownGroup.selection[1],sourceDigest:'0'.repeat(64)}]}),409);
  assert.equal(check(await call('GET',q(ownFirst),worker),200).state,'none');
  const ownReceipt=check(await call('POST',ownPath,worker,ownGroup),200).receipt;
  assert.deepEqual(ownReceipt.entries.map((e:any)=>e.milesTenths),[0,10]);assert.deepEqual(check(await call('POST',ownPath,worker,ownGroup),200).receipt,ownReceipt);
  assert.deepEqual(check(await call('GET',ownPath+'/receipt?commandId='+ownGroup.commandId,worker),200).receipt,ownReceipt);
  assert.equal(check(await call('GET',q(ownFirst),worker),200).state,'pending');assert.equal(check(await call('GET',q(ownSecond),worker),200).state,'pending');
  assert.deepEqual(check(await call('GET',url),200).receipt,receipt);

 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
