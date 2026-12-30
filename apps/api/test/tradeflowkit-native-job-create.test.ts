process.env.SESSION_SECRET ||= 'operatoros-tradeflowkit-native-job-create-test-v1';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  tenantModules, tenantUserModuleAccess, tenantUsers, tradeflowkitJobs,
} from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

let app: any;
let ownerA: any;
let ownerB: any;
let viewer: any;
let moduleRow: any;
let signToken: typeof import('../src/lib/auth.js').signToken;

function headers(user: any, tenantId: string) {
  return {
    authorization: `Bearer ${signToken({
      userId: user.id, email: user.email, role: user.role,
      tokenVersion: user.tokenVersion, sessionType: 'platform',
    })}`,
    'x-tenant-id': tenantId,
  };
}

async function createApp(tradeflowOnly = false) {
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const instance = Fastify();
  await instance.register(cookie);
  if (tradeflowOnly) {
    const { registerTradeFlowKitRoutes } = await import('../src/routes/tradeflowkit-routes.js');
    await registerTradeFlowKitRoutes(instance);
  } else {
    const { registerModuleShellRoutes } = await import('../src/routes/module-shell-routes.js');
    await registerModuleShellRoutes(instance);
  }
  await instance.ready();
  return instance;
}

async function createCustomer(user: any, tenantId: string, name: string) {
  const response = await app.inject({
    method: 'POST', url: '/v1/modules/tradeflowkit/customers', headers: headers(user, tenantId),
    payload: { name, email: `${name.toLowerCase().replaceAll(' ', '-')}@example.com` },
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json();
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser(); ownerB = await createTestUser(); viewer = await createTestUser();
  moduleRow = await createTestModule('tradeflowkit');
  await db.insert(tenantUsers).values([{ tenantId: ownerA.currentTenantId, userId: viewer.id, role: 'viewer' }, { tenantId: ownerA.currentTenantId, userId: ownerB.id, role: 'member' }]);
  await db.insert(tenantModules).values([
    { tenantId: ownerA.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
    { tenantId: ownerB.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
  ]);
  await db.insert(tenantUserModuleAccess).values({
    tenantId: ownerA.currentTenantId, userId: viewer.id, moduleId: moduleRow.id, accessLevel: 'viewer',
  });
  app = await createApp();
});

after(async () => {
  if (app) await app.close();
  if (moduleRow) {
    try { await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.moduleId, moduleRow.id)); } catch {}
    try { await db.delete(tenantModules).where(eq(tenantModules.moduleId, moduleRow.id)); } catch {}
  }
  for (const user of [viewer, ownerA, ownerB]) if (user) await cleanupUser(user.id);
  if (moduleRow) await cleanupModule(moduleRow.id);
});

test('native customer job creation is exact, actor-bound, replay safe and tenant scoped', async () => {
  const tenant = ownerA.currentTenantId;
  const customer = await createCustomer(ownerA, tenant, 'Native Direct Customer');
  const path = '/v1/modules/tradeflowkit/jobs';
  const key = 'native-job-test-0001';
  const input = { customerId: customer.id, title: 'Direct service job', priority: 'normal' };
  const submit = (actor: any, scope: string, payload = input, requestKey: string | null = key) => app.inject({
    method: 'POST', url: path, headers: { ...headers(actor, scope), ...(requestKey ? { 'idempotency-key': requestKey } : {}) }, payload,
  });
  const viewerDenied = await submit(viewer, tenant);
  assert.equal(viewerDenied.statusCode, 403, viewerDenied.body);
  const outsider = await submit(ownerB, ownerB.currentTenantId);
  assert.equal(outsider.statusCode, 404, outsider.body);
  const [created, concurrent] = await Promise.all([submit(ownerA, tenant), submit(ownerA, tenant)]);
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(concurrent.statusCode, 201, concurrent.body);
  const job = created.json();
  assert.equal(concurrent.json().id, job.id);
  assert.equal(job.customerId, customer.id);
  assert.equal(job.title, input.title);
  assert.equal(job.version, 1);
  assert.ok(Number.isSafeInteger(job.number) && job.number > 0);
  const replay = await submit(ownerA, tenant);
  assert.equal(replay.statusCode, 201, replay.body);
  assert.equal(replay.json().id, job.id);
  const altered = await submit(ownerA, tenant, { ...input, title: 'Different title' });
  assert.equal(altered.statusCode, 409, altered.body);
  assert.equal(altered.json().code, 'IDEMPOTENCY_KEY_REUSE');
  const actorConflict = await submit(ownerB, tenant);
  assert.equal(actorConflict.statusCode, 409, actorConflict.body);
  assert.equal(actorConflict.json().code, 'IDEMPOTENCY_KEY_REUSE');
  const read = await app.inject({ method: 'GET', url: `${path}/${job.id}`, headers: headers(ownerA, tenant) });
  assert.equal(read.statusCode, 200, read.body);
  assert.equal(read.json().job.customerId, customer.id);
  assert.equal(read.json().job.id, job.id);
  assert.equal(read.json().job.title, input.title);
  const foreignRead = await app.inject({ method: 'GET', url: `${path}/${job.id}`, headers: headers(ownerB, ownerB.currentTenantId) });
  assert.equal(foreignRead.statusCode, 404, foreignRead.body);
  const rows = await db.select({ id: tradeflowkitJobs.id }).from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId, tenant), eq(tradeflowkitJobs.customerId, customer.id)));
  assert.deepEqual(rows.map(row => row.id), [job.id]);
  const audit = await db.execute(sql`select count(*)::int as count from activity_feed where tenant_id=${tenant} and entity_id=${job.id} and action='created'`);
  assert.equal(audit.rows[0].count, 1);
  const noKey = await submit(ownerA, tenant, { ...input, title: 'Legacy direct caller' }, null);
  assert.equal(noKey.statusCode, 201, noKey.body);
  assert.notEqual(noKey.json().id, job.id);
});


