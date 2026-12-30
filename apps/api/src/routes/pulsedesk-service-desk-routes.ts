import {z} from 'zod';
import { createHash,randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db.js';
import {
  activityFeed,
  directoryContacts,
  directoryOrganizationContacts,
  directoryOrganizations,
  directorySiteContacts,
  directorySites,
  modules,
  pulsedeskAssets,
  pulsedeskDepartments,
  pulsedeskFacilityRequests,
  pulsedeskKnowledgeArticles,
  pulsedeskNotificationPreferences,
  pulsedeskQueues,
  pulsedeskRequestEvents,
  pulsedeskRequests,
  pulsedeskRequestSequences,
  pulsedeskSavedViews,
  pulsedeskSlaEvents,
  pulsedeskSlaPolicies,
  pulsedeskSupplyRequests,
  pulsedeskTags,
  pulsedeskTeamMembers,
  pulsedeskTeams,
  pulsedeskTicketAssignments,
  pulsedeskTicketMessages,
  pulsedeskTicketOptions,
  pulsedeskTicketTags,
  pulsedeskTimeEntries,
  pulsedeskVendorEngagements,
} from '../schema.js';
import {
  requireTenantMember,
  requireTenantModuleAccess,
  requireTenantModuleWriteAccess,
} from '../lib/tenant-auth.js';
import { getTenantMembership, resolveTenantModuleAccess } from '../lib/tenant-entitlements.js';
import {
  createAttachment,
  getAttachmentContent,
  listAttachments,
  softDeleteAttachment,
} from '../lib/shared-attachments.js';
import { enqueueOutboxMessage } from '../lib/shared-notification-outbox.js';
import {
  createContact,
  createOrganization,
  createSite,
  DirectoryFailure,
  associateOrganizationContact,
  associateSiteContact,
  listContacts,
  listOrganizations,
  listSites,
  upsertModuleProfile,
  type DirectoryActor,
  type DirectoryPage,
} from '../lib/business-directory.js';
import {
  assertPulseDeskTicketTransition,
  assertNoProhibitedPhi,
  calculatePulseDeskSlaTargets,
  PULSEDESK_SAFE_BULK_ACTIONS,
  PULSEDESK_TICKET_CATEGORIES,
  PULSEDESK_TICKET_PRIORITIES,
  PULSEDESK_TICKET_STATUSES,
  PULSEDESK_TICKET_TYPES,
  pulseDeskBoolean,
  pulseDeskEnum,
  pulseDeskHumanId,
  pulseDeskId,
  pulseDeskIdempotencyKey,
  pulseDeskInteger,
  pulseDeskObject,
  pulseDeskSafeSlug,
  pulseDeskSlaProjection,
  pulseDeskText,
  requireNoPhiAcknowledgement,
  PulseDeskServiceDeskError,
  type PulseDeskTicketStatus,
} from '../lib/pulsedesk-service-desk.js';

const readGuards = [requireTenantMember, requireTenantModuleAccess('pulsedesk')];
const writeGuards = [...readGuards, requireTenantModuleWriteAccess];

type PulseDeskContext = { tenantId: string; role: 'owner' | 'admin' | 'member'; viaPlatformRole: boolean };
type PulseDeskUser = { id: string; email?: string; name?: string | null };
type Executor = Pick<typeof db, 'insert'>;

function tenant(request: FastifyRequest): string {
  return ((request as any).tenantContext as PulseDeskContext).tenantId;
}

function user(request: FastifyRequest): string {
  return ((request as any).user as PulseDeskUser).id;
}

function capabilities(request: FastifyRequest) {
  const ctx = (request as any).tenantContext as PulseDeskContext;
  const access = (request as any).tenantModuleAccessLevel as string | undefined;
  return {
    access,
    canViewInternal: ctx.viaPlatformRole || ctx.role === 'owner' || ctx.role === 'admin' || access === 'manager' || access === 'user',
    canManage: ctx.viaPlatformRole || ctx.role === 'owner' || ctx.role === 'admin' || access === 'manager',
  };
}

async function requirePulseDeskInternalAccess(request: FastifyRequest, reply: FastifyReply) {
  if (capabilities(request).canViewInternal) return;
  return reply.code(403).send({ error: 'PulseDesk service-agent access is required', code: 'PULSEDESK_INTERNAL_ACCESS_REQUIRED' });
}

async function requirePulseDeskManager(request: FastifyRequest, reply: FastifyReply) {
  if (capabilities(request).canManage) return;
  return reply.code(403).send({ error: 'PulseDesk manager access is required', code: 'PULSEDESK_MANAGER_REQUIRED' });
}

const internalGuards = [...writeGuards, requirePulseDeskInternalAccess];
const managerGuards = [...writeGuards, requirePulseDeskManager];

function handleError(reply: FastifyReply, error: unknown): boolean {
  if (error instanceof DirectoryFailure) {
    reply.code(error.statusCode).send({ error: error.message, code: error.code, ...error.safeFields });
    return true;
  }
  if (!(error instanceof PulseDeskServiceDeskError)) return false;
  reply.code(error.statusCode).send({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) });
  return true;
}

function notFound(reply: FastifyReply, entity: string) {
  return reply.code(404).send({ error: `${entity} not found`, code: `PULSEDESK_${entity.toUpperCase().replaceAll(' ', '_')}_NOT_FOUND` });
}

async function audit(executor: Executor, input: {
  tenantId: string;
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}) {
  await executor.insert(activityFeed).values({
    tenantId: input.tenantId,
    userId: input.userId,
    action: input.action,
    entityType: `pulsedesk_${input.entityType}`,
    entityId: input.entityId,
    metadata: input.metadata ?? {},
  });
}

async function pulseDeskModuleId(): Promise<string> {
  const [row] = await db.select({ id: modules.id }).from(modules).where(eq(modules.slug, 'pulsedesk')).limit(1);
  if (!row) throw new Error('PulseDesk module registry row is missing');
  return row.id;
}

function directoryActor(request: FastifyRequest): DirectoryActor {
  return { tenantId: tenant(request), userId: user(request), moduleSlug: 'pulsedesk' };
}

function directoryPage(query: Record<string, unknown>): DirectoryPage {
  const limit = Number(query.limit ?? 25);
  const offset = Number(query.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new PulseDeskServiceDeskError('limit is invalid', 'PULSEDESK_LIMIT_INVALID', 'limit');
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) throw new PulseDeskServiceDeskError('offset is invalid', 'PULSEDESK_OFFSET_INVALID', 'offset');
  return { limit, offset };
}

async function ticketRow(tenantId: string, id: string, includeArchived = false) {
  const conditions = [eq(pulsedeskRequests.tenantId, tenantId), eq(pulsedeskRequests.id, id)];
  if (!includeArchived) conditions.push(isNull(pulsedeskRequests.archivedAt));
  const [row] = await db.select().from(pulsedeskRequests).where(and(...conditions)).limit(1);
  return row ?? null;
}

function ticketView(row: typeof pulsedeskRequests.$inferSelect, atRiskPercent = 80) {
  return {
    ...row,
    humanId: pulseDeskHumanId(row.number),
    sla: pulseDeskSlaProjection({
      status: row.status,
      createdAt: row.createdAt,
      responseDueAt: row.responseDueAt,
      resolutionDueAt: row.resolutionDueAt,
      firstRespondedAt: row.firstRespondedAt,
      resolvedAt: row.resolvedAt,
      atRiskPercent,
    }),
  };
}

async function assertDirectoryReferences(input: {
  tenantId: string;
  organizationId?: string | null;
  siteId?: string | null;
  contactId?: string | null;
}) {
  if (input.siteId && !input.organizationId) {
    throw new PulseDeskServiceDeskError('A facility/site requires its service client', 'PULSEDESK_ORGANIZATION_REQUIRED', 'directoryOrganizationId');
  }
  if (input.contactId && !input.organizationId) {
    throw new PulseDeskServiceDeskError('A requester contact requires its service client', 'PULSEDESK_ORGANIZATION_REQUIRED', 'directoryOrganizationId');
  }
  if (input.organizationId) {
    const [organization] = await db.select({ id: directoryOrganizations.id, type: directoryOrganizations.type })
      .from(directoryOrganizations).where(and(
        eq(directoryOrganizations.tenantId, input.tenantId),
        eq(directoryOrganizations.id, input.organizationId),
        isNull(directoryOrganizations.archivedAt),
      )).limit(1);
    if (!organization) throw new PulseDeskServiceDeskError('Service client not found', 'PULSEDESK_DIRECTORY_REFERENCE_NOT_FOUND', 'directoryOrganizationId', 404);
  }
  if (input.siteId) {
    const [site] = await db.select({ id: directorySites.id, organizationId: directorySites.organizationId })
      .from(directorySites).where(and(
        eq(directorySites.tenantId, input.tenantId),
        eq(directorySites.id, input.siteId),
        isNull(directorySites.archivedAt),
      )).limit(1);
    if (!site || site.organizationId !== input.organizationId) {
      throw new PulseDeskServiceDeskError('Facility/site not found', 'PULSEDESK_DIRECTORY_REFERENCE_NOT_FOUND', 'directorySiteId', 404);
    }
  }
  if (input.contactId) {
    const [contact] = await db.select({ id: directoryContacts.id }).from(directoryContacts).where(and(
      eq(directoryContacts.tenantId, input.tenantId), eq(directoryContacts.id, input.contactId), isNull(directoryContacts.archivedAt),
    )).limit(1);
    if (!contact) throw new PulseDeskServiceDeskError('Requester contact not found', 'PULSEDESK_DIRECTORY_REFERENCE_NOT_FOUND', 'requesterContactId', 404);
    const [organizationLink] = await db.select({ id: directoryOrganizationContacts.id }).from(directoryOrganizationContacts).where(and(
      eq(directoryOrganizationContacts.tenantId, input.tenantId),
      eq(directoryOrganizationContacts.organizationId, input.organizationId!),
      eq(directoryOrganizationContacts.contactId, input.contactId),
    )).limit(1);
    const [siteLink] = input.siteId
      ? await db.select({ id: directorySiteContacts.id }).from(directorySiteContacts).where(and(
        eq(directorySiteContacts.tenantId, input.tenantId),
        eq(directorySiteContacts.siteId, input.siteId),
        eq(directorySiteContacts.contactId, input.contactId),
      )).limit(1)
      : [];
    if (!organizationLink && !siteLink) {
      throw new PulseDeskServiceDeskError('Requester contact is not associated with the selected service client/site', 'PULSEDESK_CONTACT_ASSOCIATION_INVALID', 'requesterContactId');
    }
  }
}

async function assertOperationalReferences(input: {
  tenantId: string;
  organizationId?: string | null;
  siteId?: string | null;
  contactId?: string | null;
  departmentId?: string | null;
  assetId?: string | null;
  queueId?: string | null;
  teamId?: string | null;
  slaPolicyId?: string | null;
}) {
  await assertDirectoryReferences(input);
  if (input.departmentId) {
    const checkOrganization = Object.prototype.hasOwnProperty.call(input, 'organizationId');
    const checkSite = Object.prototype.hasOwnProperty.call(input, 'siteId');
    const [department] = await db.select().from(pulsedeskDepartments).where(and(
      eq(pulsedeskDepartments.tenantId, input.tenantId), eq(pulsedeskDepartments.id, input.departmentId),
      eq(pulsedeskDepartments.active, true), isNull(pulsedeskDepartments.archivedAt),
    )).limit(1);
    if (!department
      || (checkOrganization && department.directoryOrganizationId && department.directoryOrganizationId !== input.organizationId)
      || (checkSite && department.directorySiteId && department.directorySiteId !== input.siteId)) {
      throw new PulseDeskServiceDeskError('Department not found', 'PULSEDESK_REFERENCE_NOT_FOUND', 'departmentId', 404);
    }
  }
  if (input.assetId) {
    const checkOrganization = Object.prototype.hasOwnProperty.call(input, 'organizationId');
    const checkSite = Object.prototype.hasOwnProperty.call(input, 'siteId');
    const [asset] = await db.select().from(pulsedeskAssets).where(and(
      eq(pulsedeskAssets.tenantId, input.tenantId), eq(pulsedeskAssets.id, input.assetId), isNull(pulsedeskAssets.archivedAt),
    )).limit(1);
    if (!asset
      || (checkOrganization && asset.directoryOrganizationId && asset.directoryOrganizationId !== input.organizationId)
      || (checkSite && asset.directorySiteId && asset.directorySiteId !== input.siteId)) {
      throw new PulseDeskServiceDeskError('Operational equipment not found', 'PULSEDESK_REFERENCE_NOT_FOUND', 'assetId', 404);
    }
  }
  if (input.queueId) {
    const [queue] = await db.select({ id: pulsedeskQueues.id }).from(pulsedeskQueues).where(and(
      eq(pulsedeskQueues.tenantId, input.tenantId), eq(pulsedeskQueues.id, input.queueId), eq(pulsedeskQueues.active, true), isNull(pulsedeskQueues.archivedAt),
    )).limit(1);
    if (!queue) throw new PulseDeskServiceDeskError('Queue not found', 'PULSEDESK_REFERENCE_NOT_FOUND', 'queueId', 404);
  }
  if (input.teamId) {
    const [team] = await db.select({ id: pulsedeskTeams.id, queueId: pulsedeskTeams.queueId }).from(pulsedeskTeams).where(and(
      eq(pulsedeskTeams.tenantId, input.tenantId), eq(pulsedeskTeams.id, input.teamId), eq(pulsedeskTeams.active, true), isNull(pulsedeskTeams.archivedAt),
    )).limit(1);
    if (!team || (input.queueId && team.queueId && team.queueId !== input.queueId)) {
      throw new PulseDeskServiceDeskError('Team not found', 'PULSEDESK_REFERENCE_NOT_FOUND', 'teamId', 404);
    }
  }
  if (input.slaPolicyId) {
    const [policy] = await db.select({ id: pulsedeskSlaPolicies.id }).from(pulsedeskSlaPolicies).where(and(
      eq(pulsedeskSlaPolicies.tenantId, input.tenantId), eq(pulsedeskSlaPolicies.id, input.slaPolicyId), eq(pulsedeskSlaPolicies.active, true), isNull(pulsedeskSlaPolicies.archivedAt),
    )).limit(1);
    if (!policy) throw new PulseDeskServiceDeskError('SLA policy not found', 'PULSEDESK_REFERENCE_NOT_FOUND', 'slaPolicyId', 404);
  }
}

async function assertAssignee(tenantId: string, userId: string | null): Promise<void> {
  if (!userId) return;
  const membership = await getTenantMembership(userId, tenantId);
  const access = await resolveTenantModuleAccess(userId, tenantId, 'pulsedesk');
  if (!membership || !access.hasAccess || access.accessLevel === 'viewer' || access.accessLevel === 'none') {
    throw new PulseDeskServiceDeskError('Eligible assignee not found', 'PULSEDESK_ASSIGNEE_NOT_FOUND', 'assignedToUserId', 404);
  }
}

function dateValue(value: unknown, field: string): Date | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new PulseDeskServiceDeskError(`${field} must be an ISO date`, 'PULSEDESK_DATE_INVALID', field);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) {
    throw new PulseDeskServiceDeskError(`${field} must be an ISO date`, 'PULSEDESK_DATE_INVALID', field);
  }
  return date;
}

function versionValue(value: unknown): number {
  return pulseDeskInteger(value, 'expectedVersion', 1, 2_147_483_647);
}

async function selectedSlaPolicy(tenantId: string, policyId: string | null) {
  const conditions = [eq(pulsedeskSlaPolicies.tenantId, tenantId), eq(pulsedeskSlaPolicies.active, true), isNull(pulsedeskSlaPolicies.archivedAt)];
  conditions.push(policyId ? eq(pulsedeskSlaPolicies.id, policyId) : eq(pulsedeskSlaPolicies.defaultPolicy, true));
  const [row] = await db.select().from(pulsedeskSlaPolicies).where(and(...conditions)).limit(1);
  return row ?? null;
}

function ticketCreateInput(body: Record<string, unknown>) {
  requireNoPhiAcknowledgement(body);
  const summary = pulseDeskText(body.summary ?? body.title, 'summary', 160, { required: true, singleLine: true, min: 5 })!;
  return {
    summary,
    description: pulseDeskText(body.description, 'description', 10_000, { nullable: true }) ?? '',
    locationLabel: pulseDeskText(body.locationLabel ?? body.location, 'locationLabel', 120, { nullable: true, singleLine: true }),
    category: pulseDeskEnum(body.category, 'category', PULSEDESK_TICKET_CATEGORIES, 'other'),
    priority: pulseDeskEnum(body.priority, 'priority', PULSEDESK_TICKET_PRIORITIES, 'normal'),
    ticketTypeKey: pulseDeskEnum(body.ticketTypeKey ?? body.type, 'ticketTypeKey', PULSEDESK_TICKET_TYPES, 'service_request'),
    isPatientImpacting: pulseDeskBoolean(body.isPatientImpacting, 'isPatientImpacting', false),
    directoryOrganizationId: pulseDeskId(body.directoryOrganizationId ?? body.clientId, 'directoryOrganizationId'),
    directorySiteId: pulseDeskId(body.directorySiteId ?? body.siteId, 'directorySiteId'),
    requesterContactId: pulseDeskId(body.requesterContactId ?? body.contactId, 'requesterContactId'),
    departmentId: pulseDeskId(body.departmentId, 'departmentId'),
    assetId: pulseDeskId(body.assetId, 'assetId'),
    queueId: pulseDeskId(body.queueId, 'queueId'),
    teamId: pulseDeskId(body.teamId, 'teamId'),
    slaPolicyId: pulseDeskId(body.slaPolicyId, 'slaPolicyId'),
  };
}

async function createTicket(request: FastifyRequest, reply: FastifyReply) {
  try {
    reply.header('Cache-Control','private, no-store');
    const body=pulseDeskObject(request.body);
    const input = ticketCreateInput(body);
    const assetVersion=body.expectedAssetVersion===undefined?null:versionValue(body.expectedAssetVersion);
    if(assetVersion!==null&&!input.assetId)throw new PulseDeskServiceDeskError('Choose the exact current equipment','PULSEDESK_FIELD_REQUIRED','assetId',400);
    const tenantId = tenant(request);
    const actorId = user(request);
    const requestId=body.requestId===undefined?null:z.string().uuid().safeParse(body.requestId);
    if(requestId&&!requestId.success)throw new PulseDeskServiceDeskError('Invalid request reference','PULSEDESK_FIELD_INVALID','requestId',400);
    const commandId=requestId?.success?requestId.data:null;
    const membership=commandId?await getTenantMembership(actorId,tenantId):null;
    const platform=(request as any).tenantContext?.viaPlatformRole===true;
    if(commandId&&!membership&&!platform)throw new PulseDeskServiceDeskError('Current tenant membership required','PULSEDESK_INTERNAL_ACCESS_REQUIRED','requestId',403);
    const authority=membership?.id??(platform?'platform:'+actorId:null);
    const digest=commandId?createHash('sha256').update(JSON.stringify({input,assetVersion})).digest('hex'):null;
    const result = await db.transaction(async (tx) => {
      if(commandId){
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'pulsedesk-create:'+tenantId+':'+actorId+':'+commandId},0))`);
        if(membership){const current=await tx.execute<{id:string}>(sql`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.id=${membership.id} AND m.tenant_id=${tenantId} AND m.user_id=${actorId} AND u.status='active' AND u.deleted_at IS NULL AND t.status='active' FOR SHARE OF m,u,t`);if(current.rows.length!==1)throw new PulseDeskServiceDeskError('Current tenant account changed','PULSEDESK_INTERNAL_ACCESS_REQUIRED','requestId',403);}

        const prior=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,tenantId),eq(pulsedeskRequestEvents.actorUserId,actorId),eq(pulsedeskRequestEvents.eventType,'created'),eq(pulsedeskRequestEvents.visibility,'internal'),
          sql`${pulsedeskRequestEvents.metadata}->>'createReceipt'='true'`,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${commandId}`)).limit(2);
        if(prior.length){
          if(prior.length!==1||prior[0].metadata?.authority!==authority||prior[0].metadata?.digest!==digest)throw new PulseDeskServiceDeskError('That request reference was used with different details. Do not submit a replacement.','PULSEDESK_VERSION_CONFLICT','requestId',409);
          const [original]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.id,prior[0].requestId),eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.createdByUserId,actorId),isNull(pulsedeskRequests.archivedAt))).limit(1);
          if(!original)throw new PulseDeskServiceDeskError('Original request no longer active; no replacement was created.','PULSEDESK_VERSION_CONFLICT','requestId',409);
          return {ticket:original,replayed:true,atRiskPercent:undefined};
        }
      }
      await assertOperationalReferences({ tenantId, organizationId: input.directoryOrganizationId, siteId: input.directorySiteId, contactId: input.requesterContactId, departmentId: input.departmentId, assetId: input.assetId, queueId: input.queueId, teamId: input.teamId, slaPolicyId: input.slaPolicyId });
      const policy = await selectedSlaPolicy(tenantId, input.slaPolicyId);
      const now = new Date();
      const targets = policy ? calculatePulseDeskSlaTargets(now, policy.responseMinutes, policy.resolutionMinutes) : { responseDueAt: null, resolutionDueAt: null };
      if(assetVersion!==null&&input.assetId){
        const [asset]=await tx.select().from(pulsedeskAssets).where(and(eq(pulsedeskAssets.tenantId,tenantId),eq(pulsedeskAssets.id,input.assetId),isNull(pulsedeskAssets.archivedAt))).limit(1).for('share');
        if(!asset||asset.status==='retired'||asset.version!==assetVersion||asset.directoryOrganizationId!==input.directoryOrganizationId||asset.directorySiteId!==input.directorySiteId||asset.departmentId!==input.departmentId||asset.locationLabel!==input.locationLabel)throw new PulseDeskServiceDeskError('Equipment changed or routing differs; review current equipment before creating the issue','PULSEDESK_VERSION_CONFLICT','expectedAssetVersion',409);
      }
      const [allocation] = await tx.insert(pulsedeskRequestSequences).values({ tenantId, lastNumber: 1 })
        .onConflictDoUpdate({ target: pulsedeskRequestSequences.tenantId, set: { lastNumber: sql`${pulsedeskRequestSequences.lastNumber} + 1`, updatedAt: now } })
        .returning({ number: pulsedeskRequestSequences.lastNumber });
      const [row] = await tx.insert(pulsedeskRequests).values({
        tenantId, number: allocation.number, createdByUserId: actorId, updatedByUserId: actorId,
        ...input, slaPolicyId: policy?.id ?? null, responseDueAt: targets.responseDueAt, resolutionDueAt: targets.resolutionDueAt,
      }).returning();
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: row.id, actorUserId: actorId, eventType: 'created', visibility: 'requester', metadata: { humanId: pulseDeskHumanId(row.number), category: row.category, priority: row.priority, ticketTypeKey: row.ticketTypeKey } });
      if(commandId)await tx.insert(pulsedeskRequestEvents).values({tenantId,requestId:row.id,actorUserId:actorId,eventType:'created',visibility:'internal',metadata:{createReceipt:true,commandId,authority,digest}});
      if (policy) await tx.insert(pulsedeskSlaEvents).values({ tenantId, ticketId: row.id, slaPolicyId: policy.id, eventType: 'applied', targetAt: targets.resolutionDueAt, metadata: { responseMinutes: policy.responseMinutes, resolutionMinutes: policy.resolutionMinutes } });
      await audit(tx, { tenantId, userId: actorId, action: 'created', entityType: 'ticket', entityId: row.id, metadata: { humanId: pulseDeskHumanId(row.number), category: row.category, priority: row.priority } });
      return {ticket:row,replayed:false,atRiskPercent:policy?.atRiskPercent};
    });
    return reply.code(result.replayed?200:201).send({...ticketView(result.ticket,result.atRiskPercent),...(commandId?{createRequestId:commandId,replayed:result.replayed}:{})});
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

async function readCreateReceipt(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');
 const p=z.object({commandId:z.string().uuid()}).strict().safeParse(request.params);
 if(!p.success)return reply.code(400).send({error:'Invalid original request reference',code:'PULSEDESK_FIELD_INVALID'});
 const {commandId}=p.data,t=tenant(request),actor=user(request),membership=await getTenantMembership(actor,t),platform=(request as any).tenantContext?.viaPlatformRole===true;
 const authority=membership?.id??(platform?'platform:'+actor:null);
 if(!authority)return reply.code(404).send({error:'No current original request receipt',code:'PULSEDESK_NOT_FOUND'});
 const receipt=await db.transaction(async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'pulsedesk-create:'+t+':'+actor+':'+commandId},0))`);
  if(membership){const current=await tx.execute<{id:string}>(sql`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.id=${membership.id} AND m.tenant_id=${t} AND m.user_id=${actor} AND u.status='active' AND u.deleted_at IS NULL AND t.status='active' FOR SHARE OF m,u,t`);if(current.rows.length!==1)return null;}

  const rows=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.actorUserId,actor),eq(pulsedeskRequestEvents.eventType,'created'),eq(pulsedeskRequestEvents.visibility,'internal'),
   sql`${pulsedeskRequestEvents.metadata}->>'createReceipt'='true'`,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${commandId}`)).limit(2);
  if(rows.length!==1||rows[0].metadata?.authority!==authority)return null;
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,rows[0].requestId),eq(pulsedeskRequests.createdByUserId,actor))).limit(1);
  if(!ticket)return null;
  return {ticket:ticketView(ticket),createRequestId:commandId};
 });
 if(!receipt)return reply.code(404).send({error:'No current original request receipt',code:'PULSEDESK_NOT_FOUND'});return receipt;
}

