import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterSaleUsage(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_sale_recipe_snapshots (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL,
      order_id varchar(36) NOT NULL, menu_id varchar(36) NOT NULL, coverage text NOT NULL,
      recipe_lines jsonb NOT NULL, requirements jsonb NOT NULL,
      pinned_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,drawer_id,order_id),
      CONSTRAINT food_sale_plan_order_fk FOREIGN KEY (tenant_id,drawer_id,order_id)
        REFERENCES food_register_orders(tenant_id,drawer_id,id),
      CONSTRAINT food_sale_plan_drawer_fk FOREIGN KEY (tenant_id,drawer_id,station_id)
        REFERENCES food_register_drawers(tenant_id,id,station_id),
      CONSTRAINT food_sale_plan_menu_fk FOREIGN KEY (tenant_id,station_id,menu_id)
        REFERENCES food_register_menus(tenant_id,station_id,id),
      CONSTRAINT food_sale_recipe_plan_ck CHECK (
        coverage IN ('covered','missing_recipe','unsupported_modifiers','quantity_limit')
        AND CASE WHEN jsonb_typeof(recipe_lines)='array' AND jsonb_typeof(requirements)='array'
          THEN jsonb_array_length(recipe_lines) BETWEEN 1 AND 50 AND jsonb_array_length(requirements) BETWEEN 0 AND 1250
            AND (coverage='covered')=(jsonb_array_length(requirements)>0)
          ELSE false END)
    );
    CREATE TABLE IF NOT EXISTS food_register_sale_stock_usage (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL,
      order_id varchar(36) NOT NULL, receipt_id varchar(36) NOT NULL,
      status text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,station_id,drawer_id,receipt_id),
      CONSTRAINT food_sale_usage_order_uq UNIQUE(tenant_id,drawer_id,order_id),
      CONSTRAINT food_sale_usage_order_fk FOREIGN KEY (tenant_id,drawer_id,order_id)
        REFERENCES food_register_orders(tenant_id,drawer_id,id),
      CONSTRAINT food_sale_usage_receipt_fk FOREIGN KEY (tenant_id,drawer_id,receipt_id)
        REFERENCES food_register_cash_postings(tenant_id,drawer_id,receipt_id),
      CONSTRAINT food_sale_usage_drawer_fk FOREIGN KEY (tenant_id,drawer_id,station_id)
        REFERENCES food_register_drawers(tenant_id,id,station_id),
      CONSTRAINT food_sale_usage_status_ck CHECK (status IN ('deducted','missing_recipe','unsupported_modifiers',
        'quantity_limit','offline_untracked','no_accepted_snapshot','uncounted_stock','insufficient_stock','ingredient_changed'))
    );
    CREATE INDEX IF NOT EXISTS food_sale_usage_report_idx ON food_register_sale_stock_usage
      (tenant_id,station_id,recorded_at DESC,receipt_id DESC);
    CREATE INDEX IF NOT EXISTS food_sale_usage_actor_idx ON food_register_sale_stock_usage(recorded_by) WHERE recorded_by IS NOT NULL;
    CREATE TABLE IF NOT EXISTS food_register_sale_stock_components (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL,
      receipt_id varchar(36) NOT NULL, ingredient_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
      revision integer NOT NULL, quantity integer NOT NULL, on_hand integer NOT NULL, unit text NOT NULL,
      PRIMARY KEY(tenant_id,station_id,drawer_id,receipt_id,ingredient_id),
      CONSTRAINT food_sale_component_event_uq UNIQUE(tenant_id,station_id,ingredient_id,id),
      CONSTRAINT food_sale_component_revision_uq UNIQUE(tenant_id,station_id,ingredient_id,revision),
      CONSTRAINT food_sale_component_usage_fk FOREIGN KEY (tenant_id,station_id,drawer_id,receipt_id)
        REFERENCES food_register_sale_stock_usage(tenant_id,station_id,drawer_id,receipt_id),
      CONSTRAINT food_sale_component_ingredient_fk FOREIGN KEY (tenant_id,station_id,ingredient_id)
        REFERENCES food_register_ingredients(tenant_id,station_id,id),
      CONSTRAINT food_sale_component_quantity_ck CHECK (unit IN ('g','mL','each') AND revision>1 AND quantity BETWEEN 1 AND 999999999
        AND on_hand BETWEEN 0 AND 999999999 AND on_hand::bigint+quantity<=999999999)
    );
  `);
}

export async function verifyFoodRegisterSaleUsage(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS(
    SELECT 1 FROM (VALUES
      ('food_register_sale_recipe_snapshots','food_register_sale_recipe_snapshots_pkey','p',NULL),
      ('food_register_sale_recipe_snapshots','food_sale_plan_order_fk','f','a'),
      ('food_register_sale_recipe_snapshots','food_sale_plan_drawer_fk','f','a'),
      ('food_register_sale_recipe_snapshots','food_sale_plan_menu_fk','f','a'),
      ('food_register_sale_recipe_snapshots','food_sale_recipe_plan_ck','c',NULL),
      ('food_register_sale_stock_usage','food_sale_usage_order_uq','u',NULL),
      ('food_register_sale_stock_usage','food_sale_usage_order_fk','f','a'),
      ('food_register_sale_stock_usage','food_sale_usage_receipt_fk','f','a'),
      ('food_register_sale_stock_usage','food_sale_usage_drawer_fk','f','a'),
      ('food_register_sale_stock_usage','food_sale_usage_status_ck','c',NULL),
      ('food_register_sale_stock_components','food_register_sale_stock_components_pkey','p',NULL),
      ('food_register_sale_stock_components','food_sale_component_event_uq','u',NULL),
      ('food_register_sale_stock_components','food_sale_component_revision_uq','u',NULL),
      ('food_register_sale_stock_components','food_sale_component_usage_fk','f','a'),
      ('food_register_sale_stock_components','food_sale_component_ingredient_fk','f','a'),
      ('food_register_sale_stock_components','food_sale_component_quantity_ck','c',NULL)
    ) AS e(tab,name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(e.tab) AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
    WHERE c.oid IS NULL
  ) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_sale_usage_report_idx')
    AND indrelid=to_regclass('food_register_sale_stock_usage') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck sale ingredient accounting');
}
