import { and, eq, isNull, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as rows } from '../../schema.js';
import { enforcePetGroupClass } from './pet-group-class.js';
import { enforcePetVisitDispatch } from './pet-visit-dispatch.js';
import { enforcePetReminderReview } from './pet-reminder-review.js';
import { enforcePetVisitInvoice } from './pet-visit-invoice.js';
import { enforcePetTrainingProgress } from './pet-training-progress.js';
import { enforcePetRoomCapacity } from './pet-room-capacity.js';
import { enforcePetHomeworkHandoff } from './pet-homework-handoff.js';
import { enforcePetPrivateSeries } from './pet-private-series.js';
import { enforcePetPackage } from './pet-package.js';
import { enforcePetIntake } from './pet-intake.js';
import { enforcePetEligibility } from './pet-eligibility.js';

type Data = Record<string, string | number | boolean | null>;
type Item = typeof rows.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Guard = { tx: Tx; tenantId: string; slug: string; kind: string; next: {status: string; data: Data};
  current?: Item; actorId: string; badState(message: string): Error; notFound(): Error };

// Called inside the parent transaction, AFTER the tenant/module advisory lock. No
// read/modify/write balance: the booking itself is the stable reservation/receipt.
export async function enforceFoodPetIntegrity({tx, tenantId, slug, kind, next, current, actorId, badState, notFound}: Guard) {
  if (slug !== 'food-truck-ops' && slug !== 'pet-service-manager') return;
  const scope = (type: string) => and(eq(rows.tenantId, tenantId), eq(rows.moduleSlug, slug), isNull(rows.deletedAt), eq(rows.itemType, 'industry_v1:' + type));
  const one = async (type: string, id: unknown) => {
    if (typeof id !== 'string') throw notFound();
    const [row] = await tx.select().from(rows).where(and(scope(type), eq(rows.id, id))).limit(1);
    if (!row) throw notFound();
    return row;
  };
  const child = (field: 'eventId' | 'briefId', value: string) => sql`${rows.data} ->> ${field}::text = ${value}`;
  if (slug === 'food-truck-ops' && ['crew_brief', 'crew_ack', 'event_actuals'].includes(kind)) {
    const brief = kind === 'crew_ack' ? await one('crew_brief', next.data.briefId) : null;
    const event = await one('service_event', brief?.data.eventId ?? next.data.eventId);
    if (kind === 'event_actuals') {
      if (event.status !== 'closed') throw badState('Close this service stop before recording its actuals.');
      if (!current) {
        const [prior] = await tx.select({id:rows.id}).from(rows).where(and(scope(kind), child('eventId', event.id))).limit(1);
        if (prior) throw badState('This stop already has recorded actuals. Refresh and edit the existing record.');
      }
      return;
    }
    if (['cancelled','closed'].includes(event.status)) throw badState('Crew instructions are read-only after the stop ends.');
    const [latest] = await tx.select({revision:sql<number>`coalesce(max((${rows.data}->>'revision')::int), 0)::int`})
      .from(rows).where(and(scope('crew_brief'), child('eventId', event.id)));
    if (kind === 'crew_brief' && next.data.revision !== latest.revision + 1) throw badState('A newer brief was published. Refresh and review it before publishing.');
    if (kind === 'crew_ack' && brief) {
      if (brief.data.revision !== latest.revision) throw badState('A new edition is available. Read and acknowledge the latest brief.');
      const [prior] = await tx.select({id:rows.id}).from(rows).where(and(scope('crew_ack'), child('briefId', brief.id), eq(rows.createdByUserId,actorId))).limit(1);
      if (prior) throw badState('Your acknowledgement has already been recorded for this edition.');
    }
  }
  if (slug === 'pet-service-manager') {
    if(kind==='private_visit_series'){
      await enforcePetPrivateSeries({tx,tenantId,next,current,actorId,badState,notFound,
        checkVisit:(booked,slotError)=>enforceFoodPetIntegrity({tx,tenantId,slug,kind:'service_booking',next:booked,actorId,badState:slotError,notFound})});
      return;
    }
    await enforcePetIntake({tx,tenantId,kind,next,current,actorId,badState,notFound});
    await enforcePetPackage({tx,tenantId,kind,next,current,actorId,badState,notFound});
    await enforcePetEligibility({tx, tenantId, kind, next, current, badState});
    await enforcePetVisitDispatch({tx,tenantId,kind,next,current,actorId,badState,notFound});
    await enforcePetReminderReview({tx,tenantId,kind,next,current,badState,notFound});
    if(kind==='homework_handoff')await enforcePetHomeworkHandoff({tx,tenantId,next,current,actorId,badState,notFound});
    if(kind==='visit_invoice')await enforcePetVisitInvoice({tx,tenantId,next,current,actorId,badState,notFound});
    await enforcePetTrainingProgress({tx,tenantId,kind,next,current,actorId,badState,notFound});
    await enforcePetGroupClass({tx, tenantId, kind, next, current, actorId, badState, notFound});
    await enforcePetRoomCapacity({tx, tenantId, kind, next, current, badState, notFound});
  }
}
