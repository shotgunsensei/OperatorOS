import {enforcePetEligibilityDesk,listPetEligibilityDesk,validPetDeskDate} from '../lib/industry/pet-eligibility-desk.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchContract } from '../lib/industry/church.js';
import { constructionContract } from '../lib/industry/construction.js';
import { consignmentContract } from '../lib/industry/consignment.js';
import { foodContract } from '../lib/industry/food.js';
import { propertyContract } from '../lib/industry/property.js';
import { petContract } from '../lib/industry/pet.js';
import {enforcePetVisitSchedule} from '../lib/industry/pet-visit-schedule.js';
import { activePetWorker, enforcePetWorker } from '../lib/industry/pet-workers.js';
import { enforceFoodPetIntegrity } from '../lib/industry/food-pet-integrity.js';

type Data = Record<string, string | number | boolean | null>;
type RecordState = { status: string; data: Data };
type KindContract = {
  initial: string;
  managerOnly?: boolean;
  managerWriteOnly?: boolean;
  transitions: Record<string, readonly string[]>;
  parse(input: unknown): Data;
  parent?: { kind: string; field: string };
  validateState?(next: RecordState, current?: RecordState): void;
};
const contracts: Record<string, Record<string, KindContract>> = {
  'church-ops': churchContract, 'permit-warranty': constructionContract,
  consignment: consignmentContract, 'food-truck-ops': foodContract,
  'hoa-property-management': propertyContract, 'pet-service-manager': petContract,
};
const typePrefix = 'industry_v1:';
const pageSize = 200;
const idSchema = z.string().uuid();
const titleSchema = z.string().trim().min(2).max(160);
const dataSchema = z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,49}$/), z.union([
  z.string().max(2000), z.number().finite(), z.boolean(), z.null(),
])).refine(data => Object.keys(data).length <= 30 && JSON.stringify(data).length <= 12000);
const createSchema = z.object({ kind: z.string().min(1).max(40), title: titleSchema, status: z.string().max(40).optional(), data: dataSchema }).strict();
const patchSchema = z.object({ expectedVersion: z.number().int().positive(),
  title: titleSchema.optional(), status: z.string().max(40).optional(), data: dataSchema.optional(),
}).strict().refine(body => body.title !== undefined || body.status !== undefined || body.data !== undefined);
const querySchema = z.object({ after: idSchema.optional() }).strict();
const validId = (id: unknown): id is string => idSchema.safeParse(id).success;
const typeName = (kind: string) => typePrefix + kind;

type Item = typeof items.$inferSelect;
const represent = ({ id, tenantId, itemType, title, status, data, version, updatedAt, createdByUserId }: Item, actorId?: string) =>
  ({ id, tenantId, kind: itemType.slice(typePrefix.length), title, status, data: itemType === typeName('crew_ack') && actorId === createdByUserId ? { ...data, acknowledgedByMe: true } : data, version, updatedAt });
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
function hasManagerAccess(request: unknown) {
  const { tenantModuleAccessLevel: level, tenantContext } = request as {
    tenantModuleAccessLevel?: string; tenantContext?: { role: string };
  };
  // The central resolver already validated entitlement. Do not elevate explicit
  // viewer access; organization owners/admins can manage a write-capable module.
  return level === 'manager' || (level === 'user' &&
    (tenantContext?.role === 'owner' || tenantContext?.role === 'admin'));
}

class IndustryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const invalid = (error: string) => new IndustryError(400, 'INDUSTRY_RECORD_INVALID', error);
const notFound = () => new IndustryError(404, 'INDUSTRY_RECORD_NOT_FOUND', 'Record not found.');
const badState = (error: string) => new IndustryError(409, 'INDUSTRY_STATE_CONFLICT', error);

function respond(reply: FastifyReply, error: unknown) {
  if (error instanceof IndustryError) return reply.code(error.status).send({ code: error.code, error: error.message });
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ code: 'INDUSTRY_RECORD_INVALID', error: 'Check the required fields and their format.' });
  }
  throw error;
}

function parseRecordData(contract: KindContract, input: unknown): Data {
  try { return dataSchema.parse(contract.parse(input)); }
  catch (error) {
    if (error instanceof z.ZodError || (error instanceof Error && /^[A-Z_]+$/.test(error.message))) {
      throw invalid('Check the required fields and their format.');
    }
    throw error;
  }
}

