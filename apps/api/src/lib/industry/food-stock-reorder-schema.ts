import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodStockReorder(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_stock_reorder_worksheets(
      tenant_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,ingredient_id uuid NOT NULL,worksheet_id uuid NOT NULL,
      stock_revision integer NOT NULL,ingredient_label text NOT NULL,unit varchar(4) NOT NULL,
      physical_count_id uuid NOT NULL,counted_at timestamptz NOT NULL,counted_quantity integer NOT NULL,
      on_hand integer NOT NULL,low_stock_at integer NOT NULL,target_quantity integer NOT NULL,reorder_quantity integer NOT NULL,
      source_ref varchar(48) NOT NULL,note varchar(120) NOT NULL,
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      review_id uuid,review_reason varchar(120),reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at timestamptz,
      PRIMARY KEY(tenant_id,station_id,ingredient_id,worksheet_id),
      CONSTRAINT food_stock_reorder_review_uq UNIQUE(tenant_id,review_id),
      CONSTRAINT food_stock_reorder_ingredient_fk FOREIGN KEY(tenant_id,station_id,ingredient_id)
        REFERENCES food_register_ingredients(tenant_id,station_id,id) ON DELETE CASCADE,
      CONSTRAINT food_stock_reorder_count_fk FOREIGN KEY(tenant_id,station_id,ingredient_id,physical_count_id)
        REFERENCES food_register_stock_movements(tenant_id,station_id,ingredient_id,id) ON DELETE CASCADE,
      CONSTRAINT food_stock_reorder_snapshot_ck CHECK (
        stock_revision>0 AND unit IN ('g','mL','each') AND char_length(ingredient_label) BETWEEN 1 AND 80
        AND counted_quantity BETWEEN 0 AND 999999999 AND on_hand BETWEEN 0 AND low_stock_at
        AND low_stock_at BETWEEN 0 AND 999999999 AND target_quantity BETWEEN 1 AND 999999999
        AND target_quantity>low_stock_at AND reorder_quantity=target_quantity-on_hand
        AND source_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$' AND char_length(note) BETWEEN 1 AND 120
      ),
      CONSTRAINT food_stock_reorder_review_ck CHECK (
        (review_id IS NULL AND review_reason IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL)
        OR (review_id IS NOT NULL AND review_reason IS NOT NULL AND char_length(review_reason) BETWEEN 1 AND 120 AND reviewed_at IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS food_stock_reorder_recent_idx ON food_stock_reorder_worksheets
      (tenant_id,station_id,ingredient_id,created_at DESC,worksheet_id DESC);
  `);
}
export async function verifyFoodStockReorder(pool:Pick<Pool,'query'>=databasePool){
  const check=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES ('food_stock_reorder_worksheets_pkey','p',NULL),('food_stock_reorder_review_uq','u',NULL),
      ('food_stock_reorder_ingredient_fk','f','c'),('food_stock_reorder_count_fk','f','c'),
      ('food_stock_reorder_snapshot_ck','c',NULL),('food_stock_reorder_review_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_stock_reorder_worksheets') AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_stock_reorder_recent_idx')
    AND indrelid=to_regclass('food_stock_reorder_worksheets') AND indisvalid) AS present`);
  if(!check.rows[0]?.present)throw new Error('Database release verification failed: incomplete stock reorder worksheets');
}
