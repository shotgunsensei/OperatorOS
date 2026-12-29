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
const reviewKind='private_food_kitchen_delay_review_v1',batchKind='private_food_kitchen_delay_review_batch_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const kitchenDelayReviewInput=z.object({commandId:id,ticketRevision:z.number().int().min(0).max(2147483647),delayId:id,nextAction:z.enum(['hold_for_ingredient','manager_check_equipment','coordinate_prep_capacity','confirm_order_details','manager_followup'])}).strict();
const reviewDoc=z.object({actorId:id,stationId:id,drawerId:id,orderId:id,lane:z.enum(['hot','cold']),input:kitchenDelayReviewInput,recordedAt:z.string().datetime()}).strict();
export function projectKitchenDelayReview(value:unknown,delayId:string){const r=reviewDoc.safeParse(value);return r.success&&r.data.input.delayId===delayId?{nextAction:r.data.input.nextAction,recordedAt:r.data.recordedAt}:null;}
export function projectKitchenDelay(value:unknown){const checked=record.safeParse(value);if(!checked.success)return null;const r=checked.data;
 return {id:r.commandId,action:r.input.action,reason:r.input.reason,recordedAt:r.recordedAt};}
// The outer queue has already verified the current lane and exact ticket identity.
export const kitchenDelayJoin=sql`LEFT JOIN LATERAL (SELECT w.data FROM module_workflow_items w
 WHERE w.tenant_id=q.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
 AND w.data->>'stationId'=q.station_id AND w.data->>'drawerId'=q.drawer_id AND w.data->>'orderId'=q.order_id AND w.data->>'lane'=q.lane
 AND w.data->>'ticketRevision'=q.revision::text
 ORDER BY (w.data->>'sequence')::int DESC LIMIT 1) delay ON true`;
export const kitchenDelayReviewJoin=sql`LEFT JOIN LATERAL (SELECT w.data FROM module_workflow_items w
 WHERE w.tenant_id=q.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type=${reviewKind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
 AND w.data->>'stationId'=q.station_id AND w.data->>'drawerId'=q.drawer_id AND w.data->>'orderId'=q.order_id AND w.data->>'lane'=q.lane
 AND w.data->'input'->>'ticketRevision'=q.revision::text AND w.data->'input'->>'delayId'=delay.data->>'commandId'
 ORDER BY w.created_at DESC,w.id DESC LIMIT 1) delay_review ON true`;
