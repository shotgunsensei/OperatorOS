import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {readLockedPickupCapacity,type PickupPlanningScope as Scope,type PickupPlanningTransaction as Tx} from './food-pickup-capacity.js';
import {readPickupMenuInTransaction} from './food-pickup-menu.js';
import {registerMenuDefinition} from './food-register-menu.js';
import {stationHasOfflineHold} from './food-register-offline-hold.js';

const instant=z.string().refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);
const item=z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
export const nativePosCapInput=z.object({menuId:z.string().uuid().transform(v=>v.toLowerCase()),planRevision:z.number().int().min(1).max(2147483647),
 itemId:item,quantity:z.number().int().min(0).max(10000),windowStart:instant,windowEnd:instant,confirmNativeEnforcement:z.literal(true),expectedActorId:z.string().uuid().optional()}).strict();
type Input=z.infer<typeof nativePosCapInput>;
type Cap=Omit<Input,'confirmNativeEnforcement'|'expectedActorId'>&{id:string;stopId:string;stationId:string;actor:string|null};
type OrderScope={tenant:string;drawer:string;station:string;menu:string;order:string;
 stopMenu?:{stopId:string;planRevision:number;windowStart:string;windowEnd:string};lines:{itemId:string;variantId:string;quantity:number}[]};
export class NativePosCapError extends Error {
 constructor(readonly code:'NATIVE_POS_CAP_CONFLICT'|'NATIVE_POS_CAP_SCOPE'|'NATIVE_POS_CAP_PRIOR_ORDERS'|'NATIVE_POS_CAP_OFFLINE'|'NATIVE_POS_CAP_DISABLED'|'NATIVE_POS_CAP_ADJUSTMENT_CHANGED'|'NATIVE_POS_CAP_ADJUSTMENT_LIMIT'|'REGISTER_NATIVE_CAP_SCOPE'|'REGISTER_NATIVE_CAPACITY'){super(code);}
}
const refuse=(c:NativePosCapError['code'])=>new NativePosCapError(c);
export const nativePosCapsEnabled=()=>process.env.OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED==='1';
export async function ensureFoodNativePosCaps(pool:Pick<Pool,'query'>=databasePool){
 await pool.query(`CREATE TABLE IF NOT EXISTS food_native_pos_stock_caps(
  tenant_id varchar(36) NOT NULL,id uuid NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,
  plan_revision integer NOT NULL,menu_id varchar(36) NOT NULL,item_id varchar(48) NOT NULL,quantity integer NOT NULL,
  window_start timestamptz NOT NULL,window_end timestamptz NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,id),
  CONSTRAINT native_pos_cap_scope_uq UNIQUE(tenant_id,stop_id,station_id,plan_revision,menu_id,item_id),
  CONSTRAINT native_pos_cap_review_fk FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision)
    REFERENCES food_pickup_menu_reviews(tenant_id,stop_id,station_id,plan_revision) ON DELETE CASCADE,
  CONSTRAINT native_pos_cap_menu_fk FOREIGN KEY(tenant_id,station_id,menu_id)
    REFERENCES food_register_menus(tenant_id,station_id,id) ON DELETE CASCADE,
  CONSTRAINT native_pos_cap_facts_ck CHECK(quantity BETWEEN 0 AND 10000 AND plan_revision>0 AND window_start<window_end AND item_id ~ '^[A-Za-z0-9_-]{1,48}$')
 );
 CREATE INDEX IF NOT EXISTS native_pos_cap_station_window_idx ON food_native_pos_stock_caps(tenant_id,station_id,window_start,window_end);
 CREATE TABLE IF NOT EXISTS food_native_pos_stock_admissions(
  tenant_id varchar(36) NOT NULL,cap_id uuid NOT NULL,drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 5000),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,cap_id,drawer_id,order_id),
  CONSTRAINT native_pos_admission_cap_fk FOREIGN KEY(tenant_id,cap_id) REFERENCES food_native_pos_stock_caps(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT native_pos_admission_order_fk FOREIGN KEY(tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE
 );`);
}
export async function verifyFoodNativePosCaps(pool:Pick<Pool,'query'>=databasePool){
 const row=(await pool.query<{ok:boolean}>(`SELECT
  (SELECT count(*)=10 FROM pg_constraint WHERE conrelid IN(to_regclass('food_native_pos_stock_caps'),to_regclass('food_native_pos_stock_admissions'))
     AND contype IN ('p','u','f','c') AND convalidated)
  AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('native_pos_cap_station_window_idx') AND indisvalid) AS ok`)).rows[0];
 if(!row?.ok)throw Error('Database release verification failed: native POS stock limits');
}
const capFields=sql`id,stop_id AS "stopId",station_id AS "stationId",plan_revision AS "planRevision",menu_id AS "menuId",item_id AS "itemId",
 quantity,window_start AS "windowStart",window_end AS "windowEnd",actor_id AS actor`;
