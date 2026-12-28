import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { db } from '../../db.js';
import {readModifierRecipe} from './food-modifier-recipe-evidence.js';

const maximum=999_999_999;
const ingredientRequirement=z.object({
  ingredientId:z.string().uuid(),unit:z.enum(['g','mL','each']),quantity:z.number().int().min(1).max(maximum),
}).strict();
export const fixedRequirements=z.array(ingredientRequirement).max(1250)
  .refine(rows=>new Set(rows.map(row=>row.ingredientId)).size===rows.length);
const coverageValues=z.enum(['covered','missing_recipe','unsupported_modifiers','quantity_limit']);
type Coverage=z.infer<typeof coverageValues>;
export type SaleUsageStatus=Exclude<Coverage,'covered'>|'deducted'|'offline_untracked'|'no_accepted_snapshot'|
  'uncounted_stock'|'insufficient_stock'|'ingredient_changed';
type Requirement=z.infer<typeof ingredientRequirement>;
type Selection={itemId:string;variantId:string;quantity:number;modifierIds:readonly string[]};
type RecipeScope={tenant:string;station:string;drawer:string;menu:string;order:string};

type Picked={itemId:string;variantId:string;quantity:number;recipeId:string|null;recipeRevision:number|null;components:unknown};

// Admission already holds the station NO KEY UPDATE lock shared with recipe
// publications. Never read a newly published recipe when retrying a saved order.
export async function pinRegisterSaleRecipe(tx:Pick<typeof db,'execute'>,s:RecipeScope,lines:readonly Selection[]) {
  const selection=lines.map(({itemId,variantId,quantity},index)=>({itemId,variantId,quantity,line_index:index}));
  const picked=await tx.execute<Picked>(sql`
    SELECT placed."itemId",placed."variantId",placed.quantity,list.id AS "recipeId",list.revision AS "recipeRevision",
      (SELECT coalesce(jsonb_agg(jsonb_build_object('ingredientId',c.ingredient_id,
        'unit',c.ingredient_unit,'quantity',c.quantity) ORDER BY c.ingredient_id),'[]'::jsonb)
      FROM food_register_recipe_ingredients c
      WHERE c.tenant_id=${s.tenant} AND c.station_id=${s.station} AND c.recipe_id=list.id) AS components
    FROM jsonb_to_recordset(${JSON.stringify(selection)}::jsonb)
      AS placed("itemId" text,"variantId" text,quantity integer,line_index integer)
    LEFT JOIN LATERAL (
      SELECT r.id,r.revision FROM food_register_recipes r
      WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND r.menu_id=${s.menu}
        AND r.item_id=placed."itemId" AND r.variant_id=placed."variantId"
      ORDER BY r.revision DESC LIMIT 1
    ) list ON true ORDER BY placed.line_index`);
  if(picked.rows.length!==lines.length)throw new Error('Ingredient recipe snapshot repeated or lost a sale line');

  let coverage:Coverage='covered';
  const plans=picked.rows.map((line,index)=>({...line,modifierIds:lines[index].modifierIds,modifierRecipeId:null as string|null}));
  for(const plan of plans){
    if(!plan.modifierIds.length)continue;
    const saved=await readModifierRecipe(tx,{tenant:s.tenant,station:s.station,menu:s.menu,itemId:plan.itemId,variantId:plan.variantId,modifierIds:plan.modifierIds});
    if(saved.state!=='found'){coverage='unsupported_modifiers';break;}
    plan.recipeId=saved.value.id;plan.recipeRevision=saved.value.revision;plan.components=saved.value.ingredients;plan.modifierRecipeId=saved.value.id;
  }
  const quantities=new Map<string,{unit:Requirement['unit']; quantity:bigint}>();
  if(coverage==='covered'){
    for(const line of plans){
      const recipe=fixedRequirements.safeParse(line.components);
      if(!line.recipeId||!recipe.success||!recipe.data.length){coverage='missing_recipe';break;}
      for(const component of recipe.data){
        const prior=quantities.get(component.ingredientId);
        if(prior&&prior.unit!==component.unit){coverage='quantity_limit';break;}
        const quantity=(prior?.quantity??0n)+BigInt(component.quantity)*BigInt(line.quantity);
        if(quantity>BigInt(maximum)){coverage='quantity_limit';break;}
        quantities.set(component.ingredientId,{unit:component.unit,quantity});
      }
      if(coverage!=='covered')break;
    }
  }
  const requirements=coverage==='covered'?[...quantities.entries()].sort(([left],[right])=>left.localeCompare(right))
    .map(([ingredientId,{unit,quantity}])=>({ingredientId,unit,quantity:Number(quantity)})):[];
  const recipeLines=plans.map(({itemId,variantId,quantity,recipeId,recipeRevision,modifierRecipeId,modifierIds})=>
    ({itemId,variantId,quantity,recipeId,recipeRevision,...(modifierRecipeId?{modifierRecipeId,modifierIds:[...modifierIds].sort()}:{})}));
  await tx.execute(sql`INSERT INTO food_register_sale_recipe_snapshots
    (tenant_id,station_id,drawer_id,order_id,menu_id,coverage,recipe_lines,requirements)
    VALUES (${s.tenant},${s.station},${s.drawer},${s.order},${s.menu},${coverage},
      ${JSON.stringify(recipeLines)}::jsonb,${JSON.stringify(requirements)}::jsonb)`);
}

