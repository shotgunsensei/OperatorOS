import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import { and, inArray, eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Linked Church volunteer account can act only on exact current own assignment and replay one receipt',async()=>{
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
    const lookupInput={email:staff.email,volunteerId:alice.id,rosterVersion:alice.version};
    check(await request('POST',staff,'/link-lookup',lookupInput),403);
    check(await request('POST',owner,'/link-lookup',{...lookupInput,email:outsider.email}),404);
    check(await request('POST',owner,'/link-lookup',{...lookupInput,rosterVersion:alice.version+1}),404);
    const verifiedResponse=await request('POST',owner,'/link-lookup',lookupInput);
    assert.equal(verifiedResponse.headers['cache-control'],'no-store');
    const verified=check(verifiedResponse,200);
    assert.equal(verified.userId,staff.id);assert.equal(verified.volunteerId,alice.id);assert.equal(verified.rosterVersion,alice.version);
    assert.ok(!JSON.stringify(verified).includes(staff.email));
    assert.deepEqual(check(await request('GET',staff),200).assignments,[]);
    const pairCommand={action:'link',userId:staff.id,volunteerId:alice.id,verifiedPair:{membershipId:verified.membershipId,rosterVersion:verified.rosterVersion}};
    check(await request('POST',owner,'/link',{...pairCommand,verifiedPair:{...pairCommand.verifiedPair,rosterVersion:alice.version+1}}),409);
    check(await request('POST',owner,'/link',{...pairCommand,verifiedPair:{...pairCommand.verifiedPair,membershipId:'11111111-1111-4111-8111-111111111111'}}),409);
    check(await request('POST',owner,'/link',pairCommand),200);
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
    const receiptPath=(command:typeof answer)=>'/response-receipts/'+command.requestId+'?'+new URLSearchParams({
      coverageId:command.coverageId,coverageVersion:String(command.coverageVersion),serviceVersion:String(command.serviceVersion),response:command.response});
    const original=await request('GET',staff,receiptPath(answer));
    assert.equal(original.headers['cache-control'],'no-store');
    const readback=check(original,200);
    assert.deepEqual({...readback,recordedAt:null},{...answer,receiptId:first.receiptId,resultingCoverageVersion:a.version+1,recordedAt:null});
    assert.ok(Number.isFinite(Date.parse(readback.recordedAt)));
    for(const other of [second,owner,outsider])check(await request('GET',other,receiptPath(answer)),404);
    check(await request('GET',staff,receiptPath({...answer,response:'decline'})),409);
    check(await request('GET',staff,receiptPath({...answer,coverageVersion:answer.coverageVersion+1})),409);
    check(await request('POST',staff,'/respond',{...answer,response:'decline'}),409);
    const decline={...answer,response:'decline',coverageVersion:a.version+1,requestId:'8ac28464-9b52-435e-8781-69a33122bfb7'};
    const declined=check(await request('POST',staff,'/respond',decline),200);
    assert.deepEqual(check(await request('GET',staff),200).assignments,[]);
    const savedDecline=check(await request('GET',staff,receiptPath(decline)),200);
    assert.equal(savedDecline.receiptId,declined.receiptId);assert.equal(savedDecline.response,'decline');
    assert.equal(savedDecline.resultingCoverageVersion,a.version+2);
    assert.deepEqual(check(await request('GET',staff,receiptPath(answer)),200),readback);
    const extraService=check(await post('service','Other Sunday',{date:'2027-12-12',time:'09:00',location:'Sanctuary',handoff:'Private other notes'}),201);
    const firstDuty=await assignment(alice,'New sound duty');
    const openDuty=check(await post('coverage','New separate duty',{serviceId:extraService.id,volunteerId:'',assignment:'',handoff:'Private instructions'}),201);
    const secondDuty=check(await app.inject({method:'PATCH',url:base+'/'+openDuty.id,headers:headers(owner),payload:{status:'assigned',expectedVersion:openDuty.version,data:{assignment:alice.title,volunteerId:alice.id}}}),200);
    const responses=[{coverageId:firstDuty.id,coverageVersion:firstDuty.version,serviceVersion:service.version,response:'decline',requestId:randomUUID()},
      {coverageId:secondDuty.id,coverageVersion:secondDuty.version,serviceVersion:extraService.version,response:'accept',requestId:randomUUID()}];
    const batch={batchId:randomUUID(),confirmed:true,responses};
    check(await request('POST',staff,'/respond-batch',{...batch,responses:[responses[0],{...responses[1],coverageVersion:secondDuty.version+1}]}),409);
    assert.equal(check(await request('GET',staff),200).assignments.length,2);
    check(await request('POST',second,'/respond-batch',batch),404);
    const savedBatch=check(await request('POST',staff,'/respond-batch',batch),200);assert.equal(savedBatch.results.length,2);
    assert.deepEqual(check(await request('POST',staff,'/respond-batch',batch),200),savedBatch);
    assert.deepEqual(check(await request('GET',staff,'/batch-response-receipts/'+batch.batchId),200),savedBatch);
    const legacyBatch=await db.execute(sql`UPDATE module_workflow_items SET data=(data-'commandJson'-'resultsJson')||
      jsonb_build_object('command',(data->>'commandJson')::jsonb,'results',(data->>'resultsJson')::jsonb)
      WHERE tenant_id=${tenant} AND module_slug=${slug} AND item_type='industry_v1:volunteer_self_batch_receipt'
        AND data->>'batchId'=${batch.batchId} AND jsonb_typeof(data->'commandJson')='string' AND jsonb_typeof(data->'resultsJson')='string' RETURNING id`);
    assert.equal(legacyBatch.rows.length,1);
    assert.deepEqual(check(await request('POST',staff,'/respond-batch',batch),200),savedBatch);
    assert.deepEqual(check(await request('GET',staff,'/batch-response-receipts/'+batch.batchId),200),savedBatch);
    check(await request('GET',second,'/batch-response-receipts/'+batch.batchId),404);
    check(await request('POST',staff,'/respond-batch',{...batch,responses:[responses[0],{...responses[1],response:'decline'}]}),409);
    const remaining=check(await request('GET',staff),200).assignments;assert.equal(remaining.length,1);assert.equal(remaining[0].coverageId,secondDuty.id);assert.equal(remaining[0].status,'confirmed');
    // Same user rejoining cannot read or replay an old exact response. Revoke
    // and relink may restore new work, not prior receipt authority.
    const [membership]=await db.select({id:tenantUsers.id}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,staff.id)));
    assert.ok(membership);
    await db.delete(tenantUsers).where(eq(tenantUsers.id,membership.id));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    check(await request('GET',staff,receiptPath(decline)),404);
    check(await request('GET',staff,'/batch-response-receipts/'+batch.batchId),404);
    check(await request('POST',staff,'/respond',decline),404);
    check(await link(owner,staff,alice.id),409);
    check(await link(owner,staff,alice.id,'revoke'),200);
    check(await link(owner,staff,alice.id),200);
    check(await request('GET',staff,receiptPath(decline)),404);
    check(await request('GET',staff,'/batch-response-receipts/'+batch.batchId),404);
    check(await request('POST',staff,'/respond',decline),404);
    const visible=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    assert.equal(visible.find(row=>row.id===a.id)?.status,'open');
    assert.equal(visible.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===a.id&&typeof row.data.source==='string').length,2);
    assert.equal(visible.some(row=>['volunteer_identity_link','volunteer_self_receipt'].includes(row.kind)),false);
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