type Stored=Omit<Cap,'windowStart'|'windowEnd'>&{windowStart:Date|string;windowEnd:Date|string};
const capWire=({actor:_,...c}:Stored)=>({...c,windowStart:new Date(c.windowStart).toISOString(),windowEnd:new Date(c.windowEnd).toISOString()});
async function basis(tx:Tx,s:Scope){
 const r=await readPickupMenuInTransaction(tx,s);
 if(r.status!=='reviewed'||!r.menu||!r.windowStart||!r.windowEnd)throw refuse('NATIVE_POS_CAP_SCOPE');
 const row=(await tx.execute<{definition:unknown}>(sql`SELECT definition FROM food_register_menus
 WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${r.menu.id}`)).rows[0];
 if(!row)throw refuse('NATIVE_POS_CAP_SCOPE');
 return {menuId:r.menu.id,planRevision:r.planRevision,windowStart:r.windowStart,windowEnd:r.windowEnd,
 items:registerMenuDefinition.parse(row.definition).items.map(i=>({id:i.id,name:i.name}))};
}
export async function readNativePosCaps(s:Scope){
 if(!s.manager)throw refuse('NATIVE_POS_CAP_SCOPE');
 return db.transaction(async tx=>{
  const current=await basis(tx,s);
  const caps=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND stop_id=${s.stop}
    AND station_id=${s.station} ORDER BY created_at,item_id`)).rows.map(capWire);
  return {...current,stopId:s.stop,stationId:s.station,actorId:s.actor,activationEnabled:nativePosCapsEnabled(),caps};
 });
}
async function lockNativePosScope(tx:Tx,s:Scope){
 if(!s.manager)throw refuse('NATIVE_POS_CAP_SCOPE');
 await readLockedPickupCapacity(tx,s,true);
 await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant}
   AND id=${s.station} FOR NO KEY UPDATE`);
}
// Original activation evidence is independent of the current service-window revision.
export async function readNativePosCapReceipt(s:Scope,commandId:string){
 if(!s.manager)return null;
 const row=(await db.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps
  WHERE tenant_id=${s.tenant} AND id=${commandId}::uuid AND stop_id=${s.stop} AND station_id=${s.station} AND actor_id=${s.actor}`)).rows[0];
 return row?{actorId:s.actor,cap:capWire(row)}:null;
}
export async function activateNativePosCap(s:Scope,commandId:string,input:Input){
 return db.transaction(async tx=>{await lockNativePosScope(tx,s);return activateNativePosCapInTransaction(tx,s,commandId,input);});
}
async function activateNativePosCapInTransaction(tx:Tx,s:Scope,commandId:string,input:Input,replayOnly=false){
  if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw refuse('NATIVE_POS_CAP_CONFLICT');
  const prior=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND id=${commandId}::uuid`)).rows[0];
  if(prior){
   const value=capWire(prior);
   if(prior.actor!==s.actor||prior.stopId!==s.stop||prior.stationId!==s.station||value.menuId!==input.menuId||value.itemId!==input.itemId||
    value.planRevision!==input.planRevision||value.quantity!==input.quantity||value.windowStart!==input.windowStart||value.windowEnd!==input.windowEnd)throw refuse('NATIVE_POS_CAP_CONFLICT');
   return {created:false,value};
  }
  if(replayOnly)throw refuse('NATIVE_POS_CAP_CONFLICT');
  if(!nativePosCapsEnabled())throw refuse('NATIVE_POS_CAP_DISABLED');
  const current=await basis(tx,s);
  if(current.menuId!==input.menuId||current.planRevision!==input.planRevision||current.windowStart!==input.windowStart||current.windowEnd!==input.windowEnd||
   !current.items.some(i=>i.id===input.itemId))throw refuse('NATIVE_POS_CAP_SCOPE');
  const valid=(await tx.execute<{ok:boolean}>(sql`SELECT ${input.windowStart}::timestamptz<=statement_timestamp() AND ${input.windowEnd}::timestamptz>statement_timestamp() AS ok`)).rows[0];
  if(!valid?.ok)throw refuse('NATIVE_POS_CAP_SCOPE');
  if(await stationHasOfflineHold(tx,s.tenant,s.station))throw refuse('NATIVE_POS_CAP_OFFLINE');
  // No automatic conversion of an observation, old planning claim, held order or prior sale.
  // All older unpaid tickets for this item, and all sales inside this window, must be resolved before activation.
  const priorOrders=await tx.execute(sql`SELECT 1 FROM food_register_orders o
   WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station} AND o.voided_at IS NULL
     AND (o.remaining_cents>0 OR o.created_at>=${input.windowStart}::timestamptz OR EXISTS(
       SELECT 1 FROM food_register_cash_postings cash WHERE cash.tenant_id=o.tenant_id AND cash.drawer_id=o.drawer_id AND cash.order_id=o.id
       AND cash.posted_at>=${input.windowStart}::timestamptz))
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(o.quote->'lines','[]'::jsonb)) item WHERE item->>'itemId'=${input.itemId}) LIMIT 1`);
  if(priorOrders.rows.length)throw refuse('NATIVE_POS_CAP_PRIOR_ORDERS');
  const overlapping=await tx.execute(sql`SELECT 1 FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND station_id=${s.station}
   AND item_id=${input.itemId} AND window_start<${input.windowEnd}::timestamptz AND window_end>${input.windowStart}::timestamptz LIMIT 1`);
  if(overlapping.rows.length)throw refuse('NATIVE_POS_CAP_CONFLICT');
  const saved=(await tx.execute<Stored>(sql`INSERT INTO food_native_pos_stock_caps(tenant_id,id,stop_id,station_id,plan_revision,menu_id,item_id,quantity,window_start,window_end,actor_id)
   VALUES(${s.tenant},${commandId}::uuid,${s.stop},${s.station},${input.planRevision},${input.menuId},${input.itemId},${input.quantity},${input.windowStart}::timestamptz,${input.windowEnd}::timestamptz,${s.actor})
   ON CONFLICT DO NOTHING RETURNING ${capFields}`)).rows[0];
  if(!saved)throw refuse('NATIVE_POS_CAP_CONFLICT');
  return {created:true,value:capWire(saved)};
}
const adjustmentKind='private_food_native_pos_cap_adjustment_v1';
const uid=z.string().uuid(),quantity=z.number().int().min(0).max(10000),hash=z.string().regex(/^[a-f0-9]{64}$/);
export const nativePosCapAdjustmentInput=z.object({basis:hash,direction:z.enum(['add','remove']),units:quantity.min(1),
 reason:z.string().trim().min(5).max(240),confirmed:z.literal(true)}).strict();