async function updateTicket(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    const { id } = request.params as { id: string };
    const tenantId = tenant(request);
    const actorId = user(request);
    const before = await ticketRow(tenantId, id);
    if (!before) return notFound(reply, 'ticket');
    const expectedVersion = versionValue(body.expectedVersion);
    if ((body.queueId !== undefined || body.teamId !== undefined) && !capabilities(request).canManage) {
      return reply.code(403).send({ error: 'PulseDesk manager access is required to reroute a ticket', code: 'PULSEDESK_MANAGER_REQUIRED' });
    }

    const directoryOrganizationId = body.directoryOrganizationId === undefined ? before.directoryOrganizationId : pulseDeskId(body.directoryOrganizationId, 'directoryOrganizationId');
    const directorySiteId = body.directorySiteId === undefined ? before.directorySiteId : pulseDeskId(body.directorySiteId, 'directorySiteId');
    const requesterContactId = body.requesterContactId === undefined ? before.requesterContactId : pulseDeskId(body.requesterContactId, 'requesterContactId');
    const departmentId = body.departmentId === undefined ? before.departmentId : pulseDeskId(body.departmentId, 'departmentId');
    const assetId = body.assetId === undefined ? before.assetId : pulseDeskId(body.assetId, 'assetId');
    const queueId = body.queueId === undefined ? before.queueId : pulseDeskId(body.queueId, 'queueId');
    const teamId = body.teamId === undefined ? before.teamId : pulseDeskId(body.teamId, 'teamId');
    const slaPolicyId = body.slaPolicyId === undefined ? before.slaPolicyId : pulseDeskId(body.slaPolicyId, 'slaPolicyId');
    await assertOperationalReferences({ tenantId, organizationId: directoryOrganizationId, siteId: directorySiteId, contactId: requesterContactId, departmentId, assetId, queueId, teamId, slaPolicyId });

    const editable = [
      'summary', 'description', 'locationLabel', 'category', 'priority', 'ticketTypeKey',
      'isPatientImpacting', 'directoryOrganizationId', 'directorySiteId', 'requesterContactId',
      'departmentId', 'assetId', 'queueId', 'teamId', 'slaPolicyId',
    ] as const;
    const changedFields = editable.filter(field => body[field] !== undefined);
    if (changedFields.length === 0) throw new PulseDeskServiceDeskError('At least one editable ticket field is required', 'PULSEDESK_PATCH_EMPTY', 'body');
    const policy = body.slaPolicyId === undefined ? null : await selectedSlaPolicy(tenantId, slaPolicyId);
    const now = new Date();
    const targets = policy ? calculatePulseDeskSlaTargets(now, policy.responseMinutes, policy.resolutionMinutes) : null;
    const patch = {
      ...(body.summary !== undefined ? { summary: pulseDeskText(body.summary, 'summary', 160, { required: true, singleLine: true, min: 5 })! } : {}),
      ...(body.description !== undefined ? { description: pulseDeskText(body.description, 'description', 10_000, { nullable: true }) ?? '' } : {}),
      ...(body.locationLabel !== undefined ? { locationLabel: pulseDeskText(body.locationLabel, 'locationLabel', 120, { nullable: true, singleLine: true }) } : {}),
      ...(body.category !== undefined ? { category: pulseDeskEnum(body.category, 'category', PULSEDESK_TICKET_CATEGORIES) } : {}),
      ...(body.priority !== undefined ? { priority: pulseDeskEnum(body.priority, 'priority', PULSEDESK_TICKET_PRIORITIES) } : {}),
      ...(body.ticketTypeKey !== undefined ? { ticketTypeKey: pulseDeskEnum(body.ticketTypeKey, 'ticketTypeKey', PULSEDESK_TICKET_TYPES) } : {}),
      ...(body.isPatientImpacting !== undefined ? { isPatientImpacting: pulseDeskBoolean(body.isPatientImpacting, 'isPatientImpacting') } : {}),
      ...(body.directoryOrganizationId !== undefined ? { directoryOrganizationId } : {}),
      ...(body.directorySiteId !== undefined ? { directorySiteId } : {}),
      ...(body.requesterContactId !== undefined ? { requesterContactId } : {}),
      ...(body.departmentId !== undefined ? { departmentId } : {}),
      ...(body.assetId !== undefined ? { assetId } : {}),
      ...(body.queueId !== undefined ? { queueId } : {}),
      ...(body.teamId !== undefined ? { teamId } : {}),
      ...(body.slaPolicyId !== undefined ? { slaPolicyId: policy?.id ?? null, responseDueAt: targets?.responseDueAt ?? null, resolutionDueAt: targets?.resolutionDueAt ?? null } : {}),
      updatedByUserId: actorId,
      updatedAt: now,
      version: sql`${pulsedeskRequests.version} + 1`,
    };
    const row = await db.transaction(async tx => {
      const [updated] = await tx.update(pulsedeskRequests).set(patch).where(and(
        eq(pulsedeskRequests.tenantId, tenantId), eq(pulsedeskRequests.id, id),
        eq(pulsedeskRequests.version, expectedVersion), isNull(pulsedeskRequests.archivedAt),
      )).returning();
      if (!updated) throw new PulseDeskServiceDeskError('Ticket changed; refresh before updating', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType: 'updated', visibility: 'requester', metadata: { changedFields } });
      if (body.slaPolicyId !== undefined) await tx.insert(pulsedeskSlaEvents).values({ tenantId, ticketId: id, slaPolicyId: policy?.id ?? null, eventType: 'applied', targetAt: targets?.resolutionDueAt ?? null, metadata: { changed: true } });
      await audit(tx, { tenantId, userId: actorId, action: 'updated', entityType: 'ticket', entityId: id, metadata: { changedFields, version: updated.version } });
      return updated;
    });
    return ticketView(row, policy?.atRiskPercent);
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

async function listTickets(request: FastifyRequest, reply: FastifyReply) {
  try {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const limit = pulseDeskInteger(Number(query.limit ?? 50), 'limit', 1, 100);
    const offset = pulseDeskInteger(Number(query.offset ?? 0), 'offset', 0, 1_000_000);
    const conditions = [eq(pulsedeskRequests.tenantId, tenant(request))];
    if (query.includeArchived !== 'true') conditions.push(isNull(pulsedeskRequests.archivedAt));
    if (query.workScope) {
      const workScope=pulseDeskEnum(query.workScope,'workScope',['mine-open','unassigned-open'] as const);
      conditions.push(inArray(pulsedeskRequests.status,PULSEDESK_TICKET_STATUSES.filter(status=>status!=='resolved'&&status!=='closed')));
      conditions.push(isNull(pulsedeskRequests.archivedAt));
      conditions.push(workScope==='mine-open'?eq(pulsedeskRequests.assignedToUserId,user(request)):isNull(pulsedeskRequests.assignedToUserId));
    }
    if (query.status) conditions.push(eq(pulsedeskRequests.status, pulseDeskEnum(query.status, 'status', PULSEDESK_TICKET_STATUSES)));
    if (query.priority) conditions.push(eq(pulsedeskRequests.priority, pulseDeskEnum(query.priority, 'priority', PULSEDESK_TICKET_PRIORITIES)));
    if (query.category) conditions.push(eq(pulsedeskRequests.category, pulseDeskEnum(query.category, 'category', PULSEDESK_TICKET_CATEGORIES)));
    if (query.queueId) conditions.push(eq(pulsedeskRequests.queueId, pulseDeskId(query.queueId, 'queueId', false)!));
    if (query.teamId) conditions.push(eq(pulsedeskRequests.teamId, pulseDeskId(query.teamId, 'teamId', false)!));
    if (query.assignedToUserId) conditions.push(eq(pulsedeskRequests.assignedToUserId, pulseDeskId(query.assignedToUserId, 'assignedToUserId', false)!));
    if (query.directoryOrganizationId) conditions.push(eq(pulsedeskRequests.directoryOrganizationId, pulseDeskId(query.directoryOrganizationId, 'directoryOrganizationId', false)!));
    if (query.directorySiteId) conditions.push(eq(pulsedeskRequests.directorySiteId, pulseDeskId(query.directorySiteId, 'directorySiteId', false)!));
    if (query.departmentId) conditions.push(eq(pulsedeskRequests.departmentId, pulseDeskId(query.departmentId, 'departmentId', false)!));
    if (query.search) {
      const search = pulseDeskText(query.search, 'search', 100, { required: true, singleLine: true })!;
      conditions.push(or(ilike(pulsedeskRequests.summary, `%${search}%`), ilike(pulsedeskRequests.locationLabel, `%${search}%`))!);
    }
    const sortField = pulseDeskEnum(query.sort ?? 'updatedAt', 'sort', ['createdAt', 'updatedAt', 'priority', 'status', 'number'] as const);
    const direction = pulseDeskEnum(query.direction ?? 'desc', 'direction', ['asc', 'desc'] as const);
    const sortColumn = ({ createdAt: pulsedeskRequests.createdAt, updatedAt: pulsedeskRequests.updatedAt, priority: pulsedeskRequests.priority, status: pulsedeskRequests.status, number: pulsedeskRequests.number })[sortField];
    const where = and(...conditions);
    const [rows, totals] = await Promise.all([
      db.select().from(pulsedeskRequests).where(where).orderBy(direction === 'asc' ? asc(sortColumn) : desc(sortColumn), desc(pulsedeskRequests.id)).limit(limit).offset(offset),
      db.select({ value: count() }).from(pulsedeskRequests).where(where),
    ]);
    return { tickets: rows.map(row => ticketView(row)), pagination: { limit, offset, total: Number(totals[0]?.value ?? 0) } };
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

async function ticketDetail(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control','private, no-store');
  const { id } = request.params as { id: string };
  const row = await ticketRow(tenant(request), id, true);
  if (!row) return notFound(reply, 'ticket');
  const internal = capabilities(request).canViewInternal;
  const messageConditions = [eq(pulsedeskTicketMessages.tenantId, tenant(request)), eq(pulsedeskTicketMessages.ticketId, id), isNull(pulsedeskTicketMessages.deletedAt)];
  const eventConditions = [eq(pulsedeskRequestEvents.tenantId, tenant(request)), eq(pulsedeskRequestEvents.requestId, id),sql`coalesce(${pulsedeskRequestEvents.metadata}->>'createReceipt','false')<>'true'`];
  if (!internal) {
    messageConditions.push(eq(pulsedeskTicketMessages.visibility, 'requester'));
    eventConditions.push(eq(pulsedeskRequestEvents.visibility, 'requester'));
  }
  const [messages, events, timeEntries, assignments, slaEvents, vendorEngagements, tagRows] = await Promise.all([
    db.select().from(pulsedeskTicketMessages).where(and(...messageConditions)).orderBy(asc(pulsedeskTicketMessages.createdAt)),
    db.select().from(pulsedeskRequestEvents).where(and(...eventConditions)).orderBy(asc(pulsedeskRequestEvents.createdAt)),
    internal ? db.select().from(pulsedeskTimeEntries).where(and(eq(pulsedeskTimeEntries.tenantId, tenant(request)), eq(pulsedeskTimeEntries.ticketId, id))).orderBy(asc(pulsedeskTimeEntries.createdAt)) : Promise.resolve([]),
    internal ? db.select().from(pulsedeskTicketAssignments).where(and(eq(pulsedeskTicketAssignments.tenantId, tenant(request)), eq(pulsedeskTicketAssignments.ticketId, id))).orderBy(asc(pulsedeskTicketAssignments.assignedAt)) : Promise.resolve([]),
    db.select().from(pulsedeskSlaEvents).where(and(eq(pulsedeskSlaEvents.tenantId, tenant(request)), eq(pulsedeskSlaEvents.ticketId, id))).orderBy(asc(pulsedeskSlaEvents.occurredAt)),
    internal ? db.select().from(pulsedeskVendorEngagements).where(and(eq(pulsedeskVendorEngagements.tenantId, tenant(request)), eq(pulsedeskVendorEngagements.ticketId, id))).orderBy(asc(pulsedeskVendorEngagements.createdAt)) : Promise.resolve([]),
    db.select({ id: pulsedeskTags.id, name: pulsedeskTags.name, color: pulsedeskTags.color }).from(pulsedeskTicketTags).innerJoin(pulsedeskTags, and(eq(pulsedeskTicketTags.tenantId, pulsedeskTags.tenantId), eq(pulsedeskTicketTags.tagId, pulsedeskTags.id))).where(and(eq(pulsedeskTicketTags.tenantId, tenant(request)), eq(pulsedeskTicketTags.ticketId, id))),
  ]);
  return { ticket: ticketView(row), messages, events, timeEntries, assignments, slaEvents, vendorEngagements, tags: tagRows, capabilities: { canViewInternal: internal, canManage: capabilities(request).canManage } };
}

async function addMessage(request: FastifyRequest, reply: FastifyReply, forcedVisibility?: 'requester' | 'internal') {
  try {
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    const visibility = forcedVisibility ?? pulseDeskEnum(body.visibility ?? (body.internal === true ? 'internal' : 'requester'), 'visibility', ['requester', 'internal'] as const);
    if (visibility === 'internal' && !capabilities(request).canViewInternal) {
      return reply.code(403).send({ error: 'Internal-note access is required', code: 'PULSEDESK_INTERNAL_ACCESS_REQUIRED' });
    }
    const knowledgeSchema=z.object({articleId:z.string().uuid(),articleVersion:z.number().int().positive().max(2147483646),title:z.string().min(2).max(200),outcome:z.enum(['applied','partially_applied','not_applicable','reviewed_only'])}).strict();
    const knowledge=body.knowledgeSource===undefined?null:knowledgeSchema.safeParse(body.knowledgeSource);
    if(knowledge&&(!knowledge.success||forcedVisibility!=='internal'||body.expectedVersion===undefined))throw new PulseDeskServiceDeskError('Choose an exact internal knowledge source','PULSEDESK_FIELD_INVALID','knowledgeSource');
    const source=knowledge?.success?knowledge.data:null;
    const text = pulseDeskText(body.body, 'body', 10_000, { required: true, min: 2 })!;
    if(source){const prefix=`Internal procedure: ${source.title} (version ${source.articleVersion})\nOutcome: ${source.outcome}\nObserved work: `;if(!text.startsWith(prefix)||!text.slice(prefix.length).trim())throw new PulseDeskServiceDeskError('The procedure note does not match its exact source','PULSEDESK_FIELD_INVALID','knowledgeSource');}
    const key = pulseDeskIdempotencyKey(request.headers['idempotency-key']);
    const response=body.respondTo===undefined?null:handoffRevisionSource.safeParse(body.respondTo);
    if(response&&(!response.success||!key?.startsWith('pulsedesk:handoff:')||forcedVisibility!=='internal'||body.expectedVersion===undefined))throw new PulseDeskServiceDeskError('Choose the exact internal handoff clarification','PULSEDESK_FIELD_INVALID','respondTo');
    const respondTo=response?.success?response.data:null;
    const outcomeInput=body.handoffOutcome===undefined?null:handoffOutcomeSource.safeParse(body.handoffOutcome);
    if(Boolean(outcomeInput)!==!!key?.startsWith('pulsedesk:handoff-outcome:')||outcomeInput&&(!outcomeInput.success||forcedVisibility!=='internal'||body.expectedVersion===undefined||source||respondTo))throw new PulseDeskServiceDeskError('Choose exact acknowledged handoff follow-through','PULSEDESK_FIELD_INVALID','handoffOutcome');
    const handoffOutcome=outcomeInput?.success?outcomeInput.data:null;
    if(handoffOutcome&&!validHandoffOutcomeBody(text,handoffOutcome.outcome))throw new PulseDeskServiceDeskError('Record observed work for the exact handoff outcome','PULSEDESK_FIELD_INVALID','body');
    if(key?.startsWith('pulsedesk:handoff:')&&(forcedVisibility!=='internal'||body.expectedVersion===undefined||source))
      throw new PulseDeskServiceDeskError('Use the exact versioned internal handoff format','PULSEDESK_FIELD_INVALID','body');

    const { id } = request.params as { id: string };
    const tenantId = tenant(request);
    const actorId = user(request);
    const ticket = await ticketRow(tenantId, id);
    if (!ticket) return notFound(reply, 'ticket');
    if (forcedVisibility === 'internal' && body.expectedVersion !== undefined) {
      const expectedVersion=versionValue(body.expectedVersion);
      reply.header('Cache-Control','private, no-store');
      const exact=await db.transaction(async tx=>{
        const [current]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
        if(!current)return null;
        const [existing]=await tx.select().from(pulsedeskTicketMessages).where(and(eq(pulsedeskTicketMessages.tenantId,tenantId),eq(pulsedeskTicketMessages.ticketId,id),eq(pulsedeskTicketMessages.idempotencyKey,key))).limit(1);
        if(existing){
          if(existing.visibility!=='internal'||existing.authorUserId!==actorId||existing.body!==text||existing.deletedAt)throw new PulseDeskServiceDeskError('Internal handoff key conflicts with existing work','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
          const [event]=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,tenantId),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,actorId),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),sql`${pulsedeskRequestEvents.metadata}->>'messageId' = ${existing.id}`)).limit(1);
          const priorSource=event?.metadata?.knowledgeSource as Record<string,unknown>|undefined;
          if(!event||event.metadata?.expectedVersion!==expectedVersion||Boolean(event.metadata?.handoffOutcome)!==Boolean(handoffOutcome)||handoffOutcome&&(!handoffOutcomeSource.safeParse(event.metadata?.handoffOutcome).success||!Object.entries(handoffOutcome).every(([k,v])=>(event.metadata?.handoffOutcome as Record<string,unknown>)[k]===v))||Boolean(event.metadata?.respondTo)!==Boolean(respondTo)||respondTo&&(!handoffRevisionSource.safeParse(event.metadata?.respondTo).success||!Object.entries(respondTo).every(([k,v])=>(event.metadata?.respondTo as Record<string,unknown>)[k]===v))||Boolean(priorSource)!==Boolean(source)||source&&(!priorSource||!Object.entries(source).every(([k,v])=>priorSource[k]===v)))throw new PulseDeskServiceDeskError('Internal handoff source version conflicts','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
          return {message:existing,duplicate:true,notification:null};
        }
        if(current.version!==expectedVersion)throw new PulseDeskServiceDeskError('Ticket changed; review current work before recording handoff','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
        if(key?.startsWith('pulsedesk:handoff:')&&(!text.startsWith('Internal operational handoff\n\nWork actually performed:\n')||!text.includes('\n\nCurrent observed state:\n')||!text.includes('\n\nRemaining next action:\n')))
          throw new PulseDeskServiceDeskError('Use the exact versioned internal handoff format','PULSEDESK_FIELD_INVALID','body');
        if(key?.startsWith('pulsedesk:handoff:'))await validateHandoffRevision(tx,current,actorId,capabilities(request).canManage,text,respondTo);
        if(handoffOutcome)await validateHandoffOutcome(tx,current,actorId,handoffOutcome);
        if(source){
          if(['resolved','closed'].includes(current.status))throw new PulseDeskServiceDeskError('Open work is required to record a procedure outcome','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
          const [article]=await tx.select({id:pulsedeskKnowledgeArticles.id,title:pulsedeskKnowledgeArticles.title}).from(pulsedeskKnowledgeArticles).where(and(eq(pulsedeskKnowledgeArticles.tenantId,tenantId),eq(pulsedeskKnowledgeArticles.id,source.articleId),eq(pulsedeskKnowledgeArticles.version,source.articleVersion),eq(pulsedeskKnowledgeArticles.status,'published'),eq(pulsedeskKnowledgeArticles.visibility,'internal'),isNull(pulsedeskKnowledgeArticles.archivedAt))).limit(1).for('share');
          if(!article||article.title!==source.title)throw new PulseDeskServiceDeskError('Internal procedure changed or unavailable; review current guidance','PULSEDESK_VERSION_CONFLICT','knowledgeSource',409);
        }
        const [message]=await tx.insert(pulsedeskTicketMessages).values({id:randomUUID(),tenantId,ticketId:id,authorUserId:actorId,visibility:'internal',body:text,idempotencyKey:key}).returning();
        await tx.insert(pulsedeskRequestEvents).values({tenantId,requestId:id,actorUserId:actorId,eventType:'internal_note_added',visibility:'internal',metadata:{messageId:message.id,expectedVersion,...(source?{knowledgeSource:source}:{}),...(respondTo?{respondTo}:{}),...(handoffOutcome?{handoffOutcome}:{})}});
        await audit(tx,{tenantId,userId:actorId,action:'internal_note_added',entityType:'ticket',entityId:id,metadata:{messageId:message.id,firstResponse:false,expectedVersion,...(source?{knowledgeSource:source}:{})}});
        return {message,duplicate:false,notification:null};
      });
      return exact?reply.code(exact.duplicate?200:201).send(exact):notFound(reply,'ticket');
    }
    const [existing] = await db.select().from(pulsedeskTicketMessages).where(and(
      eq(pulsedeskTicketMessages.tenantId, tenantId), eq(pulsedeskTicketMessages.ticketId, id), eq(pulsedeskTicketMessages.idempotencyKey, key),
    )).limit(1);
    if (existing) return reply.send({ message: existing, duplicate: true });
    const messageId = randomUUID();
    const moduleId = visibility === 'requester' ? await pulseDeskModuleId() : null;
    const result = await db.transaction(async (tx) => {
      const [message] = await tx.insert(pulsedeskTicketMessages).values({ id: messageId, tenantId, ticketId: id, authorUserId: actorId, visibility, body: text, idempotencyKey: key }).returning();
      const now = new Date();
      let firstResponse = false;
      if (visibility === 'requester' && !ticket.firstRespondedAt) {
        const [updated] = await tx.update(pulsedeskRequests).set({ firstRespondedAt: now, updatedAt: now, updatedByUserId: actorId, version: sql`${pulsedeskRequests.version} + 1` }).where(and(
          eq(pulsedeskRequests.tenantId, tenantId), eq(pulsedeskRequests.id, id), isNull(pulsedeskRequests.firstRespondedAt),
        )).returning({ id: pulsedeskRequests.id });
        firstResponse = Boolean(updated);
        if (firstResponse) await tx.insert(pulsedeskSlaEvents).values({ tenantId, ticketId: id, slaPolicyId: ticket.slaPolicyId, eventType: 'first_response', targetAt: ticket.responseDueAt, metadata: { met: !ticket.responseDueAt || now <= ticket.responseDueAt } });
      }
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType: visibility === 'internal' ? 'internal_note_added' : 'requester_reply_added', visibility, metadata: { messageId } });
      let notification: unknown = null;
      if (visibility === 'requester' && moduleId) {
        const [preference] = await tx.select().from(pulsedeskNotificationPreferences).where(and(eq(pulsedeskNotificationPreferences.tenantId, tenantId), eq(pulsedeskNotificationPreferences.userId, ticket.createdByUserId))).limit(1);
        if (preference?.inAppEnabled !== false) {
          notification = await enqueueOutboxMessage({
            tenantId, moduleId, requestedByUserId: actorId, recipientUserId: ticket.createdByUserId, channel: 'in_app',
            subject: `PulseDesk ${pulseDeskHumanId(ticket.number)} update`,
            body: `PulseDesk ${pulseDeskHumanId(ticket.number)} has a requester-visible update. Open the ticket to view it.`,
            context: { entityType: 'pulsedesk_ticket', entityId: id, event: 'requester_reply_added' },
            idempotencyKey: `pulsedesk:reply:${messageId}`,
          }, tx);
        }
      }
      await audit(tx, { tenantId, userId: actorId, action: visibility === 'internal' ? 'internal_note_added' : 'requester_reply_added', entityType: 'ticket', entityId: id, metadata: { messageId, firstResponse } });
      return { message, duplicate: false, notification };
    });
    return reply.code(201).send(result);
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

const handoffAcknowledgementAction='exact_handoff_acknowledgement';
const handoffClarificationReason=z.enum(['missing_next_action','unclear_observed_state','missing_work_evidence']);
const handoffRevisionSource=z.object({receiptId:z.string().uuid(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const handoffAcknowledgementCommand=z.object({commandId:z.string().uuid(),messageId:z.string().uuid(),expectedVersion:z.number().int().positive(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['acknowledged','clarification_required']).optional(),reason:handoffClarificationReason.optional(),confirmedRead:z.literal(true)}).strict();
const handoffAcknowledgementReceipt=handoffAcknowledgementCommand.extend({action:z.literal(handoffAcknowledgementAction),sourceVersion:z.number().int().positive()}).strict();
const validHandoffDecision=(x:{decision?:string;reason?:string})=>(x.decision==='clarification_required')===!!x.reason;
type HandoffTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const handoffOutcomeSource=z.object({acknowledgementId:z.string().uuid(),messageId:z.string().uuid(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),outcome:z.enum(['completed','partially_done','blocked'])}).strict();
type HandoffOutcome=z.infer<typeof handoffOutcomeSource>;
function validHandoffOutcomeBody(text:string,outcome:HandoffOutcome['outcome']){
 const prefix=`Internal handoff follow-through\n\nOutcome: ${outcome}\n\nObserved work: `;
 return text.startsWith(prefix)&&text.slice(prefix.length).trim().length>=2&&text.length<=2000;
}
const handoffOutcomeChanged=()=>new PulseDeskServiceDeskError('Exact acknowledged handoff or outcome changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
async function readHandoffOutcome(tx:HandoffTx,ticket:typeof pulsedeskRequests.$inferSelect,acknowledgementId:string,sourceMessageId:string,sourceDigest:string,actorId:string){
 const events=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,ticket.tenantId),eq(pulsedeskRequestEvents.requestId,ticket.id),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->'handoffOutcome'->>'acknowledgementId'=${acknowledgementId}`)).limit(2);
 if(!events.length)return null;
 const event=events[0],data=handoffOutcomeSource.safeParse(event.metadata?.handoffOutcome),messageId=z.string().uuid().safeParse(event.metadata?.messageId),version=z.number().int().positive().safeParse(event.metadata?.expectedVersion);
 if(events.length!==1||!data.success||!messageId.success||!version.success||version.data>ticket.version||event.actorUserId!==actorId||data.data.messageId!==sourceMessageId||data.data.sourceDigest!==sourceDigest)throw handoffOutcomeChanged();
 const [note]=await tx.select().from(pulsedeskTicketMessages).where(and(eq(pulsedeskTicketMessages.tenantId,ticket.tenantId),eq(pulsedeskTicketMessages.ticketId,ticket.id),eq(pulsedeskTicketMessages.id,messageId.data),eq(pulsedeskTicketMessages.visibility,'internal'),eq(pulsedeskTicketMessages.authorUserId,actorId),isNull(pulsedeskTicketMessages.deletedAt))).limit(1);
 if(!note||!note.idempotencyKey?.startsWith('pulsedesk:handoff-outcome:')||!validHandoffOutcomeBody(note.body,data.data.outcome))throw handoffOutcomeChanged();
 return {messageId:note.id,outcome:data.data.outcome,body:note.body,recordedAt:note.createdAt,expectedVersion:version.data};
}
async function validateHandoffOutcome(tx:HandoffTx,ticket:typeof pulsedeskRequests.$inferSelect,actor:string,input:HandoffOutcome){
 if(ticket.assignedToUserId!==actor||['resolved','closed'].includes(ticket.status))throw handoffOutcomeChanged();
 const t=ticket.tenantId,id=ticket.id;
 const [latest]=await tx.select().from(pulsedeskTicketMessages).where(and(eq(pulsedeskTicketMessages.tenantId,t),eq(pulsedeskTicketMessages.ticketId,id),eq(pulsedeskTicketMessages.visibility,'internal'),isNull(pulsedeskTicketMessages.deletedAt),sql`${pulsedeskTicketMessages.idempotencyKey} like 'pulsedesk:handoff:%'`)).orderBy(desc(pulsedeskTicketMessages.createdAt),desc(pulsedeskTicketMessages.id)).limit(1);
 if(!latest||latest.id!==input.messageId||!latest.authorUserId||latest.authorUserId===actor)throw handoffOutcomeChanged();
 const events=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,actor),eq(pulsedeskRequestEvents.eventType,'updated'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${handoffAcknowledgementAction} and ${pulsedeskRequestEvents.metadata}->>'messageId'=${latest.id}`)).limit(2);
 const ack=handoffAcknowledgementReceipt.safeParse(events[0]?.metadata);
 if(events.length!==1||events[0].id!==input.acknowledgementId||!ack.success||!validHandoffDecision(ack.data)||ack.data.decision==='clarification_required'||ack.data.sourceDigest!==input.sourceDigest||ack.data.expectedVersion>ticket.version||ack.data.expectedVersion<ack.data.sourceVersion)throw handoffOutcomeChanged();
 const source=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,latest.authorUserId),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'messageId'=${latest.id}`)).limit(2);
 const version=z.number().int().positive().safeParse(source[0]?.metadata?.expectedVersion);
 if(source.length!==1||!version.success||version.data!==ack.data.sourceVersion||createHash('sha256').update(JSON.stringify([t,id,latest.id,latest.authorUserId,latest.body,source[0].id,version.data])).digest('hex')!==input.sourceDigest||await readHandoffOutcome(tx,ticket,input.acknowledgementId,input.messageId,input.sourceDigest,actor))throw handoffOutcomeChanged();
}
async function validateHandoffRevision(tx:HandoffTx,ticket:typeof pulsedeskRequests.$inferSelect,actor:string,manager:boolean,text:string,response:z.infer<typeof handoffRevisionSource>|null){
 const changed=()=>new PulseDeskServiceDeskError('Review and explicitly respond to the exact current handoff clarification','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
 if(!ticket.assignedToUserId){if(response)throw changed();return;}
 const t=ticket.tenantId,id=ticket.id;
 const [latest]=await tx.select().from(pulsedeskTicketMessages).where(and(eq(pulsedeskTicketMessages.tenantId,t),eq(pulsedeskTicketMessages.ticketId,id),eq(pulsedeskTicketMessages.visibility,'internal'),isNull(pulsedeskTicketMessages.deletedAt),sql`${pulsedeskTicketMessages.idempotencyKey} like 'pulsedesk:handoff:%'`)).orderBy(desc(pulsedeskTicketMessages.createdAt),desc(pulsedeskTicketMessages.id)).limit(1);
 if(!latest){if(response)throw changed();return;}
 const decisions=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,ticket.assignedToUserId),eq(pulsedeskRequestEvents.eventType,'updated'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${handoffAcknowledgementAction} and ${pulsedeskRequestEvents.metadata}->>'messageId'=${latest.id}`)).limit(2);
 if(decisions.length>1)throw changed();
 const event=decisions[0];if(!event){if(response)throw changed();return;}
 const decision=handoffAcknowledgementReceipt.safeParse(event.metadata);
 if(!decision.success||!validHandoffDecision(decision.data))throw changed();
 if(decision.data.decision!=='clarification_required'){if(response)throw changed();return;}
 if(!response||response.receiptId!==event.id||response.sourceDigest!==decision.data.sourceDigest||actor===ticket.assignedToUserId||(!manager&&actor!==latest.authorUserId)||text===latest.body||['resolved','closed'].includes(ticket.status))throw changed();
 const sources=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,latest.authorUserId!),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'messageId'=${latest.id}`)).limit(2);
 const version=z.number().int().positive().safeParse(sources[0]?.metadata?.expectedVersion);
 if(!latest.authorUserId||latest.authorUserId===event.actorUserId||sources.length!==1||!version.success||version.data!==decision.data.sourceVersion||decision.data.expectedVersion<version.data||decision.data.expectedVersion>ticket.version||createHash('sha256').update(JSON.stringify([t,id,latest.id,latest.authorUserId,latest.body,sources[0].id,version.data])).digest('hex')!==response.sourceDigest)throw changed();
}
async function exactHandoffAcknowledgement(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request);
 const input=write?handoffAcknowledgementCommand.safeParse(request.body):z.object({commandId:z.string().uuid().optional()}).strict().safeParse(request.query);
 if(!z.string().uuid().safeParse(id).success||!input.success||write&&Object.keys(request.query as object).length)return reply.code(400).send({error:'Review the exact assigned handoff first.'});
 const changed=()=>new PulseDeskServiceDeskError('Exact handoff or current assignment changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
 const out=await db.transaction(async tx=>{
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
  if(!ticket)return null;
  const notes=and(eq(pulsedeskTicketMessages.tenantId,t),eq(pulsedeskTicketMessages.ticketId,id),eq(pulsedeskTicketMessages.visibility,'internal'),isNull(pulsedeskTicketMessages.deletedAt),sql`${pulsedeskTicketMessages.idempotencyKey} like 'pulsedesk:handoff:%'`);
  const acknowledgements=and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'updated'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${handoffAcknowledgementAction}`);
  async function source(messageId?:string){
   const [m]=await tx.select().from(pulsedeskTicketMessages).where(and(notes,...(messageId?[eq(pulsedeskTicketMessages.id,messageId)]:[]))).orderBy(desc(pulsedeskTicketMessages.createdAt),desc(pulsedeskTicketMessages.id)).limit(1);
   if(!m)return null;
   const prefix='Internal operational handoff\n\nWork actually performed:\n';
   if(!m.authorUserId||!m.body.startsWith(prefix)||!m.body.includes('\n\nCurrent observed state:\n')||!m.body.includes('\n\nRemaining next action:\n'))throw changed();
   const events=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,m.authorUserId),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'messageId'=${m.id}`)).limit(2);
   const v=z.number().int().positive().safeParse(events[0]?.metadata?.expectedVersion);
   if(events.length!==1||!v.success||v.data>ticket!.version)throw changed();
   const sourceDigest=createHash('sha256').update(JSON.stringify([t,id,m.id,m.authorUserId,m.body,events[0].id,v.data])).digest('hex');
   return {messageId:m.id,authorUserId:m.authorUserId,body:m.body,sourceVersion:v.data,sourceDigest};
  }
  type Receipt=typeof pulsedeskRequestEvents.$inferSelect;
  const render=(event:Receipt,s:NonNullable<Awaited<ReturnType<typeof source>>>)=>{
   const r=handoffAcknowledgementReceipt.safeParse(event.metadata);if(!r.success||!validHandoffDecision(r.data)||!event.actorUserId||event.actorUserId===s.authorUserId||r.data.messageId!==s.messageId||r.data.sourceVersion!==s.sourceVersion||r.data.sourceDigest!==s.sourceDigest||r.data.expectedVersion<s.sourceVersion||r.data.expectedVersion>ticket!.version)throw changed();
   return {id:event.id,...r.data,commandId:event.actorUserId===actor?r.data.commandId:null,acknowledgedBy:event.actorUserId,recordedAt:event.createdAt};
  };
  const output=(s:Awaited<ReturnType<typeof source>>,receipt:ReturnType<typeof render>|null,canAcknowledge=false,allowResponse=false)=>({tenantId:t,ticketId:id,currentVersion:ticket.version,currentStatus:ticket.status,handoff:s,receipt,canAcknowledge,canRespond:allowResponse&&!!s&&receipt?.decision==='clarification_required'&&ticket.assignedToUserId===receipt.acknowledgedBy&&actor!==receipt.acknowledgedBy&&!['resolved','closed'].includes(ticket.status)&&(actor===s.authorUserId||capabilities(request).canManage)});
  if(input.data.commandId){
   const matches=await tx.select().from(pulsedeskRequestEvents).where(and(acknowledgements,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${input.data.commandId}`)).limit(2);
   if(matches.length){if(matches.length!==1)throw changed();if(matches[0].actorUserId!==actor)return null;
    const meta=handoffAcknowledgementReceipt.safeParse(matches[0].metadata);if(!meta.success)throw changed();const s=await source(meta.data.messageId);if(!s)throw changed();const receipt=render(matches[0],s);
    if(write){const p=handoffAcknowledgementCommand.parse(input.data);if(receipt.messageId!==p.messageId||receipt.expectedVersion!==p.expectedVersion||receipt.sourceDigest!==p.sourceDigest||(receipt.decision??'acknowledged')!==(p.decision??'acknowledged')||receipt.reason!==p.reason)throw changed();}
    return output(s,receipt);
   }
   if(!write)return null;
  }
  const s=await source();if(!s)return write?null:output(null,null);
  const eligible=!!ticket.assignedToUserId&&ticket.assignedToUserId===actor&&actor!==s.authorUserId&&!['resolved','closed'].includes(ticket.status);
  const previous=ticket.assignedToUserId?await tx.select().from(pulsedeskRequestEvents).where(and(acknowledgements,eq(pulsedeskRequestEvents.actorUserId,ticket.assignedToUserId),sql`${pulsedeskRequestEvents.metadata}->>'messageId'=${s.messageId}`)).limit(2):[];
  if(previous.length>1)throw changed();
  const receipt=previous[0]?render(previous[0],s):null;
  if(!write){
   const outcome=receipt&&receipt.decision!=='clarification_required'?await readHandoffOutcome(tx,ticket,receipt.id,s.messageId,s.sourceDigest,receipt.acknowledgedBy):null;
   return {...output(s,receipt,eligible&&!receipt,true),outcome,canRecordOutcome:eligible&&!!receipt&&receipt.decision!=='clarification_required'&&!outcome};
  }
  const cmd=handoffAcknowledgementCommand.parse(input.data);
  if(!validHandoffDecision(cmd)||!eligible||receipt||ticket.version!==cmd.expectedVersion||cmd.messageId!==s.messageId||cmd.sourceDigest!==s.sourceDigest)throw changed();
  const metadata=handoffAcknowledgementReceipt.parse({...cmd,action:handoffAcknowledgementAction,sourceVersion:s.sourceVersion});
  const [recorded]=await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'updated',visibility:'internal',metadata}).returning();
  return output(s,render(recorded,s));
 });
 return out?reply.send(out):notFound(reply,'handoff acknowledgement');
}

