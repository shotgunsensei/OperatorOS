import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';
import {pickupCapacityId} from './food-pickup-capacity-shape.js';
import {PickupCapacityError,readLockedPickupCapacity,validatePersistedPickupCapacity,
  type PickupPlanningScope as Scope,type PickupPlanningTransaction as Tx} from './food-pickup-capacity.js';

export const pickupMenuReview=z.object({planRevision:z.number().int().min(1).max(2147483647),menuId:pickupCapacityId,reviewed:z.literal(true)}).strict();
type Review=z.infer<typeof pickupMenuReview>;
type ErrorCode='PICKUP_MENU_NOT_FOUND'|'PICKUP_MENU_PLAN_CHANGED'|'PICKUP_MENU_NOT_CANDIDATE'|'PICKUP_MENU_ALREADY_REVIEWED'|'PICKUP_MENU_OVERLAP';
export class PickupMenuError extends Error {constructor(readonly code:ErrorCode){super(code);}}
const refuse=(code:ErrorCode)=>new PickupMenuError(code);
const iso=(value:string|Date)=>new Date(value).toISOString();
type Window={start:string|Date;end:string|Date};
type Saved=Window&{planRevision:number;menuId:string;stopId:string;stationId:string;actor:string|null;reviewedAt:string|Date};
type Plan=ReturnType<typeof validatePersistedPickupCapacity>;
const fields=sql`window_start AS "start",window_end AS "end",plan_revision AS "planRevision",menu_id AS "menuId",
  stop_id AS "stopId",station_id AS "stationId",reviewed_by AS actor,reviewed_at AS "reviewedAt"`;
const matches=(s:Scope)=>sql`tenant_id=${s.tenant} AND stop_id=${s.stop} AND station_id=${s.station}`;

export async function resolvePickupMenuWindow(tx:Tx,plan:Plan):Promise<Window|null>{
  const boundaries=[...new Set(plan.slots.flatMap(slot=>[slot.start,slot.end]))].sort();
  // Explicitly reject zero or multiple matching instants, never assume the DB's
  // default for ambiguous DST times. Planning inputs are whole local minutes.
  const result=await tx.execute<{local:string;matches:number;at:Date|string|null}>(sql`
    SELECT b.local,COUNT(hits.at)::int AS matches,MIN(hits.at) AS at
    FROM jsonb_array_elements_text(${JSON.stringify(boundaries)}::jsonb) b(local)
    LEFT JOIN LATERAL (
      SELECT ts.at
      FROM generate_series(-960,960) candidate(offset_min)
      CROSS JOIN LATERAL (SELECT ((${plan.date}::date + b.local::time) AT TIME ZONE 'UTC') +
        make_interval(mins=>candidate.offset_min) AS at) ts
      WHERE (ts.at AT TIME ZONE ${plan.timezone})=(${plan.date}::date + b.local::time)
    ) hits ON true
    GROUP BY b.local ORDER BY b.local
  `);
  if(result.rows.length!==boundaries.length||result.rows.some(row=>row.matches!==1||!row.at))return null;
  const distinct=result.rows.map(row=>row.at?iso(row.at):'');
  if(distinct.some((value,index)=>index>0&&value<=distinct[index-1]))return null;
  return {start:distinct[0],end:distinct[distinct.length-1]};
}

// One authority for manager confirmation, board, held allocation and stock planning.
async function otherReviewedWindowOverlaps(tx:Tx,s:Scope,window:Window){
  const result=await tx.execute(sql`SELECT 1 FROM food_pickup_menu_reviews r
    JOIN food_pickup_capacity_plans p ON p.tenant_id=r.tenant_id AND p.stop_id=r.stop_id AND p.station_id=r.station_id AND p.revision=r.plan_revision
    JOIN module_workflow_items e ON e.tenant_id=r.tenant_id AND e.id=r.stop_id
    WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND r.stop_id<>${s.stop}
      AND e.module_slug='food-truck-ops' AND e.item_type='industry_v1:service_event' AND e.deleted_at IS NULL
      AND e.status NOT IN ('closed','cancelled') AND p.stop_version=e.version
      AND to_char(p.local_date,'YYYY-MM-DD')=(e.data->>'date') AND NOT p.paused
      AND r.window_start<${iso(window.end)}::timestamptz AND r.window_end>${iso(window.start)}::timestamptz
      AND NOT EXISTS(SELECT 1 FROM food_pickup_capacity_plans later WHERE later.tenant_id=p.tenant_id
        AND later.stop_id=p.stop_id AND later.station_id=p.station_id AND later.revision>p.revision)
    LIMIT 1`);
  return result.rows.length>0;
}

