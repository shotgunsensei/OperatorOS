import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact manager role proof covers the whole service, expires or revokes without rewriting earlier receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-role-qualification-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId:module.id,accessLevel:'user'});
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
    const service=check(await post('service','Sunday overnight',{date:'2027-12-05',time:'23:30',durationMinutes:'90',location:'Hall',handoff:''}),201);
    const volunteer=check(await post('volunteer','Verified adult operator',{team:'Audio',roleNotes:''}),201);
    const foreign=check(await post('volunteer','Other tenant roster',{team:'Audio',roleNotes:''},outsider),201);
    const roleData={serviceId:service.id,assignment:'',handoff:'',volunteerId:'',qualificationCode:code};
    const role=(title:string,user=owner)=>post('coverage',title,roleData,user);
    check(await role('No unauthorized gate change',staff),403);
    const slot=check(await role('Sound desk'),201);
    const ordinary=check(await post('coverage','Casual role',{...roleData,qualificationCode:''}),201);
    check(await patch(ordinary,'open',staff,{qualificationCode:code}),403);
    const assign=(record:{id:string;version:number})=>patch(record,'assigned',staff,{volunteerId:volunteer.id,assignment:volunteer.title});
    check(await assign(slot),409);
    const proof={volunteerId:volunteer.id,code,from:'2027-12-01',through:'2027-12-04',proofRef:'QF-ABC123',adultAttestation:'verified'};
    const grant=(data=proof,user=owner)=>post('volunteer_qualification','Verified operational role qualification',data,user);
    check(await grant(proof,staff),403);
    check(await grant({...proof,volunteerId:foreign.id}),404);
    check(await grant(proof),201);
    check(await assign(slot),409);
    check(await grant({...proof,through:'2027-12-05',proofRef:'QF-DEC005'}),201);
    check(await assign(slot),409);
    const valid={...proof,through:'2027-12-06',proofRef:'QF-DEC006'};
    const completed=check(await grant(valid),201);
    check(await grant(valid),409);
    const assigned=check(await assign(slot),200);
    check(await patch(assigned,'assigned',staff,{qualificationCode:''}),409);
    const confirmed=check(await patch(assigned,'confirmed',staff),200);
    const before=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    const receipts=before.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id);
    assert.ok(receipts.length>0);
    check(await patch(service,'planned',owner,{date:'2027-12-07'}),409);
    check(await patch(completed,'revoked'),200);
    check(await grant(valid),409);
    const another=check(await role('Second sound desk'),201);
    check(await assign(another),409);
    const arrival={serviceId:service.id,serviceDate:'2027-12-05',serviceVersion:String(service.version),coverageId:slot.id,
      coverageVersion:String(confirmed.version),volunteerId:volunteer.id};
    check(await post('volunteer_attendance','Sound desk',arrival,owner),409);
    const after=check(await list(),200).records as typeof before;
    assert.equal(after.find(row=>row.id===slot.id)?.status,'confirmed');
    assert.deepEqual(after.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id),receipts);
    const staffRows=check(await list(staff),200).records as typeof before;
    assert.equal(staffRows.some(row=>row.kind==='volunteer_qualification'),false);
    check(await assign(ordinary),200);
    const newProof={...valid,proofRef:'QF-NEW006'};
    check(await grant(newProof),201);
    check(await post('volunteer_attendance','Sound desk',arrival,owner),201);
    // A real upcoming materialized role becomes uncovered after a distinct later proof is revoked.
    const next=new Date(Date.now()+14*86400000);next.setUTCDate(next.getUTCDate()+((7-next.getUTCDay())%7));const when=(n:number)=>new Date(next.getTime()+n*86400000).toISOString().slice(0,10);
    const renewalAdult=check(await post('volunteer','Renewal roster adult',{team:'Audio',roleNotes:'PRIVATE-RENEWAL-NOTE'}),201);
    const cam=check(await post('church_campus','Renewal campus',{code:'RENEW-CAMP',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Renewal service series',{campusId:cam.id}),201);
    check(await post('church_series_version','Renewal version',{seriesId:series.id,effectiveFrom:when(0),weeklyDay:'0',time:'23:30',durationMinutes:'90',location:'Hall',serviceName:'Renewal overnight'}),201);
    const schedule=(step:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule/'+step,headers:headers(owner),payload});
    const reviewed=check(await schedule('preview',{seriesId:series.id,date:when(0)}),200).review;
    const materialized=check(await schedule('materialize',{seriesId:series.id,date:when(0),digest:reviewed.digest}),200);
    const old=check(await grant({...proof,volunteerId:renewalAdult.id,from:when(-10),through:when(-1),proofRef:'QF-RENEWOLD'}),201);
    const temp=check(await grant({...proof,volunteerId:renewalAdult.id,from:when(-10),through:when(1),proofRef:'QF-RENEWTEMP'}),201);
    const duty=check(await post('coverage','Overnight audio',{serviceId:materialized.serviceId,assignment:'',handoff:'',volunteerId:'',qualificationCode:code}),201);
    const assignedDuty=check(await patch(duty,'assigned',staff,{volunteerId:renewalAdult.id,assignment:renewalAdult.title}),200);check(await patch(temp,'revoked'),200);
    const call=(step:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:base+'/qualification-renewal/'+step,headers:headers(user),payload});
    const queue={days:30,volunteerId:renewalAdult.id};
    check(await call('queue',queue,staff),404);check(await call('review',{priorId:old.id,priorVersion:old.version,volunteerId:renewalAdult.id,volunteerVersion:renewalAdult.version,from:when(0),through:when(60),proofRef:'QF-RENEWNEW'},outsider),404);
    const q=check(await call('queue',queue),200).queue;assert.equal(q.entries.length,1);assert.equal(q.entries[0].priorId,old.id);
    const d={priorId:old.id,priorVersion:old.version,volunteerId:renewalAdult.id,volunteerVersion:renewalAdult.version,from:when(0),through:when(60),proofRef:'QF-RENEWNEW'};
    check(await call('review',{...d,priorId:temp.id}),409);check(await call('review',{...d,through:when(-1)}),409);
    const rr=await call('review',d);assert.doesNotMatch(rr.body,/PRIVATE-RENEWAL-NOTE|QF-RENEWOLD|QF-RENEWTEMP/);
    const renewal=check(rr,200).review;assert.equal(renewal.impacted[0].state,'covered-by-renewal');assert.equal(renewal.impacted[0].through,when(1));assert.equal(renewal.gap,null);
    const cmd={...d,requestId:randomUUID(),digest:renewal.digest,reviewedAdult:true,confirmed:true};check(await call('confirm',{...cmd,through:when(61)}),409);
    const [firstWrite,retryWrite]=await Promise.all([call('confirm',cmd),call('confirm',cmd)]);const receipt=check(firstWrite,200).receipt;assert.deepEqual(check(retryWrite,200).receipt,receipt);
    const current=check(await list(),200).records;assert.equal(current.find((r:any)=>r.id===old.id).status,'verified');assert.equal(current.find((r:any)=>r.id===assignedDuty.id).version,assignedDuty.version);assert.equal(current.find((r:any)=>r.id===receipt.newProofId).data.proofRef,d.proofRef);
    check(await call('confirm',{...cmd,requestId:randomUUID()}),409);assert.equal(check(await call('queue',queue),200).queue.entries.length,0);
    check(await patch(current.find((r:any)=>r.id===receipt.newProofId),'revoked'),200);
    const recovered=check(await app.inject({method:'GET',url:base+'/qualification-renewal/receipt/'+cmd.requestId,headers:headers(owner)}),200).receipt;assert.equal(recovered.currentStatus,'revoked');assert.equal(recovered.id,receipt.id);
    // A reviewed cohort requires separate exact verified references and writes all or none.
    const otherAdult=check(await post('volunteer','Second renewal adult',{team:'Audio',roleNotes:'PRIVATE-SECOND-RENEWAL'}),201);
    const otherProof=check(await grant({...proof,volunteerId:otherAdult.id,from:when(-10),through:when(-1),proofRef:'QF-SECONDOLD'}),201);
    const cohort=[{...d,proofRef:'QF-FIRSTEXT'},{...d,priorId:otherProof.id,priorVersion:otherProof.version,volunteerId:otherAdult.id,volunteerVersion:otherAdult.version,proofRef:'QF-SECONDEXT'}];
    check(await call('batch/review',{drafts:cohort},staff),404);
    check(await call('batch/review',{drafts:[cohort[0],{...cohort[1],proofRef:cohort[0].proofRef}]}),400);
    const batch=check(await call('batch/review',{drafts:cohort}),200);
    assert.doesNotMatch(JSON.stringify(batch),/PRIVATE-SECOND-RENEWAL|PRIVATE-RENEWAL-NOTE/);
    const batchCmd={drafts:cohort,requestId:randomUUID(),batchDigest:batch.batchDigest,choices:batch.reviews.map((r:any)=>({priorId:r.priorId,reviewDigest:r.digest,requestId:randomUUID(),reviewedAdult:true,confirmed:true}))};
    check(await call('batch/confirm',{...batchCmd,choices:batchCmd.choices.slice(0,1)}),400);
    check(await call('batch/confirm',{...batchCmd,choices:batchCmd.choices.map((c:any,i:number)=>i?{...c,reviewDigest:'a'.repeat(64)}:c)}),409);
    const beforeBatch=check(await list(),200).records;
    assert.equal(beforeBatch.filter((r:any)=>cohort.some(d=>r.data.proofRef===d.proofRef)).length,0);
    const pair=await Promise.all([call('batch/confirm',batchCmd),call('batch/confirm',batchCmd)]);
    const good=check(pair[0],200).batch;assert.deepEqual(check(pair[1],200).batch,good);
    assert.equal(good.entries.length,2);
    const afterBatch=check(await list(),200).records;
    assert.equal(afterBatch.filter((r:any)=>cohort.some(d=>r.data.proofRef===d.proofRef)).length,2);
    assert.equal(afterBatch.find((r:any)=>r.id===assignedDuty.id).version,assignedDuty.version);
    assert.deepEqual(check(await app.inject({method:'GET',url:base+'/qualification-renewal/batch/receipt/'+batchCmd.requestId,headers:headers(owner)}),200).batch,good);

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
