import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterDiscounts(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_order_discounts (
      tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,
      order_id varchar(36) NOT NULL,operation_id uuid NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      original_version integer NOT NULL,amount_cents integer NOT NULL,reason text NOT NULL,
      original_quote jsonb NOT NULL,discounted_quote jsonb NOT NULL,approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,order_id),
      CONSTRAINT food_register_discount_operation_uq UNIQUE(tenant_id,drawer_id,operation_id),
      CONSTRAINT food_register_discount_order_fk FOREIGN KEY(tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id),
      CONSTRAINT food_register_discount_station_fk FOREIGN KEY(tenant_id,drawer_id,station_id) REFERENCES food_register_drawers(tenant_id,id,station_id),
      CONSTRAINT food_register_discount_facts_ck CHECK(original_version BETWEEN 1 AND 2147483646 AND amount_cents BETWEEN 1 AND 5000
        AND char_length(reason) BETWEEN 1 AND 240 AND reason=btrim(reason)
        AND jsonb_typeof(original_quote)='object' AND jsonb_typeof(discounted_quote)='object'
        AND original_quote ? 'discountCents' AND original_quote->'discountCents'='0'::jsonb
        AND discounted_quote ? 'discountCents' AND discounted_quote->'discountCents'=to_jsonb(amount_cents))
    );
    CREATE INDEX IF NOT EXISTS food_register_discount_actor_idx ON food_register_order_discounts(actor_id) WHERE actor_id IS NOT NULL;
  `);
}

export async function verifyFoodRegisterDiscounts(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES
      ('food_register_order_discounts_pkey','p',NULL),('food_register_discount_operation_uq','u',NULL),
      ('food_register_discount_order_fk','f','a'),('food_register_discount_station_fk','f','a'),
      ('food_register_order_discounts_actor_id_fkey','f','n'),('food_register_discount_facts_ck','c',NULL)
    ) AS e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_order_discounts')
      AND c.conname=e.name AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_register_discount_actor_idx')
    AND indrelid=to_regclass('food_register_order_discounts') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete register discount scope');
}
