import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { purgeExpiredChurchCareContent,churchCareKeyring,churchCarePolicy,listChurchCare,readChurchCare,reviewChurchCare,withdrawChurchCare,selfCareRoster,listCareRoster,volunteerCareRoster,reviewCareRoster, churchCareConsentPreview, churchCareRecipientOptions, openChurchCareIntake, recordChurchCareConsent, selectChurchCareRecipient } from '../lib/industry/church-care-consent-store.js';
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
type Storage = Pick<Pool, 'query' | 'connect'>;
const unavailable = (reply: FastifyReply) => reply.code(404).send({ error: 'Private care record is unavailable.' });

function signedActor(request: FastifyRequest) {
  const { tenantContext, user } = request as RequestContext;
  if (!tenantContext || tenantContext.status !== 'active' ||
    tenantContext.viaPlatformRole || !tenantContext.membershipRole || tenantContext.membershipRole === 'viewer' ||
    !user || user.status !== 'active' || user.deletedAt) return null;
  return { tenantId: tenantContext.tenantId, actorId: user.id, active: true, manager:tenantContext.membershipRole==='owner'||tenantContext.membershipRole==='admin' };
}

// The route is registered, but private care is unavailable unless an explicit per-tenant
// policy and dedicated encryption key exist. No default activation or production seeding.
export function registerChurchCareConsentRoutes(app: FastifyInstance, pool: Storage) {
  // Explicitly enabled only after retention policy and restore/deletion approval.
  // No live worker starts by default; the SQL itself additionally honors each tenant policy.
  let timer:ReturnType<typeof setInterval>|undefined,running=false;
  // Health is process-local, never a per-case report or proof of backup
  // erasure. Do not expose batch counts, tenant identifiers or case dates.
  let lastAttemptAt:string|null=null,lastCompletedAt:string|null=null;
  let lastOutcome:'not-run'|'succeeded'|'unavailable'='not-run';
  if(process.env.CHURCH_CARE_PURGE_WORKER_ENABLED==='true'){
    app.addHook('onReady',async()=>{timer=setInterval(()=>{
      if(running)return;running=true;lastAttemptAt=new Date().toISOString();
      void purgeExpiredChurchCareContent(pool).then(()=>{lastOutcome='succeeded';})
       .catch(()=>{lastOutcome='unavailable';app.log.warn('Private care retention worker could not complete a batch.');})
       .finally(()=>{lastCompletedAt=new Date().toISOString();running=false;});
    },60_000);timer.unref?.();});
    app.addHook('onClose',async()=>{if(timer)clearInterval(timer);});
  }
  async function context(request:FastifyRequest){
    const actor=signedActor(request),keys=churchCareKeyring();
    if(!actor||!keys)return null;
    const expected=request.headers['x-expected-care-actor'];
    if(expected!==undefined&&expected!==actor.actorId)return null;
    const policy=await churchCarePolicy(pool,actor.tenantId);
    return policy?{actor,keys,tenantId:actor.tenantId,policy}:null;
  }
  const options = {
    onRequest: async (_request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'private, no-store');
    },
    bodyLimit: 12_000,
  };
  const moduleAccess = requireTenantModuleAccess(slug);
  // Fixed paths registered before opaque case ID. These endpoints do not expose
  // care recipients or request metadata outside signed self or exact consent scope.
  app.get(entry, { ...options, preHandler:[moduleAccess] }, async(request,reply)=>{
    const current=await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId,policy}=current;
    try { const result=await listChurchCare(pool,tenantId,actor);
      return result?{...result,actorId:actor.actorId,canManageRoster:actor.manager,retentionHours:policy.retention_hours}:unavailable(reply);
    } catch {return reply.code(503).send({error:'Private requests are unavailable.'});}
  });
  // Separate read-only review: manager policy settings do not authorize any
  // requester or recipient record. All case rows use exact signed scope.
  app.get(entry+'/review', { ...options, preHandler:[moduleAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    try{
      const review=await reviewChurchCare(pool,c.tenantId,c.actor);
      if(!review)return unavailable(reply);
      return {...review,actorId:c.actor.actorId,policy:c.actor.manager?{
        retentionHours:c.policy.retention_hours,rosterHours:c.policy.roster_hours,
        expiredContentPurgeApproved:c.policy.purge_expired_content,
        purgeWorkerConfigured:process.env.CHURCH_CARE_PURGE_WORKER_ENABLED==='true',
        workerHealth:{state:!timer?'not-scheduled':running?'running':lastOutcome,
          lastAttemptAt,lastCompletedAt,scope:'process-local-no-case-data'}
      }:null};
    }catch{return reply.code(503).send({error:'Private care review could not be confirmed.'});}
  });
  app.get(entry+'/roster', { ...options, preHandler:[moduleAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    try {return {self:await selfCareRoster(pool,c.tenantId,c.actor),review:c.actor.manager?await listCareRoster(pool,c.tenantId):[]};}
    catch{return reply.code(503).send({error:'Recipient settings unavailable.'});}
  });
  app.post(entry+'/roster', { ...options, preHandler:[moduleAccess,requireTenantModuleWriteAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    const parsed=z.object({requestId:uuid,confirmed:z.literal(true)}).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Confirm your own recipient opt-in.'});
    try{const receipt=await volunteerCareRoster(pool,c.tenantId,c.actor,parsed.data.requestId);return receipt?{receipt}:unavailable(reply);}
    catch{return reply.code(503).send({error:'Opt-in not confirmed. Retry the same request.'});}
  });
  app.post(entry+'/roster/review', { ...options, preHandler:[moduleAccess,requireTenantModuleWriteAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    const parsed=z.object({rosterId:uuid,version,recipientId:uuid,action:z.enum(['approve','withdraw']),confirmed:z.literal(true)}).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Confirm exact recipient approval or withdrawal.'});
    try{const p=parsed.data;const receipt=await reviewCareRoster(pool,c.tenantId,c.actor,c.actor.manager,p.rosterId,p.version,p.recipientId,p.action);
      return receipt?{receipt}:unavailable(reply);}
    catch{return reply.code(503).send({error:'Review not confirmed. Refresh the recipient list.'});}
  });
  app.post(path+'/withdraw', { ...options, preHandler:[moduleAccess,requireTenantModuleWriteAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    const keys=z.object({caseId:uuid}).safeParse(request.params);
    const parsed=z.object({caseVersion:version,requestId:uuid,confirmed:z.literal(true)}).strict().safeParse(request.body);
    if(!keys.success||!parsed.success)return reply.code(400).send({error:'Confirm the exact private request withdrawal.'});
    try{const receipt=await withdrawChurchCare(pool,{tenantId:c.tenantId,caseId:keys.data.caseId},c.actor,parsed.data.caseVersion,parsed.data.requestId);
      return receipt?{receipt}:unavailable(reply);}
    catch{return reply.code(503).send({error:'Withdrawal not confirmed. Retry the same request.'});}
  });
  app.post(entry, { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] }, async (request, reply) => {
    const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
    if (!actor) return unavailable(reply);
    const input = z.object({ requestId: uuid, confirmed: z.literal(true),content:z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Confirm opening your own private care request.' });
    let outcome;
    try {
      outcome = await openChurchCareIntake(pool, tenantId, actor, input.data.requestId,input.data.content,current.keys);
    } catch {
      return reply.code(503).send({ error: 'Private request could not be confirmed. Retry the same request.' });
    }
    return outcome ? reply.code(outcome.created ? 201 : 200).send({ receipt: outcome.receipt }) : unavailable(reply);
  });
  app.get(path+'/review', { ...options, preHandler:[moduleAccess] },async(request,reply)=>{
    const c=await context(request).catch(()=>null);if(!c)return unavailable(reply);
    const p=z.object({caseId:uuid}).safeParse(request.params);if(!p.success)return unavailable(reply);
    try{const review=await reviewChurchCare(pool,c.tenantId,c.actor,p.data.caseId);
      return review?{record:review.records[0],actorId:c.actor.actorId}:unavailable(reply);}
    catch{return reply.code(503).send({error:'Private care review could not be confirmed.'});}
  });
  app.get(path, { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    let detail;
    try {
      detail = await readChurchCare(pool, { tenantId, caseId: keys.data.caseId }, actor,current.keys);
    } catch {
      return reply.code(503).send({ error: 'Private care access could not be confirmed. Try again.' });
    }
    return detail ? { detail,actorId:actor.actorId } : unavailable(reply);
  });
  app.get(path + '/recipients', { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    try {
      const recipients = await churchCareRecipientOptions(pool, { tenantId, caseId: keys.data.caseId }, actor);
      return recipients ? { recipients } : unavailable(reply);
    } catch {
      return reply.code(503).send({ error: 'Care recipients could not be confirmed. Try again.' });
    }
  });
  app.post(path + '/recipient', { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] }, async (request, reply) => {
    const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    const parsed = z.object({
      caseVersion: version, rosterId: uuid, expectedAssigneeId: uuid, requestId: uuid, confirmed: z.literal(true),
    }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Confirm the exact care recipient.' });
    try {
      const outcome = await selectChurchCareRecipient(pool, { tenantId, caseId: keys.data.caseId }, actor, parsed.data);
      return outcome ? reply.code(outcome.created ? 201 : 200).send({ receipt: outcome.receipt }) : unavailable(reply);
    } catch {
      return reply.code(503).send({ error: 'Recipient selection could not be confirmed. Retry the same request.' });
    }
  });
  app.get(path + '/consent', { ...options, preHandler: [moduleAccess] }, async (request, reply) => {
    const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
    const keys = z.object({ caseId: uuid }).safeParse(request.params);
    if (!actor || !keys.success) return unavailable(reply);
    let preview;
    try {
      preview = await churchCareConsentPreview(pool, { tenantId, caseId: keys.data.caseId }, actor);
    } catch {
      return reply.code(503).send({ error: 'Sharing details could not be confirmed. Try again.' });
    }
    return preview ? { preview } : unavailable(reply);
  });
  app.post(path + '/consent', { ...options, preHandler: [moduleAccess, requireTenantModuleWriteAccess] },
    async (request, reply) => {
      const current = await context(request).catch(()=>null);
    if(!current)return unavailable(reply);
    const {actor,tenantId}=current;
      const keys = z.object({ caseId: uuid }).safeParse(request.params);
      if (!actor || !keys.success) return unavailable(reply);
      const input = consentCommand.safeParse(request.body);
      if (!input.success) return reply.code(400).send({ error: 'Confirm the exact current sharing decision.' });
      let receipt;
      try {
        receipt = await recordChurchCareConsent(pool, { tenantId, caseId: keys.data.caseId }, actor, input.data);
      } catch {
        return reply.code(503).send({ error: 'Sharing decision could not be confirmed. Retry the same request.' });
      }
      return receipt ? { receipt } : unavailable(reply);
    });
}
