import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {readPickupMenuInTransaction} from './food-pickup-menu.js';
import type {PickupPlanningScope} from './food-pickup-capacity.js';

const clock=(day:string)=>Date.parse(day+'T00:00:00.000Z');
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(d=>Number.isFinite(clock(d))&&new Date(clock(d)).toISOString().slice(0,10)===d);
export const upcomingStopMenuWindow=z.object({from:day,to:day}).strict()
  .refine(q=>clock(q.to)>=clock(q.from)&&clock(q.to)-clock(q.from)<=30*86_400_000);
type Query=z.infer<typeof upcomingStopMenuWindow>;
type Scope=Omit<PickupPlanningScope,'stop'>;
type Plan={id:string;title:string;date:string;localStart:string;stopVersion:number;planVersion:number;planDate:string;
  planRevision:number;timezone:string;paused:boolean;priorReviewMenuId:string|null};

export async function readUpcomingStopMenus(s:Scope,q:Query){
  if(!s.manager)return null;
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
    const station=(await tx.execute<{label:string}>(sql`SELECT st.label FROM food_register_stations st
      JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND (m.role IN ('owner','admin') OR
        (m.role='member' AND EXISTS(SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=m.tenant_id AND a.user_id=m.user_id AND mod.slug='food-truck-ops'
            AND mod.archived_at IS NULL AND a.access_level IN ('manager','module_admin')))) FOR SHARE OF st,m,u`)).rows[0];
    if(!station)return null;
    const found=(await tx.execute<Plan>(sql`
      SELECT e.id,e.title,e.data->>'date' AS date,e.data->>'startTime' AS "localStart",e.version AS "stopVersion",
        p.stop_version AS "planVersion",to_char(p.local_date,'YYYY-MM-DD') AS "planDate",p.revision AS "planRevision",p.timezone,p.paused,
        r.menu_id AS "priorReviewMenuId"
      FROM module_workflow_items e JOIN LATERAL (
        SELECT * FROM food_pickup_capacity_plans WHERE tenant_id=e.tenant_id AND stop_id=e.id AND station_id=${s.station}
        ORDER BY revision DESC LIMIT 1
      ) p ON true LEFT JOIN food_pickup_menu_reviews r ON r.tenant_id=p.tenant_id AND r.station_id=p.station_id AND r.stop_id=p.stop_id
        AND r.plan_revision=p.revision
      WHERE e.tenant_id=${s.tenant} AND e.module_slug='food-truck-ops' AND e.item_type='industry_v1:service_event'
        AND e.deleted_at IS NULL AND e.status IN ('planned','prepping','serving')
        AND (e.data->>'date')>=${q.from} AND (e.data->>'date')<=${q.to}
      ORDER BY e.data->>'date',e.data->>'startTime',e.id LIMIT 13`)).rows;
    const entries=[];
    for(const e of found.slice(0,12)){
      const basic={stopId:e.id,title:e.title,date:e.date,localStart:e.localStart,planRevision:e.planRevision,timezone:e.timezone,
        priorReviewMenuId:e.priorReviewMenuId};
      const stale=e.stopVersion!==e.planVersion||e.planDate!==e.date;
      if(stale||e.paused){entries.push({...basic,status:stale?'plan_changed' as const:'paused' as const,window:null,menu:null});continue;}
      const review=await readPickupMenuInTransaction(tx,{...s,stop:e.id});
      const window=review.windowStart&&review.windowEnd?{start:review.windowStart,end:review.windowEnd}:null;
      if((review.status!=='reviewed'&&review.status!=='candidate')||!review.menu||!window){
        entries.push({...basic,status:review.status==='reviewed'||review.status==='candidate'?'schedule_changed' as const:review.status,window,menu:null});
        continue;
      }
      const overlap=await tx.execute(sql`SELECT 1 FROM food_pickup_menu_reviews r
        JOIN food_pickup_capacity_plans p ON p.tenant_id=r.tenant_id AND p.stop_id=r.stop_id AND p.station_id=r.station_id AND p.revision=r.plan_revision
        JOIN module_workflow_items e ON e.tenant_id=r.tenant_id AND e.id=r.stop_id
        WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND r.stop_id<>${e.id}
          AND e.module_slug='food-truck-ops' AND e.item_type='industry_v1:service_event' AND e.deleted_at IS NULL
          AND e.status IN ('planned','prepping','serving') AND p.stop_version=e.version
          AND to_char(p.local_date,'YYYY-MM-DD')=(e.data->>'date') AND NOT p.paused
          AND r.window_start<${window.end}::timestamptz AND r.window_end>${window.start}::timestamptz
          AND NOT EXISTS(SELECT 1 FROM food_pickup_capacity_plans newer WHERE newer.tenant_id=p.tenant_id
            AND newer.stop_id=p.stop_id AND newer.station_id=p.station_id AND newer.revision>p.revision) LIMIT 1`);
      if(overlap.rows.length){entries.push({...basic,status:'overlapping_review' as const,window,menu:null});continue;}
      if(review.status==='candidate'){entries.push({...basic,status:'unreviewed' as const,window,menu:null});continue;}
      const label=(await tx.execute<{label:string|null}>(sql`SELECT definition->>'label' AS label FROM food_register_menus
        WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${review.menu.id}`)).rows[0]?.label;
      if(!label){entries.push({...basic,status:'schedule_changed' as const,window:null,menu:null});continue;}
      entries.push({...basic,status:'reviewed' as const,window,
        menu:{id:review.menu.id,label,itemCount:review.menu.items.length,reviewedAt:review.reviewedAt}});
    }
    return {stationId:s.station,stationLabel:station.label,from:q.from,to:q.to,truncated:found.length>12,entries};
  },{isolationLevel:'repeatable read'});
}
