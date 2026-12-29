import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Church role brief denies foreign readers and exact revoke or relink makes it unavailable',async()=>{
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
    const answer={coverageId:a.id,coverageVersion:a.version,serviceVersion:service.version,response:'accept',
      requestId:'e003011b-6165-422a-8353-ab1e7149df40'};
    check(await request('POST',second,'/respond',answer),404);
    check(await request('POST',staff,'/respond',{...answer,serviceVersion:service.version+1}),409);
    const pair=await Promise.all([request('POST',staff,'/respond',answer),request('POST',staff,'/respond',answer)]);
    const first=check(pair[0],200),secondReceipt=check(pair[1],200);
    assert.equal(first.receiptId,secondReceipt.receiptId);
    check(await request('POST',staff,'/respond',{...answer,response:'decline'}),409);

    const view=(actor:Actor,cv=a.version+1,sv=service.version)=>request('GET',actor,
      '/brief/'+a.id+`?coverageVersion=${cv}&serviceVersion=${sv}`);
    const briefBody={action:'publish',coverageId:a.id,coverageVersion:a.version+1,serviceVersion:service.version,
      steps:['check-in','reset-station'],basis:null,adultRoleAttested:true};
    check(await request('POST',staff,'/brief',briefBody),403);
    check(await request('POST',owner,'/brief',{...briefBody,steps:['<a href=https://outside.example>book</a>']}),400);
    check(await request('POST',owner,'/brief',{...briefBody,serviceVersion:service.version+1}),409);
    const materialPath='/role-material-request/'+a.id,materialAdmin='/role-material-request-admin/'+a.id;
    const materialQuery=`?coverageVersion=${a.version+1}&serviceVersion=${service.version}`;
    const ask={coverageVersion:a.version+1,serviceVersion:service.version,requestId:randomUUID(),step:'check-in',confirmed:true};
    check(await request('POST',second,materialPath,ask),404);
    check(await request('POST',staff,materialPath,{...ask,step:'arbitrary text'}),400);
    const asked=check(await request('POST',staff,materialPath,ask),200).request;
    assert.deepEqual(check(await request('POST',staff,materialPath,ask),200).request,asked);
    const decision={coverageVersion:a.version+1,serviceVersion:service.version,materialRequestId:asked.id,requestVersion:asked.version,
      decisionId:randomUUID(),decision:'fulfill',confirmed:true};
    check(await request('GET',outsider,materialAdmin+materialQuery),403);
    check(await request('POST',owner,materialAdmin,decision),409);
    const published=check(await request('POST',owner,'/brief',briefBody),200);
    const done=check(await request('POST',owner,materialAdmin,decision),200).request;
    assert.equal(done.status,'fulfilled');assert.equal(done.fulfilledBriefId,published.briefId);
    assert.deepEqual(check(await request('POST',owner,materialAdmin,decision),200).request,done);
    assert.deepEqual(check(await request('GET',staff,materialPath+materialQuery),200).requests,[done]);
    assert.equal(check(await request('POST',owner,'/brief',briefBody),200).briefId,published.briefId);
    check(await view(staff,a.version),409);
    check(await view(staff,a.version+1,service.version+1),409);
    check(await request('GET',staff,'/brief/'+a.id),400);
    assert.deepEqual(check(await view(staff),200),{coverageId:a.id,coverageVersion:a.version+1,serviceVersion:service.version,
      briefId:published.briefId,steps:['check-in','reset-station'],acknowledgment:null});
    check(await view(second),404);check(await view(outsider),404);
    const admin=check(await request('GET',owner,'/brief-admin/'+a.id),200);
    assert.equal(admin.briefId,published.briefId);
    assert.deepEqual([admin.coverageId,admin.coverageVersion,admin.serviceVersion],[a.id,a.version+1,service.version]);
    check(await request('GET',staff,'/brief-admin/'+a.id),403);
    const ackPath='/brief/'+a.id+'/acknowledge';
    const ackCommand={briefId:published.briefId,coverageVersion:a.version+1,serviceVersion:service.version,acknowledged:true};
    check(await request('POST',second,ackPath,ackCommand),404);
    check(await request('POST',outsider,ackPath,ackCommand),404);
    check(await request('POST',staff,ackPath,{...ackCommand,acknowledged:false}),400);
    check(await request('POST',staff,ackPath,{...ackCommand,coverageVersion:a.version}),409);
    const acknowledgments=await Promise.all([request('POST',staff,ackPath,ackCommand),request('POST',staff,ackPath,ackCommand)]);
    assert.deepEqual(acknowledgments.map(row=>row.statusCode).sort(),[200,201]);
    const acknowledged=acknowledgments[0].json().acknowledgment;
    assert.deepEqual(acknowledgments[1].json().acknowledgment,acknowledged);
    assert.deepEqual(Object.keys(acknowledged).sort(),['id','recordedAt']);
    assert.deepEqual(check(await view(staff),200).acknowledgment,acknowledged);
    assert.deepEqual(check(await request('GET',owner,'/brief-admin/'+a.id),200).acknowledgment,acknowledged);
    const prepPath='/role-preparation/'+a.id,prepAdmin='/role-preparation-admin/'+a.id;
    const prep={coverageVersion:a.version+1,serviceVersion:service.version,briefId:published.briefId,step:'check-in',
      previousId:null,requestId:randomUUID(),state:'needs-help',confirmed:true};
    check(await request('GET',second,prepPath+materialQuery),404);
    check(await request('GET',staff,prepAdmin+materialQuery),403);
    assert.equal(check(await request('GET',staff,prepPath+materialQuery),200).steps[0].current,null);
    check(await request('POST',staff,prepPath,{...prep,step:'check-equipment'}),404);
    check(await request('POST',staff,prepPath,{...prep,state:'assistance-ready'}),404);
    const savedPrep=check(await request('POST',staff,prepPath,prep),200).progress;
    assert.deepEqual(check(await request('POST',staff,prepPath,prep),200).progress,savedPrep);
    assert.equal(check(await request('GET',owner,prepAdmin+materialQuery),200).steps[0].current.state,'needs-help');
    const servicePrep='/service-preparation/'+service.id+'?serviceVersion='+service.version;
    check(await request('GET',staff,servicePrep),403);check(await request('GET',outsider,servicePrep),403);
    check(await request('GET',owner,'/service-preparation/'+service.id+'?serviceVersion='+(service.version+1)),409);
    const workday=check(await request('GET',owner,servicePrep),200);
    assert.equal(workday.checked,1);assert.equal(workday.work.length,1);assert.equal(workday.work[0].coverageId,a.id);
    assert.equal(workday.work[0].previousId,savedPrep.id);assert.equal(workday.work[0].mayAssist,true);
    assert.ok(!JSON.stringify(workday).includes('Private crew notes'));

    const help={...prep,previousId:savedPrep.id,requestId:randomUUID(),state:'assistance-ready'};
    check(await request('POST',staff,prepPath,help),404);
    check(await request('POST',owner,prepAdmin,{...help,previousId:randomUUID()}),409);
    const helped=check(await request('POST',owner,prepAdmin,help),200).progress;
    assert.deepEqual(check(await request('GET',owner,servicePrep),200).work,[]);
    assert.equal(check(await request('GET',staff,prepPath+materialQuery),200).steps[0].current.state,'assistance-ready');
    check(await request('POST',owner,prepAdmin,{...help,previousId:helped.id,requestId:randomUUID(),state:'ready'}),404);
    const ready={...prep,previousId:helped.id,state:'ready',requestId:randomUUID()};
    const readyRace=await Promise.all([request('POST',staff,prepPath,ready),request('POST',staff,prepPath,{...ready,requestId:randomUUID()})]);
    assert.deepEqual(readyRace.map(r=>r.statusCode).sort(),[200,409]);
    const prepCurrent=check(await request('GET',owner,prepAdmin+materialQuery),200);
    assert.equal(prepCurrent.steps[0].current.state,'ready');
    // Independently choose two current instructions in one transaction; no
    // inferred readiness, manager impersonation or partial stale write.
    const selected={coverageVersion:a.version+1,serviceVersion:service.version,briefId:published.briefId,batchId:randomUUID(),confirmed:true,
      steps:[{step:'check-in',previousId:prepCurrent.steps[0].current.id,requestId:randomUUID(),state:'not-ready'},
        {step:'reset-station',previousId:null,requestId:randomUUID(),state:'ready'}]};
    check(await request('POST',second,prepPath,selected),404);
    check(await request('POST',owner,prepAdmin,selected),404);
    check(await request('POST',staff,prepPath,{...selected,steps:[selected.steps[0],{...selected.steps[1],previousId:randomUUID()}]}),409);
    assert.deepEqual(check(await request('GET',staff,prepPath+materialQuery),200).steps,prepCurrent.steps);
    const group=check(await request('POST',staff,prepPath,selected),200);
    assert.equal(group.batchId,selected.batchId);assert.deepEqual(group.progresses.map((row:any)=>[row.step,row.state]),[['check-in','not-ready'],['reset-station','ready']]);
    assert.deepEqual(check(await request('POST',staff,prepPath,selected),200),group);
    check(await request('POST',staff,prepPath,{...selected,steps:[selected.steps[0],{...selected.steps[1],state:'not-ready'}]}),409);
    check(await request('POST',staff,prepPath,{coverageVersion:selected.coverageVersion,serviceVersion:selected.serviceVersion,briefId:selected.briefId,confirmed:true,...selected.steps[0]}),409);
    const currentGroup=check(await request('GET',staff,prepPath+materialQuery),200);
    assert.equal(currentGroup.steps[0].current.id,group.progresses[0].id);assert.equal(currentGroup.steps[1].current.id,group.progresses[1].id);
    check(await request('POST',staff,prepPath,{...prep,previousId:group.progresses[0].id,state:'ready',requestId:randomUUID()}),200);

    const withdrawal={action:'withdraw',coverageId:a.id,coverageVersion:a.version+1,
      serviceVersion:service.version,briefId:published.briefId};
    check(await request('POST',owner,'/brief',withdrawal),200);
    check(await view(staff),404);
    check(await request('GET',staff,prepPath+materialQuery),404);
    check(await request('POST',staff,ackPath,ackCommand),404);
    check(await request('POST',owner,'/brief',briefBody),409);
    const withdrawn=check(await request('GET',owner,'/brief-admin/'+a.id),200);
    assert.deepEqual([withdrawn.coverageId,withdrawn.coverageVersion,withdrawn.serviceVersion,withdrawn.briefId,withdrawn.steps],
      [a.id,a.version+1,service.version,null,[]]);
    const batchPlan={serviceId:service.id,serviceVersion:service.version,steps:['check-in','review-cues'],roles:[{coverageId:a.id,coverageVersion:a.version+1,materialPackId:'audio-station-v1'},{coverageId:b.id,coverageVersion:b.version+1,steps:['check-in','check-equipment'],materialPackId:'presentation-v1'}],adultRoleAttested:true};
    check(await request('POST',owner,'/brief-batch/review',batchPlan),404);
    check(await request('POST',second,'/respond',{...answer,coverageId:b.id,coverageVersion:b.version,requestId:randomUUID()}),200);
    check(await request('POST',staff,'/brief-batch/review',batchPlan),403);
    check(await request('POST',outsider,'/brief-batch/review',batchPlan),403);
    const batchView=check(await request('POST',owner,'/brief-batch/review',batchPlan),200);
    assert.equal(batchView.roles.length,2);assert.equal(batchView.roles[0].materialPack.id,'audio-station-v1');assert.equal(batchView.roles[1].materialPack.id,'presentation-v1');assert.deepEqual(batchView.roles[1].steps,batchPlan.roles[1].steps);assert.ok(!JSON.stringify(batchView).includes('Private crew notes'));
    check(await request('POST',owner,'/brief-batch/confirm',{plan:batchPlan,digest:'0'.repeat(64),confirmed:true}),409);
    assert.equal(check(await request('GET',owner,'/brief-admin/'+a.id),200).briefId,null);
    const batchCommand={plan:batchPlan,digest:batchView.digest,confirmed:true};
    check(await request('POST',owner,'/brief-batch/confirm',{...batchCommand,plan:{...batchPlan,roles:[{...batchPlan.roles[0],materialPackId:'presentation-v1'},batchPlan.roles[1]]}}),409);
    check(await request('POST',owner,'/brief-batch/confirm',{...batchCommand,plan:{...batchPlan,roles:[batchPlan.roles[0],{...batchPlan.roles[1],steps:['check-in']}]}}),409);
    const batchRace=await Promise.all([request('POST',owner,'/brief-batch/confirm',batchCommand),request('POST',owner,'/brief-batch/confirm',batchCommand)]);
    assert.deepEqual(batchRace.map(r=>r.statusCode).sort(),[200,409]);
    const result=batchRace.find(r=>r.statusCode===200)!.json();
    const newBrief=result.roles.find((r:any)=>r.coverageId===a.id).briefId;
    assert.equal(check(await view(staff),200).briefId,newBrief);assert.equal(check(await view(staff),200).materialPack.id,'audio-station-v1');
    const bBrief=check(await request('GET',second,'/brief/'+b.id+`?coverageVersion=${b.version+1}&serviceVersion=${service.version}`),200);
    assert.equal(bBrief.briefId,result.roles.find((r:any)=>r.coverageId===b.id).briefId);assert.equal(bBrief.materialPack.id,'presentation-v1');assert.deepEqual(bBrief.steps,batchPlan.roles[1].steps);assert.deepEqual(check(await view(staff),200).steps,batchPlan.steps);
    check(await request('GET',staff,'/brief/'+b.id+`?coverageVersion=${b.version+1}&serviceVersion=${service.version}`),404);
    check(await request('POST',owner,'/brief',{...withdrawal,briefId:newBrief}),200);
    const batchWithdrawn=check(await request('GET',owner,'/brief-admin/'+a.id),200);
    const packBody={...briefBody,basis:batchWithdrawn.basis,materialPackId:'audio-station-v1'};

    check(await request('POST',owner,'/brief',{...packBody,materialPackId:'arbitrary-material'}),400);
    check(await request('POST',owner,'/brief',{...packBody,materialPackSnapshot:'<private>'}),400);
    const packPublished=check(await request('POST',owner,'/brief',packBody),200);
    assert.equal(check(await request('POST',owner,'/brief',packBody),200).briefId,packPublished.briefId);
    check(await request('POST',owner,'/brief',{...packBody,materialPackId:'presentation-v1'}),409);
    const read=check(await view(staff),200);
    assert.equal(read.materialPack.id,'audio-station-v1');assert.equal(read.materialPack.title,'Audio station guide');
    assert.equal(read.materialPack.sections.length,3);
    assert.ok(!JSON.stringify(read).includes('Private crew notes'));
    assert.equal(check(await request('GET',owner,'/brief-admin/'+a.id),200).materialCurrent,true);
    const exactPackAck={...ackCommand,briefId:packPublished.briefId,materialPackId:'audio-station-v1'};
    check(await request('POST',staff,ackPath,{...ackCommand,briefId:packPublished.briefId}),409);
    check(await request('POST',staff,ackPath,{...exactPackAck,materialPackId:'presentation-v1'}),409);
    check(await request('POST',second,ackPath,exactPackAck),404);
    check(await request('POST',staff,ackPath,exactPackAck),201);
    check(await request('POST',staff,ackPath,exactPackAck),200);
    assert.ok(check(await view(staff),200).acknowledgment?.id);
    const packManager=check(await request('GET',owner,'/brief-admin/'+a.id),200);
    assert.ok(packManager.acknowledgment?.id);
    const replacementPath='/brief-replacement';
    const replacement={coverageId:a.id,coverageVersion:a.version+1,serviceVersion:service.version,previousBriefId:packPublished.briefId,steps:['review-cues','reset-station'],materialPackId:'presentation-v1',adultRoleAttested:true,confirmed:true,requestId:randomUUID()};
    check(await request('POST',staff,replacementPath,replacement),403);
    check(await request('POST',owner,replacementPath,{...replacement,previousBriefId:randomUUID()}),409);
    const helpBeforeReplacement={...prep,briefId:packPublished.briefId,requestId:randomUUID(),step:'check-in'};
    const openHelp=check(await request('POST',staff,prepPath,helpBeforeReplacement),200).progress;
    check(await request('POST',owner,replacementPath,replacement),409);
    const dealt=check(await request('POST',owner,prepAdmin,{...helpBeforeReplacement,previousId:openHelp.id,requestId:randomUUID(),state:'assistance-ready'}),200).progress;
    check(await request('POST',staff,prepPath,{...helpBeforeReplacement,previousId:dealt.id,requestId:randomUUID(),state:'ready'}),200);
    const replaced=check(await request('POST',owner,replacementPath,replacement),200);
    assert.notEqual(replaced.briefId,packPublished.briefId);assert.equal(replaced.previousBriefId,packPublished.briefId);
    assert.deepEqual(check(await request('POST',owner,replacementPath,replacement),200),replaced);
    const next=check(await view(staff),200);assert.equal(next.briefId,replaced.briefId);assert.equal(next.materialPack.id,'presentation-v1');assert.equal(next.acknowledgment,null);
    check(await request('POST',staff,ackPath,exactPackAck),409);
    check(await request('GET',staff,prepPath+materialQuery),409);
    check(await request('POST',staff,ackPath,{...exactPackAck,briefId:replaced.briefId,materialPackId:'presentation-v1'}),201);
    assert.equal(check(await request('GET',staff,prepPath+materialQuery),200).steps[0].current,null);
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,staff.id)));
    check(await view(staff),404);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    check(await view(staff),404);
    assert.equal(check(await request('GET',owner,'/brief-admin/'+a.id),200).materialCurrent,false);
    assert.equal(check(await request('GET',owner,'/brief-admin/'+a.id),200).acknowledgment,null);
    check(await request('POST',staff,ackPath,ackCommand),404);
    await link(owner,staff,alice.id,'revoke');check(await view(staff),404);
    await link(owner,staff,alice.id);check(await view(staff),404);
    const decline={...answer,response:'decline',coverageVersion:a.version+1,requestId:'8ac28464-9b52-435e-8781-69a33122bfb7'};
    check(await request('POST',staff,'/respond',decline),200);
    assert.deepEqual(check(await request('GET',staff),200).assignments,[]);
    const visible=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    assert.equal(visible.find(row=>row.id===a.id)?.status,'open');
    assert.equal(visible.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===a.id&&typeof row.data.source==='string').length,2);
    assert.equal(visible.some(row=>['volunteer_identity_link','volunteer_self_receipt','volunteer_role_brief','volunteer_role_brief_withdrawal','volunteer_role_brief_acknowledgment'].includes(row.kind)),false);
    check(await link(owner,second,bob.id,'revoke'),200);
    assert.deepEqual(check(await request('GET',second),200).assignments,[]);
    check(await request('POST',second,'/respond',{...answer,coverageId:b.id}),404);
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
