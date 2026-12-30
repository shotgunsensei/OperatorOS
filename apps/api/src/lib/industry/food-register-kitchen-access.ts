import { sql } from 'drizzle-orm';
import {z} from 'zod';
import type { Pool } from 'pg';
import { databasePool, db } from '../../db.js';
import {kitchenDelayJoin,kitchenDelayReviewJoin,projectKitchenDelay,projectKitchenDelayReview} from './food-kitchen-delay.js';
import {isKitchenExpedited,kitchenExpediteJoin} from './food-kitchen-expedite.js';
import {kitchenPickupWindowJoin,projectKitchenPickupWindow} from './food-kitchen-pickup-window.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';

export type PrepLane = 'hot' | 'cold';
export type KitchenQueueState = 'active'|'ready'|'offline-review';
function queueStateFilter(alias:'k'|'q',state:KitchenQueueState) {
  const source=sql`${sql.identifier(alias)}.offline_recovery_state`;
  if(state==='offline-review')return sql`${source}='pending'`;
  return sql`(${source} IS NULL OR ${source}='sent') AND
    (${sql.identifier(alias)}.ready_at IS NOT NULL)=${state==='ready'}`;
}
export type KitchenScope = { tenantId:string; actorId:string; manager:boolean };
type Assignment = { staffId:string|null; revision:number };
type PrepTicket = {
  orderId:string; drawerId:string; queuedAt:string|Date; readyAt:string|Date|null; revision:number;
  lines:{ name:string; variantName:string; quantity:number; allergyNotes:string; modifiers:string[] }[];
};
export class KitchenAccessError extends Error {
  constructor(readonly code:'KITCHEN_LANE_NOT_FOUND'|'KITCHEN_STAFF_NOT_AVAILABLE'|'KITCHEN_ASSIGNMENT_CHANGED'|'KITCHEN_TICKET_CHANGED'|'KITCHEN_COMMAND_CONFLICT') {
    super(code);
  }
}

export async function ensureFoodRegisterKitchenStaff(pool: Pick<Pool,'query'> = databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_kitchen_staff (
      tenant_id varchar(36) NOT NULL,
      station_id varchar(36) NOT NULL,
      lane varchar(4) NOT NULL CONSTRAINT kitchen_staff_lane_check CHECK (lane IN ('hot','cold')),
      member_id varchar(36) REFERENCES tenant_users(id) ON DELETE SET NULL,
      revision integer NOT NULL CONSTRAINT kitchen_staff_revision_check CHECK (revision > 0),
      last_command uuid NOT NULL,
      PRIMARY KEY (tenant_id,station_id,lane),
      CONSTRAINT kitchen_staff_station_scope_fkey FOREIGN KEY (tenant_id,station_id)
        REFERENCES food_register_stations(tenant_id,id)
    );
    CREATE INDEX IF NOT EXISTS kitchen_staff_member_idx ON food_register_kitchen_staff(member_id,tenant_id,station_id);
  `);
}
export async function verifyFoodRegisterKitchenStaff(pool: Pick<Pool,'query'> = databasePool) {
  const result = await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES ('food_register_kitchen_staff_pkey','p',NULL),
      ('kitchen_staff_lane_check','c',NULL), ('kitchen_staff_revision_check','c',NULL),
      ('kitchen_staff_station_scope_fkey','f','a'), ('food_register_kitchen_staff_member_id_fkey','f','n')
    ) AS expected(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_kitchen_staff')
      AND c.conname=expected.name AND c.contype::text=expected.kind AND c.convalidated
      AND (expected.delete_action IS NULL OR expected.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AND to_regclass('kitchen_staff_member_idx') IS NOT NULL AS present`);
  if (!result.rows[0]?.present) throw new Error('Database release verification failed: incomplete kitchen staff scope');
}

export async function readKitchenLanes(s:KitchenScope, after?:string,station?:string) {
  const result=await db.execute<{stationId:string;label:string;lane:PrepLane}>(sql`
    SELECT st.id AS "stationId",st.label,v.lane FROM food_register_stations st
    CROSS JOIN (VALUES ('cold'),('hot')) AS v(lane)
    LEFT JOIN food_register_kitchen_staff a ON a.tenant_id=st.tenant_id AND a.station_id=st.id AND a.lane=v.lane
    JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actorId}
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE st.tenant_id=${s.tenantId} AND m.role IN ('owner','admin','member')
      AND (${s.manager} OR a.member_id=m.id)
      AND (${station??null}::varchar IS NULL OR st.id=${station??null}::varchar)
      AND (${after??null}::varchar IS NULL OR st.id > ${after??null}::varchar)
    ORDER BY st.id,v.lane LIMIT 101`);
  // All lanes for a station stay on the same page.
  const overflow=result.rows.length>100 ? result.rows[100].stationId : null;
  const lanes=overflow ? result.rows.slice(0,100).filter(row=>row.stationId!==overflow) : result.rows;
  return { lanes, nextCursor:overflow ? lanes.at(-1)?.stationId??null : null };
}

