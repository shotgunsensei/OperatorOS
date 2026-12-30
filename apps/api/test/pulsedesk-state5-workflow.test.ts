process.env.SESSION_SECRET ||= 'operatoros-pulsedesk-state5-test-v1';
process.env.APP_ENV ||= 'test';
process.env.NODE_ENV ||= 'test';

import { after, before, test } from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  directoryOrganizations,
  pulsedeskRequests,pulsedeskTicketAssignments,pulsedeskRequestEvents,pulsedeskSlaEvents,pulsedeskVendorEngagements,pulsedeskFacilityRequests,activityFeed,pulsedeskTimeEntries,
  modules,
  tenantModules,
  tenantUserModuleAccess,
  tenantUsers,
} from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

let app: any;
let ownerA: any;
let ownerB: any;
let member: any;
let viewer: any;
let moduleRow: any;
let moduleCreated = false;
let signToken: typeof import('../src/lib/auth.js').signToken;

function headers(actor: any, extra: Record<string, string> = {}) {
  const tenantId = actor === ownerB ? ownerB.currentTenantId : ownerA.currentTenantId;
  return {
    authorization: `Bearer ${signToken({ userId: actor.id, email: actor.email, role: actor.role, tokenVersion: actor.tokenVersion, sessionType: 'platform' })}`,
    'x-tenant-id': tenantId,
    ...extra,
  };
}

async function inject(method: string, url: string, actor: any, payload?: unknown, extraHeaders: Record<string, string> = {}) {
  return app.inject({ method, url, headers: headers(actor, extraHeaders), ...(payload === undefined ? {} : { payload }) });
}

async function buildApp() {
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerPulseDeskRoutes } = await import('../src/routes/pulsedesk-routes.js');
  const { registerPulseDeskServiceDeskRoutes } = await import('../src/routes/pulsedesk-service-desk-routes.js');
  const instance = Fastify();
  await instance.register(cookie);
  await registerPulseDeskRoutes(instance);
  await registerPulseDeskServiceDeskRoutes(instance);
  await instance.ready();
  return instance;
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  member = await createTestUser();
  viewer = await createTestUser();
  [moduleRow] = await db.select().from(modules).where(eq(modules.slug, 'pulsedesk')).limit(1);
  if (!moduleRow) { moduleRow = await createTestModule('pulsedesk'); moduleCreated = true; }
  await db.insert(tenantUsers).values([
    { tenantId: ownerA.currentTenantId, userId: member.id, role: 'member' },
    { tenantId: ownerA.currentTenantId, userId: viewer.id, role: 'member' },
  ]);
  await db.insert(tenantModules).values([
    { tenantId: ownerA.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
    { tenantId: ownerB.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true },
  ]);
  await db.insert(tenantUserModuleAccess).values([
    { tenantId: ownerA.currentTenantId, userId: member.id, moduleId: moduleRow.id, accessLevel: 'user' },
    { tenantId: ownerA.currentTenantId, userId: viewer.id, moduleId: moduleRow.id, accessLevel: 'viewer' },
  ]);
  app = await buildApp();
});

after(async () => {
  if (app) await app.close();
  if (ownerA) {
    const tenantId = ownerA.currentTenantId;
    for (const table of ['shared_attachment_blobs', 'shared_jobs', 'shared_attachments', 'shared_outbox_messages'] as const) {
      try {
        await db.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${tenantId.replaceAll("'", "''")}'`));
      } catch {}
    }
    for (const table of [
      'pulsedesk_ticket_tags', 'pulsedesk_vendor_engagements', 'pulsedesk_time_entries',
      'pulsedesk_sla_events', 'pulsedesk_ticket_assignments', 'pulsedesk_ticket_messages',
      'pulsedesk_supply_requests', 'pulsedesk_facility_requests', 'pulsedesk_request_events',
      'pulsedesk_requests', 'pulsedesk_assets', 'pulsedesk_team_members', 'pulsedesk_teams',
      'pulsedesk_queues', 'pulsedesk_ticket_options', 'pulsedesk_sla_policies',
      'pulsedesk_knowledge_articles', 'pulsedesk_saved_views', 'pulsedesk_notification_preferences',
      'pulsedesk_tags', 'pulsedesk_departments', 'pulsedesk_request_sequences',
      'pulsedesk_service_client_profiles', 'directory_site_contacts', 'directory_organization_contacts',
      'directory_contacts', 'directory_sites', 'directory_organizations', 'activity_feed',
    ] as const) {
      try {
        await db.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${tenantId.replaceAll("'", "''")}'`));
      } catch {}
    }
  }
  if (moduleRow && ownerA && ownerB) {
    const tenantIds = [ownerA.currentTenantId, ownerB.currentTenantId];
    await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.moduleId, moduleRow.id), inArray(tenantUserModuleAccess.tenantId, tenantIds)));
    await db.delete(tenantModules).where(and(eq(tenantModules.moduleId, moduleRow.id), inArray(tenantModules.tenantId, tenantIds)));
  }
  for (const actor of [viewer, member, ownerA, ownerB]) if (actor) await cleanupUser(actor.id);
  if (moduleRow && moduleCreated) await cleanupModule(moduleRow.id);
});