async function readOwnInternalHandoff(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');
 try{
  const {id}=request.params as {id:string},t=tenant(request),actor=user(request),q=request.query as Record<string,unknown>;
  if(!z.string().uuid().safeParse(id).success||Object.keys(q).length!==1)return reply.code(400).send({error:'Choose exact internal handoff.'});
  const key=pulseDeskIdempotencyKey(q.key);
  if(!await ticketRow(t,id))return notFound(reply,'ticket');
  const [message]=await db.select().from(pulsedeskTicketMessages).where(and(eq(pulsedeskTicketMessages.tenantId,t),eq(pulsedeskTicketMessages.ticketId,id),eq(pulsedeskTicketMessages.authorUserId,actor),eq(pulsedeskTicketMessages.visibility,'internal'),eq(pulsedeskTicketMessages.idempotencyKey,key),isNull(pulsedeskTicketMessages.deletedAt))).limit(1);
  if(!message)return notFound(reply,'internal handoff');
  const [event]=await db.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.actorUserId,actor),eq(pulsedeskRequestEvents.eventType,'internal_note_added'),sql`${pulsedeskRequestEvents.metadata}->>'messageId' = ${message.id}`)).limit(1);
  return event&&Number.isSafeInteger(event.metadata?.expectedVersion)?{tenantId:t,ticketId:id,message,expectedVersion:event.metadata.expectedVersion,...(event.metadata.knowledgeSource?{knowledgeSource:event.metadata.knowledgeSource}:{}),...(event.metadata.respondTo?{respondTo:event.metadata.respondTo}:{}),...(event.metadata.handoffOutcome?{handoffOutcome:event.metadata.handoffOutcome}:{})}:notFound(reply,'internal handoff');
 }catch(e){if(handleError(reply,e))return;throw e;}
}

async function readOwnTimeEntry(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');
 try{
  const {id}=request.params as {id:string},t=tenant(request),actor=user(request),q=request.query as Record<string,unknown>;
  if(!z.string().uuid().safeParse(id).success||Object.keys(q).length!==1)return reply.code(400).send({error:'Choose exact time entry.'});
  const key=pulseDeskIdempotencyKey(q.key);
  if(!await ticketRow(t,id))return notFound(reply,'ticket');
  const [entry]=await db.select().from(pulsedeskTimeEntries).where(and(eq(pulsedeskTimeEntries.tenantId,t),eq(pulsedeskTimeEntries.ticketId,id),eq(pulsedeskTimeEntries.userId,actor),eq(pulsedeskTimeEntries.idempotencyKey,key))).limit(1);
  return entry?{tenantId:t,ticketId:id,timeEntry:entry}:notFound(reply,'time entry');
 }catch(e){if(handleError(reply,e))return;throw e;}
}
async function addTimeEntry(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control','private, no-store');
  try {
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    const key = pulseDeskIdempotencyKey(request.headers['idempotency-key']);
    const minutes = pulseDeskInteger(body.minutes, 'minutes', 1, 1440);
    const workType = pulseDeskEnum(body.workType, 'workType', ['remote', 'onsite', 'vendor', 'administrative'] as const, 'onsite');
    const description = pulseDeskText(body.description, 'description', 2000, { nullable: true });
    const expected=body.expectedVersion===undefined?null:versionValue(body.expectedVersion);
    const { id } = request.params as { id: string };
    const tenantId = tenant(request),actorId = user(request);
    const result = await db.transaction(async (tx) => {
      // Serialize exact native time writes and audit. Replaying a key cannot
      // disclose another actor's time or silently accept changed work facts.
      const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
      if(!ticket)return null;
      const [existing]=await tx.select().from(pulsedeskTimeEntries).where(and(eq(pulsedeskTimeEntries.tenantId,tenantId),eq(pulsedeskTimeEntries.ticketId,id),eq(pulsedeskTimeEntries.idempotencyKey,key))).limit(1);
      if(existing){
       if(existing.userId!==actorId||existing.minutes!==minutes||existing.workType!==workType||existing.description!==description)
        throw new PulseDeskServiceDeskError('Time entry conflicts with original recorded work','PULSEDESK_VERSION_CONFLICT','idempotencyKey',409);
       return {timeEntry:existing,duplicate:true};
      }
      if(expected!==null&&ticket.version!==expected)throw new PulseDeskServiceDeskError('Ticket changed; review exact current work before logging time','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
      const [entry] = await tx.insert(pulsedeskTimeEntries).values({ tenantId, ticketId: id, userId: actorId, minutes, workType, description, idempotencyKey: key }).returning();
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType: 'time_logged', visibility: 'internal', metadata: { timeEntryId: entry.id, minutes, workType } });
      await audit(tx, { tenantId, userId: actorId, action: 'time_logged', entityType: 'ticket', entityId: id, metadata: { timeEntryId: entry.id, minutes, workType } });
      return { timeEntry: entry, duplicate: false };
    });
    if(!result)return notFound(reply,'ticket');
    return reply.code(result.duplicate?200:201).send(result);
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

/** A delivered CallCommand handoff is provenance, not a verified caller identity. Never create another ticket. */
function callIntakeEvidence(tenantId:string){return sql`FROM shared_resource_links l
 JOIN shared_workflow_runs r ON r.tenant_id=l.tenant_id AND r.id=l.workflow_run_id AND r.source_reference_id=l.source_reference_id AND r.destination_reference_id=l.destination_reference_id
 JOIN shared_domain_events e ON e.tenant_id=l.tenant_id AND e.id=l.event_id AND e.workflow_run_id=r.id AND e.source_module_id=r.source_module_id
 JOIN shared_resource_references src ON src.tenant_id=l.tenant_id AND src.id=l.source_reference_id AND src.module_id=r.source_module_id
 JOIN shared_resource_references dest ON dest.tenant_id=l.tenant_id AND dest.id=l.destination_reference_id AND dest.module_id=r.destination_module_id
 JOIN modules sm ON sm.id=r.source_module_id AND sm.slug='callcommand-ai' JOIN modules dm ON dm.id=r.destination_module_id AND dm.slug='pulsedesk'
 JOIN callcommand_calls c ON c.tenant_id=l.tenant_id AND c.id=src.resource_id AND e.aggregate_id=c.id
 WHERE l.tenant_id=${tenantId} AND dest.resource_type='pulsedesk_request' AND dest.status='active' AND dest.archived_at IS NULL
 AND src.resource_type='callcommand_call' AND src.status='active' AND src.archived_at IS NULL AND l.relationship='call_generated_ticket'
 AND l.metadata_json->>'operationsOnlyApproved'='true' AND r.workflow_key='callcommand.analysis_to_pulsedesk' AND r.status='completed'
 AND e.event_type='callcommand.call.analyzed.v1' AND e.status='delivered' AND e.payload_json->>'operationsOnlyApproved'='true'
 AND c.provider='twilio' AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL AND c.status='completed' AND c.analyzed_at IS NOT NULL`;}
async function exactCallIntakeSource(executor:Pick<typeof db,'execute'>,tenantId:string,ticketId:string){
 const result=await executor.execute(sql`SELECT l.id AS link_id,r.id AS run_id,e.id AS event_id ${callIntakeEvidence(tenantId)} AND dest.resource_id=${ticketId} LIMIT 2`);
 return result.rows.length===1?{linkId:String(result.rows[0].link_id),runId:String(result.rows[0].run_id),eventId:String(result.rows[0].event_id)}:null;
}
async function listPendingCallIntakes(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');
 try{
  const query=pulseDeskObject(request.query);if(Object.keys(query).some(k=>k!=='after'))throw new PulseDeskServiceDeskError('Unsupported intake page query','PULSEDESK_INTAKE_PAGE_INVALID');
  const after=query.after===undefined?null:pulseDeskId(query.after,'after',false),tenantId=tenant(request);
  const rows=(await db.execute<{id:string;number:number;priority:string;createdAt:string|Date;version:number}>(sql`
   WITH exact AS (SELECT dest.resource_id AS id ${callIntakeEvidence(tenantId)} GROUP BY dest.resource_id HAVING count(*)=1),
   anchor AS (SELECT created_at,id FROM pulsedesk_requests WHERE tenant_id=${tenantId} AND id=${after})
   SELECT t.id,t.number,t.priority,t.created_at AS "createdAt",t.version FROM pulsedesk_requests t JOIN exact x ON x.id=t.id
   WHERE t.tenant_id=${tenantId} AND t.status='new' AND t.archived_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM pulsedesk_request_events e WHERE e.tenant_id=t.tenant_id AND e.request_id=t.id
    AND e.event_type='status_changed' AND e.metadata->>'action'='callcommand_intake_reviewed')
   AND (${after}::varchar IS NULL OR (t.created_at,t.id)>(SELECT created_at,id FROM anchor))
   ORDER BY t.created_at,t.id LIMIT 51`)).rows;
  const entries=rows.slice(0,50).map(r=>({id:r.id,humanId:pulseDeskHumanId(r.number),priority:r.priority,createdAt:new Date(r.createdAt).toISOString(),version:r.version}));
  return {tenantId,entries,nextCursor:rows.length>50?entries.at(-1)?.id??null:null};
 }catch(error){if(handleError(reply,error))return;throw error;}
}
const intakeDigest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function readCallIntakeReview(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');const {id}=request.params as {id:string},tenantId=tenant(request),actorId=user(request);
 const result=await db.transaction(async tx=>{const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1);if(!ticket)return null;const source=await exactCallIntakeSource(tx,tenantId,id);if(!source)return null;
 const rows=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,tenantId),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'status_changed'),sql`${pulsedeskRequestEvents.metadata}->>'action'='callcommand_intake_reviewed'`,eq(pulsedeskRequestEvents.visibility,'internal'))).limit(2);if(rows.length>1)return null;const r=rows[0];const review=r&&r.metadata?.sourceLinkId===source.linkId&&r.metadata?.sourceEventId===source.eventId&&typeof r.metadata?.digest==='string'?{id:r.id,reviewedByMe:r.actorUserId===actorId,digest:r.metadata.digest,reviewedVersion:r.metadata.reviewedVersion}:null;
 if(r&&!review)return null;return {ticketId:id,version:ticket.version,status:ticket.status,sourceLinkId:source.linkId,canReview:ticket.status==='new'&&!r,review,current:{summary:ticket.summary,description:ticket.description,category:ticket.category,priority:ticket.priority}};},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'An exact reviewed CallCommand handoff is not available for this ticket.'});
}
async function reviewCallIntake(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');try{const body=pulseDeskObject(request.body);if(Object.keys(body).length!==7||!['expectedVersion','sourceLinkId','summary','description','category','priority','reviewed'].every(k=>Object.hasOwn(body,k))||body.reviewed!==true)throw new PulseDeskServiceDeskError('Review operational intake, source and priority.','PULSEDESK_INTAKE_REVIEW_REQUIRED');
 const expectedVersion=versionValue(body.expectedVersion),sourceLinkId=pulseDeskId(body.sourceLinkId,'sourceLinkId',false);const summary=pulseDeskText(body.summary,'summary',160,{required:true,min:5,singleLine:true})!,description=pulseDeskText(body.description,'description',10000,{required:true,min:5})!,category=pulseDeskEnum(body.category,'category',PULSEDESK_TICKET_CATEGORIES),priority=pulseDeskEnum(body.priority,'priority',PULSEDESK_TICKET_PRIORITIES);
 const {id}=request.params as {id:string},tenantId=tenant(request),actorId=user(request),digest=intakeDigest({tenantId,actorId,id,expectedVersion,sourceLinkId,summary,description,category,priority});
 const result=await db.transaction(async tx=>{const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');if(!ticket)return null;const source=await exactCallIntakeSource(tx,tenantId,id);if(!source||source.linkId!==sourceLinkId)return null;
 const rows=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,tenantId),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'status_changed'),sql`${pulsedeskRequestEvents.metadata}->>'action'='callcommand_intake_reviewed'`)).limit(2);if(rows.length){const old=rows[0];return rows.length===1&&old.actorUserId===actorId&&old.metadata?.digest===digest&&old.metadata?.sourceLinkId===source.linkId&&old.metadata?.sourceEventId===source.eventId?{ticketId:id,sourceLinkId,digest,reviewId:old.id,reviewedVersion:expectedVersion+1,replay:true}:null;}
 if(ticket.version!==expectedVersion||ticket.status!=='new')return null;assertPulseDeskTicketTransition(ticket.status,'triage');
 const [updated]=await tx.update(pulsedeskRequests).set({summary,description,category,priority,status:'triage',updatedByUserId:actorId,updatedAt:new Date(),version:ticket.version+1}).where(and(eq(pulsedeskRequests.tenantId,tenantId),eq(pulsedeskRequests.id,id),eq(pulsedeskRequests.version,expectedVersion),isNull(pulsedeskRequests.archivedAt))).returning();if(!updated)return null;
 const [review]=await tx.insert(pulsedeskRequestEvents).values({tenantId,requestId:id,actorUserId:actorId,eventType:'status_changed',visibility:'internal',fromStatus:'new',toStatus:'triage',metadata:{action:'callcommand_intake_reviewed',sourceLinkId:source.linkId,sourceEventId:source.eventId,digest,reviewedVersion:updated.version,operationsOnly:true}}).returning();await audit(tx,{tenantId,userId:actorId,action:'callcommand_intake_reviewed',entityType:'ticket',entityId:id,metadata:{reviewId:review.id}});return {ticketId:id,sourceLinkId,digest,reviewId:review.id,reviewedVersion:updated.version,replay:false};});
 return result?reply.code(result.replay?200:201).send(result):reply.code(409).send({error:'Exact routed intake or ticket version changed. No new review was recorded.'});
 }catch(error){if(handleError(reply,error))return;throw error;}
}

async function assignTicket(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const expectedVersion = versionValue(body.expectedVersion);
    const assignedToUserId = pulseDeskId(body.assignedToUserId, 'assignedToUserId');
    const queueId = pulseDeskId(body.queueId, 'queueId');
    const teamId = pulseDeskId(body.teamId, 'teamId');
    const { id } = request.params as { id: string };
    const tenantId = tenant(request);
    const actorId = user(request);
    const ticket = await ticketRow(tenantId, id);
    if (!ticket) return notFound(reply, 'ticket');
    await Promise.all([assertAssignee(tenantId, assignedToUserId), assertOperationalReferences({ tenantId, queueId, teamId })]);
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      const [updated] = await tx.update(pulsedeskRequests).set({
        assignedToUserId, queueId, teamId, status: ticket.status === 'new' ? 'assigned' : ticket.status,
        updatedByUserId: actorId, updatedAt: now, version: sql`${pulsedeskRequests.version} + 1`,
      }).where(and(eq(pulsedeskRequests.tenantId, tenantId), eq(pulsedeskRequests.id, id), eq(pulsedeskRequests.version, expectedVersion), isNull(pulsedeskRequests.archivedAt))).returning();
      if (!updated) throw new PulseDeskServiceDeskError('Ticket changed; refresh before assigning', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
      await tx.update(pulsedeskTicketAssignments).set({ endedAt: now }).where(and(eq(pulsedeskTicketAssignments.tenantId, tenantId), eq(pulsedeskTicketAssignments.ticketId, id), isNull(pulsedeskTicketAssignments.endedAt)));
      const [assignment] = await tx.insert(pulsedeskTicketAssignments).values({ tenantId, ticketId: id, assignedToUserId, queueId, teamId, assignedByUserId: actorId }).returning();
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType: 'assignment_changed', visibility: 'requester', fromStatus: ticket.status, toStatus: updated.status, metadata: { assignmentId: assignment.id, assignedToUserId, queueId, teamId } });
      await audit(tx, { tenantId, userId: actorId, action: 'assigned', entityType: 'ticket', entityId: id, metadata: { assignmentId: assignment.id, assignedToUserId, queueId, teamId } });
      return { ticket: ticketView(updated), assignment };
    });
    return result;
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