export async function readKitchenQueue(s:KitchenScope, station:string, lane:PrepLane, state:KitchenQueueState, after?:{drawerId:string;orderId:string},ticketSuffix?:string) {
  const result=await db.execute<PrepTicket & {orderId:string|null;cursorOk:boolean;expedited:boolean|null;pickupEvidence:unknown;delayEvidence:unknown;delayReviewEvidence:unknown}>(sql`
    WITH allowed AS (
      SELECT st.tenant_id,st.id FROM food_register_stations st
      JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actorId}
      JOIN users u ON u.id=m.user_id AND u.status='active'
      LEFT JOIN food_register_kitchen_staff a ON a.tenant_id=st.tenant_id AND a.station_id=st.id AND a.lane=${lane}
      WHERE st.tenant_id=${s.tenantId} AND st.id=${station} AND m.role IN ('owner','admin','member')
        AND (${s.manager} OR a.member_id=m.id)
    ), eligible AS (
      SELECT k.*,CASE WHEN ${state==='active'} AND (${isKitchenExpedited}) THEN 0 ELSE 1 END AS priority_position
      FROM allowed st JOIN food_register_kitchen_tickets k ON k.tenant_id=st.tenant_id AND k.station_id=st.id AND k.lane=${lane}
      ${kitchenExpediteJoin}
      WHERE ${queueStateFilter('k',state)}
        AND (${ticketSuffix??null}::text IS NULL OR upper(right(k.order_id,6))=${ticketSuffix??null}::text)
    ), anchor AS (
      SELECT priority_position,queued_at,drawer_id,order_id FROM eligible
      WHERE drawer_id=${after?.drawerId??null} AND order_id=${after?.orderId??null}
    ), page AS (
      SELECT q.*,(NOT ${Boolean(after)} OR EXISTS (SELECT 1 FROM anchor)) AS "cursorOk"
      FROM allowed st LEFT JOIN eligible q ON q.tenant_id=st.tenant_id AND q.station_id=st.id
        AND (NOT ${Boolean(after)} OR (q.priority_position,q.queued_at,q.drawer_id,q.order_id) >
          (SELECT a.priority_position,a.queued_at,a.drawer_id,a.order_id FROM anchor a))
      ORDER BY q.priority_position,q.queued_at,q.drawer_id,q.order_id LIMIT 26
    )
    SELECT q.order_id AS "orderId",q.drawer_id AS "drawerId",q.queued_at AS "queuedAt",q.lines,q.ready_at AS "readyAt",q.revision,
      (q.priority_position=0) AS expedited,q."cursorOk",handoff.evidence AS "pickupEvidence",delay.data AS "delayEvidence",delay_review.data AS "delayReviewEvidence"
    FROM page q
    ${kitchenPickupWindowJoin}
    ${kitchenDelayJoin}
    ${kitchenDelayReviewJoin}
    ORDER BY q.priority_position,q.queued_at,q.drawer_id,q.order_id`);
  if (!result.rows[0]?.cursorOk) throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const tickets=result.rows.filter(row=>row.orderId!==null).slice(0,25).map(({orderId,drawerId,queuedAt,lines,readyAt,revision,expedited,pickupEvidence,delayEvidence,delayReviewEvidence})=>{
    const pickupWindow=projectKitchenPickupWindow(pickupEvidence),delay=state==='active'?projectKitchenDelay(delayEvidence):null;
    const review=delay?.action==='report'?projectKitchenDelayReview(delayReviewEvidence,delay.id):null;
    return {orderId,drawerId,queuedAt:new Date(queuedAt).toISOString(),lines,readyAt:readyAt?new Date(readyAt).toISOString():null,
      revision,...(expedited?{expedited:true as const}:{}),...(pickupWindow?{pickupWindow}:{}),...(delay?{delay:{...delay,...(review?{review}:{})}}:{})};
  });
  const last=tickets.at(-1);
  return {tickets,next:!ticketSuffix && result.rows.length>25 && last ? {drawerId:last.drawerId,orderId:last.orderId}:null};
}

