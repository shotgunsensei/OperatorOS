import type {Pool} from 'pg';
import {databasePool} from '../../db.js';

export async function ensureFoodRecipeYield(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`
    ALTER TABLE food_register_recipes ADD COLUMN IF NOT EXISTS batch_yield integer NOT NULL DEFAULT 1;
    DO $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='food_register_recipes'::regclass AND conname='food_recipe_batch_yield_ck') THEN
        ALTER TABLE food_register_recipes ADD CONSTRAINT food_recipe_batch_yield_ck CHECK(batch_yield BETWEEN 1 AND 1000);
      END IF;
    END $$;
  `);
}
export async function verifyFoodRecipeYield(pool:Pick<Pool,'query'>=databasePool){
  const check=await pool.query<{present:boolean}>(`SELECT EXISTS(
    SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid=to_regclass('food_register_recipes') AND a.attname='batch_yield' AND a.atttypid='integer'::regtype
      AND a.attnotnull AND NOT a.attisdropped AND pg_get_expr(d.adbin,d.adrelid)='1'
  ) AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=to_regclass('food_register_recipes')
    AND c.conname='food_recipe_batch_yield_ck' AND c.contype='c' AND c.convalidated) AS present`);
  if(!check.rows[0]?.present)throw new Error('Database release verification failed: incomplete Food Truck recipe yield');
}
