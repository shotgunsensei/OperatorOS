import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Adult linked household seats remain atomic at capacity, FIFO and attendance closeout',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-free-event-attendance-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),a=await actor(),b=await actor(),c=await actor(),outsider=await actor(),reviewer=await actor();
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
    const date=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
    const draft=check(await post('church_free_event','Household fixture',{date,time:'09:00',location:'Hall',capacity:'4'}),201),open=check(await patch(draft,'open'),200);
    const baseCmd=()=>({eventId:open.id,eventVersion:open.version,requestId:randomUUID()});
    const cohort=(seatCount:number)=>({...baseCmd(),action:'register-cohort',seatCount,adultLeadAttested:true,confirmed:true});
    const request=(user:Actor,cmd:Record<string,unknown>)=>api(user,self+'/request',cmd);
    const me=async(user:Actor)=>check(await api(user,self),200).events.find((e:any)=>e.id===open.id);
    const queue=async()=>check(await api(owner,self+'/'+open.id+'/coordinator'),200).registrations;
    check(await request(a,cohort(3)),404);check(await request(outsider,cohort(3)),404);check(await request(a,{...cohort(3),adultLeadAttested:false}),400);
    const rosterA=check(await post('volunteer','Linked adult A',{team:'Fixture',roleNotes:''}),201),rosterB=check(await post('volunteer','Linked adult B',{team:'Fixture',roleNotes:''}),201);
    const link=(account:Actor,volunteerId:string)=>api(owner,base+'/volunteer-self/link',{action:'link',userId:account.id,volunteerId});
    check(await link(a,rosterA.id),200);check(await link(b,rosterB.id),200);
    assert.equal(check(await api(a,self),200).cohortAvailable,true);assert.equal(check(await api(c,self),200).cohortAvailable,false);
    check(await request(a,cohort(5)),409);const first=cohort(3),receipt=check(await request(a,first),200);assert.equal(receipt.status,'confirmed');assert.equal(receipt.seatCount,3);assert.deepEqual(check(await request(a,first),200),receipt);
    const saved=check(await api(a,self+'/household-receipt/'+first.requestId),200);assert.equal(saved.seatCount,3);check(await api(b,self+'/household-receipt/'+first.requestId),404);
    const second=cohort(2);assert.equal(check(await request(b,second),200).status,'waitlisted');assert.equal(check(await request(c,{...baseCmd(),action:'register'}),200).status,'waitlisted');
    assert.equal((await queue()).filter((r:any)=>r.status==='confirmed').reduce((n:number,r:any)=>n+(r.seatCount??1),0),3);
    const mine=await me(a),cancel={...baseCmd(),action:'cancel-cohort',registrationId:mine.registrationId,registrationVersion:mine.registrationVersion,seatCount:3,expectedStatus:'confirmed',confirmed:true};
    check(await request(a,{...baseCmd(),action:'cancel'}),409);check(await request(a,{...cancel,registrationVersion:mine.registrationVersion+1}),409);
    assert.equal(check(await request(a,cancel),200).status,'cancelled');assert.equal((await me(b)).registrationStatus,'confirmed');assert.equal((await me(c)).registrationStatus,'confirmed');
    const rejoin=cohort(2);assert.equal(check(await request(a,rejoin),200).status,'waitlisted');const bRow=(await queue()).find((r:any)=>r.userId===b.id);
    check(await api(owner,self+'/'+open.id+'/coordinator/remove',{registrationId:bRow.id,eventVersion:open.version,registrationVersion:bRow.version,expectedStatus:'confirmed',confirmed:true}),200);assert.equal((await me(a)).registrationStatus,'confirmed');
    const closed=check(await patch(open,'closed'),200),attend=arrival+'/'+open.id,view=check(await api(owner,attend),200);assert.equal(view.confirmedCount,3);assert.equal(view.candidates.length,1);assert.equal(view.candidates[0].seatCount,2);
    const target=view.candidates[0];const lead=check(await api(owner,attend,{registrationId:target.registrationId,registrationVersion:target.registrationVersion,eventVersion:closed.version,rosterId:rosterA.id,outcome:'attended',adultVerified:true,observedVerified:true,requestId:randomUUID()}),201).receipt;
    const closeout=check(await api(owner,attend+'/closeout'),200).basis;assert.equal(closeout.counts.confirmed,3);assert.equal(closeout.counts.attended,1);assert.equal(closeout.counts.unobserved,2);assert.equal(closeout.counts.noShow,0);
    const countPath=attend+'/cohort-counts';
    const countView=check(await api(owner,countPath),200);assert.equal(countView.reserved,1);assert.equal(countView.observedOccupied,0);assert.equal(countView.unobserved,1);
    assert.equal(countView.eligible.length,1);assert.equal(countView.eligible[0].originalId,lead.id);
    assert.doesNotMatch(JSON.stringify(countView),/Linked adult A|Linked adult B/);
    check(await api(a,countPath),403);check(await api(outsider,countPath),403);
    const pin={originalId:lead.id,leadEffectiveId:lead.id,eventVersion:closed.version,registrationId:target.registrationId,registrationVersion:target.registrationVersion,observedVerified:true};
    const count={...pin,action:'record',observedCompanions:0,requestId:randomUUID()};
    check(await api(owner,countPath,{...count,observedCompanions:2}),409);
    check(await api(owner,countPath,{...count,observedVerified:false}),400);
    check(await api(owner,countPath,{...count,companionName:'not accepted'}),400);
    const firstCount=check(await api(owner,countPath,count),200).receipt;
    assert.deepEqual(check(await api(owner,countPath,count),200).receipt,firstCount);
    check(await api(owner,countPath,{...count,requestId:randomUUID()}),409);
    const corrected={...pin,action:'correct',previousId:firstCount.id,observedCompanions:1,reason:'verified-recount',requestId:randomUUID()};
    check(await api(owner,countPath,corrected),409);
    const contenders=await Promise.all([api(reviewer,countPath,corrected),api(reviewer,countPath,{...corrected,requestId:randomUUID()})]);
    assert.deepEqual(contenders.map(r=>r.statusCode).sort(),[200,409]);
    const savedCount=check(contenders.find(r=>r.statusCode===200)!,200).receipt;
    assert.equal(savedCount.previousId,firstCount.id);assert.equal(savedCount.revision,2);
    const confirmedCount=check(await api(reviewer,countPath),200);
    assert.equal(confirmedCount.observedOccupied,1);assert.equal(confirmedCount.unobserved,0);
    assert.deepEqual(confirmedCount.history.map((r:any)=>r.observedCompanions).sort(),[0,1]);
    assert.deepEqual(check(await api(owner,attend+'/closeout'),200).basis,closeout);
    // Open internal event reduction preserves every existing whole household and FIFO record.
    const reductionEvent=check(await patch(check(await post('church_free_event','Lower limit fixture',{date,time:'10:00',location:'Hall',capacity:'4'}),201),'open'),200);
    const rBase=()=>({eventId:reductionEvent.id,eventVersion:reductionEvent.version,requestId:randomUUID()});
    check(await request(a,{...rBase(),action:'register-cohort',seatCount:3,adultLeadAttested:true,confirmed:true}),200);
    check(await request(b,{...rBase(),action:'register-cohort',seatCount:2,adultLeadAttested:true,confirmed:true}),200);
    check(await request(c,{...rBase(),action:'register'}),200);
    const reduction=self+'/'+reductionEvent.id+'/coordinator/reduce-capacity';
    const lower={eventVersion:reductionEvent.version,expectedCapacity:4,capacity:3,reason:'staffing-limit-reduced'};
    check(await api(a,reduction+'/review',lower),403);
    check(await api(outsider,reduction+'/review',lower),403);
    check(await api(owner,reduction+'/review',{...lower,capacity:2}),409);
    const firstReview=check(await api(owner,reduction+'/review',lower),200).review;assert.equal(firstReview.reservedSeats,3);assert.equal(firstReview.waitingSeats,3);assert.equal(firstReview.remainingSeats,0);
    check(await request(reviewer,{...rBase(),action:'register'}),200);
    const oldCommand={...lower,requestId:randomUUID(),digest:firstReview.digest,seatLimitVerified:true,confirmed:true};
    check(await api(owner,reduction+'/confirm',oldCommand),409);
    const fresh=check(await api(owner,reduction+'/review',lower),200).review;
    assert.equal(fresh.waitingParties,3);assert.equal(fresh.waitingSeats,4);
    const exactQueue=check(await api(owner,self+'/'+reductionEvent.id+'/coordinator'),200).registrations;
    const command={...oldCommand,digest:fresh.digest};
    const race=await Promise.all([api(owner,reduction+'/confirm',command),api(owner,reduction+'/confirm',command)]);
    const reduced=check(race[0],200).receipt;assert.deepEqual(check(race[1],200).receipt,reduced);
    assert.equal(reduced.capacity,3);assert.equal(reduced.newVersion,reductionEvent.version+1);
    const still=check(await api(owner,self+'/'+reductionEvent.id+'/coordinator'),200);assert.deepEqual(still.registrations,exactQueue);
    const leadNow=still.registrations.find((p:any)=>p.userId===a.id);
    check(await request(a,{...rBase(),action:'cancel-cohort',registrationId:leadNow.id,registrationVersion:leadNow.version,seatCount:3,expectedStatus:'confirmed',confirmed:true}),409);
    check(await request(a,{...rBase(),eventVersion:reduced.newVersion,action:'cancel-cohort',registrationId:leadNow.id,registrationVersion:leadNow.version,seatCount:3,expectedStatus:'confirmed',confirmed:true}),200);
    const promoted=check(await api(owner,self+'/'+reductionEvent.id+'/coordinator'),200).registrations;
    assert.equal(promoted.find((p:any)=>p.userId===b.id).status,'confirmed');assert.equal(promoted.find((p:any)=>p.userId===c.id).status,'confirmed');assert.equal(promoted.find((p:any)=>p.userId===reviewer.id).status,'waitlisted');
    const recovered=check(await api(owner,reduction+'/receipt/'+command.requestId),200).receipt;assert.equal(recovered.id,reduced.id);assert.equal(recovered.reservedSeats,3);
    check(await api(owner,reduction+'/confirm',{...command,capacity:2}),409);
    const resizeEvent=check(await patch(check(await post('church_free_event','Resize household fixture',{date,time:'11:00',location:'Hall',capacity:'4'}),201),'open'),200);
    const zBase=()=>({eventId:resizeEvent.id,eventVersion:resizeEvent.version,requestId:randomUUID()});
    const zCohort=(count:number)=>({...zBase(),action:'register-cohort',seatCount:count,adultLeadAttested:true,confirmed:true});
    check(await request(a,zCohort(3)),200);assert.equal(check(await request(b,zCohort(2)),200).status,'waitlisted');
    assert.equal(check(await request(c,{...zBase(),action:'register'}),200).status,'waitlisted');
    assert.equal(check(await request(reviewer,{...zBase(),action:'register'}),200).status,'waitlisted');
    const zMe=async(user:Actor)=>check(await api(user,self),200).events.find((e:any)=>e.id===resizeEvent.id);
    const bOriginal=await zMe(b),aOriginal=await zMe(a);
    const shrinkB={...zBase(),action:'reduce-cohort',registrationId:bOriginal.registrationId,registrationVersion:bOriginal.registrationVersion,
      expectedStatus:'waitlisted',seatCount:2,newSeatCount:1,adultLeadAttested:true,confirmed:true};
    check(await request(b,{...shrinkB,newSeatCount:2}),409);
    check(await request(a,shrinkB),409);check(await request(outsider,shrinkB),404);
    const results=await Promise.all([request(b,shrinkB),request(b,shrinkB)]);
    const shrunkB=check(results[0],200);assert.deepEqual(check(results[1],200),shrunkB);
    assert.equal(shrunkB.status,'confirmed');assert.equal(shrunkB.seatCount,1);
    assert.equal((await zMe(b)).registrationId,bOriginal.registrationId);
    assert.equal((await zMe(b)).household,true);
    assert.equal((await zMe(c)).registrationStatus,'waitlisted');
    const blockedIncrease={...zBase(),action:'increase-cohort',registrationId:aOriginal.registrationId,registrationVersion:aOriginal.registrationVersion,
      expectedStatus:'confirmed',seatCount:3,newSeatCount:4,adultLeadAttested:true,confirmed:true};
    check(await request(a,blockedIncrease),409);
    assert.equal((await zMe(a)).seatCount,3);
    const shrinkA={...zBase(),action:'reduce-cohort',registrationId:aOriginal.registrationId,registrationVersion:aOriginal.registrationVersion,
      expectedStatus:'confirmed',seatCount:3,newSeatCount:1,adultLeadAttested:true,confirmed:true};
    assert.equal(check(await request(a,shrinkA),200).seatCount,1);
    const seats=check(await api(owner,self+'/'+resizeEvent.id+'/coordinator'),200).registrations;
    assert.equal(seats.filter((r:any)=>r.status==='confirmed').reduce((n:number,r:any)=>n+(r.seatCount??1),0),4);
    assert.equal((await zMe(c)).registrationStatus,'confirmed');assert.equal((await zMe(reviewer)).registrationStatus,'confirmed');
    const shrinkReceipt=check(await api(b,self+'/household-receipt/'+shrinkB.requestId),200);
    assert.equal(shrinkReceipt.previousSeatCount,2);assert.equal(shrinkReceipt.resultRegistrationVersion,bOriginal.registrationVersion+2);
    check(await api(a,self+'/household-receipt/'+shrinkB.requestId),404);
    check(await request(b,{...zBase(),action:'cancel'}),409);
    const one=await zMe(b);
    check(await request(b,{...zBase(),action:'cancel-cohort',registrationId:one.registrationId,registrationVersion:one.registrationVersion,
      expectedStatus:'confirmed',seatCount:1,confirmed:true}),200);
    const aSmall=await zMe(a);
    const grow={...zBase(),action:'increase-cohort',registrationId:aSmall.registrationId,registrationVersion:aSmall.registrationVersion,
      expectedStatus:'confirmed',seatCount:1,newSeatCount:2,adultLeadAttested:true,confirmed:true};
    check(await request(b,grow),404);check(await request(outsider,grow),404);
    check(await request(a,{...grow,newSeatCount:3}),409);
    const growth=await Promise.all([request(a,grow),request(a,grow)]);
    const expanded=check(growth[0],200);assert.deepEqual(check(growth[1],200),expanded);assert.equal(expanded.seatCount,2);
    const expandedRow=await zMe(a);assert.equal(expandedRow.registrationId,aSmall.registrationId);assert.equal(expandedRow.registrationVersion,aSmall.registrationVersion+1);
    const recoveredGrowth=check(await api(a,self+'/household-receipt/'+grow.requestId),200);assert.equal(recoveredGrowth.previousSeatCount,1);assert.equal(recoveredGrowth.seatCount,2);
    check(await api(b,self+'/household-receipt/'+grow.requestId),404);
    check(await request(a,{...grow,requestId:randomUUID()}),409);
    const reconcileEvent=check(await patch(check(await post('church_free_event','Reconcile eligible FIFO fixture',{date,time:'12:00',location:'Hall',capacity:'4'}),201),'open'),200);
    const fBase=()=>({eventId:reconcileEvent.id,eventVersion:reconcileEvent.version,requestId:randomUUID()});
    const fCohort=(count:number)=>({...fBase(),action:'register-cohort',seatCount:count,adultLeadAttested:true,confirmed:true});
    assert.equal(check(await request(a,fCohort(3)),200).status,'confirmed');
    assert.equal(check(await request(b,fCohort(2)),200).status,'waitlisted');
    assert.equal(check(await request(c,{...fBase(),action:'register'}),200).status,'waitlisted');
    const reconcilePath=self+'/'+reconcileEvent.id+'/coordinator/reconcile-queue',fReview={eventVersion:reconcileEvent.version};
    check(await api(a,reconcilePath+'/review',fReview),403);check(await api(outsider,reconcilePath+'/review',fReview),403);
    const blockedQueue=check(await api(owner,reconcilePath+'/review',fReview),200);
    assert.equal(blockedQueue.availableSeats,1);assert.deepEqual(blockedQueue.partySizes,[]);
    check(await api(owner,base+'/volunteer-self/link',{action:'revoke',userId:b.id,volunteerId:rosterB.id}),200);
    const reviewCommand={...fReview,digest:blockedQueue.digest,requestId:randomUUID(),confirmed:true};
    check(await api(owner,reconcilePath+'/confirm',reviewCommand),409);
    const currentQueue=check(await api(owner,reconcilePath+'/review',fReview),200);
    assert.deepEqual(currentQueue.partySizes,[1]);assert.equal(currentQueue.promotedSeats,1);
    assert.doesNotMatch(JSON.stringify(currentQueue),new RegExp([a.id,b.id,c.id].join('|')));
    const fifoCommand={...reviewCommand,digest:currentQueue.digest};
    check(await api(a,reconcilePath+'/confirm',fifoCommand),403);
    const fifoRaces=await Promise.all([api(owner,reconcilePath+'/confirm',fifoCommand),api(owner,reconcilePath+'/confirm',fifoCommand)]);
    const fifoReceipt=check(fifoRaces[0],200);assert.deepEqual(check(fifoRaces[1],200),fifoReceipt);
    assert.equal(fifoReceipt.promotedParties,1);assert.equal(fifoReceipt.promotedSeats,1);
    check(await api(owner,reconcilePath+'/confirm',{...fifoCommand,requestId:randomUUID()}),409);
    const finalFifo=check(await api(owner,self+'/'+reconcileEvent.id+'/coordinator'),200);
    assert.equal(finalFifo.eventVersion,reconcileEvent.version);
    assert.equal(finalFifo.registrations.find((r:any)=>r.userId===a.id).status,'confirmed');
    assert.equal(finalFifo.registrations.find((r:any)=>r.userId===b.id).status,'waitlisted');
    assert.equal(finalFifo.registrations.find((r:any)=>r.userId===c.id).status,'confirmed');
    check(await api(owner,base+'/volunteer-self/link',{action:'revoke',userId:a.id,volunteerId:rosterA.id}),200);
    const staleCount=check(await api(owner,countPath),200);
    assert.equal(staleCount.observedOccupied,0);assert.equal(staleCount.unobserved,1);assert.equal(staleCount.eligible.length,0);
    assert.ok(staleCount.history.every((r:any)=>r.historical));
    check(await api(owner,countPath,{...count,requestId:randomUUID()}),409);
    const generic=check(await list(),200).records;assert(!generic.some((r:any)=>r.id===receipt.receiptId));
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