test('native dispatch assigns exact active team member and checks overlapping recorded appointments',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'Dispatch Customer'),base='/v1/modules/tradeflowkit/jobs';
 const create=async(title:string)=>{const r=await app.inject({method:'POST',url:base,headers:headers(ownerA,tenant),payload:{customerId:customer.id,title,priority:'normal'}});assert.equal(r.statusCode,201,r.body);const job=r.json();const scheduled=await app.inject({method:'PATCH',url:base+'/'+job.id,headers:headers(ownerA,tenant),payload:{expectedVersion:job.version,status:'scheduled'}});assert.equal(scheduled.statusCode,200,scheduled.body);return scheduled.json();};
 const first=await create('First dispatch job'),second=await create('Second dispatch job');
 const path=(job:any)=>base+'/'+job.id+'/dispatch',get=(job:any,user=ownerA,scope=tenant)=>app.inject({method:'GET',url:path(job),headers:headers(user,scope)}),post=(job:any,payload:object,user=ownerA,scope=tenant)=>app.inject({method:'POST',url:path(job),headers:headers(user,scope),payload});
 const roster=await get(first);assert.equal(roster.statusCode,200,roster.body);assert.ok(roster.json().team.some((m:any)=>m.id===ownerB.id));assert.ok(!roster.json().team.some((m:any)=>m.id===viewer.id));assert.equal((await get(first,viewer)).statusCode,403);assert.equal((await get(first,ownerB,ownerB.currentTenantId)).statusCode,404);
 const command={customerId:customer.id,expectedVersion:first.version,assignedToUserId:ownerB.id,scheduledStart:'2026-12-31T13:00:00.000Z',scheduledEnd:'2026-12-31T14:00:00.000Z',reviewed:true};
 assert.equal((await post(first,{...command,assignedToUserId:viewer.id})).statusCode,409);assert.equal((await post(first,command,viewer)).statusCode,403);assert.equal((await post(first,command,ownerB,ownerB.currentTenantId)).statusCode,404);
 const saved=await post(first,command);assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().assignedToUserId,ownerB.id);assert.equal(saved.json().status,'scheduled');assert.equal(saved.json().version,first.version+1);assert.equal((await post(first,command)).statusCode,409);assert.equal((await get(first)).json().scheduledStart,command.scheduledStart);
 const overlap=await post(second,{...command,expectedVersion:second.version});assert.equal(overlap.statusCode,409,overlap.body);assert.equal(overlap.json().code,'DISPATCH_SCHEDULE_CONFLICT');assert.equal(overlap.json().conflicts[0].id,first.id);
 const adjacent=await post(second,{...command,expectedVersion:second.version,scheduledStart:'2026-12-31T14:00:00.000Z',scheduledEnd:'2026-12-31T15:00:00.000Z'});assert.equal(adjacent.statusCode,200,adjacent.body);
 const audit=await db.execute(sql`select count(*)::int as count from activity_feed where tenant_id=${tenant} and entity_id=${first.id} and entity_type='tradeflowkit_job' and action='dispatch_updated'`);assert.equal(audit.rows[0].count,1);
 const unassigned=await create('Dispatch unscheduled job'),carry=await create('Dispatch carry-in job'),openEnded=await create('Dispatch open-ended job'),outside=await create('Dispatch outside day');
 for(const [j,start,end] of [[carry,'2026-12-30T23:00:00.000Z','2026-12-31T01:00:00.000Z'],[openEnded,'2026-12-31T15:00:00.000Z',null],[outside,'2027-01-01T00:00:00.000Z','2027-01-01T02:00:00.000Z']] as const){const p=await app.inject({method:'PATCH',url:base+'/'+j.id,headers:headers(ownerA,tenant),payload:{expectedVersion:j.version,scheduledStart:start,scheduledEnd:end}});assert.equal(p.statusCode,200,p.body);}
 const dayPath='/v1/modules/tradeflowkit/dispatch-day?from='+encodeURIComponent('2026-12-31T00:00:00.000Z')+'&through='+encodeURIComponent('2027-01-01T00:00:00.000Z');
 const board=await app.inject({method:'GET',url:dayPath,headers:headers(ownerA,tenant)});assert.equal(board.statusCode,200,board.body);const d=board.json();
 assert.ok([first.id,second.id,carry.id,openEnded.id].every(id=>d.scheduled.some((j:any)=>j.id===id)));assert.ok(!d.scheduled.some((j:any)=>j.id===outside.id));assert.ok(d.unscheduled.some((j:any)=>j.id===unassigned.id));assert.ok(d.scheduled.find((j:any)=>j.id===first.id).assigneeName);
 const foreignDay=await app.inject({method:'GET',url:dayPath,headers:headers(ownerB,ownerB.currentTenantId)});assert.equal(foreignDay.statusCode,200,foreignDay.body);assert.ok(!foreignDay.json().scheduled.some((j:any)=>j.id===first.id));
 const taskResponse=await app.inject({method:'POST',url:base+'/'+first.id+'/tasks',headers:headers(ownerA,tenant),payload:{title:'Inspect actual equipment',priority:'normal',assignedToUserId:ownerB.id}});assert.equal(taskResponse.statusCode,201,taskResponse.body);const task=taskResponse.json();
 const startPath=base+'/'+first.id+'/field-start',startCall=(method:'GET'|'POST',user=ownerB,payload?:object,scope=tenant,path=startPath)=>app.inject({method,url:path,headers:headers(user,scope),...(payload?{payload}:{})});
 const basis=await startCall('GET');assert.equal(basis.statusCode,200,basis.body);assert.ok(basis.json().tasks.some((t:any)=>t.id===task.id));assert.equal((await startCall('GET',ownerA)).statusCode,404);
 const blockerPath=base+'/'+first.id+'/field-blocker',blocker={requestId:crypto.randomUUID(),jobVersion:saved.json().version,customerId:customer.id,scheduledStart:command.scheduledStart,scheduledEnd:command.scheduledEnd,category:'site_access',observation:'Arrived but site access was unavailable.',nextAction:'Dispatch should review the access arrangement.',reviewed:true};
 const blockerCall=(method:'GET'|'POST',actor=ownerB,payload?:object,scope=tenant,url=blockerPath)=>app.inject({method,url,headers:headers(actor,scope),...(payload?{payload}:{})});
 assert.equal((await blockerCall('POST',viewer,blocker)).statusCode,403);
 assert.equal((await blockerCall('POST',ownerA,blocker)).statusCode,409);
 assert.equal((await blockerCall('POST',ownerB,blocker,ownerB.currentTenantId)).statusCode,409);
 const blocked=await blockerCall('POST',ownerB,blocker);assert.equal(blocked.statusCode,201,blocked.body);const blockReceipt=blocked.json();
 assert.equal(blockReceipt.status,'scheduled');assert.equal(blockReceipt.category,'site_access');assert.equal(blockReceipt.newVersion,blocker.jobVersion+1);
 assert.deepEqual((await blockerCall('POST',ownerB,blocker)).json(),blockReceipt);
 assert.equal((await blockerCall('POST',ownerB,{...blocker,nextAction:'Different evidence'})).statusCode,409);
 assert.deepEqual((await blockerCall('GET',ownerB,undefined,tenant,blockerPath+'?requestId='+blocker.requestId)).json(),blockReceipt);
 assert.equal((await blockerCall('GET',ownerA,undefined,tenant,blockerPath+'?requestId='+blocker.requestId)).statusCode,404);
 const blockedDetail=(await app.inject({method:'GET',url:base+'/'+first.id,headers:headers(ownerB,tenant)})).json();
 assert.equal(blockedDetail.job.status,'scheduled');assert.equal(blockedDetail.job.scheduledStart,command.scheduledStart);assert.equal(blockedDetail.job.scheduledEnd,command.scheduledEnd);assert.ok(blockedDetail.job.internalNotes.includes(blocker.nextAction));assert.equal(blockedDetail.tasks.find((t:any)=>t.id===task.id).status,'todo');
 const blockedBoard=(await app.inject({method:'GET',url:dayPath,headers:headers(ownerA,tenant)})).json();assert.deepEqual(blockedBoard.scheduled.find((j:any)=>j.id===first.id).currentFieldBlocker,{receiptId:blockReceipt.receiptId,jobVersion:blockReceipt.newVersion,category:'site_access',recordedAt:blockReceipt.recordedAt});assert.equal(blockedBoard.scheduled.find((j:any)=>j.id===first.id).currentFieldBlocker.observation,undefined);
 const start={requestId:crypto.randomUUID(),jobVersion:blockReceipt.newVersion,customerId:customer.id,scheduledStart:command.scheduledStart,scheduledEnd:command.scheduledEnd,observation:'Arrived and verified equipment access',task:{id:task.id,version:task.version},reviewed:true};
 assert.equal((await startCall('POST',ownerB,{...start,jobVersion:blockedDetail.job.version-1})).statusCode,409);
 assert.equal((await startCall('POST',viewer,start)).statusCode,403);assert.equal((await startCall('POST',ownerA,start)).statusCode,409);assert.equal((await startCall('POST',ownerB,start,ownerB.currentTenantId)).statusCode,409);assert.equal((await startCall('POST',ownerB,{...start,task:{...start.task,version:99}})).statusCode,409);
 const result=await startCall('POST',ownerB,start);assert.equal(result.statusCode,201,result.body);assert.equal(result.json().task.newVersion,task.version+1);assert.equal((await startCall('POST',ownerB,{...start,observation:'Different arrival observation'})).statusCode,409);assert.deepEqual((await startCall('POST',ownerB,start)).json(),result.json());assert.deepEqual((await startCall('GET',ownerB,undefined,tenant,startPath+'?requestId='+start.requestId)).json(),result.json());
 const detail=(await app.inject({method:'GET',url:base+'/'+first.id,headers:headers(ownerB,tenant)})).json();assert.equal(detail.job.status,'in_progress');assert.equal(detail.job.version,start.jobVersion+1);assert.equal(detail.job.scheduledEnd,start.scheduledEnd);assert.ok(detail.job.internalNotes.includes(start.observation));assert.equal(detail.tasks.find((t:any)=>t.id===task.id).status,'in_progress');const resumedBoard=(await app.inject({method:'GET',url:dayPath,headers:headers(ownerA,tenant)})).json();assert.equal(resumedBoard.scheduled.find((j:any)=>j.id===first.id).currentFieldBlocker,null);const count=await db.execute(sql`select count(*)::int count from activity_feed where tenant_id=${tenant} and entity_id=${first.id} and action='reviewed_field_blocker'`);assert.equal(count.rows[0].count,1);


});