async function singleMenu(tx:Tx,s:Scope,window:Window){
  return (await tx.execute<{id:string;definition:unknown;effectiveAt:string|Date}>(sql`
    SELECT picked.id,picked.definition,picked.effective_at AS "effectiveAt"
    FROM (SELECT m.id,m.definition,m.effective_at FROM food_register_menus m
      WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station} AND m.effective_at<=${iso(window.start)}::timestamptz
      ORDER BY m.effective_at DESC LIMIT 1
    ) picked WHERE NOT EXISTS (
      SELECT 1 FROM food_register_menus later WHERE later.tenant_id=${s.tenant} AND later.station_id=${s.station}
        AND later.effective_at>${iso(window.start)}::timestamptz AND later.effective_at<${iso(window.end)}::timestamptz
    )
  `)).rows[0]??null;
}
async function menuScope(tx:Tx,s:Scope,write:boolean){
  try{return await readLockedPickupCapacity(tx,s,write);}
  catch(e){if(e instanceof PickupCapacityError)throw refuse('PICKUP_MENU_NOT_FOUND');throw e;}
}
const summary=(m:NonNullable<Awaited<ReturnType<typeof singleMenu>>>)=>{
  const menu=registerMenuDefinition.parse(m.definition);
  return {id:m.id,effectiveAt:iso(m.effectiveAt),items:menu.items.map(item=>({name:item.name,variants:item.variants.map(v=>v.name)}))};
};

export async function readPickupMenuInTransaction(tx:Tx,s:Scope){
    const {row,available}=await menuScope(tx,s,false);
    if(!row||!available)return {status:'plan_unavailable' as const,menu:null,planRevision:row?.revision??0};
    const current=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_pickup_menu_reviews
      WHERE ${matches(s)} AND plan_revision=${row.revision}`)).rows[0];
    if(!current&&!s.manager)return {status:'awaiting_review' as const,menu:null,planRevision:row.revision};
    const window=await resolvePickupMenuWindow(tx,validatePersistedPickupCapacity(row));
    if(!window)return {status:'ambiguous_time' as const,menu:null,planRevision:row.revision};
    if(current&&(iso(window.start)!==iso(current.start)||iso(window.end)!==iso(current.end)))
      return {status:'schedule_changed' as const,menu:null,planRevision:row.revision};
    const now=(await tx.execute<{ended:boolean;started:boolean}>(sql`SELECT ${iso(window.end)}::timestamptz<=statement_timestamp() AS ended,
      ${iso(window.start)}::timestamptz<=statement_timestamp() AS started`)).rows[0];
    if(now?.ended)return {status:'ended' as const,menu:null,planRevision:row.revision};
    if(!current&&now?.started)return {status:'review_window_closed' as const,menu:null,planRevision:row.revision};
    const menu=await singleMenu(tx,s,window);
    if(current&&menu?.id!==current.menuId)return {status:'schedule_changed' as const,menu:null,planRevision:row.revision};
    if(!menu)return {status:'no_single_menu' as const,menu:null,planRevision:row.revision};
    if(await otherReviewedWindowOverlaps(tx,s,window))return {status:'overlapping_review' as const,menu:null,planRevision:row.revision,
      windowStart:iso(window.start),windowEnd:iso(window.end)};
    return {status:current?'reviewed' as const:'candidate' as const,menu:summary(menu),planRevision:row.revision,
      windowStart:iso(window.start),windowEnd:iso(window.end),reviewedAt:current?iso(current.reviewedAt):null};
}
export async function readPickupMenu(s:Scope){
  return db.transaction(tx=>readPickupMenuInTransaction(tx,s));
}

export async function confirmPickupMenu(s:Scope,commandId:string,input:Review){
  return db.transaction(async tx=>{
    if(!s.manager)throw refuse('PICKUP_MENU_NOT_FOUND');
    const {row,available}=await menuScope(tx,s,true);
    const existing=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_pickup_menu_reviews
      WHERE tenant_id=${s.tenant} AND command_id=${commandId}::uuid`)).rows[0];
    if(existing){
      if(existing.actor!==s.actor||existing.menuId!==input.menuId||existing.stationId!==s.station||
        existing.stopId!==s.stop||existing.planRevision!==input.planRevision)throw refuse('PICKUP_MENU_ALREADY_REVIEWED');
      return {created:false,value:{planRevision:existing.planRevision,menuId:existing.menuId}};
    }
    if(!available||!row||row.revision!==input.planRevision)throw refuse('PICKUP_MENU_PLAN_CHANGED');
    const window=await resolvePickupMenuWindow(tx,validatePersistedPickupCapacity(row));
    if(!window)throw refuse('PICKUP_MENU_NOT_CANDIDATE');
    const now=(await tx.execute<{future:boolean}>(sql`SELECT ${iso(window.start)}::timestamptz>clock_timestamp() AS future`)).rows[0];
    const candidate=now?.future?await singleMenu(tx,s,window):null;
    if(candidate?.id!==input.menuId)throw refuse('PICKUP_MENU_NOT_CANDIDATE');
    // The exclusive pickup transaction lock covers every stop confirmation so
    // two future overlapping reviews cannot both observe an empty station window.
    if(await otherReviewedWindowOverlaps(tx,s,window))throw refuse('PICKUP_MENU_OVERLAP');
    const saved=(await tx.execute<{planRevision:number;menuId:string}>(sql`INSERT INTO food_pickup_menu_reviews
      (tenant_id,stop_id,station_id,plan_revision,menu_id,window_start,window_end,command_id,reviewed_by)
      VALUES (${s.tenant},${s.stop},${s.station},${row.revision},${candidate.id},${iso(window.start)}::timestamptz,
        ${iso(window.end)}::timestamptz,${commandId}::uuid,${s.actor})
      ON CONFLICT DO NOTHING RETURNING plan_revision AS "planRevision",menu_id AS "menuId"`)).rows[0];
    if(!saved)throw refuse('PICKUP_MENU_ALREADY_REVIEWED');
    return {created:true,value:saved};
  });
}