async function transitionTicket(request: FastifyRequest, reply: FastifyReply, forcedAction?: string) {
  try {
    reply.header('Cache-Control','private, no-store');
    const body = pulseDeskObject(request.body);
    const expectedVersion = versionValue(body.expectedVersion);
    const { id } = request.params as { id: string };
    const action = forcedAction ?? (request.params as { action?: string }).action ?? String(body.toStatus ?? '');
    const tenantId = tenant(request);
    const actorId = user(request);
    const ticket = await ticketRow(tenantId, id);
    if (!ticket) return notFound(reply, 'ticket');
    if(ticket.version!==expectedVersion||ticket.archivedAt)throw new PulseDeskServiceDeskError('Ticket changed; refresh before transitioning','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
    let toStatus: PulseDeskTicketStatus = ticket.status as PulseDeskTicketStatus;
    let archive = false;
    if (action === 'resolve') toStatus = 'resolved';
    else if (action === 'close') toStatus = 'closed';
    else if (action === 'reopen') toStatus = 'triage';
    else if (action === 'archive') {
      if (!capabilities(request).canManage) return reply.code(403).send({ error: 'PulseDesk manager access is required', code: 'PULSEDESK_MANAGER_REQUIRED' });
      archive = true;
    }
    else toStatus = pulseDeskEnum(body.toStatus ?? action, 'toStatus', PULSEDESK_TICKET_STATUSES);
    if(action==='reopen'&&!['resolved','closed'].includes(ticket.status))throw new PulseDeskServiceDeskError('Only resolved or closed tickets may be reopened','PULSEDESK_STATUS_TRANSITION_INVALID','status',409);
    if (!archive) assertPulseDeskTicketTransition(ticket.status, toStatus);
    const reopening=!archive&&toStatus==='triage'&&['resolved','closed'].includes(ticket.status);
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      const [updated] = await tx.update(pulsedeskRequests).set({
        status: toStatus,
        ...(!archive&&toStatus === 'resolved' ? { resolvedAt: now,closedAt:null } : {}),
        ...(!archive&&toStatus === 'closed' ? { closedAt: now } : {}),
        ...(reopening ? { reopenedAt: now, resolvedAt: null, closedAt: null } : {}),
        ...(archive ? { archivedAt: now } : {}),
        updatedByUserId: actorId, updatedAt: now, version: sql`${pulsedeskRequests.version} + 1`,
      }).where(and(eq(pulsedeskRequests.tenantId, tenantId), eq(pulsedeskRequests.id, id), eq(pulsedeskRequests.version, expectedVersion), isNull(pulsedeskRequests.archivedAt))).returning();
      if (!updated) throw new PulseDeskServiceDeskError('Ticket changed; refresh before transitioning', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
      const eventType = archive ? 'archived' : reopening ? 'reopened' : 'status_changed';
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType, visibility: 'requester', fromStatus: ticket.status, toStatus: updated.status, metadata: { action } });
      if (!archive&&toStatus === 'resolved') await tx.insert(pulsedeskSlaEvents).values({ tenantId, ticketId: id, slaPolicyId: ticket.slaPolicyId, eventType: 'resolved', targetAt: ticket.resolutionDueAt, metadata: { met: !ticket.resolutionDueAt || now <= ticket.resolutionDueAt } });
      if (reopening) await tx.insert(pulsedeskSlaEvents).values({ tenantId, ticketId: id, slaPolicyId: ticket.slaPolicyId, eventType: 'reopened', targetAt: ticket.resolutionDueAt, metadata: {} });
      await audit(tx, { tenantId, userId: actorId, action, entityType: 'ticket', entityId: id, metadata: { fromStatus: ticket.status, toStatus: updated.status } });
      return ticketView(updated);
    });
    return result;
  } catch (error) {
    if (handleError(reply, error)) return;
    throw error;
  }
}

// Optional explicit operational resolution review, not a mandatory approval gate.
const resolutionReviewAction='exact_resolution_review';
const reviewEvidence=z.enum(['functional_check','requester_confirmation','recorded_operational_evidence','issue_persists','issue_recurred','required_work_missing']);
const resolutionReviewCommand=z.object({expectedVersion:z.number().int().min(1).max(2147483646),commandId:z.string().uuid(),decision:z.enum(['verified_close','return_to_triage']),evidence:reviewEvidence,confirmed:z.literal(true)}).strict().refine(v=>(v.decision==='verified_close')===['functional_check','requester_confirmation','recorded_operational_evidence'].includes(v.evidence));
const resolutionReviewStored=z.object({action:z.literal(resolutionReviewAction),expectedVersion:z.number().int().min(1).max(2147483646),reviewedVersion:z.number().int().positive(),commandId:z.string().uuid(),decision:z.enum(['verified_close','return_to_triage']),evidence:reviewEvidence}).strict();
async function reviewTicketResolution(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request),parsed=write?resolutionReviewCommand.safeParse(request.body):null;
 if(!z.string().uuid().safeParse(id).success||Object.keys(request.query as object).length||parsed&&!parsed.success)return reply.code(400).send({code:'PULSEDESK_RESOLUTION_REVIEW_REQUIRED',error:'Review the exact resolved ticket and choose the operational evidence.'});
 const result=await db.transaction(async tx=>{
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
  if(!ticket)return {state:'missing' as const};
  const eventScope=and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'status_changed'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${resolutionReviewAction}`);
  const render=(event:typeof pulsedeskRequestEvents.$inferSelect)=>{
   const info=resolutionReviewStored.safeParse(event.metadata);if(!info.success||info.data.reviewedVersion!==info.data.expectedVersion+1||event.fromStatus!=='resolved'||event.toStatus!==(info.data.decision==='verified_close'?'closed':'triage')||
   (info.data.decision==='verified_close')!==['functional_check','requester_confirmation','recorded_operational_evidence'].includes(info.data.evidence))throw new PulseDeskServiceDeskError('Exact resolution review evidence changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   const mine=event.actorUserId===actor;return {id:event.id,expectedVersion:info.data.expectedVersion,reviewedVersion:info.data.reviewedVersion,decision:info.data.decision,evidence:info.data.evidence,recordedAt:event.createdAt,commandId:mine?info.data.commandId:null};
  };
  const base={tenantId:t,ticketId:id,currentVersion:ticket.version,currentStatus:ticket.status,canReview:ticket.status==='resolved'&&!!ticket.resolvedAt};
  if(!parsed){
   const [last]=await tx.select().from(pulsedeskRequestEvents).where(eventScope).orderBy(desc(pulsedeskRequestEvents.createdAt),desc(pulsedeskRequestEvents.id)).limit(1);
   return {state:'ok' as const,body:{...base,review:last?render(last):null}};
  }
  if(!parsed.success)return {state:'changed' as const};
  const p=parsed.data,duplicates=await tx.select().from(pulsedeskRequestEvents).where(and(eventScope,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${p.commandId}`)).limit(2);
  if(duplicates.length){
   const review=render(duplicates[0]);
   if(duplicates.length!==1||review.commandId!==p.commandId||review.expectedVersion!==p.expectedVersion||review.decision!==p.decision||review.evidence!==p.evidence)return {state:'changed' as const};
   return {state:'ok' as const,body:{...base,review}};
  }
  if(ticket.status!=='resolved'||ticket.version!==p.expectedVersion||!ticket.resolvedAt)return {state:'changed' as const};
  const target=p.decision==='verified_close'?'closed':'triage';
  assertPulseDeskTicketTransition(ticket.status,target);
  const now=new Date();
  const [updated]=await tx.update(pulsedeskRequests).set({status:target,...(target==='closed'?{closedAt:now}:{reopenedAt:now,resolvedAt:null,closedAt:null}),updatedByUserId:actor,updatedAt:now,version:ticket.version+1}).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),eq(pulsedeskRequests.version,p.expectedVersion),eq(pulsedeskRequests.status,'resolved'),isNull(pulsedeskRequests.archivedAt))).returning();
  if(!updated)return {state:'changed' as const};
  // The normal requester-visible state event contains no private review
  // evidence. Internal metadata pins only the finite operator observation.
  await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:target==='closed'?'status_changed':'reopened',visibility:'requester',fromStatus:'resolved',toStatus:target,metadata:{action:target==='closed'?'close':'reopen'}});
  const [saved]=await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'status_changed',visibility:'internal',fromStatus:'resolved',toStatus:target,metadata:resolutionReviewStored.parse({action:resolutionReviewAction,expectedVersion:p.expectedVersion,reviewedVersion:updated.version,commandId:p.commandId,decision:p.decision,evidence:p.evidence})}).returning();
  if(target==='triage')await tx.insert(pulsedeskSlaEvents).values({tenantId:t,ticketId:id,slaPolicyId:ticket.slaPolicyId,eventType:'reopened',targetAt:ticket.resolutionDueAt,metadata:{}});
  await audit(tx,{tenantId:t,userId:actor,action:resolutionReviewAction,entityType:'ticket',entityId:id,metadata:{reviewId:saved.id,fromStatus:'resolved',toStatus:target}});
  return {state:'ok' as const,body:{...base,currentVersion:updated.version,currentStatus:updated.status,canReview:false,review:render(saved)}};
 });
 if(result.state==='missing')return notFound(reply,'ticket');
 if(result.state==='changed')return reply.code(409).send({error:'Resolved ticket or review changed. Reopen the current ticket.',code:'PULSEDESK_VERSION_CONFLICT'});
 return result.body;
}

// Assigned agent accepts actual work or escalates a specific operational blocker.
// Assignment, priority, SLA, provider status and requester communications stay unchanged.
const assignmentAction='assigned_operator_work_decision';
const assignmentReason=z.enum(['ready_to_work','missing_access','requires_specialist','capacity_conflict','missing_operational_information']);
const assignmentDecision=z.enum(['start','escalate']);
const assignmentExpected=z.number().int().min(1).max(2147483646);
const assignmentCommand=z.object({expectedVersion:assignmentExpected,commandId:z.string().uuid(),decision:assignmentDecision,reason:assignmentReason,confirmed:z.literal(true)}).strict().refine(p=>(p.decision==='start')===(p.reason==='ready_to_work'));
const assignmentEvidence=z.object({action:z.literal(assignmentAction),expectedVersion:assignmentExpected,reviewedVersion:z.number().int().positive(),commandId:z.string().uuid(),decision:assignmentDecision,reason:assignmentReason}).strict();
const assignmentChoices=(status:string)=>({canStart:['assigned','triage'].includes(status),canEscalate:['assigned','triage','in_progress'].includes(status)});
async function assignedOperatorDecision(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request),parsed=write?assignmentCommand.safeParse(request.body):null;
 if(!z.string().uuid().safeParse(id).success||Object.keys(request.query as object).length||parsed&&!parsed.success)return reply.code(400).send({error:'Review the exact assigned operational ticket and choose the actual outcome.'});
 const result=await db.transaction(async tx=>{
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
  if(!ticket||ticket.assignedToUserId!==actor&&!capabilities(request).canManage)return {state:'missing' as const};
  const scope=and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'status_changed'),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${assignmentAction}`);
  const render=(r:typeof pulsedeskRequestEvents.$inferSelect)=>{
   const e=assignmentEvidence.safeParse(r.metadata);
   if(!e.success||e.data.reviewedVersion!==e.data.expectedVersion+1||(e.data.decision==='start')!==(e.data.reason==='ready_to_work')||r.toStatus!==(e.data.decision==='start'?'in_progress':'escalated')||
      !assignmentChoices(r.fromStatus??'')[e.data.decision==='start'?'canStart':'canEscalate'])throw new PulseDeskServiceDeskError('Exact assigned operator evidence changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   return {id:r.id,expectedVersion:e.data.expectedVersion,reviewedVersion:e.data.reviewedVersion,decision:e.data.decision,reason:e.data.reason,recordedAt:r.createdAt,commandId:r.actorUserId===actor?e.data.commandId:null};
  };
  const output=(status:string,version:number,review:ReturnType<typeof render>|null)=>({state:'ok' as const,body:{tenantId:t,ticketId:id,currentVersion:version,currentStatus:status,canStart:ticket.assignedToUserId===actor&&assignmentChoices(status).canStart,canEscalate:ticket.assignedToUserId===actor&&assignmentChoices(status).canEscalate,review}});
  if(!parsed){const [last]=await tx.select().from(pulsedeskRequestEvents).where(scope).orderBy(desc(pulsedeskRequestEvents.createdAt),desc(pulsedeskRequestEvents.id)).limit(1);return output(ticket.status,ticket.version,last?render(last):null);}
  if(!parsed.success||ticket.assignedToUserId!==actor)return {state:'changed' as const};
  const p=parsed.data,existing=await tx.select().from(pulsedeskRequestEvents).where(and(scope,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${p.commandId}`)).limit(2);
  if(existing.length){
   const review=render(existing[0]);if(existing.length!==1||review.commandId!==p.commandId||review.expectedVersion!==p.expectedVersion||review.decision!==p.decision||review.reason!==p.reason)return {state:'changed' as const};
   return output(ticket.status,ticket.version,review);
  }
  if(ticket.version!==p.expectedVersion||!assignmentChoices(ticket.status)[p.decision==='start'?'canStart':'canEscalate'])return {state:'changed' as const};
  const to=p.decision==='start'?'in_progress':'escalated';
  assertPulseDeskTicketTransition(ticket.status,to);
  const [updated]=await tx.update(pulsedeskRequests).set({status:to,updatedByUserId:actor,updatedAt:new Date(),version:ticket.version+1}).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),eq(pulsedeskRequests.assignedToUserId,actor),eq(pulsedeskRequests.version,p.expectedVersion),isNull(pulsedeskRequests.archivedAt))).returning();
  if(!updated)return {state:'changed' as const};
  await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'status_changed',visibility:'requester',fromStatus:ticket.status,toStatus:to,metadata:{action:to}});
  const [saved]=await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'status_changed',visibility:'internal',fromStatus:ticket.status,toStatus:to,metadata:assignmentEvidence.parse({action:assignmentAction,expectedVersion:p.expectedVersion,reviewedVersion:updated.version,commandId:p.commandId,decision:p.decision,reason:p.reason})}).returning();
  await audit(tx,{tenantId:t,userId:actor,action:assignmentAction,entityType:'ticket',entityId:id,metadata:{reviewId:saved.id,fromStatus:ticket.status,toStatus:to}});
  return output(updated.status,updated.version,render(saved));
 });
 if(result.state==='missing')return notFound(reply,'ticket');
 if(result.state==='changed')return reply.code(409).send({code:'PULSEDESK_VERSION_CONFLICT',error:'Exact assignment or ticket changed. Refresh before deciding.'});
 return result.body;
}

// Manager independently clears an observed exact escalation for the same
// assigned operator; a separate ordinary assignment is used if a new owner is needed.
const clearanceAction='manager_escalation_clearance';
const clearanceCommand=z.object({expectedVersion:assignmentExpected,escalationId:z.string().uuid(),commandId:z.string().uuid(),confirmed:z.literal(true)}).strict();
const clearanceEvidence=z.object({action:z.literal(clearanceAction),expectedVersion:assignmentExpected,reviewedVersion:z.number().int().positive(),escalationId:z.string().uuid(),commandId:z.string().uuid(),reason:assignmentReason,assignedTo:z.string().uuid()}).strict();
async function managerEscalationClearance(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request),parsed=write?clearanceCommand.safeParse(request.body):null;
 if(!z.string().uuid().safeParse(id).success||Object.keys(request.query as object).length||parsed&&!parsed.success)return reply.code(400).send({error:'Confirm the exact observed escalation clearance.'});
 const result=await db.transaction(async tx=>{
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
  if(!ticket)return {state:'missing' as const};
  const scope=and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.eventType,'status_changed'),eq(pulsedeskRequestEvents.visibility,'internal'));
  const clearanceScope=and(scope,sql`${pulsedeskRequestEvents.metadata}->>'action'=${clearanceAction}`);
  const render=(row:typeof pulsedeskRequestEvents.$inferSelect)=>{
   const c=clearanceEvidence.safeParse(row.metadata);
   if(!c.success||c.data.reviewedVersion!==c.data.expectedVersion+1||row.fromStatus!=='escalated'||row.toStatus!=='assigned'||c.data.reason==='ready_to_work'||row.actorUserId===c.data.assignedTo)throw new PulseDeskServiceDeskError('Exact clearance evidence changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   return {id:row.id,escalationId:c.data.escalationId,commandId:row.actorUserId===actor?c.data.commandId:null,expectedVersion:c.data.expectedVersion,reviewedVersion:c.data.reviewedVersion,reason:c.data.reason,recordedAt:row.createdAt};
  };
  const [last]=await tx.select().from(pulsedeskRequestEvents).where(and(scope,sql`${pulsedeskRequestEvents.metadata}->>'action'=${assignmentAction}`)).orderBy(desc(pulsedeskRequestEvents.createdAt),desc(pulsedeskRequestEvents.id)).limit(1);
  const evidence=assignmentEvidence.safeParse(last?.metadata);
  const exact=ticket.status==='escalated'&&!!ticket.assignedToUserId&&ticket.assignedToUserId!==actor&&!!last&&evidence.success&&
   evidence.data.decision==='escalate'&&evidence.data.reason!=='ready_to_work'&&last.toStatus==='escalated'&&assignmentChoices(last.fromStatus??'').canEscalate&&
   evidence.data.reviewedVersion===ticket.version&&evidence.data.expectedVersion+1===ticket.version&&last.actorUserId===ticket.assignedToUserId?
   {id:last.id,reason:evidence.data.reason,recordedAt:last.createdAt}:null;
  const output=(status:string,version:number,clearance:ReturnType<typeof render>|null,active=exact)=>({state:'ok' as const,body:{tenantId:t,ticketId:id,currentVersion:version,currentStatus:status,escalation:active,clearance}});
  if(!parsed){const [prior]=await tx.select().from(pulsedeskRequestEvents).where(clearanceScope).orderBy(desc(pulsedeskRequestEvents.createdAt),desc(pulsedeskRequestEvents.id)).limit(1);return output(ticket.status,ticket.version,prior?render(prior):null);}
  if(!parsed.success)return {state:'changed' as const};
  const p=parsed.data,duplicates=await tx.select().from(pulsedeskRequestEvents).where(and(clearanceScope,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${p.commandId}`)).limit(2);
  if(duplicates.length){const old=render(duplicates[0]);if(duplicates.length!==1||old.commandId!==p.commandId||old.expectedVersion!==p.expectedVersion||old.escalationId!==p.escalationId)return {state:'changed' as const};return output(ticket.status,ticket.version,old);}
  if(!exact||exact.id!==p.escalationId||ticket.version!==p.expectedVersion||!ticket.assignedToUserId)return {state:'changed' as const};
  // Keep the current assignee an active eligible member through the write.
  const members=await tx.execute<{id:string}>(sql`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${t} AND m.user_id=${ticket.assignedToUserId} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u`);
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${t} AND a.user_id=${ticket.assignedToUserId} AND m.slug='pulsedesk' FOR SHARE OF a`);
  const access=await resolveTenantModuleAccess(ticket.assignedToUserId,t,'pulsedesk');
  if(members.rows.length!==1||!access.hasAccess||!['manager','user'].includes(access.accessLevel))return {state:'changed' as const};
  assertPulseDeskTicketTransition(ticket.status,'assigned');
  const [updated]=await tx.update(pulsedeskRequests).set({status:'assigned',updatedByUserId:actor,updatedAt:new Date(),version:ticket.version+1}).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),eq(pulsedeskRequests.assignedToUserId,ticket.assignedToUserId),eq(pulsedeskRequests.version,p.expectedVersion),isNull(pulsedeskRequests.archivedAt))).returning();
  if(!updated)return {state:'changed' as const};
  await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'status_changed',visibility:'requester',fromStatus:'escalated',toStatus:'assigned',metadata:{action:'assigned'}});
  const [saved]=await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'status_changed',visibility:'internal',fromStatus:'escalated',toStatus:'assigned',metadata:clearanceEvidence.parse({action:clearanceAction,expectedVersion:p.expectedVersion,reviewedVersion:updated.version,escalationId:exact.id,commandId:p.commandId,reason:exact.reason,assignedTo:ticket.assignedToUserId})}).returning();
  await audit(tx,{tenantId:t,userId:actor,action:clearanceAction,entityType:'ticket',entityId:id,metadata:{reviewId:saved.id,escalationId:exact.id}});
  return output(updated.status,updated.version,render(saved),null);
 });
 if(result.state==='missing')return notFound(reply,'ticket');
 if(result.state==='changed')return reply.code(409).send({code:'PULSEDESK_VERSION_CONFLICT',error:'The exact escalation or current assignment changed. Refresh before proceeding.'});
 return result.body;
}

async function evaluateSla(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const ticket = await ticketRow(tenant(request), id);
  if (!ticket) return notFound(reply, 'ticket');
  const projection = pulseDeskSlaProjection({ status: ticket.status, createdAt: ticket.createdAt, responseDueAt: ticket.responseDueAt, resolutionDueAt: ticket.resolutionDueAt, firstRespondedAt: ticket.firstRespondedAt, resolvedAt: ticket.resolvedAt });
  if (projection.state !== 'at_risk' && projection.state !== 'overdue') return { ticket: ticketView(ticket), event: null };
  const eventType = projection.state;
  const [existing] = await db.select().from(pulsedeskSlaEvents).where(and(eq(pulsedeskSlaEvents.tenantId, tenant(request)), eq(pulsedeskSlaEvents.ticketId, id), eq(pulsedeskSlaEvents.eventType, eventType))).limit(1);
  if (existing) return { ticket: ticketView(ticket), event: existing };
  const result = await db.transaction(async (tx) => {
    const [event] = await tx.insert(pulsedeskSlaEvents).values({ tenantId: tenant(request), ticketId: id, slaPolicyId: ticket.slaPolicyId, eventType, targetAt: ticket.resolutionDueAt, metadata: { responseOverdue: projection.responseOverdue, resolutionOverdue: projection.resolutionOverdue } }).returning();
    await tx.insert(pulsedeskRequestEvents).values({ tenantId: tenant(request), requestId: id, actorUserId: user(request), eventType: 'sla_changed', visibility: 'requester', metadata: { slaEventId: event.id, state: projection.state } });
    await audit(tx, { tenantId: tenant(request), userId: user(request), action: `sla_${projection.state}`, entityType: 'ticket', entityId: id, metadata: { slaEventId: event.id } });
    return event;
  });
  return { ticket: ticketView(ticket), event: result };
}

async function ticketAttachments(request: FastifyRequest, reply: FastifyReply, operation: 'list' | 'create' | 'content' | 'delete') {
  try {
    const { id, attachmentId } = request.params as { id: string; attachmentId?: string };
    if (!await ticketRow(tenant(request), id, true)) return notFound(reply, 'ticket');
    const source = operation === 'list' || operation === 'content' ? (request.query ?? {}) : pulseDeskObject(request.body);
    const visibility = pulseDeskEnum((source as Record<string, unknown>).visibility, 'visibility', ['requester', 'internal'] as const, 'requester');
    if (visibility === 'internal' && !capabilities(request).canViewInternal) {
      return reply.code(403).send({ error: 'Internal attachment access is required', code: 'PULSEDESK_INTERNAL_ACCESS_REQUIRED' });
    }
    const objectType = visibility === 'internal' ? 'pulsedesk_ticket_internal' : 'pulsedesk_ticket_requester';
    const moduleId = await pulseDeskModuleId();
    if (operation === 'list') return listAttachments({ tenantId: tenant(request), moduleId, objectType, objectId: id });
    if (operation === 'content') {
      const result = await getAttachmentContent({ tenantId: tenant(request), moduleId, attachmentId: attachmentId!, objectType, objectId: id });
      if (!result) return notFound(reply, 'attachment');
      return reply.header('content-type', String(result.metadata.detected_mime_type)).header('content-disposition', `attachment; filename="${String(result.metadata.original_name).replace(/["\r\n]/g, '')}"`).send(result.content);
    }
    if (operation === 'delete') {
      const body = pulseDeskObject(request.body);
      const deleted = await softDeleteAttachment({ tenantId: tenant(request), moduleId, attachmentId: attachmentId!, deletedByUserId: user(request), version: versionValue(body.expectedVersion), objectType, objectId: id });
      if (!deleted) throw new PulseDeskServiceDeskError('Attachment changed or was not found', 'PULSEDESK_ATTACHMENT_VERSION_CONFLICT', 'expectedVersion', 409);
      await audit(db, { tenantId: tenant(request), userId: user(request), action: 'attachment_deleted', entityType: 'ticket', entityId: id, metadata: { attachmentId, visibility } });
      return deleted;
    }
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    const originalName = pulseDeskText(body.originalName, 'originalName', 240, { required: true, singleLine: true })!;
    const declaredMimeType = pulseDeskText(body.declaredMimeType, 'declaredMimeType', 120, { nullable: true, singleLine: true });
    if (typeof body.contentBase64 !== 'string' || body.contentBase64.length < 4 || body.contentBase64.length > 40_000_000) throw new PulseDeskServiceDeskError('Attachment encoding is invalid', 'PULSEDESK_ATTACHMENT_INVALID', 'contentBase64');
    const base64 = body.contentBase64;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new PulseDeskServiceDeskError('Attachment encoding is invalid', 'PULSEDESK_ATTACHMENT_INVALID', 'contentBase64');
    const content = Buffer.from(base64, 'base64');
    if (declaredMimeType?.startsWith('text/')) assertNoProhibitedPhi(content.toString('utf8'), 'attachmentContent');
    const attachment = await createAttachment({ tenantId: tenant(request), moduleId, objectType, objectId: id, originalName, declaredMimeType, content, createdByUserId: user(request) });
    await db.transaction(async (tx) => {
      await tx.insert(pulsedeskRequestEvents).values({ tenantId: tenant(request), requestId: id, actorUserId: user(request), eventType: 'attachment_added', visibility, metadata: { attachmentId: attachment.id, sizeBytes: content.length } });
      await audit(tx, { tenantId: tenant(request), userId: user(request), action: 'attachment_added', entityType: 'ticket', entityId: id, metadata: { attachmentId: attachment.id, visibility, sizeBytes: content.length } });
    });
    return reply.code(201).send(attachment);
  } catch (error) {
    if (handleError(reply, error)) return;
    const code = (error as { code?: string }).code;
    if (code) return reply.code(code === 'ATTACHMENT_QUARANTINED' ? 403 : 400).send({ error: (error as Error).message, code });
    throw error;
  }
}