test('native reviewed closeout records exact completed work checklist and actor-bound original outcome',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'Closeout Customer'),base='/v1/modules/tradeflowkit/jobs';
 const created=await app.inject({method:'POST',url:base,headers:headers(ownerA,tenant),payload:{customerId:customer.id,title:'Closeout exact work',priority:'normal'}});assert.equal(created.statusCode,201,created.body);const id=created.json().id;
 const quotePath='/v1/modules/tradeflowkit/quotes',draft=await app.inject({method:'POST',url:quotePath,headers:headers(ownerA,tenant),payload:{customerId:customer.id,jobId:id,lineItems:[{description:'Accepted service',quantity:2,unitPriceCents:5000}],taxRateBps:500,discountCents:100}});assert.equal(draft.statusCode,201,draft.body);
 const sent=await app.inject({method:'POST',url:quotePath+'/'+draft.json().id+'/transition',headers:headers(ownerA,tenant),payload:{expectedVersion:draft.json().version,status:'sent'}});assert.equal(sent.statusCode,200,sent.body);
 const accepted=await app.inject({method:'POST',url:quotePath+'/'+draft.json().id+'/transition',headers:headers(ownerA,tenant),payload:{expectedVersion:sent.json().version,status:'accepted'}});assert.equal(accepted.statusCode,200,accepted.body);
 const open=await app.inject({method:'PATCH',url:base+'/'+id,headers:headers(ownerA,tenant),payload:{expectedVersion:2,status:'in_progress',internalNotes:'Original dispatch note'}});assert.equal(open.statusCode,200,open.body);
 const task=await app.inject({method:'POST',url:base+'/'+id+'/tasks',headers:headers(ownerA,tenant),payload:{title:'Verify completed work',priority:'normal'}});assert.equal(task.statusCode,201,task.body);
 const path=base+'/'+id+'/closeout',get=(actor=ownerA,scope=tenant,url=path)=>app.inject({method:'GET',url,headers:headers(actor,scope)}),post=(payload:object,actor=ownerA,scope=tenant)=>app.inject({method:'POST',url:path,headers:headers(actor,scope),payload});
 const first=(await get()).json();assert.equal(first.canClose,false);assert.equal(first.tasks.length,1);const commandId='00000000-0000-4000-8000-000000000271';
 assert.equal((await post({commandId,digest:first.digest,reviewed:true})).statusCode,409);
 const taskDone=await app.inject({method:'PATCH',url:'/v1/modules/tradeflowkit/tasks/'+task.json().id,headers:headers(ownerA,tenant),payload:{expectedVersion:task.json().version,status:'completed'}});assert.equal(taskDone.statusCode,200,taskDone.body);
 const current=(await get()).json();assert.equal(current.canClose,true);assert.notEqual(current.digest,first.digest);assert.equal((await post({commandId,digest:first.digest,reviewed:true})).statusCode,409);
 const command={commandId,digest:current.digest,reviewed:true,workSummary: 'Verified work completed; office review remaining.'};assert.equal((await post(command,viewer)).statusCode,403);assert.equal((await get(ownerB,ownerB.currentTenantId)).statusCode,404);
 const result=await post(command);assert.equal(result.statusCode,200,result.body);const saved=result.json();assert.equal(saved.status,'done');assert.equal(saved.newVersion,4);assert.match(saved.workSummaryDigest,/^[a-f0-9]{64}$/);assert.equal(saved.workSummary,undefined);assert.deepEqual(saved.taskBasis,[{id:task.json().id,version:taskDone.json().version,status:'completed'}]);
 assert.equal((await post({...command,workSummary:'Different claim must not be accepted'})).statusCode,409);const replay=await post(command);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json(),saved);
 const recovered=await get(ownerA,tenant,path+'?commandId='+commandId);assert.equal(recovered.statusCode,200,recovered.body);assert.deepEqual(recovered.json(),saved);
 assert.equal((await get(ownerB,tenant,path+'?commandId='+commandId)).statusCode,404);assert.equal((await post(command,ownerB,tenant)).statusCode,409);
 const native=await app.inject({method:'GET',url:base+'/'+id,headers:headers(ownerA,tenant)});assert.equal(native.json().job.status,'done');assert.match(native.json().job.internalNotes,/^Original dispatch note\n\nField work handoff/);assert.ok(native.json().job.internalNotes.endsWith(command.workSummary));
 const officePath=base+'/'+id+'/revenue-desk';const office=await get(ownerB,tenant,officePath);assert.equal(office.statusCode,200,office.body);assert.deepEqual(office.json().fieldCompletion,{receiptId:saved.receiptId,jobId:id,customerId:customer.id,jobVersion:saved.newVersion,completedAt:saved.completedAt,summary:command.workSummary,taskCount:1});assert.deepEqual(office.json().invoices,[]);assert.equal((await get(ownerB,ownerB.currentTenantId,officePath)).statusCode,404);
 // Same-revision corruption cannot turn ordinary job notes or changed work
 // into a verified completion. Readback never creates billing records.
 await db.execute(sql`update tradeflowkit_jobs set internal_notes='Tampered field handoff' where tenant_id=${tenant} and id=${id}`);assert.equal((await get(ownerA,tenant,officePath)).json().fieldCompletion,null);
 await db.execute(sql`update tradeflowkit_jobs set internal_notes=${native.json().job.internalNotes} where tenant_id=${tenant} and id=${id}`);assert.deepEqual((await get(ownerB,tenant,officePath)).json().fieldCompletion,office.json().fieldCompletion);
 const reviewPath=officePath+'/accepted-quote-review',quoteId=accepted.json().id,preview=await get(ownerB,tenant,reviewPath+'?quoteId='+quoteId);assert.equal(preview.statusCode,200,preview.body);const basis=preview.json();assert.equal(basis.totalCents,10400);assert.equal(basis.completionReceiptId,saved.receiptId);
 const requestId='00000000-0000-4000-8000-000000000272',officeCommand={requestId,quoteId,digest:basis.digest,reviewed:true},prepare=(payload:object,actor=ownerB,scope=tenant)=>app.inject({method:'POST',url:reviewPath,headers:headers(actor,scope),payload});
 assert.equal((await prepare(officeCommand,viewer)).statusCode,403);assert.equal((await prepare(officeCommand,ownerB,ownerB.currentTenantId)).statusCode,409);
 await db.execute(sql`update tradeflowkit_tasks set version=version+1 where tenant_id=${tenant} and id=${task.json().id}`);assert.equal((await get(ownerA,tenant,officePath)).json().fieldCompletion,null);assert.equal((await prepare(officeCommand)).statusCode,409);
 await db.execute(sql`update tradeflowkit_tasks set version=version-1 where tenant_id=${tenant} and id=${task.json().id}`);
 const prepared=await prepare(officeCommand);assert.equal(prepared.statusCode,201,prepared.body);const invoice=prepared.json();assert.equal(invoice.totalCents,10400);assert.equal(invoice.status,'draft');assert.equal(invoice.completionReceiptId,saved.receiptId);
 assert.deepEqual((await prepare(officeCommand)).json(),invoice);assert.deepEqual((await get(ownerB,tenant,reviewPath+'?requestId='+requestId)).json(),invoice);assert.equal((await get(ownerA,tenant,reviewPath+'?requestId='+requestId)).statusCode,404);
 assert.equal((await prepare({...officeCommand,requestId:'00000000-0000-4000-8000-000000000273'})).statusCode,409);
 const nativeInvoice=await db.execute(sql`select status,paid_cents,total_cents,sent_at,source_quote_id from tradeflowkit_invoices where tenant_id=${tenant} and id=${invoice.invoiceId}`);assert.deepEqual(nativeInvoice.rows,[{status:'draft',paid_cents:0,total_cents:10400,sent_at:null,source_quote_id:quoteId}]);
 const currentJob=await get(ownerA,tenant,base+'/'+id);assert.equal(currentJob.json().job.status,'done');assert.equal(currentJob.json().job.version,saved.newVersion);
 const invoicePath='/v1/modules/tradeflowkit/invoices/'+invoice.invoiceId,withdrawPath=invoicePath+'/field-draft-review';
 const changedCustomer=await createCustomer(ownerA,tenant,'Different recipient');
 const forbiddenEdit=await app.inject({method:'PATCH',url:invoicePath,headers:headers(ownerB,tenant),payload:{expectedVersion:1,customerId:changedCustomer.id,lineItems:[{description:'Different service',quantity:1,unitPriceCents:1}],taxRateBps:0,discountCents:0}});assert.equal(forbiddenEdit.statusCode,409,forbiddenEdit.body);assert.equal(forbiddenEdit.json().code,'FIELD_DRAFT_REVIEW_REQUIRED');
 assert.equal((await app.inject({method:'DELETE',url:invoicePath,headers:headers(ownerB,tenant),payload:{expectedVersion:1}})).statusCode,409);
 assert.equal((await app.inject({method:'POST',url:invoicePath+'/transition',headers:headers(ownerB,tenant),payload:{expectedVersion:1,status:'void'}})).statusCode,409);
 assert.equal((await app.inject({method:'POST',url:invoicePath+'/public-link',headers:headers(ownerB,tenant),payload:{}})).statusCode,409);
 const reviewed=await get(ownerB,tenant,withdrawPath+'?version=1');assert.equal(reviewed.statusCode,200,reviewed.body);const removal={requestId:'00000000-0000-4000-8000-000000000274',digest:reviewed.json().digest,version:1,reviewed:true,reason:'Office confirmed draft must be withdrawn before new review.'};
 const withdraw=(payload:object,actor=ownerB,scope=tenant)=>app.inject({method:'POST',url:withdrawPath,headers:headers(actor,scope),payload});
 assert.equal((await withdraw(removal,viewer)).statusCode,403);assert.equal((await withdraw(removal,ownerB,ownerB.currentTenantId)).statusCode,409);
 const withdrawn=await withdraw(removal);assert.equal(withdrawn.statusCode,201,withdrawn.body);assert.equal(withdrawn.json().status,'void');assert.deepEqual((await withdraw(removal)).json(),withdrawn.json());assert.deepEqual((await get(ownerB,tenant,withdrawPath+'?requestId='+removal.requestId)).json(),withdrawn.json());
 assert.equal((await app.inject({method:'POST',url:'/v1/modules/tradeflowkit/trash/invoices/'+invoice.invoiceId+'/restore',headers:headers(ownerB,tenant),payload:{expectedVersion:2}})).statusCode,409);
 const newDraft=await prepare({...officeCommand,requestId:'00000000-0000-4000-8000-000000000275'});assert.equal(newDraft.statusCode,201,newDraft.body);assert.notEqual(newDraft.json().invoiceId,invoice.invoiceId);
 const newPath='/v1/modules/tradeflowkit/invoices/'+newDraft.json().invoiceId;
 await db.execute(sql`update tradeflowkit_jobs set internal_notes='Tampered field handoff' where tenant_id=${tenant} and id=${id}`);
 assert.equal((await app.inject({method:'POST',url:newPath+'/transition',headers:headers(ownerB,tenant),payload:{expectedVersion:1,status:'sent'}})).statusCode,409);
 await db.execute(sql`update tradeflowkit_jobs set internal_notes=${native.json().job.internalNotes} where tenant_id=${tenant} and id=${id}`);
 const stillDraft=await db.execute(sql`select status,paid_cents,sent_at from tradeflowkit_invoices where id=${newDraft.json().invoiceId}`);assert.deepEqual(stillDraft.rows,[{status:'draft',paid_cents:0,sent_at:null}]);

 const count=await db.execute(sql`select count(*)::int as count from activity_feed where tenant_id=${tenant} and entity_id=${id} and action='reviewed_closeout'`);assert.equal(count.rows[0].count,1);
});

