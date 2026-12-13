import {sql} from 'drizzle-orm';
import type {Pool} from 'pg';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {stationHasOfflineHold} from './food-register-offline-hold.js';
import {disposablePilotDatabase} from './food-register-offline.js';

const id=z.string().uuid().refine(v=>v===v.toLowerCase());
const key=z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const version=z.number().int().min(1).max(2147483646);
const cancellation=z.object({commandId:id,policyId:id,cartId:id,reservationCommandId:id,expectedRevision:version,
  quantity:z.number().int().min(1).max(100)}).strict();
const command=z.object({commandId:id,cartId:id,policyId:id,menuId:id,itemId:key,variantId:key,
  countRevision:version,recipeId:id,recipeRevision:version,expectedRevision:z.number().int().min(0).max(2147483646),
  quantity:z.number().int().min(1).max(100),ingredients:z.array(z.object({id,revision:version,
    unit:z.enum(['g','mL','each'])}).strict()).min(1).max(25)}).strict()
  .refine(v=>new Set(v.ingredients.map(i=>i.id)).size===v.ingredients.length);
export type CountedCartProofCommand=z.infer<typeof command>;
type Scope={tenant:string;actor:string;drawer:string};

export async function ensureFoodCountedCartProof(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS food_counted_cart_proof (
    tenant_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,policy_id uuid NOT NULL,drawer_id varchar(36) NOT NULL,
    cart_id uuid NOT NULL, revision integer NOT NULL, command_id uuid NOT NULL, quantity integer NOT NULL,
    basis jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,station_id,policy_id,cart_id,revision),
    UNIQUE(tenant_id,station_id,policy_id,command_id),
    FOREIGN KEY(tenant_id,station_id,policy_id)
      REFERENCES food_register_counted_offline_policy(tenant_id,station_id,command_id) ON DELETE CASCADE,
    CHECK(revision>0 AND quantity BETWEEN 1 AND 100 AND jsonb_typeof(basis)='object')
  );
  CREATE TABLE IF NOT EXISTS food_counted_cart_proof_cancellations (
    tenant_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,policy_id uuid NOT NULL,drawer_id varchar(36) NOT NULL,
    cart_id uuid NOT NULL,reservation_revision integer NOT NULL,command_id uuid NOT NULL,quantity integer NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,station_id,policy_id,cart_id), UNIQUE(tenant_id,station_id,policy_id,command_id),
    FOREIGN KEY(tenant_id,station_id,policy_id,cart_id,reservation_revision)
      REFERENCES food_counted_cart_proof(tenant_id,station_id,policy_id,cart_id,revision) ON DELETE CASCADE,
    CHECK(reservation_revision>0 AND quantity BETWEEN 1 AND 100)
  )`);
}

// Disposable, in-process-only shadow reservation; never produces an actual register order or a payable ticket.
export async function writeCountedCartProof(s:Scope,input:unknown) {
  const database=process.env.OPERATOROS_FOOD_COUNTED_POLICY_PROOF==='1'?disposablePilotDatabase(s.tenant):null;
  const parsed=command.safeParse(input);
  if(!database||!parsed.success)return {status:'unavailable' as const};
  const c=parsed.data;
  return db.transaction(async tx=>{
    const local=(await tx.execute<{allowed:boolean}>(sql`SELECT current_database()=${database} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS allowed`)).rows[0];
    if(!local?.allowed)return {status:'unavailable' as const};
    const drawer=(await tx.execute<{station:string}>(sql`SELECT d.station_id AS station
      FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL
        AND d.closed_at IS NULL AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!drawer)return {status:'unavailable' as const};
    const station=drawer.station;
    const locked=(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant}
      AND id=${station} AND cashier_id=${s.actor} FOR NO KEY UPDATE`)).rows.length;
    if(!locked||await stationHasOfflineHold(tx,s.tenant,station))return {status:'unavailable' as const};
    const policy=sql`tenant_id=${s.tenant} AND station_id=${station} AND policy_id=${c.policyId}::uuid`;
    const cancelled=(await tx.execute(sql`SELECT 1 FROM food_counted_cart_proof_cancellations
      WHERE ${policy} AND cart_id=${c.cartId}::uuid`)).rows.length;
    if(cancelled)return {status:'cancelled' as const};
    const basis=JSON.stringify({menuId:c.menuId,itemId:c.itemId,variantId:c.variantId,countRevision:c.countRevision,
      recipeId:c.recipeId,recipeRevision:c.recipeRevision,ingredients:[...c.ingredients].sort((a,b)=>a.id.localeCompare(b.id))});
    const prior=(await tx.execute<{same:boolean;revision:number}>(sql`
      SELECT cart_id=${c.cartId}::uuid AND drawer_id=${s.drawer} AND quantity=${c.quantity}
        AND revision=${c.expectedRevision+1} AND basis=${basis}::jsonb AS same,revision
      FROM food_counted_cart_proof WHERE ${policy} AND command_id=${c.commandId}::uuid`)).rows[0];
    if(prior)return prior.same?{status:'replay' as const,revision:prior.revision}:{status:'conflict' as const};
    const cap=(await tx.execute<{units:number}>(sql`
      WITH current_menu AS(SELECT id FROM food_register_menus WHERE tenant_id=${s.tenant} AND station_id=${station}
        AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1),
      current_count AS(SELECT menu_id,revision,counted_units,sold_out FROM food_register_availability
        WHERE tenant_id=${s.tenant} AND station_id=${station} AND item_id=${c.itemId}
        ORDER BY revision DESC LIMIT 1)
      SELECT p.recorded_units AS units FROM food_register_counted_offline_policy p
      JOIN current_menu m ON m.id=p.menu_id JOIN current_count a ON a.menu_id=m.id AND a.revision=p.count_revision
      WHERE p.tenant_id=${s.tenant} AND p.station_id=${station} AND p.command_id=${c.policyId}::uuid
        AND p.item_id=${c.itemId} AND p.menu_id=${c.menuId} AND p.count_revision=${c.countRevision}
        AND p.ends_at>statement_timestamp() AND a.counted_units=p.recorded_units AND NOT a.sold_out
        AND NOT EXISTS(SELECT 1 FROM food_register_orders o WHERE o.tenant_id=p.tenant_id AND o.station_id=p.station_id
          AND o.voided_at IS NULL AND o.remaining_cents>0)
        AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings cash JOIN food_register_orders o
          ON o.tenant_id=cash.tenant_id AND o.drawer_id=cash.drawer_id AND o.id=cash.order_id
          WHERE o.tenant_id=p.tenant_id AND o.station_id=p.station_id AND cash.posted_at>=p.created_at)`)).rows[0];
    if(!cap)return {status:'basis-changed' as const};
    const recipe=(await tx.execute<{id:string;revision:number}>(sql`SELECT id,revision FROM food_register_recipes
      WHERE tenant_id=${s.tenant} AND station_id=${station} AND menu_id=${c.menuId}
      AND item_id=${c.itemId} AND variant_id=${c.variantId} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if(recipe?.id!==c.recipeId||recipe.revision!==c.recipeRevision)return {status:'basis-changed' as const};
    const parts=(await tx.execute<{id:string;perUnit:number;unit:string;recipeUnit:string;onHand:number|null;revision:number}>(sql`
      SELECT i.id,i.unit,i.on_hand AS "onHand",i.revision,r.quantity AS "perUnit",r.ingredient_unit AS "recipeUnit"
      FROM food_register_recipe_ingredients r JOIN food_register_ingredients i
        ON i.tenant_id=r.tenant_id AND i.station_id=r.station_id AND i.id=r.ingredient_id
      WHERE r.tenant_id=${s.tenant} AND r.station_id=${station} AND r.recipe_id=${recipe.id}::uuid
      ORDER BY i.id LIMIT 26 FOR SHARE OF i`)).rows;
    const component=new Map(c.ingredients.map(i=>[i.id,i]));
    if(parts.length!==component.size||!parts.every(i=>i.onHand!==null&&i.unit===i.recipeUnit
      &&component.get(i.id)?.unit===i.unit&&component.get(i.id)?.revision===i.revision))return {status:'basis-changed' as const};
    const state=(await tx.execute<{quantity:string;latest:number;passes:boolean}>(sql`
      WITH frozen AS (SELECT DISTINCT ON(cart_id) cart_id,drawer_id,basis,quantity,revision
        FROM food_counted_cart_proof p WHERE ${policy}
        AND NOT EXISTS(SELECT 1 FROM food_counted_cart_proof_cancellations x
          WHERE x.tenant_id=p.tenant_id AND x.station_id=p.station_id AND x.policy_id=p.policy_id AND x.cart_id=p.cart_id)
        ORDER BY cart_id,revision DESC)
      SELECT coalesce(sum(quantity) FILTER (WHERE cart_id<>${c.cartId}::uuid),0)::text AS quantity,
        coalesce(max(revision) FILTER (WHERE cart_id=${c.cartId}::uuid),0)::int AS latest,
        coalesce(bool_and(basis=${basis}::jsonb AND (cart_id<>${c.cartId}::uuid OR drawer_id=${s.drawer})),true) AS passes
      FROM frozen`)).rows[0];
    if(!state?.passes)return {status:'basis-changed' as const};
    if(state.latest!==c.expectedRevision)return {status:'conflict' as const};
    const units=BigInt(state.quantity)+BigInt(c.quantity);
    if(units>BigInt(cap.units)||parts.some(i=>units*BigInt(i.perUnit)>BigInt(i.onHand!)))return {status:'capacity' as const};
    const revision=c.expectedRevision+1;
    await tx.execute(sql`INSERT INTO food_counted_cart_proof
      (tenant_id,station_id,policy_id,drawer_id,cart_id,revision,command_id,quantity,basis)
      VALUES(${s.tenant},${station},${c.policyId}::uuid,${s.drawer},${c.cartId}::uuid,
        ${revision},${c.commandId}::uuid,${c.quantity},${basis}::jsonb)`);
    return {status:'reserved' as const,revision};
  });
}

