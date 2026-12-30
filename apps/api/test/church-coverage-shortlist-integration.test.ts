import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact shortlisted Church role checks overnight certification and blackout, then seats one winner awaiting acceptance',async()=>{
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
    const slot=check(await post('coverage','Sound desk',{serviceId,assignment:'',handoff:'',volunteerId:'',qualificationCode:code}),201);
    const roster=(title:string)=>post('volunteer',title,{team:'Audio',roleNotes:'PRIVATE-NOT-IN-REVIEW'});
    const a=check(await roster('Blocked overnight'),201),b=check(await roster('Ready for sound'),201),c=check(await roster('Missing proof'),201);
    const grant=(person:{id:string},proofRef:string)=>post('volunteer_qualification','Verified operational role qualification',{
      volunteerId:person.id,code,from:after(-2),through:after(4),proofRef,adultAttestation:'verified',
    });
    check(await grant(a,'QF-FIRSTBROAD'),201);
    check(await grant(b,'QF-SECONDBROAD'),201);
    const hold=(person:{id:string})=>post('volunteer_blackout','Adult unavailable',{volunteerId:person.id,from:after(1),through:after(1)});
    check(await hold(a),201);
    const selected=(p:{id:string;version:number})=>({candidateId:p.id,candidateVersion:p.version});
    const basis={serviceId,serviceVersion:1,coverageId:slot.id,coverageVersion:slot.version};
    const plan={...basis,candidates:[selected(a),selected(b),selected(c)]};
    const call=(step:string,payload:Record<string,unknown>,user=owner)=>
      app.inject({method:'POST',url:base+'/coverage-shortlist/'+step,headers:headers(user),payload});
    check(await call('suggest',basis,outsider),404);
    check(await call('suggest',basis,staff),404);
    check(await call('suggest',{...basis,serviceVersion:2}),409);
    const noQualification=check(await post('coverage','Ordinary desk',{serviceId,assignment:'',handoff:'',volunteerId:''}),201);
    check(await call('suggest',{...basis,coverageId:noQualification.id,coverageVersion:noQualification.version}),409);
    const suggestionResponse=await call('suggest',basis);
    assert.equal(suggestionResponse.headers['cache-control'],'no-store');
    assert.doesNotMatch(suggestionResponse.body,/PRIVATE-NOT-IN-REVIEW|QF-|Blocked overnight|Missing proof/);
    const suggested=check(suggestionResponse,200);
    assert.deepEqual(suggested.candidates.map((candidate:any)=>candidate.candidateId),[b.id]);
    assert.equal(suggested.candidates[0].eligible,true);assert.equal(suggested.checked,2);assert.equal(suggested.remaining,0);
    assert.equal(check(await list(),200).records.find((row:{id:string})=>row.id===slot.id).status,'open');
    check(await call('review',plan,outsider),404);
    check(await call('review',plan,staff),404);
    check(await call('review',{...plan,candidates:[selected(b),selected(b)]}),400);
    check(await call('review',{...plan,serviceVersion:2}),409);
    const response=await call('review',plan);
    assert.doesNotMatch(response.body,/PRIVATE-NOT-IN-REVIEW|QF-/);
    assert.equal(response.headers['cache-control'],'no-store');
    const {candidates}=check(response,200);
    assert.deepEqual(candidates.map((candidate:{eligible:boolean})=>candidate.eligible),[false,true,false]);
    assert.deepEqual(candidates.map(({candidateId,candidateVersion}:{candidateId:string;candidateVersion:number})=>({candidateId,candidateVersion})),plan.candidates);
    assert.equal(candidates[1].name,b.title);
    assert.equal(check(await list(),200).records.find((row:{id:string})=>row.id===slot.id).status,'open');
    const command={...basis,...selected(b),digest:suggested.candidates[0].digest,verifiedAdult:true,confirmed:true};
    check(await call('assign',command,staff),404);
    check(await call('assign',{...command,verifiedAdult:false}),400);
    check(await call('assign',{...command,...selected(c)}),409);
    const appeared=check(await hold(b),201);
    check(await call('assign',command),409);
    assert.deepEqual(check(await call('suggest',basis),200).candidates,[]);
    assert.equal(check(await list(),200).records.find((row:{id:string})=>row.id===slot.id).status,'open');
    check(await patch(appeared,'withdrawn'),200);
    assert.deepEqual(check(await call('suggest',basis),200).candidates.map((candidate:any)=>candidate.candidateId),[b.id]);
    const replies=await Promise.all([call('assign',command),call('assign',command)]);
    const first=check(replies[0],200);
    assert.deepEqual(check(replies[1],200),first);
    assert.equal(first.state,'recorded-awaiting-volunteer-confirmation');
    check(await call('assign',{...command,...selected(a)}),409);
    const rows=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    assert.equal(rows.find(row=>row.id===slot.id)?.status,'assigned');
    assert.equal(rows.find(row=>row.id===slot.id)?.data.volunteerId,b.id);
    assert.equal(rows.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id).length,1);
    assert.equal(rows.find(row=>row.id===first.receiptId)?.data.source,'reviewed-staffing-shortlist');
    const west=check(await post('church_campus','West campus',{code:'WEST',timeZone:'America/Los_Angeles'}),201);
    const newRole=async(campusId:string,title:string,time:string)=>{
      const ss=check(await post('church_service_series',title,{campusId}),201);
      check(await post('church_series_version',title+' version',{seriesId:ss.id,effectiveFrom:date,weeklyDay:'0',time,durationMinutes:'60',location:'Hall',serviceName:title}),201);
      const pv=check(await schedule('/preview',{seriesId:ss.id,date}),200).review;
      const serviceId=check(await schedule('/materialize',{seriesId:ss.id,date,digest:pv.digest}),200).serviceId;
      const role=check(await post('coverage',title+' desk',{serviceId,assignment:'',handoff:'',volunteerId:'',qualificationCode:code}),201);
      return {serviceId,serviceVersion:1,coverageId:role.id,coverageVersion:role.version};
    };
    const morning=await newRole(campus.id,'East morning','10:00'),western=await newRole(west.id,'West morning','07:00');
    const d=check(await roster('Second verified adult'),201);check(await grant(c,'QF-THIRD1'),201);check(await grant(d,'QF-FOURTH'),201);
    const overlapping={choices:[{...morning,...selected(c)},{...western,...selected(c)}]};
    const blocked=check(await call('batch/review',overlapping),200).review;
    assert(blocked.entries.every((e:any)=>!e.eligible&&/overlapping duties/.test(e.reason)));
    check(await call('batch/assign',{...overlapping,digest:blocked.digest,requestId:randomUUID(),selectedCoverageIds:[morning.coverageId,western.coverageId],verifiedAdult:true,confirmed:true}),409);
    const ready={choices:[{...morning,...selected(c)},{...western,...selected(d)}]};
    check(await call('batch/review',ready,staff),404);check(await call('batch/review',ready,outsider),404);
    const batchResponse=await call('batch/review',ready);assert.doesNotMatch(batchResponse.body,/PRIVATE-NOT-IN-REVIEW|QF-/);
    const batch=check(batchResponse,200).review;assert(batch.entries.every((e:any)=>e.eligible));
    const batchCommand={...ready,requestId:randomUUID(),digest:batch.digest,selectedCoverageIds:[morning.coverageId,western.coverageId],verifiedAdult:true,confirmed:true};
    const denied=check(await post('volunteer_blackout','Adult unavailable now',{volunteerId:c.id,from:date,through:date}),201);check(await call('batch/assign',batchCommand),409);check(await patch(denied,'withdrawn'),200);
    const fresh=check(await call('batch/review',ready),200).review;
    const exact={...batchCommand,digest:fresh.digest};
    const pair=await Promise.all([call('batch/assign',exact),call('batch/assign',exact)]);const receipt=check(pair[0],200).receipt;assert.deepEqual(check(pair[1],200).receipt,receipt);
    assert.equal(receipt.entries.length,2);assert(receipt.entries.every((e:any)=>e.currentStatus==='assigned'));
    check(await call('batch/assign',{...exact,selectedCoverageIds:[morning.coverageId]}),409);
    const latest=check(await list(),200).records;assert.equal(latest.find((r:any)=>r.id===morning.coverageId).data.volunteerId,c.id);assert.equal(latest.find((r:any)=>r.id===western.coverageId).data.volunteerId,d.id);
    assert.equal(latest.filter((r:any)=>r.kind==='coverage_receipt'&&[morning.coverageId,western.coverageId].includes(r.data.coverageId)).length,2);
    const got=check(await app.inject({method:'GET',url:base+'/coverage-shortlist/batch/receipt/'+exact.requestId,headers:headers(owner)}),200);assert.equal(got.receipt.id,receipt.id);
    check(await app.inject({method:'GET',url:base+'/coverage-shortlist/batch/receipt/'+exact.requestId,headers:headers(outsider)}),404);
    const release=(path:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:base+'/future-role-release/'+path,headers:headers(user),payload});
    const adult={volunteerId:d.id,volunteerVersion:d.version};
    check(await release('review',adult,staff),404);
    const review=check(await release('review',adult),200);
    assert.equal(review.entries.length,1);assert.equal(review.entries[0].coverageId,western.coverageId);assert.equal(review.entries[0].eligible,true);
    const releaseCommand={...adult,digest:review.digest,requestId:randomUUID(),selected:[western.coverageId],reason:'adult-unavailable',confirmed:true};
    check(await release('confirm',{...releaseCommand,selected:[morning.coverageId]}),409);
    const reopened=check(await release('confirm',releaseCommand),200);
    assert.deepEqual(check(await release('confirm',releaseCommand),200),reopened);
    assert.equal(reopened.entries.length,1);assert.equal(reopened.entries[0].resultVersion,western.coverageVersion+2);
    const releaseRows=check(await list(),200).records;
    assert.equal(releaseRows.find((r:any)=>r.id===western.coverageId).status,'open');
    assert.equal(releaseRows.find((r:any)=>r.id===western.coverageId).data.volunteerId,'');
    assert.equal(releaseRows.find((r:any)=>r.id===morning.coverageId).data.volunteerId,c.id);
    assert.equal(releaseRows.find((r:any)=>r.id===d.id).status,'active');
    assert.equal(releaseRows.find((r:any)=>r.id===reopened.entries[0].receiptId).data.source,'reviewed-future-role-release');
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