function scope(tenantId: string, slug: string) {
  return [eq(items.tenantId, tenantId), eq(items.moduleSlug, slug), isNull(items.deletedAt)];
}

async function enforce(
  tx: Transaction, tenantId: string, slug: string, kind: string, contract: KindContract,
  next: RecordState, actorId: string, current?: Item, manager = false,
) {
  if (contract.parent) {
    const link = next.data[contract.parent.field];
    if (!validId(link)) throw invalid('Choose a related record.');
    if (current && current.data[contract.parent.field] !== link) {
      throw badState('A saved record cannot be moved to another parent.');
    }
    const [parent] = await tx.select().from(items).where(and(
      ...scope(tenantId, slug), eq(items.id, link), eq(items.itemType, typeName(contract.parent.kind)),
    )).limit(1);
    if (!parent) throw notFound();
    if (slug === 'church-ops' && ['coverage', 'service_cue'].includes(kind) && parent.status !== 'planned') {
      throw badState('Service assignments and cue items are editable only while planned.');
    }
    if (slug === 'food-truck-ops' && kind === 'prep_item' && !['planned', 'prepping'].includes(parent.status)) {
      throw badState('Prep is editable only while the event is planned or preparing.');
    }
  }
  if (slug === 'food-truck-ops' && kind === 'service_event' && current && ['serving', 'closed'].includes(next.status)) {
    const prep = await tx.select({ status: items.status }).from(items).where(and(
      ...scope(tenantId, slug), eq(items.itemType, typeName('prep_item')),
      sql`${items.data} ->> 'eventId' = ${current.id}`,
    ));
    if (prep.length === 0 || prep.some(row => row.status !== 'ready')) {
      throw badState('Add prep items and mark every item ready before moving the event forward.');
    }
  }
  if(slug==='pet-service-manager'&&kind==='eligibility_desk_receipt')
    await enforcePetEligibilityDesk(tx,tenantId,actorId,next.data,current,badState,notFound);
  if(slug==='pet-service-manager'&&kind==='service_booking')
    await enforcePetVisitSchedule({tx,tenantId,next,current,badState});
  if (slug === 'church-ops' && kind === 'coverage') {
    const name = String(next.data.assignment ?? '');
    const volunteerId = next.data.volunteerId || null;
    const assignmentChanged = name !== String(current?.data.assignment ?? '') ||
      volunteerId !== (current?.data.volunteerId || null);
    if (assignmentChanged && name) {
      if (!validId(volunteerId)) throw invalid('Choose an active volunteer from the roster.');
      const [volunteer] = await tx.select({ title: items.title }).from(items).where(and(
        ...scope(tenantId, slug), eq(items.id, volunteerId), eq(items.itemType, typeName('volunteer')),
        eq(items.status, 'active'),
      )).limit(1);
      if (!volunteer || volunteer.title !== name) throw notFound();
    } else if (!name && volunteerId !== null) throw invalid('Clear the volunteer when opening a coverage slot.');
  }
  if (slug === 'pet-service-manager') await enforcePetWorker({tx,tenantId,kind,next,current,actorId,manager,badState,notFound});
  await enforceFoodPetIntegrity({ tx, tenantId, slug, kind, next, current, actorId, badState, notFound });
  try { contract.validateState?.(next, current); }
  catch (e) {
    if (e instanceof z.ZodError) throw invalid('Check the required fields and their format.');
    // These handlers provide static domain guidance; never echo database errors here.
    if (e instanceof Error) throw badState(e.message.slice(0, 180));
    throw e;
  }
}

// Serialize domain commands inside a tenant/module, including parent/child state
// checks. Existing records use their original item type and are not migrated.
async function lockScope(tx: Transaction, tenantId: string, slug: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:' + tenantId + ':' + slug}, 0))`);
}