type AdjustmentInput=z.infer<typeof nativePosCapAdjustmentInput>;
const adjustment=z.object({capId:uid,stopId:uid,stationId:uid,menuId:uid,itemId:item,revision:z.number().int().min(1).max(100),previousId:uid.nullable(),
 basis:hash,direction: nativePosCapAdjustmentInput.shape.direction,units:quantity.min(1),reason:nativePosCapAdjustmentInput.shape.reason,
 before:quantity,after:quantity,used:quantity,actorId:uid,recordedAt:instant}).strict();
type StoredAdjustment=z.infer<typeof adjustment>;
type AdjustmentRow={id:string;actorId:string|null;status:string;version:number;data:unknown};
const adjustmentFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
const adjustmentScope=(tenant:string)=>sql`tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${adjustmentKind} AND deleted_at IS NULL`;
const wireAdjustment=(r:AdjustmentRow)=>{
 const a=adjustment.safeParse(r.data);
 if(!a.success||!uid.safeParse(r.id).success||r.actorId!==a.data.actorId||r.status!=='recorded'||r.version!==1)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
 return {id:r.id,...a.data};
};
async function capUsage(tx:Tx,tenant:string,capId:string){
 const used=(await tx.execute<{quantity:number}>(sql`SELECT coalesce(sum(a.quantity),0)::int AS quantity
    FROM food_native_pos_stock_admissions a JOIN food_register_orders o ON o.tenant_id=a.tenant_id AND o.drawer_id=a.drawer_id AND o.id=a.order_id
    WHERE a.tenant_id=${tenant} AND a.cap_id=${capId}::uuid AND
     (o.voided_at IS NULL OR EXISTS(SELECT 1 FROM food_register_cash_postings cash WHERE cash.tenant_id=o.tenant_id AND cash.drawer_id=o.drawer_id AND cash.order_id=o.id))`)).rows[0]?.quantity;
 if(used===undefined||!quantity.safeParse(used).success)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
 return used;
}
async function effectiveAllowance(tx:Tx,tenant:string,c:ReturnType<typeof capWire>){
 const raw=(await tx.execute<AdjustmentRow>(sql`SELECT ${adjustmentFields} FROM module_workflow_items WHERE ${adjustmentScope(tenant)} AND data->>'capId'=${c.id} LIMIT 101`)).rows;
 if(raw.length>100)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
 const events=raw.map(wireAdjustment).sort((a,b)=>a.revision-b.revision);
 let effective=c.quantity,previousId:string|null=null;
 for(let i=0;i<events.length;i++){
  const a=events[i];
  if(a.capId!==c.id||a.stopId!==c.stopId||a.stationId!==c.stationId||a.menuId!==c.menuId||a.itemId!==c.itemId||a.revision!==i+1||
    a.previousId!==previousId||a.before!==effective||a.after!==a.before+(a.direction==='add'?a.units:-a.units)||a.used>a.before||a.used>a.after)
    throw refuse('REGISTER_NATIVE_CAP_SCOPE');
  effective=a.after;previousId=a.id;
 }
 return {effective,events,previousId};
}
async function exactCap(tx:Tx,s:Scope,capId:string){
 const row=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND id=${capId}::uuid
  AND station_id=${s.station} AND stop_id=${s.stop}`)).rows[0];
 if(!row)throw refuse('NATIVE_POS_CAP_SCOPE');return capWire(row);
}
async function adjustmentBasis(tx:Tx,s:Scope,c:ReturnType<typeof capWire>){
 const current=await basis(tx,s);
 const active=(await tx.execute<{ok:boolean}>(sql`SELECT (${c.windowStart}::timestamptz<=statement_timestamp() AND ${c.windowEnd}::timestamptz>statement_timestamp())::boolean AS ok`)).rows[0]?.ok;
 const exact=current.menuId===c.menuId&&current.planRevision===c.planRevision&&current.windowStart===c.windowStart&&current.windowEnd===c.windowEnd&&current.items.some(i=>i.id===c.itemId);
 const allowance=await effectiveAllowance(tx,s.tenant,c),used=await capUsage(tx,s.tenant,c.id);
 if(used>allowance.effective)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
 const offline=await stationHasOfflineHold(tx,s.tenant,s.station);
 const token=createHash('sha256').update(JSON.stringify([c.id,c.stationId,c.stopId,c.menuId,c.itemId,c.quantity,c.windowStart,c.windowEnd,allowance.effective,allowance.previousId,used])).digest('hex');
 return {cap:c,basis:token,effective:allowance.effective,used,remaining:allowance.effective-used,events:allowance.events,
  adjustmentEnabled:nativePosCapsEnabled()&&!!active&&exact&&!offline&&allowance.events.length<100};
}
export async function readNativePosCapAdjustment(s:Scope,capId:string){
 if(!s.manager)throw refuse('NATIVE_POS_CAP_SCOPE');
 return db.transaction(async tx=>{await readLockedPickupCapacity(tx,s,false);return adjustmentBasis(tx,s,await exactCap(tx,s,capId));});
}
export async function adjustNativePosCap(s:Scope,capId:string,commandId:string,input:AdjustmentInput){
 return db.transaction(async tx=>{await lockNativePosScope(tx,s);return adjustNativePosCapInTransaction(tx,s,capId,commandId,input);});
}
async function adjustNativePosCapInTransaction(tx:Tx,s:Scope,capId:string,commandId:string,input:AdjustmentInput,replayOnly=false){
  const c=await exactCap(tx,s,capId);
  const prior=(await tx.execute<AdjustmentRow>(sql`SELECT ${adjustmentFields} FROM module_workflow_items WHERE ${adjustmentScope(s.tenant)} AND id=${commandId}`)).rows[0];
  if(prior){const a=wireAdjustment(prior);if(a.capId!==capId||a.stationId!==s.station||a.stopId!==s.stop||a.actorId!==s.actor||a.basis!==input.basis||
    a.direction!==input.direction||a.units!==input.units||a.reason!==input.reason)throw refuse('NATIVE_POS_CAP_CONFLICT');return {created:false,value:a};}
  if(replayOnly)throw refuse('NATIVE_POS_CAP_CONFLICT');
  if(!nativePosCapsEnabled())throw refuse('NATIVE_POS_CAP_DISABLED');
  const before=await adjustmentBasis(tx,s,c);
  if(!before.adjustmentEnabled||before.basis!==input.basis)throw refuse('NATIVE_POS_CAP_ADJUSTMENT_CHANGED');
  // Only newly observed added or removed uncommitted units; never set an absolute stock count.
  // Existing cash/void may change held to paid or release a unit, but cannot create a new admission under the station lock.
  const after=before.effective+(input.direction==='add'?input.units:-input.units);
  if(after<before.used||after>10000)throw refuse('NATIVE_POS_CAP_ADJUSTMENT_LIMIT');
  const data:StoredAdjustment={capId,stopId:s.stop,stationId:s.station,menuId:c.menuId,itemId:c.itemId,revision:before.events.length+1,
    previousId:before.events.at(-1)?.id??null,basis:input.basis,direction:input.direction,units:input.units,reason:input.reason,
    before:before.effective,after,used:before.used,actorId:s.actor,recordedAt:new Date().toISOString()};
  const saved=(await tx.execute<AdjustmentRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${adjustmentKind},'Private native stock limit adjustment','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${adjustmentFields}`)).rows[0];
  if(!saved)throw refuse('NATIVE_POS_CAP_CONFLICT');return {created:true,value:wireAdjustment(saved)};
}

