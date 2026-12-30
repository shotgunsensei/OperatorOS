import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed manager lead intake requires a fresh duplicate review and creates one receipt and job',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    await app.ready();
    const intake='/job-intake';
    const addJob=(u:Actor,title:string,site:string,ownerName:string)=>
      call(u,'POST','/industry-operations',{kind:'project',title,data:{site,owner:ownerName,targetDate:'2026-12-23'}});
    const request={requestId:randomUUID(),title:'Synthetic remodel lead',site:'123 FICTIONAL   AVENUE',contact:'Avery Test',
      targetDate:'2026-12-23',scopeNote:'Internal estimated scope only'};
    expectStatus(await call(staff,'POST',intake,request),404);
    expectStatus(await call(staff,'GET',intake),404);
    expectStatus(await call(owner,'POST',intake,{...request,targetDate:'2026-02-30'}),400);
    const created=expectStatus(await call(owner,'POST',intake,request),201).lead;
    assert.equal(created.status,'pending');
    assert.equal(expectStatus(await call(owner,'POST',intake,request),200).lead.id,created.id);
    expectStatus(await call(owner,'POST',intake,{...request,title:'Different retry'}),409);
    const leadPath=intake+'/'+created.id;
    expectStatus(await call(other,'GET',leadPath),404);
    expectStatus(await call(staff,'GET',leadPath),404);
    const initially=expectStatus(await call(owner,'GET',leadPath),200);
    assert.deepEqual(initially.matches,[]);
    assert.match(initially.reviewToken,/^[a-f0-9]{64}$/);
    expectStatus(await addJob(other,'Other tenant duplicate','123 fictional avenue','Avery Test'),201);
    assert.equal(expectStatus(await call(owner,'GET',leadPath),200).reviewToken,initially.reviewToken);
    const former=expectStatus(await addJob(owner,'Existing remodel','123 fictional avenue','Different name'),201);
    const drafted={requestId:randomUUID(),reviewToken:initially.reviewToken,disposition:'new_job',reason:''};
    expectStatus(await call(owner,'POST',leadPath+'/convert',drafted),409);
    const reviewed=expectStatus(await call(owner,'GET',leadPath),200);
    assert.equal(reviewed.matches.length,1);
    assert.equal(reviewed.matches[0].sameSite,true);
    assert.equal(reviewed.matches[0].sameContact,false);
    assert.equal(reviewed.matches[0].id,former.id);
    expectStatus(await call(owner,'POST',leadPath+'/convert',{...drafted,reviewToken:reviewed.reviewToken}),409);
    const link={...drafted,reviewToken:reviewed.reviewToken,disposition:'link_existing',
      existingJobId:former.id,reason:'The same site and scope were already accepted.'};
    expectStatus(await call(staff,'POST',leadPath+'/convert',link),404);
    expectStatus(await call(other,'POST',leadPath+'/convert',link),404);
    const linked=expectStatus(await call(owner,'POST',leadPath+'/convert',link),201).lead;
    assert.equal(linked.status,'linked');
    assert.equal(linked.receipt.jobId,former.id);
    assert.equal(linked.receipt.reviewedBy,owner.id);
    assert.deepEqual(expectStatus(await call(owner,'POST',leadPath+'/convert',link),200).lead,linked);

    const secondRequest={...request,requestId:randomUUID(),title:'Separate synthetic storefront',site:'150 Example Road',contact:'Different name'};
    const second=expectStatus(await call(owner,'POST',intake,secondRequest),201).lead;
    const secondPath=intake+'/'+second.id;
    const confirmed=expectStatus(await call(owner,'GET',secondPath),200);
    assert.equal(confirmed.matches[0].sameSite,false);
    assert.equal(confirmed.matches[0].sameContact,true);
    const command={requestId:randomUUID(),reviewToken:confirmed.reviewToken,disposition:'new_job',
      reason:'The same contact owns a separate project at another site.'};
    expectStatus(await call(owner,'POST',secondPath+'/convert',{...command,disposition:'link_existing',existingJobId:former.id}),409);
    const concurrent=await Promise.all([call(owner,'POST',secondPath+'/convert',command),call(owner,'POST',secondPath+'/convert',command)]);
    assert.deepEqual(concurrent.map(x=>x.statusCode).sort(),[200,201],concurrent.map(x=>x.body).join(' / '));
    const saved=concurrent[0].json().lead;
    assert.deepEqual(concurrent[1].json().lead,saved);
    assert.equal(saved.status,'converted');
    expectStatus(await call(owner,'POST',secondPath+'/convert',{...command,requestId:randomUUID()}),409);
    const after=expectStatus(await call(owner,'GET','/industry-operations'),200).records as Array<{id:string;title:string;version:number;data:Record<string,string>}>;
    assert.equal(after.length,2);
    const existing=after.find(row=>row.id===former.id);
    assert.equal(existing?.version,former.version);
    assert.deepEqual(existing?.data,former.data);
    const newJob=after.find(row=>row.id===saved.receipt.jobId);
    assert.deepEqual(newJob?.data,{site:secondRequest.site,owner:secondRequest.contact,targetDate:secondRequest.targetDate});
    expectStatus(await call(owner,'PATCH','/industry-operations/'+second.id,{title:'Overwrite receipt',expectedVersion:2}),404);
    const receiptEvents=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.entityId,second.id),eq(activityFeed.action,'permit_job_lead_converted')));
    assert.equal(receiptEvents.length,1);
    // Native private intake correction and decline, with no changes to existing jobs.
    const makeLead=async(title:string,site:string,contact:string)=>expectStatus(await call(owner,'POST',intake,
      {...request,requestId:randomUUID(),title,site,contact}),201).lead;
    const source=await makeLead('Incorrect intake','Wrong fictional site','Synthetic contact'), sourcePath=intake+'/'+source.id;
    const priorReview=expectStatus(await call(owner,'GET',sourcePath),200);
    const correction={title:'Corrected intake',site:'Correct fictional site',contact:'Synthetic contact',targetDate:source.targetDate,scopeNote:source.scopeNote};
    const correctionCommand={requestId:randomUUID(),action:'correct',expectedVersion:source.version,reason:'Correct the recorded site and title',confirmed:true,correction};
    const recovery=(lead:any,cmd:any)=>intake+'/'+lead.id+'/disposition?'+new URLSearchParams({requestId:cmd.requestId,expectedVersion:String(cmd.expectedVersion)});
    expectStatus(await call(staff,'POST',sourcePath+'/disposition',correctionCommand),404);
    expectStatus(await call(other,'POST',sourcePath+'/disposition',correctionCommand),404);
    expectStatus(await call(owner,'POST',sourcePath+'/disposition',{...correctionCommand,expectedVersion:source.version+1}),409);
    expectStatus(await call(owner,'POST',sourcePath+'/disposition',{...correctionCommand,correction:{
      title:source.title,site:source.site,contact:source.contact,targetDate:source.targetDate,scopeNote:source.scopeNote}}),409);
    assert.equal(expectStatus(await call(owner,'GET',recovery(source,correctionCommand)),200).result,null);
    const duplicates=await Promise.all([call(owner,'POST',sourcePath+'/disposition',correctionCommand),call(owner,'POST',sourcePath+'/disposition',correctionCommand)]);
    assert.deepEqual(duplicates.map(x=>x.statusCode).sort(),[200,201],duplicates.map(x=>x.body).join(' / '));
    const result=duplicates[0].json().result;
    assert.deepEqual(duplicates[1].json().result,result);
    assert.equal(result.lead.status,'superseded');assert.equal(result.lead.version,source.version+1);
    assert.equal(result.lead.site,source.site);assert.equal(result.lead.title,source.title);
    assert.equal(result.successor.status,'pending');assert.equal(result.successor.site,correction.site);
    assert.equal(result.closure.successorId,result.successor.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',recovery(source,correctionCommand)),200).result,result);
    expectStatus(await call(staff,'GET',recovery(source,correctionCommand)),404);
    expectStatus(await call(other,'GET',recovery(source,correctionCommand)),404);
    expectStatus(await call(owner,'GET',recovery(source,{...correctionCommand,requestId:randomUUID()})),409);
    expectStatus(await call(owner,'POST',sourcePath+'/disposition',{...correctionCommand,reason:'Different correction reason'}),409);
    expectStatus(await call(owner,'POST',sourcePath+'/convert',{requestId:randomUUID(),reviewToken:priorReview.reviewToken,disposition:'new_job',reason:'Old review'}),409);
    const fresh=expectStatus(await call(owner,'GET',intake+'/'+result.successor.id),200);
    assert.ok(fresh.reviewToken);assert.equal(fresh.matches.some((m:any)=>m.id===source.id),false);
    const race=await makeLead('Race test intake','Race location','Race contact'),racePath=intake+'/'+race.id;
    const decline={requestId:randomUUID(),expectedVersion:race.version,action:'not_proceeding',confirmed:true,reason:'No longer pursuing this intake'};
    const retryCorrection={...correctionCommand,requestId:randomUUID(),expectedVersion:race.version,correction:{...correction,title:'Possible corrected race'}};
    const racing=await Promise.all([call(owner,'POST',racePath+'/disposition',decline),call(owner,'POST',racePath+'/disposition',retryCorrection)]);
    assert.deepEqual(racing.map(x=>x.statusCode).sort(),[201,409]);
    const winner=racing.find(x=>x.statusCode===201)!.json().result;
    const raceCommand=winner.closure.action==='correct'?retryCorrection:decline;
    assert.deepEqual(expectStatus(await call(owner,'GET',recovery(race,raceCommand)),200).result,winner);
    const storedRace=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,owner.currentTenantId));
    assert.equal(storedRace.filter(r=>r.data.correctedFromId===race.id).length,winner.closure.action==='correct'?1:0);
    const saturation=await makeLead('Crowded intake','Crowded synthetic site','Crowded contact');
    const previous=expectStatus(await call(owner,'GET',intake+'/'+saturation.id),200);
    const competing=[];
    for(let i=0;i<26;i++)competing.push(await makeLead('Pending match '+i,'Crowded synthetic site','Crowded contact'));
    const blocked=expectStatus(await call(owner,'GET',intake+'/'+saturation.id),200);
    assert.equal(blocked.matchLimitExceeded,true);assert.equal(blocked.reviewToken,null);
    expectStatus(await call(owner,'POST',intake+'/'+saturation.id+'/convert',{requestId:randomUUID(),reviewToken:previous.reviewToken,disposition:'new_job',reason:'Old review'}),409);
    const selected=competing[0],closing={requestId:randomUUID(),expectedVersion:selected.version,action:'not_proceeding',confirmed:true,reason:'Duplicate intake was abandoned'};
    const closed=expectStatus(await call(owner,'POST',intake+'/'+selected.id+'/disposition',closing),201).result;
    assert.equal(closed.lead.status,'not_proceeding');assert.equal(closed.successor,null);
    assert.deepEqual(expectStatus(await call(owner,'POST',intake+'/'+selected.id+'/disposition',closing),200).result,closed);
    const unblocked=expectStatus(await call(owner,'GET',intake+'/'+saturation.id),200);
    assert.equal(unblocked.matchLimitExceeded,false);assert.equal(unblocked.matches.length,25);assert.ok(unblocked.reviewToken);
    const queue=expectStatus(await call(owner,'GET',intake),200).leads;
    assert.equal(queue.find((l:any)=>l.id===selected.id).status,'not_proceeding');
    assert.equal(queue.find((l:any)=>l.id===source.id).status,'superseded');
    const allAfter=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.deepEqual(allAfter.sort((a:any,b:any)=>a.id.localeCompare(b.id)),after.sort((a:any,b:any)=>a.id.localeCompare(b.id)));
    const allLeads=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,owner.currentTenantId));
    assert.equal(allLeads.filter(r=>r.data.correctedFromId===source.id).length,1);
    const a=await makeLead('Accepted batch work A','Independent site A','Independent contact A');
    const b=await makeLead('Accepted batch work B','Independent site B','Independent contact B');
    const related=await makeLead('Related batch work','Independent site A','Independent contact A');
    expectStatus(await call(owner,'POST',intake+'/batch-review',{ids:[a.id,related.id]}),409);
    expectStatus(await call(staff,'POST',intake+'/batch-review',{ids:[a.id,b.id]}),404);
    expectStatus(await call(other,'POST',intake+'/batch-review',{ids:[a.id,b.id]}),404);
    const reviewBatch=expectStatus(await call(owner,'POST',intake+'/batch-review',{ids:[a.id,b.id]}),200).reviews;
    assert.equal(reviewBatch[0].matches[0].id,related.id);
    const commandBatch=reviewBatch.map((r:any)=>({id:r.lead.id,command:{requestId:randomUUID(),reviewToken:r.reviewToken,disposition:'new_job',reason:'Reviewed actual distinct accepted request.'}}));
    expectStatus(await call(owner,'POST',intake+'/batch-convert',{items:[commandBatch[0],{...commandBatch[1],command:{...commandBatch[1].command,reviewToken:'0'.repeat(64)}}]}),409);
    assert.equal(expectStatus(await call(owner,'GET',intake+'/'+a.id),200).lead.status,'pending');
    const batchReceipt=expectStatus(await call(owner,'POST',intake+'/batch-convert',{items:commandBatch}),201);
    assert.equal(new Set(batchReceipt.receipts.map((r:any)=>r.lead.receipt.jobId)).size,2);
    const batchReplay=expectStatus(await call(owner,'POST',intake+'/batch-convert',{items:commandBatch}),200);
    assert.deepEqual(batchReplay.receipts.map((r:any)=>r.lead),batchReceipt.receipts.map((r:any)=>r.lead));
    assert.equal(expectStatus(await call(owner,'GET',intake+'/'+related.id),200).lead.status,'pending');
    const pendingFollowup=await makeLead('Internal follow-up job','Separate follow-up site','Separate follow-up contact');
    const followupPath=intake+'/'+pendingFollowup.id+'/followup';
    const beforeFollowup=expectStatus(await call(owner,'GET',intake+'/'+pendingFollowup.id),200);
    const plan={action:'plan',requestId:randomUUID(),expectedVersion:pendingFollowup.version,expectedEventId:null,due:'2027-01-05',note:'Review the actual source measurements.'};
    expectStatus(await call(staff,'POST',followupPath,plan),404);expectStatus(await call(other,'POST',followupPath,plan),404);
    const planned=expectStatus(await call(owner,'POST',followupPath,plan),201);
    assert.equal(planned.lead.status,'pending');assert.equal(planned.lead.followup.ownerId,owner.id);
    assert.equal(planned.lead.followup.eventId,planned.receipt.id);
    assert.deepEqual(expectStatus(await call(owner,'POST',followupPath,plan),200).receipt,planned.receipt);
    expectStatus(await call(owner,'POST',followupPath,{...plan,note:'Different request'}),409);
    expectStatus(await call(owner,'POST',intake+'/'+pendingFollowup.id+'/convert',{requestId:randomUUID(),reviewToken:beforeFollowup.reviewToken,disposition:'new_job',reason:''}),409);
    const finish={action:'complete',requestId:randomUUID(),expectedVersion:planned.lead.version,expectedEventId:planned.receipt.id,note:'Source measurements checked internally.'};
    expectStatus(await call(owner,'POST',followupPath,{...finish,expectedEventId:randomUUID()}),409);
    const finished=expectStatus(await call(owner,'POST',followupPath,finish),201);
    assert.equal(finished.lead.status,'pending');assert.equal(finished.lead.receipt,null);assert.equal(finished.lead.followup.state,'completed');
    assert.equal(finished.receipt.due,plan.due);
    assert.deepEqual(expectStatus(await call(owner,'POST',followupPath,finish),200).receipt,finished.receipt);
    assert.deepEqual(expectStatus(await call(owner,'POST',followupPath,plan),200).receipt,planned.receipt);
    const followupHistory=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.itemType,'construction_lead_followup_v1')));
    assert.deepEqual(followupHistory.map(r=>r.status).sort(),['completed','planned']);


  }finally{
    await app.close();
    if(membership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
