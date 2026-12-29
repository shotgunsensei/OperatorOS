import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';

const kind='private_food_packing_instruction_v1',id=z.string().uuid().transform(v=>v.toLowerCase());
const bags=z.enum(['standard','separate']),utensils=z.enum(['not_specified','include','omit']);
export const packingInput=z.object({expectedActorId:id,expectedRevision:z.number().int().min(0).max(2147483646),bags,utensils,reviewed:z.literal(true)}).strict();
const record=z.object({commandId:id,actorId:id,stationId:id,drawerId:id,orderId:id,receiptId:id,revision:z.number().int().positive(),input:packingInput,recordedAt:z.string().datetime()}).strict();
type Scope={tenant:string;station:string;drawer:string;receipt:string;actor:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row={data:unknown;actorId:string;status:string;version:number};
export class PackingError extends Error{constructor(readonly code:'PACKING_NOT_FOUND'|'PACKING_CHANGED'|'PACKING_CONFLICT'){super(code);}}
const missing=()=>new PackingError('PACKING_NOT_FOUND'),changed=()=>new PackingError('PACKING_CHANGED'),conflict=()=>new PackingError('PACKING_CONFLICT');
function decode(row:Row){
 const r=record.safeParse(row.data);if(!r.success||row.actorId!==r.data.actorId||r.data.input.expectedActorId!==r.data.actorId||row.status!=='recorded'||row.version!==1||r.data.revision!==r.data.input.expectedRevision+1)throw changed();return r.data;
}
// Manager expo joins the same exact paid receipt, never free text or customer
// identity. The frozen quote and all cash amounts are untouched.
export const expoPackingEvidence=sql`(SELECT jsonb_build_object('data',w.data,'actorId',w.created_by_user_id,'status',w.status,'version',w.version)
 FROM module_workflow_items w WHERE w.tenant_id=d.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type=${kind} AND w.deleted_at IS NULL
 AND w.data->>'stationId'=d.station_id AND w.data->>'drawerId'=d.id AND w.data->>'orderId'=o.id AND w.data->>'receiptId'=p.receipt_id
 ORDER BY (w.data->>'revision')::int DESC LIMIT 1)`;
export function projectPacking(value:unknown,scope:{stationId:string;drawerId:string;orderId:string;receiptId:string}){
 if(value===null||value===undefined)return null;
 const r=decode(value as Row);
 if(r.stationId!==scope.stationId||r.drawerId!==scope.drawerId||r.orderId!==scope.orderId||r.receiptId!==scope.receiptId)throw changed();
 return {revision:r.revision,bags:r.input.bags,utensils:r.input.utensils,recordedAt:r.recordedAt};
}
async function authorize(tx:Tx,s:Scope,write:boolean){
 const st=await tx.execute(sql`SELECT 1 FROM food_register_stations st JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
 JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
 WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND st.cashier_id=${s.actor} AND m.role IN ('owner','admin','member')
 ${write?sql`FOR UPDATE OF st FOR SHARE OF m,u`:sql`FOR SHARE OF st,m,u`}`);
 if(!st.rows.length)throw missing();
 const drawer=await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${s.drawer} AND cashier_id=${s.actor}
 ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`);
 if(!drawer.rows.length)throw missing();
}
async function source(tx:Tx,s:Scope){
 const rows=(await tx.execute<{orderId:string;eligible:boolean}>(sql`SELECT o.id AS "orderId",(
 d.closed_at IS NULL AND p.posted_at>statement_timestamp()-interval '24 hours' AND p.receipt_quote=o.quote
 AND EXISTS(SELECT 1 FROM food_register_kitchen_tickets k WHERE k.tenant_id=d.tenant_id AND k.station_id=d.station_id AND k.drawer_id=d.id AND k.order_id=o.id AND k.offline_recovery_state IS NULL)
 AND NOT EXISTS(SELECT 1 FROM food_register_kitchen_tickets k WHERE k.tenant_id=d.tenant_id AND k.station_id=d.station_id AND k.drawer_id=d.id AND k.order_id=o.id AND k.offline_recovery_state IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM food_register_cash_refunds f WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id)
 AND NOT EXISTS(SELECT 1 FROM food_register_pickup_display e WHERE e.tenant_id=p.tenant_id AND e.station_id=d.station_id AND e.receipt_id=p.receipt_id AND e.terminal_action IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=d.tenant_id AND w.module_slug='food-truck-ops' AND w.item_type='private_food_expo_assembly_v1' AND w.deleted_at IS NULL AND w.data->>'receiptId'=p.receipt_id AND w.data->>'stationId'=d.station_id AND w.data->>'drawerId'=d.id AND w.data->>'orderId'=o.id)
 ) AS eligible
 FROM food_register_drawers d JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
 JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
 WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${s.drawer} AND o.station_id=d.station_id AND p.receipt_id=${s.receipt} AND o.remaining_cents=0 AND o.voided_at IS NULL LIMIT 2`)).rows;
 if(rows.length!==1)throw missing();return rows[0];
}
async function latest(tx:Tx,s:Scope,order:string){
 const row=(await tx.execute<Row>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
 WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer} AND data->>'orderId'=${order} AND data->>'receiptId'=${s.receipt}
 ORDER BY (data->>'revision')::int DESC LIMIT 1`)).rows[0];
 return row?decode(row):null;
}
export async function readPacking(s:Scope){
 return db.transaction(async tx=>{await authorize(tx,s,false);const current=await source(tx,s),prior=await latest(tx,s,current.orderId);
  return {stationId:s.station,drawerId:s.drawer,receiptId:s.receipt,orderId:current.orderId,currentActorId:s.actor,canEdit:current.eligible,current:prior?{revision:prior.revision,bags:prior.input.bags,utensils:prior.input.utensils,recordedAt:prior.recordedAt}:null};});
}
export async function recordPacking(s:Scope,commandId:string,input:z.infer<typeof packingInput>){
 return db.transaction(async tx=>{
  await authorize(tx,s,true);if(input.expectedActorId!==s.actor)throw missing();
  const current=await source(tx,s);
  const row=(await tx.execute<Row>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(row){const r=decode(row);if(r.commandId!==commandId||r.actorId!==s.actor||r.stationId!==s.station||r.drawerId!==s.drawer||r.receiptId!==s.receipt||r.orderId!==current.orderId||JSON.stringify(r.input)!==JSON.stringify(input))throw conflict();return {created:false,value:r};}
  const prior=await latest(tx,s,current.orderId);
  if(!current.eligible||(prior?.revision??0)!==input.expectedRevision||prior?.input.bags===input.bags&&prior.input.utensils===input.utensils)throw changed();
  const data=record.parse({commandId,actorId:s.actor,stationId:s.station,drawerId:s.drawer,orderId:current.orderId,receiptId:s.receipt,revision:input.expectedRevision+1,input,recordedAt:new Date().toISOString()});
  const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private paid order packing instruction','recorded',${JSON.stringify(data)}::jsonb,1)
   ON CONFLICT DO NOTHING RETURNING id`);
  if(saved.rows.length!==1)throw conflict();return {created:true,value:data};
 });
}
