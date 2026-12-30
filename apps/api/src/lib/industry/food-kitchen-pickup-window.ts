import {sql} from 'drizzle-orm';
import {exactRegisterDiscountBasisSQL} from './food-register-discount-basis.js';
import {pickupSlotPlan} from './food-pickup-capacity-shape.js';

export type KitchenPickupWindow=
  {state:'recorded'|'historical';start:string;end:string;date:string;timezone:string;localStart:string;localEnd:string}
  | {state:'unassigned'|'review_required'};

// The queued lane has already been authorized by the native kitchen reader.
// Only its exact paid order and latest assignment may contribute a scheduling
// fact. A release is never replaced with an older assignment, and no price,
// receipt identifier, customer note, staff identity or other stop is returned.
// This projection neither allocates a slot nor changes dispatch or tender.
export const kitchenPickupWindowJoin=sql`
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object(
      'action',a.action,
      'evidence',coalesce(
        a.station_id=q.station_id AND p.revision=a.plan_revision AND NOT p.paused
        AND e.module_slug='food-truck-ops' AND e.item_type='industry_v1:service_event'
        AND r.menu_id=o.menu_id AND r.reviewed_at<=a.recorded_at
        AND r.window_start<=a.slot_start AND a.slot_end<=r.window_end
        AND a.recorded_at<a.slot_end AND a.recorded_at<=cash.first_at
        AND (cash.first_version=a.order_version OR (cash.first_version=a.order_version+1
          AND ${sql.raw(exactRegisterDiscountBasisSQL)} AND EXISTS (
            SELECT 1 FROM food_register_order_discounts disc
            WHERE disc.tenant_id=o.tenant_id AND disc.drawer_id=o.drawer_id AND disc.order_id=o.id
              AND disc.original_version=a.order_version AND disc.approved_at>=a.recorded_at AND disc.approved_at<=cash.first_at)))
        AND cash.last_version=o.version-1
        AND cash.postings=o.version-cash.first_version AND cash.applied=o.total_cents
        AND final.receipt_id IS NOT NULL AND final.receipt_quote=o.quote
        AND final.posted_at<=q.queued_at AND q.offline_recovery_state IS NULL
        AND NOT EXISTS (SELECT 1 FROM food_register_cash_refunds refund
          WHERE refund.tenant_id=o.tenant_id AND refund.drawer_id=o.drawer_id AND refund.receipt_id=final.receipt_id),
        false),
      'current',coalesce(
        e.deleted_at IS NULL AND e.status NOT IN ('closed','cancelled')
        AND e.version=p.stop_version AND e.data->>'date'=to_char(p.local_date,'YYYY-MM-DD')
        AND a.slot_end>statement_timestamp()
        AND NOT EXISTS(SELECT 1 FROM food_pickup_capacity_plans newer
          WHERE newer.tenant_id=p.tenant_id AND newer.station_id=p.station_id AND newer.stop_id=p.stop_id AND newer.revision>p.revision)
        AND EXISTS(SELECT 1 FROM food_register_menus m WHERE m.tenant_id=o.tenant_id AND m.station_id=o.station_id
          AND m.id=r.menu_id AND m.effective_at<=r.window_start AND NOT EXISTS (
            SELECT 1 FROM food_register_menus later WHERE later.tenant_id=m.tenant_id AND later.station_id=m.station_id
              AND later.effective_at>m.effective_at AND later.effective_at<r.window_end))
        AND NOT EXISTS (SELECT 1 FROM food_pickup_menu_reviews other
          JOIN food_pickup_capacity_plans other_plan ON other_plan.tenant_id=other.tenant_id AND other_plan.station_id=other.station_id
            AND other_plan.stop_id=other.stop_id AND other_plan.revision=other.plan_revision
          JOIN module_workflow_items other_stop ON other_stop.tenant_id=other_plan.tenant_id AND other_stop.id=other_plan.stop_id
          WHERE other.tenant_id=r.tenant_id AND other.station_id=r.station_id AND other.stop_id<>r.stop_id
            AND other_stop.module_slug='food-truck-ops' AND other_stop.item_type='industry_v1:service_event'
            AND other_stop.deleted_at IS NULL AND other_stop.status NOT IN ('closed','cancelled')
            AND other_plan.stop_version=other_stop.version AND to_char(other_plan.local_date,'YYYY-MM-DD')=other_stop.data->>'date'
            AND NOT other_plan.paused AND other.window_start<r.window_end AND other.window_end>r.window_start
            AND NOT EXISTS(SELECT 1 FROM food_pickup_capacity_plans later
              WHERE later.tenant_id=other_plan.tenant_id AND later.station_id=other_plan.station_id
                AND later.stop_id=other_plan.stop_id AND later.revision>other_plan.revision)),
        false),
      'start',a.slot_start,'end',a.slot_end,'localStart',a.local_start,
      'date',to_char(p.local_date,'YYYY-MM-DD'),'timezone',p.timezone,
      'planRevision',p.revision,'stopVersion',p.stop_version,'paused',p.paused,'slots',p.slots
    ) AS evidence
    FROM food_register_orders o
    JOIN LATERAL (
      SELECT * FROM food_pickup_allocations x
      WHERE x.tenant_id=o.tenant_id AND x.drawer_id=o.drawer_id AND x.order_id=o.id
      ORDER BY x.revision DESC LIMIT 1
    ) a ON true
    LEFT JOIN food_pickup_capacity_plans p ON p.tenant_id=a.tenant_id AND p.station_id=a.station_id
      AND p.stop_id=a.stop_id AND p.revision=a.plan_revision
    LEFT JOIN food_pickup_menu_reviews r ON r.tenant_id=p.tenant_id AND r.station_id=p.station_id
      AND r.stop_id=p.stop_id AND r.plan_revision=p.revision
    LEFT JOIN module_workflow_items e ON e.tenant_id=p.tenant_id AND e.id=p.stop_id
    LEFT JOIN LATERAL (
      SELECT min(expected_version) AS first_version,max(expected_version) AS last_version,
        count(*) AS postings,sum(applied_cents) AS applied,min(posted_at) AS first_at
      FROM food_register_cash_postings c
      WHERE c.tenant_id=o.tenant_id AND c.drawer_id=o.drawer_id AND c.order_id=o.id
    ) cash ON true
    LEFT JOIN food_register_cash_postings final ON final.tenant_id=o.tenant_id AND final.drawer_id=o.drawer_id
      AND final.order_id=o.id AND final.expected_version=o.version-1 AND final.remaining_cents=0
    WHERE o.tenant_id=q.tenant_id AND o.station_id=q.station_id AND o.drawer_id=q.drawer_id AND o.id=q.order_id
      AND o.create_request->>'channel'='pickup' AND o.remaining_cents=0 AND o.voided_at IS NULL
  ) handoff ON true`;

