import type { Pool } from 'pg';
import { databasePool } from '../../db.js';

export async function ensureFoodRegisterStock(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_ingredients (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, id uuid NOT NULL,
      name text NOT NULL, unit text NOT NULL, low_stock_at integer,
      on_hand integer, revision integer NOT NULL DEFAULT 0,
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,station_id,id),
      CONSTRAINT food_ingredient_station_fk FOREIGN KEY(tenant_id,station_id) REFERENCES food_register_stations(tenant_id,id),
      CONSTRAINT food_ingredient_state_ck CHECK (unit IN ('g','mL','each') AND char_length(name) BETWEEN 1 AND 80 AND name=btrim(name)
        AND (low_stock_at IS NULL OR low_stock_at BETWEEN 0 AND 999999999)
        AND (on_hand IS NULL OR on_hand BETWEEN 0 AND 999999999) AND revision>=0 AND (revision=0)=(on_hand IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS food_ingredient_name_idx ON food_register_ingredients(tenant_id,station_id,lower(name));
    CREATE INDEX IF NOT EXISTS food_ingredient_creator_idx ON food_register_ingredients(created_by) WHERE created_by IS NOT NULL;
    CREATE TABLE IF NOT EXISTS food_register_stock_movements (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, ingredient_id uuid NOT NULL,
      id uuid NOT NULL, kind text NOT NULL, quantity integer NOT NULL, delta integer NOT NULL, on_hand integer NOT NULL,
      revision integer NOT NULL, reason text NOT NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,station_id,ingredient_id,id),
      CONSTRAINT food_stock_movement_revision_uq UNIQUE(tenant_id,station_id,ingredient_id,revision),
      CONSTRAINT food_stock_movement_ingredient_fk FOREIGN KEY(tenant_id,station_id,ingredient_id)
        REFERENCES food_register_ingredients(tenant_id,station_id,id) ON DELETE CASCADE,
      CONSTRAINT food_stock_movement_facts_ck CHECK (
        quantity BETWEEN 0 AND 999999999 AND on_hand BETWEEN 0 AND 999999999
        AND on_hand::bigint-delta BETWEEN 0 AND 999999999
        AND revision>0 AND char_length(reason) BETWEEN 1 AND 200 AND reason=btrim(reason)
        AND CASE kind WHEN 'count' THEN quantity=on_hand
          WHEN 'receive' THEN quantity>0 AND delta=quantity AND revision>1
          WHEN 'waste' THEN quantity>0 AND delta=-quantity AND revision>1 ELSE false END)
    );
    CREATE INDEX IF NOT EXISTS food_stock_movement_actor_idx ON food_register_stock_movements(recorded_by)
      WHERE recorded_by IS NOT NULL;
    CREATE TABLE IF NOT EXISTS food_register_recipes (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL, id uuid NOT NULL,
      menu_id varchar(36) NOT NULL, item_id varchar(48) NOT NULL, variant_id varchar(48) NOT NULL,
      revision integer NOT NULL, base_recipe_id uuid,
      published_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,station_id,id),
      CONSTRAINT food_recipe_revision_uq UNIQUE(tenant_id,station_id,menu_id,item_id,variant_id,revision),
      CONSTRAINT food_recipe_menu_fk FOREIGN KEY(tenant_id,station_id,menu_id)
        REFERENCES food_register_menus(tenant_id,station_id,id),
      CONSTRAINT food_recipe_base_fk FOREIGN KEY(tenant_id,station_id,base_recipe_id)
        REFERENCES food_register_recipes(tenant_id,station_id,id),
      CONSTRAINT food_recipe_revision_ck CHECK (revision>=1 AND (revision=1)=(base_recipe_id IS NULL)
        AND (base_recipe_id IS NULL OR base_recipe_id<>id)
        AND item_id ~ '^[A-Za-z0-9_-]{1,48}$' AND variant_id ~ '^[A-Za-z0-9_-]{1,48}$')
    );
    CREATE INDEX IF NOT EXISTS food_recipe_publisher_idx ON food_register_recipes(published_by) WHERE published_by IS NOT NULL;
    CREATE TABLE IF NOT EXISTS food_register_recipe_ingredients (
      tenant_id varchar(36) NOT NULL, station_id varchar(36) NOT NULL,
      recipe_id uuid NOT NULL, ingredient_id uuid NOT NULL, quantity integer NOT NULL,
      ingredient_name text NOT NULL, ingredient_unit text NOT NULL,
      PRIMARY KEY(tenant_id,station_id,recipe_id,ingredient_id),
      CONSTRAINT food_recipe_line_recipe_fk FOREIGN KEY(tenant_id,station_id,recipe_id)
        REFERENCES food_register_recipes(tenant_id,station_id,id) ON DELETE CASCADE,
      CONSTRAINT food_recipe_line_ingredient_fk FOREIGN KEY(tenant_id,station_id,ingredient_id)
        REFERENCES food_register_ingredients(tenant_id,station_id,id),
      CONSTRAINT food_recipe_line_quantity_ck CHECK (quantity BETWEEN 1 AND 999999999
        AND ingredient_unit IN ('g','mL','each') AND char_length(ingredient_name) BETWEEN 1 AND 80 AND ingredient_name=btrim(ingredient_name))
    );
    CREATE INDEX IF NOT EXISTS food_recipe_line_ingredient_idx ON food_register_recipe_ingredients(tenant_id,station_id,ingredient_id);
  `);
}

export async function verifyFoodRegisterStock(pool:Pick<Pool,'query'>=databasePool) {
  const observed=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES
        ('food_register_ingredients','food_register_ingredients_pkey','p',NULL),
        ('food_register_ingredients','food_ingredient_station_fk','f','a'),
        ('food_register_ingredients','food_ingredient_state_ck','c',NULL),
        ('food_register_stock_movements','food_stock_movement_revision_uq','u',NULL),
        ('food_register_stock_movements','food_stock_movement_ingredient_fk','f','c'),
        ('food_register_stock_movements','food_stock_movement_facts_ck','c',NULL),
        ('food_register_recipes','food_recipe_revision_uq','u',NULL),
        ('food_register_recipes','food_recipe_menu_fk','f','a'),
        ('food_register_recipes','food_recipe_base_fk','f','a'),
        ('food_register_recipes','food_recipe_revision_ck','c',NULL),
        ('food_register_recipe_ingredients','food_register_recipe_ingredients_pkey','p',NULL),
        ('food_register_recipe_ingredients','food_recipe_line_recipe_fk','f','c'),
        ('food_register_recipe_ingredients','food_recipe_line_ingredient_fk','f','a'),
        ('food_register_recipe_ingredients','food_recipe_line_quantity_ck','c',NULL)
      ) AS e(tab,name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(e.tab) AND c.conname=e.name
        AND c.contype::text=e.kind AND c.convalidated
        AND (e.delete_action IS NULL OR c.confdeltype::text=e.delete_action)
      WHERE c.oid IS NULL
    ) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_ingredient_name_idx')
      AND indrelid=to_regclass('food_register_ingredients') AND indisvalid AND indisunique) AS present
  `);
  if(!observed.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck stock or recipe scope');
}
