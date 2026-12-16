import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodPickupMenu(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_pickup_menu_reviews(
      tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,plan_revision integer NOT NULL,
      menu_id varchar(36) NOT NULL,window_start timestamptz NOT NULL,window_end timestamptz NOT NULL,command_id uuid NOT NULL,
      reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY(tenant_id,stop_id,station_id,plan_revision),
      CONSTRAINT food_pickup_menu_review_plan_fk FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision)
        REFERENCES food_pickup_capacity_plans(tenant_id,stop_id,station_id,revision) ON DELETE CASCADE,
      CONSTRAINT food_pickup_menu_review_menu_fk FOREIGN KEY(tenant_id,station_id,menu_id)
        REFERENCES food_register_menus(tenant_id,station_id,id) ON DELETE CASCADE,
      CONSTRAINT food_pickup_menu_review_command_uq UNIQUE(tenant_id,command_id),
      CONSTRAINT food_pickup_menu_review_window_ck CHECK(window_start<window_end AND plan_revision>0)
    );
    CREATE INDEX IF NOT EXISTS food_pickup_menu_review_menu_idx ON food_pickup_menu_reviews(tenant_id,station_id,menu_id);
  `);
}
export async function verifyFoodPickupMenu(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{present:boolean}>(`SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES ('food_pickup_menu_reviews_pkey','p',NULL),('food_pickup_menu_review_plan_fk','f','c'),
      ('food_pickup_menu_review_menu_fk','f','c'),('food_pickup_menu_review_command_uq','u',NULL),
      ('food_pickup_menu_review_window_ck','c',NULL)) e(name,kind,delete_action)
    LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_pickup_menu_reviews') AND c.conname=e.name
      AND c.contype::text=e.kind AND c.convalidated
      AND (e.delete_action IS NULL OR e.delete_action=c.confdeltype::text)
    WHERE c.oid IS NULL
  ) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_pickup_menu_review_menu_idx')
    AND indrelid=to_regclass('food_pickup_menu_reviews') AND indisvalid) AS present`);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete pickup menu review');
}
