process.env.SESSION_SECRET ||= 'operatoros-techdeck-ops-test-v1';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {randomUUID} from 'node:crypto';
import { db } from '../src/db.js';
import {
  activityFeed,
  modules,
  techdeckAssets,
  techdeckRunbooks,
  tenantModules,
  tenantUserModuleAccess,
  tenantUsers,
} from '../src/schema.js';
import {
  cleanupModule,
  cleanupUser,
  createTestModule,
  createTestUser,
  ensureSchemaReady,
} from './_setup.js';

let app: any;
let ownerA: any;
let ownerB: any;
let member: any;
let viewer: any;
let moduleRow: any;
let moduleCreated = false;
let signToken: typeof import('../src/lib/auth.js').signToken;

function headers(user: any, tenantId: string) {
  return {
    authorization: `Bearer ${signToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion,
      sessionType: 'platform',
    })}`,
    'x-tenant-id': tenantId,
  };
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  member = await createTestUser();
  viewer = await createTestUser();
  [moduleRow] = await db.select().from(modules).where(eq(modules.slug, 'techdeck')).limit(1);
  if (!moduleRow) { moduleRow = await createTestModule('techdeck'); moduleCreated = true; }

  await db.insert(tenantUsers).values([
    { tenantId: ownerA.currentTenantId, userId: member.id, role: 'member' },
    { tenantId: ownerA.currentTenantId, userId: viewer.id, role: 'viewer' },
  ]);
  await db.insert(tenantModules).values([
    { tenantId: ownerA.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
    { tenantId: ownerB.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
  ]);
  await db.insert(tenantUserModuleAccess).values([
    { tenantId: ownerA.currentTenantId, userId: member.id, moduleId: moduleRow.id, accessLevel: 'user' },
    { tenantId: ownerA.currentTenantId, userId: viewer.id, moduleId: moduleRow.id, accessLevel: 'viewer' },
  ]);

  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerModuleShellRoutes } = await import('../src/routes/module-shell-routes.js');
  app = Fastify();
  await app.register(cookie);
  await registerModuleShellRoutes(app);
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  if (ownerA) {
    try { await db.delete(activityFeed).where(eq(activityFeed.tenantId, ownerA.currentTenantId)); } catch {}
    try { await db.delete(techdeckAssets).where(eq(techdeckAssets.tenantId, ownerA.currentTenantId)); } catch {}
    try { await db.delete(techdeckRunbooks).where(eq(techdeckRunbooks.tenantId, ownerA.currentTenantId)); } catch {}
  }
  if (moduleRow) {
    const tenantIds = [ownerA.currentTenantId, ownerB.currentTenantId];
    try { await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.moduleId, moduleRow.id), inArray(tenantUserModuleAccess.tenantId, tenantIds))); } catch {}
    try { await db.delete(tenantModules).where(and(eq(tenantModules.moduleId, moduleRow.id), inArray(tenantModules.tenantId, tenantIds))); } catch {}
  }
  for (const user of [viewer, member, ownerA, ownerB]) if (user) await cleanupUser(user.id);
  if (moduleRow && moduleCreated) await cleanupModule(moduleRow.id);
});