/** Bulk actions keep the original native per-item rows and admission lock.
 * A private immutable batch reference ties all child IDs to one reviewed command. */
const batchKind='private_food_native_pos_cap_batch_v1';
export const nativePosCapBatchInput=nativePosCapInput.omit({itemId:true,quantity:true,expectedActorId:true}).extend({
  items:z.array(z.object({itemId:item,quantity}).strict()).min(2).max(20)
    .refine(v=>new Set(v.map(i=>i.itemId)).size===v.length).transform(v=>[...v].sort((a,b)=>a.itemId.localeCompare(b.itemId)))
}).strict();
export const nativePosAdjustmentBatchInput=z.object({confirmed:z.literal(true),reason:nativePosCapAdjustmentInput.shape.reason,
  items:z.array(nativePosCapAdjustmentInput.pick({basis:true,direction:true,units:true}).extend({capId:uid}).strict()).min(2).max(20)
    .refine(v=>new Set(v.map(i=>i.capId)).size===v.length).transform(v=>[...v].sort((a,b)=>a.capId.localeCompare(b.capId)))
}).strict();
const batchDoc=z.object({stationId:uid,stopId:uid,actorId:uid,operation:z.enum(['activate','adjust']),inputHash:hash,
  childIds:z.array(uid).min(2).max(20),recordedAt:instant}).strict();
