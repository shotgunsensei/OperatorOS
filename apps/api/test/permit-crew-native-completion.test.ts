import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='permit-warranty',root='/v1/modules/'+slug,base=root+'/industry-operations';
test('Native crew milestone finalization pins the independently ready worker handoff and never changes appointment history',async()=>{
 await ensureSchemaReady();
 process.env.SESSION_SECRET||='pw-native-crew-disposable-only';
 const {signToken}=await import('../src/lib/auth.js'),{registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
 const app=(await import('fastify')).default(),actors:Actor[]=[];let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
 const actor=async()=>{const u=await createTestUser();actors.push(u);return u;};
 try{
  const owner=await actor(),worker=await actor(),reviewer=await actor(),other=await actor(),foreign=await actor();
  const tenant=owner.currentTenantId,mod=fixture=await createTestModule(slug);
  await db.insert(tenantUsers).values([worker,reviewer,other].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const})));
  await db.insert(tenantUserModuleAccess).values([worker,reviewer,other].map(u=>({tenantId:tenant,userId:u.id,moduleId:mod.id,accessLevel:u===reviewer?'manager' as const:'user' as const})));
  await app.register((await import('@fastify/cookie')).default);await registerIndustryOperationsRoutes(app);await app.ready();
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',url:string,payload?:object)=>app.inject({method,url,headers:{
   authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
   'x-tenant-id':u===foreign?foreign.currentTenantId:tenant},...(payload?{payload}:{})});
  const check=(r:{statusCode:number;body:string;json():any},s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
  const add=async(kind:string,title:string,data:object)=>check(await call(owner,'POST',base,{kind,title,data}),201);
  const patch=(u:Actor,m:any,status:string,data?:object)=>call(u,'PATCH',base+'/'+m.id,{status,expectedVersion:m.version,...(data?{data}:{})});
  const today=new Date().toISOString().slice(0,10);
  const job=await add('project','Synthetic crew job',{site:'Fictional worksite',owner:'Synthetic contractor',targetDate:today}),dispatch=root+'/projects/'+job.id+'/crew-dispatch';
  const createMilestone=(name:string)=>add('crew_milestone',name,{projectId:job.id,crew:'Synthetic crew',workArea:'Sample alcove',start:today,due:today,blocker:'',completed:'',completionNote:'',proofRef:''});
  const list=async()=>check(await call(owner,'GET',base),200).records;
  const lookup=async(m:any)=>(await list()).find((r:any)=>r.id===m.id);
  const legacy=check(await patch(owner,await createMilestone('Legacy undispatched work'),'in_progress'),200);
  check(await patch(owner,legacy,'complete',{completed:today,completionNote:'Synthetic legacy work performed.',proofRef:'LEGACY-PROOF'}),200);
  const create=async(name:string,assignee:Actor,offset:number)=>{
   const m=await createMilestone(name),a=check(await call(owner,'POST',dispatch,{requestId:randomUUID(),milestoneId:m.id,assigneeId:assignee.id,
    startsAt:new Date(Date.now()+offset*3600000-1800000).toISOString(),endsAt:new Date(Date.now()+offset*3600000-900000).toISOString(),assignmentNote:''}),201).appointment;
   const started=check(await patch(owner,m,'in_progress'),200);
   const ack=check(await call(assignee,'PATCH',dispatch+'/'+a.id,{action:'acknowledge',expectedVersion:a.version}),200).appointment;
   const path=dispatch+'/'+a.id;
   return {m:started,a:ack,path,handoff:path+'/completion-handoff',final:path+'/completion-finalize'};
  };
  const offer=async(w:any,who:Actor,reference:string,previousReceiptId:string|null=null)=>check(await call(who,'POST',w.handoff,{action:'offer',requestId:randomUUID(),
   expectedVersion:w.a.version,expectedMilestoneVersion:w.m.version,previousReceiptId,workOn:today,reference}),201).receipt;
  const review=async(w:any,o:any,who:Actor,decision='ready_for_manager_completion')=>check(await call(who,'POST',w.handoff,{action:'review',
   requestId:randomUUID(),expectedVersion:w.a.version,expectedMilestoneVersion:w.m.version,offerId:o.id,offerSha256:o.sha256,decision}),201).receipt;
  const command=(w:any,o:any,r:any)=>({requestId:randomUUID(),expectedVersion:w.a.version,expectedMilestoneVersion:w.m.version,
   offerId:o.id,offerSha256:o.sha256,reviewId:r.id,reviewSha256:r.sha256,completionNote:'Synthetic verified completed operational work.',confirmed:true});
  const w=await create('Exact reviewed work',worker,0);
  assert.equal(check(await call(owner,'GET',w.final),200).canFinalize,false);
  const first=await offer(w,worker,'FIELD-INITIAL-01');
  const inbox=root+'/crew-completion-review-work';
  const queued=await call(owner,'GET',inbox),queue=check(queued,200);
  assert.equal(queued.headers['cache-control'],'private, no-store');
  assert.deepEqual(queue.work.map((row:any)=>[row.id,row.stage,row.reference]),[[w.a.id,'review','FIELD-INITIAL-01']]);
  check(await call(worker,'GET',inbox),404);assert.deepEqual(check(await call(foreign,'GET',inbox),200).work,[]);

  check(await patch(owner,w.m,'complete',{completed:today,completionNote:'Generic bypass attempt.',proofRef:'WRONG'}),409);
  check(await call(owner,'PATCH',base+'/'+w.m.id,{expectedVersion:w.m.version,title:'Trivial version bypass'}),409);
  const returned=await review(w,first,reviewer,'return_for_new_reference');
  check(await patch(owner,w.m,'complete',{completed:today,completionNote:'Generic returned bypass.',proofRef:'WRONG'}),409);
  const second=await offer(w,worker,'FIELD-READY-02',returned.id),ready=await review(w,second,reviewer);
  assert.deepEqual(check(await call(owner,'GET',inbox),200).work.map((row:any)=>[row.id,row.stage,row.reference]),[[w.a.id,'complete','FIELD-READY-02']]);

  const get=await call(owner,'GET',w.final),snapshot=check(get,200);
  assert.equal(get.headers['cache-control'],'private, no-store');
  assert.equal(snapshot.canFinalize,true);assert.equal(snapshot.source.reference,'FIELD-READY-02');assert.equal(snapshot.source.reviewId,ready.id);
  assert.equal(snapshot.source.workOn,today);check(await call(worker,'GET',w.final),404);check(await call(other,'GET',w.final),404);check(await call(foreign,'GET',w.final),404);
  const c=command(w,second,ready);
  check(await call(owner,'POST',w.final,{...c,offerSha256:'0'.repeat(64)}),409);
  check(await call(owner,'POST',w.final,{...c,expectedMilestoneVersion:w.m.version+1}),409);
  check(await call(worker,'POST',w.final,c),404);check(await call(foreign,'POST',w.final,c),404);
  await db.update(tenantUserModuleAccess).set({accessLevel:'none'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,reviewer.id),eq(tenantUserModuleAccess.moduleId,mod.id)));
  assert.equal(check(await call(owner,'GET',w.final),200).canFinalize,false);
  check(await call(owner,'POST',w.final,c),404);
  await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,reviewer.id),eq(tenantUserModuleAccess.moduleId,mod.id)));
  const race=await Promise.all([call(owner,'POST',w.final,c),call(owner,'POST',w.final,c)]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);const receipt=race[0].json().receipt;
  assert.deepEqual(race[1].json().receipt,receipt);
  // The held v138 alternative must not create a second native completion after a v134 receipt.
  const heldCommand={requestId:randomUUID(),expectedVersion:c.expectedVersion,expectedMilestoneVersion:c.expectedMilestoneVersion,
   offerId:c.offerId,offerSha256:c.offerSha256,reviewId:c.reviewId,reviewSha256:c.reviewSha256,workOn:today,reference:'FIELD-READY-02',note:c.completionNote};
  check(await call(owner,'POST',w.handoff+'/complete',heldCommand),409);
  const recovered=check(await call(owner,'GET',w.final+'/receipt/'+c.requestId),200);
  assert.deepEqual(recovered.receipt,receipt);assert.equal(recovered.milestoneVersion,w.m.version+1);
  check(await call(reviewer,'GET',w.final+'/receipt/'+c.requestId),404);
  assert.deepEqual(check(await call(reviewer,'GET',w.final),200).receipt,receipt);
  assert.deepEqual(check(await call(owner,'GET',inbox),200).work,[]);
  const completed=await lookup(w.m);assert.equal(completed.status,'complete');assert.equal(completed.data.completed,today);
  assert.equal(completed.data.proofRef,'FIELD-READY-02');assert.equal(completed.data.completionNote,c.completionNote);
  const a=check(await call(owner,'GET',dispatch),200).appointments.find((r:any)=>r.id===w.a.id);
  assert.equal(a.status,'acknowledged');assert.equal(a.version,w.a.version);assert.deepEqual(a.data,w.a.data);
  const old=check(await call(owner,'GET',w.handoff),200);assert.equal(old.history.length,4);assert.equal(old.current,false);
  assert.equal((await list()).some((r:any)=>r.id===receipt.id),false);
  const audits=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,w.m.id)));
  assert.equal(audits.filter(e=>e.metadata?.status==='complete').length,1);
  // Existing dependency readiness sees the saved native completion, but no
  // dependent booking or acknowledgment is created by the finalization.
  const dependent=await createMilestone('Later dependent work');
  const dep=check(await call(owner,'POST',dispatch+'/dependencies',{action:'link',requestId:randomUUID(),milestoneId:dependent.id,expectedMilestoneVersion:dependent.version,
   predecessorId:completed.id,expectedPredecessorVersion:completed.version,previousLinkId:null,reason:'Actual synthetic prerequisite'}),201);
  assert.ok(dep.link.id);
  assert.equal(check(await call(owner,'GET',dispatch+'/dependencies'),200).links.find((r:any)=>r.id===dep.link.id).ready,true);
  assert.equal(check(await call(owner,'GET',dispatch),200).appointments.some((r:any)=>r.data.milestoneId===dependent.id),false);
  // Both contracts remain available, but a mixed concurrent completion has exactly one winner.
  const mixed=await create('Mixed release completion',worker,-2);
  const mixedOffer=await offer(mixed,worker,'MIXED-READY-01'),mixedReview=await review(mixed,mixedOffer,reviewer);
  const liveCommand=command(mixed,mixedOffer,mixedReview);
  const newerCommand={requestId:randomUUID(),expectedVersion:liveCommand.expectedVersion,expectedMilestoneVersion:liveCommand.expectedMilestoneVersion,
   offerId:mixedOffer.id,offerSha256:mixedOffer.sha256,reviewId:mixedReview.id,reviewSha256:mixedReview.sha256,workOn:today,reference:'MIXED-READY-01',note:liveCommand.completionNote};
  const mixedRace=await Promise.all([call(owner,'POST',mixed.final,liveCommand),call(owner,'POST',mixed.handoff+'/complete',newerCommand)]);
  assert.deepEqual(mixedRace.map(r=>r.statusCode).sort(),[201,409]);
  const mixedNative=await lookup(mixed.m);assert.equal(mixedNative.status,'complete');assert.equal(mixedNative.version,mixed.m.version+1);
  const mixedAudits=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,mixed.m.id)));
  assert.equal(mixedAudits.filter(e=>e.metadata?.status==='complete').length,1);
  if(mixedRace[0].statusCode===201)assert.deepEqual(check(await call(owner,'GET',mixed.final+'/receipt/'+liveCommand.requestId),200).receipt,mixedRace[0].json().receipt);
  else assert.deepEqual(check(await call(owner,'GET',mixed.handoff),200).completion,mixedRace[1].json().completion);
  const batchA=await create('Batch independently ready',reviewer,0),batchB=await create('Batch independently returned',other,0);
  const batchOfferA=await offer(batchA,reviewer,'BATCH-OFFER-A'),batchOfferB=await offer(batchB,other,'BATCH-OFFER-B');
  const batchItem=(w:any,o:any,decision:string)=>({projectId:job.id,appointmentId:w.a.id,command:{action:'review',requestId:randomUUID(),
   expectedVersion:w.a.version,expectedMilestoneVersion:w.m.version,offerId:o.id,offerSha256:o.sha256,decision}});
  const batchItems=[batchItem(batchA,batchOfferA,'ready_for_manager_completion'),batchItem(batchB,batchOfferB,'return_for_new_reference')];
  const batchUrl=inbox+'/batch';
  check(await call(worker,'POST',batchUrl,{items:batchItems}),404);
  check(await call(owner,'POST',batchUrl,{items:[batchItems[0],{...batchItems[1],command:{...batchItems[1].command,offerSha256:'0'.repeat(64)}}]}),409);
  assert.equal(check(await call(owner,'GET',batchA.handoff),200).canReview,true);
  const batchSaved=check(await call(owner,'POST',batchUrl,{items:batchItems}),201);
  assert.deepEqual(batchSaved.receipts.map((x:any)=>x.receipt.status),['ready','returned']);
  const batchRetry=check(await call(owner,'POST',batchUrl,{items:batchItems}),200);
  assert.deepEqual(batchRetry.receipts.map((x:any)=>x.receipt),batchSaved.receipts.map((x:any)=>x.receipt));
  assert.equal((await lookup(batchA.m)).status,'in_progress');assert.equal((await lookup(batchB.m)).status,'in_progress');
  assert.equal(check(await call(owner,'GET',batchA.handoff),200).history.length,2);
  assert.equal(check(await call(owner,'GET',batchB.handoff),200).history.length,2);
  // Rejoining the organization after the old field evidence was recorded
  // cannot resurrect it. Explicit appointment cancellation is still allowed.
  const w2=await create('Rejoin safety case',other,-1);
  const o2=await offer(w2,other,'FIELD-REJOIN-01'),r2=await review(w2,o2,reviewer),c2=command(w2,o2,r2);
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,other.id)));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:other.id,role:'member'});
  assert.equal(check(await call(owner,'GET',w2.final),200).canFinalize,false);
  check(await call(owner,'POST',w2.final,c2),404);
  check(await patch(owner,w2.m,'complete',{completed:today,completionNote:'Generic bypass attempt',proofRef:'WRONG'}),409);
  check(await call(owner,'PATCH',w2.path,{action:'cancel',expectedVersion:w2.a.version,reason:'Explicit synthetic appointment cancellation'}),200);
  check(await call(owner,'POST',w2.final,c2),409);
  check(await patch(owner,w2.m,'complete',{completed:today,completionNote:'Separate legacy native completion after cancellation.',proofRef:'SEPARATE-LEGACY'}),200);
 }finally{
  await app.close();const ids=actors.map(a=>a.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));
   if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
  for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
 }
});