test('PulseDesk completes the shared-directory service-desk workflow with privacy, role, tenant, idempotency, and restart isolation', async () => {
  const clientResponse = await inject('POST', '/v1/modules/pulsedesk/clients', ownerA, {
    name: 'Northstar Health Operations', type: 'client', facilityCategory: 'healthcare operations', phiRestricted: true,
  });
  assert.equal(clientResponse.statusCode, 201, clientResponse.body);
  const client = clientResponse.json();
  assert.equal(client.profile.phiRestricted, true);

  const siteResponse = await inject('POST', '/v1/modules/pulsedesk/facilities', ownerA, {
    organizationId: client.id, name: 'Northstar Main Facility', type: 'facility', timezone: 'America/New_York',
  });
  assert.equal(siteResponse.statusCode, 201, siteResponse.body);
  const site = siteResponse.json();

  const departmentResponse = await inject('POST', '/v1/modules/pulsedesk/departments', ownerA, {
    name: 'Facilities Operations', description: 'Operational facilities response', directoryOrganizationId: client.id, directorySiteId: site.id,
  });
  assert.equal(departmentResponse.statusCode, 201, departmentResponse.body);
  const department = departmentResponse.json();

  const contactResponse = await inject('POST', '/v1/modules/pulsedesk/contacts', ownerA, {
    organizationId: client.id, siteId: site.id, firstName: 'Alex', lastName: 'Rivera',
    email: 'alex.rivera@example.test', title: 'Operations requester', role: 'requester', isPrimary: true,
  });
  assert.equal(contactResponse.statusCode, 201, contactResponse.body);
  const contact = contactResponse.json();
  assert.equal(contact.organizationAssociation.organizationId, client.id);
  assert.equal(contact.siteAssociation.siteId, site.id);

  const queueResponse = await inject('POST', '/v1/modules/pulsedesk/queues', ownerA, { name: 'Healthcare Operations', description: 'Operational service queue' });
  assert.equal(queueResponse.statusCode, 201, queueResponse.body);
  const queue = queueResponse.json();
  const teamResponse = await inject('POST', '/v1/modules/pulsedesk/teams', ownerA, { name: 'Facilities Team', queueId: queue.id });
  assert.equal(teamResponse.statusCode, 201, teamResponse.body);
  const team = teamResponse.json();
  const teamMemberResponse = await inject('POST', `/v1/modules/pulsedesk/teams/${team.id}/members`, ownerA, { userId: member.id, lead: true });
  assert.equal(teamMemberResponse.statusCode, 201, teamMemberResponse.body);
  const slaResponse = await inject('POST', '/v1/modules/pulsedesk/sla-policies', ownerA, { name: 'Priority operations', responseMinutes: 60, resolutionMinutes: 480, atRiskPercent: 80, defaultPolicy: true });
  assert.equal(slaResponse.statusCode, 201, slaResponse.body);
  const sla = slaResponse.json();

  const assetResponse = await inject('POST', '/v1/modules/pulsedesk/assets', member, {
    assetTag: 'OPS-100', name: 'Backup refrigerator', equipmentType: 'operational_equipment',
    directoryOrganizationId: client.id, directorySiteId: site.id, departmentId: department.id,
    locationLabel: 'Facilities storage', phiAcknowledged: true,
  });
  assert.equal(assetResponse.statusCode, 201, assetResponse.body);
  const asset = assetResponse.json();
  const techDeckBoundary = await inject('POST', '/v1/modules/pulsedesk/assets', member, {
    assetTag: 'OPS-TECH', name: 'Prohibited network asset', equipmentType: 'operational_equipment',
    ipAddress: '10.0.0.5', phiAcknowledged: true,
  });
  assert.equal(techDeckBoundary.statusCode, 422, techDeckBoundary.body);
  assert.equal(techDeckBoundary.json().code, 'PULSEDESK_TECHDECK_FIELD_PROHIBITED');

  const ticketResponse = await inject('POST', '/v1/modules/pulsedesk/tickets', member, {
    summary: 'Backup refrigerator temperature alert', description: 'Equipment alarm requires an operational inspection.',
    ticketTypeKey: 'incident', category: 'medical_equipment', priority: 'high', locationLabel: 'Facilities storage',
    directoryOrganizationId: client.id, directorySiteId: site.id, requesterContactId: contact.id,
    departmentId: department.id, assetId: asset.id, queueId: queue.id, teamId: team.id, slaPolicyId: sla.id,
    isPatientImpacting: true, phiAcknowledged: true,
  });
  assert.equal(ticketResponse.statusCode, 201, ticketResponse.body);
  let ticket = ticketResponse.json();
  assert.match(ticket.humanId, /^PD-\d{6}$/);
  assert.equal(ticket.version, 1);
  assert.ok(ticket.responseDueAt);
  assert.ok(ticket.resolutionDueAt);

  const updatedResponse = await inject('PATCH', `/v1/modules/pulsedesk/tickets/${ticket.id}`, member, {
    expectedVersion: ticket.version, priority: 'critical', description: 'Equipment alarm requires immediate operational inspection.', phiAcknowledged: true,
  });
  assert.equal(updatedResponse.statusCode, 200, updatedResponse.body);
  ticket = updatedResponse.json();
  assert.equal(ticket.version, 2);
  const staleUpdate = await inject('PATCH', `/v1/modules/pulsedesk/tickets/${ticket.id}`, member, { expectedVersion: 1, priority: 'low', phiAcknowledged: true });
  assert.equal(staleUpdate.statusCode, 409, staleUpdate.body);

  const assignmentResponse = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/assignments`, ownerA, {
    expectedVersion: ticket.version, assignedToUserId: member.id, queueId: queue.id, teamId: team.id,
  });
  assert.equal(assignmentResponse.statusCode, 200, assignmentResponse.body);
  ticket = assignmentResponse.json().ticket;
  assert.equal(ticket.status, 'assigned');
  const currentWork=async(actor:any,scope:string)=>{const response=await inject('GET','/v1/modules/pulsedesk/tickets?workScope='+scope,actor);assert.equal(response.statusCode,200,response.body);return response.json().tickets;};
  assert.ok((await currentWork(member,'mine-open')).some((r:any)=>r.id===ticket.id));
  assert.ok(!(await currentWork(ownerA,'mine-open')).some((r:any)=>r.id===ticket.id));
  assert.ok(!(await currentWork(ownerB,'mine-open')).some((r:any)=>r.id===ticket.id));
  assert.ok(!(await currentWork(member,'unassigned-open')).some((r:any)=>r.id===ticket.id));
  const workSaved=await inject('POST','/v1/modules/pulsedesk/saved-views',member,{name:'My open work',filters:{workScope:'mine-open'},sort:{field:'updatedAt',direction:'desc'},shared:false});
  assert.equal(workSaved.statusCode,201,workSaved.body);assert.deepEqual(workSaved.json().filters,{workScope:'mine-open'});
  const stage=async(action:string,actor:any,version:number)=>inject('POST','/v1/modules/pulsedesk/tickets/'+ticket.id+'/actions/'+action,actor,{expectedVersion:version});
  assert.equal((await stage('archive',member,ticket.version)).statusCode,403);
  assert.equal((await stage('in_progress',viewer,ticket.version)).statusCode,403);
  assert.equal((await stage('in_progress',ownerB,ticket.version)).statusCode,404);
  const initialVersion=ticket.version,started=await stage('in_progress',member,initialVersion);
  assert.equal(started.statusCode,200,started.body);ticket=started.json();assert.equal(ticket.status,'in_progress');assert.equal(ticket.assignedToUserId,member.id);
  assert.equal((await stage('waiting_vendor',member,initialVersion)).statusCode,409);
  const waiting=await stage('waiting_vendor',member,ticket.version);
  assert.equal(waiting.statusCode,200,waiting.body);ticket=waiting.json();assert.equal(ticket.status,'waiting_vendor');
  const resumed=await stage('in_progress',member,ticket.version);
  assert.equal(resumed.statusCode,200,resumed.body);ticket=resumed.json();assert.equal(ticket.status,'in_progress');


  const internalMarker = 'Internal vendor triage stays private.';
  const internalNote = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/internal-notes`, member, {
    body: internalMarker, phiAcknowledged: true,
  }, { 'idempotency-key': 'phase6-internal-note-001' });
  assert.equal(internalNote.statusCode, 201, internalNote.body);
  const replyMarker = 'Facilities operations acknowledged the equipment alert.';
  const replyHeaders = { 'idempotency-key': 'phase6-requester-reply-001' };
  const requesterReply = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/replies`, ownerA, {
    body: replyMarker, phiAcknowledged: true,
  }, replyHeaders);
  assert.equal(requesterReply.statusCode, 201, requesterReply.body);
  assert.equal(requesterReply.json().duplicate, false);
  const duplicateReply = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/replies`, ownerA, {
    body: replyMarker, phiAcknowledged: true,
  }, replyHeaders);
  assert.equal(duplicateReply.statusCode, 200, duplicateReply.body);
  assert.equal(duplicateReply.json().duplicate, true);
  const outbox = await db.execute(sql`SELECT COUNT(*)::int AS count, MIN(body) AS body FROM shared_outbox_messages WHERE tenant_id = ${ownerA.currentTenantId} AND idempotency_key LIKE 'pulsedesk:reply:%'`);
  assert.equal(Number((outbox as any).rows[0].count), 1);
  assert.doesNotMatch(String((outbox as any).rows[0].body), new RegExp(replyMarker));

  const timeHeaders = { 'idempotency-key': 'phase6-time-entry-001' };
  const timeResponse = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/time-entries`, member, {
    minutes: 35, workType: 'onsite', description: 'Inspected equipment power and alarm state.', phiAcknowledged: true,
  }, timeHeaders);
  assert.equal(timeResponse.statusCode, 201, timeResponse.body);
  const duplicateTime = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/time-entries`, member, {
    minutes: 35, workType: 'onsite', description: 'Inspected equipment power and alarm state.', phiAcknowledged: true,
  }, timeHeaders);
  assert.equal(duplicateTime.statusCode, 200, duplicateTime.body);
  assert.equal(duplicateTime.json().duplicate, true);

  const attachmentResponse = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/attachments`, member, {
    originalName: 'equipment-observation.txt', declaredMimeType: 'text/plain', visibility: 'requester',
    contentBase64: Buffer.from('Operational equipment observation only.').toString('base64'), phiAcknowledged: true,
  });
  assert.equal(attachmentResponse.statusCode, 201, attachmentResponse.body);
  const prohibitedAttachment = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/attachments`, member, {
    originalName: 'unsafe.txt', declaredMimeType: 'text/plain', visibility: 'requester',
    contentBase64: Buffer.from('MRN: never-echo-attachment-value').toString('base64'), phiAcknowledged: true,
  });
  assert.equal(prohibitedAttachment.statusCode, 422, prohibitedAttachment.body);
  assert.doesNotMatch(prohibitedAttachment.body, /never-echo-attachment-value/);

  const supplyResponse = await inject('POST', '/v1/modules/pulsedesk/supply-requests', member, {
    ticketId: ticket.id, departmentId: department.id, itemName: 'Temperature probe', quantity: 2, urgency: 'high', phiAcknowledged: true,
  });
  assert.equal(supplyResponse.statusCode, 201, supplyResponse.body);
  const cancellationSource=await inject('POST','/v1/modules/pulsedesk/supply-requests',member,{ticketId:ticket.id,departmentId:department.id,itemName:'Unused synthetic probe',quantity:2,urgency:'high',phiAcknowledged:true});assert.equal(cancellationSource.statusCode,201,cancellationSource.body);
  const supply=cancellationSource.json(),sp='/v1/modules/pulsedesk/supply-requests/'+supply.id;
  const cancel={commandId:randomUUID(),expectedVersion:supply.version,confirmedUnordered:true};
  const bypass=await inject('PATCH',sp,member,{expectedVersion:supply.version,status:'cancelled'});assert.equal(bypass.statusCode,409,bypass.body);
  const denied=await inject('POST',sp+'/cancellation',viewer,cancel);assert.equal(denied.statusCode,403,denied.body);
  const cancelled=await inject('POST',sp+'/cancellation',member,cancel);assert.equal(cancelled.statusCode,200,cancelled.body);
  const proof=cancelled.json();assert.equal(proof.request.status,'cancelled');assert.equal(proof.request.version,supply.version+1);assert.equal(proof.request.quantity,2);assert.equal(proof.request.ticketId,supply.ticketId);assert.equal(proof.receipt.priorStatus,'requested');
  const replay=await inject('POST',sp+'/cancellation',member,cancel);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json().receipt,proof.receipt);
  const get=await inject('GET',sp+'/cancellation?commandId='+cancel.commandId,member);assert.equal(get.statusCode,200,get.body);assert.deepEqual(get.json().receipt,proof.receipt);
  const ownerReplay=await inject('GET',sp+'/cancellation?commandId='+cancel.commandId,ownerA);assert.equal(ownerReplay.statusCode,409,ownerReplay.body);
  const resurrect=await inject('PATCH',sp,member,{expectedVersion:proof.request.version,status:'requested'});assert.equal(resurrect.statusCode,409,resurrect.body);
  const second=await inject('POST','/v1/modules/pulsedesk/supply-requests',member,{ticketId:ticket.id,departmentId:department.id,itemName:'Spare external probe',quantity:3,urgency:'high',phiAcknowledged:true});assert.equal(second.statusCode,201,second.body);
  let lifecycle=second.json();const lp='/v1/modules/pulsedesk/supply-requests/'+lifecycle.id;
  const jump=await inject('PATCH',lp,member,{expectedVersion:lifecycle.version,status:'received'});assert.equal(jump.statusCode,409,jump.body);
  for(const status of ['approved','ordered','received']){
   const result=await inject('PATCH',lp,member,{expectedVersion:lifecycle.version,status});assert.equal(result.statusCode,200,result.body);lifecycle=result.json();assert.equal(lifecycle.status,status);
   if(status==='ordered'){const refused=await inject('POST',lp+'/cancellation',member,{...cancel,commandId:randomUUID(),expectedVersion:lifecycle.version});assert.equal(refused.statusCode,409,refused.body);}
  }
  const reopenReceipt=await inject('PATCH',lp,member,{expectedVersion:lifecycle.version,status:'ordered'});assert.equal(reopenReceipt.statusCode,409,reopenReceipt.body);
  const legacyDelivery=await inject('GET',lp+'/delivery',member);assert.equal(legacyDelivery.statusCode,200,legacyDelivery.body);assert.equal(legacyDelivery.json().countVerified,false);assert.equal(legacyDelivery.json().received,null);
  const deliverySource=await inject('POST','/v1/modules/pulsedesk/supply-requests',member,{ticketId:ticket.id,departmentId:department.id,itemName:'Synthetic staged delivery',quantity:5,urgency:'high',phiAcknowledged:true});assert.equal(deliverySource.statusCode,201,deliverySource.body);
  let delivery=deliverySource.json();const dp='/v1/modules/pulsedesk/supply-requests/'+delivery.id;
  for(const status of ['approved','ordered']){const result=await inject('PATCH',dp,member,{expectedVersion:delivery.version,status});assert.equal(result.statusCode,200,result.body);delivery=result.json();}
  const initialDelivery=await inject('GET',dp+'/delivery',member);assert.equal(initialDelivery.statusCode,200,initialDelivery.body);assert.equal(initialDelivery.json().received,0);
  const cmd={commandId:randomUUID(),expectedVersion:delivery.version,priorReceived:0,units:2,confirmedObserved:true};
  const partial=await inject('POST',dp+'/delivery',member,cmd);assert.equal(partial.statusCode,200,partial.body);const part=partial.json();assert.equal(part.request.status,'ordered');assert.equal(part.received,2);assert.equal(part.remaining,3);
  const duplicate=await inject('POST',dp+'/delivery',member,cmd);assert.equal(duplicate.statusCode,200,duplicate.body);assert.deepEqual(duplicate.json().receipt,part.receipt);
  const changedDelivery=await inject('POST',dp+'/delivery',member,{...cmd,units:1});assert.equal(changedDelivery.statusCode,409,changedDelivery.body);
  const hiddenReceipt=await inject('GET',dp+'/delivery?commandId='+cmd.commandId,ownerA);assert.equal(hiddenReceipt.statusCode,404,hiddenReceipt.body);
  const legacyBypass=await inject('PATCH',dp,member,{expectedVersion:part.request.version,status:'received'});assert.equal(legacyBypass.statusCode,409,legacyBypass.body);
  const finish={commandId:randomUUID(),expectedVersion:part.request.version,priorReceived:2,units:3,confirmedObserved:true};
  const tooMany=await inject('POST',dp+'/delivery',member,{...finish,units:4});assert.equal(tooMany.statusCode,409,tooMany.body);
  const wrongPrior=await inject('POST',dp+'/delivery',member,{...finish,priorReceived:1});assert.equal(wrongPrior.statusCode,409,wrongPrior.body);
  const received=await inject('POST',dp+'/delivery',member,finish);assert.equal(received.statusCode,200,received.body);const done=received.json();assert.equal(done.request.status,'received');assert.equal(done.received,5);assert.equal(done.remaining,0);assert.equal(done.request.quantity,5);assert.equal(done.request.ticketId,ticket.id);
  const originalPart=await inject('GET',dp+'/delivery?commandId='+cmd.commandId,member);assert.equal(originalPart.statusCode,200,originalPart.body);assert.deepEqual(originalPart.json().receipt,part.receipt);assert.equal(originalPart.json().received,5);


  const facilityResponse = await inject('POST', '/v1/modules/pulsedesk/facility-requests', member, {
    ticketId: ticket.id, directorySiteId: site.id, departmentId: department.id, requestType: 'electrical_inspection',
    title: 'Inspect equipment outlet', locationLabel: 'Facilities storage', priority: 'high', phiAcknowledged: true,
  });
  assert.equal(facilityResponse.statusCode, 201, facilityResponse.body);

  const [vendor] = await db.insert(directoryOrganizations).values({
    tenantId: ownerA.currentTenantId, name: 'Northstar Equipment Service', normalizedName: 'northstar equipment service',
    type: 'vendor', createdByUserId: ownerA.id, updatedByUserId: ownerA.id,
  }).returning();
  const vendorResponse = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/vendor-engagements`, member, {
    vendorOrganizationId: vendor.id, status: 'requested', referenceCode: 'VENDOR-100',
  });
  assert.equal(vendorResponse.statusCode, 201, vendorResponse.body);

  const articleResponse = await inject('POST', '/v1/modules/pulsedesk/knowledge', ownerA, {
    title: 'Equipment temperature response', summary: 'Operational response checklist',
    body: 'Confirm the equipment alarm and notify facilities operations.', status: 'published', visibility: 'requester', phiAcknowledged: true,
  });
  assert.equal(articleResponse.statusCode, 201, articleResponse.body);
  const savedViewResponse = await inject('POST', '/v1/modules/pulsedesk/saved-views', member, {
    name: 'Critical equipment', filters: { priority: 'critical' }, sort: { field: 'updatedAt', direction: 'desc' }, shared: false,
  });
  assert.equal(savedViewResponse.statusCode, 201, savedViewResponse.body);
  const tagResponse = await inject('POST', '/v1/modules/pulsedesk/tags', member, { name: 'equipment', color: '#0277a8' });
  assert.equal(tagResponse.statusCode, 201, tagResponse.body);
  const tagAssignment = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/tags`, member, { tagIds: [tagResponse.json().id] });
  assert.equal(tagAssignment.statusCode, 200, tagAssignment.body);

  const viewerDetail = await inject('GET', `/v1/modules/pulsedesk/tickets/${ticket.id}`, viewer);
  assert.equal(viewerDetail.statusCode, 200, viewerDetail.body);
  assert.equal(viewerDetail.json().capabilities.canViewInternal, false);
  assert.deepEqual(viewerDetail.json().messages.map((row: any) => row.visibility), ['requester']);
  assert.doesNotMatch(viewerDetail.body, new RegExp(internalMarker));
  assert.equal(viewerDetail.json().timeEntries.length, 0);
  assert.equal(viewerDetail.json().assignments.length, 0);
  assert.equal(viewerDetail.json().vendorEngagements.length, 0);
  const internalAttachmentDenied = await inject('GET', `/v1/modules/pulsedesk/tickets/${ticket.id}/attachments?visibility=internal`, viewer);
  assert.equal(internalAttachmentDenied.statusCode, 403, internalAttachmentDenied.body);
  const viewerWriteDenied = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/internal-notes`, viewer, { body: 'Forbidden', phiAcknowledged: true }, { 'idempotency-key': 'phase6-viewer-forbidden-001' });
  assert.equal(viewerWriteDenied.statusCode, 403, viewerWriteDenied.body);

  const patientMarker = 'never-echo-patient-value';
  const phiDenied = await inject('POST', '/v1/modules/pulsedesk/tickets', member, {
    summary: 'Unsafe operational request', patientName: patientMarker, phiAcknowledged: true,
  });
  assert.equal(phiDenied.statusCode, 422, phiDenied.body);
  assert.equal(phiDenied.json().code, 'PULSEDESK_PHI_FIELD_PROHIBITED');
  assert.doesNotMatch(phiDenied.body, new RegExp(patientMarker));

  const foreignDetail = await inject('GET', `/v1/modules/pulsedesk/tickets/${ticket.id}`, ownerB);
  assert.equal(foreignDetail.statusCode, 404, foreignDetail.body);
  const foreignReference = await inject('POST', '/v1/modules/pulsedesk/tickets', ownerB, {
    summary: 'Foreign reference must remain hidden', directoryOrganizationId: client.id, phiAcknowledged: true,
  });
  assert.equal(foreignReference.statusCode, 404, foreignReference.body);

  ticket = (await inject('GET', `/v1/modules/pulsedesk/tickets/${ticket.id}`, ownerA)).json().ticket;
  await db.execute(sql`UPDATE pulsedesk_requests SET resolution_due_at = NOW() - INTERVAL '5 minutes' WHERE tenant_id = ${ownerA.currentTenantId} AND id = ${ticket.id}`);
  const slaEvaluation = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/sla/evaluate`, member, {});
  assert.equal(slaEvaluation.statusCode, 200, slaEvaluation.body);
  assert.equal(slaEvaluation.json().event.eventType, 'overdue');

  const resolve = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/actions/resolve`, member, { expectedVersion: ticket.version });
  assert.equal(resolve.statusCode, 200, resolve.body);
  ticket = resolve.json();
  assert.ok(!(await currentWork(member,'mine-open')).some((r:any)=>r.id===ticket.id));
  const close = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/actions/close`, member, { expectedVersion: ticket.version });
  assert.equal(close.statusCode, 200, close.body);
  ticket = close.json();
  const reopen = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/actions/reopen`, member, { expectedVersion: ticket.version });
  assert.equal(reopen.statusCode, 200, reopen.body);
  ticket = reopen.json();
  assert.equal(ticket.status, 'triage');

  const secondTicketResponse = await inject('POST', '/v1/modules/pulsedesk/tickets', member, { summary: 'Second operational ticket', phiAcknowledged: true });
  assert.equal(secondTicketResponse.statusCode, 201, secondTicketResponse.body);
  const secondTicket = secondTicketResponse.json();
  assert.ok((await currentWork(member,'unassigned-open')).some((r:any)=>r.id===secondTicket.id));
  const bulkStatus = await inject('POST', '/v1/modules/pulsedesk/tickets/bulk', ownerA, { action: 'status', toStatus: 'triage', tickets: [{ id: secondTicket.id, expectedVersion: secondTicket.version }] });
  assert.equal(bulkStatus.statusCode, 200, bulkStatus.body);
  const bulkArchive = await inject('POST', '/v1/modules/pulsedesk/tickets/bulk', ownerA, { action: 'archive', tickets: [{ id: secondTicket.id, expectedVersion: bulkStatus.json().tickets[0].version }] });
  assert.equal(bulkArchive.statusCode, 200, bulkArchive.body);

  const archive = await inject('POST', `/v1/modules/pulsedesk/tickets/${ticket.id}/actions/archive`, ownerA, { expectedVersion: ticket.version });
  assert.equal(archive.statusCode, 200, archive.body);
  ticket = archive.json();
  assert.ok(ticket.archivedAt);
  const hiddenFromDefaultList = await inject('GET', `/v1/modules/pulsedesk/tickets?search=${encodeURIComponent(ticket.summary)}`, ownerA);
  assert.equal(hiddenFromDefaultList.statusCode, 200, hiddenFromDefaultList.body);
  assert.equal(hiddenFromDefaultList.json().pagination.total, 0);

  await app.close();
  app = await buildApp();
  const persistedAfterRestart = await inject('GET', `/v1/modules/pulsedesk/tickets/${ticket.id}`, ownerA);
  assert.equal(persistedAfterRestart.statusCode, 200, persistedAfterRestart.body);
  assert.equal(persistedAfterRestart.json().ticket.humanId, ticket.humanId);
  assert.ok(persistedAfterRestart.json().ticket.archivedAt);
  assert.ok(persistedAfterRestart.json().events.length >= 10);
  assert.ok(persistedAfterRestart.json().slaEvents.some((event: any) => event.eventType === 'overdue'));

  const dashboard = await inject('GET', '/v1/modules/pulsedesk/dashboard', ownerA);
  assert.equal(dashboard.statusCode, 200, dashboard.body);
  assert.equal(dashboard.json().metrics.operationalAssets, 1);
  assert.equal(dashboard.json().metrics.pendingSupplyRequests, 1);
  assert.equal(dashboard.json().metrics.openFacilityRequests, 1);
  const viewerKnowledge = await inject('GET', '/v1/modules/pulsedesk/knowledge', viewer);
  assert.equal(viewerKnowledge.statusCode, 200, viewerKnowledge.body);
  assert.equal(viewerKnowledge.json().articles.length, 1);
});


test('PulseDesk exact operational review closes verified resolution or returns remaining work without changing unrelated scope',async()=>{
 const t=ownerA.currentTenantId;
 const seed=async(number:number)=> (await db.insert(pulsedeskRequests).values({tenantId:t,number,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic operational request '+number,description:'Private operational context',category:'it_infrastructure',priority:'normal',status:'resolved',resolvedAt:new Date(),resolutionDueAt:new Date(Date.now()+86400000)}).returning())[0];
 const one=await seed(900001),two=await seed(900002);
 const path=(id:string)=>'/v1/modules/pulsedesk/tickets/'+id+'/resolution-review';
 const check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const initial=check(await inject('GET',path(one.id),member),200);assert.equal(initial.canReview,true);assert.equal(initial.review,null);
 assert.equal((await inject('GET',path(one.id),viewer)).statusCode,403);assert.equal((await inject('GET',path(one.id),ownerB)).statusCode,404);
 const close={expectedVersion:one.version,commandId:randomUUID(),decision:'verified_close',evidence:'functional_check',confirmed:true};
 check(await inject('POST',path(one.id),member,{...close,evidence:'issue_persists'}),400);
 check(await inject('POST',path(one.id),member,{...close,expectedVersion:one.version+1}),409);
 assert.equal((await inject('POST',path(one.id),viewer,close)).statusCode,403);
 const both=await Promise.all([inject('POST',path(one.id),member,close),inject('POST',path(one.id),member,close)]);
 const closed=check(both[0],200);assert.deepEqual(check(both[1],200),closed);assert.equal(closed.currentStatus,'closed');assert.equal(closed.currentVersion,one.version+1);
 assert.equal(closed.review.evidence,'functional_check');assert.equal(closed.review.commandId,close.commandId);
 const stored=await db.select().from(pulsedeskRequestEvents).where(eq(pulsedeskRequestEvents.requestId,one.id));
 assert.equal(stored.length,2);const privateReview=stored.find(x=>x.visibility==='internal')!,requesterEvent=stored.find(x=>x.visibility==='requester')!;
 assert.equal(privateReview.metadata?.action,'exact_resolution_review');assert.doesNotMatch(JSON.stringify(requesterEvent.metadata),/functional_check|commandId/);
 const [terminal]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,one.id));assert.equal(terminal.status,'closed');assert.equal(terminal.assignedToUserId,one.assignedToUserId);assert.equal(terminal.priority,one.priority);assert.deepEqual(terminal.resolvedAt,one.resolvedAt);assert.deepEqual(terminal.resolutionDueAt,one.resolutionDueAt);
 const reopen={expectedVersion:two.version,commandId:randomUUID(),decision:'return_to_triage',evidence:'issue_recurred',confirmed:true};
 const returned=check(await inject('POST',path(two.id),ownerA,reopen),200);assert.equal(returned.currentStatus,'triage');assert.equal(returned.review.evidence,'issue_recurred');
 const [actual]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,two.id));assert.equal(actual.status,'triage');assert.equal(actual.resolvedAt,null);assert.ok(actual.reopenedAt);assert.equal(actual.assignedToUserId,two.assignedToUserId);
 const sla=await db.select().from(pulsedeskSlaEvents).where(eq(pulsedeskSlaEvents.ticketId,two.id));assert.equal(sla.length,1);assert.equal(sla[0].eventType,'reopened');
 check(await inject('POST',path(two.id),ownerA,{...reopen,evidence:'required_work_missing'}),409);
 const final=check(await inject('GET',path(two.id),member),200);assert.equal(final.review.id,returned.review.id);assert.equal(final.review.commandId,null);
});

test('PulseDesk assigned operator starts exact assigned work then escalates actual blocker for manager',async()=>{
 const t=ownerA.currentTenantId;
 const [one]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900003,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic assigned service request',description:'Operational context',category:'it_infrastructure',priority:'normal',status:'assigned',resolutionDueAt:new Date(Date.now()+86400000)}).returning();
 const path='/v1/modules/pulsedesk/tickets/'+one.id+'/assigned-decision',check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const initial=check(await inject('GET',path,member),200);assert.equal(initial.canStart,true);assert.equal(initial.canEscalate,true);
 assert.equal(check(await inject('GET',path,ownerA),200).canStart,false);
 check(await inject('GET',path,ownerB),404);check(await inject('GET',path,viewer),403);
 const start={expectedVersion:one.version,commandId:randomUUID(),decision:'start',reason:'ready_to_work',confirmed:true};
 check(await inject('POST',path,member,{...start,reason:'missing_access'}),400);
 check(await inject('POST',path,ownerA,start),409);
 check(await inject('POST',path,member,{...start,expectedVersion:one.version+1}),409);
 const replay=await Promise.all([inject('POST',path,member,start),inject('POST',path,member,start)]);
 const started=check(replay[0],200);assert.equal(check(replay[1],200).review.id,started.review.id);
 assert.equal(started.currentStatus,'in_progress');assert.equal(started.canStart,false);assert.equal(started.canEscalate,true);
 const escalation={expectedVersion:one.version+1,commandId:randomUUID(),decision:'escalate',reason:'missing_access',confirmed:true};
 const escalated=check(await inject('POST',path,member,escalation),200);assert.equal(escalated.currentStatus,'escalated');assert.equal(escalated.canEscalate,false);
 const manager=check(await inject('GET',path,ownerA),200);assert.equal(manager.review.id,escalated.review.id);assert.equal(manager.review.reason,'missing_access');assert.equal(manager.review.commandId,null);
 check(await inject('POST',path,member,{...escalation,reason:'requires_specialist'}),409);
 const [actual]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,one.id));
 assert.equal(actual.version,one.version+2);assert.equal(actual.assignedToUserId,one.assignedToUserId);assert.equal(actual.queueId,one.queueId);assert.equal(actual.teamId,one.teamId);assert.equal(actual.priority,one.priority);assert.equal(actual.resolutionDueAt?.toISOString(),one.resolutionDueAt?.toISOString());
 const events=await db.select().from(pulsedeskRequestEvents).where(eq(pulsedeskRequestEvents.requestId,one.id));
 assert.equal(events.filter(e=>e.visibility==='internal').length,2);assert.equal(events.filter(e=>e.visibility==='requester').length,2);
 assert.ok(events.filter(e=>e.visibility==='requester').every(e=>!Object.hasOwn(e.metadata??{},'reason')));
 const sla=await db.select().from(pulsedeskSlaEvents).where(eq(pulsedeskSlaEvents.ticketId,one.id));assert.equal(sla.length,0);
 const clearancePath='/v1/modules/pulsedesk/tickets/'+one.id+'/escalation-clearance';
 const current=check(await inject('GET',clearancePath,ownerA),200);
 assert.equal(current.escalation.id,escalated.review.id);assert.equal(current.escalation.reason,'missing_access');
 check(await inject('GET',clearancePath,member),403);check(await inject('GET',clearancePath,ownerB),404);
 const clear={expectedVersion:one.version+2,escalationId:escalated.review.id,commandId:randomUUID(),confirmed:true};
 check(await inject('POST',clearancePath,ownerA,{...clear,expectedVersion:one.version+1}),409);
 check(await inject('POST',clearancePath,ownerA,{...clear,escalationId:randomUUID()}),409);
 await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(and(eq(tenantUserModuleAccess.tenantId,t),eq(tenantUserModuleAccess.userId,member.id),eq(tenantUserModuleAccess.moduleId,moduleRow.id)));
 check(await inject('POST',clearancePath,ownerA,clear),409);
 await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,t),eq(tenantUserModuleAccess.userId,member.id),eq(tenantUserModuleAccess.moduleId,moduleRow.id)));
 const clearResults=await Promise.all([inject('POST',clearancePath,ownerA,clear),inject('POST',clearancePath,ownerA,clear)]);
 const cleared=check(clearResults[0],200);assert.equal(check(clearResults[1],200).clearance.id,cleared.clearance.id);
 assert.equal(cleared.currentStatus,'assigned');assert.equal(cleared.escalation,null);
 const [native]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,one.id));assert.equal(native.version,one.version+3);assert.equal(native.assignedToUserId,one.assignedToUserId);assert.equal(native.resolutionDueAt?.toISOString(),one.resolutionDueAt?.toISOString());
 assert.equal(check(await inject('GET',path,member),200).canStart,true);
 check(await inject('POST',clearancePath,ownerA,{...clear,commandId:randomUUID()}),409);
 const resumed=check(await inject('POST',path,member,{...start,expectedVersion:native.version,commandId:randomUUID()}),200);assert.equal(resumed.currentStatus,'in_progress');
 const historical=check(await inject('GET',clearancePath,ownerA),200);assert.equal(historical.clearance.id,cleared.clearance.id);assert.equal(historical.clearance.reviewedVersion,native.version);
});

test('PulseDesk agent advances exact retained vendor engagement with atomic verified readback',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900004,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic vendor follow-through',description:'Operational context',status:'waiting_vendor',category:'it_infrastructure',priority:'normal'}).returning();
 const [vendor]=await db.insert(directoryOrganizations).values({tenantId:t,name:'Synthetic vendor follow-through',normalizedName:'synthetic vendor follow-through',type:'vendor',createdByUserId:ownerA.id,updatedByUserId:ownerA.id}).returning();
 const base='/v1/modules/pulsedesk/tickets/'+ticket.id+'/vendor-engagements';
 const row=check(await inject('POST',base,member,{vendorOrganizationId:vendor.id,status:'requested',referenceCode:'SYNTHETIC-1'}),201);
 const path=base+'/'+row.id;
 assert.equal(check(await inject('GET',path,member),200).engagement.version,row.version);
 check(await inject('GET',path,viewer),403);check(await inject('GET',path,ownerB),404);
 const command={expectedVersion:row.version,expectedTicketVersion:ticket.version,commandId:randomUUID(),status:'scheduled',referenceCode:'SYNTHETIC-2',expectedAt:'2027-01-15T15:00:00.000Z'};
 check(await inject('PATCH',path,member,{...command,expectedTicketVersion:ticket.version+1}),409);
 check(await inject('PATCH',path,member,{...command,expectedVersion:row.version+1}),409);
 const attempts=await Promise.all([inject('PATCH',path,member,command),inject('PATCH',path,member,command)]);
 const saved=check(attempts[0],200);assert.deepEqual(check(attempts[1],200),saved);assert.equal(saved.status,'scheduled');assert.equal(saved.version,row.version+1);assert.equal(saved.expectedAt,command.expectedAt);
 const recovered=check(await inject('GET',path,member),200);assert.equal(recovered.commandId,command.commandId);assert.deepEqual(recovered.engagement,saved);
 assert.equal(check(await inject('GET',path,ownerA),200).commandId,null);
 check(await inject('PATCH',path,member,{...command,status:'completed'}),409);
 check(await inject('PATCH',path,ownerB,command),404);check(await inject('PATCH',path,viewer,command),403);
 const [actual]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(actual.status,ticket.status);assert.equal(actual.version,ticket.version);assert.equal(actual.assignedToUserId,ticket.assignedToUserId);
 const rows=await db.select().from(pulsedeskVendorEngagements).where(eq(pulsedeskVendorEngagements.ticketId,ticket.id));assert.equal(rows.length,1);
 const events=await db.select().from(pulsedeskRequestEvents).where(eq(pulsedeskRequestEvents.requestId,ticket.id));
 assert.equal(events.filter(e=>e.metadata?.action==='exact_vendor_followthrough').length,1);
 assert.equal(events.filter(e=>e.visibility==='requester'&&e.eventType==='vendor_updated').length,2);
 assert.ok(events.filter(e=>e.visibility==='requester').every(e=>!Object.hasOwn(e.metadata??{},'commandId')&&!Object.hasOwn(e.metadata??{},'referenceCode')));
});

test('PulseDesk facility task assigned worker starts and resolves then independent manager closes exact native request',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900005,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic facility linked service',description:'Operational context',status:'triage',category:'it_infrastructure',priority:'normal'}).returning();
 const request=check(await inject('POST','/v1/modules/pulsedesk/facility-requests',member,{ticketId:ticket.id,title:'Inspect synthetic operational equipment',requestType:'maintenance',priority:'normal',phiAcknowledged:true}),201);
 const path='/v1/modules/pulsedesk/facility-requests/'+request.id+'/work';
 assert.deepEqual(check(await inject('GET',path,ownerA),200).actions,['assign']);
 check(await inject('GET',path,member),404);check(await inject('GET',path,viewer),403);check(await inject('GET',path,ownerB),404);
 const cmd=(action:string,expectedVersion:number,assignee:string|null=null)=>({action,expectedVersion,assignee,commandId:randomUUID(),confirmed:true});
 check(await inject('POST',path,ownerA,cmd('assign',request.version,viewer.id)),409);
 const assign=cmd('assign',request.version,member.id),assigned=check(await inject('POST',path,ownerA,assign),200);
 assert.equal(assigned.request.status,'assigned');assert.equal(assigned.request.assignedToUserId,member.id);
 const start=cmd('start',assigned.request.version);
 check(await inject('POST',path,ownerA,start),409);
 check(await inject('POST',path,member,{...start,expectedVersion:request.version}),409);
 const starts=await Promise.all([inject('POST',path,member,start),inject('POST',path,member,start)]);
 const working=check(starts[0],200);assert.equal(check(starts[1],200).receipt.id,working.receipt.id);assert.equal(working.request.status,'in_progress');
 const resolved=check(await inject('POST',path,member,cmd('resolve',working.request.version)),200);assert.equal(resolved.request.status,'resolved');
 check(await inject('POST',path,member,cmd('close',resolved.request.version)),409);
 assert.deepEqual(check(await inject('GET',path,ownerA),200).actions,['close','return']);
 const returned=check(await inject('POST',path,ownerA,cmd('return',resolved.request.version)),200);assert.equal(returned.request.status,'assigned');
 const restarted=check(await inject('POST',path,member,cmd('start',returned.request.version)),200);
 const reResolved=check(await inject('POST',path,member,cmd('resolve',restarted.request.version)),200);
 const closed=check(await inject('POST',path,ownerA,cmd('close',reResolved.request.version)),200);
 assert.equal(closed.request.status,'closed');assert.equal(closed.request.assignedToUserId,member.id);assert.equal(closed.request.ticketId,ticket.id);
 assert.equal(check(await inject('GET',path,ownerA),200).receipt.id,closed.receipt.id);
 check(await inject('POST',path,ownerA,cmd('close',closed.request.version)),409);
 const [unchanged]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(unchanged.version,ticket.version);assert.equal(unchanged.status,ticket.status);
 const rows=await db.select().from(pulsedeskFacilityRequests).where(eq(pulsedeskFacilityRequests.id,request.id));assert.equal(rows.length,1);assert.equal(rows[0].version,request.version+7);
 const receipts=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityId,request.id),eq(activityFeed.action,'exact_facility_work')));assert.equal(receipts.length,7);
});

test('PulseDesk actual work minutes exact owner recovery rejects changed or foreign replay without duplicate time',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900006,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic actual work time',description:'Operational context',status:'in_progress',category:'it_infrastructure',priority:'normal'}).returning();
 const path='/v1/modules/pulsedesk/tickets/'+ticket.id+'/time-entries',key='pulsedesk:time:'+randomUUID(),head={'idempotency-key':key},read=path+'/by-key?key='+encodeURIComponent(key);
 const input={minutes:15,workType:'remote',description:'Reviewed operational configuration.',expectedVersion:ticket.version,phiAcknowledged:true};
 check(await inject('GET',read,member),404);
 check(await inject('POST',path,member,{...input,expectedVersion:ticket.version+1},head),409);
 const attempts=await Promise.all([inject('POST',path,member,input,head),inject('POST',path,member,input,head)]);
 assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);assert.equal(attempts[0].json().timeEntry.id,attempts[1].json().timeEntry.id);
 const exact=check(await inject('GET',read,member),200);assert.equal(exact.timeEntry.minutes,15);assert.equal(exact.timeEntry.userId,member.id);assert.equal(exact.timeEntry.idempotencyKey,key);
 check(await inject('GET',read,ownerA),404);check(await inject('GET',read,viewer),403);check(await inject('GET',read,ownerB),404);
 check(await inject('POST',path,ownerA,input,head),409);check(await inject('POST',path,member,{...input,minutes:20},head),409);
 const entries=await db.select().from(pulsedeskTimeEntries).where(eq(pulsedeskTimeEntries.ticketId,ticket.id));assert.equal(entries.length,1);
 const [unchanged]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(unchanged.status,ticket.status);assert.equal(unchanged.version,ticket.version);
 const events=await db.select().from(pulsedeskRequestEvents).where(eq(pulsedeskRequestEvents.requestId,ticket.id));assert.equal(events.length,1);assert.equal(events[0].visibility,'internal');
});
test('PulseDesk internal shift handoff exact actor version and no requester delivery',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900007,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic shift handoff',description:'Operational context',status:'in_progress',category:'it_infrastructure',priority:'normal'}).returning();
 const path='/v1/modules/pulsedesk/tickets/'+ticket.id+'/internal-notes',key='pulsedesk:handoff:'+randomUUID(),head={'idempotency-key':key},read=path+'/by-key?key='+encodeURIComponent(key);
 const input={body:'Internal operational handoff\n\nWork actually performed:\nChecked configuration.\n\nCurrent observed state:\nAwaiting local operator.\n\nRemaining next action:\nInspect office equipment.',expectedVersion:ticket.version,phiAcknowledged:true};
 check(await inject('GET',read,member),404);
 check(await inject('POST',path,member,{body:input.body,phiAcknowledged:true},{'idempotency-key':'pulsedesk:handoff:'+randomUUID()}),422);

 check(await inject('POST',path,member,{...input,expectedVersion:ticket.version+1},head),409);
 const attempts=await Promise.all([inject('POST',path,member,input,head),inject('POST',path,member,input,head)]);
 assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);assert.equal(attempts[0].json().message.id,attempts[1].json().message.id);assert.equal(attempts[0].json().notification,null);
 const exact=check(await inject('GET',read,member),200);assert.equal(exact.message.body,input.body);assert.equal(exact.message.authorUserId,member.id);assert.equal(exact.expectedVersion,ticket.version);
 check(await inject('GET',read,ownerA),404);check(await inject('GET',read,viewer),403);check(await inject('GET',read,ownerB),404);
 check(await inject('POST',path,ownerA,input,head),409);check(await inject('POST',path,member,{...input,expectedVersion:ticket.version+1},head),409);check(await inject('POST',path,member,{...input,body:'Changed evidence'},head),409);
 const actual=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+ticket.id,member),200);assert.equal(actual.messages.length,1);assert.equal(actual.messages[0].visibility,'internal');assert.equal(actual.events.length,1);assert.equal(actual.events[0].visibility,'internal');
 const requester=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+ticket.id,viewer),200);assert.equal(requester.messages.length,0);assert.equal(requester.events.length,0);
 const [unchanged]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(unchanged.status,ticket.status);assert.equal(unchanged.version,ticket.version);
 const ackPath='/v1/modules/pulsedesk/tickets/'+ticket.id+'/handoff-acknowledgement';
 const self=check(await inject('GET',ackPath,member),200);assert.equal(self.canAcknowledge,false);assert.equal(self.handoff.body,input.body);
 const own={commandId:randomUUID(),messageId:self.handoff.messageId,expectedVersion:ticket.version,sourceDigest:self.handoff.sourceDigest,confirmedRead:true};
 check(await inject('POST',ackPath,member,own),409);check(await inject('POST',ackPath,ownerA,own),409);check(await inject('GET',ackPath,viewer),403);check(await inject('GET',ackPath,ownerB),404);
 const routed=check(await inject('POST','/v1/modules/pulsedesk/tickets/'+ticket.id+'/assignments',ownerA,{expectedVersion:ticket.version,assignedToUserId:ownerA.id}),200).ticket;
 const preview=check(await inject('GET',ackPath,ownerA),200);assert.equal(preview.canAcknowledge,true);assert.equal(preview.handoff.messageId,exact.message.id);assert.equal(preview.currentVersion,routed.version);
 check(await inject('POST',ackPath,ownerA,own),409);
 const cmd={...own,commandId:randomUUID(),expectedVersion:routed.version};
 check(await inject('POST',ackPath,ownerA,{...cmd,sourceDigest:'a'.repeat(64)}),409);
 const receipts=await Promise.all([inject('POST',ackPath,ownerA,cmd),inject('POST',ackPath,ownerA,cmd)]);
 const recorded=check(receipts[0],200).receipt;assert.deepEqual(check(receipts[1],200).receipt,recorded);assert.equal(recorded.acknowledgedBy,ownerA.id);assert.equal(recorded.sourceVersion,ticket.version);assert.equal(recorded.expectedVersion,routed.version);
 check(await inject('POST',ackPath,ownerA,{...cmd,commandId:randomUUID()}),409);
 assert.deepEqual(check(await inject('GET',ackPath+'?commandId='+cmd.commandId,ownerA),200).receipt,recorded);
 check(await inject('GET',ackPath+'?commandId='+cmd.commandId,member),404);
 const [afterAck]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(afterAck.version,routed.version);assert.equal(afterAck.status,routed.status);assert.equal(afterAck.assignedToUserId,ownerA.id);
 const newerKey='pulsedesk:handoff:'+randomUUID(),newer=check(await inject('POST',path,member,{...input,body:input.body+' Next shift check.',expectedVersion:routed.version},{'idempotency-key':newerKey}),201);
 const newView=check(await inject('GET',ackPath,ownerA),200);assert.equal(newView.handoff.messageId,newer.message.id);assert.equal(newView.canAcknowledge,true);
 check(await inject('POST',ackPath,ownerA,{...cmd,commandId:randomUUID()}),409);
 assert.deepEqual(check(await inject('GET',ackPath+'?commandId='+cmd.commandId,ownerA),200).receipt,recorded);
 const unclear={commandId:randomUUID(),messageId:newView.handoff.messageId,expectedVersion:routed.version,sourceDigest:newView.handoff.sourceDigest,confirmedRead:true,decision:'clarification_required',reason:'missing_next_action'};
 const {reason:omitted,...incomplete}=unclear;check(await inject('POST',ackPath,ownerA,incomplete),409);
 const clarification=check(await inject('POST',ackPath,ownerA,unclear),200).receipt;
 assert.equal(clarification.decision,'clarification_required');assert.equal(clarification.reason,'missing_next_action');assert.deepEqual(check(await inject('POST',ackPath,ownerA,unclear),200).receipt,clarification);
 check(await inject('POST',ackPath,ownerA,{...unclear,reason:'unclear_observed_state'}),409);
 const senderView=check(await inject('GET',ackPath,member),200);assert.equal(senderView.canRespond,true);assert.equal(senderView.canAcknowledge,false);
 const receiverView=check(await inject('GET',ackPath,ownerA),200);assert.equal(receiverView.canRespond,false);assert.equal(receiverView.canAcknowledge,false);
 const revisionKey='pulsedesk:handoff:'+randomUUID(),revision={...input,body:input.body+' Revised evidence: inspect switch port after confirming link.',expectedVersion:routed.version,respondTo:{receiptId:clarification.id,sourceDigest:clarification.sourceDigest}};
 const {respondTo:omittedSource,...ordinaryRevision}=revision;
 check(await inject('POST',path,member,ordinaryRevision,{'idempotency-key':revisionKey}),409);
 check(await inject('POST',path,ownerA,revision,{'idempotency-key':revisionKey}),409);
 check(await inject('POST',path,member,{...revision,respondTo:{...revision.respondTo,sourceDigest:'b'.repeat(64)}},{'idempotency-key':revisionKey}),409);
 const revised=check(await inject('POST',path,member,revision,{'idempotency-key':revisionKey}),201);
 assert.equal(revised.notification,null);assert.equal(check(await inject('POST',path,member,revision,{'idempotency-key':revisionKey}),200).message.id,revised.message.id);
 const exactRevision=check(await inject('GET',path+'/by-key?key='+encodeURIComponent(revisionKey),member),200);assert.deepEqual(exactRevision.respondTo,revision.respondTo);
 const finalView=check(await inject('GET',ackPath,ownerA),200);assert.equal(finalView.handoff.messageId,revised.message.id);assert.equal(finalView.canAcknowledge,true);assert.equal(finalView.receipt,null);
 assert.deepEqual(check(await inject('GET',ackPath+'?commandId='+unclear.commandId,ownerA),200).receipt,clarification);
 const followKey='pulsedesk:handoff-outcome:'+randomUUID(),followHead={'idempotency-key':followKey};
 const finalAck={...cmd,commandId:randomUUID(),messageId:finalView.handoff.messageId,sourceDigest:finalView.handoff.sourceDigest};
 const follow=(acknowledgementId:string)=>({...input,body:'Internal handoff follow-through\n\nOutcome: blocked\n\nObserved work: Local inspection attempted; equipment access unavailable.',expectedVersion:routed.version,handoffOutcome:{acknowledgementId,messageId:finalAck.messageId,sourceDigest:finalAck.sourceDigest,outcome:'blocked'}});
 check(await inject('POST',path,ownerA,follow(clarification.id),followHead),409);
 const finalReceipt=check(await inject('POST',ackPath,ownerA,finalAck),200).receipt;
 const action=follow(finalReceipt.id);
 const {handoffOutcome:missingLink,...unlinked}=action;check(await inject('POST',path,ownerA,unlinked,followHead),422);
 check(await inject('POST',path,ownerA,{...action,handoffOutcome:{...action.handoffOutcome,messageId:newView.handoff.messageId}},followHead),409);
 check(await inject('POST',path,ownerA,{...action,handoffOutcome:{...action.handoffOutcome,sourceDigest:'a'.repeat(64)}},followHead),409);
 assert.equal(check(await inject('GET',ackPath,ownerA),200).canRecordOutcome,true);
 check(await inject('POST',path,member,action,followHead),409);
 check(await inject('POST',path,viewer,action,followHead),403);
 check(await inject('POST',path,ownerB,action,followHead),404);
 check(await inject('POST',path,ownerA,{...action,expectedVersion:routed.version+1},followHead),409);
 const outcomeAttempts=await Promise.all([inject('POST',path,ownerA,action,followHead),inject('POST',path,ownerA,action,followHead)]);
 assert.deepEqual(outcomeAttempts.map(r=>r.statusCode).sort(),[200,201]);
 const outcome=outcomeAttempts[0].json().message;assert.equal(outcome.visibility,'internal');assert.equal(outcomeAttempts[1].json().message.id,outcome.id);assert.equal(outcomeAttempts[0].json().notification,null);
 const exactOutcome=check(await inject('GET',path+'/by-key?key='+encodeURIComponent(followKey),ownerA),200);assert.deepEqual(exactOutcome.handoffOutcome,action.handoffOutcome);
 check(await inject('GET',path+'/by-key?key='+encodeURIComponent(followKey),member),404);
 check(await inject('POST',path,ownerA,action,{'idempotency-key':'pulsedesk:handoff-outcome:'+randomUUID()}),409);
 check(await inject('POST',path,ownerA,{...action,body:action.body+' Modified'},followHead),409);
 const done=check(await inject('GET',ackPath,ownerA),200);assert.equal(done.canRecordOutcome,false);assert.equal(done.outcome.messageId,outcome.id);assert.equal(done.outcome.outcome,'blocked');
 const [afterRevision]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(afterRevision.version,routed.version);assert.equal(afterRevision.status,routed.status);assert.equal(afterRevision.assignedToUserId,ownerA.id);

 const afterRequester=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+ticket.id,viewer),200);assert.equal(afterRequester.messages.length,0);assert.ok(afterRequester.events.every((e:any)=>e.visibility==='requester'));assert.doesNotMatch(JSON.stringify(afterRequester.events),/exact_handoff_acknowledgement|Source|Next shift check/);

});
test('PulseDesk exact equipment issue creation locks recorded asset identity and routing',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const asset=check(await inject('POST','/v1/modules/pulsedesk/assets',member,{assetTag:'EXACT-ISSUE-85',name:'Office scanner',equipmentType:'operational_equipment',locationLabel:'Room A',phiAcknowledged:true}),201);
 const path='/v1/modules/pulsedesk/tickets',input={summary:'Equipment issue: EXACT-ISSUE-85',description:'Observed paper feed issue',category:'other',ticketTypeKey:'incident',priority:'normal',assetId:asset.id,locationLabel:'Room A',expectedAssetVersion:asset.version,phiAcknowledged:true};
 check(await inject('POST',path,member,{...input,expectedAssetVersion:asset.version+1}),409);
 check(await inject('POST',path,member,{...input,locationLabel:'Room B'}),409);
 const foreign=await inject('POST',path,ownerB,input);assert.ok([404,409].includes(foreign.statusCode),foreign.body);
 check(await inject('POST',path,viewer,input),403);
 const command={...input,requestId:randomUUID()};
 const saved=check(await inject('POST',path,member,command),201);assert.equal(saved.createRequestId,command.requestId);assert.equal(saved.tenantId,t);assert.equal(saved.assetId,asset.id);assert.equal(saved.locationLabel,'Room A');assert.equal(saved.version,1);
 const writes=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.assetId,asset.id));assert.equal(writes.length,1);assert.equal(writes[0].createdByUserId,member.id);
 const updated=check(await inject('PATCH','/v1/modules/pulsedesk/assets/'+asset.id,member,{expectedVersion:asset.version,locationLabel:'Room C',phiAcknowledged:true}),200);
 assert.equal(updated.version,asset.version+1);check(await inject('POST',path,member,input),409);
 const replay=check(await inject('POST',path,member,command),200);assert.equal(replay.id,saved.id);assert.equal(replay.replayed,true);
 const receiptPath=path+'/creation/'+command.requestId;
 const receipt=check(await inject('GET',receiptPath,member),200);assert.equal(receipt.ticket.id,saved.id);assert.equal(receipt.createRequestId,command.requestId);
 check(await inject('POST',path,member,{...command,summary:'Changed request summary'}),409);
 check(await inject('GET',receiptPath,ownerA),404);
 check(await inject('GET',receiptPath,ownerB),404);
 check(await inject('GET',receiptPath,viewer),403);
 const privateDetail=check(await inject('GET',path+'/'+saved.id,member),200);
 assert.ok(privateDetail.events.every((event:any)=>!event.metadata?.createReceipt));
 const done=check(await inject('POST',path+'/'+saved.id+'/actions/resolve',member,{expectedVersion:saved.version}),200);
 const closed=check(await inject('POST',path+'/'+saved.id+'/actions/close',member,{expectedVersion:done.version}),200);
 const reopened=check(await inject('POST',path+'/'+saved.id+'/transitions',member,{expectedVersion:closed.version,toStatus:'triage'}),200);
 assert.equal(reopened.status,'triage');assert.equal(reopened.resolvedAt,null);assert.equal(reopened.closedAt,null);assert.ok(reopened.reopenedAt);

 const unchanged=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.assetId,asset.id));assert.equal(unchanged.length,1);assert.equal(unchanged[0].locationLabel,'Room A');
});
test('PulseDesk linked facility intake exact native ticket command and actor recovery',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900008,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic linked facility intake',description:'Operational context',status:'in_progress',category:'it_infrastructure',priority:'normal',locationLabel:'Room A'}).returning();
 const path='/v1/modules/pulsedesk/tickets/'+ticket.id+'/facility-intake',commandId=randomUUID(),read=path+'?commandId='+commandId;
 const input={commandId,expectedVersion:ticket.version,title:'Inspect office door latch',requestType:'maintenance',priority:'normal',phiAcknowledged:true};
 check(await inject('GET',read,member),404);check(await inject('POST',path,member,{...input,expectedVersion:ticket.version+1}),409);
 check(await inject('POST',path,viewer,input),403);check(await inject('POST',path,ownerB,input),404);
 const attempts=await Promise.all([inject('POST',path,member,input),inject('POST',path,member,input)]);
 assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);assert.equal(attempts[0].json().receipt.facilityId,attempts[1].json().receipt.facilityId);
 const exact=check(await inject('GET',read,member),200);assert.equal(exact.receipt.locationLabel,'Room A');assert.equal(exact.receipt.expectedVersion,ticket.version);assert.equal(exact.facilityStatus,'new');
 check(await inject('GET',read,ownerA),404);check(await inject('GET',read,viewer),403);check(await inject('GET',read,ownerB),404);
 check(await inject('POST',path,ownerA,input),409);check(await inject('POST',path,member,{...input,title:'Changed work'}),409);
 const rows=await db.select().from(pulsedeskFacilityRequests).where(eq(pulsedeskFacilityRequests.ticketId,ticket.id));assert.equal(rows.length,1);assert.equal(rows[0].requestedByUserId,member.id);assert.equal(rows[0].locationLabel,'Room A');assert.equal(rows[0].assignedToUserId,null);
 const events=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityId,ticket.id),eq(activityFeed.action,'exact_facility_intake')));assert.equal(events.length,1);
 const [unchanged]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(unchanged.status,ticket.status);assert.equal(unchanged.version,ticket.version);
});

test('PulseDesk published knowledge outcome pins exact internal procedure and ticket revision',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [ticket]=await db.insert(pulsedeskRequests).values({tenantId:t,number:900009,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic procedure outcome',description:'Operational context',status:'in_progress',category:'it_infrastructure',priority:'normal'}).returning();
 const knowledge='/v1/modules/pulsedesk/knowledge',create=(actor:any,title:string,status='published',visibility='internal')=>inject('POST',knowledge,actor,{title,body:'Check recorded operational state.',status,visibility,phiAcknowledged:true});
 const article=check(await create(ownerA,'Synthetic internal guide 91'),201),draft=check(await create(ownerA,'Synthetic draft guide 91','draft'),201),external=check(await create(ownerA,'Synthetic requester guide 91','published','requester'),201),foreign=check(await create(ownerB,'Synthetic foreign guide 91'),201);
 const path='/v1/modules/pulsedesk/tickets/'+ticket.id+'/internal-notes',key='pulsedesk:knowledge:'+randomUUID(),head={'idempotency-key':key},read=path+'/by-key?key='+encodeURIComponent(key);
 const make=(a:any)=>({body:`Internal procedure: ${a.title} (version ${a.version})\nOutcome: partially_applied\nObserved work: Reviewed configuration; further access required.`,expectedVersion:ticket.version,knowledgeSource:{articleId:a.id,articleVersion:a.version,title:a.title,outcome:'partially_applied'},phiAcknowledged:true});
 const input=make(article);for(const forbidden of [draft,external,foreign])check(await inject('POST',path,member,make(forbidden),head),409);
 check(await inject('POST',path,member,{...input,expectedVersion:ticket.version+1},head),409);check(await inject('POST',path,viewer,input,head),403);
 check(await inject('POST',path,member,{...input,body:'Unmatched evidence'},head),422);
 const attempts=await Promise.all([inject('POST',path,member,input,head),inject('POST',path,member,input,head)]);assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,201]);assert.equal(attempts[0].json().message.id,attempts[1].json().message.id);assert.equal(attempts[0].json().notification,null);
 const exact=check(await inject('GET',read,member),200);assert.deepEqual(exact.knowledgeSource,input.knowledgeSource);assert.equal(exact.message.body,input.body);assert.equal(exact.message.authorUserId,member.id);
 check(await inject('PATCH',knowledge+'/'+article.id,ownerA,{expectedVersion:article.version,body:'Revised procedure.',phiAcknowledged:true}),200);
 check(await inject('POST',path,member,input,{'idempotency-key':'pulsedesk:knowledge:'+randomUUID()}),409);assert.equal(check(await inject('POST',path,member,input,head),200).message.id,exact.message.id);
 check(await inject('POST',path,ownerA,input,head),409);check(await inject('GET',read,ownerA),404);check(await inject('GET',read,viewer),403);
 const record=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+ticket.id,member),200);assert.equal(record.messages.length,1);assert.equal(record.events.length,1);assert.deepEqual(record.events[0].metadata.knowledgeSource,input.knowledgeSource);
 const requester=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+ticket.id,viewer),200);assert.equal(requester.messages.length,0);assert.equal(requester.events.length,0);
 const [same]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(same.version,ticket.version);assert.equal(same.status,ticket.status);
});

test('PulseDesk exact manager bulk routing commits all assignments once with native history and exact actor receipt',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const tickets=await db.insert(pulsedeskRequests).values([900010,900011].map(number=>({tenantId:t,number,createdByUserId:viewer.id,assignedToUserId:ownerA.id,summary:'Synthetic batch route '+number,description:'Operational context',status:'in_progress' as const,category:'it_infrastructure' as const,priority:'normal' as const}))).returning();
 await db.insert(pulsedeskTicketAssignments).values(tickets.map(r=>({tenantId:t,ticketId:r.id,assignedToUserId:ownerA.id,assignedByUserId:ownerA.id})));
 const queue=check(await inject('POST','/v1/modules/pulsedesk/queues',ownerA,{name:'Synthetic batch infrastructure'}),201),team=check(await inject('POST','/v1/modules/pulsedesk/teams',ownerA,{name:'Synthetic batch systems',queueId:queue.id}),201);
 const path='/v1/modules/pulsedesk/tickets/bulk-assignment',key=randomUUID(),input={commandId:key,confirmed:true,assignedToUserId:member.id,queueId:queue.id,teamId:team.id,tickets:tickets.map(r=>({id:r.id,expectedVersion:r.version}))};const read=path+'?commandId='+key;
 check(await inject('GET',read,ownerA),404);check(await inject('POST',path,member,input),403);check(await inject('POST',path,viewer,input),403);check(await inject('POST',path,ownerB,input),409);
 check(await inject('POST',path,ownerA,{...input,queueId:null}),409);check(await inject('POST',path,ownerA,{...input,assignedToUserId:viewer.id}),409);check(await inject('POST',path,ownerA,{...input,tickets:[input.tickets[0],{...input.tickets[1],expectedVersion:input.tickets[1].expectedVersion+1}]}),409);
 const noWrite=await db.select().from(pulsedeskTicketAssignments).where(inArray(pulsedeskTicketAssignments.ticketId,tickets.map(r=>r.id)));assert.equal(noWrite.length,2);assert.ok(noWrite.every(r=>!r.endedAt));
 const race=await Promise.all([inject('POST',path,ownerA,input),inject('POST',path,ownerA,input)]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);const receipt=race[0].json().receipt;assert.deepEqual(receipt,race[1].json().receipt);assert.equal(receipt.tickets.length,2);assert.equal(receipt.assignedToUserId,member.id);assert.deepEqual(check(await inject('GET',read,ownerA),200).receipt,receipt);check(await inject('GET',read,member),403);check(await inject('GET',read,ownerB),404);check(await inject('POST',path,ownerA,{...input,assignedToUserId:ownerA.id}),409);
 const history=await db.select().from(pulsedeskTicketAssignments).where(inArray(pulsedeskTicketAssignments.ticketId,tickets.map(r=>r.id)));assert.equal(history.length,4);for(const ticket of tickets){const rows=history.filter(r=>r.ticketId===ticket.id),active=rows.find(r=>!r.endedAt)!;assert.equal(rows.length,2);assert.equal(active.assignedToUserId,member.id);assert.equal(active.queueId,queue.id);assert.equal(active.teamId,team.id);assert.equal(active.id,receipt.tickets.find((r:any)=>r.id===ticket.id).assignmentId);const [saved]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,ticket.id));assert.equal(saved.version,ticket.version+1);assert.equal(saved.status,ticket.status);assert.equal(saved.assignedToUserId,member.id);}
});

test('PulseDesk exact related ticket link mirrors internal evidence and independent release without merging',async()=>{
 const t=ownerA.currentTenantId,check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const [source,peer]=await db.insert(pulsedeskRequests).values([900012,900013].map(number=>({tenantId:t,number,createdByUserId:viewer.id,assignedToUserId:member.id,summary:'Synthetic related '+number,description:'Operational context',status:'in_progress' as const,category:'it_infrastructure' as const,priority:'normal' as const}))).returning();
 const route=(id:string)=>'/v1/modules/pulsedesk/tickets/'+id+'/relationships',path=route(source.id),read=path+'?version='+source.version;
 const cmd={sourceVersion:source.version,peerId:peer.id,peerVersion:peer.version,commandId:randomUUID(),confirmed:true,action:'link',relationship:'same_incident'};
 check(await inject('GET',read,viewer),403);check(await inject('GET',read,ownerB),404);assert.deepEqual(check(await inject('GET',read,member),200).links,[]);
 check(await inject('POST',path,member,{...cmd,peerId:source.id}),409);check(await inject('POST',path,member,{...cmd,peerVersion:peer.version+1}),409);
 const race=await Promise.all([inject('POST',path,member,cmd),inject('POST',path,member,cmd)]);const first=check(race[0],200);assert.deepEqual(check(race[1],200),first);assert.equal(first.links.length,1);assert.equal(first.links[0].linkCommandId,cmd.commandId);assert.equal(first.links[0].peerId,peer.id);assert.equal(first.links[0].canRelease,true);
 check(await inject('POST',path,member,{...cmd,commandId:randomUUID()}),409);check(await inject('POST',path,ownerA,cmd),409);
 const mirrored=check(await inject('GET',route(peer.id)+'?version='+peer.version,ownerA),200);assert.equal(mirrored.links[0].peerId,source.id);assert.equal(mirrored.links[0].linkId,cmd.commandId);assert.equal(mirrored.links[0].linkCommandId,null);assert.equal(mirrored.links[0].canRelease,true);
 const release={sourceVersion:peer.version,peerId:source.id,peerVersion:source.version,commandId:randomUUID(),confirmed:true,action:'release',linkId:cmd.commandId};const released=check(await inject('POST',route(peer.id),ownerA,release),200);assert.ok(released.links[0].releasedAt);assert.equal(released.links[0].releaseCommandId,release.commandId);assert.deepEqual(check(await inject('POST',route(peer.id),ownerA,release),200),released);
 const final=check(await inject('GET',read,member),200);assert.equal(final.links[0].releasedAt,released.links[0].releasedAt);assert.equal(final.links[0].canRelease,false);
 for(const row of [source,peer]){const [actual]=await db.select().from(pulsedeskRequests).where(eq(pulsedeskRequests.id,row.id));assert.equal(actual.status,row.status);assert.equal(actual.version,row.version);const events=await db.select().from(pulsedeskRequestEvents).where(eq(pulsedeskRequestEvents.requestId,row.id));assert.equal(events.length,2);assert.ok(events.every(e=>e.visibility==='internal'));const requester=check(await inject('GET','/v1/modules/pulsedesk/tickets/'+row.id,viewer),200);assert.equal(requester.events.length,0);assert.equal(requester.messages.length,0);}
});