async function dashboard(request: FastifyRequest) {
  const tenantId = tenant(request);
  const openStatuses = ['new', 'triage', 'assigned', 'waiting_department', 'waiting_vendor', 'in_progress', 'escalated'];
  const [ticketRows, assetRows, supplyRows, facilityRows, timeRows] = await Promise.all([
    db.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId, tenantId), isNull(pulsedeskRequests.archivedAt))),
    db.select({ value: count() }).from(pulsedeskAssets).where(and(eq(pulsedeskAssets.tenantId, tenantId), isNull(pulsedeskAssets.archivedAt))),
    db.select().from(pulsedeskSupplyRequests).where(and(eq(pulsedeskSupplyRequests.tenantId, tenantId), isNull(pulsedeskSupplyRequests.archivedAt))),
    db.select().from(pulsedeskFacilityRequests).where(and(eq(pulsedeskFacilityRequests.tenantId, tenantId), isNull(pulsedeskFacilityRequests.archivedAt))),
    db.select({ minutes: sql<number>`COALESCE(SUM(${pulsedeskTimeEntries.minutes}), 0)` }).from(pulsedeskTimeEntries).where(eq(pulsedeskTimeEntries.tenantId, tenantId)),
  ]);
  const projections = ticketRows.map(row => pulseDeskSlaProjection({ status: row.status, createdAt: row.createdAt, responseDueAt: row.responseDueAt, resolutionDueAt: row.resolutionDueAt, firstRespondedAt: row.firstRespondedAt, resolvedAt: row.resolvedAt }));
  const byStatus = Object.fromEntries(PULSEDESK_TICKET_STATUSES.map(status => [status, ticketRows.filter(row => row.status === status).length]));
  return {
    metrics: {
      tickets: ticketRows.length,
      openTickets: ticketRows.filter(row => openStatuses.includes(row.status)).length,
      atRisk: projections.filter(row => row.state === 'at_risk').length,
      overdue: projections.filter(row => row.state === 'overdue').length,
      operationalAssets: Number(assetRows[0]?.value ?? 0),
      pendingSupplyRequests: supplyRows.filter(row => !['received', 'cancelled'].includes(row.status)).length,
      openFacilityRequests: facilityRows.filter(row => !['resolved', 'closed', 'cancelled'].includes(row.status)).length,
      timeMinutes: Number(timeRows[0]?.minutes ?? 0),
    },
    byStatus,
    generatedAt: new Date().toISOString(),
  };
}

function rejectTechDeckFields(body: Record<string, unknown>): void {
  const prohibited = [
    'ipAddress', 'macAddress', 'cidr', 'vlan', 'vlanId', 'gateway', 'dnsServers',
    'dhcp', 'hostname', 'operatingSystem', 'configuration', 'credential',
    'remoteCommand', 'script', 'discoveryState',
  ];
  const field = prohibited.find(key => key in body);
  if (field) throw new PulseDeskServiceDeskError(
    'Technical configuration belongs in TechDeck; PulseDesk stores operational equipment references only',
    'PULSEDESK_TECHDECK_FIELD_PROHIBITED',
    field,
  );
}

