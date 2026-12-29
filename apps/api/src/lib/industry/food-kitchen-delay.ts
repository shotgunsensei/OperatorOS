import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {KitchenAccessError,type KitchenScope,type PrepLane} from './food-register-kitchen-access.js';
import {activeExpediteTicket} from './food-kitchen-expedite.js';
const kind='private_food_kitchen_delay_v1',id=z.string().uuid().transform(s=>s.toLowerCase());
const reason=z.enum(['ingredient_wait','equipment_wait','prep_capacity','order_clarification','other_delay']);
export const kitchenDelayInput=z.object({commandId:id,ticketRevision:z.number().int().min(0).max(2147483647),expectedDelayId:id.nullable(),
 action:z.enum(['report','clear']),reason:reason.nullable()}).strict().refine(v=>(v.action==='report')===(v.reason!==null));
type Input=z.infer<typeof kitchenDelayInput>;
const record=z.object({commandId:id,actorId:id,stationId:id,drawerId:id,orderId:id,lane:z.enum(['hot','cold']),ticketRevision:z.number().int().nonnegative(),
 sequence:z.number().int().positive(),input:kitchenDelayInput,recordedAt:z.string().datetime()}).strict();
export function projectKitchenDelay(value:unknown){const checked=record.safeParse(value);if(!checked.success)return null;const r=checked.data;
 return {id:r.commandId,action:r.input.action,reason:r.input.reason,recordedAt:r.recordedAt};}
// The outer queue has already verified the current lane and exact ticket identity.
export const kitchenDelayJoin=sql`LEFT JOIN LATERAL (SELECT w.data FROM module_workflow_items w
 WHERE w.tenant_id=q.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
 AND w.data->>'stationId'=q.station_id AND w.data->>'drawerId'=q.drawer_id AND w.data->>'orderId'=q.order_id AND w.data->>'lane'=q.lane
 AND w.data->>'ticketRevision'=q.revision::text
 ORDER BY (w.data->>'sequence')::int DESC LIMIT 1) delay ON true`;
export async function changeKitchenDelay(s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:Input){
 return db.transaction(async tx=>{
  const st=await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenantId} AND id=${station} FOR UPDATE`);
  if(!st.rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const member=await tx.execute(sql`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member') AND (${s.manager} OR EXISTS(
    SELECT 1 FROM food_register_kitchen_staff a WHERE a.tenant_id=m.tenant_id AND a.station_id=${station} AND a.lane=${lane} AND a.member_id=m.id)) FOR SHARE OF m,u`);
  if(!member.rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const t=(await tx.execute<{revision:number;eligible:boolean}>(sql`SELECT k.revision,(${activeExpediteTicket}) AS eligible FROM food_register_kitchen_tickets k
   WHERE k.tenant_id=${s.tenantId} AND k.station_id=${station} AND k.drawer_id=${drawer} AND k.order_id=${order} AND k.lane=${lane} FOR UPDATE OF k`)).rows[0];
  if(!t)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const base=sql`tenant_id=${s.tenantId} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL`;
  const previous=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE ${base} AND id=${input.commandId}`)).rows[0];
  if(previous){const r=record.safeParse(previous.data);if(!r.success||previous.actorId!==s.actorId||previous.status!=='recorded'||previous.version!==1||r.data.actorId!==s.actorId||r.data.stationId!==station||r.data.drawerId!==drawer||r.data.orderId!==order||r.data.lane!==lane||JSON.stringify(r.data.input)!==JSON.stringify(input))throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
   return {created:false,value:r.data};}
  if(!t.eligible||t.revision!==input.ticketRevision)throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
  const old=(await tx.execute<{data:unknown}>(sql`SELECT data FROM module_workflow_items WHERE ${base} AND status='recorded' AND version=1
   AND data->>'stationId'=${station} AND data->>'drawerId'=${drawer} AND data->>'orderId'=${order} AND data->>'lane'=${lane} AND data->>'ticketRevision'=${String(t.revision)}
   ORDER BY (data->>'sequence')::int DESC LIMIT 1`)).rows[0];
  const latest=old?record.parse(old.data):null;
  if((latest?.commandId??null)!==input.expectedDelayId||(input.action==='report'&&latest?.input.action==='report')||(input.action==='clear'&&latest?.input.action!=='report'))throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
  const data=record.parse({commandId:input.commandId,actorId:s.actorId,stationId:station,drawerId:drawer,orderId:order,lane,ticketRevision:t.revision,
   sequence:(latest?.sequence??0)+1,input,recordedAt:new Date().toISOString()});
  const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${input.commandId},${s.tenantId},${s.actorId},'food-truck-ops',${kind},'Kitchen operational delay','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);
  if(marker.rows.length!==1)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
  return {created:true,value:data};
 });
}