async function reviewKitchenDelayIn(tx:Tx,s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:z.infer<typeof kitchenDelayReviewInput>){
  if(!s.manager)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');const st=await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenantId} AND id=${station} FOR UPDATE`);if(!st.rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const m=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
  if(!m||m.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const t=(await tx.execute<{revision:number;eligible:boolean}>(sql`SELECT k.revision,(${activeExpediteTicket}) AS eligible FROM food_register_kitchen_tickets k WHERE k.tenant_id=${s.tenantId} AND k.station_id=${station} AND k.drawer_id=${drawer} AND k.order_id=${order} AND k.lane=${lane} FOR UPDATE OF k`)).rows[0];if(!t)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const base=sql`tenant_id=${s.tenantId} AND module_slug='food-truck-ops' AND deleted_at IS NULL`;
  const previous=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE ${base} AND item_type=${reviewKind} AND id=${input.commandId}`)).rows[0];
  if(previous){const r=reviewDoc.safeParse(previous.data);if(!r.success||previous.actorId!==s.actorId||previous.status!=='recorded'||previous.version!==1||r.data.actorId!==s.actorId||r.data.stationId!==station||r.data.drawerId!==drawer||r.data.orderId!==order||r.data.lane!==lane||JSON.stringify(r.data.input)!==JSON.stringify(input))throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');return {created:false,value:r.data};}
  if(!t.eligible||t.revision!==input.ticketRevision)throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
  const latest=(await tx.execute<{data:unknown}>(sql`SELECT data FROM module_workflow_items WHERE ${base} AND item_type=${kind} AND status='recorded' AND version=1 AND data->>'stationId'=${station} AND data->>'drawerId'=${drawer} AND data->>'orderId'=${order} AND data->>'lane'=${lane} AND data->>'ticketRevision'=${String(t.revision)} ORDER BY (data->>'sequence')::int DESC LIMIT 1`)).rows[0];
  const delay=record.safeParse(latest?.data);if(!delay.success||delay.data.commandId!==input.delayId||delay.data.input.action!=='report')throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
  const exists=await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE ${base} AND item_type=${reviewKind} AND status='recorded' AND version=1 AND data->'input'->>'delayId'=${input.delayId}`);if(exists.rows.length)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
  const data=reviewDoc.parse({actorId:s.actorId,stationId:station,drawerId:drawer,orderId:order,lane,input,recordedAt:new Date().toISOString()});const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${input.commandId},${s.tenantId},${s.actorId},'food-truck-ops',${reviewKind},'Manager reviewed kitchen delay','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(saved.rows.length!==1)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');return {created:true,value:data};
}
export async function reviewKitchenDelay(s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:z.infer<typeof kitchenDelayReviewInput>){
 return db.transaction(tx=>reviewKitchenDelayIn(tx,s,station,lane,drawer,order,input));
}
const batchEntry=z.object({drawerId:id,orderId:id,input:kitchenDelayReviewInput}).strict();
export const kitchenDelayReviewBatchInput=z.object({batchId:id,expectedActorId:id,entries:z.array(batchEntry).min(2).max(12)}).strict()
 .refine(v=>new Set(v.entries.map(e=>e.drawerId+':'+e.orderId)).size===v.entries.length&&new Set(v.entries.map(e=>e.input.commandId)).size===v.entries.length&&new Set(v.entries.map(e=>e.input.delayId)).size===v.entries.length&&!v.entries.some(e=>e.input.commandId===v.batchId));
const batchDoc=z.object({batchId:id,actorId:id,stationId:id,lane:z.enum(['hot','cold']),entries:z.array(batchEntry).min(2).max(12),receipts:z.array(reviewDoc).min(2).max(12)}).strict();
export async function reviewKitchenDelayBatch(s:KitchenScope,station:string,lane:PrepLane,input:z.infer<typeof kitchenDelayReviewBatchInput>){
 return db.transaction(async tx=>{
  if(!s.manager||input.expectedActorId!==s.actorId||!(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenantId} AND id=${station} FOR UPDATE`)).rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const prior=(await tx.execute<{data:unknown;actorId:string;version:number;status:string}>(sql`SELECT data,created_by_user_id AS "actorId",version,status FROM module_workflow_items WHERE id=${input.batchId} AND tenant_id=${s.tenantId} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL`)).rows[0];
  const saved=prior?batchDoc.safeParse(prior.data):null;
  if(prior&&(!saved?.success||prior.actorId!==s.actorId||prior.version!==1||prior.status!=='recorded'||saved.data.actorId!==s.actorId||
   saved.data.batchId!==input.batchId||saved.data.stationId!==station||saved.data.lane!==lane||JSON.stringify(saved.data.entries)!==JSON.stringify(input.entries)))throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
  const receipts:z.infer<typeof reviewDoc>[]=[];
  for(const entry of input.entries){
   const result=await reviewKitchenDelayIn(tx,s,station,lane,entry.drawerId,entry.orderId,entry.input);
   if(result.created===!!prior)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
   receipts.push(result.value);
  }
  const data=batchDoc.parse({batchId:input.batchId,actorId:s.actorId,stationId:station,lane,entries:input.entries,receipts});
  if(prior){
   if(!saved?.success||JSON.stringify(saved.data)!==JSON.stringify(data))throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
   return {created:false,value:data};
  }
  const batch=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${input.batchId},${s.tenantId},${s.actorId},'food-truck-ops',${batchKind},'Manager coordinated native kitchen delays','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);
  if(batch.rows.length!==1)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
  return {created:true,value:data};
 });
}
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
