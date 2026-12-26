import type {Pool} from 'pg';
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
 itemId:item,quantity:z.number().int().min(0).max(10000),windowStart:instant,windowEnd:instant,confirmNativeEnforcement:z.literal(true)}).strict();
type Input=z.infer<typeof nativePosCapInput>;
type Cap=Omit<Input,'confirmNativeEnforcement'>&{id:string;stopId:string;stationId:string;actor:string|null};
type OrderScope={tenant:string;drawer:string;station:string;menu:string;order:string;
 stopMenu?:{stopId:string;planRevision:number;windowStart:string;windowEnd:string};lines:{itemId:string;variantId:string;quantity:number}[]};
export class NativePosCapError extends Error {
 constructor(readonly code:'NATIVE_POS_CAP_CONFLICT'|'NATIVE_POS_CAP_SCOPE'|'NATIVE_POS_CAP_PRIOR_ORDERS'|'NATIVE_POS_CAP_OFFLINE'|'NATIVE_POS_CAP_DISABLED'|'REGISTER_NATIVE_CAP_SCOPE'|'REGISTER_NATIVE_CAPACITY'){super(code);}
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
  return {...current,stopId:s.stop,stationId:s.station,activationEnabled:nativePosCapsEnabled(),caps};
 });
}
export async function activateNativePosCap(s:Scope,commandId:string,input:Input){
 if(!s.manager)throw refuse('NATIVE_POS_CAP_SCOPE');
 return db.transaction(async tx=>{
  await readLockedPickupCapacity(tx,s,true);
  await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant}
   AND id=${s.station} FOR NO KEY UPDATE`);
  const prior=(await tx.execute<Stored>(sql`SELECT ${capFields} FROM food_native_pos_stock_caps WHERE tenant_id=${s.tenant} AND id=${commandId}::uuid`)).rows[0];
  if(prior){
   const value=capWire(prior);
   if(prior.actor!==s.actor||prior.stopId!==s.stop||prior.stationId!==s.station||value.menuId!==input.menuId||value.itemId!==input.itemId||
    value.planRevision!==input.planRevision||value.quantity!==input.quantity||value.windowStart!==input.windowStart||value.windowEnd!==input.windowEnd)throw refuse('NATIVE_POS_CAP_CONFLICT');
   return {created:false,value};
  }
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
  const used=(await tx.execute<{quantity:number}>(sql`SELECT coalesce(sum(a.quantity),0)::int AS quantity
    FROM food_native_pos_stock_admissions a JOIN food_register_orders o ON o.tenant_id=a.tenant_id AND o.drawer_id=a.drawer_id AND o.id=a.order_id
    WHERE a.tenant_id=${s.tenant} AND a.cap_id=${c.id}::uuid AND
     (o.voided_at IS NULL OR EXISTS(SELECT 1 FROM food_register_cash_postings cash WHERE cash.tenant_id=o.tenant_id AND cash.drawer_id=o.drawer_id AND cash.order_id=o.id))`)).rows[0];
  if(!used||qty+used.quantity>c.quantity)throw refuse('REGISTER_NATIVE_CAPACITY');
  await tx.execute(sql`INSERT INTO food_native_pos_stock_admissions(tenant_id,cap_id,drawer_id,order_id,quantity)
    VALUES(${s.tenant},${c.id}::uuid,${s.drawer},${s.order},${qty})`);
 }
}
