import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';

test('signed-in permit and warranty commands preserve scoped immutable history', async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  const roster: Awaited<ReturnType<typeof createTestUser>>[]=[];
  let assignedMember: {tenantId:string;userId:string}|undefined;
  let module: Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty/industry-operations';
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(method:'GET'|'POST'|'PATCH',u:Actor,payload?:Record<string,unknown>,id?:string)=>
    app.inject({method,url:base+(id?'/'+id:''),headers:auth(u),payload});
  const accepted=(response:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(response.statusCode,status,response.body);
    return response.json();
  };
  try{
    const owner=await createTestUser();roster.push(owner);
    const outsider=await createTestUser();roster.push(outsider);
    const memberAccount=await createTestUser();roster.push(memberAccount);
    const member={...memberAccount,currentTenantId:owner.currentTenantId};
    assignedMember={tenantId:owner.currentTenantId,userId:memberAccount.id};
    module=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values(roster.map(u=>({
      tenantId:u.currentTenantId,moduleId:module!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...assignedMember,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...assignedMember,moduleId:module.id,accessLevel:'user'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>,u=owner)=>call('POST',u,{kind,title,data});
    const patch=(row:{id:string;version:number},body:Record<string,unknown>,u=owner)=>call('PATCH',u,{expectedVersion:row.version,...body},row.id);
    const project=accepted(await add('project','Synthetic reception retrofit',{site:'Example address',owner:'Example coordinator',targetDate:'2026-12-21'}),201);
    const permit=accepted(await add('permit','Building permit',{projectId:project.id,authority:'Example County',number:'',nextDate:'2026-12-14',note:''}),201);
    const inspection=accepted(await add('inspection','Door egress check',{permitId:permit.id,date:'2026-12-14',inspector:'Example inspector',result:''}),201);
    const issue={inspectionId:inspection.id,occurred:'2026-12-14',inspector:'Example inspector',outcome:'corrections_required',findings:'Repair door closer',correctionDue:'2026-12-16',reference:'SYN-001'};
    accepted(await add('inspection_attempt','Foreign attempt',issue,outsider),404);
    const failed=accepted(await add('inspection_attempt','Needs correction',issue),201);
    accepted(await patch(failed,{title:'Forged passing title'}),409);
    accepted(await patch(failed,{data:{findings:'Rewritten cross-tenant'}},outsider),404);
    const passed=accepted(await add('inspection_attempt','Passed at reinspection',{...issue,occurred:'2026-12-16',outcome:'passed',findings:'Door closer passed',correctionDue:'',reference:'SYN-002'}),201);
    const claim=accepted(await add('warranty','Door latch callback',{projectId:project.id,reported:'2026-12-16',due:'2026-12-20',contact:'Example property lead',note:'Latch sticks',resolution:''}),201);
    const work={claimId:claim.id,appointment:'2026-12-18',assignee:'Example technician',arrival:'',completed:'',summary:'',evidence:''};
    accepted(await add('warranty_visit','Cross-tenant visit',work,outsider),404);
    const dispatch=accepted(await add('warranty_visit','Assigned visit',work),201);
    const final={completed:'2026-12-18',summary:'Replaced strike plate',evidence:'SYN-003'};
    accepted(await patch(dispatch,{status:'completed',data:{arrival:'2026-12-18',...final}}),409);
    const arrival=accepted(await patch(dispatch,{status:'arrived',data:{arrival:'2026-12-18'}}),200);
    accepted(await patch(arrival,{status:'completed',data:final},outsider),404);
    const completed=accepted(await patch(arrival,{status:'completed',data:final}),200);
    accepted(await patch(completed,{data:{evidence:'Altered proof'}}),409);
    const draft={projectId:project.id,scope:'Finish egress replacement, painting excluded',laborCents:'12555',
      materialCents:'6000',allowanceCents:'2000',validThrough:'2026-12-22',presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''};
    accepted(await add('job_estimate','Direct member estimate',draft,member),403);
    accepted(await add('job_estimate','Neighbor estimate',draft,outsider),404);
    const quote=accepted(await add('job_estimate','Retained estimate',draft),201);
    const shown=accepted(await patch(quote,{status:'presented',data:{presentedOn:'2026-12-16'}}),200);
    const approval={decidedOn:'2026-12-18',decisionBy:'Example customer',approvalRef:'SYN-QUOTE-001'};
    accepted(await patch(quote,{status:'presented',data:{presentedOn:'2026-12-17'}}),409);
    accepted(await patch(shown,{status:'accepted',data:approval},member),404);
    accepted(await patch(shown,{status:'accepted',data:approval},outsider),404);
    accepted(await patch(shown,{status:'accepted',data:{...approval,laborCents:'12556'}}),409);
    const approved=accepted(await patch(shown,{status:'accepted',data:approval}),200);
    accepted(await patch(approved,{data:{approvalRef:'overwritten'} }),409);
    const proposedChange={estimateId:approved.id,scope:'Omit optional touch-up',costDeltaCents:'-2000',
      scheduleDeltaDays:'-1',reason:'Finishes retained by customer'};
    accepted(await add('change_order_plan','Direct member change order',proposedChange,member),403);
    accepted(await add('change_order_plan','Neighbor change order',proposedChange,outsider),404);
    const pendingQuote=accepted(await add('job_estimate','Unaccepted alternate estimate',draft),201);
    accepted(await add('change_order_plan','Unaccepted baseline',{...proposedChange,estimateId:pendingQuote.id}),409);
    accepted(await add('change_order_plan','Negative total',{...proposedChange,costDeltaCents:'-20555'}),409);
    const proposal=accepted(await add('change_order_plan','Door scope adjustment',proposedChange),201);
    const readyForReview=accepted(await patch(proposal,{status:'ready_for_review'}),200);
    accepted(await patch(readyForReview,{status:'withdrawn'},member),404);
    accepted(await patch(readyForReview,{status:'withdrawn'},outsider),404);
    accepted(await patch(readyForReview,{status:'withdrawn',data:{costDeltaCents:'0'}}),409);
    const withdrawn=accepted(await patch(readyForReview,{status:'withdrawn'}),200);
    const crewPlan={projectId:project.id,crew:'Example carpentry crew',workArea:'West entrance',start:'2026-12-16',
      due:'2026-12-20',blocker:'',completed:'',completionNote:'',proofRef:''};
    accepted(await add('crew_milestone','Direct member crew plan',crewPlan,member),403);
    accepted(await add('crew_milestone','Neighbor crew plan',crewPlan,outsider),404);
    const milestone=accepted(await add('crew_milestone','Install west exterior door',crewPlan),201);
    accepted(await patch(milestone,{status:'in_progress'},member),403);
    accepted(await patch(milestone,{status:'in_progress'},outsider),404);
    accepted(await patch(milestone,{status:'complete',data:{completed:'2026-12-21',completionNote:'Door fitted',proofRef:'SYN-CREW-01'}}),409);
    const held=accepted(await patch(milestone,{status:'blocked',data:{blocker:'Waiting for hinges'}}),200);
    const started=accepted(await patch(held,{status:'in_progress'}),200);
    accepted(await patch(started,{data:{crew:'Rewritten crew'}}),409);
    accepted(await patch(started,{status:'complete',data:{completed:'2026-12-21',completionNote:'Door fitted'}}),409);
    const finished=accepted(await patch(started,{status:'complete',data:{
      completed:'2026-12-21',completionNote:'Door fitted and function tested',proofRef:'SYN-CREW-01',
    }}),200);
    accepted(await patch(finished,{data:{proofRef:'Rewritten proof'}}),409);
    const memberRecords=accepted(await call('GET',member),200).records as Array<{id:string;kind:string}>;
    assert.ok(memberRecords.some(row=>row.id===project.id),'ordinary member is otherwise authorized in this job workspace');
    assert.equal(memberRecords.some(row=>['job_estimate','change_order_plan'].includes(row.kind)),false);
    assert.ok(memberRecords.some(row=>row.id===finished.id),'ordinary member can read the crew milestone');
    const saved=accepted(await call('GET',owner),200).records as Array<{id:string;status:string;version:number;data:Record<string,string>}>;
    const byId=new Map(saved.map(entry=>[entry.id,entry]));
    assert.equal(byId.get(failed.id)?.data.findings,'Repair door closer');
    assert.equal(byId.get(passed.id)?.data.outcome,'passed');
    assert.equal(byId.get(completed.id)?.data.evidence,'SYN-003');
    assert.equal(byId.get(finished.id)?.data.blocker,'Waiting for hinges');
    assert.equal(byId.get(finished.id)?.data.proofRef,'SYN-CREW-01');
    assert.equal(byId.get(withdrawn.id)?.status,'withdrawn');
    assert.equal(byId.get(withdrawn.id)?.data.costDeltaCents,'-2000');
    assert.equal(byId.get(approved.id)?.version,approved.version);
    assert.equal(byId.get(approved.id)?.status,'accepted');
    assert.equal(byId.get(approved.id)?.data.laborCents,'12555');
    assert.equal(byId.get(approved.id)?.data.approvalRef,'SYN-QUOTE-001');
    assert.equal(byId.get(claim.id)?.status,'reported','repair completion is not a coverage/claim decision');
    assert.deepEqual(accepted(await call('GET',outsider),200).records,[]);
  }finally{
    await app.close();
    if(assignedMember){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,assignedMember.tenantId),
        eq(tenantUserModuleAccess.userId,assignedMember.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,assignedMember.tenantId),
        eq(tenantUsers.userId,assignedMember.userId)));
    }
    const ids=roster.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...roster].reverse())await cleanupUser(user.id);
    if(module)await cleanupModule(module.id);
  }
});
