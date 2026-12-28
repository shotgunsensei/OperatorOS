import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('One exact no-show backup wins after durable review without rewriting prior staffed receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-no-show-backup-disposable-only';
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
    const date='2027-12-05',code='AUDIO-DESK';
    const service=check(await post('service','Synthetic service',{date,time:'09:00',durationMinutes:'45',location:'Hall',handoff:''}),201);
    const absent=check(await post('volunteer','Initial adult',{team:'Audio',roleNotes:''}),201);
    const backup=check(await post('volunteer','Reviewed adult backup',{team:'Audio',roleNotes:''}),201);
    const other=check(await post('volunteer','Other tenant candidate',{team:'Audio',roleNotes:''},outsider),201);
    const qualification=(volunteerId:string,proofRef:string)=>post('volunteer_qualification','Verified operational role qualification',{
      volunteerId,code,from:date,through:date,proofRef,adultAttestation:'verified',
    });
    check(await qualification(absent.id,'QF-NOS001'),201);
    const role=check(await post('coverage','Sound desk',{serviceId:service.id,assignment:'',handoff:'',volunteerId:'',qualificationCode:code}),201);
    const assigned=check(await patch(role,'assigned',staff,{volunteerId:absent.id,assignment:absent.title}),200);
    const confirmed=check(await patch(assigned,'confirmed',staff),200);
    const prior=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    const receipts=prior.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===role.id);
    const reportData={serviceId:service.id,serviceVersion:String(service.version),coverageId:role.id,coverageVersion:String(confirmed.version),
      absentVolunteerId:absent.id,reason:'not-arrived',backupVolunteerId:''};
    const report=(data=reportData,user=owner)=>post('church_no_show_case','Private staffed no-show review',data,user);
    check(await report(reportData,staff),403);
    check(await report(reportData,outsider),404);
    const first=check(await report(),201);
    assert.equal(check(await list(staff),200).records.some((row:{kind:string})=>row.kind==='church_no_show_case'),false);
    check(await report(),409);
    check(await patch(first,'backup-assigned'),409);
    check(await patch(first,'reported',owner,{backupVolunteerId:other.id}),404);
    check(await patch(first,'reported',owner,{backupVolunteerId:backup.id}),409);
    const granted=check(await qualification(backup.id,'QF-NOS002'),201);
    const block=check(await post('volunteer_blackout','Adult unavailable',{volunteerId:backup.id,from:date,through:date}),201);
    check(await patch(first,'reported',owner,{backupVolunteerId:backup.id}),409);
    check(await patch(block,'withdrawn'),200);
    const ready=check(await patch(first,'reported',owner,{backupVolunteerId:backup.id}),200);
    check(await patch(granted,'revoked'),200);
    check(await patch(ready,'backup-assigned'),409);
    check(await qualification(backup.id,'QF-NOS003'),201);
    const changed=check(await patch(service,'planned',owner,{time:'09:15'}),200);
    check(await patch(ready,'backup-assigned'),409);
    const dismissal=check(await patch(ready,'dismissed'),200);
    assert.equal(dismissal.status,'dismissed');
    const final=check(await report({...reportData,serviceVersion:String(changed.version)}),201);
    const exact=check(await patch(final,'reported',owner,{backupVolunteerId:backup.id}),200);
    const decisions=await Promise.all([patch(exact,'backup-assigned'),patch(exact,'backup-assigned')]);
    assert.deepEqual(decisions.map(r=>r.statusCode).sort(),[200,409]);
    const visible=check(await list(),200).records as typeof prior;
    const newRole=visible.find(row=>row.id===role.id);
    assert.equal(newRole?.status,'assigned');
    assert.equal(newRole?.data.volunteerId,backup.id);
    const sources=visible.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===role.id);
    assert.equal(sources.length,receipts.length+1);
    assert.deepEqual(sources.filter(row=>receipts.some(before=>before.id===row.id)),receipts);
    assert.equal(JSON.stringify(sources).includes('not-arrived'),false);
    assert.equal(visible.find(row=>row.id===exact.id)?.data.absentVolunteerId,absent.id);
    // A later real arrival can invalidate a prepared backup without changing coverage.
    const confirmedBackup=check(await patch({id:role.id,version:confirmed.version+1},'confirmed',staff),200);
    const currentReport={...reportData,serviceVersion:String(changed.version),coverageVersion:String(confirmedBackup.version),
      absentVolunteerId:backup.id};
    const pendingAfter=check(await report(currentReport),201);
    const priorReview=check(await patch(pendingAfter,'reported',owner,{backupVolunteerId:absent.id}),200);
    const genericRequest=check(await post('coverage_substitution','Routine replacement request',{
      coverageId:role.id,coverageVersion:String(confirmedBackup.version),replacementVolunteerId:absent.id
    }),201);
    check(await app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),
      payload:{action:'link',userId:staff.id,volunteerId:backup.id}}),200);
    const observed=check(await post('volunteer_attendance','Sound desk',{serviceId:changed.id,serviceDate:date,
      serviceVersion:String(changed.version),coverageId:role.id,coverageVersion:String(confirmedBackup.version),volunteerId:backup.id}),201);
    // Arrival and ordinary staffing changes share the same transaction lock:
    // an observed role cannot silently become vacant or be replaced routinely.
    assert.match(check(await patch(confirmedBackup,'open',owner,{assignment:'',volunteerId:''}),409).error,/verified arrival/i);
    assert.match(check(await patch(confirmedBackup,'assigned',staff,{assignment:absent.title,volunteerId:absent.id}),409).error,/verified arrival/i);
    assert.match(check(await patch(genericRequest,'approved'),409).error,/verified arrival/i);
    assert.match(check(await post('coverage_substitution','Second routine request',{
      coverageId:role.id,coverageVersion:String(confirmedBackup.version),replacementVolunteerId:absent.id
    }),409).error,/verified arrival/i);
    const decline=await app.inject({method:'POST',url:base+'/volunteer-self/respond',headers:headers(staff),payload:{
      coverageId:role.id,coverageVersion:confirmedBackup.version,serviceVersion:changed.version,response:'decline',requestId:randomUUID()}});
    assert.match(check(decline,409).error,/verified arrival/i);
    const staleApproval=check(await patch(priorReview,'backup-assigned'),409);
    assert.match(staleApproval.error,/verified arrival exists for this exact role/i);
    const alternate=check(await post('volunteer','Distinct eligible adult backup',{team:'Audio',roleNotes:''}),201);
    check(await qualification(alternate.id,'QF-NOS004'),201);
    assert.match(check(await patch(priorReview,'reported',owner,{backupVolunteerId:alternate.id}),409).error,/verified arrival/i);
    assert.equal(check(await patch(priorReview,'dismissed'),200).status,'dismissed');
    assert.match(check(await report(currentReport),409).error,/verified arrival/i);
    const stillUnable=check(await report({...currentReport,reason:'unable-to-serve'}),201);
    assert.equal(stillUnable.status,'reported');
    const afterArrival=check(await list(),200).records as typeof prior;
    assert.deepEqual(afterArrival.find(row=>row.id===observed.id),observed);
    assert.equal(afterArrival.find(row=>row.id===role.id)?.data.volunteerId,backup.id);
    assert.equal(afterArrival.find(row=>row.id===role.id)?.status,'confirmed');
    assert.deepEqual(afterArrival.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===role.id)
      .filter(row=>sources.some(before=>before.id===row.id)),sources);
    // The separately attested actual inability lane remains operational.
    const eligible=check(await patch(stillUnable,'reported',owner,{backupVolunteerId:alternate.id}),200);
    const backupDecision=check(await patch(eligible,'backup-assigned'),200);
    assert.equal(backupDecision.status,'backup-assigned');
    const next=(check(await list(),200).records as typeof prior).find(r=>r.id===role.id)!;
    assert.equal(next.status,'assigned');assert.equal(next.data.volunteerId,alternate.id);
    const accepted=check(await patch({id:role.id,version:confirmedBackup.version+1},'confirmed',staff),200);
    const replacementArrival=check(await post('volunteer_attendance','Sound desk',{
      serviceId:changed.id,serviceDate:date,serviceVersion:String(changed.version),coverageId:role.id,
      coverageVersion:String(accepted.version),volunteerId:alternate.id
    }),201);
    const finalRoster=check(await list(),200).records as typeof prior;
    assert.deepEqual(finalRoster.find(row=>row.id===observed.id),observed);
    assert.deepEqual(finalRoster.find(row=>row.id===replacementArrival.id),replacementArrival);
    assert.equal(finalRoster.find(r=>r.id===role.id)?.data.volunteerId,alternate.id);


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