test('native exact sent quote follow-up creates one internal self-assigned task without delivery or billing',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'Internal Quote Client'),base='/v1/modules/tradeflowkit';
 const jobResponse=await app.inject({method:'POST',url:base+'/jobs',headers:headers(ownerA,tenant),payload:{customerId:customer.id,title:'Quote follow-up work',priority:'normal'}});assert.equal(jobResponse.statusCode,201,jobResponse.body);const job=jobResponse.json();
 const draft=await app.inject({method:'POST',url:base+'/quotes',headers:headers(ownerA,tenant),payload:{customerId:customer.id,jobId:job.id,lineItems:[{description:'Service quote',quantity:1,unitPriceCents:5000}]}});assert.equal(draft.statusCode,201,draft.body);const q=draft.json();
 const path=base+'/quotes/'+q.id+'/internal-followup',requestId='00000000-0000-4000-8000-000000004601',dueOn=new Date(Date.now()+86400000).toISOString().slice(0,10);
 const post=(payload:object,actor=ownerA,scope=tenant)=>app.inject({method:'POST',url:path,headers:headers(actor,scope),payload});const get=(actor=ownerA,scope=tenant)=>app.inject({method:'GET',url:path+'?requestId='+requestId,headers:headers(actor,scope)});
 const initial={requestId,version:q.version,customerId:customer.id,jobId:job.id,totalCents:q.totalCents,dueOn,reviewed:true};assert.equal((await post(initial)).statusCode,409);
 const sent=await app.inject({method:'POST',url:base+'/quotes/'+q.id+'/transition',headers:headers(ownerA,tenant),payload:{expectedVersion:q.version,status:'sent'}});assert.equal(sent.statusCode,200,sent.body);
 const current=sent.json(),command={...initial,version:current.version};
 assert.equal((await post(command,viewer)).statusCode,403);assert.equal((await post(command,ownerB,ownerB.currentTenantId)).statusCode,404);assert.equal((await post({...command,totalCents:1})).statusCode,409);
 const created=await post(command);assert.equal(created.statusCode,201,created.body);const receipt=created.json();assert.equal(receipt.assignedToUserId,ownerA.id);assert.equal(receipt.jobId,job.id);assert.equal(receipt.quoteId,q.id);
 const replay=await post(command);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json(),receipt);assert.deepEqual((await get()).json(),receipt);assert.equal((await get(ownerB,tenant)).statusCode,404);
 const duplicate=await post({...command,requestId:'00000000-0000-4000-8000-000000004602'});assert.equal(duplicate.statusCode,409,duplicate.body);assert.equal(duplicate.json().taskId,receipt.taskId);
 const native=await app.inject({method:'GET',url:base+'/jobs/'+job.id,headers:headers(ownerA,tenant)});assert.equal(native.statusCode,200,native.body);assert.equal(native.json().tasks.length,1);assert.equal(native.json().tasks[0].id,receipt.taskId);assert.equal(native.json().tasks[0].status,'todo');
 const quoteState=await db.execute(sql`select status,version,total_cents from tradeflowkit_quotes where id=${q.id}`);assert.deepEqual(quoteState.rows,[{status:'sent',version:current.version,total_cents:5000}]);
 const billed=await db.execute(sql`select count(*)::int count from tradeflowkit_invoices where tenant_id=${tenant} and source_quote_id=${q.id}`);assert.equal(billed.rows[0].count,0);
 const outcomePath=base+'/tasks/'+receipt.taskId+'/quote-followup-outcome',review=async(actor=ownerA,scope=tenant)=>app.inject({method:'GET',url:outcomePath,headers:headers(actor,scope)}),outcome=(payload:object,actor=ownerA,scope=tenant)=>app.inject({method:'POST',url:outcomePath,headers:headers(actor,scope),payload});
 const nativeTaskPath=base+'/tasks/'+receipt.taskId;
 const originalTask=(await app.inject({method:'GET',url:nativeTaskPath,headers:headers(ownerA,tenant)})).json();
 for(const payload of [{expectedVersion:originalTask.version,status:'completed'},{expectedVersion:originalTask.version,dueAt:new Date(Date.now()+7*86400000).toISOString()},{expectedVersion:originalTask.version,assignedToUserId:ownerB.id}]){
  const bypass=await app.inject({method:'PATCH',url:nativeTaskPath,headers:headers(ownerA,tenant),payload});assert.equal(bypass.statusCode,409,bypass.body);assert.equal(bypass.json().code,'QUOTE_FOLLOWUP_REVIEW_REQUIRED');
 }
 const archive=await app.inject({method:'DELETE',url:nativeTaskPath,headers:headers(ownerA,tenant),payload:{expectedVersion:originalTask.version}});assert.equal(archive.statusCode,409,archive.body);assert.equal(archive.json().code,'QUOTE_FOLLOWUP_REVIEW_REQUIRED');
 assert.deepEqual((await app.inject({method:'GET',url:nativeTaskPath,headers:headers(ownerA,tenant)})).json(),originalTask);
 const ordinary=await app.inject({method:'POST',url:base+'/jobs/'+job.id+'/tasks',headers:headers(ownerA,tenant),payload:{title:'Ordinary task remains editable',priority:'normal'}});assert.equal(ordinary.statusCode,201,ordinary.body);
 const ordinaryPath=base+'/tasks/'+ordinary.json().id,ordinaryDone=await app.inject({method:'PATCH',url:ordinaryPath,headers:headers(ownerA,tenant),payload:{expectedVersion:ordinary.json().version,status:'completed'}});assert.equal(ordinaryDone.statusCode,200,ordinaryDone.body);
 assert.equal((await app.inject({method:'DELETE',url:ordinaryPath,headers:headers(ownerA,tenant),payload:{expectedVersion:ordinaryDone.json().version}})).statusCode,200);
 const firstReview=await review();assert.equal(firstReview.statusCode,200,firstReview.body);const firstBasis=firstReview.json();assert.equal(firstBasis.canReschedule,true);assert.equal(firstBasis.canComplete,false);
 assert.equal((await review(ownerB,tenant)).statusCode,404);assert.equal((await review(ownerB,ownerB.currentTenantId)).statusCode,404);assert.equal((await review(viewer)).statusCode,403);
 const actionId='00000000-0000-4000-8000-000000004603',rescheduledDue=new Date(Date.now()+2*86400000).toISOString().slice(0,10),reschedule={requestId:actionId,digest:firstBasis.digest,action:'reschedule',dueOn:rescheduledDue,observation:'Reviewed current sent quote; decision not recorded.',reviewed:true};
 assert.equal((await outcome({...reschedule,action:'complete',dueOn:null})).statusCode,409);const moved=await outcome(reschedule);assert.equal(moved.statusCode,201,moved.body);assert.equal(moved.json().dueOn,rescheduledDue);assert.equal(moved.json().newVersion,2);
 assert.deepEqual((await outcome(reschedule)).json(),moved.json());const movedRead=await app.inject({method:'GET',url:outcomePath+'?requestId='+actionId,headers:headers(ownerA,tenant)});assert.deepEqual(movedRead.json(),moved.json());
 const accepted=await app.inject({method:'POST',url:base+'/quotes/'+q.id+'/transition',headers:headers(ownerA,tenant),payload:{expectedVersion:current.version,status:'accepted'}});assert.equal(accepted.statusCode,200,accepted.body);
 const lastBasis=(await review()).json();assert.equal(lastBasis.canReschedule,false);assert.equal(lastBasis.canComplete,true);
 assert.equal((await outcome({...reschedule,requestId:'00000000-0000-4000-8000-000000004604'})).statusCode,409);
 const completion={requestId:'00000000-0000-4000-8000-000000004605',digest:lastBasis.digest,action:'complete',dueOn:null,observation:'Reviewed independently recorded accepted quote; close internal review.',reviewed:true};
 const done=await outcome(completion);assert.equal(done.statusCode,201,done.body);assert.equal(done.json().status,'completed');assert.equal(done.json().newVersion,3);
 const taskDetail=await app.inject({method:'GET',url:base+'/tasks/'+receipt.taskId,headers:headers(ownerA,tenant)});assert.equal(taskDetail.json().status,'completed');assert.equal(taskDetail.json().version,3);

});

