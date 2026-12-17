import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodKitchenExpedite(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_kitchen_expedite_events (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,
      lane varchar(4) NOT NULL,revision integer NOT NULL,ticket_revision integer NOT NULL,command_id uuid NOT NULL,
      action varchar(10) NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,reason text NOT NULL,
      acted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,order_id,lane,revision),
      CONSTRAINT food_kitchen_expedite_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_kitchen_expedite_ticket_fk FOREIGN KEY(tenant_id,drawer_id,order_id,lane)
        REFERENCES food_register_kitchen_tickets(tenant_id,drawer_id,order_id,lane) ON DELETE CASCADE,
      CONSTRAINT food_kitchen_expedite_station_fk FOREIGN KEY(tenant_id,station_id)
        REFERENCES food_register_stations(tenant_id,id) ON DELETE CASCADE,
      CONSTRAINT food_kitchen_expedite_fields_ck CHECK (revision>0 AND ticket_revision>=0 AND lane IN ('hot','cold')
        AND action IN ('request','approve','withdraw') AND char_length(reason) BETWEEN 1 AND 120 AND reason=btrim(reason))
    );
    CREATE INDEX IF NOT EXISTS food_kitchen_expedite_lane_idx ON food_kitchen_expedite_events(tenant_id,station_id,lane,drawer_id,order_id,revision DESC);
  `);
}
export async function verifyFoodKitchenExpedite(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES ('food_kitchen_expedite_events_pkey','p',NULL),('food_kitchen_expedite_command_uq','u',NULL),
      ('food_kitchen_expedite_ticket_fk','f','c'),('food_kitchen_expedite_station_fk','f','c'),
      ('food_kitchen_expedite_fields_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_kitchen_expedite_events')
      AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_kitchen_expedite_lane_idx')
    AND indrelid=to_regclass('food_kitchen_expedite_events') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete expedited prep approvals');
}