async function listAssets(request: FastifyRequest, reply: FastifyReply) {
  try {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const limit = pulseDeskInteger(Number(query.limit ?? 50), 'limit', 1, 100);
    const offset = pulseDeskInteger(Number(query.offset ?? 0), 'offset', 0, 1_000_000);
    const conditions = [eq(pulsedeskAssets.tenantId, tenant(request))];
    if (query.includeArchived !== 'true') conditions.push(isNull(pulsedeskAssets.archivedAt));
    if (query.status) conditions.push(eq(pulsedeskAssets.status, pulseDeskEnum(query.status, 'status', ['active', 'maintenance', 'out_of_service', 'retired'] as const)));
    if (query.directorySiteId) conditions.push(eq(pulsedeskAssets.directorySiteId, pulseDeskId(query.directorySiteId, 'directorySiteId', false)!));
    if (query.departmentId) conditions.push(eq(pulsedeskAssets.departmentId, pulseDeskId(query.departmentId, 'departmentId', false)!));
    if (query.search) {
      const search = pulseDeskText(query.search, 'search', 100, { required: true, singleLine: true })!;
      conditions.push(or(ilike(pulsedeskAssets.name, `%${search}%`), ilike(pulsedeskAssets.assetTag, `%${search}%`), ilike(pulsedeskAssets.serialNumber, `%${search}%`))!);
    }
    const where = and(...conditions);
    const [rows, totals] = await Promise.all([
      db.select().from(pulsedeskAssets).where(where).orderBy(asc(pulsedeskAssets.name)).limit(limit).offset(offset),
      db.select({ value: count() }).from(pulsedeskAssets).where(where),
    ]);
    return { assets: rows, pagination: { limit, offset, total: Number(totals[0]?.value ?? 0) } };
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createAsset(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    rejectTechDeckFields(body);
    const input = {
      assetTag: pulseDeskText(body.assetTag ?? body.tag, 'assetTag', 100, { required: true, singleLine: true })!,
      name: pulseDeskText(body.name, 'name', 200, { required: true, singleLine: true, min: 2 })!,
      equipmentType: pulseDeskText(body.equipmentType ?? body.type ?? 'operational_equipment', 'equipmentType', 100, { required: true, singleLine: true })!,
      manufacturer: pulseDeskText(body.manufacturer, 'manufacturer', 120, { nullable: true, singleLine: true }),
      model: pulseDeskText(body.model, 'model', 120, { nullable: true, singleLine: true }),
      serialNumber: pulseDeskText(body.serialNumber, 'serialNumber', 160, { nullable: true, singleLine: true }),
      locationLabel: pulseDeskText(body.locationLabel, 'locationLabel', 120, { nullable: true, singleLine: true }),
      status: pulseDeskEnum(body.status, 'status', ['active', 'maintenance', 'out_of_service', 'retired'] as const, 'active'),
      maintenanceDueAt: dateValue(body.maintenanceDueAt, 'maintenanceDueAt'),
      directoryOrganizationId: pulseDeskId(body.directoryOrganizationId ?? body.clientId, 'directoryOrganizationId'),
      directorySiteId: pulseDeskId(body.directorySiteId ?? body.siteId, 'directorySiteId'),
      departmentId: pulseDeskId(body.departmentId, 'departmentId'),
    };
    if (!/^[a-z][a-z0-9_]{1,99}$/.test(input.equipmentType)) throw new PulseDeskServiceDeskError('equipmentType is invalid', 'PULSEDESK_FIELD_INVALID', 'equipmentType');
    await assertOperationalReferences({ tenantId: tenant(request), organizationId: input.directoryOrganizationId, siteId: input.directorySiteId, departmentId: input.departmentId });
    const [row] = await db.insert(pulsedeskAssets).values({ tenantId: tenant(request), createdByUserId: user(request), updatedByUserId: user(request), ...input }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'asset', entityId: row.id, metadata: { assetTag: row.assetTag, equipmentType: row.equipmentType } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateAsset(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    requireNoPhiAcknowledgement(body);
    rejectTechDeckFields(body);
    const { id } = request.params as { id: string };
    const [before] = await db.select().from(pulsedeskAssets).where(and(eq(pulsedeskAssets.tenantId, tenant(request)), eq(pulsedeskAssets.id, id), isNull(pulsedeskAssets.archivedAt))).limit(1);
    if (!before) return notFound(reply, 'asset');
    const expectedVersion = versionValue(body.expectedVersion);
    const organizationId = body.directoryOrganizationId === undefined ? before.directoryOrganizationId : pulseDeskId(body.directoryOrganizationId, 'directoryOrganizationId');
    const siteId = body.directorySiteId === undefined ? before.directorySiteId : pulseDeskId(body.directorySiteId, 'directorySiteId');
    const departmentId = body.departmentId === undefined ? before.departmentId : pulseDeskId(body.departmentId, 'departmentId');
    await assertOperationalReferences({ tenantId: tenant(request), organizationId, siteId, departmentId });
    const patch = {
      ...(body.assetTag !== undefined ? { assetTag: pulseDeskText(body.assetTag, 'assetTag', 100, { required: true, singleLine: true })! } : {}),
      ...(body.name !== undefined ? { name: pulseDeskText(body.name, 'name', 200, { required: true, singleLine: true, min: 2 })! } : {}),
      ...(body.equipmentType !== undefined ? { equipmentType: pulseDeskText(body.equipmentType, 'equipmentType', 100, { required: true, singleLine: true })! } : {}),
      ...(body.manufacturer !== undefined ? { manufacturer: pulseDeskText(body.manufacturer, 'manufacturer', 120, { nullable: true, singleLine: true }) } : {}),
      ...(body.model !== undefined ? { model: pulseDeskText(body.model, 'model', 120, { nullable: true, singleLine: true }) } : {}),
      ...(body.serialNumber !== undefined ? { serialNumber: pulseDeskText(body.serialNumber, 'serialNumber', 160, { nullable: true, singleLine: true }) } : {}),
      ...(body.locationLabel !== undefined ? { locationLabel: pulseDeskText(body.locationLabel, 'locationLabel', 120, { nullable: true, singleLine: true }) } : {}),
      ...(body.status !== undefined ? { status: pulseDeskEnum(body.status, 'status', ['active', 'maintenance', 'out_of_service', 'retired'] as const) } : {}),
      ...(body.maintenanceDueAt !== undefined ? { maintenanceDueAt: dateValue(body.maintenanceDueAt, 'maintenanceDueAt') } : {}),
      directoryOrganizationId: organizationId, directorySiteId: siteId, departmentId,
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskAssets.version} + 1`,
    };
    const [row] = await db.update(pulsedeskAssets).set(patch).where(and(eq(pulsedeskAssets.tenantId, tenant(request)), eq(pulsedeskAssets.id, id), eq(pulsedeskAssets.version, expectedVersion))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Asset changed; refresh before updating', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'asset', entityId: id, metadata: { version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listConfiguration(request: FastifyRequest) {
  const tenantId = tenant(request);
  const [queues, teams, options, slaPolicies, departments] = await Promise.all([
    db.select().from(pulsedeskQueues).where(and(eq(pulsedeskQueues.tenantId, tenantId), isNull(pulsedeskQueues.archivedAt))).orderBy(asc(pulsedeskQueues.name)),
    db.select().from(pulsedeskTeams).where(and(eq(pulsedeskTeams.tenantId, tenantId), isNull(pulsedeskTeams.archivedAt))).orderBy(asc(pulsedeskTeams.name)),
    db.select().from(pulsedeskTicketOptions).where(and(eq(pulsedeskTicketOptions.tenantId, tenantId), isNull(pulsedeskTicketOptions.archivedAt))).orderBy(asc(pulsedeskTicketOptions.kind), asc(pulsedeskTicketOptions.sortOrder)),
    db.select().from(pulsedeskSlaPolicies).where(and(eq(pulsedeskSlaPolicies.tenantId, tenantId), isNull(pulsedeskSlaPolicies.archivedAt))).orderBy(asc(pulsedeskSlaPolicies.name)),
    db.select().from(pulsedeskDepartments).where(and(eq(pulsedeskDepartments.tenantId, tenantId), isNull(pulsedeskDepartments.archivedAt))).orderBy(asc(pulsedeskDepartments.name)),
  ]);
  return { queues, teams, options, slaPolicies, departments, defaults: { statuses: PULSEDESK_TICKET_STATUSES, priorities: PULSEDESK_TICKET_PRIORITIES, categories: PULSEDESK_TICKET_CATEGORIES, types: PULSEDESK_TICKET_TYPES } };
}

async function createQueue(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const name = pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true, min: 2 })!;
    const description = pulseDeskText(body.description, 'description', 500, { nullable: true });
    const [row] = await db.insert(pulsedeskQueues).values({ tenantId: tenant(request), name, description, createdByUserId: user(request), updatedByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'queue', entityId: row.id });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateQueue(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const patch = {
      ...(body.name !== undefined ? { name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true, min: 2 })! } : {}),
      ...(body.description !== undefined ? { description: pulseDeskText(body.description, 'description', 500, { nullable: true }) } : {}),
      ...(body.active !== undefined ? { active: pulseDeskBoolean(body.active, 'active') } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskQueues.version} + 1`,
    };
    const [row] = await db.update(pulsedeskQueues).set(patch).where(and(eq(pulsedeskQueues.tenantId, tenant(request)), eq(pulsedeskQueues.id, id), eq(pulsedeskQueues.version, versionValue(body.expectedVersion)), isNull(pulsedeskQueues.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Queue changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'queue', entityId: id, metadata: { version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createTeam(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const queueId = pulseDeskId(body.queueId, 'queueId');
    await assertOperationalReferences({ tenantId: tenant(request), queueId });
    const [row] = await db.insert(pulsedeskTeams).values({ tenantId: tenant(request), queueId, name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true, min: 2 })!, description: pulseDeskText(body.description, 'description', 500, { nullable: true }), createdByUserId: user(request), updatedByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'team', entityId: row.id, metadata: { queueId } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateTeam(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const queueId = body.queueId === undefined ? undefined : pulseDeskId(body.queueId, 'queueId');
    if (queueId !== undefined) await assertOperationalReferences({ tenantId: tenant(request), queueId });
    const [row] = await db.update(pulsedeskTeams).set({
      ...(body.name !== undefined ? { name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true, min: 2 })! } : {}),
      ...(body.description !== undefined ? { description: pulseDeskText(body.description, 'description', 500, { nullable: true }) } : {}),
      ...(body.active !== undefined ? { active: pulseDeskBoolean(body.active, 'active') } : {}),
      ...(queueId !== undefined ? { queueId } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskTeams.version} + 1`,
    }).where(and(eq(pulsedeskTeams.tenantId, tenant(request)), eq(pulsedeskTeams.id, id), eq(pulsedeskTeams.version, versionValue(body.expectedVersion)), isNull(pulsedeskTeams.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Team changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'team', entityId: id, metadata: { version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function addTeamMember(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const memberUserId = pulseDeskId(body.userId, 'userId', false)!;
    await assertAssignee(tenant(request), memberUserId);
    const [team] = await db.select({ id: pulsedeskTeams.id }).from(pulsedeskTeams).where(and(eq(pulsedeskTeams.tenantId, tenant(request)), eq(pulsedeskTeams.id, id), isNull(pulsedeskTeams.archivedAt))).limit(1);
    if (!team) return notFound(reply, 'team');
    const [row] = await db.insert(pulsedeskTeamMembers).values({ tenantId: tenant(request), teamId: id, userId: memberUserId, lead: pulseDeskBoolean(body.lead, 'lead', false), createdByUserId: user(request) }).onConflictDoUpdate({ target: [pulsedeskTeamMembers.tenantId, pulsedeskTeamMembers.teamId, pulsedeskTeamMembers.userId], set: { lead: pulseDeskBoolean(body.lead, 'lead', false) } }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'member_added', entityType: 'team', entityId: id, metadata: { userId: memberUserId, lead: row.lead } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createSlaPolicy(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const responseMinutes = pulseDeskInteger(body.responseMinutes, 'responseMinutes', 1, 525600);
    const resolutionMinutes = pulseDeskInteger(body.resolutionMinutes, 'resolutionMinutes', responseMinutes, 525600);
    const defaultPolicy = pulseDeskBoolean(body.defaultPolicy, 'defaultPolicy', false);
    const tenantId = tenant(request); const actorId = user(request);
    const row = await db.transaction(async (tx) => {
      if (defaultPolicy) await tx.update(pulsedeskSlaPolicies).set({ defaultPolicy: false, updatedByUserId: actorId, updatedAt: new Date(), version: sql`${pulsedeskSlaPolicies.version} + 1` }).where(and(eq(pulsedeskSlaPolicies.tenantId, tenantId), eq(pulsedeskSlaPolicies.defaultPolicy, true), isNull(pulsedeskSlaPolicies.archivedAt)));
      const [created] = await tx.insert(pulsedeskSlaPolicies).values({ tenantId, name: pulseDeskText(body.name, 'name', 120, { required: true, singleLine: true, min: 2 })!, description: pulseDeskText(body.description, 'description', 500, { nullable: true }), responseMinutes, resolutionMinutes, atRiskPercent: body.atRiskPercent === undefined ? 80 : pulseDeskInteger(body.atRiskPercent, 'atRiskPercent', 1, 99), defaultPolicy, createdByUserId: actorId, updatedByUserId: actorId }).returning();
      await audit(tx, { tenantId, userId: actorId, action: 'created', entityType: 'sla_policy', entityId: created.id, metadata: { responseMinutes, resolutionMinutes, defaultPolicy } });
      return created;
    });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateSlaPolicy(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const [before] = await db.select().from(pulsedeskSlaPolicies).where(and(eq(pulsedeskSlaPolicies.tenantId, tenant(request)), eq(pulsedeskSlaPolicies.id, id), isNull(pulsedeskSlaPolicies.archivedAt))).limit(1);
    if (!before) return notFound(reply, 'SLA policy');
    const responseMinutes = body.responseMinutes === undefined ? before.responseMinutes : pulseDeskInteger(body.responseMinutes, 'responseMinutes', 1, 525600);
    const resolutionMinutes = body.resolutionMinutes === undefined ? before.resolutionMinutes : pulseDeskInteger(body.resolutionMinutes, 'resolutionMinutes', responseMinutes, 525600);
    const defaultPolicy = body.defaultPolicy === undefined ? before.defaultPolicy : pulseDeskBoolean(body.defaultPolicy, 'defaultPolicy');
    const row = await db.transaction(async (tx) => {
      if (defaultPolicy && !before.defaultPolicy) await tx.update(pulsedeskSlaPolicies).set({ defaultPolicy: false, updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskSlaPolicies.version} + 1` }).where(and(eq(pulsedeskSlaPolicies.tenantId, tenant(request)), eq(pulsedeskSlaPolicies.defaultPolicy, true), isNull(pulsedeskSlaPolicies.archivedAt)));
      const [updated] = await tx.update(pulsedeskSlaPolicies).set({
        ...(body.name !== undefined ? { name: pulseDeskText(body.name, 'name', 120, { required: true, singleLine: true, min: 2 })! } : {}),
        ...(body.description !== undefined ? { description: pulseDeskText(body.description, 'description', 500, { nullable: true }) } : {}),
        responseMinutes, resolutionMinutes, defaultPolicy,
        ...(body.atRiskPercent !== undefined ? { atRiskPercent: pulseDeskInteger(body.atRiskPercent, 'atRiskPercent', 1, 99) } : {}),
        ...(body.active !== undefined ? { active: pulseDeskBoolean(body.active, 'active') } : {}),
        updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskSlaPolicies.version} + 1`,
      }).where(and(eq(pulsedeskSlaPolicies.tenantId, tenant(request)), eq(pulsedeskSlaPolicies.id, id), eq(pulsedeskSlaPolicies.version, versionValue(body.expectedVersion)))).returning();
      if (!updated) throw new PulseDeskServiceDeskError('SLA policy changed', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
      await audit(tx, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'sla_policy', entityId: id, metadata: { version: updated.version } });
      return updated;
    });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createTicketOption(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const kind = pulseDeskEnum(body.kind, 'kind', ['status', 'priority', 'type', 'category'] as const);
    const key = pulseDeskText(body.key, 'key', 80, { required: true, singleLine: true, min: 2 })!;
    if (!/^[a-z][a-z0-9_]{1,79}$/.test(key)) throw new PulseDeskServiceDeskError('key is invalid', 'PULSEDESK_FIELD_INVALID', 'key');
    if (kind === 'status' && !PULSEDESK_TICKET_STATUSES.includes(key as any)) throw new PulseDeskServiceDeskError('Custom lifecycle states require a reviewed transition contract', 'PULSEDESK_STATUS_OPTION_UNSUPPORTED', 'key');
    if (kind === 'priority' && !PULSEDESK_TICKET_PRIORITIES.includes(key as any)) throw new PulseDeskServiceDeskError('Custom priority keys are not active', 'PULSEDESK_PRIORITY_OPTION_UNSUPPORTED', 'key');
    if (kind === 'category' && !PULSEDESK_TICKET_CATEGORIES.includes(key as any)) throw new PulseDeskServiceDeskError('Custom category keys are not active', 'PULSEDESK_CATEGORY_OPTION_UNSUPPORTED', 'key');
    if (kind === 'type' && !PULSEDESK_TICKET_TYPES.includes(key as any)) throw new PulseDeskServiceDeskError('Custom ticket type keys are not active', 'PULSEDESK_TYPE_OPTION_UNSUPPORTED', 'key');
    const [row] = await db.insert(pulsedeskTicketOptions).values({ tenantId: tenant(request), kind, key, name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true })!, color: pulseDeskText(body.color, 'color', 7, { nullable: true, singleLine: true }), sortOrder: body.sortOrder === undefined ? 0 : pulseDeskInteger(body.sortOrder, 'sortOrder', 0, 10000), responseMinutes: body.responseMinutes == null ? null : pulseDeskInteger(body.responseMinutes, 'responseMinutes', 1, 525600), resolutionMinutes: body.resolutionMinutes == null ? null : pulseDeskInteger(body.resolutionMinutes, 'resolutionMinutes', 1, 525600), closedState: pulseDeskBoolean(body.closedState, 'closedState', false), createdByUserId: user(request), updatedByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'ticket_option', entityId: row.id, metadata: { kind, key } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateTicketOption(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const [row] = await db.update(pulsedeskTicketOptions).set({
      ...(body.name !== undefined ? { name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true })! } : {}),
      ...(body.color !== undefined ? { color: pulseDeskText(body.color, 'color', 7, { nullable: true, singleLine: true }) } : {}),
      ...(body.sortOrder !== undefined ? { sortOrder: pulseDeskInteger(body.sortOrder, 'sortOrder', 0, 10000) } : {}),
      ...(body.responseMinutes !== undefined ? { responseMinutes: body.responseMinutes == null ? null : pulseDeskInteger(body.responseMinutes, 'responseMinutes', 1, 525600) } : {}),
      ...(body.resolutionMinutes !== undefined ? { resolutionMinutes: body.resolutionMinutes == null ? null : pulseDeskInteger(body.resolutionMinutes, 'resolutionMinutes', 1, 525600) } : {}),
      ...(body.active !== undefined ? { active: pulseDeskBoolean(body.active, 'active') } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskTicketOptions.version} + 1`,
    }).where(and(eq(pulsedeskTicketOptions.tenantId, tenant(request)), eq(pulsedeskTicketOptions.id, id), eq(pulsedeskTicketOptions.version, versionValue(body.expectedVersion)), isNull(pulsedeskTicketOptions.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Ticket option changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'ticket_option', entityId: id, metadata: { version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function addVendorEngagement(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const tenantId = tenant(request); const actorId = user(request);
    if (!await ticketRow(tenantId, id)) return notFound(reply, 'ticket');
    const vendorOrganizationId = pulseDeskId(body.vendorOrganizationId, 'vendorOrganizationId', false)!;
    const [vendor] = await db.select({ id: directoryOrganizations.id, type: directoryOrganizations.type }).from(directoryOrganizations).where(and(eq(directoryOrganizations.tenantId, tenantId), eq(directoryOrganizations.id, vendorOrganizationId), isNull(directoryOrganizations.archivedAt))).limit(1);
    if (!vendor || vendor.type !== 'vendor') throw new PulseDeskServiceDeskError('Vendor organization not found', 'PULSEDESK_VENDOR_NOT_FOUND', 'vendorOrganizationId', 404);
    const status = pulseDeskEnum(body.status, 'status', ['requested', 'acknowledged', 'scheduled', 'waiting', 'completed', 'cancelled'] as const, 'requested');
    const result = await db.transaction(async (tx) => {
      const [row] = await tx.insert(pulsedeskVendorEngagements).values({ tenantId, ticketId: id, vendorOrganizationId, status, referenceCode: pulseDeskText(body.referenceCode, 'referenceCode', 120, { nullable: true, singleLine: true }), expectedAt: dateValue(body.expectedAt, 'expectedAt'), createdByUserId: actorId, updatedByUserId: actorId }).returning();
      await tx.insert(pulsedeskRequestEvents).values({ tenantId, requestId: id, actorUserId: actorId, eventType: 'vendor_updated', visibility: 'requester', metadata: { vendorEngagementId: row.id, vendorOrganizationId, status } });
      await audit(tx, { tenantId, userId: actorId, action: 'vendor_added', entityType: 'ticket', entityId: id, metadata: { vendorEngagementId: row.id, vendorOrganizationId, status } });
      return row;
    });
    return reply.code(201).send(result);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

// Native vendor follow-through preserves a single current engagement. No vendor
// is contacted: status and ETA are the operator's observed operational facts.
const vendorFollowThrough='exact_vendor_followthrough';
async function readVendorFollowThrough(request:FastifyRequest,reply:FastifyReply){
 reply.header('Cache-Control','private, no-store');
 const {id,engagementId}=request.params as {id:string;engagementId:string},t=tenant(request),actor=user(request);
 if(!z.string().uuid().safeParse(id).success||!z.string().uuid().safeParse(engagementId).success||Object.keys(request.query as object).length)return reply.code(400).send({error:'Choose the exact vendor engagement.'});
 const result=await db.transaction(async tx=>{
  const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1);
  const [row]=await tx.select().from(pulsedeskVendorEngagements).where(and(eq(pulsedeskVendorEngagements.tenantId,t),eq(pulsedeskVendorEngagements.ticketId,id),eq(pulsedeskVendorEngagements.id,engagementId))).limit(1);
  if(!ticket||!row)return null;
  const [event]=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.visibility,'internal'),eq(pulsedeskRequestEvents.eventType,'vendor_updated'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${vendorFollowThrough}`,sql`${pulsedeskRequestEvents.metadata}->>'engagementId'=${engagementId}`,sql`${pulsedeskRequestEvents.metadata}->>'savedVersion'=${String(row.version)}`)).limit(1);
  return {tenantId:t,ticketId:id,ticketVersion:ticket.version,engagement:row,commandId:event?.actorUserId===actor?event.metadata?.commandId??null:null};
 },{isolationLevel:'repeatable read',accessMode:'read only'});
 return result??notFound(reply,'vendor engagement');
}
async function updateVendorEngagement(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control','private, no-store');
  try {
    const body = pulseDeskObject(request.body); const { id, engagementId } = request.params as { id: string; engagementId: string };
    const t=tenant(request),actor=user(request),expected=versionValue(body.expectedVersion),exact=body.commandId!==undefined||body.expectedTicketVersion!==undefined;
    if(exact&&(!z.string().uuid().safeParse(body.commandId).success||!Object.hasOwn(body,'expectedTicketVersion')||Object.keys(body).some(k=>!['expectedVersion','expectedTicketVersion','commandId','status','referenceCode','expectedAt'].includes(k))))
     return reply.code(400).send({error:'Review the exact current vendor engagement before saving.'});
    const ticketVersion=exact?versionValue(body.expectedTicketVersion):null;
    const changes={
      ...(body.status !== undefined ? { status: pulseDeskEnum(body.status, 'status', ['requested', 'acknowledged', 'scheduled', 'waiting', 'completed', 'cancelled'] as const) } : {}),
      ...(body.referenceCode !== undefined ? { referenceCode: pulseDeskText(body.referenceCode, 'referenceCode', 120, { nullable: true, singleLine: true }) } : {}),
      ...(body.expectedAt !== undefined ? { expectedAt: dateValue(body.expectedAt, 'expectedAt') } : {}),
    };
    if(exact&&!Object.keys(changes).length)return reply.code(400).send({error:'Choose an actual vendor update.'});
    const digest=intakeDigest({tenantId:t,actor,id,engagementId,expected,ticketVersion,changes});
    const result=await db.transaction(async tx=>{
      const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
      if(!ticket)return null;
      const [before]=await tx.select().from(pulsedeskVendorEngagements).where(and(eq(pulsedeskVendorEngagements.tenantId,t),eq(pulsedeskVendorEngagements.ticketId,id),eq(pulsedeskVendorEngagements.id,engagementId))).limit(1).for('update');
      if(!before)throw new PulseDeskServiceDeskError('Vendor engagement changed or was not found','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
      if(exact){
       const prior=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.visibility,'internal'),eq(pulsedeskRequestEvents.eventType,'vendor_updated'),sql`${pulsedeskRequestEvents.metadata}->>'action'=${vendorFollowThrough}`,sql`${pulsedeskRequestEvents.metadata}->>'commandId'=${String(body.commandId)}`)).limit(2);
       if(prior.length){
        if(prior.length===1&&prior[0].actorUserId===actor&&prior[0].metadata?.digest===digest&&prior[0].metadata?.engagementId===engagementId&&prior[0].metadata?.savedVersion===before.version)return before;
        throw new PulseDeskServiceDeskError('Vendor review changed; reopen the exact engagement','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
       }
       if(ticket.version!==ticketVersion)throw new PulseDeskServiceDeskError('Ticket changed; reopen vendor follow-through','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
      }
      const [row]=await tx.update(pulsedeskVendorEngagements).set({...changes,updatedByUserId:actor,updatedAt:new Date(),version:sql`${pulsedeskVendorEngagements.version} + 1`})
       .where(and(eq(pulsedeskVendorEngagements.tenantId,t),eq(pulsedeskVendorEngagements.ticketId,id),eq(pulsedeskVendorEngagements.id,engagementId),eq(pulsedeskVendorEngagements.version,expected))).returning();
      if(!row)throw new PulseDeskServiceDeskError('Vendor engagement changed or was not found','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
      await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'vendor_updated',visibility:'requester',metadata:{vendorEngagementId:engagementId,status:row.status}});
      if(exact)await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:id,actorUserId:actor,eventType:'vendor_updated',visibility:'internal',metadata:{action:vendorFollowThrough,engagementId,commandId:body.commandId,digest,savedVersion:row.version}});
      await audit(tx,{tenantId:t,userId:actor,action:'vendor_updated',entityType:'ticket',entityId:id,metadata:{vendorEngagementId:engagementId,status:row.status}});
      return row;
    });
    return result??notFound(reply,'ticket');
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listSupplyRequests(request: FastifyRequest) {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const conditions = [eq(pulsedeskSupplyRequests.tenantId, tenant(request)), isNull(pulsedeskSupplyRequests.archivedAt)];
  if (query.status) conditions.push(eq(pulsedeskSupplyRequests.status, pulseDeskEnum(query.status, 'status', ['requested', 'approved', 'ordered', 'received', 'cancelled'] as const)));
  return { supplyRequests: await db.select().from(pulsedeskSupplyRequests).where(and(...conditions)).orderBy(desc(pulsedeskSupplyRequests.createdAt)).limit(100) };
}

async function createSupplyRequest(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); requireNoPhiAcknowledgement(body);
    const departmentId = pulseDeskId(body.departmentId, 'departmentId'); const ticketId = pulseDeskId(body.ticketId, 'ticketId');
    await assertOperationalReferences({ tenantId: tenant(request), departmentId });
    if (ticketId && !await ticketRow(tenant(request), ticketId)) return notFound(reply, 'ticket');
    const [row] = await db.insert(pulsedeskSupplyRequests).values({ tenantId: tenant(request), ticketId, departmentId, itemName: pulseDeskText(body.itemName, 'itemName', 200, { required: true, singleLine: true, min: 2 })!, quantity: pulseDeskInteger(body.quantity ?? 1, 'quantity', 1, 100000), urgency: pulseDeskEnum(body.urgency, 'urgency', PULSEDESK_TICKET_PRIORITIES, 'normal'), requestedByUserId: user(request), updatedByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'supply_request', entityId: row.id, metadata: { quantity: row.quantity, urgency: row.urgency, ticketId } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

const supplyCancelCommand=z.object({commandId:z.string().uuid(),expectedVersion:z.number().int().positive(),confirmedUnordered:z.literal(true)}).strict();
const supplyCancelReceipt=supplyCancelCommand.extend({savedVersion:z.number().int().positive(),priorStatus:z.enum(['requested','approved']),quantity:z.number().int().positive()}).strict();
async function exactSupplyCancellation(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request);
 const input=write?supplyCancelCommand.safeParse(request.body):z.object({commandId:z.string().uuid()}).strict().safeParse(request.query);
 if(!z.string().uuid().safeParse(id).success||!input.success||write&&Object.keys(request.query as object).length)return reply.code(400).send({error:'Confirm the exact current unordered supply request.'});
 const out=await db.transaction(async tx=>{
  const [row]=await tx.select().from(pulsedeskSupplyRequests).where(and(eq(pulsedeskSupplyRequests.tenantId,t),eq(pulsedeskSupplyRequests.id,id),isNull(pulsedeskSupplyRequests.archivedAt))).limit(1).for('update');
  if(!row)return null;
  const existing=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,'pulsedesk_supply_request'),eq(activityFeed.entityId,id),eq(activityFeed.action,'exact_supply_cancellation'),sql`${activityFeed.metadata}->>'commandId'=${input.data.commandId}`)).limit(2);
  const result=(event:typeof activityFeed.$inferSelect,current:typeof row)=>{
   const r=supplyCancelReceipt.safeParse(event.metadata);
   if(!r.success||event.userId!==actor||r.data.savedVersion!==r.data.expectedVersion+1||current.status!=='cancelled'||current.version!==r.data.savedVersion||current.quantity!==r.data.quantity)throw new PulseDeskServiceDeskError('Exact cancellation evidence changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   if(write&&r.data.expectedVersion!==(input.data as z.infer<typeof supplyCancelCommand>).expectedVersion)throw new PulseDeskServiceDeskError('Exact cancellation command changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   return {tenantId:t,request:current,receipt:{id:event.id,...r.data,recordedAt:event.createdAt}};
  };
  if(existing.length===1)return result(existing[0],row);
  if(existing.length>1)throw new PulseDeskServiceDeskError('Exact cancellation evidence ambiguous','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
  if(!write)return null;
  const cmd=supplyCancelCommand.parse(input.data);
  if(row.version!==cmd.expectedVersion||(row.status!=='requested'&&row.status!=='approved'))throw new PulseDeskServiceDeskError('Only the exact unordered supply request can be cancelled','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
  const [saved]=await tx.update(pulsedeskSupplyRequests).set({status:'cancelled',version:row.version+1,updatedByUserId:actor,updatedAt:new Date()}).where(and(eq(pulsedeskSupplyRequests.tenantId,t),eq(pulsedeskSupplyRequests.id,id),eq(pulsedeskSupplyRequests.version,row.version),isNull(pulsedeskSupplyRequests.archivedAt))).returning();
  if(!saved)throw new PulseDeskServiceDeskError('Supply request changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
  const data=supplyCancelReceipt.parse({...cmd,priorStatus:row.status,savedVersion:saved.version,quantity:row.quantity});
  const [event]=await tx.insert(activityFeed).values({tenantId:t,userId:actor,action:'exact_supply_cancellation',entityType:'pulsedesk_supply_request',entityId:id,metadata:data}).returning();
  return result(event,saved);
 });
 return out?reply.send(out):notFound(reply,'supply cancellation');
}
const supplyDeliveryAction='exact_supply_delivery';
const supplyDeliveryCommand=z.object({commandId:z.string().uuid(),expectedVersion:z.number().int().positive(),priorReceived:z.number().int().min(0).max(100000),units:z.number().int().positive().max(100000),confirmedObserved:z.literal(true)}).strict();
const supplyDeliveryReceipt=supplyDeliveryCommand.extend({savedVersion:z.number().int().positive(),totalRequested:z.number().int().positive().max(100000),totalReceived:z.number().int().positive().max(100000)}).strict();
async function exactSupplyDelivery(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request);
 const input=write?supplyDeliveryCommand.safeParse(request.body):z.object({commandId:z.string().uuid().optional()}).strict().safeParse(request.query);
 if(!z.string().uuid().safeParse(id).success||!input.success||write&&Object.keys(request.query as object).length)return reply.code(400).send({error:'Confirm the exact observed delivery quantity.'});
 const conflict=()=>new PulseDeskServiceDeskError('Supply delivery history or quantity changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
 const out=await db.transaction(async tx=>{
  const [row]=await tx.select().from(pulsedeskSupplyRequests).where(and(eq(pulsedeskSupplyRequests.tenantId,t),eq(pulsedeskSupplyRequests.id,id),isNull(pulsedeskSupplyRequests.archivedAt))).limit(1).for('update');
  if(!row)return null;
  const where=and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,'pulsedesk_supply_request'),eq(activityFeed.entityId,id),eq(activityFeed.action,supplyDeliveryAction));
  const events=await tx.select().from(activityFeed).where(where).limit(201);
  if(events.length>200)throw conflict();
  const history=events.map(event=>{const d=supplyDeliveryReceipt.safeParse(event.metadata);if(!d.success||!event.userId)throw conflict();return {event,d:d.data};}).sort((a,b)=>a.d.savedVersion-b.d.savedVersion);
  let received=0,last:number|null=null;const seen=new Set<string>();
  for(const {d} of history){
   if(seen.has(d.commandId)||d.totalRequested!==row.quantity||d.savedVersion!==d.expectedVersion+1||last!==null&&d.expectedVersion!==last||
    d.priorReceived!==received||d.totalReceived!==received+d.units||d.totalReceived>row.quantity)throw conflict();
   received=d.totalReceived;last=d.savedVersion;seen.add(d.commandId);
  }
  if(history.length&&(row.version!==last||row.status!==(received===row.quantity?'received':'ordered')))throw conflict();
  const summary=(current:typeof row,total:number,receipt:object|null)=>{
   const countVerified=current.status!=='received'||history.length>0||receipt!==null;
   return {tenantId:t,request:current,received:countVerified?total:null,remaining:countVerified?current.quantity-total:null,countVerified,receipt};
  };
  const render=(event:typeof activityFeed.$inferSelect,d:z.infer<typeof supplyDeliveryReceipt>)=>({id:event.id,...d,recordedAt:event.createdAt});
  const existing=history.find(h=>h.d.commandId===input.data.commandId);
  if(existing){
   if(existing.event.userId!==actor)return null;
   if(write){const p=supplyDeliveryCommand.parse(input.data);if(existing.d.expectedVersion!==p.expectedVersion||existing.d.units!==p.units||existing.d.priorReceived!==p.priorReceived)throw conflict();}
   return summary(row,received,render(existing.event,existing.d));
  }
  if(!write)return input.data.commandId?null:summary(row,received,null);
  const p=supplyDeliveryCommand.parse(input.data);
  if(history.length>=200||row.status!=='ordered'||row.version!==p.expectedVersion||received!==p.priorReceived||received+p.units>row.quantity)throw conflict();
  const total=received+p.units,status=total===row.quantity?'received':'ordered';
  const [saved]=await tx.update(pulsedeskSupplyRequests).set({status,version:row.version+1,updatedByUserId:actor,updatedAt:new Date()}).where(and(eq(pulsedeskSupplyRequests.tenantId,t),eq(pulsedeskSupplyRequests.id,id),eq(pulsedeskSupplyRequests.version,row.version),isNull(pulsedeskSupplyRequests.archivedAt))).returning();
  if(!saved)throw conflict();
  const data=supplyDeliveryReceipt.parse({...p,savedVersion:saved.version,totalRequested:row.quantity,totalReceived:total});
  const [event]=await tx.insert(activityFeed).values({tenantId:t,userId:actor,action:supplyDeliveryAction,entityType:'pulsedesk_supply_request',entityId:id,metadata:data}).returning();
  return summary(saved,total,render(event,data));
 });
 return out?reply.send(out):notFound(reply,'supply delivery');
}

async function updateSupplyRequest(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    if(body.status==='cancelled')throw new PulseDeskServiceDeskError('Use exact supply cancellation','PULSEDESK_VERSION_CONFLICT','status',409);
    const status=body.status===undefined?null:pulseDeskEnum(body.status,'status',['requested','approved','ordered','received'] as const);
    const previous=status==='approved'?'requested':status==='ordered'?'approved':status==='received'?'ordered':null;
    const allowed:Array<'requested'|'approved'|'ordered'|'received'>=status?(previous?[status,previous]:[status]):['requested','approved','ordered'];

    const [row] = await db.update(pulsedeskSupplyRequests).set({
      ...(status ? { status } : {}),
      ...(body.quantity !== undefined ? { quantity: pulseDeskInteger(body.quantity, 'quantity', 1, 100000) } : {}),
      ...(body.urgency !== undefined ? { urgency: pulseDeskEnum(body.urgency, 'urgency', PULSEDESK_TICKET_PRIORITIES) } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskSupplyRequests.version} + 1`,
    }).where(and(eq(pulsedeskSupplyRequests.tenantId, tenant(request)), eq(pulsedeskSupplyRequests.id, id), eq(pulsedeskSupplyRequests.version, versionValue(body.expectedVersion)), sql`${pulsedeskSupplyRequests.status} not in ('received','cancelled')`, inArray(pulsedeskSupplyRequests.status,allowed), sql`not exists (select 1 from activity_feed e where e.tenant_id=${tenant(request)} and e.entity_type='pulsedesk_supply_request' and e.entity_id=${id} and e.action=${supplyDeliveryAction})`, ...(body.quantity!==undefined?[eq(pulsedeskSupplyRequests.status,'requested')]:[]), isNull(pulsedeskSupplyRequests.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Supply request changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'supply_request', entityId: id, metadata: { status: row.status, version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listFacilityRequests(request: FastifyRequest) {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const conditions = [eq(pulsedeskFacilityRequests.tenantId, tenant(request)), isNull(pulsedeskFacilityRequests.archivedAt)];
  if (query.status) conditions.push(eq(pulsedeskFacilityRequests.status, pulseDeskEnum(query.status, 'status', ['new', 'assigned', 'in_progress', 'resolved', 'closed', 'cancelled'] as const)));
  return { facilityRequests: await db.select().from(pulsedeskFacilityRequests).where(and(...conditions)).orderBy(desc(pulsedeskFacilityRequests.createdAt)).limit(100) };
}

async function createFacilityRequest(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); requireNoPhiAcknowledgement(body);
    const directorySiteId = pulseDeskId(body.directorySiteId ?? body.siteId, 'directorySiteId'); const departmentId = pulseDeskId(body.departmentId, 'departmentId'); const ticketId = pulseDeskId(body.ticketId, 'ticketId');
    if (directorySiteId) {
      const [site] = await db.select({ id: directorySites.id }).from(directorySites).where(and(eq(directorySites.tenantId, tenant(request)), eq(directorySites.id, directorySiteId), isNull(directorySites.archivedAt))).limit(1);
      if (!site) throw new PulseDeskServiceDeskError('Facility/site not found', 'PULSEDESK_DIRECTORY_REFERENCE_NOT_FOUND', 'directorySiteId', 404);
    }
    await assertOperationalReferences({ tenantId: tenant(request), departmentId });
    if (ticketId && !await ticketRow(tenant(request), ticketId)) return notFound(reply, 'ticket');
    const requestType = pulseDeskText(body.requestType ?? 'maintenance', 'requestType', 80, { required: true, singleLine: true })!;
    if (!/^[a-z][a-z0-9_]{1,79}$/.test(requestType)) throw new PulseDeskServiceDeskError('requestType is invalid', 'PULSEDESK_FIELD_INVALID', 'requestType');
    const [row] = await db.insert(pulsedeskFacilityRequests).values({ tenantId: tenant(request), ticketId, directorySiteId, departmentId, requestType, title: pulseDeskText(body.title, 'title', 200, { required: true, singleLine: true, min: 2 })!, locationLabel: pulseDeskText(body.locationLabel, 'locationLabel', 120, { nullable: true, singleLine: true }), priority: pulseDeskEnum(body.priority, 'priority', PULSEDESK_TICKET_PRIORITIES, 'normal'), requestedByUserId: user(request), updatedByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'facility_request', entityId: row.id, metadata: { requestType, priority: row.priority, ticketId } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

// Exact internal facility intake from one existing operational ticket. The
// ticket lock serializes command replay and the native task plus audit receipt.
const facilityIntakeAction='exact_facility_intake';
const facilityIntakeCommand=z.object({commandId:z.string().uuid(),expectedVersion:z.number().int().positive(),title:z.string().trim().min(2).max(200),requestType:z.enum(['maintenance','equipment','access','other']),priority:z.enum(['low','normal','high','critical']),phiAcknowledged:z.literal(true)}).strict();
const facilityIntakeReceipt=z.object({commandId:z.string().uuid(),expectedVersion:z.number().int().positive(),facilityId:z.string().uuid(),title:z.string(),requestType:z.enum(['maintenance','equipment','access','other']),priority:z.enum(['low','normal','high','critical']),directorySiteId:z.string().uuid().nullable(),departmentId:z.string().uuid().nullable(),locationLabel:z.string().nullable()}).strict();
async function exactFacilityIntake(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 try{
  const {id}=request.params as {id:string},t=tenant(request),actor=user(request);
  const parsed=write?facilityIntakeCommand.safeParse(pulseDeskObject(request.body)):null,q=request.query as Record<string,unknown>;
  if(!z.string().uuid().safeParse(id).success||write&&(!parsed?.success||Object.keys(q).length)||!write&&(Object.keys(q).length!==1||!z.string().uuid().safeParse(q.commandId).success))return reply.code(400).send({error:'Choose one exact facility task.'});
  const cmd=parsed?.success?{...parsed.data,title:pulseDeskText(parsed.data.title,'title',200,{required:true,singleLine:true,min:2})!}:null;
  const commandId=cmd?.commandId??String(q.commandId);
  const result=await db.transaction(async tx=>{
   const [ticket]=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,id),isNull(pulsedeskRequests.archivedAt))).limit(1).for('update');
   if(!ticket)return null;
   const [prior]=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,'pulsedesk_ticket'),eq(activityFeed.entityId,id),eq(activityFeed.action,facilityIntakeAction),sql`${activityFeed.metadata}->>'commandId' = ${commandId}`)).limit(1);
   if(prior){
    const receipt=facilityIntakeReceipt.safeParse(prior.metadata);
    if(!receipt.success)throw new PulseDeskServiceDeskError('Facility intake receipt changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
    if(prior.userId!==actor)return cmd?{conflict:true as const}:null;
    if(cmd&&(receipt.data.expectedVersion!==cmd.expectedVersion||receipt.data.title!==cmd.title||receipt.data.requestType!==cmd.requestType||receipt.data.priority!==cmd.priority))return {conflict:true as const};
    const [facility]=await tx.select().from(pulsedeskFacilityRequests).where(and(eq(pulsedeskFacilityRequests.tenantId,t),eq(pulsedeskFacilityRequests.id,receipt.data.facilityId),eq(pulsedeskFacilityRequests.ticketId,id),isNull(pulsedeskFacilityRequests.archivedAt))).limit(1);
    return facility?{tenantId:t,ticketId:id,receipt:receipt.data,facilityStatus:facility.status,replayed:true}:null;
   }
   if(!cmd)return null;
   if(ticket.version!==cmd.expectedVersion||['resolved','closed'].includes(ticket.status))return {conflict:true as const};
   await assertOperationalReferences({tenantId:t,siteId:ticket.directorySiteId,departmentId:ticket.departmentId});
   const [facility]=await tx.insert(pulsedeskFacilityRequests).values({tenantId:t,ticketId:id,directorySiteId:ticket.directorySiteId,departmentId:ticket.departmentId,locationLabel:ticket.locationLabel,requestType:cmd.requestType,title:cmd.title,priority:cmd.priority,requestedByUserId:actor,updatedByUserId:actor}).returning();
   const receipt={commandId,expectedVersion:cmd.expectedVersion,facilityId:facility.id,title:cmd.title,requestType:cmd.requestType,priority:cmd.priority,directorySiteId:ticket.directorySiteId,departmentId:ticket.departmentId,locationLabel:ticket.locationLabel};
   await audit(tx,{tenantId:t,userId:actor,action:facilityIntakeAction,entityType:'ticket',entityId:id,metadata:receipt});
   return {tenantId:t,ticketId:id,receipt,facilityStatus:facility.status,replayed:false};
  });
  if(!result)return notFound(reply,'facility intake');
  if('conflict' in result)return reply.code(409).send({error:'The ticket or facility intake command changed. Review the exact current ticket.'});
  return reply.code(write&&!result.replayed?201:200).send(result);
 }catch(error){if(handleError(reply,error))return;throw error;}
}

async function updateFacilityRequest(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    const assignedToUserId = body.assignedToUserId === undefined ? undefined : pulseDeskId(body.assignedToUserId, 'assignedToUserId');
    if (assignedToUserId !== undefined) await assertAssignee(tenant(request), assignedToUserId);
    const [row] = await db.update(pulsedeskFacilityRequests).set({
      ...(body.status !== undefined ? { status: pulseDeskEnum(body.status, 'status', ['new', 'assigned', 'in_progress', 'resolved', 'closed', 'cancelled'] as const) } : {}),
      ...(body.priority !== undefined ? { priority: pulseDeskEnum(body.priority, 'priority', PULSEDESK_TICKET_PRIORITIES) } : {}),
      ...(assignedToUserId !== undefined ? { assignedToUserId } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskFacilityRequests.version} + 1`,
    }).where(and(eq(pulsedeskFacilityRequests.tenantId, tenant(request)), eq(pulsedeskFacilityRequests.id, id), eq(pulsedeskFacilityRequests.version, versionValue(body.expectedVersion)), isNull(pulsedeskFacilityRequests.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Facility request changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'facility_request', entityId: id, metadata: { status: row.status, version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

// Explicit native facility task lifecycle connects an existing request to a
// manager-assigned worker, actual service work, and independent closeout.
const facilityAction='exact_facility_work';
const facilityCommand=z.object({expectedVersion:assignmentExpected,commandId:z.string().uuid(),action:z.enum(['assign','start','resolve','close','return']),assignee:z.string().uuid().nullable(),confirmed:z.literal(true)}).strict().refine(p=>(p.action==='assign')===(p.assignee!==null));
const facilityReceipt=z.object({expectedVersion:assignmentExpected,savedVersion:z.number().int().positive(),commandId:z.string().uuid(),action:z.enum(['assign','start','resolve','close','return']),assignee:z.string().uuid(),fromStatus:z.string(),toStatus:z.string()}).strict();
async function exactFacilityWork(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const {id}=request.params as {id:string},t=tenant(request),actor=user(request),manager=capabilities(request).canManage,parsed=write?facilityCommand.safeParse(request.body):null;
 if(!z.string().uuid().safeParse(id).success||Object.keys(request.query as object).length||parsed&&!parsed.success)return reply.code(400).send({error:'Confirm the exact current facility task.'});
 const result=await db.transaction(async tx=>{
  const [row]=await tx.select().from(pulsedeskFacilityRequests).where(and(eq(pulsedeskFacilityRequests.tenantId,t),eq(pulsedeskFacilityRequests.id,id),isNull(pulsedeskFacilityRequests.archivedAt))).limit(1).for('update');
  if(!row||!manager&&row.assignedToUserId!==actor)return {state:'missing' as const};
  const where=and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,'pulsedesk_facility_request'),eq(activityFeed.entityId,id),eq(activityFeed.action,facilityAction));
  const render=(event:typeof activityFeed.$inferSelect)=>{
   const d=facilityReceipt.safeParse(event.metadata);
   if(!d.success||d.data.savedVersion!==d.data.expectedVersion+1||
    (d.data.action==='assign'?(!['new','assigned'].includes(d.data.fromStatus)||d.data.toStatus!=='assigned'):
     d.data.action==='start'?(event.userId!==d.data.assignee||d.data.fromStatus!=='assigned'||d.data.toStatus!=='in_progress'):
     d.data.action==='resolve'?(event.userId!==d.data.assignee||d.data.fromStatus!=='in_progress'||d.data.toStatus!=='resolved'):
     event.userId===d.data.assignee||d.data.fromStatus!=='resolved'||d.data.toStatus!==(d.data.action==='close'?'closed':'assigned')))throw new PulseDeskServiceDeskError('Facility task evidence changed','PULSEDESK_VERSION_CONFLICT','expectedVersion',409);
   return {id:event.id,...d.data,commandId:event.userId===actor?d.data.commandId:null,recordedAt:event.createdAt};
  };
  const [prior]=await tx.select().from(activityFeed).where(where).orderBy(desc(activityFeed.createdAt),desc(activityFeed.id)).limit(1);
  const previous=prior?render(prior):null;
  const actions=(status:string,assigned:string|null,version:number,receipt:ReturnType<typeof render>|null)=>[
   ...(manager&&['new','assigned'].includes(status)?['assign']:[]),
   ...(actor===assigned&&status==='assigned'?['start']:[]),
   ...(actor===assigned&&status==='in_progress'?['resolve']:[]),
   ...(manager&&actor!==assigned&&!!assigned&&status==='resolved'&&receipt?.action==='resolve'&&receipt.savedVersion===version&&receipt.assignee===assigned?['close','return']:[]),
  ];
  const output=(current:typeof row,receipt:ReturnType<typeof render>|null)=>({state:'ok' as const,body:{tenantId:t,request:current,actions:actions(current.status,current.assignedToUserId,current.version,receipt),receipt}});
  if(!parsed)return output(row,previous);
  if(!parsed.success)return {state:'changed' as const};
  const p=parsed.data,duplicates=await tx.select().from(activityFeed).where(and(where,sql`${activityFeed.metadata}->>'commandId'=${p.commandId}`)).limit(2);
  if(duplicates.length){const d=render(duplicates[0]);if(duplicates.length!==1||d.commandId!==p.commandId||d.expectedVersion!==p.expectedVersion||d.action!==p.action||p.action==='assign'&&d.assignee!==p.assignee||row.version!==d.savedVersion)return {state:'changed' as const};return output(row,d);}
  if(row.version!==p.expectedVersion||!actions(row.status,row.assignedToUserId,row.version,previous).includes(p.action))return {state:'changed' as const};
  const assignee=p.action==='assign'?p.assignee:row.assignedToUserId;
  if(!assignee)return {state:'changed' as const};
  const member=await tx.execute<{id:string}>(sql`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${t} AND m.user_id=${assignee} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u`);
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${t} AND a.user_id=${assignee} AND m.slug='pulsedesk' FOR SHARE OF a`);
  const access=await resolveTenantModuleAccess(assignee,t,'pulsedesk');
  if(member.rows.length!==1||!access.hasAccess||!['user','manager'].includes(access.accessLevel))return {state:'changed' as const};
  const status=p.action==='assign'||p.action==='return'?'assigned':p.action==='start'?'in_progress':p.action==='resolve'?'resolved':'closed';
  const [updated]=await tx.update(pulsedeskFacilityRequests).set({assignedToUserId:assignee,status,updatedByUserId:actor,updatedAt:new Date(),version:row.version+1}).where(and(eq(pulsedeskFacilityRequests.tenantId,t),eq(pulsedeskFacilityRequests.id,id),eq(pulsedeskFacilityRequests.version,p.expectedVersion),isNull(pulsedeskFacilityRequests.archivedAt))).returning();
  if(!updated)return {state:'changed' as const};
  const data=facilityReceipt.parse({expectedVersion:p.expectedVersion,savedVersion:updated.version,commandId:p.commandId,action:p.action,assignee,fromStatus:row.status,toStatus:status});
  const [saved]=await tx.insert(activityFeed).values({tenantId:t,userId:actor,action:facilityAction,entityType:'pulsedesk_facility_request',entityId:id,metadata:data}).returning();
  return output(updated,render(saved));
 });
 if(result.state==='missing')return notFound(reply,'facility request');
 if(result.state==='changed')return reply.code(409).send({code:'PULSEDESK_VERSION_CONFLICT',error:'Facility task or current assignment changed; refresh before continuing.'});
 return result.body;
}

async function listKnowledge(request: FastifyRequest) {
  const internal = capabilities(request).canViewInternal;
  const conditions = [eq(pulsedeskKnowledgeArticles.tenantId, tenant(request)), isNull(pulsedeskKnowledgeArticles.archivedAt)];
  if (!internal) { conditions.push(eq(pulsedeskKnowledgeArticles.status, 'published')); conditions.push(eq(pulsedeskKnowledgeArticles.visibility, 'requester')); }
  const query = (request.query ?? {}) as Record<string, unknown>;
  if (query.search) {
    const search = pulseDeskText(query.search, 'search', 100, { required: true, singleLine: true })!;
    conditions.push(or(ilike(pulsedeskKnowledgeArticles.title, `%${search}%`), ilike(pulsedeskKnowledgeArticles.summary, `%${search}%`))!);
  }
  return { articles: await db.select().from(pulsedeskKnowledgeArticles).where(and(...conditions)).orderBy(asc(pulsedeskKnowledgeArticles.title)).limit(100) };
}

async function createKnowledge(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); requireNoPhiAcknowledgement(body);
    const status = pulseDeskEnum(body.status, 'status', ['draft', 'published'] as const, 'draft');
    const [row] = await db.insert(pulsedeskKnowledgeArticles).values({ tenantId: tenant(request), slug: pulseDeskSafeSlug(body.slug ?? body.title), title: pulseDeskText(body.title, 'title', 200, { required: true, singleLine: true, min: 2 })!, summary: pulseDeskText(body.summary, 'summary', 500, { nullable: true }), body: pulseDeskText(body.body, 'body', 20_000, { required: true })!, status, visibility: pulseDeskEnum(body.visibility, 'visibility', ['requester', 'internal'] as const, 'internal'), createdByUserId: user(request), updatedByUserId: user(request), publishedAt: status === 'published' ? new Date() : null }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'knowledge_article', entityId: row.id, metadata: { status: row.status, visibility: row.visibility } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function updateKnowledge(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); requireNoPhiAcknowledgement(body); const { id } = request.params as { id: string };
    const nextStatus = body.status === undefined ? undefined : pulseDeskEnum(body.status, 'status', ['draft', 'published', 'archived'] as const);
    const [row] = await db.update(pulsedeskKnowledgeArticles).set({
      ...(body.title !== undefined ? { title: pulseDeskText(body.title, 'title', 200, { required: true, singleLine: true, min: 2 })! } : {}),
      ...(body.summary !== undefined ? { summary: pulseDeskText(body.summary, 'summary', 500, { nullable: true }) } : {}),
      ...(body.body !== undefined ? { body: pulseDeskText(body.body, 'body', 20_000, { required: true })! } : {}),
      ...(body.visibility !== undefined ? { visibility: pulseDeskEnum(body.visibility, 'visibility', ['requester', 'internal'] as const) } : {}),
      ...(nextStatus ? { status: nextStatus, ...(nextStatus === 'published' ? { publishedAt: new Date() } : {}), ...(nextStatus === 'archived' ? { archivedAt: new Date() } : {}) } : {}),
      updatedByUserId: user(request), updatedAt: new Date(), version: sql`${pulsedeskKnowledgeArticles.version} + 1`,
    }).where(and(eq(pulsedeskKnowledgeArticles.tenantId, tenant(request)), eq(pulsedeskKnowledgeArticles.id, id), eq(pulsedeskKnowledgeArticles.version, versionValue(body.expectedVersion)), isNull(pulsedeskKnowledgeArticles.archivedAt))).returning();
    if (!row) throw new PulseDeskServiceDeskError('Knowledge article changed or was not found', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'knowledge_article', entityId: id, metadata: { status: row.status, visibility: row.visibility, version: row.version } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

const SAVED_VIEW_FILTERS = new Set(['status', 'priority', 'category', 'queueId', 'teamId', 'assignedToUserId', 'directoryOrganizationId', 'directorySiteId', 'departmentId', 'search', 'includeArchived', 'workScope']);
const SAVED_VIEW_SORTS = new Set(['createdAt', 'updatedAt', 'priority', 'status', 'number']);

function savedViewInput(body: Record<string, unknown>) {
  const filters = body.filters ?? {};
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) throw new PulseDeskServiceDeskError('filters must be an object', 'PULSEDESK_FIELD_INVALID', 'filters');
  for (const [key, value] of Object.entries(filters as Record<string, unknown>)) {
    if (key==='workScope') pulseDeskEnum(value,'workScope',['mine-open','unassigned-open'] as const);
    if (!SAVED_VIEW_FILTERS.has(key) || !['string', 'number', 'boolean'].includes(typeof value)) throw new PulseDeskServiceDeskError('Saved-view filter is not supported', 'PULSEDESK_SAVED_VIEW_FILTER_INVALID', `filters.${key}`);
  }
  const sort = body.sort ?? { field: 'updatedAt', direction: 'desc' };
  if (!sort || typeof sort !== 'object' || Array.isArray(sort)) throw new PulseDeskServiceDeskError('sort must be an object', 'PULSEDESK_FIELD_INVALID', 'sort');
  const sortRecord = sort as Record<string, unknown>;
  if (!SAVED_VIEW_SORTS.has(String(sortRecord.field)) || !['asc', 'desc'].includes(String(sortRecord.direction))) throw new PulseDeskServiceDeskError('Saved-view sort is not supported', 'PULSEDESK_SAVED_VIEW_SORT_INVALID', 'sort');
  return {
    name: pulseDeskText(body.name, 'name', 100, { required: true, singleLine: true })!,
    filters: filters as Record<string, string | boolean | number | null>,
    sort: { field: String(sortRecord.field), direction: String(sortRecord.direction) as 'asc' | 'desc' },
    shared: pulseDeskBoolean(body.shared, 'shared', false),
  };
}

async function listSavedViews(request: FastifyRequest) {
  return { savedViews: await db.select().from(pulsedeskSavedViews).where(and(eq(pulsedeskSavedViews.tenantId, tenant(request)), or(eq(pulsedeskSavedViews.userId, user(request)), eq(pulsedeskSavedViews.shared, true)))).orderBy(asc(pulsedeskSavedViews.name)) };
}

async function createSavedView(request: FastifyRequest, reply: FastifyReply) {
  try {
    const input = savedViewInput(pulseDeskObject(request.body));
    if (input.shared && !capabilities(request).canManage) return reply.code(403).send({ error: 'Only PulseDesk managers can share saved views', code: 'PULSEDESK_MANAGER_REQUIRED' });
    const [row] = await db.insert(pulsedeskSavedViews).values({ tenantId: tenant(request), userId: user(request), ...input }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'saved_view', entityId: row.id, metadata: { shared: row.shared } });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listTags(request: FastifyRequest) {
  return { tags: await db.select().from(pulsedeskTags).where(eq(pulsedeskTags.tenantId, tenant(request))).orderBy(asc(pulsedeskTags.name)) };
}

async function createTag(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const color = pulseDeskText(body.color, 'color', 7, { nullable: true, singleLine: true });
    if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new PulseDeskServiceDeskError('color is invalid', 'PULSEDESK_FIELD_INVALID', 'color');
    const [row] = await db.insert(pulsedeskTags).values({ tenantId: tenant(request), name: pulseDeskText(body.name, 'name', 80, { required: true, singleLine: true })!, color, createdByUserId: user(request) }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'created', entityType: 'tag', entityId: row.id });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function assignTicketTags(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body); const { id } = request.params as { id: string };
    if (!await ticketRow(tenant(request), id)) return notFound(reply, 'ticket');
    if (!Array.isArray(body.tagIds) || body.tagIds.length > 20) throw new PulseDeskServiceDeskError('tagIds is invalid', 'PULSEDESK_FIELD_INVALID', 'tagIds');
    const tagIds = [...new Set(body.tagIds.map((value, index) => pulseDeskId(value, `tagIds.${index}`, false)!))];
    const valid = tagIds.length ? await db.select({ id: pulsedeskTags.id }).from(pulsedeskTags).where(and(eq(pulsedeskTags.tenantId, tenant(request)), inArray(pulsedeskTags.id, tagIds))) : [];
    if (valid.length !== tagIds.length) throw new PulseDeskServiceDeskError('Tag not found', 'PULSEDESK_TAG_NOT_FOUND', 'tagIds', 404);
    await db.transaction(async (tx) => {
      await tx.delete(pulsedeskTicketTags).where(and(eq(pulsedeskTicketTags.tenantId, tenant(request)), eq(pulsedeskTicketTags.ticketId, id)));
      if (tagIds.length) await tx.insert(pulsedeskTicketTags).values(tagIds.map(tagId => ({ tenantId: tenant(request), ticketId: id, tagId, createdByUserId: user(request) })));
      await audit(tx, { tenantId: tenant(request), userId: user(request), action: 'tags_updated', entityType: 'ticket', entityId: id, metadata: { tagIds } });
    });
    return { ok: true, tagIds };
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function notificationPreferences(request: FastifyRequest) {
  const [row] = await db.select().from(pulsedeskNotificationPreferences).where(and(eq(pulsedeskNotificationPreferences.tenantId, tenant(request)), eq(pulsedeskNotificationPreferences.userId, user(request)))).limit(1);
  return row ?? { tenantId: tenant(request), userId: user(request), inAppEnabled: true, emailEnabled: false, eventPreferences: {}, version: 0 };
}

async function saveNotificationPreferences(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const eventPreferences = body.eventPreferences ?? {};
    if (!eventPreferences || typeof eventPreferences !== 'object' || Array.isArray(eventPreferences) || Object.keys(eventPreferences as Record<string, unknown>).length > 20 || Object.values(eventPreferences as Record<string, unknown>).some(value => typeof value !== 'boolean')) throw new PulseDeskServiceDeskError('eventPreferences is invalid', 'PULSEDESK_FIELD_INVALID', 'eventPreferences');
    const expectedVersion = pulseDeskInteger(body.expectedVersion ?? 0, 'expectedVersion', 0, 2_147_483_647);
    const [existing] = await db.select().from(pulsedeskNotificationPreferences).where(and(eq(pulsedeskNotificationPreferences.tenantId, tenant(request)), eq(pulsedeskNotificationPreferences.userId, user(request)))).limit(1);
    if (existing && existing.version !== expectedVersion) throw new PulseDeskServiceDeskError('Notification preferences changed', 'PULSEDESK_VERSION_CONFLICT', 'expectedVersion', 409);
    const [row] = await db.insert(pulsedeskNotificationPreferences).values({ tenantId: tenant(request), userId: user(request), inAppEnabled: pulseDeskBoolean(body.inAppEnabled, 'inAppEnabled', true), emailEnabled: pulseDeskBoolean(body.emailEnabled, 'emailEnabled', false), eventPreferences: eventPreferences as Record<string, boolean> }).onConflictDoUpdate({ target: [pulsedeskNotificationPreferences.tenantId, pulsedeskNotificationPreferences.userId], set: { inAppEnabled: pulseDeskBoolean(body.inAppEnabled, 'inAppEnabled', true), emailEnabled: pulseDeskBoolean(body.emailEnabled, 'emailEnabled', false), eventPreferences: eventPreferences as Record<string, boolean>, updatedAt: new Date(), version: sql`${pulsedeskNotificationPreferences.version} + 1` } }).returning();
    await audit(db, { tenantId: tenant(request), userId: user(request), action: 'updated', entityType: 'notification_preferences', entityId: row.id, metadata: { inAppEnabled: row.inAppEnabled, emailEnabled: row.emailEnabled } });
    return row;
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

// Internal relationship history, without merging tickets or changing requester state.
const relationId=z.string().uuid(),relationVersion=z.number().int().positive().max(2147483646),relationType=z.enum(['same_incident','related_work']);
const relationPin=z.object({sourceVersion:relationVersion,peerId:relationId,peerVersion:relationVersion,commandId:relationId,confirmed:z.literal(true)}).strict();
const relationCommand=z.discriminatedUnion('action',[relationPin.extend({action:z.literal('link'),relationship:relationType}).strict(),relationPin.extend({action:z.literal('release'),linkId:relationId}).strict()]);
const relationStored=z.object({action:z.enum(['link','release']),commandId:relationId,linkId:relationId,sourceId:relationId,sourceVersion:relationVersion,peerId:relationId,peerVersion:relationVersion,relationship:relationType,recordedAt:z.string().datetime()}).strict();
const relationEvent='related_ticket_evidence';
async function exactTicketRelationship(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');const {id}=request.params as {id:string},t=tenant(request),actor=user(request),parsed=write?relationCommand.safeParse(request.body):null,q=request.query as Record<string,unknown>;
 if(!relationId.safeParse(id).success||write&&(!parsed?.success||Object.keys(q).length)||!write&&(!z.object({version:z.coerce.number().int().positive().max(2147483646)}).strict().safeParse(q).success))return reply.code(400).send({error:'Review exact current tickets.'});
 const cmd=parsed?.success?parsed.data:null,expected=cmd?.sourceVersion??Number(q.version);
 const conflict=(msg='The exact related ticket evidence changed. Reopen both tickets.')=>new PulseDeskServiceDeskError(msg,'PULSEDESK_VERSION_CONFLICT','sourceVersion',409);
 const out=await db.transaction(async tx=>{
  const members=await tx.execute<{role:string}>(sql`select m.role from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${actor} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null for share of m,u`);
  await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${actor} and mod.slug='pulsedesk' for share of a`);
  const access=await resolveTenantModuleAccess(actor,t,'pulsedesk');if(members.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!['manager','user'].includes(access.accessLevel))return null;
  const manager=['owner','admin'].includes(members.rows[0].role)||access.accessLevel==='manager';
  if(cmd){if(cmd.peerId===id)throw conflict('A ticket cannot be related to itself.');await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'pulsedesk:ticket-relation:'+t},0))`);}
  const sourceRows=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),inArray(pulsedeskRequests.id,cmd?[id,cmd.peerId]:[id]))).orderBy(asc(pulsedeskRequests.id)).for(cmd?'update':'share');
  const source=sourceRows.find(r=>r.id===id);if(!source||source.archivedAt)return null;
  const eventScope=and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,id),eq(pulsedeskRequestEvents.visibility,'internal'),eq(pulsedeskRequestEvents.eventType,'updated'),sql`${pulsedeskRequestEvents.metadata}->>'kind'=${relationEvent}`);
  const raw=await tx.select().from(pulsedeskRequestEvents).where(eventScope).limit(41).for('share');if(raw.length>40)throw conflict('Too much relationship history. Individual manager review is required.');
  const read=async(event:typeof pulsedeskRequestEvents.$inferSelect)=>{const d=relationStored.safeParse(event.metadata?.receipt);if(!d.success||d.data.sourceId===d.data.peerId||![d.data.sourceId,d.data.peerId].includes(id))throw conflict();const other=d.data.sourceId===id?d.data.peerId:d.data.sourceId;
   const mirror=await tx.select().from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,other),eq(pulsedeskRequestEvents.visibility,'internal'),eq(pulsedeskRequestEvents.eventType,'updated'),sql`${pulsedeskRequestEvents.metadata}->>'kind'=${relationEvent}`,sql`${pulsedeskRequestEvents.metadata}->'receipt'->>'commandId'=${d.data.commandId}`)).limit(2).for('share');
   const m=relationStored.safeParse(mirror[0]?.metadata?.receipt);if(mirror.length!==1||!m.success||JSON.stringify(m.data)!==JSON.stringify(d.data)||mirror[0].actorUserId!==event.actorUserId)throw conflict();return {event,d:d.data,other};};
  const records=[];for(const e of raw)records.push(await read(e));if(new Set(records.map(r=>r.d.commandId)).size!==records.length)throw conflict();
  const links=records.filter(x=>x.d.action==='link'),releases=records.filter(x=>x.d.action==='release');
  if(links.some(x=>x.d.linkId!==x.d.commandId)||releases.some(x=>!links.some(y=>y.d.linkId===x.d.linkId&&y.other===x.other&&y.d.relationship===x.d.relationship&&y.d.recordedAt<=x.d.recordedAt))||new Set(releases.map(x=>x.d.linkId)).size!==releases.length)throw conflict();
  const active=links.filter(x=>!releases.some(y=>y.d.linkId===x.d.linkId));if(new Set(active.map(x=>x.other)).size!==active.length)throw conflict();
  if(cmd){const prior=records.find(x=>x.d.commandId===cmd.commandId);if(prior){if(prior.event.actorUserId!==actor||prior.d.sourceId!==id||prior.d.peerId!==cmd.peerId||prior.d.sourceVersion!==cmd.sourceVersion||prior.d.peerVersion!==cmd.peerVersion||prior.d.action!==cmd.action||cmd.action==='link'&&prior.d.relationship!==cmd.relationship||cmd.action==='release'&&prior.d.linkId!==cmd.linkId)throw conflict();}
   else{const duplicate=await tx.select({id:pulsedeskRequestEvents.id}).from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.visibility,'internal'),sql`${pulsedeskRequestEvents.metadata}->>'kind'=${relationEvent}`,sql`${pulsedeskRequestEvents.metadata}->'receipt'->>'commandId'=${cmd.commandId}`)).limit(1);if(duplicate.length)throw conflict();
    const peer=sourceRows.find(r=>r.id===cmd.peerId);if(!peer||peer.archivedAt||source.version!==expected||peer.version!==cmd.peerVersion||raw.length>=40)throw conflict();
    const peerHistory=await tx.select({id:pulsedeskRequestEvents.id,metadata:pulsedeskRequestEvents.metadata}).from(pulsedeskRequestEvents).where(and(eq(pulsedeskRequestEvents.tenantId,t),eq(pulsedeskRequestEvents.requestId,peer.id),eq(pulsedeskRequestEvents.visibility,'internal'),eq(pulsedeskRequestEvents.eventType,'updated'),sql`${pulsedeskRequestEvents.metadata}->>'kind'=${relationEvent}`)).limit(41);
    const peerFacts=peerHistory.map(e=>relationStored.safeParse(e.metadata?.receipt));if(peerFacts.some(x=>!x.success))throw conflict();const peerActive=peerFacts.filter(x=>x.success&&x.data.action==='link').length-peerFacts.filter(x=>x.success&&x.data.action==='release').length;if(peerActive<0)throw conflict();
    const previous=active.find(r=>r.other===peer.id);if(cmd.action==='link'&&(raw.length+active.length+2>40||peerHistory.length+peerActive+2>40||previous||['resolved','closed'].includes(source.status)||['resolved','closed'].includes(peer.status))||cmd.action==='release'&&(peerHistory.length>=40||!previous||previous.d.linkId!==cmd.linkId||previous.event.actorUserId!==actor&&!manager))throw conflict();
    const d=relationStored.parse({action:cmd.action,commandId:cmd.commandId,linkId:cmd.action==='link'?cmd.commandId:cmd.linkId,sourceId:id,sourceVersion:source.version,peerId:peer.id,peerVersion:peer.version,relationship:cmd.action==='link'?cmd.relationship:previous!.d.relationship,recordedAt:new Date().toISOString()});
    const events=await tx.insert(pulsedeskRequestEvents).values([source,peer].map(ticket=>({tenantId:t,requestId:ticket.id,actorUserId:actor,eventType:'updated' as const,visibility:'internal' as const,metadata:{kind:relationEvent,receipt:d}}))).returning();const event=events.find(e=>e.requestId===id)!;const row={event,d,other:peer.id};records.push(row);if(cmd.action==='link')links.push(row);else releases.push(row);
    await audit(tx,{tenantId:t,userId:actor,action:cmd.action==='link'?'related_ticket_linked':'related_ticket_released',entityType:'ticket',entityId:id,metadata:{commandId:cmd.commandId,linkId:d.linkId}});
   }
  }else if(source.version!==expected)throw conflict();
  const views=[];for(const link of links){const [peer]=await tx.select({id:pulsedeskRequests.id,number:pulsedeskRequests.number,status:pulsedeskRequests.status,version:pulsedeskRequests.version,archivedAt:pulsedeskRequests.archivedAt}).from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,link.other))).limit(1);if(!peer)throw conflict();const release=releases.find(r=>r.d.linkId===link.d.linkId);views.push({linkId:link.d.linkId,peerId:peer.id,peerHumanId:pulseDeskHumanId(peer.number),peerVersion:peer.version,peerStatus:peer.status,peerArchived:!!peer.archivedAt,relationship:link.d.relationship,recordedAt:link.d.recordedAt,releasedAt:release?.d.recordedAt??null,canRelease:!release&&!peer.archivedAt&&(link.event.actorUserId===actor||manager),linkCommandId:link.event.actorUserId===actor?link.d.commandId:null,releaseCommandId:release?.event.actorUserId===actor?release.d.commandId:null});}
  return {tenantId:t,ticketId:id,currentVersion:source.version,links:views};
 });return out?reply.send(out):notFound(reply,'ticket');
}