test('TechDeck asset posture is versioned, tenant-isolated, and derives health alerts', async () => {
  const authorityInjection = await app.inject({
    method: 'POST',
    url: '/v1/modules/techdeck/assets',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { name: 'Injected asset', tenantId: ownerB.currentTenantId },
  });
  assert.equal(authorityInjection.statusCode, 400, authorityInjection.body);
  assert.equal(authorityInjection.json().code, 'SERVER_OWNED_FIELD');

  const create = await app.inject({
    method: 'POST',
    url: '/v1/modules/techdeck/assets',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      name: 'Core firewall',
      type: 'network',
      hostname: 'edge-fw-01',
      health: 'critical',
      notes: 'WAN failover is degraded',
    },
  });
  assert.equal(create.statusCode, 201, create.body);
  const asset = create.json();
  assert.equal(asset.version, 1);
  assert.equal(asset.tenantId, ownerA.currentTenantId);

  const foreignOps = await app.inject({
    method: 'GET', url: '/v1/modules/techdeck/ops',
    headers: headers(ownerB, ownerB.currentTenantId),
  });
  assert.equal(foreignOps.statusCode, 200, foreignOps.body);
  assert.equal(foreignOps.json().assets.length, 0);
  assert.equal(foreignOps.json().alerts.length, 0);

  const ops = await app.inject({
    method: 'GET', url: '/v1/modules/techdeck/ops',
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(ops.statusCode, 200, ops.body);
  assert.equal(ops.json().executionEnabled, false);
  assert.equal(ops.json().alerts.length, 1);
  assert.equal(ops.json().alerts[0].assetId, asset.id);

  const update = await app.inject({
    method: 'PATCH', url: `/v1/modules/techdeck/assets/${asset.id}`,
    headers: headers(member, ownerA.currentTenantId),
    payload: { expectedVersion: 1, health: 'healthy', lastSeenAt: '2026-07-14T16:00:00.000Z' },
  });
  assert.equal(update.statusCode, 200, update.body);
  assert.equal(update.json().version, 2);
  assert.equal(update.json().health, 'healthy');

  const stale = await app.inject({
    method: 'PATCH', url: `/v1/modules/techdeck/assets/${asset.id}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: 1, health: 'offline' },
  });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().code, 'ASSET_VERSION_CONFLICT');

  const viewerRead = await app.inject({
    method: 'GET', url: '/v1/modules/techdeck/ops',
    headers: headers(viewer, ownerA.currentTenantId),
  });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  const viewerWrite = await app.inject({
    method: 'POST', url: '/v1/modules/techdeck/assets',
    headers: headers(viewer, ownerA.currentTenantId),
    payload: { name: 'Unauthorized endpoint' },
  });
  assert.equal(viewerWrite.statusCode, 403, viewerWrite.body);
});

test('TechDeck runbooks require tenant-admin approval and never expose an execution route', async () => {
  const scriptText = 'Get-Service | Where-Object Status -eq Stopped # unique-secret-marker';
  const create = await app.inject({
    method: 'POST', url: '/v1/modules/techdeck/runbooks',
    headers: headers(member, ownerA.currentTenantId),
    payload: {
      name: 'Stopped service inventory',
      platform: 'powershell',
      purpose: 'Review stopped Windows services before an approved maintenance window.',
      scriptText,
      riskLevel: 'low',
    },
  });
  assert.equal(create.statusCode, 201, create.body);
  const runbook = create.json();
  assert.equal(runbook.status, 'draft');
  assert.equal(runbook.version, 1);

  const memberApproval = await app.inject({
    method: 'POST', url: `/v1/modules/techdeck/runbooks/${runbook.id}/approve`,
    headers: headers(member, ownerA.currentTenantId),
    payload: { expectedVersion: 1 },
  });
  assert.equal(memberApproval.statusCode, 403, memberApproval.body);
  assert.equal(memberApproval.json().code, 'TENANT_ROLE_INSUFFICIENT');

  const approval = await app.inject({
    method: 'POST', url: `/v1/modules/techdeck/runbooks/${runbook.id}/approve`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: 1 },
  });
  assert.equal(approval.statusCode, 200, approval.body);
  assert.equal(approval.json().status, 'approved');
  assert.equal(approval.json().approvedByUserId, ownerA.id);
  assert.equal(approval.json().version, 2);

  const events = await db.select().from(activityFeed).where(and(
    eq(activityFeed.tenantId, ownerA.currentTenantId),
    eq(activityFeed.entityId, runbook.id),
  ));
  assert.ok(events.length >= 2);
  assert.equal(JSON.stringify(events).includes('unique-secret-marker'), false);

  const routes = readFileSync(new URL('../src/routes/module-shell-routes.ts', import.meta.url), 'utf8');
  assert.equal(routes.includes('/v1/modules/techdeck/runbooks/:id/execute'), false);
  const execute = await app.inject({
    method: 'POST', url: `/v1/modules/techdeck/runbooks/${runbook.id}/execute`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: 2 },
  });
  assert.equal(execute.statusCode, 404);
});


test('native TechDeck reviewed dispatch assigns exact eligible technician without changing SLA or status',async()=>{
 const tenant=ownerA.currentTenantId,root='/v1/modules/techdeck';
 const call=(method:string,path:string,actor:any,payload?:unknown)=>app.inject({method,url:root+path,headers:headers(actor,actor===ownerB?ownerB.currentTenantId:tenant),...(payload===undefined?{}:{payload})});
 const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const ticket=check(await call('POST','/tickets',ownerA,{title:'Synthetic service dispatch',priority:'high',responseDeadline:'2090-01-01T10:00:00.000Z',resolutionDeadline:'2090-01-01T18:00:00.000Z'}),201);
 try{
  const response=await call('GET','/dispatch/assignees',ownerA),roster=check(response,200);
  assert.equal(response.headers['cache-control'],'private, no-store');assert.equal(roster.tenantId,tenant);
  assert.ok(roster.assignees.some((r:any)=>r.id===member.id));assert.ok(!roster.assignees.some((r:any)=>[viewer.id,ownerB.id].includes(r.id)));
  check(await call('GET','/dispatch/assignees',member),403);check(await call('GET','/dispatch/assignees',viewer),403);
  const foreign=check(await call('GET','/dispatch/assignees',ownerB),200);assert.ok(!foreign.assignees.some((r:any)=>r.id===member.id));
  const command=randomUUID(),path='/tickets/'+ticket.id+'/dispatch/'+command,input={expectedVersion:ticket.version,expectedAssigneeId:null,assignedToUserId:member.id,reason:'Assign available support technician',reviewed:true};
  check(await call('PUT',path,member,input),403);check(await call('PUT',path,ownerB,input),404);
  check(await call('PUT',path,ownerA,{...input,assignedToUserId:viewer.id}),409);
  check(await call('PUT',path,ownerA,{...input,assignedToUserId:ownerB.id}),409);
  check(await call('PUT',path,ownerA,{...input,expectedVersion:2}),409);
  const saved=check(await call('PUT',path,ownerA,input),201);
  assert.equal(saved.commandId,command);assert.equal(saved.actorId,ownerA.id);assert.equal(saved.version,ticket.version+1);assert.deepEqual(saved.input,input);
  const current=check(await call('GET','/tickets/'+ticket.id,ownerA),200);
  assert.equal(current.assignedToUserId,member.id);assert.equal(current.status,ticket.status);assert.equal(current.priority,ticket.priority);
  assert.equal(current.responseDeadline,ticket.responseDeadline);assert.equal(current.resolutionDeadline,ticket.resolutionDeadline);
  assert.deepEqual(check(await call('PUT',path,ownerA,input),200),saved);
  check(await call('PUT',path,ownerA,{...input,reason:'Different decision'}),409);
  check(await call('PUT','/tickets/'+ticket.id+'/dispatch/'+randomUUID(),ownerA,input),409);
  const updated=check(await call('PATCH','/tickets/'+ticket.id+'/status',member,{status:'in_progress'}),200);
  assert.equal(updated.version,ticket.version+2);
  assert.deepEqual(check(await call('PUT',path,ownerA,input),200),saved);
  const latest=check(await call('GET','/tickets/'+ticket.id,ownerA),200);assert.equal(latest.status,'in_progress');assert.equal(latest.assignedToUserId,member.id);
  const audit=(await db.execute(sql`SELECT count(*)::int n FROM activity_feed WHERE tenant_id=${tenant} AND entity_id=${ticket.id} AND metadata->>'dispatchCommandId'=${command}`)).rows[0];
  assert.equal(audit.n,1);
 }finally{
  await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='private_techdeck_ticket_dispatch_v1' AND data->>'ticketId'=${ticket.id}`);
  await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${tenant} AND id=${ticket.id}`);
 }
});

test('native TechDeck completed work records exact non-billable time and internal note once',async()=>{
 const tenant=ownerA.currentTenantId,root='/v1/modules/techdeck';
 const call=(method:string,path:string,actor:any,payload?:unknown)=>app.inject({method,url:root+path,headers:headers(actor,actor===ownerB?ownerB.currentTenantId:tenant),...(payload===undefined?{}:{payload})});
 const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const initial=check(await call('POST','/tickets',ownerA,{title:'Synthetic completed work',priority:'high',assignedToUserId:member.id}),201);
 const command=randomUUID(),path='/tickets/'+initial.id+'/work-log/'+command;
 const work={expectedVersion:initial.version,workedAt:new Date(Date.now()-3600000).toISOString(),minutes:25,note:'Inspected synthetic device and validated local outcome.',reviewed:true};
 try{
  check(await call('PUT',path,viewer,work),403);check(await call('PUT',path,ownerB,work),404);
  check(await call('PUT',path,ownerA,work),409);check(await call('PUT',path,member,{...work,expectedVersion:initial.version+1}),409);
  const saved=check(await call('PUT',path,member,work),201);
  assert.equal(saved.actorId,member.id);assert.equal(saved.ticketId,initial.id);assert.equal(saved.commandId,command);
  const rows=(await db.execute(sql`SELECT c.body,e.minutes,e.billable FROM techdeck_ticket_comments c JOIN techdeck_time_entries e ON e.tenant_id=c.tenant_id AND e.ticket_id=c.ticket_id
   WHERE c.tenant_id=${tenant} AND c.id=${saved.commentId} AND e.id=${saved.timeEntryId}`)).rows;
  assert.deepEqual(rows,[{body:work.note,minutes:25,billable:false}]);
  const current=check(await call('GET','/tickets/'+initial.id,member),200);
  assert.equal(current.version,initial.version);assert.equal(current.status,initial.status);
  check(await call('PATCH','/tickets/'+initial.id+'/status',member,{status:'in_progress'}),200);
  assert.deepEqual(check(await call('PUT',path,member,work),200),saved);
  check(await call('PUT',path,member,{...work,minutes:26}),409);
  const copies=(await db.execute(sql`SELECT (SELECT count(*)::int FROM techdeck_time_entries WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS time,
    (SELECT count(*)::int FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS notes`)).rows[0];
  assert.deepEqual(copies,{time:1,notes:1});
  const after=check(await call('GET','/tickets/'+initial.id,member),200),evidencePath='/tickets/'+initial.id+'/work-evidence?version='+after.version;
  const evidence=check(await call('GET',evidencePath,member),200);assert.equal(evidence.nonBillableMinutes,25);assert.equal(evidence.lines.length,1);assert.deepEqual(evidence.lines[0],{receiptId:command,commentId:saved.commentId,timeEntryId:saved.timeEntryId,workedAt:work.workedAt,minutes:25,note:work.note,recordedAt:saved.recordedAt});assert.deepEqual(check(await call('GET',evidencePath,ownerA),200),evidence);
  check(await call('GET',evidencePath,viewer),403);check(await call('GET',evidencePath,ownerB),404);check(await call('GET',evidencePath.replace('version='+after.version,'version='+initial.version),member),409);
  await db.execute(sql`UPDATE techdeck_ticket_comments SET body='Altered source note' WHERE tenant_id=${tenant} AND id=${saved.commentId}`);check(await call('GET',evidencePath,ownerA),409);
  await db.execute(sql`UPDATE techdeck_ticket_comments SET body=${work.note} WHERE tenant_id=${tenant} AND id=${saved.commentId}`);assert.deepEqual(check(await call('GET',evidencePath,ownerA),200),evidence);
  await db.execute(sql`UPDATE techdeck_time_entries SET minutes=26 WHERE tenant_id=${tenant} AND id=${saved.timeEntryId}`);check(await call('GET',evidencePath,member),409);
  await db.execute(sql`UPDATE techdeck_time_entries SET minutes=25 WHERE tenant_id=${tenant} AND id=${saved.timeEntryId}`);assert.deepEqual(check(await call('GET',evidencePath,member),200),evidence);
  const resolutionPath='/tickets/'+initial.id+'/reviewed-resolution/'+randomUUID(),resolution={expectedVersion:after.version,digest:evidence.digest,outcome:'Synthetic equipment issue corrected and normal function restored.',verification:'Observed the device function and confirmed the local test succeeded.',reviewed:true};
  check(await call('PUT',resolutionPath,viewer,resolution),403);check(await call('PUT',resolutionPath,ownerB,resolution),404);check(await call('PUT',resolutionPath,member,{...resolution,digest:'0'.repeat(64)}),409);
  const resolved=check(await call('PUT',resolutionPath,member,resolution),201);assert.equal(resolved.status,'resolved');assert.equal(resolved.newVersion,after.version+1);assert.equal(resolved.workEvidenceDigest,evidence.digest);assert.deepEqual(check(await call('GET',resolutionPath,member),200),resolved);assert.deepEqual(check(await call('PUT',resolutionPath,member,resolution),200),resolved);check(await call('GET',resolutionPath,ownerA),404);check(await call('PUT',resolutionPath,member,{...resolution,outcome:'Different actual outcome refused.'}),409);
  const final=check(await call('GET','/tickets/'+initial.id,member),200);assert.equal(final.status,'resolved');assert.equal(final.closedAt,null);assert.equal(final.resolvedAt,resolved.resolvedAt);assert.equal(final.version,resolved.newVersion);
  const finalCounts=(await db.execute(sql`SELECT (SELECT count(*)::int FROM techdeck_time_entries WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS time,(SELECT count(*)::int FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS notes`)).rows[0];assert.deepEqual(finalCounts,{time:1,notes:2});
  const reviewPath='/tickets/'+initial.id+'/resolution-review',review=check(await call('GET',reviewPath+'?version='+resolved.newVersion,ownerA),200);assert.equal(review.sourceReceiptId,resolved.receiptId);assert.equal(review.outcome,resolution.outcome);assert.equal(review.verification,resolution.verification);assert.equal(review.canReview,true);check(await call('GET',reviewPath+'?version='+resolved.newVersion,member),403);check(await call('GET',reviewPath+'?version='+resolved.newVersion,ownerB),404);
  const commandPath=reviewPath+'/'+randomUUID(),returnCommand={expectedVersion:resolved.newVersion,sourceReceiptId:resolved.receiptId,reviewDigest:review.reviewDigest,decision:'return_to_work',reason:'Independent review observed additional verification still needed.',reviewed:true};check(await call('PUT',commandPath,ownerA,{...returnCommand,reviewDigest:'0'.repeat(64)}),409);
  const returned=check(await call('PUT',commandPath,ownerA,returnCommand),201);assert.equal(returned.status,'in_progress');assert.equal(returned.priorResolvedAt,resolved.resolvedAt);assert.deepEqual(check(await call('GET',commandPath,ownerA),200),returned);assert.deepEqual(check(await call('PUT',commandPath,ownerA,returnCommand),200),returned);
  const active=check(await call('GET','/tickets/'+initial.id,member),200);assert.equal(active.status,'in_progress');assert.equal(active.resolvedAt,null);assert.equal(active.closedAt,null);const newEvidence=check(await call('GET','/tickets/'+initial.id+'/work-evidence?version='+active.version,member),200);
  const newCommand={expectedVersion:active.version,digest:newEvidence.digest,outcome:'Additional synthetic check completed and normal service confirmed.',verification:'Repeated independent-requested local test and observed stable operation.',reviewed:true};const again=check(await call('PUT','/tickets/'+initial.id+'/reviewed-resolution/'+randomUUID(),member,newCommand),201);const secondReview=check(await call('GET',reviewPath+'?version='+again.newVersion,ownerA),200);assert.equal(secondReview.sourceReceiptId,again.receiptId);assert.notEqual(secondReview.reviewDigest,review.reviewDigest);
  const closePath=reviewPath+'/'+randomUUID(),closeCommand={expectedVersion:again.newVersion,sourceReceiptId:again.receiptId,reviewDigest:secondReview.reviewDigest,decision:'close',reason:'Independently reviewed the final synthetic outcome and verification.',reviewed:true};check(await call('PUT',closePath,ownerA,{...closeCommand,sourceReceiptId:resolved.receiptId}),409);const closed=check(await call('PUT',closePath,ownerA,closeCommand),201);assert.equal(closed.status,'closed');assert.deepEqual(check(await call('GET',closePath,ownerA),200),closed);assert.deepEqual(check(await call('PUT',closePath,ownerA,closeCommand),200),closed);
  const closedTicket=check(await call('GET','/tickets/'+initial.id,member),200);assert.equal(closedTicket.status,'closed');assert.equal(closedTicket.resolvedAt,again.resolvedAt);assert.equal(closedTicket.closedAt,closed.recordedAt);const completeCounts=(await db.execute(sql`SELECT (SELECT count(*)::int FROM techdeck_time_entries WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS time,(SELECT count(*)::int FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${initial.id}) AS notes`)).rows[0];assert.deepEqual(completeCounts,{time:1,notes:5});

 }finally{
  await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='private_techdeck_ticket_work_log_v1' AND data->>'ticketId'=${initial.id}`);
  await db.execute(sql`DELETE FROM techdeck_time_entries WHERE tenant_id=${tenant} AND ticket_id=${initial.id}`);
  await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${tenant} AND id=${initial.id}`);
 }
});

test('native TechDeck assigned waiting follow-up creates current due work and immutable internal reason',async()=>{
 const tenant=ownerA.currentTenantId,root='/v1/modules/techdeck';
 const call=(method:string,path:string,actor:any,payload?:unknown)=>app.inject({method,url:root+path,headers:headers(actor,actor===ownerB?ownerB.currentTenantId:tenant),...(payload===undefined?{}:{payload})});
 const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const initial=check(await call('POST','/tickets',ownerA,{title:'Synthetic waiting follow-up',priority:'high',assignedToUserId:member.id,responseDeadline:'2090-01-01T10:00:00.000Z',resolutionDeadline:'2090-01-01T18:00:00.000Z'}),201);
 const command=randomUUID(),path='/tickets/'+initial.id+'/followup/'+command;
 const plan={expectedVersion:initial.version,expectedStatus:'open',dueAt:'2090-01-01T12:00:00.000Z',reason:'Waiting for synthetic device confirmation',reviewed:true};
 try{
  check(await call('PUT',path,viewer,plan),403);check(await call('PUT',path,ownerB,plan),404);check(await call('PUT',path,ownerA,plan),409);
  check(await call('PUT',path,member,{...plan,expectedVersion:initial.version+1}),409);
  const saved=check(await call('PUT',path,member,plan),201);
  const waiting=check(await call('GET','/tickets/'+initial.id,member),200);
  assert.equal(waiting.status,'waiting_on_client');assert.equal(waiting.version,initial.version+1);
  assert.equal(waiting.responseDeadline,initial.responseDeadline);assert.equal(waiting.resolutionDeadline,initial.resolutionDeadline);
  const list=check(await call('GET','/followups',member),200);assert.equal(list.entries.find((e:any)=>e.ticketId===initial.id).commandId,command);
  assert.equal(list.entries.find((e:any)=>e.ticketId===initial.id).needsReview,false);
  assert.ok(!check(await call('GET','/followups',ownerA),200).entries.some((e:any)=>e.ticketId===initial.id));
  const revised=check(await call('PUT','/tickets/'+initial.id+'/followup/'+randomUUID(),member,{...plan,expectedVersion:waiting.version,expectedStatus:'waiting_on_client',dueAt:'2090-01-02T12:00:00.000Z'}),201);
  const latest=check(await call('GET','/followups',member),200).entries.filter((e:any)=>e.ticketId===initial.id);
  assert.equal(latest.length,1);assert.equal(latest[0].commandId,revised.commandId);
  assert.deepEqual(check(await call('PUT',path,member,plan),200),saved);
  const resumeId=randomUUID(),resumePath='/tickets/'+initial.id+'/followup-resume/'+resumeId,resume={expectedVersion:revised.version,planCommandId:revised.commandId,observedResponse:'Synthetic requested device confirmation obtained',nextAction:'Verify device connectivity internally',reviewed:true};
  check(await call('PUT',resumePath,viewer,resume),403);check(await call('PUT',resumePath,ownerB,resume),404);check(await call('PUT',resumePath,ownerA,resume),409);check(await call('PUT',resumePath,member,{...resume,planCommandId:command}),409);
  const resumed=check(await call('PUT',resumePath,member,resume),201);assert.equal(resumed.version,revised.version+1);assert.deepEqual(check(await call('GET',resumePath,member),200),resumed);assert.deepEqual(check(await call('PUT',resumePath,member,resume),200),resumed);check(await call('PUT',resumePath,member,{...resume,nextAction:'Changed diagnostic action'}),409);check(await call('GET',resumePath,ownerA),404);
  const resumedTicket=check(await call('GET','/tickets/'+initial.id,member),200);assert.equal(resumedTicket.status,'in_progress');assert.equal(resumedTicket.responseDeadline,initial.responseDeadline);assert.equal(resumedTicket.resolutionDeadline,initial.resolutionDeadline);
  assert.ok(!check(await call('GET','/followups',member),200).entries.some((e:any)=>e.ticketId===initial.id));
  const notes=(await db.execute(sql`SELECT count(*)::int n FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${initial.id}`)).rows[0];
  assert.equal(notes.n,3);
 }finally{
  await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='private_techdeck_waiting_followup_v1' AND data->>'ticketId'=${initial.id}`);
  await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${tenant} AND id=${initial.id}`);
 }
});

test('native TechDeck assigned technician attaches an exact approved runbook without executing it',async()=>{
 const tenant=ownerA.currentTenantId,root='/v1/modules/techdeck';
 const call=(method:string,path:string,actor:any,payload?:unknown)=>app.inject({method,url:root+path,headers:headers(actor,actor===ownerB?ownerB.currentTenantId:tenant),...(payload===undefined?{}:{payload})});
 const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const t=check(await call('POST','/tickets',ownerA,{title:'Synthetic runbook association',priority:'high',assignedToUserId:member.id}),201);
 const draft=check(await call('POST','/documents',member,{title:'Synthetic operator reference',pageType:'runbook',content:'Read only: verify current approved instructions.'}),201);
 const path='/tickets/'+t.id+'/runbook-references',command=randomUUID(),write=path+'/'+command;
 const input={ticketVersion:t.version,runbookId:draft.id,runbookVersion:draft.version,reviewed:true};
 try{
  const before=check(await call('GET',path,member),200);assert.ok(!before.candidates.some((d:any)=>d.id===draft.id));
  check(await call('PUT',write,member,input),409);
  const review=check(await call('POST','/documents/'+draft.id+'/review',member,{expectedVersion:draft.version}),200);
  const approved=check(await call('POST','/documents/'+draft.id+'/approve',ownerA,{expectedVersion:review.version}),200);
  input.runbookVersion=approved.version;
  const current=check(await call('GET',path,member),200);assert.ok(current.candidates.some((d:any)=>d.id===draft.id&&d.version===approved.version));
  check(await call('PUT',write,viewer,input),403);check(await call('PUT',write,ownerB,input),404);check(await call('PUT',write,ownerA,input),409);
  const saved=check(await call('PUT',write,member,input),201);
  assert.equal(saved.ticketId,t.id);assert.equal(saved.input.runbookVersion,approved.version);
  const link=check(await call('GET',path,member),200).references.find((r:any)=>r.evidenceId===saved.evidenceId);
  assert.equal(link.current,true);assert.equal(link.runbookId,draft.id);
  check(await call('PUT',path+'/'+randomUUID(),member,input),409);
  assert.deepEqual(check(await call('PUT',write,member,input),200),saved);
  const published=check(await call('POST','/documents/'+draft.id+'/publish',ownerA,{expectedVersion:approved.version}),200);
  const historical=check(await call('GET',path,member),200).references.find((r:any)=>r.evidenceId===saved.evidenceId);
  assert.equal(historical.current,false);assert.equal(historical.version,approved.version);
  assert.equal(check(await call('GET','/tickets/'+t.id,member),200).version,t.version);
  assert.equal(published.status,'published');
  const resolutionPath='/tickets/'+t.id+'/runbook-resolution/'+randomUUID();
  const resolution={ticketVersion:t.version,runbookId:draft.id,runbookVersion:approved.version,
    referenceEvidenceId:saved.evidenceId,observedOutcome:'Synthetic service responds normally after human review.',verification:'Technician confirmed expected synthetic service response.',reviewed:true};
  check(await call('PUT',resolutionPath,member,resolution),409);
  const currentLink=check(await call('PUT',path+'/'+randomUUID(),member,{...input,runbookVersion:published.version}),201);
  const confirmed={...resolution,runbookVersion:published.version,referenceEvidenceId:currentLink.evidenceId};
  check(await call('PUT',resolutionPath,viewer,confirmed),403);check(await call('PUT',resolutionPath,ownerB,confirmed),404);check(await call('PUT',resolutionPath,ownerA,confirmed),409);
  check(await call('PUT',resolutionPath,member,{...confirmed,referenceEvidenceId:randomUUID()}),409);
  const attemptPath='/tickets/'+t.id+'/runbook-attempt/'+randomUUID(),attempt={...confirmed,outcome:'unresolved',observedOutcome:'Actual synthetic service remains unavailable.',verification:'Technician verified expected service response still missing.',nextStep:'Review current synthetic service event log.'};
  check(await call('PUT',attemptPath,viewer,attempt),403);check(await call('PUT',attemptPath,ownerB,attempt),404);check(await call('PUT',attemptPath,ownerA,attempt),409);
  check(await call('PUT',attemptPath,member,{...attempt,referenceEvidenceId:randomUUID()}),409);
  const attempted=check(await call('PUT',attemptPath,member,attempt),201);assert.equal(attempted.ticketVersion,t.version);assert.equal(attempted.ticketStatus,t.status);assert.equal(attempted.outcome,'unresolved');assert.deepEqual(check(await call('GET',attemptPath,member),200),attempted);assert.deepEqual(check(await call('PUT',attemptPath,member,attempt),200),attempted);check(await call('GET',attemptPath,ownerA),404);check(await call('PUT',attemptPath,member,{...attempt,nextStep:'Different actual next diagnostic step'}),409);
  const unchanged=check(await call('GET','/tickets/'+t.id,member),200);assert.equal(unchanged.version,t.version);assert.equal(unchanged.status,t.status);assert.equal(unchanged.resolvedAt,t.resolvedAt);
  const note=await db.execute(sql`SELECT c.body,e.evidence_type FROM techdeck_ticket_comments c JOIN techdeck_evidence e ON e.tenant_id=c.tenant_id AND e.ticket_id=c.ticket_id WHERE c.tenant_id=${tenant} AND c.id=${attempted.commentId} AND e.id=${attempted.resultEvidenceId}`);assert.equal(note.rows.length,1);assert.equal(note.rows[0].evidence_type,'test_result');assert.match(String(note.rows[0].body),/Review current synthetic service event log/);
  const resolved=check(await call('PUT',resolutionPath,member,confirmed),201);
  assert.equal(resolved.version,t.version+1);assert.equal(resolved.referenceEvidenceId,currentLink.evidenceId);
  const ticket=check(await call('GET','/tickets/'+t.id,member),200);
  assert.equal(ticket.status,'resolved');assert.equal(ticket.respondedAt,t.respondedAt);assert.equal(ticket.closedAt,null);
  assert.deepEqual(check(await call('PUT',resolutionPath,member,confirmed),200),resolved);
  check(await call('PUT',resolutionPath,member,{...confirmed,verification:'Different verification after resolution'}),409);
  const result=await db.execute(sql`SELECT c.body,e.evidence_type FROM techdeck_ticket_comments c JOIN techdeck_evidence e ON e.tenant_id=c.tenant_id AND e.ticket_id=c.ticket_id
    WHERE c.tenant_id=${tenant} AND c.id=${resolved.commentId} AND e.id=${resolved.resultEvidenceId}`);
  assert.equal(result.rows[0].evidence_type,'test_result');assert.match(String(result.rows[0].body),/Technician confirmed expected synthetic service response/);
  const recurrencePath='/tickets/'+t.id+'/recurrence/'+randomUUID(), recurrence={expectedVersion:ticket.version,resolvedAt:ticket.resolvedAt,
   observedIssue:'Synthetic observed service failure returned.',nextAction:'Inspect current service event log.',reviewed:true};
  check(await call('PUT',recurrencePath,viewer,recurrence),403);check(await call('PUT',recurrencePath,ownerB,recurrence),404);check(await call('PUT',recurrencePath,ownerA,recurrence),409);
  check(await call('PUT',recurrencePath,member,{...recurrence,expectedVersion:t.version}),409);
  const resumed=check(await call('PUT',recurrencePath,member,recurrence),201);
  assert.equal(resumed.previousResolvedAt,ticket.resolvedAt);assert.equal(resumed.version,ticket.version+1);
  const currentTicket=check(await call('GET','/tickets/'+t.id,member),200);
  assert.equal(currentTicket.status,'in_progress');assert.equal(currentTicket.resolvedAt,null);assert.equal(currentTicket.respondedAt,ticket.respondedAt);assert.equal(currentTicket.resolutionDeadline,ticket.resolutionDeadline);
  assert.deepEqual(check(await call('PUT',recurrencePath,member,recurrence),200),resumed);
  check(await call('PUT',recurrencePath,member,{...recurrence,nextAction:'Different next diagnostic action'}),409);
  check(await call('PUT','/tickets/'+t.id+'/recurrence/'+randomUUID(),member,recurrence),409);
  const history=await db.execute(sql`SELECT id,body FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${t.id} AND id IN (${resumed.commentId},${resolved.commentId})`);
  assert.equal(history.rows.length,2);assert.ok(history.rows.some(r=>r.id===resumed.commentId&&String(r.body).includes(recurrence.nextAction)));
 }finally{
  await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type IN ('private_techdeck_ticket_runbook_reference_v1','private_techdeck_runbook_resolution_v1','private_techdeck_runbook_attempt_v1','private_techdeck_ticket_recurrence_v1') AND data->>'ticketId'=${t.id}`);
  await db.execute(sql`DELETE FROM techdeck_evidence WHERE tenant_id=${tenant} AND ticket_id=${t.id}`);
  await db.execute(sql`DELETE FROM techdeck_documents WHERE tenant_id=${tenant} AND id=${draft.id}`);
  await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${tenant} AND id=${t.id}`);
 }
});

test('native TechDeck assigned technician reprioritizes actual observed impact with next internal action',async()=>{
 const tenant=ownerA.currentTenantId,root='/v1/modules/techdeck';const call=(method:string,path:string,actor:any,payload?:unknown)=>app.inject({method,url:root+path,headers:headers(actor,actor===ownerB?ownerB.currentTenantId:tenant),...(payload===undefined?{}:{payload})});const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const initial=check(await call('POST','/tickets',ownerA,{title:'Synthetic impact review',priority:'medium',assignedToUserId:member.id,responseDeadline:'2090-01-01T10:00:00.000Z',resolutionDeadline:'2090-01-01T18:00:00.000Z'}),201);
 const ref=randomUUID(),path='/tickets/'+initial.id+'/priority-review/'+ref,review={expectedVersion:initial.version,expectedPriority:'medium',priority:'high',impact:'Synthetic department cannot access shared work queue',nextAction:'Verify service reachability and local client',reviewed:true};
 try{check(await call('PUT',path,viewer,review),403);check(await call('PUT',path,ownerB,review),404);check(await call('PUT',path,ownerA,review),409);check(await call('PUT',path,member,{...review,expectedVersion:99}),409);check(await call('PUT',path,member,{...review,expectedPriority:'low'}),409);
 const result=check(await call('PUT',path,member,review),201);assert.equal(result.version,initial.version+1);assert.equal(result.priority,'high');assert.equal(result.priorPriority,'medium');assert.deepEqual(check(await call('GET',path,member),200),result);assert.deepEqual(check(await call('PUT',path,member,review),200),result);check(await call('PUT',path,member,{...review,impact:'Different impact claim cannot replay'}),409);check(await call('GET',path,ownerA),404);
 const current=check(await call('GET','/tickets/'+initial.id,member),200);assert.equal(current.priority,'high');assert.equal(current.status,initial.status);assert.equal(current.assignedToUserId,initial.assignedToUserId);assert.equal(current.responseDeadline,initial.responseDeadline);assert.equal(current.resolutionDeadline,initial.resolutionDeadline);const notes=(await db.execute(sql`SELECT body FROM techdeck_ticket_comments WHERE tenant_id=${tenant} AND ticket_id=${initial.id}`)).rows;assert.equal(notes.length,1);assert.equal(notes[0].body,'Observed business impact: '+review.impact+'\nReviewed priority medium to high; next internal action: '+review.nextAction);
 }finally{await db.execute(sql`DELETE FROM activity_feed WHERE tenant_id=${tenant} AND entity_type='techdeck_ticket' AND entity_id=${initial.id}`);await db.execute(sql`DELETE FROM techdeck_tickets WHERE tenant_id=${tenant} AND id=${initial.id}`);}
});
