import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';
import {readPickupMenuInTransaction} from './food-pickup-menu.js';
import type {PickupPlanningScope} from './food-pickup-capacity.js';
import {latestAvailability} from './food-register-availability.js';

const iso=(value:Date|string)=>new Date(value).toISOString();

export async function readPickupMenuBoard(s:PickupPlanningScope){
  return db.transaction(async tx=>{
    // The existing pickup contract checks actual station membership/assignment, the exact
    // current stop/plan, and one published menu over all DST-checked boundaries.
    const reviewed=await readPickupMenuInTransaction(tx,s);
    if(reviewed.status!=='reviewed')return {status:reviewed.status==='candidate'?'awaiting_review' as const:reviewed.status,
      planRevision:reviewed.planRevision,now:null,service:null};
    const windowStart=reviewed.windowStart!,windowEnd=reviewed.windowEnd!;
    type State={id:string;soldOut:boolean|null;countedUnits:number|null;countedAt:string|null};
    const snapshot=(await tx.execute<{observedAt:string|Date;active:boolean;id:string|null;definition:unknown;
      effectiveAt:string|Date|null;states:State[]|null}>(sql`
      WITH observed AS (SELECT statement_timestamp() AS at),
      current_menu AS (SELECT m.id,m.definition,m.effective_at FROM food_register_menus m,observed o
        WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station} AND m.effective_at<=o.at ORDER BY effective_at DESC LIMIT 1)
      SELECT o.at AS "observedAt",(o.at>=${windowStart}::timestamptz AND o.at<${windowEnd}::timestamptz) AS active,
        m.id,m.definition,m.effective_at AS "effectiveAt",(
        SELECT jsonb_agg(jsonb_build_object('id',i->>'id','soldOut',st.sold_out,
          'countedUnits',CASE WHEN st.menu_id=m.id THEN st.counted_units END,
          'countedAt',CASE WHEN st.menu_id=m.id AND st.counted_units IS NOT NULL THEN st.recorded_at END))
        FROM jsonb_array_elements(m.definition->'items') i
        LEFT JOIN LATERAL (${latestAvailability(sql`${s.tenant}`,sql`${s.station}`,sql`i->>'id'`)}) st ON true
      ) AS states FROM observed o LEFT JOIN current_menu m ON true`)).rows[0];
    if(!snapshot)throw new Error('Pickup menu board could not establish observation time');
    const observedAt=iso(snapshot.observedAt);
    if(observedAt>=windowEnd||(snapshot.active&&snapshot.id!==reviewed.menu.id))
      return {status:'schedule_changed' as const,planRevision:reviewed.planRevision,now:null,service:null};
    const state=new Map((snapshot.states??[]).map(x=>[x.id,x]));
    const current=snapshot.id&&snapshot.effectiveAt?{
      id:snapshot.id,effectiveAt:iso(snapshot.effectiveAt),items:registerMenuDefinition.parse(snapshot.definition).items.map(item=>{
        const entry=state.get(item.id);
        return {name:item.name,variants:item.variants.map(v=>v.name),
          soldOut:entry?.soldOut===true,
          physicalCount:entry?.countedUnits!=null&&entry.countedAt?{units:entry.countedUnits,at:iso(entry.countedAt)}:null};
      }),
    }:null;
    return {status:snapshot.active?'in_reviewed_window' as const:'upcoming_reviewed_window' as const,observedAt,
      planRevision:reviewed.planRevision,now:current,
      service:{...reviewed.menu,start:windowStart,end:windowEnd,reviewedAt:reviewed.reviewedAt!}};
  },{isolationLevel:'repeatable read'});
}