const bulkRouteId=z.string().uuid(),bulkRouteVersion=z.number().int().positive().max(2147483646);
const bulkRouteFields=z.object({assignedToUserId:bulkRouteId.nullable(),queueId:bulkRouteId.nullable(),teamId:bulkRouteId.nullable()}).strict();
const bulkRoutePin=z.object({id:bulkRouteId,expectedVersion:bulkRouteVersion}).strict();
const bulkRouteCommand=bulkRouteFields.extend({commandId:bulkRouteId,tickets:z.array(bulkRoutePin).min(2).max(20),confirmed:z.literal(true)}).strict().refine(c=>new Set(c.tickets.map(p=>p.id)).size===c.tickets.length);
const bulkRouteReceipt=bulkRouteFields.extend({commandId:bulkRouteId,tickets:z.array(bulkRoutePin.extend({savedVersion:bulkRouteVersion,assignmentId:bulkRouteId})).min(2).max(20),recordedAt:z.string().datetime()}).strict();
const bulkRouteAction='exact_bulk_assignment';
async function exactBulkAssignment(request:FastifyRequest,reply:FastifyReply,write=false){
 reply.header('Cache-Control','private, no-store');
 const t=tenant(request),actor=user(request),parsed=write?bulkRouteCommand.safeParse(request.body):null,q=request.query as Record<string,unknown>;
 if(write&&(!parsed?.success||Object.keys(q).length)||!write&&(Object.keys(q).length!==1||!bulkRouteId.safeParse(q.commandId).success))return reply.code(400).send({error:'Choose exact current tickets and destination.'});
 const cmd=parsed?.success?parsed.data:null,key=cmd?.commandId??String(q.commandId);
 const conflict=(message='A selected ticket or destination changed. No batch changes were applied.')=>new PulseDeskServiceDeskError(message,'PULSEDESK_VERSION_CONFLICT','tickets',409);
 const result=await db.transaction(async tx=>{
  const [member]=await tx.execute<{role:string}>(sql`select m.role from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${actor} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null for share of m,u`).then(r=>r.rows);
  await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${actor} and mod.slug='pulsedesk' for share of a`);
  const access=await resolveTenantModuleAccess(actor,t,'pulsedesk');if(!member||!access.hasAccess||access.viaPlatformRole||!['manager','user'].includes(access.accessLevel)||member.role==='member'&&access.accessLevel!=='manager')return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'pulsedesk:bulk-route:'+t+':'+key},0))`);
  const prior=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.action,bulkRouteAction),eq(activityFeed.entityType,'pulsedesk_bulk_assignment'),eq(activityFeed.entityId,key))).limit(2);
  if(prior.length){const r=bulkRouteReceipt.safeParse(prior[0].metadata);if(prior.length!==1||!r.success||r.data.commandId!==key||r.data.tickets.some(p=>p.savedVersion!==p.expectedVersion+1))throw conflict('Batch receipt could not be verified.');if(prior[0].userId!==actor){if(cmd)throw conflict();return null;}
   if(cmd&&(r.data.assignedToUserId!==cmd.assignedToUserId||r.data.queueId!==cmd.queueId||r.data.teamId!==cmd.teamId||JSON.stringify(r.data.tickets.map(({id,expectedVersion})=>({id,expectedVersion})).sort((a,b)=>a.id.localeCompare(b.id)))!==JSON.stringify([...cmd.tickets].sort((a,b)=>a.id.localeCompare(b.id)))))throw conflict();
   return {tenantId:t,receipt:r.data,replayed:true};
  }
  if(!cmd)return null;
  if(!cmd.assignedToUserId&&!cmd.queueId&&!cmd.teamId)throw conflict('Choose an operator, queue or team; empty batch routing is not supported.');
  if(cmd.assignedToUserId){const m=await tx.execute<{role:string}>(sql`select m.role from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${cmd.assignedToUserId} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null for share of m,u`);await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${cmd.assignedToUserId} and mod.slug='pulsedesk' for share of a`);const a=await resolveTenantModuleAccess(cmd.assignedToUserId,t,'pulsedesk');if(m.rows.length!==1||!a.hasAccess||a.viaPlatformRole||!['manager','user'].includes(a.accessLevel))throw conflict('Eligible current operator unavailable.');}
  if(cmd.queueId){const [q]=await tx.select().from(pulsedeskQueues).where(and(eq(pulsedeskQueues.tenantId,t),eq(pulsedeskQueues.id,cmd.queueId),eq(pulsedeskQueues.active,true),isNull(pulsedeskQueues.archivedAt))).limit(1).for('share');if(!q)throw conflict('Current queue unavailable.');}
  if(cmd.teamId){const [team]=await tx.select().from(pulsedeskTeams).where(and(eq(pulsedeskTeams.tenantId,t),eq(pulsedeskTeams.id,cmd.teamId),eq(pulsedeskTeams.active,true),isNull(pulsedeskTeams.archivedAt))).limit(1).for('share');if(!team||team.queueId&&team.queueId!==cmd.queueId)throw conflict('Current team and linked queue must match.');}
  const pins=[...cmd.tickets].sort((a,b)=>a.id.localeCompare(b.id)),rows=await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId,t),inArray(pulsedeskRequests.id,pins.map(p=>p.id)),isNull(pulsedeskRequests.archivedAt))).orderBy(asc(pulsedeskRequests.id)).for('update');
  if(rows.length!==pins.length||rows.some(r=>!pins.some(p=>p.id===r.id&&p.expectedVersion===r.version)||['resolved','closed'].includes(r.status)||r.assignedToUserId===cmd.assignedToUserId&&r.queueId===cmd.queueId&&r.teamId===cmd.teamId))throw conflict('Every selected ticket must be open, current and actually change destination.');
  const now=new Date(),receipts=[];for(const before of rows){
   const [saved]=await tx.update(pulsedeskRequests).set({assignedToUserId:cmd.assignedToUserId,queueId:cmd.queueId,teamId:cmd.teamId,status:before.status==='new'?'assigned':before.status,version:before.version+1,updatedAt:now,updatedByUserId:actor}).where(and(eq(pulsedeskRequests.tenantId,t),eq(pulsedeskRequests.id,before.id),eq(pulsedeskRequests.version,before.version))).returning();if(!saved)throw conflict();
   await tx.update(pulsedeskTicketAssignments).set({endedAt:now}).where(and(eq(pulsedeskTicketAssignments.tenantId,t),eq(pulsedeskTicketAssignments.ticketId,before.id),isNull(pulsedeskTicketAssignments.endedAt)));
   const [assignment]=await tx.insert(pulsedeskTicketAssignments).values({tenantId:t,ticketId:before.id,assignedToUserId:cmd.assignedToUserId,queueId:cmd.queueId,teamId:cmd.teamId,assignedByUserId:actor}).returning();
   await tx.insert(pulsedeskRequestEvents).values({tenantId:t,requestId:before.id,actorUserId:actor,eventType:'assignment_changed',visibility:'requester',fromStatus:before.status,toStatus:saved.status,metadata:{assignmentId:assignment.id,assignedToUserId:cmd.assignedToUserId,queueId:cmd.queueId,teamId:cmd.teamId,bulk:true}});
   await audit(tx,{tenantId:t,userId:actor,action:'bulk_assign',entityType:'ticket',entityId:before.id,metadata:{assignmentId:assignment.id,commandId:key,expectedVersion:before.version,savedVersion:saved.version}});
   receipts.push({id:before.id,expectedVersion:before.version,savedVersion:saved.version,assignmentId:assignment.id});
  }
  const receipt=bulkRouteReceipt.parse({commandId:key,assignedToUserId:cmd.assignedToUserId,queueId:cmd.queueId,teamId:cmd.teamId,tickets:receipts,recordedAt:now.toISOString()});await audit(tx,{tenantId:t,userId:actor,action:bulkRouteAction,entityType:'bulk_assignment',entityId:key,metadata:receipt});return {tenantId:t,receipt,replayed:false};
 });
 return result?reply.code(result.replayed?200:201).send(result):notFound(reply,'exact assignment batch');
}

async function bulkTickets(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const action = pulseDeskEnum(body.action, 'action', PULSEDESK_SAFE_BULK_ACTIONS);
    if (!Array.isArray(body.tickets) || body.tickets.length < 1 || body.tickets.length > 50) throw new PulseDeskServiceDeskError('tickets must contain 1 to 50 rows', 'PULSEDESK_BULK_INVALID', 'tickets');
    const tickets = body.tickets.map((entry, index) => {
      const row = pulseDeskObject(entry);
      return { id: pulseDeskId(row.id, `tickets.${index}.id`, false)!, expectedVersion: pulseDeskInteger(row.expectedVersion, `tickets.${index}.expectedVersion`, 1, 2_147_483_647) };
    });
    if (new Set(tickets.map(row => row.id)).size !== tickets.length) throw new PulseDeskServiceDeskError('Duplicate ticket IDs are not allowed', 'PULSEDESK_BULK_INVALID', 'tickets');
    const assignedToUserId = action === 'assign' ? pulseDeskId(body.assignedToUserId, 'assignedToUserId') : null;
    const queueId = action === 'assign' ? pulseDeskId(body.queueId, 'queueId') : null;
    const teamId = action === 'assign' ? pulseDeskId(body.teamId, 'teamId') : null;
    if (action === 'assign') await Promise.all([assertAssignee(tenant(request), assignedToUserId), assertOperationalReferences({ tenantId: tenant(request), queueId, teamId })]);
    const toStatus = action === 'status' ? pulseDeskEnum(body.toStatus, 'toStatus', PULSEDESK_TICKET_STATUSES) : null;
    const now = new Date();
    const results = await db.transaction(async (tx) => {
      const output = [];
      for (const item of tickets) {
        const [before] = await tx.select().from(pulsedeskRequests).where(and(eq(pulsedeskRequests.tenantId, tenant(request)), eq(pulsedeskRequests.id, item.id), isNull(pulsedeskRequests.archivedAt))).limit(1);
        if (!before) throw new PulseDeskServiceDeskError('Ticket not found', 'PULSEDESK_TICKET_NOT_FOUND', 'tickets', 404);
        if (toStatus) assertPulseDeskTicketTransition(before.status, toStatus);
        const [updated] = await tx.update(pulsedeskRequests).set({
          ...(action === 'assign' ? { assignedToUserId, queueId, teamId, status: before.status === 'new' ? 'assigned' as const : before.status } : {}),
          ...(toStatus ? { status: toStatus, ...(toStatus === 'resolved' ? { resolvedAt: now } : {}), ...(toStatus === 'closed' ? { closedAt: now } : {}) } : {}),
          ...(action === 'archive' ? { archivedAt: now } : {}),
          updatedByUserId: user(request), updatedAt: now, version: sql`${pulsedeskRequests.version} + 1`,
        }).where(and(eq(pulsedeskRequests.tenantId, tenant(request)), eq(pulsedeskRequests.id, item.id), eq(pulsedeskRequests.version, item.expectedVersion), isNull(pulsedeskRequests.archivedAt))).returning();
        if (!updated) throw new PulseDeskServiceDeskError('A ticket changed; no bulk changes were applied', 'PULSEDESK_VERSION_CONFLICT', 'tickets', 409);
        if(action==='assign'){
          await tx.update(pulsedeskTicketAssignments).set({endedAt:now}).where(and(eq(pulsedeskTicketAssignments.tenantId,tenant(request)),eq(pulsedeskTicketAssignments.ticketId,item.id),isNull(pulsedeskTicketAssignments.endedAt)));
          await tx.insert(pulsedeskTicketAssignments).values({tenantId:tenant(request),ticketId:item.id,assignedToUserId,queueId,teamId,assignedByUserId:user(request)});
        }
        await tx.insert(pulsedeskRequestEvents).values({ tenantId: tenant(request), requestId: item.id, actorUserId: user(request), eventType: action === 'archive' ? 'archived' : action === 'assign' ? 'assignment_changed' : 'status_changed', visibility: 'requester', fromStatus: before.status, toStatus: updated.status, metadata: { bulk: true, action } });
        await audit(tx, { tenantId: tenant(request), userId: user(request), action: `bulk_${action}`, entityType: 'ticket', entityId: item.id, metadata: { fromStatus: before.status, toStatus: updated.status } });
        output.push(ticketView(updated));
      }
      return output;
    });
    return { tickets: results, count: results.length };
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listClients(request: FastifyRequest, reply: FastifyReply) {
  try {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const type = query.type ? pulseDeskEnum(query.type, 'type', ['customer', 'client', 'vendor', 'partner', 'facility', 'other'] as const) : undefined;
    return listOrganizations(directoryActor(request), { page: directoryPage(query), search: query.search ? pulseDeskText(query.search, 'search', 200, { required: true, singleLine: true })! : undefined, type });
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listFacilities(request: FastifyRequest, reply: FastifyReply) {
  try {
    const query = (request.query ?? {}) as Record<string, unknown>;
    return listSites(directoryActor(request), {
      page: directoryPage(query),
      search: query.search ? pulseDeskText(query.search, 'search', 200, { required: true, singleLine: true })! : undefined,
      organizationId: query.organizationId ? pulseDeskId(query.organizationId, 'organizationId', false)! : undefined,
    });
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createFacility(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const row = await createSite(directoryActor(request), {
      organizationId: pulseDeskId(body.organizationId ?? body.clientId, 'organizationId', false)!,
      name: pulseDeskText(body.name, 'name', 200, { required: true, singleLine: true, min: 2 })!,
      type: pulseDeskEnum(body.type, 'type', ['headquarters', 'office', 'facility', 'service', 'remote', 'other'] as const, 'facility'),
      status: 'active',
      timezone: pulseDeskText(body.timezone, 'timezone', 80, { nullable: true, singleLine: true }),
      notes: null,
    });
    return reply.code(201).send(row);
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createClient(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    if (body.phiRestricted === false) throw new PulseDeskServiceDeskError('PulseDesk service-client profiles must remain PHI restricted', 'PULSEDESK_PHI_RESTRICTION_REQUIRED', 'phiRestricted');
    const organization = await createOrganization(directoryActor(request), { name: pulseDeskText(body.name, 'name', 200, { required: true, singleLine: true, min: 2 })!, type: pulseDeskEnum(body.type, 'type', ['client', 'facility'] as const, 'client'), status: 'active', website: null, notes: null });
    const profile = await upsertModuleProfile(directoryActor(request), organization.id, { facilityCategory: pulseDeskText(body.facilityCategory, 'facilityCategory', 100, { nullable: true, singleLine: true }), phiRestricted: true, notes: null });
    return reply.code(201).send({ ...organization, profile });
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function listClientContacts(request: FastifyRequest, reply: FastifyReply) {
  try {
    const query = (request.query ?? {}) as Record<string, unknown>;
    return listContacts(directoryActor(request), { page: directoryPage(query), search: query.search ? pulseDeskText(query.search, 'search', 200, { required: true, singleLine: true })! : undefined });
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

async function createClientContact(request: FastifyRequest, reply: FastifyReply) {
  try {
    const body = pulseDeskObject(request.body);
    const organizationId = pulseDeskId(body.organizationId ?? body.clientId, 'organizationId');
    const siteId = pulseDeskId(body.siteId, 'siteId');
    if (siteId && !organizationId) throw new PulseDeskServiceDeskError('A facility contact requires its service client', 'PULSEDESK_ORGANIZATION_REQUIRED', 'organizationId');
    await assertDirectoryReferences({ tenantId: tenant(request), organizationId, siteId });
    const firstName = pulseDeskText(body.firstName ?? body.name, 'firstName', 100, { required: true, singleLine: true })!;
    const contact = await createContact(directoryActor(request), { firstName, lastName: pulseDeskText(body.lastName, 'lastName', 100, { nullable: true, singleLine: true }) ?? '', email: pulseDeskText(body.email, 'email', 320, { nullable: true, singleLine: true }), phone: pulseDeskText(body.phone, 'phone', 40, { nullable: true, singleLine: true }), title: pulseDeskText(body.title, 'title', 160, { nullable: true, singleLine: true }), status: 'active' });
    const organizationAssociation = organizationId ? await associateOrganizationContact(directoryActor(request), organizationId, { contactId: contact.id, role: pulseDeskText(body.role, 'role', 100, { nullable: true, singleLine: true }), isPrimary: pulseDeskBoolean(body.isPrimary, 'isPrimary', false) }) : null;
    const siteAssociation = siteId ? await associateSiteContact(directoryActor(request), siteId, { contactId: contact.id, role: pulseDeskText(body.role, 'role', 100, { nullable: true, singleLine: true }), isPrimary: pulseDeskBoolean(body.isPrimary, 'isPrimary', false) }) : null;
    return reply.code(201).send({ ...contact, organizationAssociation, siteAssociation });
  } catch (error) { if (handleError(reply, error)) return; throw error; }
}

export async function registerPulseDeskServiceDeskRoutes(app: FastifyInstance) {
  app.get('/v1/modules/pulsedesk/dashboard', { preHandler: readGuards }, dashboard);
  app.get('/v1/modules/pulsedesk/tickets', { preHandler: readGuards }, listTickets);
  app.post('/v1/modules/pulsedesk/tickets', { preHandler: writeGuards }, createTicket);
  app.get('/v1/modules/pulsedesk/tickets/creation/:commandId',{preHandler:writeGuards},readCreateReceipt);
  app.patch('/v1/modules/pulsedesk/tickets/:id', { preHandler: internalGuards }, updateTicket);
  app.post('/v1/modules/pulsedesk/tickets/bulk', { preHandler: managerGuards }, bulkTickets);
  app.get('/v1/modules/pulsedesk/tickets/bulk-assignment', {preHandler:managerGuards}, async(req,reply)=>{try{return await exactBulkAssignment(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/bulk-assignment', {preHandler:managerGuards,bodyLimit:8192}, async(req,reply)=>{try{return await exactBulkAssignment(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/tickets/:id', { preHandler: readGuards }, ticketDetail);
  app.post('/v1/modules/pulsedesk/tickets/:id/replies', { preHandler: writeGuards }, (request, reply) => addMessage(request, reply, 'requester'));
  app.post('/v1/modules/pulsedesk/tickets/:id/internal-notes', { preHandler: internalGuards }, (request, reply) => addMessage(request, reply, 'internal'));
  app.get('/v1/modules/pulsedesk/tickets/:id/internal-notes/by-key',{preHandler:internalGuards},readOwnInternalHandoff);
  app.get('/v1/modules/pulsedesk/tickets/:id/handoff-acknowledgement',{preHandler:internalGuards},async(req,reply)=>{try{return await exactHandoffAcknowledgement(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/handoff-acknowledgement',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await exactHandoffAcknowledgement(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/notes', { preHandler: writeGuards }, addMessage);
  app.get('/v1/modules/pulsedesk/tickets/:id/time-entries/by-key',{preHandler:internalGuards},readOwnTimeEntry);
  app.post('/v1/modules/pulsedesk/tickets/:id/time-entries', { preHandler: internalGuards }, addTimeEntry);
  app.get('/v1/modules/pulsedesk/call-intakes/pending', { preHandler: internalGuards }, listPendingCallIntakes);
  app.get('/v1/modules/pulsedesk/tickets/:id/call-intake-review', { preHandler: internalGuards }, readCallIntakeReview);
  app.post('/v1/modules/pulsedesk/tickets/:id/call-intake-review', { preHandler: internalGuards }, reviewCallIntake);
  app.post('/v1/modules/pulsedesk/tickets/:id/assignments', { preHandler: managerGuards }, assignTicket);
  app.get('/v1/modules/pulsedesk/tickets/:id/relationships',{preHandler:internalGuards},async(req,reply)=>{try{return await exactTicketRelationship(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/relationships',{preHandler:internalGuards,bodyLimit:2048},async(req,reply)=>{try{return await exactTicketRelationship(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/tickets/:id/escalation-clearance',{preHandler:managerGuards},async(req,reply)=>{try{return await managerEscalationClearance(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/escalation-clearance',{preHandler:managerGuards,bodyLimit:1024},async(req,reply)=>{try{return await managerEscalationClearance(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/tickets/:id/assigned-decision',{preHandler:internalGuards},async(req,reply)=>{try{return await assignedOperatorDecision(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/assigned-decision',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await assignedOperatorDecision(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/tickets/:id/resolution-review',{preHandler:internalGuards},async(req,reply)=>{try{return await reviewTicketResolution(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/resolution-review',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await reviewTicketResolution(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/tickets/:id/transitions', { preHandler: internalGuards }, transitionTicket);
  app.post('/v1/modules/pulsedesk/tickets/:id/actions/:action', { preHandler: internalGuards }, transitionTicket);
  app.post('/v1/modules/pulsedesk/tickets/:id/sla/evaluate', { preHandler: internalGuards }, evaluateSla);
  app.post('/v1/modules/pulsedesk/tickets/:id/vendor-engagements', { preHandler: internalGuards }, addVendorEngagement);
  app.get('/v1/modules/pulsedesk/tickets/:id/vendor-engagements/:engagementId', {preHandler:internalGuards}, readVendorFollowThrough);
  app.patch('/v1/modules/pulsedesk/tickets/:id/vendor-engagements/:engagementId', { preHandler: internalGuards }, updateVendorEngagement);
  app.get('/v1/modules/pulsedesk/tickets/:id/attachments', { preHandler: readGuards }, (request, reply) => ticketAttachments(request, reply, 'list'));
  app.post('/v1/modules/pulsedesk/tickets/:id/attachments', { preHandler: writeGuards }, (request, reply) => ticketAttachments(request, reply, 'create'));
  app.get('/v1/modules/pulsedesk/tickets/:id/attachments/:attachmentId/content', { preHandler: readGuards }, (request, reply) => ticketAttachments(request, reply, 'content'));
  app.delete('/v1/modules/pulsedesk/tickets/:id/attachments/:attachmentId', { preHandler: writeGuards }, (request, reply) => ticketAttachments(request, reply, 'delete'));
  app.post('/v1/modules/pulsedesk/tickets/:id/tags', { preHandler: internalGuards }, assignTicketTags);

  app.get('/v1/modules/pulsedesk/assets', { preHandler: readGuards }, listAssets);
  app.post('/v1/modules/pulsedesk/assets', { preHandler: internalGuards }, createAsset);
  app.patch('/v1/modules/pulsedesk/assets/:id', { preHandler: internalGuards }, updateAsset);
  app.get('/v1/modules/pulsedesk/configuration', { preHandler: readGuards }, listConfiguration);
  app.post('/v1/modules/pulsedesk/queues', { preHandler: managerGuards }, createQueue);
  app.patch('/v1/modules/pulsedesk/queues/:id', { preHandler: managerGuards }, updateQueue);
  app.post('/v1/modules/pulsedesk/teams', { preHandler: managerGuards }, createTeam);
  app.patch('/v1/modules/pulsedesk/teams/:id', { preHandler: managerGuards }, updateTeam);
  app.post('/v1/modules/pulsedesk/teams/:id/members', { preHandler: managerGuards }, addTeamMember);
  app.post('/v1/modules/pulsedesk/sla-policies', { preHandler: managerGuards }, createSlaPolicy);
  app.patch('/v1/modules/pulsedesk/sla-policies/:id', { preHandler: managerGuards }, updateSlaPolicy);
  app.post('/v1/modules/pulsedesk/ticket-options', { preHandler: managerGuards }, createTicketOption);
  app.patch('/v1/modules/pulsedesk/ticket-options/:id', { preHandler: managerGuards }, updateTicketOption);

  app.get('/v1/modules/pulsedesk/supply-requests', { preHandler: readGuards }, listSupplyRequests);
  app.post('/v1/modules/pulsedesk/supply-requests', { preHandler: writeGuards }, createSupplyRequest);
  app.patch('/v1/modules/pulsedesk/supply-requests/:id', { preHandler: internalGuards }, updateSupplyRequest);
  app.get('/v1/modules/pulsedesk/supply-requests/:id/delivery',{preHandler:internalGuards},async(req,reply)=>{try{return await exactSupplyDelivery(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/supply-requests/:id/delivery',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await exactSupplyDelivery(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/supply-requests/:id/cancellation',{preHandler:internalGuards},async(req,reply)=>{try{return await exactSupplyCancellation(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/supply-requests/:id/cancellation',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await exactSupplyCancellation(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.get('/v1/modules/pulsedesk/facility-requests', { preHandler: readGuards }, listFacilityRequests);
  app.post('/v1/modules/pulsedesk/facility-requests', { preHandler: writeGuards }, createFacilityRequest);
  app.get('/v1/modules/pulsedesk/tickets/:id/facility-intake',{preHandler:internalGuards},(request,reply)=>exactFacilityIntake(request,reply));
  app.post('/v1/modules/pulsedesk/tickets/:id/facility-intake',{preHandler:internalGuards},(request,reply)=>exactFacilityIntake(request,reply,true));
  app.get('/v1/modules/pulsedesk/facility-requests/:id/work',{preHandler:internalGuards},async(req,reply)=>{try{return await exactFacilityWork(req,reply);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.post('/v1/modules/pulsedesk/facility-requests/:id/work',{preHandler:internalGuards,bodyLimit:1024},async(req,reply)=>{try{return await exactFacilityWork(req,reply,true);}catch(e){if(handleError(reply,e))return;throw e;}});
  app.patch('/v1/modules/pulsedesk/facility-requests/:id', { preHandler: internalGuards }, updateFacilityRequest);

  app.get('/v1/modules/pulsedesk/knowledge', { preHandler: readGuards }, listKnowledge);
  app.post('/v1/modules/pulsedesk/knowledge', { preHandler: managerGuards }, createKnowledge);
  app.patch('/v1/modules/pulsedesk/knowledge/:id', { preHandler: managerGuards }, updateKnowledge);
  app.get('/v1/modules/pulsedesk/tags', { preHandler: readGuards }, listTags);
  app.post('/v1/modules/pulsedesk/tags', { preHandler: internalGuards }, createTag);
  app.get('/v1/modules/pulsedesk/saved-views', { preHandler: readGuards }, listSavedViews);
  app.post('/v1/modules/pulsedesk/saved-views', { preHandler: readGuards }, createSavedView);
  app.get('/v1/modules/pulsedesk/notification-preferences', { preHandler: readGuards }, notificationPreferences);
  app.put('/v1/modules/pulsedesk/notification-preferences', { preHandler: readGuards }, saveNotificationPreferences);

  // Compatibility routes expose the shared Directory authority; they do not
  // create module-local client/contact records.
  app.get('/v1/modules/pulsedesk/clients', { preHandler: readGuards }, listClients);
  app.post('/v1/modules/pulsedesk/clients', { preHandler: writeGuards }, createClient);
  app.get('/v1/modules/pulsedesk/facilities', { preHandler: readGuards }, listFacilities);
  app.post('/v1/modules/pulsedesk/facilities', { preHandler: writeGuards }, createFacility);
  app.get('/v1/modules/pulsedesk/contacts', { preHandler: readGuards }, listClientContacts);
  app.post('/v1/modules/pulsedesk/contacts', { preHandler: writeGuards }, createClientContact);
}
