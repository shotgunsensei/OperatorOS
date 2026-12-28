import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('A named replacement may retract conditional availability and only one exact withdrawal or assignment can win',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-role-qualification-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor(),original=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([staff,original].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values([staff,original].map(user=>({tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'user' as const})));
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const code='AUDIO-DESK';
    const nextSunday=new Date(Date.now()+14*86_400_000);
    nextSunday.setUTCDate(nextSunday.getUTCDate()+((7-nextSunday.getUTCDay())%7));
    const date=nextSunday.toISOString().slice(0,10);
    const after=(days:number)=>new Date(nextSunday.getTime()+days*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern fixture campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Synthetic services',{campusId:campus.id}),201);
    check(await post('church_series_version','Exact version',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',
      time:'23:30',durationMinutes:'90',location:'Synthetic hall',serviceName:'Sunday overnight'}),201);
    const schedule=(path:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+path,headers:headers(owner),payload});
    const preview=check(await schedule('/preview',{seriesId:series.id,date}),200).review;
    const serviceId=check(await schedule('/materialize',{seriesId:series.id,date,digest:preview.digest}),200).serviceId;
    const roster=(title:string)=>post('volunteer',title,{team:'Audio',roleNotes:'PRIVATE-OFFER-ROSTER'});
    const source=check(await roster('Original operator'),201),replacement=check(await roster('Replacement operator'),201);
    const slot=check(await post('coverage','Sound desk',{serviceId,assignment:'',handoff:'PRIVATE-OFFER-HANDOFF',volunteerId:'',qualificationCode:code}),201);
    for(const [i,person] of [source,replacement].entries()){
      check(await post('volunteer_qualification','Synthetic role proof',{volunteerId:person.id,code,from:after(-2),through:after(4),
        proofRef:'QF-PRIVATEOFFER0'+i,adultAttestation:'verified'}),201);
    }
    const assigned=check(await patch(slot,'assigned',owner,{assignment:'Original operator',volunteerId:source.id}),200);
    const confirmed=check(await patch(assigned,'confirmed'),200);
    const link=await app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),payload:{
      action:'link',userId:staff.id,volunteerId:replacement.id,
    }});
    check(link,200);
    const offers=base+'/volunteer-self/substitution-offers';
    const call=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:offers+path,headers:headers(user),...(payload?{payload}:{}),
    });
    const open={coverageId:slot.id,coverageVersion:confirmed.version,serviceVersion:1,
      candidateId:replacement.id,candidateVersion:replacement.version,verifiedAdult:true};
    const row=()=>list().then(r=>check(r,200).records.find((item:{id:string})=>item.id===slot.id));
    check(await call(staff,'/offer',open),404);
    check(await call(outsider,'/offer',open),404);
    check(await app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),payload:{action:'link',userId:original.id,volunteerId:source.id}}),200);
    const pin={coverageId:slot.id,coverageVersion:confirmed.version,serviceVersion:1};
    check(await call(staff,'/request',pin),404);
    check(await call(outsider,'/request',pin),404);
    const request=check(await call(original,'/request',pin),200).request;
    assert.equal(request.status,'requested');
    assert.deepEqual(check(await call(original,'/request',pin),200).request,request);
    assert.equal((await row()).status,'confirmed');
    assert.equal(check(await call(owner,'/manage/'+slot.id),200).request.id,request.id);
    assert.equal(check(await call(owner,'/requests/manage'),200).requests[0].id,request.id);
    check(await call(staff,'/requests/manage'),404);
    assert.deepEqual(check(await call(staff,'/requests'),200).requests,[]);
    check(await call(staff,'/request/withdraw',{requestId:request.id,requestVersion:request.version}),404);
    const withdrawnRequest=check(await call(original,'/request/withdraw',{requestId:request.id,requestVersion:request.version}),200).request;
    assert.equal(withdrawnRequest.status,'withdrawn');
    const pendingRequest=check(await call(original,'/request',pin),200).request;
    assert.notEqual(pendingRequest.id,request.id);
    const proposed=check(await call(owner,'/offer',open),200).offer;
    assert.equal((await row()).status,'confirmed');
    assert.equal((await row()).data.volunteerId,source.id);
    const direct={offerId:proposed.id,offerVersion:proposed.version};
    check(await call(owner,'/manage',{...direct,action:'assign'}),409);
    check(await call(outsider,'/respond',{...direct,decision:'available'}),404);
    const view=await call(staff,'');
    assert.equal(view.headers['cache-control'],'private, no-store');
    assert.equal(check(view,200).offers.length,1);
    assert.doesNotMatch(view.body,/Original operator|PRIVATE-OFFER|volunteerId|assignment/);
    const declined=check(await call(staff,'/respond',{...direct,decision:'decline'}),200).offer;
    check(await call(owner,'/manage',{offerId:declined.id,offerVersion:declined.version,action:'assign'}),409);
    assert.equal((await row()).data.volunteerId,source.id);
    const again=check(await call(owner,'/offer',open),200).offer;
    assert.notEqual(again.id,proposed.id);
    const available=check(await call(staff,'/respond',{offerId:again.id,offerVersion:again.version,decision:'available'}),200).offer;
    const finish={offerId:available.id,offerVersion:available.version,action:'assign'};
    check(await call(staff,'/manage',finish),404);
    const hold=check(await post('volunteer_blackout','New overnight conflict',{volunteerId:replacement.id,from:after(1),through:after(1)}),201);
    check(await call(owner,'/manage',finish),409);
    assert.equal((await row()).data.volunteerId,source.id);
    const withdraw={offerId:available.id,offerVersion:available.version,decision:'withdraw-availability'};
    check(await call(outsider,'/respond',withdraw),404);
    assert.equal(check(await call(staff,''),200).offers[0].id,available.id); // still allows retract during a new blackout
    const withdrawn=check(await call(staff,'/respond',withdraw),200).offer;
    assert.equal(withdrawn.status,'availability-withdrawn');
    assert.deepEqual(check(await call(staff,'/respond',withdraw),200).offer,withdrawn);
    check(await call(owner,'/manage',finish),409);
    assert.equal((await row()).data.volunteerId,source.id);
    assert.equal(check(await call(owner,'/manage/'+slot.id),200).offer,null);
    assert.deepEqual(check(await call(staff,''),200).offers,[]);
    check(await patch(hold,'withdrawn'),200);
    async function freshAvailable(){
      const offered=check(await call(owner,'/offer',open),200).offer;
      return check(await call(staff,'/respond',{offerId:offered.id,offerVersion:offered.version,decision:'available'}),200).offer;
    }
    const raced=await freshAvailable(),racedPin={offerId:raced.id,offerVersion:raced.version};
    const [tryRetract,tryAssign]=await Promise.all([
      call(staff,'/respond',{...racedPin,decision:'withdraw-availability'}),
      call(owner,'/manage',{...racedPin,action:'assign'}),
    ]);
    assert.deepEqual([tryRetract.statusCode,tryAssign.statusCode].sort(),[200,409]);
    if(tryRetract.statusCode===200) {
      assert.equal((await row()).data.volunteerId,source.id);
      const final=await freshAvailable(),command={offerId:final.id,offerVersion:final.version,action:'assign'};
      const pair=await Promise.all([call(owner,'/manage',command),call(owner,'/manage',command)]);
      assert.deepEqual(check(pair[0],200),check(pair[1],200));
    }else{
      check(await call(staff,'/respond',{...racedPin,decision:'withdraw-availability'}),409);
    }
    assert.equal((await row()).data.volunteerId,replacement.id);
    assert.equal((await row()).status,'assigned');
    const historical=check(await call(original,'/requests'),200).requests;
    assert.equal(historical.find((r:{id:string})=>r.id===pendingRequest.id).status,'fulfilled');
    assert.equal(historical.find((r:{id:string})=>r.id===request.id).status,'withdrawn');
    const stored=await db.select().from(moduleWorkflowItems).where(and(inArray(moduleWorkflowItems.tenantId,[tenant]),inArray(moduleWorkflowItems.itemType,['industry_v1:volunteer_substitution_request_receipt'])));
    assert.equal(stored.filter(r=>r.data.requestId===pendingRequest.id&&r.data.decision==='fulfilled'&&r.data.coverageResultVersion===confirmed.version+1).length,1);
    check(await call(original,'/request/withdraw',{requestId:pendingRequest.id,requestVersion:pendingRequest.version}),409);
    const entries=check(await list(),200).records as Array<{id:string;kind:string;data:Record<string,unknown>}>;
    assert.equal(entries.filter(row=>row.kind==='coverage_receipt'&&row.data.source==='private-available-substitute'&&row.data.coverageId===slot.id).length,1);
    assert.ok(!entries.some(row=>row.id===again.id||row.kind==='volunteer_substitution_offer_receipt'));
    assert.deepEqual(check(await call(staff,''),200).offers,[]);
    // Ordinary ratification is not an emergency inability review. A checked-in
    // adult assignment stays intact, and the candidate may withdraw availability.
    const secondDate=after(7),secondPreview=check(await schedule('/preview',{seriesId:series.id,date:secondDate}),200).review;
    const secondServiceId=check(await schedule('/materialize',{seriesId:series.id,date:secondDate,digest:secondPreview.digest}),200).serviceId;
    for(const [i,person] of [source,replacement].entries())check(await post('volunteer_qualification','Additional role proof',{
      volunteerId:person.id,code,from:secondDate,through:after(9),proofRef:'QF-CURRENTARRIVAL'+i,adultAttestation:'verified'
    }),201);
    const secondSlot=check(await post('coverage','Sound desk',{serviceId:secondServiceId,assignment:'',handoff:'',volunteerId:'',qualificationCode:code}),201);
    const secondAssigned=check(await patch(secondSlot,'assigned',owner,{assignment:source.title,volunteerId:source.id}),200);
    const secondConfirmed=check(await patch(secondAssigned,'confirmed'),200);
    const secondOffer=check(await call(owner,'/offer',{...open,coverageId:secondSlot.id,coverageVersion:secondConfirmed.version}),200).offer;
    const secondAvailable=check(await call(staff,'/respond',{offerId:secondOffer.id,offerVersion:secondOffer.version,decision:'available'}),200).offer;
    const arrival=check(await post('volunteer_attendance','Sound desk',{serviceId:secondServiceId,serviceDate:secondDate,
      serviceVersion:'1',coverageId:secondSlot.id,coverageVersion:String(secondConfirmed.version),volunteerId:source.id}),201);
    check(await call(owner,'/manage',{offerId:secondAvailable.id,offerVersion:secondAvailable.version,action:'assign'}),409);
    const afterArrival=check(await list(),200).records;
    assert.deepEqual(afterArrival.find((r:{id:string})=>r.id===arrival.id),arrival);
    assert.deepEqual(afterArrival.find((r:{id:string})=>r.id===secondSlot.id),secondConfirmed);
    const retract=check(await call(staff,'/respond',{offerId:secondAvailable.id,offerVersion:secondAvailable.version,decision:'withdraw-availability'}),200).offer;
    assert.equal(retract.status,'availability-withdrawn');
    check(await call(owner,'/offer',{...open,coverageId:secondSlot.id,coverageVersion:secondConfirmed.version}),409);
    // Review the actual present qualification gap, not a direct cancellation or guessed substitute.
    const thirdDate=after(14),thirdPreview=check(await schedule('/preview',{seriesId:series.id,date:thirdDate}),200).review;
    const thirdServiceId=check(await schedule('/materialize',{seriesId:series.id,date:thirdDate,digest:thirdPreview.digest}),200).serviceId;
    const gapProof=async(person:{id:string},proofRef:string)=>check(await post('volunteer_qualification','Reviewed adult proof',{volunteerId:person.id,code,from:thirdDate,through:after(16),proofRef,adultAttestation:'verified'}),201);
    const oldProof=await gapProof(source,'QF-GAPSOURCE');const candidateProof=await gapProof(replacement,'QF-GAPCANDIDATE');
    const gapRole=check(await post('coverage','Gap audio',{serviceId:thirdServiceId,assignment:'',handoff:'PRIVATE-GAP-HANDOFF',volunteerId:'',qualificationCode:code}),201);
    const gapAssigned=check(await patch(gapRole,'assigned',owner,{assignment:source.title,volunteerId:source.id}),200);
    const exactGap={coverageId:gapRole.id,coverageVersion:gapAssigned.version,serviceVersion:1};
    check(await call(owner,'/qualification-gap/review',exactGap),409);
    check(await patch(oldProof,'revoked'),200);
    check(await call(staff,'/qualification-gap/review',exactGap),404);
    const reviewedGap=await call(owner,'/qualification-gap/review',exactGap);assert.doesNotMatch(reviewedGap.body,/PRIVATE-GAP-HANDOFF|PRIVATE-OFFER-ROSTER|QF-GAP/);
    const gr=check(reviewedGap,200).review;assert.equal(gr.candidates.length,1);assert.equal(gr.candidates[0].candidateId,replacement.id);
    const offerCmd={...exactGap,candidateId:replacement.id,candidateVersion:replacement.version,digest:gr.candidates[0].digest,requestId:randomUUID(),verifiedAdult:true,confirmed:true};
    const gapOffer=check(await call(owner,'/qualification-gap/offer',offerCmd),200).offer;assert.deepEqual(check(await call(owner,'/qualification-gap/offer',offerCmd),200).offer,gapOffer);
    let kept=check(await list(),200).records.find((r:any)=>r.id===gapRole.id);assert.equal(kept.data.volunteerId,source.id);
    const availableGap=check(await call(staff,'/respond',{offerId:gapOffer.id,offerVersion:gapOffer.version,decision:'available'}),200).offer;
    const restored=await gapProof(source,'QF-GAPRESTORED');
    check(await call(owner,'/manage',{offerId:availableGap.id,offerVersion:availableGap.version,action:'assign'}),409);
    check(await call(owner,'/manage',{offerId:availableGap.id,offerVersion:availableGap.version,action:'withdraw'}),200);
    check(await patch(restored,'revoked'),200);
    const reviewedAgain=check(await call(owner,'/qualification-gap/review',exactGap),200).review;
    const finalOffer=check(await call(owner,'/qualification-gap/offer',{...offerCmd,requestId:randomUUID(),digest:reviewedAgain.candidates[0].digest}),200).offer;
    const finalAvailable=check(await call(staff,'/respond',{offerId:finalOffer.id,offerVersion:finalOffer.version,decision:'available'}),200).offer;
    check(await patch(candidateProof,'revoked'),200);
    check(await call(owner,'/manage',{offerId:finalAvailable.id,offerVersion:finalAvailable.version,action:'assign'}),409);
    check(await call(owner,'/manage',{offerId:finalAvailable.id,offerVersion:finalAvailable.version,action:'withdraw'}),200);
    await gapProof(replacement,'QF-GAPCANDIDATENEW');
    const thirdReview=check(await call(owner,'/qualification-gap/review',exactGap),200).review;
    const thirdOffer=check(await call(owner,'/qualification-gap/offer',{...offerCmd,requestId:randomUUID(),digest:thirdReview.candidates[0].digest}),200).offer;
    const thirdAvailable=check(await call(staff,'/respond',{offerId:thirdOffer.id,offerVersion:thirdOffer.version,decision:'available'}),200).offer;
    check(await call(owner,'/manage',{offerId:thirdAvailable.id,offerVersion:thirdAvailable.version,action:'assign'}),200);
    kept=check(await list(),200).records.find((r:any)=>r.id===gapRole.id);assert.equal(kept.data.volunteerId,replacement.id);assert.equal(kept.status,'assigned');assert.equal(kept.version,gapAssigned.version+1);
  } finally {
    await app.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