const childId=(s:Scope,batchId:string,operation:'activate'|'adjust',key:string)=>{
 const bytes=createHash('sha256').update(JSON.stringify(['food-native-pos-cap-batch-v1',s.tenant,s.station,s.stop,s.actor,batchId,operation,key])).digest().subarray(0,16);
 bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const h=bytes.toString('hex');return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
};
async function readBatch(tx:Tx,s:Scope,id:string,operation:'activate'|'adjust',input:unknown,children:string[]){
 const inputHash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
 const row=(await tx.execute<AdjustmentRow>(sql`SELECT ${adjustmentFields} FROM module_workflow_items
   WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL AND id=${id}`)).rows[0];
 if(row){
  const parsed=batchDoc.safeParse(row.data);
  if(!parsed.success||row.status!=='recorded'||row.version!==1||row.actorId!==s.actor||parsed.data.actorId!==s.actor||
    parsed.data.stopId!==s.stop||parsed.data.stationId!==s.station||parsed.data.operation!==operation||parsed.data.inputHash!==inputHash||
    JSON.stringify(parsed.data.childIds)!==JSON.stringify(children))throw refuse('NATIVE_POS_CAP_CONFLICT');
  return {replay:true,data:parsed.data};
 }
 return {replay:false,data:{stationId:s.station,stopId:s.stop,actorId:s.actor,operation,inputHash,childIds:children,recordedAt:new Date().toISOString()}};
}
async function persistBatch(tx:Tx,s:Scope,id:string,data:z.infer<typeof batchDoc>){
 const saved=(await tx.execute<AdjustmentRow>(sql`INSERT INTO module_workflow_items
   (id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${batchKind},'Private native stock allowance batch','recorded',${JSON.stringify(data)}::jsonb,1)
   ON CONFLICT DO NOTHING RETURNING ${adjustmentFields}`)).rows[0];
 if(!saved)throw refuse('NATIVE_POS_CAP_CONFLICT');
}
export async function activateNativePosCapBatch(s:Scope,id:string,input:z.infer<typeof nativePosCapBatchInput>){
 return db.transaction(async tx=>{
  await lockNativePosScope(tx,s);
  const children=input.items.map(row=>childId(s,id,'activate',row.itemId)),batch=await readBatch(tx,s,id,'activate',input,children);
  const {items,...common}=input,caps=[];
  for(const [index,row] of items.entries()){
   const result=await activateNativePosCapInTransaction(tx,s,children[index],{...common,...row},batch.replay);
   if(result.created===batch.replay)throw refuse('NATIVE_POS_CAP_CONFLICT');caps.push(result.value);
  }
  if(!batch.replay)await persistBatch(tx,s,id,batch.data);
  return {created:!batch.replay,value:{batchId:id,stopId:s.stop,stationId:s.station,recordedAt:batch.data.recordedAt,caps}};
 });
}
export async function adjustNativePosCapBatch(s:Scope,id:string,input:z.infer<typeof nativePosAdjustmentBatchInput>){
 return db.transaction(async tx=>{
  await lockNativePosScope(tx,s);
  const children=input.items.map(row=>childId(s,id,'adjust',row.capId)),batch=await readBatch(tx,s,id,'adjust',input,children),adjustments=[];
  for(const [index,row] of input.items.entries()){
   const {capId,...change}=row;
   const result=await adjustNativePosCapInTransaction(tx,s,capId,children[index],{...change,reason:input.reason,confirmed:true},batch.replay);
   if(result.created===batch.replay)throw refuse('NATIVE_POS_CAP_CONFLICT');adjustments.push(result.value);
  }
  if(!batch.replay)await persistBatch(tx,s,id,batch.data);
  return {created:!batch.replay,value:{batchId:id,stopId:s.stop,stationId:s.station,recordedAt:batch.data.recordedAt,adjustments}};
 });
}

