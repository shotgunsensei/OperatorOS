import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('A signed linked adult writes only own unavailable dates without cancelling existing coverage',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-volunteer-self-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),second=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([staff,second].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/volunteer-self';
    const roster=(name:string)=>post('volunteer',name,{team:'AV',roleNotes:'Not for volunteer portal'});
    const alice=check(await roster('Alice'),201),bob=check(await roster('Bob'),201);
    const service=check(await post('service','Sunday',{date:'2027-12-05',time:'09:00',location:'Sanctuary',handoff:'Private leader notes'}),201);
    const assignment=async(volunteer:{id:string;title:string},title:string)=>{
      const open=check(await post('coverage',title,{serviceId:service.id,volunteerId:'',assignment:'',handoff:'Private crew notes'}),201);
      return check(await app.inject({method:'PATCH',url:base+'/'+open.id,headers:headers(owner),payload:{
        status:'assigned',expectedVersion:open.version,data:{assignment:volunteer.title,volunteerId:volunteer.id},
      }}),200);
    };
    const a=await assignment(alice,'Sound'),b=await assignment(bob,'Lighting');
    const request=(method:'GET'|'POST',user:Actor,path='',payload?:Record<string,unknown>)=>
      app.inject({method,url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const link=(user:Actor,target:Actor,volunteerId:string,action='link')=>
      request('POST',user,'/link',{action,userId:target.id,volunteerId});
    check(await list(staff),403);
    assert.deepEqual(check(await request('GET',staff),200).assignments,[]);
    check(await link(staff,staff,alice.id),403);
    check(await link(owner,outsider,alice.id),404);
    check(await link(owner,staff,alice.id),200);
    check(await link(owner,staff,bob.id),409);
    check(await link(owner,second,bob.id),200);
    check(await list(staff),403);
    const own=check(await request('GET',staff),200).assignments;
    assert.deepEqual(own,[{coverageId:a.id,coverageVersion:a.version,serviceVersion:service.version,role:'Sound',service:'Sunday',
      date:'2027-12-05',time:'09:00',location:'Sanctuary',status:'assigned'}]);
    assert.equal(check(await request('GET',second),200).assignments[0].coverageId,b.id);
    assert.deepEqual(check(await request('GET',outsider),200).assignments,[]);
    const manage=(status:string,row:{id:string;version:number},data?:Record<string,unknown>)=>app.inject({
      method:'PATCH',url:base+'/'+row.id,headers:headers(owner),payload:{status,expectedVersion:row.version,...(data?{data}:{})}});
    const ownAvailability=(user:Actor,path='',payload?:Record<string,unknown>)=>request(payload?'POST':'GET',user,'/availability'+path,payload);
    check(await ownAvailability(outsider),404);
    check(await ownAvailability(owner),404);
    const dates={from:'2027-12-05',through:'2027-12-05'};
    const managerBlock=check(await post('volunteer_blackout','Coordinator-only', {volunteerId:alice.id,from:'2027-12-12',through:'2027-12-13'}),201);
    const review=check(await ownAvailability(staff,'/review',dates),200);
    assert.deepEqual(review.conflicts.map((role:{title:string})=>role.title),['Sound']);
    check(await ownAvailability(staff,'/review',{...dates,volunteerId:bob.id}),400);
    const coordinator=(user:Actor,path:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/roster-availability'+path,headers:headers(user),payload});
    const managerPlan={volunteerId:bob.id,volunteerVersion:bob.version,dates:['2027-12-05','2027-12-19']};
    check(await coordinator(staff,'/review',managerPlan),403);
    check(await coordinator(outsider,'/review',managerPlan),403);
    const managerReview=check(await coordinator(owner,'/review',managerPlan),200);
    assert.deepEqual(managerReview.conflicts.map((r:any)=>r.id),[b.id]);
    const managerCommand={...managerPlan,digest:managerReview.digest,requestId:crypto.randomUUID(),confirmed:true};
    check(await coordinator(owner,'/confirm',{...managerCommand,digest:'0'.repeat(64)}),409);
    const managerSaved=check(await coordinator(owner,'/confirm',managerCommand),200);
    assert.equal(managerSaved.entries.length,2);
    assert.deepEqual(check(await coordinator(owner,'/confirm',managerCommand),200),managerSaved);
    assert.equal(check(await request('GET',second),200).assignments[0].coverageId,b.id);
    const managerVisible=check(await ownAvailability(second),200).blocks;
    assert.equal(managerVisible.length,2);assert.ok(managerVisible.every((r:any)=>r.canWithdraw===false));
    check(await coordinator(owner,'/review',managerPlan),409);
    const confirmed=check(await manage('confirmed',a),200);
    const planned={...dates,digest:review.digest,confirmed:true,requestId:crypto.randomUUID()};
    check(await ownAvailability(staff,'/block',planned),409);
    const fresh=check(await ownAvailability(staff,'/review',dates),200);
    assert.equal(fresh.conflicts[0].status,'confirmed');
    const choice={...planned,digest:fresh.digest};
    const attempts=await Promise.all([ownAvailability(staff,'/block',choice),ownAvailability(staff,'/block',choice)]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);
    const saved=attempts[0].json().receipt;
    assert.deepEqual(attempts[1].json().receipt,saved);
    const after=check(await request('GET',staff),200).assignments;
    assert.equal(after[0].status,'confirmed');
    assert.equal(after[0].coverageVersion,confirmed.version);
    assert.deepEqual(check(await ownAvailability(second),200).blocks,managerVisible);
    const response=await ownAvailability(staff);
    assert.equal(response.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(response.body,/Alice|Bob|Coordinator-only|Not for volunteer portal/);
    assert.deepEqual(check(response,200).blocks.map((row:{id:string;canWithdraw:boolean})=>[row.id,row.canWithdraw]),[
      [saved.blockId,true],[managerBlock.id,false],
    ]);
    const secondService=check(await post('service','Later role',{date:'2027-12-05',time:'15:00',location:'Hall',handoff:''}),201);
    const newRole=check(await post('coverage','Later sound',{serviceId:secondService.id,volunteerId:'',assignment:'',handoff:''}),201);
    const tryAssign=()=>manage('assigned',newRole,{volunteerId:alice.id,assignment:alice.title});
    check(await tryAssign(),409);
    const withdraw={blockId:saved.blockId,expectedVersion:saved.blockVersion,requestId:crypto.randomUUID(),confirmed:true};
    check(await ownAvailability(second,'/withdraw',withdraw),404);
    check(await ownAvailability(staff,'/withdraw',{...withdraw,blockId:managerBlock.id,expectedVersion:managerBlock.version}),404);
    check(await ownAvailability(staff,'/withdraw',{...withdraw,expectedVersion:saved.blockVersion+1}),409);
    const removed=check(await ownAvailability(staff,'/withdraw',withdraw),200).receipt;
    assert.deepEqual(check(await ownAvailability(staff,'/withdraw',withdraw),200).receipt,removed);
    check(await tryAssign(),200);
    assert.equal(check(await list(),200).records.find((row:{id:string})=>row.id===saved.blockId).status,'withdrawn');
    const repeated={dates:['2027-12-05','2027-12-19']};
    check(await ownAvailability(outsider,'/batch/review',repeated),404);
    check(await ownAvailability(staff,'/batch/review',{dates:['2027-12-05','2027-12-12']}),409);
    const reviewedBatch=check(await ownAvailability(staff,'/batch/review',repeated),200);
    assert.equal(reviewedBatch.conflicts.length,2);
    const batchCmd={...repeated,digest:reviewedBatch.digest,requestId:crypto.randomUUID(),confirmed:true};
    check(await post('volunteer_blackout','Another coordinator date',{volunteerId:alice.id,from:'2027-12-20',through:'2027-12-20'}),201);
    check(await ownAvailability(staff,'/batch/confirm',batchCmd),409);
    const freshBatch=check(await ownAvailability(staff,'/batch/review',repeated),200);
    const exactBatch={...batchCmd,digest:freshBatch.digest};
    const batchRace=await Promise.all([ownAvailability(staff,'/batch/confirm',exactBatch),ownAvailability(staff,'/batch/confirm',exactBatch)]);
    const batch=check(batchRace[0],200).batch;assert.deepEqual(check(batchRace[1],200).batch,batch);
    assert.equal(batch.entries.length,2);assert.deepEqual(check(await ownAvailability(staff,'/batch/receipt/'+batchCmd.requestId),200).batch,batch);
    assert.ok(batch.entries.every((e:any)=>check(response,200).blocks.every((r:any)=>r.id!==e.blockId)));
    const blockList=check(await ownAvailability(staff),200).blocks;
    assert.ok(batch.entries.every((e:any)=>blockList.some((b:any)=>b.id===e.blockId&&b.canWithdraw&&b.from===e.date&&b.through===e.date)));
    assert.equal(check(await request('GET',staff),200).assignments.length,2);
    check(await ownAvailability(second,'/batch/receipt/'+batchCmd.requestId),404);
    const release={blockId:batch.entries[0].blockId,expectedVersion:batch.entries[0].blockVersion,requestId:crypto.randomUUID(),confirmed:true};
    check(await ownAvailability(staff,'/withdraw',release),200);
    assert.equal(check(await ownAvailability(staff,'/batch/receipt/'+batchCmd.requestId),200).batch.entries[0].currentStatus,'withdrawn');
    const retainedBlock=batch.entries[1];
    const changeDates={blockId:retainedBlock.blockId,expectedVersion:retainedBlock.blockVersion,from:'2027-12-21',through:'2027-12-22'};
    check(await ownAvailability(second,'/replace/review',changeDates),404);
    check(await ownAvailability(staff,'/replace/review',{...changeDates,blockId:managerBlock.id,expectedVersion:managerBlock.version}),404);
    check(await ownAvailability(staff,'/replace/review',{...changeDates,from:'2027-12-20'}),409);
    const reviewedChange=check(await ownAvailability(staff,'/replace/review',changeDates),200);
    assert.equal(reviewedChange.facts.oldFrom,retainedBlock.date);
    const replacementCmd={...changeDates,digest:reviewedChange.digest,requestId:crypto.randomUUID(),confirmed:true};
    check(await ownAvailability(staff,'/replace/confirm',{...replacementCmd,digest:'0'.repeat(64)}),409);
    const changedRaces=await Promise.all([ownAvailability(staff,'/replace/confirm',replacementCmd),ownAvailability(staff,'/replace/confirm',replacementCmd)]);
    const replaced=check(changedRaces[0],200);assert.deepEqual(check(changedRaces[1],200),replaced);
    assert.notEqual(replaced.blockId,retainedBlock.blockId);assert.equal(replaced.oldVersion,retainedBlock.blockVersion+1);
    check(await ownAvailability(staff,'/replace/confirm',{...replacementCmd,requestId:crypto.randomUUID()}),409);
    const activeAfter=check(await ownAvailability(staff),200).blocks;
    assert.ok(!activeAfter.some((r:any)=>r.id===retainedBlock.blockId));assert.ok(activeAfter.some((r:any)=>r.id===replaced.blockId&&r.canReplace&&r.from===changeDates.from&&r.through===changeDates.through));
    const historic=check(await ownAvailability(staff,'/batch/receipt/'+batchCmd.requestId),200).batch;
    assert.equal(historic.entries[1].currentStatus,'withdrawn');assert.equal(historic.entries[1].date,retainedBlock.date);
    assert.equal(check(await request('GET',staff),200).assignments.length,2);
    const extraDates={from:'2027-12-24',through:'2027-12-24'};
    const extraReview=check(await ownAvailability(staff,'/review',extraDates),200);
    const extra=check(await ownAvailability(staff,'/block',{...extraDates,digest:extraReview.digest,requestId:crypto.randomUUID(),confirmed:true}),201).receipt;
    const withdrawalBatch={requestId:crypto.randomUUID(),confirmed:true,entries:[
      {blockId:replaced.blockId,expectedVersion:replaced.blockVersion,from:replaced.from,through:replaced.through},
      {blockId:extra.blockId,expectedVersion:extra.blockVersion,...extraDates}]};
    check(await ownAvailability(second,'/withdraw-batch',withdrawalBatch),404);
    check(await ownAvailability(staff,'/withdraw-batch',{...withdrawalBatch,entries:[withdrawalBatch.entries[0],{...withdrawalBatch.entries[1],expectedVersion:extra.blockVersion+1}]}),409);
    check(await ownAvailability(staff,'/withdraw-batch',{...withdrawalBatch,entries:[withdrawalBatch.entries[0],{...withdrawalBatch.entries[1],blockId:managerBlock.id,expectedVersion:managerBlock.version}]}),404);
    assert.ok(check(await ownAvailability(staff),200).blocks.some((r:any)=>r.id===replaced.blockId));
    const withdrawals=await Promise.all([ownAvailability(staff,'/withdraw-batch',withdrawalBatch),ownAvailability(staff,'/withdraw-batch',withdrawalBatch)]);
    assert.deepEqual(check(withdrawals[0],200),check(withdrawals[1],200));
    assert.ok(check(withdrawals[0],200).entries.every((r:any)=>r.blockVersion===r.expectedVersion+1&&r.receiptId));
    check(await ownAvailability(staff,'/withdraw-batch',{...withdrawalBatch,entries:[withdrawalBatch.entries[0],{...withdrawalBatch.entries[1],through:'2027-12-25'}]}),409);
    const afterWithdrawal=check(await ownAvailability(staff),200).blocks;
    assert.ok(afterWithdrawal.some((r:any)=>r.id===managerBlock.id));assert.ok(!afterWithdrawal.some((r:any)=>withdrawalBatch.entries.some(e=>e.blockId===r.id)));
    assert.equal(check(await request('GET',staff),200).assignments.length,2);
    check(await link(owner,staff,alice.id,'revoke'),200);
    check(await ownAvailability(staff,'/replace/confirm',replacementCmd),404);
    check(await ownAvailability(staff,'/withdraw-batch',withdrawalBatch),404);

    check(await ownAvailability(staff),404);
    check(await ownAvailability(staff,'/batch/receipt/'+batchCmd.requestId),404);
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