export async function registerIndustryOperationsRoutes(app: FastifyInstance) {
  for (const [slug, kinds] of Object.entries(contracts)) {
    const readGuards = [requireTenantMember, requireTenantModuleAccess(slug)];
    const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
    const path = `/v1/modules/${slug}/industry-operations`;
    if (slug === 'pet-service-manager') {
      app.get(path + '/eligibility-desk', {preHandler:readGuards}, async (request,reply) => {
        reply.header('Cache-Control','private, no-store');
        if(!hasManagerAccess(request))return reply.code(404).send({error:'Review queue not found.'});
        const selected=z.object({start:z.string().refine(validPetDeskDate),days:z.enum(['1','7','30']).default('7')}).strict().safeParse(request.query);
        if(!selected.success)return reply.code(400).send({error:'Choose a valid review start date.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        return db.transaction(tx=>listPetEligibilityDesk(tx,tenantId,selected.data.start,Number(selected.data.days)),
          {isolationLevel:'repeatable read',accessMode:'read only'});
      });
      app.post(path + '/worker-lookup', {preHandler: writeGuards,bodyLimit:1024}, async (request,reply) => {
        reply.header('Cache-Control','no-store');
        if (!hasManagerAccess(request)) return reply.code(404).send({error:'Worker not found.'});
        const input=z.object({email:z.string().trim().email().max(254).transform(s=>s.toLowerCase())}).strict().safeParse(request.body);
        if (!input.success) return reply.code(400).send({error:'Enter the full work email.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        const worker=await activePetWorker(db,tenantId,input.data);
        return worker ?? reply.code(404).send({error:'No active worker with write access in this workspace.'});
      });
    }
    app.get(path, { preHandler: readGuards }, async (request, reply) => {
      const { tenantId } = (request as any).tenantContext as { tenantId: string };
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) return respond(reply, parsed.error);
      const manager = hasManagerAccess(request);
      const readableTypes = Object.entries(kinds).filter(([, contract]) => manager || !contract.managerOnly)
        .map(([kind]) => typeName(kind));
      if (slug === 'church-ops') readableTypes.push(typeName('coverage_receipt'));
      const actorId = (request as any).user.id as string;
      const rows = !readableTypes.length ? [] : await db.select().from(items).where(and(...scope(tenantId, slug),
        inArray(items.itemType, readableTypes),
        slug === 'pet-service-manager' && !manager ? sql`(${items.itemType} <> ${typeName('service_booking')}
          or ${items.data}->>'workerQualificationId' is null or exists (
            select 1 from module_workflow_items qualified
            where qualified.tenant_id=${tenantId} and qualified.module_slug=${slug}
              and qualified.item_type=${typeName('worker_qualification')} and qualified.deleted_at is null
              and qualified.id::text=${items.data}->>'workerQualificationId'
              and qualified.status='qualified' and qualified.data->>'workerId'=${actorId}
          ))` : undefined,
        parsed.data.after ? gt(items.id, parsed.data.after) : undefined,
      )).orderBy(asc(items.id)).limit(pageSize + 1);
      const page = rows.slice(0, pageSize);
      reply.header('Cache-Control', 'no-store');
      return { records: page.map(row => represent(row, actorId)), capabilities: { manager }, nextCursor: rows.length > pageSize ? page.at(-1)?.id : null };
    });
    app.post(path, { preHandler: writeGuards, bodyLimit: 16384 }, async (request, reply) => {
      try {
        const input = createSchema.parse(request.body);
        const contract = Object.hasOwn(kinds, input.kind) ? kinds[input.kind] : undefined;
        if (!contract || (input.status !== undefined && input.status !== contract.initial)) {
          throw invalid('Choose the correct record type and starting stage.');
        }
        if ((contract.managerOnly || contract.managerWriteOnly) && !hasManagerAccess(request)) {
          throw new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'This record needs manager access.');
        }
        const data = parseRecordData(contract, input.data);
        const { tenantId } = (request as any).tenantContext as { tenantId: string };
        const { id: userId } = (request as any).user as { id: string };
        const row = await db.transaction(async tx => {
          await lockScope(tx, tenantId, slug);
          if (slug === 'pet-service-manager' && input.kind === 'class_drop_in') {
            const [prior] = await tx.select().from(items).where(and(...scope(tenantId,slug),
              eq(items.itemType,typeName('class_drop_in')),sql`${items.data}->>'classId'=${data.classId}`,
              sql`${items.data}->>'petId'=${data.petId}`)).limit(1);
            if (prior) {
              if (prior.createdByUserId===userId && Object.entries(data).every(([key,value])=>prior.data[key]===value)) return {record:prior,replay:true};
              throw badState('A drop-in receipt already exists for this pet and class.');
            }
          }
          await enforce(tx, tenantId, slug, input.kind, contract, { status: contract.initial, data }, userId, undefined, hasManagerAccess(request));
          if (slug === 'consignment' && input.kind === 'pos_review') {
            const [prior] = await tx.select().from(items).where(and(
              ...scope(tenantId, slug), eq(items.itemType, typeName('pos_review')),
              sql`${items.data} ->> 'sourceSha256' = ${data.sourceSha256}`,
            )).limit(1);
            if (prior) {
              if (Object.keys(data).every(key => prior.data[key] === data[key])) return { record: prior, replay: true };
              throw badState('That source already has a review receipt with different results. Open the original receipt.');
            }
          }
          const [created] = await tx.insert(items).values({ tenantId, createdByUserId: userId,
            moduleSlug: slug, itemType: typeName(input.kind), title: input.title, status: contract.initial, data,
          }).returning();
          await tx.insert(activityFeed).values({ tenantId, userId, action: `${slug}_industry_created`,
            entityType: created.itemType, entityId: created.id, metadata: { moduleSlug: slug, status: created.status },
          });
          return { record: created, replay: false };
        });
        return reply.code(row.replay ? 200 : 201).send(represent(row.record, userId));
      } catch (error) { return respond(reply, error); }
    });
    app.patch(path + '/:id', { preHandler: writeGuards, bodyLimit: 16384 }, async (request, reply) => {
      try {
        const { id } = request.params as { id: string };
        if (!validId(id)) throw notFound();
        const input = patchSchema.parse(request.body);
        const { tenantId } = (request as any).tenantContext as { tenantId: string };
        const { id: userId } = (request as any).user as { id: string };
        const row = await db.transaction(async tx => {
          await lockScope(tx, tenantId, slug);
          const [current] = await tx.select().from(items).where(and(...scope(tenantId, slug), eq(items.id, id),
            sql`left(${items.itemType}, ${typePrefix.length}) = ${typePrefix}`,
          )).limit(1);
          if (!current) throw notFound();
          const kind = current.itemType.slice(typePrefix.length);
          const contract = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
          if (!contract || (contract.managerOnly && !hasManagerAccess(request))) throw notFound();
          if (contract.managerWriteOnly && !hasManagerAccess(request)) {
            throw new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'This change needs manager access.');
          }
          const conflict = () => new IndustryError(409, 'INDUSTRY_VERSION_CONFLICT', 'Someone changed this record. Reload before retrying.');
          if (current.version !== input.expectedVersion) throw conflict();
          const status = input.status ?? current.status;
          if (status !== current.status && !contract.transitions[current.status]?.includes(status)) {
            throw badState('This record cannot move directly to that stage.');
          }
          const data = parseRecordData(contract, { ...current.data, ...input.data });
          await enforce(tx, tenantId, slug, kind, contract, { status, data }, userId, current, hasManagerAccess(request));
          const [updated] = await tx.update(items).set({ title: input.title ?? current.title, status, data,
            version: current.version + 1, updatedAt: new Date(),
          }).where(and(...scope(tenantId, slug), eq(items.id, id), eq(items.itemType, current.itemType),
            eq(items.version, input.expectedVersion))).returning();
          if (!updated) throw conflict();
          if (slug === 'church-ops' && kind === 'coverage' && (
            current.status !== updated.status || current.data.assignment !== updated.data.assignment ||
            (current.data.volunteerId || null) !== (updated.data.volunteerId || null)
          )) {
            await tx.insert(items).values({
              tenantId, createdByUserId: userId, moduleSlug: slug,
              itemType: typeName('coverage_receipt'), title: updated.title, status: 'recorded',
              data: { coverageId: id, serviceId: updated.data.serviceId, fromStatus: current.status,
                toStatus: updated.status, previous: String(current.data.assignment ?? ''),
                replacement: String(updated.data.assignment ?? ''), previousVolunteerId: current.data.volunteerId || null,
                replacementVolunteerId: updated.data.volunteerId || null, version: updated.version },
            });
          }
          await tx.insert(activityFeed).values({ tenantId, userId, action: `${slug}_industry_updated`,
            entityType: updated.itemType, entityId: id,
            metadata: { moduleSlug: slug, from: current.status, status: updated.status, version: updated.version },
          });
          return updated;
        });
        return reply.send(represent(row, userId));
      } catch (error) { return respond(reply, error); }
    });
  }
}