type Settlement={tenant:string;drawer:string;order:string;receipt:string;actor:string;offline:boolean};
type IngredientRow={id:string;unit:string;on_hand:number|null;revision:number};

/** Runs inside the existing successful final cash posting transaction only. */
export async function postRegisterSaleUsage(client:PoolClient,s:Settlement) {
  const order=(await client.query<{station_id:string;menu_id:string;coverage:unknown;requirements:unknown}>(`
    SELECT o.station_id,o.menu_id,p.coverage,p.requirements FROM food_register_orders o
    LEFT JOIN food_register_sale_recipe_snapshots p ON p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id
      AND p.station_id=o.station_id AND p.menu_id=o.menu_id
    WHERE o.tenant_id=$1 AND o.drawer_id=$2 AND o.id=$3 AND o.remaining_cents=0 AND o.voided_at IS NULL
      AND o.station_id IS NOT NULL AND o.menu_id IS NOT NULL
  `,[s.tenant,s.drawer,s.order])).rows[0];
  if(!order)throw new Error('Final cash receipt lacks station order authority');
  const {station_id:station}=order;
  let status:SaleUsageStatus='no_accepted_snapshot';
  let deductions:Array<{basis:IngredientRow;quantity:number}>=[];
  if(s.offline)status='offline_untracked';
  else{
    const coverage=coverageValues.safeParse(order.coverage);
    if(coverage.success&&coverage.data!=='covered')status=coverage.data;
    else if(coverage.success){
      const requirements=fixedRequirements.safeParse(order.requirements);
      if(requirements.success&&requirements.data.length){
        // Drawer and paid order are already locked. Do not acquire the station
        // lock here: pickup controls acquire station before inspecting drawer.
        // Existing stock writes take ingredient row locks; UUID order keeps
        // multi-ingredient writes deterministic under retries and concurrency.
        const current=(await client.query<IngredientRow>(`SELECT id,unit,on_hand,revision
          FROM food_register_ingredients WHERE tenant_id=$1 AND station_id=$2 AND id=ANY($3::uuid[])
          ORDER BY id FOR UPDATE`,[s.tenant,station,requirements.data.map(row=>row.ingredientId)])).rows;
        const byId=new Map(current.map(row=>[row.id,row]));
        status='deducted';
        for(const required of requirements.data){
          const basis=byId.get(required.ingredientId);
          if(!basis||basis.unit!==required.unit){status='ingredient_changed';break;}
          if(basis.on_hand===null){status='uncounted_stock';break;}
          if(basis.on_hand<required.quantity){status='insufficient_stock';break;}
          if(basis.revision>=2_147_483_647){status='quantity_limit';break;}
          deductions.push({basis,quantity:required.quantity});
        }
        if(status!=='deducted')deductions=[];
      }
    }
  }
  const outcome=await client.query(`INSERT INTO food_register_sale_stock_usage
    (tenant_id,station_id,drawer_id,order_id,receipt_id,status,recorded_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,[s.tenant,station,s.drawer,s.order,s.receipt,status,s.actor]);
  if(outcome.rowCount!==1)throw new Error('Paid recipe usage outcome was not recorded');
  if(!deductions.length)return;

  // The balance movement and its evidence are a single statement inside cash.
  const input=deductions.map(({basis,quantity})=>({ingredient_id:basis.id,start_revision:basis.revision,quantity,unit:basis.unit}));
  const applied=await client.query(`WITH plan AS (
      SELECT ingredient_id,start_revision,quantity,unit FROM
        jsonb_to_recordset($5::jsonb) AS planned(ingredient_id uuid,start_revision integer,quantity integer,unit text)
    ), changed AS (
      UPDATE food_register_ingredients i SET on_hand=i.on_hand-plan.quantity,revision=i.revision+1
      FROM plan WHERE i.tenant_id=$1 AND i.station_id=$2 AND i.id=plan.ingredient_id
        AND i.revision=plan.start_revision AND i.unit=plan.unit AND i.on_hand>=plan.quantity
      RETURNING i.id,i.revision,i.on_hand
    ) INSERT INTO food_register_sale_stock_components
      (tenant_id,station_id,drawer_id,receipt_id,ingredient_id,revision,quantity,on_hand,unit)
      SELECT $1,$2,$3,$4,c.id,c.revision,p.quantity,c.on_hand,p.unit
      FROM changed c JOIN plan p ON p.ingredient_id=c.id`,[s.tenant,station,s.drawer,s.receipt,JSON.stringify(input)]);
  if(applied.rowCount!==deductions.length)throw new Error('Paid recipe usage did not apply atomically');
}