// The cashier's till can opt into the already published, exact manager-reviewed
// stop only while that station's current window is in effect. No activation write.
export async function readCurrentRegisterStopInTransaction(tx:Tx,s:Omit<Scope,'stop'|'manager'>){
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
  const station=await tx.execute(sql`SELECT st.id FROM food_register_stations st JOIN tenant_users m
    ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor} JOIN users u ON u.id=m.user_id
    WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND st.cashier_id=${s.actor}
      AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF st,m,u`);
  if(!station.rows.length)throw refuse('PICKUP_MENU_NOT_FOUND');
  const candidates=(await tx.execute<{stopId:string;title:string;revision:number}>(sql`
    SELECT r.stop_id AS "stopId",e.title,p.revision FROM food_pickup_menu_reviews r
    JOIN food_pickup_capacity_plans p ON p.tenant_id=r.tenant_id AND p.stop_id=r.stop_id AND p.station_id=r.station_id AND p.revision=r.plan_revision
    JOIN module_workflow_items e ON e.tenant_id=r.tenant_id AND e.id=r.stop_id
    WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND e.module_slug='food-truck-ops'
      AND e.item_type='industry_v1:service_event' AND e.deleted_at IS NULL AND e.status NOT IN ('closed','cancelled')
      AND e.version=p.stop_version AND e.data->>'date'=to_char(p.local_date,'YYYY-MM-DD') AND NOT p.paused
      AND r.window_start<=statement_timestamp() AND r.window_end>statement_timestamp()
      AND NOT EXISTS(SELECT 1 FROM food_pickup_capacity_plans later WHERE later.tenant_id=p.tenant_id
        AND later.stop_id=p.stop_id AND later.station_id=p.station_id AND later.revision>p.revision)
    LIMIT 2`)).rows;
  if(candidates.length!==1)return null;
  const c=candidates[0],review=await readPickupMenuInTransaction(tx,{...s,stop:c.stopId,manager:false});
  if(review.status!=='reviewed'||review.planRevision!==c.revision||!review.menu||!review.windowStart||!review.windowEnd)return null;
  const current=(await tx.execute<{valid:boolean}>(sql`SELECT ${review.windowStart}::timestamptz<=statement_timestamp()
    AND ${review.windowEnd}::timestamptz>statement_timestamp() AS valid`)).rows[0]?.valid;
  if(!current)return null;
  return {stopId:c.stopId,title:c.title,planRevision:c.revision,menuId:review.menu.id,windowStart:review.windowStart,windowEnd:review.windowEnd};
}
export async function readCurrentRegisterStop(s:Omit<Scope,'stop'|'manager'>){
  return db.transaction(tx=>readCurrentRegisterStopInTransaction(tx,s));
}