// Test-only manual cancellation. Does not create or modify a payable order, a posting, or physical stock.
export async function cancelCountedCartProof(s:Scope,input:unknown) {
  const database=process.env.OPERATOROS_FOOD_COUNTED_POLICY_PROOF==='1'?disposablePilotDatabase(s.tenant):null;
  const parsed=cancellation.safeParse(input);
  if(!database||!parsed.success)return {status:'unavailable' as const};
  const c=parsed.data;
  return db.transaction(async tx=>{
    const local=(await tx.execute<{allowed:boolean}>(sql`SELECT current_database()=${database} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS allowed`)).rows[0];
    if(!local?.allowed)return {status:'unavailable' as const};
    const drawer=(await tx.execute<{station:string;closed:boolean}>(sql`SELECT d.station_id AS station,d.closed_at IS NOT NULL AS closed
      FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL
        AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!drawer)return {status:'unavailable' as const};
    const station=drawer.station;
    if(!(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant} AND id=${station}
      AND cashier_id=${s.actor} FOR NO KEY UPDATE`)).rows.length)return {status:'unavailable' as const};
    const scope=sql`tenant_id=${s.tenant} AND station_id=${station} AND policy_id=${c.policyId}::uuid AND cart_id=${c.cartId}::uuid`;
    const saved=(await tx.execute<{same:boolean;quantity:number;at:string}>(sql`
      SELECT x.command_id=${c.commandId}::uuid AND x.actor_id=${s.actor} AND x.drawer_id=${s.drawer}
        AND x.reservation_revision=${c.expectedRevision} AND x.quantity=${c.quantity}
        AND p.command_id=${c.reservationCommandId}::uuid AS same,x.quantity,x.recorded_at::text AS at
      FROM food_counted_cart_proof_cancellations x JOIN food_counted_cart_proof p
        ON p.tenant_id=x.tenant_id AND p.station_id=x.station_id AND p.policy_id=x.policy_id
        AND p.cart_id=x.cart_id AND p.revision=x.reservation_revision
      WHERE x.tenant_id=${s.tenant} AND x.station_id=${station} AND x.policy_id=${c.policyId}::uuid AND x.cart_id=${c.cartId}::uuid`)).rows[0];
    if(saved)return saved.same?{status:'replay' as const,releasedUnits:saved.quantity,recordedAt:saved.at}:{status:'conflict' as const};
    if(drawer.closed||await stationHasOfflineHold(tx,s.tenant,station))return {status:'unavailable' as const};
    const latest=(await tx.execute<{same:boolean}>(sql`
      SELECT drawer_id=${s.drawer} AND revision=${c.expectedRevision} AND command_id=${c.reservationCommandId}::uuid
        AND quantity=${c.quantity} AS same FROM food_counted_cart_proof WHERE ${scope} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if(!latest?.same)return {status:'conflict' as const};
    const actual=(await tx.execute(sql`SELECT 1 FROM food_register_orders
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${c.cartId} LIMIT 1`)).rows.length;
    if(actual)return {status:'payable-record' as const};
    const created=(await tx.execute<{quantity:number;at:string}>(sql`INSERT INTO food_counted_cart_proof_cancellations
      (tenant_id,station_id,policy_id,drawer_id,cart_id,reservation_revision,command_id,quantity,actor_id)
      VALUES(${s.tenant},${station},${c.policyId}::uuid,${s.drawer},${c.cartId}::uuid,${c.expectedRevision},
        ${c.commandId}::uuid,${c.quantity},${s.actor}) ON CONFLICT DO NOTHING RETURNING quantity,recorded_at::text AS at`)).rows[0];
    return created?{status:'cancelled' as const,releasedUnits:created.quantity,recordedAt:created.at}:{status:'conflict' as const};
  });
}
