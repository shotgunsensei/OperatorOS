import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {eq,sql} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager callback triage binds native reported version, ownership and independent return without coverage or dispatch',async()=>{
  await ensureSchemaReady();
  const app=fastify();type Actor=Awaited<ReturnType<typeof createTestUser>>;const users:Actor[]=[];
  const actor=async()=>{const a=await createTestUser();users.push(a);return a;};
  let moduleId:string|undefined,tenant:string|undefined;
  const base='/v1/modules/permit-warranty';
  try{
    const owner=await actor(),secondAccount=await actor(),staffAccount=await actor(),foreign=await actor();
    tenant=owner.currentTenantId;moduleId=(await createTestModule('permit-warranty')).id;
    const second={...secondAccount,currentTenantId:tenant},staff={...staffAccount,currentTenantId:tenant};
    await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([second,staff].map(u=>({tenantId:tenant!,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([second,staff].map(u=>({tenantId:tenant!,userId:u.id,moduleId:moduleId!,accessLevel:u===second?'manager' as const:'user' as const})));
    await app.register(cookie);await registerIndustryOperationsRoutes(app);await app.ready();
    const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>app.inject({method,url:base+path,payload,headers:{authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':u.currentTenantId}});
    const check=(r:Awaited<ReturnType<typeof call>>,s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
    const job=check(await call(owner,'POST','/industry-operations',{kind:'project',title:'Synthetic job',data:{site:'Synthetic site',owner:'Synthetic owner',targetDate:'2027-01-15'}}),201);
    const otherJob=check(await call(owner,'POST','/industry-operations',{kind:'project',title:'Neighbor job',data:{site:'Neighbor',owner:'Synthetic owner',targetDate:'2027-01-15'}}),201);
    const claim=check(await call(owner,'POST','/industry-operations',{kind:'warranty',title:'Synthetic callback',data:{projectId:job.id,reported:'2026-12-28',due:'2027-01-05',contact:'SYNTHETIC-PRIVATE-CONTACT',note:'SYNTHETIC-PRIVATE-NOTE',resolution:''}}),201);
    const path='/projects/'+job.id+'/warranty/'+claim.id+'/triage';
    const take={action:'take',requestId:randomUUID(),expectedClaimVersion:claim.version,previousId:null,priority:'prompt',nextStep:'inspect_site',reason:'Investigate reported symptom without concluding coverage.'};
    const initial=await call(owner,'GET',path);assert.equal(initial.headers['cache-control'],'private, no-store');assert.equal(check(initial,200).state,'untriaged');
    assert.doesNotMatch(initial.body,/SYNTHETIC-PRIVATE/);
    check(await call(staff,'GET',path),404);check(await call(staff,'POST',path,take),403);check(await call(foreign,'GET',path),404);check(await call(owner,'GET',path.replace(job.id,otherJob.id)),404);
    const concurrent=await Promise.all([call(owner,'POST',path,take),call(owner,'POST',path,take)]);assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201]);
    const taken=concurrent[0].json().receipt;assert.equal(concurrent[1].json().receipt.id,taken.id);assert.equal(taken.action,'take');
    check(await call(second,'POST',path,{...take,requestId:randomUUID()}),409);
    const complete={action:'complete',requestId:randomUUID(),expectedClaimVersion:claim.version,previousId:taken.id,reason:'Recorded next internal action for further review.'};
    check(await call(second,'POST',path,complete),403);
    const completed=check(await call(owner,'POST',path,complete),201).receipt;
    const returning={action:'return',requestId:randomUUID(),expectedClaimVersion:claim.version,previousId:completed.id,reason:'Additional details needed before triage is complete.'};
    check(await call(owner,'POST',path,returning),403);const returned=check(await call(second,'POST',path,returning),201).receipt;
    check(await call(owner,'POST',path,{...complete,requestId:randomUUID()}),409);
    const retake=check(await call(second,'POST',path,{...take,requestId:randomUUID(),previousId:returned.id,nextStep:'review_documents'}),201).receipt;
    const view=check(await call(second,'GET',path),200);assert.equal(view.state,'in_review');assert.equal(view.current.id,retake.id);assert.equal(view.canComplete,true);assert.equal(view.history.length,4);assert.equal(view.coverage,'undecided');assert.equal(view.dispatchRecorded,false);
    const workerView=await call(staff,'GET','/industry-operations');assert.doesNotMatch(workerView.body,/Investigate reported symptom|Additional details needed|construction_callback_triage/);
    const [original]=await db.select().from(items).where(eq(items.id,claim.id));assert.equal(original.status,'reported');assert.equal(original.version,claim.version);
    const visits=await db.execute<{count:string}>(sql`SELECT count(*) FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='permit-warranty' AND data->>'claimId'=${claim.id} AND item_type LIKE '%service_visit%'`);assert.equal(Number(visits.rows[0].count),0);
    const updated=check(await call(owner,'PATCH','/industry-operations/'+claim.id,{expectedVersion:claim.version,data:{due:'2027-01-06'}}),200);
    assert.ok(updated.version>claim.version);check(await call(second,'POST',path,{...complete,requestId:randomUUID(),previousId:retake.id}),409);
    const stale=check(await call(second,'GET',path),200);assert.equal(stale.state,'untriaged');assert.equal(stale.current,null);assert.equal(stale.history.length,4);
    const fresh=check(await call(second,'POST',path,{...take,requestId:randomUUID(),expectedClaimVersion:updated.version}),201).receipt;
    assert.notEqual(fresh.id,retake.id);
    const daily='/callback-triage-work',dailyBefore=await call(second,'GET',daily);
    assert.equal(dailyBefore.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(dailyBefore.body,/SYNTHETIC-PRIVATE|Investigate reported symptom/);
    assert.deepEqual(check(dailyBefore,200).work.map((r:any)=>[r.claimId,r.state,r.canComplete]),[[claim.id,'in_review',true]]);
    check(await call(staff,'GET',daily),404);assert.deepEqual(check(await call(foreign,'GET',daily),200).work,[]);
    const otherClaim=check(await call(owner,'POST','/industry-operations',{kind:'warranty',title:'Second synthetic callback',data:{projectId:otherJob.id,reported:'2026-12-28',due:'2027-01-07',contact:'SYNTHETIC-CONTACT',note:'SYNTHETIC-NOTE',resolution:''}}),201);
    const batchItems=[{projectId:job.id,claimId:claim.id,command:{...complete,requestId:randomUUID(),expectedClaimVersion:updated.version,previousId:fresh.id}},
     {projectId:otherJob.id,claimId:otherClaim.id,command:{...take,requestId:randomUUID(),expectedClaimVersion:otherClaim.version,reason:'Review second callback independently.'}}];
    check(await call(staff,'POST',daily+'/batch',{items:batchItems}),403);
    check(await call(second,'POST',daily+'/batch',{items:[batchItems[0],{...batchItems[1],command:{...batchItems[1].command,expectedClaimVersion:otherClaim.version+1}}]}),409);
    assert.equal(check(await call(second,'GET',path),200).state,'in_review');
    const savedBatch=check(await call(second,'POST',daily+'/batch',{items:batchItems}),201),replayBatch=check(await call(second,'POST',daily+'/batch',{items:batchItems}),200);
    assert.deepEqual(savedBatch.receipts.map((r:any)=>r.receipt.action),['complete','take']);
    assert.deepEqual(replayBatch.receipts.map((r:any)=>r.receipt),savedBatch.receipts.map((r:any)=>r.receipt));
    const current=check(await call(second,'GET',daily),200).work;assert.deepEqual(current.map((r:any)=>[r.claimId,r.state]),[[claim.id,'triaged'],[otherClaim.id,'in_review']]);
    const [untouched]=await db.select().from(items).where(eq(items.id,otherClaim.id));assert.equal(untouched.status,'reported');assert.equal(untouched.version,otherClaim.version);

  }finally{
    await app.close();
    if(tenant){await db.delete(activityFeed).where(eq(activityFeed.tenantId,tenant));await db.delete(items).where(eq(items.tenantId,tenant));}
    for(const u of users.reverse())await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);
  }
});
