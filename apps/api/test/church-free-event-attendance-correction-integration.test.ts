import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('A different manager can correct an exact attendance observation without altering seats or originals',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-free-event-attendance-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),a=await actor(),b=await actor(),c=await actor(),reviewer=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([a,b,c,reviewer].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values([owner,reviewer].map(user=>({tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'manager' as const})));
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/free-events',arrival=base+'/free-event-attendance';
    const api=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:path,headers:headers(user),...(payload?{payload}:{})});
    const date=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
    const draft=check(await post('church_free_event','Synthetic adult event',{date,time:'09:00',location:'Hall',capacity:'1'}),201);
    const open=check(await patch(draft,'open'),200);
    const cmd=()=>({eventId:draft.id,eventVersion:open.version,requestId:randomUUID(),action:'register'});
    assert.equal(check(await api(a,self+'/request',cmd()),200).status,'confirmed');
    assert.equal(check(await api(b,self+'/request',cmd()),200).status,'waitlisted');
    const rosterA=check(await post('volunteer','Synthetic linked adult A',{team:'Fixture',roleNotes:''}),201);
    const rosterB=check(await post('volunteer','Synthetic linked adult B',{team:'Fixture',roleNotes:''}),201);
    const attend=arrival+'/'+draft.id;
    check(await api(a,attend),403);
    check(await api(outsider,attend),403);
    assert.equal(check(await api(owner,attend),200).candidates.length,0);
    const link=(account:Actor,volunteerId:string)=>api(owner,base+'/volunteer-self/link',{action:'link',userId:account.id,volunteerId});
    check(await link(a,rosterA.id),200);
    check(await link(b,rosterB.id),200);
    const before=check(await api(owner,self+'/'+draft.id+'/coordinator'),200).registrations;
    const available=check(await api(owner,attend),200);
    assert.equal(available.confirmedCount,1);
    assert.equal(available.candidates.length,1);
    assert.equal(available.candidates[0].rosterId,rosterA.id);
    const key=available.candidates[0];
    const source={registrationId:key.registrationId,registrationVersion:key.registrationVersion,eventVersion:open.version,
      outcome:'no-show',rosterId:rosterA.id,adultVerified:true,observedVerified:true,requestId:randomUUID()};
    check(await api(owner,attend,source),409);
    const closed=check(await patch(open,'closed'),200);
    const input={...source,eventVersion:closed.version};
    check(await api(owner,attend,source),409);
    check(await api(owner,attend,{...input,adultVerified:false}),400);
    check(await api(owner,attend,{...input,rosterId:rosterB.id}),409);
    const standby=before.find((row:{status:string})=>row.status==='waitlisted');
    check(await api(owner,attend,{...input,registrationId:standby.id,rosterId:rosterB.id}),404);
    const competing=[input,{...input,outcome:'attended',requestId:randomUUID()}];
    const results=await Promise.all(competing.map(command=>api(owner,attend,command)));
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409]);
    const acceptedIndex=results.findIndex(r=>r.statusCode===201);
    const saved=results[acceptedIndex].json().receipt;
    assert.deepEqual(check(await api(owner,attend,competing[acceptedIndex]),200).receipt,saved);
    check(await api(owner,attend,{...input,requestId:randomUUID()}),409);
    const opposite=saved.outcome==='attended'?'no-show':'attended';
    const afterAction=attend+'/closeout';
    check(await api(a,afterAction),403);
    check(await api(outsider,afterAction),403);
    const baselineSummary=check(await api(owner,afterAction),200);
    assert.equal(baselineSummary.basis.counts.unobserved,0);
    assert.equal(baselineSummary.basis.counts[saved.outcome==='attended'?'attended':'noShow'],1);
    const seal={eventVersion:closed.version,digest:baselineSummary.basis.digest,requestId:randomUUID(),confirmed:true};
    const seals=await Promise.all([api(owner,afterAction,seal),api(owner,afterAction,seal)]);
    assert.deepEqual(seals.map(r=>r.statusCode).sort(),[200,201]);
    const initialSeal=seals[0].json().receipt;
    assert.deepEqual(seals[1].json().receipt,initialSeal);
    assert.deepEqual(Object.keys(initialSeal.counts).sort(),['attended','confirmed','historicalUnmatched','noShow','pendingReviews','unobserved']);
    const sealedResponse=await api(owner,afterAction);
    assert.equal(sealedResponse.headers['cache-control'],'no-store');
    assert.equal(check(sealedResponse,200).history[0].current,true);
    assert.doesNotMatch(sealedResponse.body,/registrationId|rosterId|accountId|Synthetic adult/);
    const correction={originalId:saved.id,eventVersion:closed.version,expectedEffectiveId:saved.id,proposedOutcome:opposite,
      reason:'entry-error',observedVerified:true};
    const propose=(who:Actor,payload=correction)=>api(who,attend+'/corrections',payload);
    const decision=(who:Actor,id:string,choice='approve',version=1)=>api(who,attend+'/corrections/'+id+'/review',{
      decision:choice,expectedVersion:version,eventVersion:closed.version,reviewed:true,
    });
    check(await propose(a),403);
    check(await propose(outsider),403);
    check(await propose(owner,{...correction,eventVersion:open.version}),409);
    check(await propose(owner,{...correction,originalId:randomUUID()}),404);
    const pendingCorrection=check(await propose(owner),201).proposalId;
    assert.equal(check(await propose(owner),200).proposalId,pendingCorrection);
    const half=check(await api(owner,attend),200).correctionLedger[0];
    assert.equal(half.effective.outcome,saved.outcome);
    assert.equal(half.corrections[0].status,'proposed');
    assert.equal(half.corrections[0].ownProposal,true);
    const waitingAfterAction=check(await api(owner,afterAction),200);
    assert.equal(waitingAfterAction.basis.counts.pendingReviews,1);
    check(await api(owner,afterAction,{...seal,digest:waitingAfterAction.basis.digest,requestId:randomUUID()}),409);
    check(await decision(owner,pendingCorrection),409);
    check(await decision(reviewer,pendingCorrection,'approve',2),409);
    const approvals=await Promise.all([decision(reviewer,pendingCorrection),decision(reviewer,pendingCorrection)]);
    assert.deepEqual(approvals.map(r=>r.statusCode).sort(),[200,409]);
    const firstDecision=approvals.find(r=>r.statusCode===200)!.json().decisionReceiptId;
    const revised=check(await api(reviewer,attend),200);
    assert.deepEqual(revised.receipts,[saved]);
    assert.deepEqual(revised.correctionLedger[0].effective,{id:firstDecision,outcome:opposite,revision:1});
    const updatedAfterAction=check(await api(owner,afterAction),200);
    assert.equal(updatedAfterAction.history[0].current,false);
    assert.deepEqual(updatedAfterAction.history[0].counts,initialSeal.counts);
    assert.equal(updatedAfterAction.basis.counts[opposite==='attended'?'attended':'noShow'],1);
    check(await api(owner,afterAction,{...seal,requestId:randomUUID()}),409);
    check(await propose(owner),409);
    const planned={...correction,expectedEffectiveId:firstDecision,proposedOutcome:saved.outcome,reason:'verified-observation-update'};
    const decline=check(await propose(owner,planned),201).proposalId;
    check(await decision(reviewer,decline,'decline'),200);
    const eligibleAgain=check(await propose(owner,planned),201).proposalId;
    check(await decision(reviewer,eligibleAgain),200);
    const outcome=check(await api(owner,attend),200);
    assert.deepEqual(outcome.receipts,[saved]);
    assert.equal(outcome.correctionLedger[0].effective.outcome,saved.outcome);
    assert.equal(outcome.correctionLedger[0].effective.revision,2);
    assert.deepEqual(outcome.correctionLedger[0].corrections.map((row:{status:string})=>row.status),['approved','declined','approved']);
    assert.equal(check(await api(owner,attend),200).receipts.length,1);
    assert.deepEqual(check(await api(owner,self+'/'+draft.id+'/coordinator'),200).registrations,before);
    assert.equal(check(await api(a,self),200).events[0].registrationStatus,'confirmed');
    assert.equal(check(await api(b,self),200).events[0].registrationStatus,'waitlisted');
    const retained=check(await list(),200).records as Array<{kind:string}>;
    assert.equal(retained.some(row=>row.kind.startsWith('church_free_event_attendance')),false);
    const removalQueue=check(await api(owner,self+'/'+draft.id+'/coordinator'),200);
    const removable=removalQueue.registrations.find((r:{id:string})=>r.id===key.registrationId);
    check(await api(owner,self+'/'+draft.id+'/coordinator/remove',{registrationId:removable.id,eventVersion:removalQueue.eventVersion,
      registrationVersion:removable.version,expectedStatus:removable.status,confirmed:true}),200);
    assert.deepEqual(check(await api(owner,attend),200).receipts,[saved]);
    assert.equal(check(await api(owner,attend),200).confirmedCount,0);
    const unmatched=check(await api(owner,afterAction),200);
    assert.equal(unmatched.basis.counts.confirmed,0);
    assert.equal(unmatched.basis.counts.historicalUnmatched,1);
    assert.equal(unmatched.basis.counts.noShow,0);
    assert.deepEqual(unmatched.history[0].counts,initialSeal.counts);
    check(await api(owner,afterAction,{...seal,digest:unmatched.basis.digest,requestId:randomUUID()}),201);
    check(await propose(owner,{...correction,expectedEffectiveId:outcome.correctionLedger[0].effective.id}),409);
    assert.equal(check(await api(b,self),200).events[0].registrationStatus,'waitlisted');
    const future=check(await post('church_free_event','Future event',{date:'2099-12-05',time:'09:00',location:'Hall',capacity:'1'}),201);
    const futureOpen=check(await patch(future,'open'),200);
    check(await api(c,self+'/request',{eventId:future.id,eventVersion:futureOpen.version,requestId:randomUUID(),action:'register'}),200);
    const futureClosed=check(await patch(futureOpen,'closed'),200);
    check(await api(owner,arrival+'/'+future.id,{...input,eventVersion:futureClosed.version,requestId:randomUUID()}),409);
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
