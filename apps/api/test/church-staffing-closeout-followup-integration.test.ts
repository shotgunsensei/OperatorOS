import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db, databasePool } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact sealed staffing gap creates one native private follow-up that its adult staff owner can finish',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-adult-attendance-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  let delayInstalled=false;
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
    // Delay only this synthetic tenant's new staffing receipts at transaction commit.
    assert.match(tenant,/^[0-9a-f-]{36}$/i);
    await databasePool.query(`
      CREATE FUNCTION church_staffing_receipt_test_commit_delay() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END; $$;
      CREATE CONSTRAINT TRIGGER church_staffing_receipt_test_commit_delay
        AFTER INSERT ON module_workflow_items DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW WHEN (NEW.tenant_id = '${tenant}' AND NEW.item_type IN
          ('industry_v1:church_service_staffing_closeout','industry_v1:church_service_followup'))
        EXECUTE FUNCTION church_staffing_receipt_test_commit_delay();
    `);
    delayInstalled=true;
    const committedAtSend:Record<string,boolean>={};
    app.addHook('onSend',async(request,reply,payload)=>{
      if(request.method!=='POST'||reply.statusCode!==201||!request.url.startsWith(base+'/staffing-closeout/'))return;
      const isSeal=request.url.endsWith('/seal'), result=JSON.parse(String(payload));
      const receiptId=isSeal?result.receipt.id:result.followup.id;
      const {rowCount}=await databasePool.query(
        'SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND item_type=$3',
        [tenant,receiptId,'industry_v1:'+(isSeal?'church_service_staffing_closeout':'church_service_followup')]);
      committedAtSend[isSeal?'seal':'followup']=rowCount===1;
    });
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
    const date='2027-12-05';
    const service=check(await post('service','Sunday closeout',{date,time:'09:00',location:'Fixture Hall',handoff:'Private operations detail'}),201);
    const claim=async(role:string,name:string,confirmed=true)=>{
      const person=check(await post('volunteer',name,{team:'AV',roleNotes:'No roster detail in closeout'}),201);
      const slot=check(await post('coverage',role,{serviceId:service.id,assignment:'',handoff:'Private assignment note',volunteerId:''}),201);
      const assigned=check(await patch(slot,'assigned',owner,{assignment:name,volunteerId:person.id}),200);
      return {person,slot:confirmed?check(await patch(assigned,'confirmed'),200):assigned};
    };
    const first=await claim('Sound desk','Synthetic named operator');
    const sameLabel=check(await post('volunteer',first.person.title,{team:'AV',roleNotes:'Separate synthetic person'}),201);
    const missing=await claim('Stage manager','Synthetic missing volunteer');
    const notConfirmed=await claim('Lighting','Synthetic offered worker',false);
    const stale=await claim('Projection','Synthetic prior worker');
    const empty=check(await post('coverage','Open setup',{serviceId:service.id,assignment:'',handoff:'',volunteerId:''}),201);
    const arrival=({slot,person}:typeof first)=>post('volunteer_attendance',slot.title,{serviceId:service.id,serviceDate:date,
      serviceVersion:String(service.version),coverageId:slot.id,coverageVersion:String(slot.version),volunteerId:person.id});
    const observed=check(await arrival(first),201);
    const earlier=check(await arrival(stale),201);
    // A real arrival cannot be undone by routine release. An observed inability
    // permits the coordinator's reviewed replacement without rewriting the prior receipt.
    assert.match(check(await patch(stale.slot,'open',owner,{assignment:'',volunteerId:''}),409).error,/verified arrival/i);
    const replacement=check(await post('volunteer','Synthetic emergency backup',{team:'AV',roleNotes:''}),201);
    const inability=check(await post('church_no_show_case','Private staffed no-show review',{
      serviceId:service.id,serviceVersion:String(service.version),coverageId:stale.slot.id,coverageVersion:String(stale.slot.version),
      absentVolunteerId:stale.person.id,reason:'unable-to-serve',backupVolunteerId:'',
    }),201);
    const reviewedBackup=check(await patch(inability,'reported',owner,{backupVolunteerId:replacement.id}),200);
    assert.equal(check(await patch(reviewedBackup,'backup-assigned'),200).status,'backup-assigned');
    const replacementRecords=check(await list(),200).records as typeof earlier[];
    const replaced= replacementRecords.find(row=>row.id===stale.slot.id);
    assert.equal(replaced?.status,'assigned');
    assert.equal(replaced?.data.volunteerId,replacement.id);
    assert.equal(replaced?.version,stale.slot.version+1);
    assert.deepEqual(replacementRecords.find(row=>row.id===earlier.id),earlier);
    assert.ok(!replacementRecords.some(row=>row.kind==='volunteer_attendance'&&row.data.volunteerId===replacement.id));
    const route=base+'/staffing-closeout/'+service.id;
    const read=(record=service,user=owner)=>app.inject({method:'GET',url:route+'?serviceVersion='+record.version,headers:headers(user)});
    check(await read(),409);
    const completed=check(await patch(service,'completed'),200);
    const reviewed=await read(completed);
    assert.equal(reviewed.headers['cache-control'],'private, no-store');
    const prepared=check(reviewed,200).review;
    const byRole=Object.fromEntries(prepared.summary.rows.map((row:{roleId:string;state:string})=>[row.roleId,row.state]));
    assert.deepEqual(byRole,{[first.slot.id]:'matched-arrival',[missing.slot.id]:'no-arrival-record',[notConfirmed.slot.id]:'not-confirmed',
      [stale.slot.id]:'unmatched-arrival',[empty.id]:'open'});
    assert.equal(prepared.summary.rows.find((row:{roleId:string})=>row.roleId===first.slot.id).arrivalId,observed.id);
    assert.equal(prepared.summary.rows.find((row:{roleId:string})=>row.roleId===stale.slot.id).arrivalId,null);
    assert.doesNotMatch(reviewed.body,/Synthetic named operator|Private operations detail|Private assignment note|No roster detail/);
    assert.ok(!reviewed.body.includes(first.person.id));
    check(await read(completed,staff),404);
    check(await read(completed,outsider),404);
    check(await read({...completed,version:completed.version+1}),409);
    const commit=(digest=prepared.digest,confirmed=true)=>app.inject({method:'POST',url:route+'/seal',headers:headers(owner),
      payload:{serviceVersion:completed.version,digest,confirmed}});
    const prior=check(await list(),200).records;
    check(await commit('0'.repeat(64)),409);
    check(await commit(prepared.digest,false),400);
    const outcomes=await Promise.all([commit(),commit()]);
    assert.deepEqual(outcomes.map(row=>row.statusCode).sort(),[200,201]);
    const sealed=outcomes.find(row=>row.statusCode===201)!.json().receipt;
    assert.deepEqual(sealed,check(await read(completed),200).receipt);
    assert.deepEqual(sealed.summary,prepared.summary);
    assert.deepEqual(check(await list(),200).records,prior);
    assert.ok(prior.some((row:{id:string})=>row.id===earlier.id));
    const link=(action:'link'|'revoke')=>app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),
      payload:{action,userId:staff.id,volunteerId:first.person.id}});
    check(await link('link'),200);
    const basis={closeoutId:sealed.id,closeoutDigest:sealed.digest,roleId:missing.slot.id,roleVersion:missing.slot.version};
    const ownerOptions=(source=basis,user=owner)=>app.inject({method:'GET',url:route+'/follow-up-owners?'+
      new URLSearchParams({...source,roleVersion:String(source.roleVersion)}),headers:headers(user)});
    const duplicateLink=(action:'link'|'revoke')=>app.inject({method:'POST',url:base+'/volunteer-self/link',headers:headers(owner),
      payload:{action,userId:owner.id,volunteerId:sameLabel.id}});
    check(await duplicateLink('link'),200);
    assert.deepEqual(check(await ownerOptions(),200).candidates,[]);
    check(await duplicateLink('revoke'),200);
    const optionResponse=await ownerOptions();
    assert.equal(optionResponse.headers['cache-control'],'private, no-store');
    const options=check(optionResponse,200);
    assert.deepEqual(Object.keys(options).sort(),[...Object.keys(basis),'candidates'].sort());
    assert.equal(options.candidates.length,1);
    const [candidate]=options.candidates;
    assert.deepEqual(candidate,{linkId:candidate.linkId,linkVersion:1,rosterVersion:first.person.version,
      name:first.person.title,team:'AV'});
    assert.ok(!optionResponse.body.includes(staff.email));
    assert.ok(!optionResponse.body.includes(staff.id));
    assert.doesNotMatch(optionResponse.body,/No roster detail in closeout/);
    check(await ownerOptions(basis,staff),404);
    check(await ownerOptions(basis,outsider),404);
    check(await ownerOptions({...basis,roleVersion:basis.roleVersion+1}),409);
    check(await ownerOptions({...basis,roleId:first.slot.id,roleVersion:first.slot.version}),409);
    const command={...basis,ownerChoice:{linkId:candidate.linkId,linkVersion:candidate.linkVersion,rosterVersion:candidate.rosterVersion},
      due:'2027-12-06',adultStaffVerified:true,confirmed:true};
    const follow=(payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:route+'/follow-up',headers:headers(user),payload});
    check(await follow(command,staff),404);
    check(await follow(command,outsider),404);
    check(await follow({...command,roleId:first.slot.id,roleVersion:first.slot.version}),409);
    check(await follow({...command,closeoutDigest:'0'.repeat(64)}),409);
    check(await follow({...command,roleVersion:command.roleVersion+1}),409);
    check(await follow({...command,ownerChoice:undefined,ownerUserId:outsider.id}),404);
    check(await follow({...command,ownerUserId:staff.id}),400);
    check(await follow({...command,ownerChoice:{...command.ownerChoice,rosterVersion:candidate.rosterVersion+1}}),409);
    check(await follow({...command,ownerChoice:{...command.ownerChoice,linkVersion:candidate.linkVersion+1}}),409);
    check(await follow({...command,due:'2027-12-04'}),409);
    check(await follow({...command,adultStaffVerified:false}),400);
    const attempts=await Promise.all([follow(command),follow(command)]);
    assert.deepEqual(attempts.map(row=>row.statusCode).sort(),[200,201]);
    const linked=attempts[0].json().followup;
    assert.deepEqual(attempts[1].json().followup,linked);
    assert.equal(linked.ownerUserId,staff.id);
    assert.deepEqual(linked.ownerChoice,command.ownerChoice);
    check(await link('revoke'),200);
    check(await follow({...command,roleId:empty.id,roleVersion:empty.version}),409);
    const afterRevocation=check(await ownerOptions({...basis,roleId:empty.id,roleVersion:empty.version}),200);
    assert.deepEqual(afterRevocation.candidates,[]);
    check(await follow({...command,due:'2027-12-07'}),409);
    const tasks=base+'/service-followups';
    const native=(path:string,user=staff,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',
      url:tasks+path,headers:headers(user),...(payload?{payload}:{})});
    const assigned=check(await native(''),200).tasks;
    assert.equal(assigned.length,1);
    assert.equal(assigned[0].id,linked.id);
    assert.match(assigned[0].task,/does not establish that anyone failed to attend/);
    assert.deepEqual(check(await native('',owner),200).tasks,[]);
    assert.deepEqual(check(await native('',outsider),200).tasks,[]);
    const archive=check(await native('/'+linked.id+'/archive'),200).archive;
    assert.equal(archive.id,sealed.summary.archiveId);
    const queue=check(await native('/manager/queue',owner),200).tasks;
    assert.equal(queue.find((row:{id:string})=>row.id===linked.id).source.archiveId,archive.id);
    check(await native('/'+linked.id+'/action',owner,{action:'acknowledge',expectedVersion:1}),404);
    const ack=check(await native('/'+linked.id+'/action',staff,{action:'acknowledge',expectedVersion:1}),200).task;
    assert.equal(ack.status,'acknowledged');
    const done=check(await native('/'+linked.id+'/action',staff,{action:'complete',expectedVersion:2}),200).task;
    assert.equal(done.status,'completed');
    const fresh=check(await read(completed),200);
    assert.deepEqual(fresh.receipt,sealed);
    assert.equal(fresh.followups[0].status,'completed');
    const final=check(await list(),200).records as Array<{id:string;data:Record<string,unknown>}>;
    assert.deepEqual(final.filter(row=>row.id!==linked.id),prior);
    assert.deepEqual(committedAtSend,{seal:true,followup:true});
    assert.equal(final.find(row=>row.id===linked.id)?.data.staffingArchiveId,archive.id);

  } finally {
    await app.close();
    if(delayInstalled)await databasePool.query(`
      DROP TRIGGER church_staffing_receipt_test_commit_delay ON module_workflow_items;
      DROP FUNCTION church_staffing_receipt_test_commit_delay();
    `);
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