function localParts(instant:Date,timezone:string){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(instant);
  const get=(type:Intl.DateTimeFormatPartTypes)=>parts.find(part=>part.type===type)?.value;
  return {date:get('year')+'-'+get('month')+'-'+get('day'),time:get('hour')+':'+get('minute'),second:get('second')};
}

/** The exact UTC instants were resolved by the native allocation writer. Use
 * the original named zone for their private prep handoff, never the browser's
 * zone or a mutable stop/menu schedule. Invalid persisted evidence is withheld. */
export function projectKitchenPickupWindow(raw:unknown):KitchenPickupWindow|undefined{
  if(raw==null)return undefined;
  if(typeof raw!=='object')return {state:'review_required'};
  const r=raw as Record<string,unknown>;
  if(r.action==='release')return {state:'unassigned'};
  if(r.action!=='allocate'||r.evidence!==true||typeof r.start!=='string'||typeof r.end!=='string'||
    typeof r.planRevision!=='number'||typeof r.localStart!=='string')return {state:'review_required'};
  const plan=pickupSlotPlan.safeParse({date:r.date,timezone:r.timezone,stopVersion:r.stopVersion,baseRevision:r.planRevision-1,
    paused:r.paused,reviewed:true,slots:r.slots});
  if(!plan.success||plan.data.paused)return {state:'review_required'};
  const slot=plan.data.slots.find(x=>x.start===r.localStart),start=new Date(r.start),end=new Date(r.end);
  if(!slot||!Number.isFinite(start.valueOf())||!Number.isFinite(end.valueOf())||start>=end||
    start.getUTCMilliseconds()!==0||end.getUTCMilliseconds()!==0)return {state:'review_required'};
  try{
    const timezone=plan.data.timezone,startLocal=localParts(start,timezone),endLocal=localParts(end,timezone);
    if(startLocal.date!==plan.data.date||endLocal.date!==plan.data.date||
      startLocal.time!==slot.start||endLocal.time!==slot.end||startLocal.second!=='00'||endLocal.second!=='00')
      return {state:'review_required'};
    return {state:r.current===true?'recorded':'historical',start:start.toISOString(),end:end.toISOString(),
      date:plan.data.date,timezone,localStart:slot.start,localEnd:slot.end};
  }catch{return {state:'review_required'};}
}
