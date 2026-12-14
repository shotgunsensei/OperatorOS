import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';

test('signed claim evidence review pins exact asset, turnover entry and reports missing or stale facts without deciding coverage',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    assert.equal(app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'}),true);
    assert.equal(app.hasRoute({method:'GET',url:base+'/projects/:projectId/warranty/:claimId/evidence-review'}),true);
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const path='/projects/'+project.id+'/closeout-packets';
    const firstCommand={requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:'0'.repeat(64)};
    expectStatus(await call(staff,'POST',path,firstCommand),403);
    expectStatus(await call(other,'POST',path,firstCommand),404);
    expectStatus(await call(owner,'POST',path,{...firstCommand,attestedBy:other.id}),400);
    expectStatus(await call(owner,'POST',path,firstCommand),409);
    const signoff=expectStatus(await add('closeout','Verify turnover',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SYN-CHECKLIST'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+signoff.id,{status:'signed',expectedVersion:signoff.version,data:{signedBy:'Example delegate'}}),200);
    expectStatus(await call(staff,'GET',path),404);
    expectStatus(await call(other,'GET',path+'/review'),404);
    const preview=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.match(preview.sourceSha256,/^[a-f0-9]{64}$/);
    assert.equal(preview.expectedVersion,0);
    const dirty=expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:project.version,
      data:{targetDate:'2026-12-24'}}),200);
    assert.notEqual(dirty.version,project.version);
    expectStatus(await call(owner,'POST',path,{...firstCommand,expectedSourceSha256:preview.sourceSha256}),409);
    const refreshed=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.notEqual(refreshed.sourceSha256,preview.sourceSha256);
    const approvedCommand={...firstCommand,requestId:randomUUID(),expectedSourceSha256:refreshed.sourceSha256};
    const firstReply=await call(owner,'POST',path,approvedCommand);
    assert.equal(firstReply.headers['cache-control'],'private, no-store');
    const first=expectStatus(firstReply,201).packet;
    assert.equal(first.attestedBy,owner.id);
    assert.equal(first.serial,1);
    assert.equal(first.previousDigest,null);
    assert.match(first.manifest,/SYN-CHECKLIST/);
    const register='/projects/'+project.id+'/equipment-warranty-register';
    const cmd={requestId:randomUUID(),expectedVersion:0,assetTag:'AHU-17',equipment:'Roof air handler',warrantyReference:'SYN-MFG-77',
      startsOn:'2026-12-23',endsOn:'2028-12-22',sourceId:first.id,sourceSha256:first.digest,reviewNote:'Reviewed turnover and written terms.'};
    expectStatus(await call(staff,'GET',register),404);
    expectStatus(await call(staff,'POST',register,cmd),403);
    expectStatus(await call(other,'POST',register,cmd),404);
    expectStatus(await call(owner,'POST',register,{...cmd,startsOn:'2026-02-30'}),400);
    expectStatus(await call(owner,'POST',register,{...cmd,sourceSha256:'a'.repeat(64)}),409);
    expectStatus(await call(owner,'POST','/projects/'+neighborJob.id+'/equipment-warranty-register',cmd),404);
    const edition=expectStatus(await call(owner,'POST',register,cmd),201).edition;
    const callback=expectStatus(await add('warranty','Synthetic warranty callback',{projectId:project.id,reported:'2027-01-12',due:'2027-01-20',
      contact:'Synthetic sensitive contact not exposed',note:'Synthetic sensitive claim description not exposed',resolution:''}),201);
    const otherJob=expectStatus(await add('warranty','Different job callback',{projectId:neighborJob.id,reported:'2027-01-12',due:'2027-01-20',
      contact:'Synthetic outsider contact',note:'Synthetic outsider note',resolution:''}),201);
    const endpoint='/projects/'+project.id+'/warranty/'+callback.id+'/evidence-review';
    const foreign='/projects/'+neighborJob.id+'/warranty/'+otherJob.id+'/evidence-review';
    const initial=expectStatus(await call(owner,'GET',endpoint),200);
    assert.equal(initial.assets[0].id,edition.id);
    assert.equal(initial.comparison,null);
    assert.ok(!JSON.stringify(initial).includes('Synthetic sensitive'));
    expectStatus(await call(staff,'GET',endpoint),404);
    expectStatus(await call(other,'GET',endpoint),404);
    expectStatus(await call(owner,'GET',foreign+'?assetId='+edition.id),404);
    const selected=expectStatus(await call(owner,'GET',endpoint+'?assetId='+edition.id),200);
    const entry=selected.installEntries.find((v:{id:string})=>v.id===signoff.id);
    assert.equal(entry.reference,'SYN-CHECKLIST');
    const selectedPath=endpoint+'?assetId='+edition.id+'&entryId='+entry.id;
    const previewed=expectStatus(await call(owner,'GET',selectedPath),200).comparison;
    assert.equal(previewed.claim.version,callback.version);
    assert.equal(previewed.asset.sha256,edition.data.editionSha256);
    assert.equal(previewed.installation.packetId,first.id);
    assert.equal(previewed.dateFinding,'within_recorded_dates');
    const review={requestId:randomUUID(),assetId:edition.id,entryId:entry.id,expectedSourceSha256:previewed.sha256,previousReviewId:null,
      decision:'ready_for_manual_review',reason:'Checked equipment and signed installation reference; terms need separate review.',confirmed:true};
    expectStatus(await call(staff,'POST',endpoint,review),403);
    expectStatus(await call(other,'POST',endpoint,review),404);
    expectStatus(await call(owner,'POST',foreign,review),404);
    expectStatus(await call(owner,'POST',endpoint,{...review,entryId:randomUUID()}),409);
    expectStatus(await call(owner,'POST',endpoint,{...review,expectedSourceSha256:'0'.repeat(64)}),409);
    const accepted=expectStatus(await call(owner,'POST',endpoint,review),201).review;
    assert.equal(accepted.decision,'ready_for_manual_review');
    assert.equal(accepted.legalCoverageDetermined,false);
    assert.equal(accepted.snapshot.installation.entrySha256,entry.entrySha256);
    assert.equal(expectStatus(await call(owner,'POST',endpoint,review),200).review.id,accepted.id);
    const candidate=expectStatus(await add('warranty','Second synthetic same-asset callback',{projectId:project.id,
      reported:'2027-01-13',due:'2027-01-21',contact:'NO-CANDIDATE-CONTACT',note:'NO-CANDIDATE-NOTE',resolution:''}),201);
    const pairPath=endpoint+'/same-asset';
    const candidateRoute='/projects/'+project.id+'/warranty/'+candidate.id+'/evidence-review';
    expectStatus(await call(staff,'GET',pairPath),404);
    expectStatus(await call(other,'GET',pairPath),404);
    assert.deepEqual(expectStatus(await call(owner,'GET',pairPath),200).candidates,[]);
    const candPreview=expectStatus(await call(owner,'GET',candidateRoute+'?assetId='+edition.id+'&entryId='+entry.id),200).comparison;
    const sameAsset=expectStatus(await call(owner,'POST',candidateRoute,{...review,requestId:randomUUID(),expectedSourceSha256:candPreview.sha256}),201).review;
    const readyPair=expectStatus(await call(owner,'GET',pairPath),200);
    assert.equal(readyPair.current.reviewId,accepted.id);
    const candidateSummary=readyPair.candidates[0];
    assert.equal(candidateSummary.id,candidate.id);assert.equal(candidateSummary.reviewId,sameAsset.id);
    assert.doesNotMatch(JSON.stringify(readyPair),/NO-CANDIDATE|Synthetic sensitive|SYN-CHECKLIST|SYN-MFG/);
    const coordinate={requestId:randomUUID(),candidateId:candidate.id,sourceReviewId:accepted.id,candidateReviewId:sameAsset.id,
      decision:'review_together',confirmed:true};
    expectStatus(await call(staff,'POST',pairPath,coordinate),403);
    expectStatus(await call(owner,'POST',pairPath,{...coordinate,candidateId:otherJob.id}),404);
    expectStatus(await call(owner,'POST',pairPath,{...coordinate,candidateReviewId:randomUUID()}),409);
    const decisionRace=await Promise.all([call(owner,'POST',pairPath,coordinate),call(owner,'POST',pairPath,coordinate)]);
    assert.deepEqual(decisionRace.map(r=>r.statusCode).sort(),[200,201]);
    const pairing=decisionRace[0].json().receipt;
    assert.equal(decisionRace[1].json().receipt.id,pairing.id);
    const reverse=expectStatus(await call(owner,'GET',candidateRoute+'/same-asset'),200);
    assert.equal(reverse.candidates[0].coordination.id,pairing.id);
    const unchanged=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((v:{id:string})=>v.id===candidate.id);
    assert.deepEqual(unchanged,candidate);
    const corrected=expectStatus(await call(owner,'POST',register,{...cmd,requestId:randomUUID(),expectedVersion:1,startsOn:'2027-02-01',
      reviewNote:'Corrected the written start date.'}),201).edition;
    const stale=expectStatus(await call(owner,'GET',endpoint),200);
    assert.equal(stale.current,null);
    assert.deepEqual(expectStatus(await call(owner,'GET',pairPath),200).candidates,[]);
    expectStatus(await call(owner,'POST',pairPath,{...coordinate,requestId:randomUUID()}),409);
    assert.equal(stale.history[0].id,accepted.id);
    expectStatus(await call(owner,'POST',endpoint,{...review,requestId:randomUUID(),previousReviewId:accepted.id}),409);
    const out=expectStatus(await call(owner,'GET',endpoint+'?assetId='+corrected.id+'&entryId='+entry.id),200).comparison;
    assert.equal(out.dateFinding,'before_recorded_start');
    const revisit={...review,requestId:randomUUID(),assetId:corrected.id,expectedSourceSha256:out.sha256,previousReviewId:accepted.id};
    expectStatus(await call(owner,'POST',endpoint,revisit),409);
    const follow=expectStatus(await call(owner,'POST',endpoint,{...revisit,decision:'needs_follow_up',
      reason:'The recorded reported date precedes the latest written term start; verify separately.'}),201).review;
    assert.equal(follow.previousReviewId,accepted.id);
    const original=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((v:{id:string})=>v.id===callback.id);
    assert.equal(original.version,callback.version);
    assert.equal(original.status,'reported');
  }finally{
    await app.close();
    if(membership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
