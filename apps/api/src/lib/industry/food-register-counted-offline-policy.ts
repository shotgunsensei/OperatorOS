import type {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {databasePool,db} from '../../db.js';
import {stationHasOfflineHold} from './food-register-offline-hold.js';

type Tx=Pick<typeof db,'execute'>;
type Scope={tenant:string;actor:string;station:string};
type Command={id:string;menu:string;item:string;revision:number};
export type CountedPolicyOutcome='activated'|'replay'|'unavailable'|'offline-pending'|'unknown-count'|'conflict'|'unsettled-orders'|'count-invalidated';

export async function ensureFoodRegisterCountedOfflinePolicy(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_register_counted_offline_policy (
    tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, command_id uuid NOT NULL,
    menu_id varchar(36) NOT NULL,item_id varchar(48) NOT NULL,count_revision integer NOT NULL,
    recorded_units integer NOT NULL, actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
    PRIMARY KEY(tenant_id,station_id,command_id),
    FOREIGN KEY(tenant_id,station_id,menu_id) REFERENCES food_register_menus(tenant_id,station_id,id) ON DELETE CASCADE,
    CHECK(recorded_units BETWEEN 1 AND 10000 AND count_revision>0 AND ends_at>created_at)
  );
  CREATE INDEX IF NOT EXISTS food_register_counted_offline_active_idx
    ON food_register_counted_offline_policy(tenant_id,station_id,ends_at)`);
}

// The caller holds the exact station row FOR NO KEY UPDATE through commit.
// Do not call this in offline replay/reconciliation. Never let an old grant expire itself out of the station hold.
export async function hasStationCountedOfflinePolicy(tx:Tx,tenant:string,station:string){
  return (await tx.execute(sql`SELECT 1 FROM food_register_counted_offline_policy
    WHERE tenant_id=${tenant} AND station_id=${station} AND ends_at>statement_timestamp() LIMIT 1`)).rows.length>0;
}

export async function activateCountedOfflinePolicy(s:Scope,input:Command,expectedDb:string):Promise<CountedPolicyOutcome>{
  if(process.env.OPERATOROS_FOOD_COUNTED_POLICY_PROOF!=='1'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'
    ||process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID!==s.tenant
    ||!/^[A-Za-z0-9_-]+$/.test(expectedDb)||!/(^|[-_])(test|disposable)([-_]|$)/i.test(expectedDb))return 'unavailable';
  return db.transaction(async tx=>{
    const actual=await tx.execute<{allowed:boolean}>(sql`SELECT current_database()=${expectedDb} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS allowed`);
    if(!actual.rows[0]?.allowed)return 'unavailable';
    // Never acquire a drawer after station. Restrict this disposable candidate to tenant owners/admins.
    const permitted=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin') FOR SHARE OF m,u`);
    if(!permitted.rows.length)return 'unavailable';
    const locked=await tx.execute(sql`SELECT 1 FROM food_register_stations
      WHERE tenant_id=${s.tenant} AND id=${s.station} FOR NO KEY UPDATE`);
    if(!locked.rows.length)return 'unavailable';
    const prior=(await tx.execute<{same:boolean}>(sql`SELECT
      (actor_id=${s.actor} AND menu_id=${input.menu} AND item_id=${input.item} AND count_revision=${input.revision}) AS same
      FROM food_register_counted_offline_policy WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND command_id=${input.id}::uuid`)).rows[0];
    if(prior)return prior.same?'replay':'conflict';
    if(await stationHasOfflineHold(tx,s.tenant,s.station))return 'offline-pending';
    const lines=(await tx.execute<{units:number;countedAt:string}>(sql`
      WITH menu AS (SELECT id,definition FROM food_register_menus
        WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND effective_at<=statement_timestamp()
        ORDER BY effective_at DESC LIMIT 1), last AS (
        SELECT menu_id,counted_units,sold_out,revision,recorded_at FROM food_register_availability
        WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND item_id=${input.item}
        ORDER BY revision DESC LIMIT 1)
      SELECT l.counted_units AS units,l.recorded_at::text AS "countedAt" FROM menu m JOIN last l ON l.menu_id=m.id
      WHERE m.id=${input.menu} AND l.revision=${input.revision} AND l.counted_units>0 AND NOT l.sold_out
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(m.definition->'items') i WHERE i->>'id'=${input.item})`)).rows[0];
    if(!lines)return 'unknown-count';
    if(await hasStationCountedOfflinePolicy(tx,s.tenant,s.station))return 'conflict';
    // Fail closed: current ordinary admissions and offline reconcile take this station lock.
    // One snapshot covers both outstanding tickets and already posted cash. A concurrent
    // ordinary tender can only transition a pre-existing held ticket to a newer posting;
    // neither that ticket nor its cash can disappear between these checks.
    const movements=(await tx.execute<{held:boolean;posted:boolean}>(sql`
      SELECT EXISTS(SELECT 1 FROM food_register_orders o
        WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station}
          AND o.voided_at IS NULL AND o.remaining_cents>0) AS held,
      EXISTS(SELECT 1 FROM food_register_cash_postings p JOIN food_register_orders o
        ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
        WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station}
          AND p.posted_at>=${lines.countedAt}::timestamptz) AS posted`)).rows[0];
    if(!movements||movements.held)return 'unsettled-orders';
    if(movements.posted)return 'count-invalidated';
    await tx.execute(sql`INSERT INTO food_register_counted_offline_policy
      (tenant_id,station_id,command_id,menu_id,item_id,count_revision,recorded_units,actor_id,created_at,ends_at)
      VALUES(${s.tenant},${s.station},${input.id}::uuid,${input.menu},${input.item},${input.revision},
        ${lines.units},${s.actor},statement_timestamp(),statement_timestamp()+interval '30 minutes')`);
    return 'activated';
  });
}