// Legacy isolated unit fixtures may lack the additive tables. The full v138
// runtime always verifies both tables before serving; opt-in cannot run without them.
async function capTables(tx:Tx){
 const exists=(await tx.execute<{present:boolean;admissions:boolean}>(sql`SELECT to_regclass('food_native_pos_stock_caps') IS NOT NULL AS present,
 to_regclass('food_native_pos_stock_admissions') IS NOT NULL AS admissions`)).rows[0];
 if(!exists?.present&&!exists?.admissions&&!nativePosCapsEnabled())return false;
 if(!exists?.present||!exists?.admissions)throw Error('Native POS cap schema unavailable');
 return true;
}
export async function hasNativePosCapWindow(tx:Tx,tenant:string,station:string){
 if(!await capTables(tx))return false;
 return (await tx.execute(sql`SELECT 1 FROM food_native_pos_stock_caps WHERE tenant_id=${tenant} AND station_id=${station}
    AND window_end>statement_timestamp() LIMIT 1`)).rows.length>0;
}
// Called only under the station row lock in the order admission transaction,
// after exact menu+variant validation, after order INSERT (FK), before commit.
// Flag disables NEW cap activation, never existing-cap admission protection.
export async function recordNativePosAdmissions(tx:Tx,s:OrderScope){
 if(!await capTables(tx))return;
 const caps=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND station_id=${s.station}
  AND window_start<=(SELECT created_at FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${s.order})
  AND window_end>(SELECT created_at FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${s.order})
  AND item_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(s.lines.map(i=>i.itemId))}::jsonb)) ORDER BY item_id`)).rows;
 for(const cap of caps){
  const c=capWire(cap),stop=s.stopMenu;
  if(!stop||c.menuId!==s.menu||c.stopId!==stop.stopId||c.planRevision!==stop.planRevision||
    c.windowStart!==stop.windowStart||c.windowEnd!==stop.windowEnd)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
  const qty=s.lines.filter(i=>i.itemId===c.itemId).reduce((sum,i)=>sum+i.quantity,0);
  const allowance=await effectiveAllowance(tx,s.tenant,c),used=await capUsage(tx,s.tenant,c.id);
  if(qty+used>allowance.effective)throw refuse('REGISTER_NATIVE_CAPACITY');
  await tx.execute(sql`INSERT INTO food_native_pos_stock_admissions(tenant_id,cap_id,drawer_id,order_id,quantity)
    VALUES(${s.tenant},${c.id}::uuid,${s.drawer},${s.order},${qty})`);
 }
}

// Aggregate exact stock cap facts. Caller must already authenticate and validate the selected stop.
export async function readNativePosCapSnapshot(tx:Tx,s:{tenant:string;station:string},stop:{stopId:string;menuId:string;planRevision:number;windowStart:string;windowEnd:string}){
  if(!await capTables(tx))return null;
  const current=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND station_id=${s.station}
    AND window_start<=statement_timestamp() AND window_end>statement_timestamp() ORDER BY item_id LIMIT 101`)).rows.map(capWire);
  if(current.length>100||new Set(current.map(c=>c.itemId)).size!==current.length||
    current.some(c=>c.stopId!==stop.stopId||c.menuId!==stop.menuId||c.planRevision!==stop.planRevision||c.windowStart!==stop.windowStart||c.windowEnd!==stop.windowEnd))
    return null;
  const caps=[];
  for(const c of current){
   const allowance=await effectiveAllowance(tx,s.tenant,c),used=await capUsage(tx,s.tenant,c.id);
   if(used>allowance.effective)throw refuse('REGISTER_NATIVE_CAP_SCOPE');
   caps.push({itemId:c.itemId,allowance:allowance.effective,used,remaining:allowance.effective-used});
  }
  return caps;
}
