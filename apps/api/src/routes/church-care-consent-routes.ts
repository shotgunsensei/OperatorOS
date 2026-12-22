import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { churchCareAccess, churchCareConsentPreview, churchCareRecipientOptions, openChurchCareIntake, recordChurchCareConsent, selectChurchCareRecipient } from '../lib/industry/church-care-consent-store.js';
import { requireTenantModuleAccess, requireTenantModuleWriteAccess, type TenantContext } from '../lib/tenant-auth.js';

const slug = 'church-ops';
const entry = '/v1/modules/church-ops/industry-operations/private-care';
const path = entry + '/:caseId';
const uuid = z.string().uuid();
const version = z.number().int().positive().max(2_147_483_647);
const consentCommand = z.object({
  caseVersion: version,
  assignmentId: uuid,
  assignmentVersion: version,
  expectedAssigneeId: uuid,
  requestId: uuid,
  action: z.enum(['grant', 'revoke']),
  confirmed: z.literal(true),
}).strict();

type RequestContext = FastifyRequest & {
  tenantContext?: TenantContext;
  user?: { id: string; status: string; deletedAt?: Date | null };
};
type Pilot = { tenantId: string; pool: Pick<Pool, 'query' | 'connect'> };
const unavailable = (reply: FastifyReply) => reply.code(404).send({ error: 'Private care record is unavailable.' });

function pilotActor(request: FastifyRequest, tenantId: string) {
  const { tenantContext, user } = request as RequestContext;
  if (!tenantContext || tenantContext.tenantId !== tenantId || tenantContext.status !== 'active' ||
    tenantContext.viaPlatformRole || !tenantContext.membershipRole || tenantContext.membershipRole === 'viewer' ||
    !user || user.status !== 'active' || user.deletedAt) return null;
  return { tenantId: tenantContext.tenantId, actorId: user.id, active: true };
}

// No production registration. An isolated operator must explicitly supply
// one exact tenant and its pilot storage; there is no environment/default switch.
export function registerChurchCareConsentRoutes(app: FastifyInstance, pilot?: Pilot) {
  if (!pilot) return;
  const tenantId = uuid.parse(pilot.tenantId);
  const options = {
    onRequest: async (_request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'private, no-store');
    },
    bodyLimit: 1024,
  };
  const moduleAccess = requireTenantModuleAccess(slug);
  app.post(entry, { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] }, async (request, reply) => {
    const actor = pilotActor(request, tenantId);
    if (!actor) return unavailable(reply);
    const input = z.object({ requestId: uuid, confirmed: z.literal(true) }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Confirm opening your own private care request.' });
    let outcome;
    try {
      outcome = await openChurchCareIntake(pilot.pool, tenantId, actor, input.data.requestId);
    } catch {
      return reply.code(503).send({ error: 'Private request could not be confirmed. Retry the same request.' });
    }
    return outcome ? reply.code(outcome.created ? 201 : 200).send({ receipt: outcome.receipt }) : unavailable(reply);
  });
  app.get(path, { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const actor = pilotActor(request, tenantId);
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    let access;
    try {
      access = await churchCareAccess(pilot.pool, { tenantId, caseId: keys.data.caseId }, actor);
    } catch {
      return reply.code(503).send({ error: 'Private care access could not be confirmed. Try again.' });
    }
    return access === 'withhold' ? unavailable(reply) : { access };
  });
  app.get(path + '/recipients', { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const actor = pilotActor(request, tenantId);
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    try {
      const recipients = await churchCareRecipientOptions(pilot.pool, { tenantId, caseId: keys.data.caseId }, actor);
      return recipients ? { recipients } : unavailable(reply);
    } catch {
      return reply.code(503).send({ error: 'Care recipients could not be confirmed. Try again.' });
    }
  });
  app.post(path + '/recipient', { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] }, async (request, reply) => {
    const actor = pilotActor(request, tenantId);
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    const parsed = z.object({
      caseVersion: version, rosterId: uuid, expectedAssigneeId: uuid, requestId: uuid, confirmed: z.literal(true),
    }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Confirm the exact care recipient.' });
    try {
      const outcome = await selectChurchCareRecipient(pilot.pool, { tenantId, caseId: keys.data.caseId }, actor, parsed.data);
      return outcome ? reply.code(outcome.created ? 201 : 200).send({ receipt: outcome.receipt }) : unavailable(reply);
    } catch {
      return reply.code(503).send({ error: 'Recipient selection could not be confirmed. Retry the same request.' });
    }
  });
  app.get(path + '/consent', { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const actor = pilotActor(request, tenantId);
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    let preview;
    try {
      preview = await churchCareConsentPreview(pilot.pool, { tenantId, caseId: keys.data.caseId }, actor);
    } catch {
      return reply.code(503).send({ error: 'Sharing details could not be confirmed. Try again.' });
    }
    return preview ? { preview } : unavailable(reply);
  });
  app.post(path + '/consent', { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] },
    async (request, reply) => {
      const actor = pilotActor(request, tenantId);
      const keys = z.object({ caseId: uuid }).safeParse(request.params);
      if (!actor || !keys.success) return unavailable(reply);
      const input = consentCommand.safeParse(request.body);
      if (!input.success) return reply.code(400).send({ error: 'Confirm the exact current sharing decision.' });
      let receipt;
      try {
        receipt = await recordChurchCareConsent(pilot.pool, { tenantId, caseId: keys.data.caseId }, actor, input.data);
      } catch {
        return reply.code(503).send({ error: 'Sharing decision could not be confirmed. Retry the same request.' });
      }
      return receipt ? { receipt } : unavailable(reply);
    });
}
