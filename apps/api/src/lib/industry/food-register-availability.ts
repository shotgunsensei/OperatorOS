import type { Pool } from 'pg';
import { sql, type SQL } from 'drizzle-orm';
import { databasePool, db } from '../../db.js';
import { stationHasOfflineHold } from './food-register-offline-hold.js';

export type Availability = {itemId:string;soldOut:boolean;revision:number};
type Command = {expectedMenuId:string;soldOut:boolean;revision:number;commandId:string;countedUnits?:number};
type Code = 'REGISTER_DRAWER_OFFLINE_PENDING' | 'REGISTER_AVAILABILITY_NOT_FOUND' | 'REGISTER_AVAILABILITY_MENU_CHANGED' |
  'REGISTER_AVAILABILITY_CHANGED' | 'REGISTER_AVAILABILITY_COMMAND_CONFLICT';
export class RegisterAvailabilityError extends Error {
  constructor(readonly code:Code) { super(code); }
}

export async function ensureFoodRegisterAvailability(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_availability (
      tenant_id varchar(36) NOT NULL,
      station_id varchar(36) NOT NULL,
      item_id varchar(48) NOT NULL,
      revision integer NOT NULL,
      menu_id varchar(36) NOT NULL,
      command_id uuid NOT NULL,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      sold_out boolean NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY (tenant_id,station_id,item_id,revision),
      CONSTRAINT food_register_availability_command_key UNIQUE (tenant_id,station_id,command_id),
      CONSTRAINT food_register_availability_menu_fkey FOREIGN KEY (tenant_id,station_id,menu_id)
        REFERENCES food_register_menus(tenant_id,station_id,id),
      CONSTRAINT food_register_availability_value_check CHECK (revision>0 AND item_id ~ '^[A-Za-z0-9_-]{1,48}$')
    );
    CREATE INDEX IF NOT EXISTS food_register_availability_actor_idx ON food_register_availability(actor_id);
  `);
}

// Ordered add-only release step. The prior availability step stays unchanged.
export async function ensureFoodRegisterPhysicalCount(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`ALTER TABLE food_register_availability ADD COLUMN IF NOT EXISTS counted_units integer
    CONSTRAINT food_register_availability_counted_units_ck CHECK (counted_units BETWEEN 0 AND 10000)`);
}
export async function verifyFoodRegisterPhysicalCount(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT EXISTS(
    SELECT 1 FROM pg_attribute a JOIN pg_constraint c ON c.conrelid=a.attrelid AND a.attnum=ANY(c.conkey)
    WHERE a.attrelid=to_regclass('food_register_availability') AND a.attname='counted_units'
      AND a.atttypid='integer'::regtype AND NOT a.attisdropped
      AND c.conname='food_register_availability_counted_units_ck' AND c.contype='c' AND c.convalidated) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: missing known physical count scope');
}

export async function verifyFoodRegisterAvailability(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES ('food_register_availability_pkey','p',NULL),
        ('food_register_availability_command_key','u',NULL),('food_register_availability_menu_fkey','f','a'),
        ('food_register_availability_actor_id_fkey','f','n'),('food_register_availability_value_check','c',NULL)
      ) AS required(name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_availability') AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR required.delete_action=c.confdeltype::text)
      WHERE c.oid IS NULL
    ) AS present`);
  if (!result.rows[0]?.present) throw new Error('Database release verification failed: incomplete register availability scope');
}

// A per-item indexed lookup, bounded by the active menu or the submitted ticket.
// The overlay persists across revisions of the same stable item, without changing the menu definition.
export const latestAvailability=(tenant:SQL,station:SQL,item:SQL)=>sql`
  SELECT a.sold_out,a.revision,a.counted_units,a.menu_id,a.recorded_at FROM food_register_availability a
  WHERE a.tenant_id=${tenant} AND a.station_id=${station} AND a.item_id=${item}
  ORDER BY a.revision DESC LIMIT 1`;

export async function setRegisterAvailability(
  tenant:string,actor:string,station:string,item:string,command:Command,delegatedManager:boolean,
):Promise<Availability> {
  return db.transaction(async tx=>{
    const lock=await tx.execute(sql`SELECT 1 FROM food_register_stations
      WHERE tenant_id=${tenant} AND id=${station} FOR NO KEY UPDATE`);
    if (!lock.rows.length) throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_NOT_FOUND');
    const permitted=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${tenant} AND m.user_id=${actor}
      AND (m.role IN ('owner','admin') OR (${delegatedManager} AND m.role='member')) FOR SHARE OF m,u`);
    if (!permitted.rows.length) throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_NOT_FOUND');

    const prior=(await tx.execute<Availability & {matches:boolean}>(sql`
      SELECT item_id AS "itemId",sold_out AS "soldOut",revision,
        (actor_id=${actor} AND menu_id=${command.expectedMenuId} AND item_id=${item}
          AND revision=${command.revision+1} AND sold_out=${command.soldOut}
          AND counted_units IS NOT DISTINCT FROM ${command.countedUnits??null}::integer) AS matches
      FROM food_register_availability WHERE tenant_id=${tenant} AND station_id=${station}
        AND command_id=${command.commandId}::uuid`)).rows[0];
    if (prior) {
      const {matches,...value}=prior;
      if (!matches) throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_COMMAND_CONFLICT');
      return value;
    }

    if(await stationHasOfflineHold(tx,tenant,station))throw new RegisterAvailabilityError('REGISTER_DRAWER_OFFLINE_PENDING');
    const menu=(await tx.execute<{id:string;includes:boolean}>(sql`
      SELECT id, EXISTS(SELECT 1 FROM jsonb_array_elements(definition->'items') AS item
        WHERE item->>'id'=${item}) AS includes FROM food_register_menus
      WHERE tenant_id=${tenant} AND station_id=${station} AND effective_at<=statement_timestamp()
      ORDER BY effective_at DESC LIMIT 1`)).rows[0];
    if (menu?.id!==command.expectedMenuId) throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_MENU_CHANGED');
    if (!menu.includes) throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_NOT_FOUND');

    const current=(await tx.execute<{sold_out:boolean;revision:number}>(
      latestAvailability(sql`${tenant}`,sql`${station}`,sql`${item}`))).rows[0];
    const unchanged=(current?.sold_out??false)===command.soldOut;
    // Evidence records a physical observation without combining a separate sold-out/restock action.
    if ((current?.revision??0)!==command.revision || unchanged!==(command.countedUnits!==undefined))
      throw new RegisterAvailabilityError('REGISTER_AVAILABILITY_CHANGED');
    const result=await tx.execute<Availability>(sql`INSERT INTO food_register_availability
      (tenant_id,station_id,item_id,revision,menu_id,command_id,actor_id,sold_out,counted_units)
      VALUES (${tenant},${station},${item},${command.revision+1},${menu.id},${command.commandId}::uuid,${actor},${command.soldOut},${command.countedUnits??null})
      RETURNING item_id AS "itemId",sold_out AS "soldOut",revision`);
    return result.rows[0];
  });
}