export async function readKitchenAssignment(tenant:string,station:string,lane:PrepLane) {
  const result=await db.execute<Assignment>(sql`
    SELECT m.user_id AS "staffId",coalesce(a.revision,0)::int AS revision FROM food_register_stations st
    LEFT JOIN food_register_kitchen_staff a ON a.tenant_id=st.tenant_id AND a.station_id=st.id AND a.lane=${lane}
    LEFT JOIN tenant_users m ON m.id=a.member_id AND m.tenant_id=st.tenant_id
    WHERE st.tenant_id=${tenant} AND st.id=${station}`);
  if (!result.rows[0]) throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  return result.rows[0];
}

export async function updateKitchenAssignment(tenant:string,station:string,lane:PrepLane,input:Assignment & {commandId:string}) {
  const access=input.staffId ? await resolveTenantModuleAccess(input.staffId,tenant,'food-truck-ops') : null;
  if(input.staffId && (!access?.hasAccess || !['user','manager'].includes(access.accessLevel??'')))
    throw new KitchenAccessError('KITCHEN_STAFF_NOT_AVAILABLE');
  return db.transaction(async tx=>{
    const stationRow=await tx.execute(sql`SELECT id FROM food_register_stations
      WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`);
    if (!stationRow.rows.length) throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
    const member = input.staffId ? (await tx.execute<{id:string}>(sql`
      SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${tenant} AND m.user_id=${input.staffId} AND m.role IN ('owner','admin','member')
      FOR SHARE OF m,u`)).rows[0]?.id : null;
    if (input.staffId && !member) throw new KitchenAccessError('KITCHEN_STAFF_NOT_AVAILABLE');
    const prior=(await tx.execute<{memberId:string|null;revision:number;commandId:string}>(sql`
      SELECT member_id AS "memberId",revision,last_command AS "commandId" FROM food_register_kitchen_staff
      WHERE tenant_id=${tenant} AND station_id=${station} AND lane=${lane}`)).rows[0];
    const changeError=()=>new KitchenAccessError('KITCHEN_ASSIGNMENT_CHANGED');
    if (prior?.commandId===input.commandId) {
      if(prior.revision!==input.revision+1 || prior.memberId!==member) throw changeError();
      return {staffId:input.staffId,revision:prior.revision};
    }
    if ((prior?.revision??0)!==input.revision) throw changeError();
    const next=input.revision+1;
    await tx.execute(sql`INSERT INTO food_register_kitchen_staff
      (tenant_id,station_id,lane,member_id,revision,last_command)
      VALUES (${tenant},${station},${lane},${member??null},${next},${input.commandId}::uuid)
      ON CONFLICT (tenant_id,station_id,lane) DO UPDATE SET
      member_id=excluded.member_id,revision=excluded.revision,last_command=excluded.last_command`);
    return {staffId:input.staffId,revision:next};
  });
}

// Swap the two existing staffed lanes without leaving a temporary uncovered
// lane. The station row is the same lock used by ordinary assignment writes.
const swapKind='private_food_kitchen_staff_swap_v1';
const swapUuid=z.string().uuid().transform(v=>v.toLowerCase());
const swapBasis=z.object({staffId:swapUuid,revision:z.number().int().min(1).max(2147483646)}).strict();
export const kitchenStaffSwapInput=z.object({expectedActorId:swapUuid,hot:swapBasis,cold:swapBasis,reason:z.string().trim().min(3).max(200),reviewed:z.literal(true)}).strict()
 .refine(v=>v.hot.staffId!==v.cold.staffId);
const swapReceipt=z.object({stationId:swapUuid,actorId:swapUuid,commandId:swapUuid,input:kitchenStaffSwapInput,
 hot:swapBasis.extend({revision:z.number().int().min(2).max(2147483647)}),cold:swapBasis.extend({revision:z.number().int().min(2).max(2147483647)}),recordedAt:z.string().datetime()}).strict();
type SwapTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type PairRow={lane:PrepLane;staffId:string|null;memberId:string|null;name:string|null;revision:number};
async function swapManager(tx:SwapTx,s:KitchenScope,station:string,write:boolean){
 if(!s.manager||!(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenantId} AND id=${station} ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`)).rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
 const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
  WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
 if(!member||member.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
   WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL AND a.access_level IN ('manager','module_admin') FOR SHARE OF a,mod`)).rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
}
async function swapPair(tx:SwapTx,s:KitchenScope,station:string){
 const rows=(await tx.execute<PairRow>(sql`SELECT lane.lane,m.user_id AS "staffId",m.id AS "memberId",u.name,coalesce(a.revision,0)::int AS revision
 FROM (VALUES ('hot'),('cold')) lane(lane) LEFT JOIN food_register_kitchen_staff a ON a.tenant_id=${s.tenantId} AND a.station_id=${station} AND a.lane=lane.lane
 LEFT JOIN tenant_users m ON m.id=a.member_id AND m.tenant_id=a.tenant_id AND m.role IN ('owner','admin','member')
 LEFT JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL`)).rows;
 const hot=rows.find(r=>r.lane==='hot'),cold=rows.find(r=>r.lane==='cold');
 if(!hot||!cold)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
 return {hot,cold};
}
export async function reviewKitchenStaffSwap(s:KitchenScope,station:string){
 return db.transaction(async tx=>{
  await swapManager(tx,s,station,false);const {hot,cold}=await swapPair(tx,s,station);
  const eligible=!!hot.staffId&&!!cold.staffId&&hot.staffId!==cold.staffId&&!!hot.name&&!!cold.name&&hot.revision>0&&cold.revision>0&&hot.revision<=2147483646&&cold.revision<=2147483646;
  const grants=eligible?await Promise.all([hot.staffId!,cold.staffId!].map(id=>resolveTenantModuleAccess(id,s.tenantId,'food-truck-ops'))):[];
  const canSwap=eligible&&grants.every(a=>a.hasAccess&&['user','manager'].includes(a.accessLevel??''));
  return {stationId:station,actorId:s.actorId,hot:{staffId:hot.staffId,name:hot.name,revision:hot.revision},cold:{staffId:cold.staffId,name:cold.name,revision:cold.revision},canSwap};
 });
}
export async function swapKitchenStaff(s:KitchenScope,station:string,commandId:string,input:z.infer<typeof kitchenStaffSwapInput>){
 const conflict=()=>new KitchenAccessError('KITCHEN_ASSIGNMENT_CHANGED');
 return db.transaction(async tx=>{
  await swapManager(tx,s,station,true);
  if(input.expectedActorId!==s.actorId)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
   WHERE tenant_id=${s.tenantId} AND module_slug='food-truck-ops' AND item_type=${swapKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(prior){const r=swapReceipt.safeParse(prior.data);
   if(!r.success||prior.actorId!==s.actorId||prior.status!=='recorded'||prior.version!==1||r.data.actorId!==s.actorId||r.data.stationId!==station||r.data.commandId!==commandId||
    JSON.stringify(r.data.input)!==JSON.stringify(input)||r.data.hot.staffId!==input.cold.staffId||r.data.cold.staffId!==input.hot.staffId||r.data.hot.revision!==input.hot.revision+1||r.data.cold.revision!==input.cold.revision+1)throw conflict();
   return {created:false,value:r.data};}
  const {hot,cold}=await swapPair(tx,s,station);
  if(hot.staffId!==input.hot.staffId||cold.staffId!==input.cold.staffId||hot.revision!==input.hot.revision||cold.revision!==input.cold.revision||!hot.memberId||!cold.memberId)throw conflict();
  for(const worker of [hot,cold]){
    const m=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
     WHERE m.tenant_id=${s.tenantId} AND m.id=${worker.memberId} AND m.user_id=${worker.staffId} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);
    const access=await resolveTenantModuleAccess(worker.staffId!,s.tenantId,'food-truck-ops');
    if(!m.rows.length||!access.hasAccess||!['user','manager'].includes(access.accessLevel??''))throw new KitchenAccessError('KITCHEN_STAFF_NOT_AVAILABLE');
  }
  const changed=await tx.execute(sql`UPDATE food_register_kitchen_staff SET member_id=CASE WHEN lane='hot' THEN ${cold.memberId} ELSE ${hot.memberId} END,
    revision=revision+1,last_command=${commandId}::uuid WHERE tenant_id=${s.tenantId} AND station_id=${station} AND lane IN ('hot','cold') RETURNING lane`);
  if(changed.rows.length!==2)throw conflict();
  const data=swapReceipt.parse({stationId:station,actorId:s.actorId,commandId,input,hot:{staffId:cold.staffId,revision:hot.revision+1},cold:{staffId:hot.staffId,revision:cold.revision+1},recordedAt:new Date().toISOString()});
  const audit=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${commandId},${s.tenantId},${s.actorId},'food-truck-ops',${swapKind},'Reviewed hot and cold lane staffing swap','recorded',${JSON.stringify(data)}::jsonb,1)
   ON CONFLICT DO NOTHING RETURNING id`);
  if(audit.rows.length!==1)throw conflict();
  return {created:true,value:data};
 });
}