test('native assigned work board starts blocks and completes exact tasks only after prerequisite work',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'My Work Client'),base='/v1/modules/tradeflowkit';
 const create=await app.inject({method:'POST',url:base+'/jobs',headers:headers(ownerA,tenant),payload:{customerId:customer.id,title:'Assigned field work',priority:'normal'}});assert.equal(create.statusCode,201,create.body);const job=create.json();
 const makeTask=async(title:string,user=ownerA)=>{const r=await app.inject({method:'POST',url:base+'/jobs/'+job.id+'/tasks',headers:headers(ownerA,tenant),payload:{title,assignedToUserId:user.id,priority:'high'}});assert.equal(r.statusCode,201,r.body);return r.json();};
 const pre=await makeTask('Prerequisite'),task=await makeTask('Actual field service'),otherTask=await makeTask('Colleague task',ownerB);
 const dep=await app.inject({method:'POST',url:base+'/tasks/'+task.id+'/dependencies',headers:headers(ownerA,tenant),payload:{dependsOnTaskId:pre.id}});assert.equal(dep.statusCode,201,dep.body);
 const board=async(actor=ownerA,scope=tenant)=>app.inject({method:'GET',url:base+'/my-work',headers:headers(actor,scope)}),path=base+'/tasks/'+task.id+'/my-work-action';
 const d=(await board()).json();assert.ok(d.rows.some((r:any)=>r.id===task.id&&!r.dependenciesReady));assert.ok(!d.rows.some((r:any)=>r.id===otherTask.id));assert.ok((await board(ownerB,tenant)).json().rows.some((r:any)=>r.id===otherTask.id));
 const actionId='00000000-0000-4000-8000-000000005101',command={requestId:actionId,taskVersion:1,taskStatus:'todo',jobId:job.id,jobVersion:job.version,customerId:customer.id,action:'begin',observation:'Physically reviewed assigned task progress.',reviewed:true};
 const post=(payload:object,actor=ownerA,scope=tenant)=>app.inject({method:'POST',url:path,headers:headers(actor,scope),payload});assert.equal((await post(command)).statusCode,409);assert.equal((await post(command,ownerB,tenant)).statusCode,404);assert.equal((await post(command,viewer)).statusCode,403);
 const blocked=await post({...command,action:'block'});assert.equal(blocked.statusCode,201,blocked.body);assert.equal(blocked.json().status,'blocked');
 const prerequisite=await app.inject({method:'PATCH',url:base+'/tasks/'+pre.id,headers:headers(ownerA,tenant),payload:{expectedVersion:1,status:'completed'}});assert.equal(prerequisite.statusCode,200,prerequisite.body);
 const start={...command,requestId:'00000000-0000-4000-8000-000000005102',taskVersion:2,taskStatus:'blocked'};const started=await post(start);assert.equal(started.statusCode,201,started.body);assert.equal(started.json().status,'in_progress');
 const done={...command,requestId:'00000000-0000-4000-8000-000000005103',taskVersion:3,taskStatus:'in_progress',action:'complete'};const completed=await post(done);assert.equal(completed.statusCode,201,completed.body);assert.equal(completed.json().newVersion,4);assert.equal(completed.json().status,'completed');assert.deepEqual((await post(done)).json(),completed.json());
 const recovered=await app.inject({method:'GET',url:path+'?requestId='+done.requestId,headers:headers(ownerA,tenant)});assert.deepEqual(recovered.json(),completed.json());assert.ok(!(await board()).json().rows.some((r:any)=>r.id===task.id));
 const native=await app.inject({method:'GET',url:base+'/tasks/'+task.id,headers:headers(ownerA,tenant)});assert.equal(native.json().status,'completed');assert.ok(native.json().completedAt);
});
test('native exact job revenue desk creates one reviewed multi-line draft without changing job or payments',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'Reviewed revenue customer'),other=await createCustomer(ownerB,ownerB.currentTenantId,'Other revenue customer');
 const job=(await app.inject({method:'POST',url:'/v1/modules/tradeflowkit/jobs',headers:{...headers(ownerA,tenant),'idempotency-key':'revenue-job-create-1'},payload:{customerId:customer.id,title:'Retained native job',priority:'normal'}})).json();
 const path='/v1/modules/tradeflowkit/jobs/'+job.id+'/revenue-desk';
 const local=await app.inject({method:'POST',url:'/v1/modules/tradeflowkit/jobs/'+job.id+'/tasks',headers:headers(ownerA,tenant),payload:{title:'Labor scope',description:'Internal private work description',priority:'normal'}});
 assert.equal(local.statusCode,201,local.body);
 const otherJob=(await app.inject({method:'POST',url:'/v1/modules/tradeflowkit/jobs',headers:{...headers(ownerA,tenant),'idempotency-key':'revenue-other-job-create-1'},payload:{customerId:customer.id,title:'Other native job',priority:'normal'}})).json();
 const unrelated=await app.inject({method:'POST',url:'/v1/modules/tradeflowkit/jobs/'+otherJob.id+'/tasks',headers:headers(ownerA,tenant),payload:{title:'Unrelated job work',priority:'normal'}});
 assert.equal(unrelated.statusCode,201,unrelated.body);
 const command={requestId:crypto.randomUUID(),customerId:customer.id,jobVersion:job.version,lineItems:[{description:'Labor',quantity:2,unitPriceCents:1500},{description:'Materials',quantity:1,unitPriceCents:400}],taxRateBps:500,notes:'Reviewed draft only',reviewed:true};
 const call=(user:any,scope:string,method:'GET'|'POST',url=path,payload?:unknown)=>app.inject({method,url,headers:headers(user,scope),...(payload?{payload}:{})});
 assert.equal((await call(viewer,tenant,'POST',path,command)).statusCode,403);
 assert.equal((await call(ownerB,ownerB.currentTenantId,'GET')).statusCode,404);
 assert.equal((await call(ownerA,tenant,'POST',path,{...command,customerId:other.id})).statusCode,409);
 assert.equal((await call(ownerA,tenant,'POST',path,{...command,jobVersion:99})).statusCode,409);
 const [created,duplicate]=await Promise.all([call(ownerA,tenant,'POST',path,command),call(ownerA,tenant,'POST',path,command)]);
 assert.ok([200,201].includes(created.statusCode),created.body);assert.ok([200,201].includes(duplicate.statusCode),duplicate.body);
 const receipt=created.json();assert.equal(receipt.quoteId,duplicate.json().quoteId);assert.equal(receipt.totalCents,3570);assert.equal(receipt.status,'draft');
 const recovered=await call(ownerA,tenant,'GET',path+'/receipt?requestId='+command.requestId);assert.equal(recovered.statusCode,200);assert.equal(recovered.json().quoteId,receipt.quoteId);
 const board=(await call(ownerA,tenant,'GET')).json();assert.equal(board.job.version,job.version);assert.equal(board.job.status,job.status);assert.equal(board.quotes.length,1);assert.equal(board.quotes[0].id,receipt.quoteId);assert.deepEqual(board.invoices,[]);assert.deepEqual(board.workItems,[{id:local.json().id,version:local.json().version,title:'Labor scope',status:local.json().status}]);assert.equal(board.workItemsTruncated,false);
});
test('native accepted quote execution handoff atomically creates actual scoped job tasks once',async()=>{
 const tenant=ownerA.currentTenantId,customer=await createCustomer(ownerA,tenant,'Accepted scope customer');
 const call=(method:'GET'|'POST',url:string,payload?:object,user=ownerA,scope=tenant)=>app.inject({method,url,headers:headers(user,scope),...(payload?{payload}:{})});
 const quoteBase='/v1/modules/tradeflowkit/quotes',items=[{description:'Replace filter',quantity:2,unitPriceCents:1500},{description:'Inspect system',quantity:1,unitPriceCents:400}];
 const created=await call('POST',quoteBase,{customerId:customer.id,lineItems:items});assert.equal(created.statusCode,201,created.body);let quote=created.json();
 const sent=await call('POST',quoteBase+'/'+quote.id+'/transition',{expectedVersion:quote.version,status:'sent'});assert.equal(sent.statusCode,200,sent.body);quote=sent.json();
 const accepted=await call('POST',quoteBase+'/'+quote.id+'/transition',{expectedVersion:quote.version,status:'accepted'});assert.equal(accepted.statusCode,200,accepted.body);quote=accepted.json();
 const linked=await call('POST',quoteBase+'/'+quote.id+'/job',{expectedVersion:quote.version,title:'Accepted native field work'});assert.equal(linked.statusCode,201,linked.body);const linkedJob=linked.json(),scheduledStart=new Date(Date.now()+3600000).toISOString(),scheduledEnd=new Date(Date.now()+7200000).toISOString();
 const dispatched=await call('POST','/v1/modules/tradeflowkit/jobs/'+linkedJob.id+'/dispatch',{customerId:customer.id,expectedVersion:linkedJob.version,assignedToUserId:ownerB.id,scheduledStart,scheduledEnd,reviewed:true});assert.equal(dispatched.statusCode,200,dispatched.body);const job={...linkedJob,version:dispatched.json().version};
 const path=quoteBase+'/'+quote.id+'/execution-handoff',command={requestId:crypto.randomUUID(),quoteVersion:quote.version+1,jobId:job.id,jobVersion:job.version,customerId:customer.id,totalCents:3400,lines:items.map((l,i)=>({...l,ordinal:i+1,title:i?'Inspect and verify operation':'Install two replacement filters'})),assignSelf:false,reviewed:true,jobAssignment:{assignedToUserId:ownerB.id,dueAt:scheduledEnd}};
 assert.equal((await call('POST',path,command,viewer)).statusCode,403);assert.equal((await call('POST',path,command,ownerB,ownerB.currentTenantId)).statusCode,409);
 assert.equal((await call('POST',path,{...command,jobVersion:99})).statusCode,409);assert.equal((await call('POST',path,{...command,lines:[command.lines[0],{...command.lines[1],quantity:2}]})).statusCode,409);
 assert.equal((await call('POST',path,{...command,jobAssignment:{assignedToUserId:ownerA.id,dueAt:scheduledEnd}})).statusCode,409);assert.equal((await call('POST',path,{...command,jobAssignment:{assignedToUserId:ownerB.id,dueAt:scheduledStart}})).statusCode,409);
 const [a,b]=await Promise.all([call('POST',path,command),call('POST',path,command)]);assert.ok([200,201].includes(a.statusCode),a.body);assert.ok([200,201].includes(b.statusCode),b.body);const result=a.json();assert.deepEqual(result,b.json());assert.equal(result.tasks.length,2);assert.equal(result.assignedToUserId,ownerB.id);assert.equal(result.dueAt,scheduledEnd);
 assert.equal((await call('POST',path,{...command,requestId:crypto.randomUUID()})).statusCode,409);
 const read=await call('GET',path+'?requestId='+command.requestId);assert.equal(read.statusCode,200);assert.deepEqual(read.json(),result);
 const detail=(await call('GET','/v1/modules/tradeflowkit/jobs/'+job.id)).json();assert.equal(detail.job.version,job.version);assert.equal(detail.job.status,job.status);const tasks=detail.tasks.filter((t:any)=>result.tasks.some((r:any)=>r.id===t.id));assert.equal(tasks.length,2);assert.ok(tasks.every((t:any)=>t.assignedToUserId===ownerB.id&&t.dueAt===scheduledEnd));assert.equal(detail.job.assignedToUserId,ownerB.id);
});
