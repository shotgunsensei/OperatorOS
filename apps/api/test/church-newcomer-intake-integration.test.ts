import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Newcomer consent and exact reference intake isolate an internal owner and keep opt-out irreversible',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-newcomer-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),assignee=await actor(),other=await actor(),outsider=await actor(),inactive=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([assignee,other,inactive].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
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
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/newcomer-followups';
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    await db.update(users).set({status:'suspended'}).where(eq(users.id,inactive.id));
    const lookup=(user:Actor,email:string)=>api(user,'/owner-lookup',{email});
    const exact=await lookup(owner,' '+assignee.email.toUpperCase()+' ');
    const picked=check(exact,200);
    assert.equal(exact.headers['cache-control'],'no-store');
    assert.deepEqual(picked,{id:assignee.id,name:assignee.name});
    assert.ok(!exact.body.includes(assignee.email));
    check(await lookup(owner,'not-an-email'),400);
    check(await lookup(owner,inactive.email),404);
    check(await lookup(owner,outsider.email),404);
    check(await lookup(assignee,other.email),403);
    const details={reference:'VC-A1B2C3',alias:'Synthetic',visitDate:'2027-12-05',ownerUserId:assignee.id,due:'2027-12-06',contact:'not-recorded'};
    const intake=(data:Record<string,unknown>=details,user=owner)=>post('church_newcomer_intake','Newcomer internal intake',data,user);
    check(await intake(details,assignee),403);
    check(await intake({...details,ownerUserId:outsider.id}),404);
    check(await intake({...details,ownerUserId:inactive.id}),404);
    check(await intake({...details,contact:'allowed'}),400);
    check(await intake({...details,phone:'not accepted'}),400);
    const race=await Promise.all([intake(),intake({...details,reference:' vc-a1b2c3 '})]);
    assert.deepEqual(race.map(result=>result.statusCode).sort(),[201,409]);
    const stored=race.find(result=>result.statusCode===201)!.json();
    const second=check(await intake({...details,reference:'VC-D4E5F6',ownerUserId:other.id}),201);
    check(await list(assignee),403);
    assert.deepEqual(check(await api(assignee),200).tasks.map((r:{id:string})=>r.id),[stored.id]);
    assert.deepEqual(check(await api(other),200).tasks.map((r:{id:string})=>r.id),[second.id]);
    assert.equal(check(await api(assignee),200).tasks[0].alias,'Synthetic');
    const no=check(await patch(stored,'assigned',owner,{contact:'opted-out'}),200);
    assert.equal(check(await api(assignee),200).tasks[0].alias,null);
    check(await patch(no,'assigned',owner,{contact:'not-recorded'}),409);
    check(await api(other,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),404);
    check(await api(outsider,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),404);
    check(await api(assignee,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:stored.version}),409);
    check(await api(assignee,'/'+stored.id+'/action',{action:'complete',expectedVersion:no.version}),409);
    const ack=check(await api(assignee,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),200).task;
    const complete=check(await api(assignee,'/'+stored.id+'/action',{action:'complete',expectedVersion:ack.version}),200).task;
    assert.equal(complete.status,'completed');
    assert.equal(complete.contact,'opted-out');
    assert.equal(complete.alias,null);
    assert.ok(complete.acknowledgedAt);
    assert.ok(complete.completedAt);
    const anonymous=check(await intake({...details,reference:'VC-G7H8J9',alias:'',contact:'opted-out',visitDate:new Date(Date.now()-2*86400000).toISOString().slice(0,10),due:new Date(Date.now()+86400000).toISOString().slice(0,10)}),201);
    const route='/'+anonymous.id+'/reassign';
    const transfer={expectedVersion:anonymous.version,expectedOwnerUserId:assignee.id,nextOwnerUserId:other.id,
      requestId:randomUUID(),reason:'owner-unavailable',confirmed:true};
    check(await api(assignee,route,transfer),403);
    check(await api(owner,route,{...transfer,expectedOwnerUserId:other.id}),409);
    check(await api(owner,route,{...transfer,nextOwnerUserId:assignee.id}),409);
    check(await api(owner,route,{...transfer,nextOwnerUserId:inactive.id}),404);
    check(await api(owner,route,{...transfer,nextOwnerUserId:outsider.id}),404);
    check(await api(owner,'/'+second.id+'/reassign',{...transfer,expectedVersion:second.version,expectedOwnerUserId:other.id,
      nextOwnerUserId:assignee.id}),409);
    check(await api(owner,'/'+stored.id+'/reassign',{...transfer,expectedVersion:complete.version}),409);
    const commands=[transfer,{...transfer,requestId:randomUUID()}];
    const attempts=await Promise.all(commands.map(command=>api(owner,route,command)));
    assert.deepEqual(attempts.map(result=>result.statusCode).sort(),[201,409]);
    const index=attempts.findIndex(result=>result.statusCode===201);
    const moved=check(attempts[index],201).receipt;
    assert.deepEqual(check(await api(owner,route,commands[index]),200).receipt,moved);
    assert.equal(check(await api(assignee),200).tasks.some((r:{id:string})=>r.id===anonymous.id),false);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'acknowledge',expectedVersion:moved.resultVersion}),404);
    const nowOwned=check(await api(other),200).tasks.find((r:{id:string})=>r.id===anonymous.id);
    assert.equal(nowOwned.status,'assigned');
    assert.equal(nowOwned.reference,anonymous.data.reference);
    assert.equal(nowOwned.due,anonymous.data.due);
    assert.equal(nowOwned.contact,'opted-out');
    assert.equal(nowOwned.alias,null);
    assert.equal(nowOwned.acknowledgedAt,null);
    check(await api(other,'/'+anonymous.id+'/action',{action:'acknowledge',expectedVersion:moved.resultVersion}),200);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===moved.id),false);
    // An acknowledged alias-free task can be transferred only through the new
    // coordinator review; previous acknowledgement is immutable history.
    const workload=check(await api(owner,'/coordinator/workload'),200);
    assert.ok(workload.tasks.some((r:any)=>r.id===anonymous.id&&r.handoffEligible&&r.ownerId===other.id));
    assert.ok(!JSON.stringify(workload).includes('Synthetic'));
    assert.ok(!JSON.stringify(workload).includes(assignee.email));
    check(await api(assignee,'/coordinator/workload'),403);
    check(await api(outsider,'/coordinator/workload'),403);
    const before=check(await api(other),200).tasks.find((r:any)=>r.id===anonymous.id);
    const handoff='/coordinator/'+anonymous.id+'/acknowledged-handoff';
    const handoffCommand={expectedVersion:before.version,expectedOwnerUserId:other.id,nextOwnerUserId:assignee.id,
      requestId:randomUUID(),reason:'owner-unavailable',confirmed:true};
    check(await api(other,handoff,handoffCommand),403);
    check(await api(owner,handoff,{...handoffCommand,expectedVersion:before.version-1}),409);
    check(await api(owner,handoff,{...handoffCommand,nextOwnerUserId:outsider.id}),404);
    check(await api(owner,'/coordinator/'+stored.id+'/acknowledged-handoff',{...handoffCommand,expectedVersion:complete.version,expectedOwnerUserId:assignee.id,nextOwnerUserId:other.id}),409);
    const handoffRace=await Promise.all([api(owner,handoff,handoffCommand),api(owner,handoff,{...handoffCommand,requestId:randomUUID()})]);
    assert.deepEqual(handoffRace.map(r=>r.statusCode).sort(),[201,409]);
    const handoffIndex=handoffRace.findIndex(r=>r.statusCode===201);
    const savedHandoff=check(handoffRace[handoffIndex],201).receipt;
    assert.equal(savedHandoff.previousAcknowledgedAt,before.acknowledgedAt);
    assert.equal(savedHandoff.due,before.due);
    assert.equal(savedHandoff.contact,'opted-out');
    assert.equal(savedHandoff.resultVersion,before.version+1);
    assert.deepEqual(check(await api(owner,handoff+'?requestId='+savedHandoff.requestId),200).receipt,savedHandoff);
    check(await api(other,handoff+'?requestId='+savedHandoff.requestId),403);
    check(await api(other,'/'+anonymous.id+'/action',{action:'complete',expectedVersion:before.version}),404);
    const reopened=check(await api(assignee),200).tasks.find((r:any)=>r.id===anonymous.id);
    assert.equal(reopened.status,'assigned');assert.equal(reopened.acknowledgedAt,null);
    assert.equal(reopened.contact,'opted-out');assert.equal(reopened.reference,anonymous.data.reference);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'complete',expectedVersion:reopened.version}),409);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'acknowledge',expectedVersion:reopened.version}),200);
    assert.deepEqual(check(await api(owner,handoff+'?requestId='+savedHandoff.requestId),200).receipt,savedHandoff);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===savedHandoff.id),false);
    const priorDue=check(await api(assignee),200).tasks.find((r:any)=>r.id===anonymous.id);
    const duePath='/coordinator/'+anonymous.id+'/due-date',due=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
    const revise={expectedVersion:priorDue.version,expectedOwnerUserId:assignee.id,expectedDue:priorDue.due,due,
      requestId:randomUUID(),reason:'staffing-capacity',confirmed:true};
    check(await api(assignee,duePath,revise),403);
    check(await api(outsider,duePath,revise),403);
    check(await api(owner,duePath,{...revise,expectedVersion:priorDue.version-1}),409);
    check(await api(owner,duePath,{...revise,due:'2000-01-01'}),409);
    const dueReceipt=check(await api(owner,duePath,revise),201).receipt;
    assert.equal(dueReceipt.previousDue,priorDue.due);assert.equal(dueReceipt.due,due);
    assert.deepEqual(check(await api(owner,duePath+'?requestId='+revise.requestId),200).receipt,dueReceipt);
    assert.deepEqual(check(await api(owner,duePath,revise),200).receipt,dueReceipt);
    check(await api(owner,duePath,{...revise,reason:'planning-correction'}),409);
    check(await api(assignee,duePath+'?requestId='+revise.requestId),403);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===dueReceipt.id),false);
    const assigned=check(await api(assignee),200).tasks.find((r:any)=>r.id===anonymous.id);
    assert.equal(assigned.due,due);assert.equal(assigned.version,priorDue.version+1);
    assert.equal(assigned.acknowledgedAt,priorDue.acknowledgedAt);assert.equal(assigned.contact,priorDue.contact);
    assert.equal(assigned.reference,priorDue.reference);assert.equal(assigned.status,priorDue.status);
    const blockPath='/'+anonymous.id+'/blocker',resolvePath='/coordinator/'+anonymous.id+'/resolve-blocker';
    const block={expectedVersion:assigned.version,requestId:randomUUID(),reason:'internal-material-unavailable',confirmed:true};
    check(await api(other,blockPath,block),404);
    const blocked=check(await api(assignee,blockPath,block),200);
    assert.equal(blocked.task.blocker.state,'open');assert.equal(blocked.task.contact,'opted-out');
    assert.deepEqual(check(await api(assignee,blockPath,block),200).receipt,blocked.receipt);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'complete',expectedVersion:blocked.task.version}),409);
    const queued=check(await api(owner,'/coordinator/workload'),200).tasks.find((r:any)=>r.id===anonymous.id);
    assert.equal(queued.blocker.state,'open');assert.equal(queued.handoffEligible,false);
    const resolution={expectedVersion:blocked.task.version,requestId:randomUUID(),blockerId:blocked.receipt.id,ownerId:assignee.id,
      reason:'internal-material-ready',confirmed:true};
    check(await api(assignee,resolvePath,resolution),403);
    check(await api(owner,resolvePath,{...resolution,reason:'staff-coordination-complete'}),409);
    const cleared=check(await api(owner,resolvePath,resolution),200).receipt;
    assert.deepEqual(check(await api(owner,resolvePath,resolution),200).receipt,cleared);
    const currentWork=check(await api(assignee),200).tasks.find((r:any)=>r.id===anonymous.id);
    assert.equal(currentWork.blocker.state,'resolved');assert.equal(currentWork.blocker.resolutionId,cleared.id);
    assert.equal(currentWork.contact,'opted-out');assert.equal(currentWork.acknowledgedAt,assigned.acknowledgedAt);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'complete',expectedVersion:currentWork.version}),200);

    // Exact assigned staff records suppression without access to any other
    // intake, advancing task status, destroying history, or authorizing contact.
    const protectedRow=check(await intake({...details,reference:'VC-OPT123',alias:'Original alias'}),201);
    const endpoint='/'+protectedRow.id+'/opt-out',coordinator='/coordinator'+endpoint;
    const command={requestId:randomUUID(),expectedVersion:protectedRow.version,explicitRequestConfirmed:true};
    check(await api(other,endpoint,command),404);check(await api(outsider,endpoint,command),404);
    check(await api(assignee,coordinator,command),403);
    check(await api(assignee,endpoint,{...command,explicitRequestConfirmed:false}),400);
    check(await api(assignee,endpoint,{...command,privateNarrative:'not permitted'}),400);
    check(await api(assignee,endpoint,{...command,expectedVersion:protectedRow.version+1}),409);
    const optoutRace=await Promise.all([api(assignee,endpoint,command),api(assignee,endpoint,{...command,requestId:randomUUID()})]);
    assert.deepEqual(optoutRace.map(r=>r.statusCode).sort(),[201,409]);
    const recorded=optoutRace.find(r=>r.statusCode===201)!.json();
    const receipt=recorded.receipt,win={...command,requestId:receipt.requestId};
    assert.equal(recorded.task.status,protectedRow.status);assert.equal(recorded.task.due,details.due);
    assert.equal(recorded.task.contact,'opted-out');assert.equal(recorded.task.alias,null);
    assert.equal(receipt.actorRole,'assigned-owner');assert.equal(receipt.resultVersion,protectedRow.version+1);
    assert.deepEqual(check(await api(assignee,endpoint+'?requestId='+receipt.requestId),200),recorded);
    assert.deepEqual(check(await api(assignee,endpoint),200),recorded);
    assert.deepEqual(check(await api(assignee,endpoint,win),200),recorded);
    check(await api(assignee,endpoint,{...win,expectedVersion:protectedRow.version+1}),409);
    check(await api(other,endpoint+'?requestId='+receipt.requestId),404);
    check(await api(outsider,endpoint),404);
    const reviewed=check(await api(owner,coordinator),200);assert.deepEqual(reviewed.receipt,receipt);assert.equal(Object.hasOwn(reviewed,'task'),false);
    assert.equal(JSON.stringify(reviewed).includes('Original alias'),false);
    const ownerRead=await api(assignee,endpoint);
    check(ownerRead,200);
    assert.equal(ownerRead.body.includes('Original alias'),false);
    const [retained]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,protectedRow.id));
    assert.deepEqual(retained.data,{...protectedRow.data,contact:'opted-out'});
    assert.equal(retained.status,protectedRow.status);
    const privateRecords=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.itemType,'industry_v1:church_newcomer_optout_receipt')));
    assert.equal(privateRecords.length,1);assert.equal(privateRecords[0].createdByUserId,assignee.id);
    assert.equal(JSON.stringify(privateRecords).includes('Original alias'),false);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===receipt.id),false);
    check(await patch({id:protectedRow.id,version:receipt.resultVersion},'assigned',owner,{contact:'not-recorded'}),409);
    await db.update(users).set({status:'suspended'}).where(eq(users.id,assignee.id));
    check(await api(assignee,endpoint),403);
    await db.update(users).set({status:'active'}).where(eq(users.id,assignee.id));
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,assignee.id)));
    check(await api(assignee,endpoint),404);
    check(await api(assignee,endpoint,win),404);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:assignee.id,role:'member'});
    const reassignable=check(await intake({...details,reference:'VC-OPT456',alias:''}),201);
    const reassignRoute='/'+reassignable.id+'/reassign';
    const ownedByOther=check(await api(owner,reassignRoute,{expectedVersion:reassignable.version,expectedOwnerUserId:assignee.id,nextOwnerUserId:other.id,requestId:randomUUID(),reason:'staffing-change',confirmed:true}),201).receipt;
    const movedEndpoint='/'+reassignable.id+'/opt-out';
    check(await api(assignee,movedEndpoint,{requestId:randomUUID(),expectedVersion:ownedByOther.resultVersion,explicitRequestConfirmed:true}),404);
    const managerCommand={requestId:randomUUID(),expectedVersion:ownedByOther.resultVersion,explicitRequestConfirmed:true};
    const managerResult=check(await api(owner,'/coordinator'+movedEndpoint,managerCommand),201);
    assert.equal(managerResult.receipt.actorRole,'coordinator');
    assert.deepEqual(check(await api(owner,'/coordinator'+movedEndpoint+'?requestId='+managerCommand.requestId),200),managerResult);
    check(await api(other,movedEndpoint),404);assert.equal(check(await api(other),200).tasks.find((r:any)=>r.id===reassignable.id).contact,'opted-out');
    assert.deepEqual(check(await api(owner,'/coordinator'+movedEndpoint,managerCommand),200),managerResult);
    const batchPath='/coordinator/intake-batch';
    const batchPlan={ownerUserId:other.id,visitDate:'2027-12-05',due:'2027-12-06',references:['VC-BAT001','VC-BAT002'],adultReferencesReviewed:true};
    check(await api(assignee,batchPath+'/review',batchPlan),403);
    check(await api(outsider,batchPath+'/review',batchPlan),403);
    check(await api(owner,batchPath+'/review',{...batchPlan,ownerUserId:inactive.id}),404);
    check(await api(owner,batchPath+'/review',{...batchPlan,references:['VC-BAT001','vc-bat001']}),400);
    check(await api(owner,batchPath+'/review',{...batchPlan,alias:'not accepted'}),400);
    check(await api(owner,batchPath+'/review',{...batchPlan,references:['VC-A1B2C3','VC-BAT002']}),409);
    const bulkReview=check(await api(owner,batchPath+'/review',batchPlan),200);
    assert.deepEqual(bulkReview.facts.references,batchPlan.references);assert.doesNotMatch(JSON.stringify(bulkReview),/@|Original alias|Synthetic/);
    const bulkCommand={plan:batchPlan,digest:bulkReview.digest,requestId:randomUUID(),confirmed:true};
    check(await api(owner,batchPath+'/confirm',{...bulkCommand,digest:'0'.repeat(64)}),409);
    const batches=await Promise.all([api(owner,batchPath+'/confirm',bulkCommand),api(owner,batchPath+'/confirm',bulkCommand)]);
    const bulk=check(batches[0],200);assert.deepEqual(check(batches[1],200),bulk);
    assert.equal(bulk.intakes.length,2);assert.equal(new Set(bulk.intakes.map((r:any)=>r.id)).size,2);
    check(await api(owner,batchPath+'/confirm',{...bulkCommand,requestId:randomUUID()}),409);
    const owned=check(await api(other),200).tasks.filter((r:any)=>bulk.intakes.some((i:any)=>i.id===r.id));
    assert.equal(owned.length,2);for(const row of owned){assert.equal(row.status,'assigned');assert.equal(row.alias,'');assert.equal(row.contact,'not-recorded');assert.equal(row.due,batchPlan.due);}
    assert.ok(!check(await api(assignee),200).tasks.some((row:any)=>bulk.intakes.some((r:any)=>r.id===row.id)));
    check(await api(assignee,'/'+bulk.intakes[0].id+'/action',{action:'acknowledge',expectedVersion:1}),404);
    const batchAck=check(await api(other,'/'+bulk.intakes[0].id+'/action',{action:'acknowledge',expectedVersion:1}),200).task;
    assert.equal(batchAck.status,'acknowledged');
    const batchDone=check(await api(other,'/'+bulk.intakes[0].id+'/action',{action:'complete',expectedVersion:batchAck.version}),200).task;
    assert.equal(batchDone.status,'completed');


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
