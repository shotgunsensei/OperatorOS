import {sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {db} from '../../db.js';
import {registerMenuDefinition} from './food-register-menu.js';
import {authorizeFoodStockManager,recipeKey,RegisterStockError} from './food-register-stock.js';
import {fixedRequirements} from './food-register-sale-usage.js';
import {prepDeliveryCostSources} from './food-stock-reorder.js';
import {estimateComponentCost} from './food-register-cost-estimate.js';
import {readModifierRecipe} from './food-modifier-recipe-evidence.js';
import {quoteRegisterMenuSelection} from '@operatoros/sdk/food-register-pricing';

const max=999_999_999;
const choiceIds=z.array(recipeKey).max(64).refine(ids=>new Set(ids).size===ids.length).transform(ids=>[...ids].sort());
export const prepPlanInput=z.object({lines:z.array(z.object({itemId:recipeKey,variantId:recipeKey,quantity:z.number().int().min(1).max(500),
  modifierIds:choiceIds.optional()}).strict())
  .min(1).max(12).refine(rows=>new Set(rows.map(x=>JSON.stringify([x.itemId,x.variantId,x.modifierIds??null]))).size===rows.length)}).strict();
export type PrepPlanInput=z.infer<typeof prepPlanInput>;
type Scope={tenant:string;station:string;actor:string};
type Unit='g'|'mL'|'each';
type PlannedLine=PrepPlanInput['lines'][number]&{name:string;variantName:string;recipeId:string|null;recipeRevision:number|null;
  status:'covered'|'missing_recipe'|'unsupported_modifiers'|'quantity_limit';recipeKind?:'base'|'exact_modifier';components?:{ingredientId:string;unit:Unit;quantity:number}[]};
type Ingredient={ingredientId:string;name:string;unit:Unit;required:number;onHand:number|null;revision:number|null;shortage:number|null};

/** Internal point-in-time worksheet. Never records an order, stock movement, cap or reservation. */
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function readFoodPrepPlanInTransaction(tx:Tx,s:Scope,menuId:string,input:PrepPlanInput){
    // The active menu, recipe revisions, and balances must all be from one
    // read-consistent snapshot. No locks, writes or inventory reservation.
    await authorizeFoodStockManager(tx,s,false);
    const menu=(await tx.execute<{id:string;definition:unknown;observedAt:Date|string}>(sql`
      SELECT id,definition,transaction_timestamp() AS "observedAt" FROM food_register_menus
      WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND effective_at<=transaction_timestamp()
      ORDER BY effective_at DESC LIMIT 1`)).rows[0];
    if(menu?.id!==menuId)throw new RegisterStockError('REGISTER_RECIPE_MENU_CHANGED');
    const parsed=registerMenuDefinition.safeParse(menu.definition);
    if(!parsed.success)throw new RegisterStockError('REGISTER_RECIPE_MENU_CHANGED');
    const lines:PlannedLine[]=[];
    const requirements=new Map<string,{unit:Unit;quantity:bigint}>();
    // Bound maximum selected variants x exact native recipe component limit.
    const selected=await tx.execute<{itemId:string;variantId:string;recipeId:string|null;revision:number|null;components:unknown}>(sql`
      SELECT x."itemId",x."variantId",r.id AS "recipeId",r.revision,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('ingredientId',c.ingredient_id,'unit',c.ingredient_unit,'quantity',c.quantity)
          ORDER BY c.ingredient_id),'[]'::jsonb) FROM food_register_recipe_ingredients c
          WHERE c.tenant_id=${s.tenant} AND c.station_id=${s.station} AND c.recipe_id=r.id) AS components
      FROM jsonb_to_recordset(${JSON.stringify(input.lines)}::jsonb) AS x("itemId" text,"variantId" text,quantity integer)
      LEFT JOIN LATERAL(SELECT id,revision FROM food_register_recipes WHERE tenant_id=${s.tenant} AND station_id=${s.station}
        AND menu_id=${menuId} AND item_id=x."itemId" AND variant_id=x."variantId" ORDER BY revision DESC LIMIT 1) r ON true`);
    for(const choice of input.lines){
      const item=parsed.data.items.find(i=>i.id===choice.itemId),variant=item?.variants.find(v=>v.id===choice.variantId);
      if(!item||!variant)throw new RegisterStockError('REGISTER_STOCK_NOT_FOUND');
      let basis=selected.rows.find(row=>row.itemId===choice.itemId&&row.variantId===choice.variantId);
      let recipeKind:'base'|'exact_modifier'='base';
      const explicit=choice.modifierIds;
      let unresolved=item.modifierGroups.length>0&&explicit===undefined;
      if(explicit!==undefined){
        try{quoteRegisterMenuSelection(parsed.data,{tipCents:0,lines:[{itemId:choice.itemId,variantId:choice.variantId,quantity:1,modifierIds:explicit}]});}
        catch{throw new RegisterStockError('REGISTER_STOCK_NOT_FOUND');}
        if(explicit.length){
          recipeKind='exact_modifier';
          const found=await readModifierRecipe(tx,{tenant:s.tenant,station:s.station,menu:menuId,itemId:choice.itemId,variantId:choice.variantId,modifierIds:explicit});
          unresolved=found.state!=='found';
          basis=found.state==='found'?{itemId:choice.itemId,variantId:choice.variantId,recipeId:found.value.id,revision:found.value.revision,components:found.value.ingredients}:undefined;
        }
      }
      const components=fixedRequirements.safeParse(basis?.components);
      const line:PlannedLine={...choice,name:item.name,variantName:variant.name,recipeId:unresolved?null:basis?.recipeId??null,
        recipeRevision:unresolved?null:basis?.revision??null,status:'covered',...(explicit!==undefined?{recipeKind}:{})};
      if(unresolved)line.status='unsupported_modifiers';
      else if(!basis?.recipeId||!Number.isSafeInteger(basis.revision)||!components.success||components.data.length<1||components.data.length>25)line.status='missing_recipe';
      else for(const component of components.data){
        const prior=requirements.get(component.ingredientId),quantity=(prior?.quantity??0n)+BigInt(component.quantity)*BigInt(choice.quantity);
        if(prior&&prior.unit!==component.unit||quantity>BigInt(max)){line.status='quantity_limit';break;}
        requirements.set(component.ingredientId,{unit:component.unit,quantity});
      }
      if(line.status==='covered'&&components.success)line.components=components.data;
      lines.push(line);
    }
    const common={stationId:s.station,menuId,observedAt:new Date(menu.observedAt).toISOString(),lines};
    // Incomplete recipe coverage must never present partial totals as the full batch.
    if(lines.some(line=>line.status!=='covered'))return {...common,status:'coverage_unknown' as const,ingredients:[] as Ingredient[]};
    const current=await tx.execute<{id:string;name:string;unit:Unit;onHand:number|null;revision:number}>(sql`
      SELECT id,name,unit,on_hand AS "onHand",revision FROM food_register_ingredients
      WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id IN (${sql.join([...requirements.keys()].map(id=>sql`${id}::uuid`),sql`,`)})`);
    const ingredients:Ingredient[]=[];
    for(const [ingredientId,needed] of requirements){
      const row=current.rows.find(r=>r.id===ingredientId);
      // Changed/missing ingredient unit cannot produce an apparently valid shortage.
      if(!row||row.unit!==needed.unit||!Number.isSafeInteger(row.revision)||row.revision<0||
         row.onHand!==null&&(!Number.isSafeInteger(row.onHand)||row.onHand<0||row.onHand>max))
        return {...common,status:'coverage_unknown' as const,ingredients:[] as Ingredient[]};
      const required=Number(needed.quantity);
      ingredients.push({ingredientId,name:row.name,unit:row.unit,required,onHand:row.onHand,revision:row.revision,
        shortage:row.onHand===null?null:Math.max(0,required-row.onHand)});
    }
    return {...common,status:ingredients.some(i=>i.onHand===null)?'balance_unknown' as const:'recorded_balances' as const,
      ingredients:ingredients.sort((a,b)=>a.name.localeCompare(b.name)||a.ingredientId.localeCompare(b.ingredientId))};
}
function canonical(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
export function prepRunDigest(value:unknown){return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');}
export function prepPlanBasis(plan:Awaited<ReturnType<typeof readFoodPrepPlanInTransaction>>){
  const {observedAt:_,...facts}=plan;return prepRunDigest(facts);
}
export async function readFoodPrepPlan(s:Scope,menuId:string,input:PrepPlanInput){
  return db.transaction(async tx=>{const plan=await readFoodPrepPlanInTransaction(tx,s,menuId,input);return {...plan,basis:prepPlanBasis(plan)};},
    {isolationLevel:'repeatable read',accessMode:'read only'});
}

export const prepCostInput=prepPlanInput.extend({basis:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
/** A replacement-price planning comparison, not FIFO, inventory valuation or actual COGS. */
export async function readPrepCostSources(s:Scope,menuId:string,input:z.infer<typeof prepCostInput>){
 return db.transaction(async tx=>{
  const plan=await readFoodPrepPlanInTransaction(tx,s,menuId,{lines:input.lines});
  const basis=prepPlanBasis(plan);if(basis!==input.basis)throw new RegisterStockError('REGISTER_RECIPE_CHANGED');
  const common={stationId:s.station,menuId,basis,observedAt:plan.observedAt};
  if(plan.status==='coverage_unknown'||plan.ingredients.length>25)return {...common,status:'unavailable' as const,ingredients:[]};
  const ingredients=[];
  for(const item of plan.ingredients){
   const sources=await prepDeliveryCostSources(tx,{...s,ingredient:item.ingredientId},item.unit);
   ingredients.push({ingredientId:item.ingredientId,name:item.name,unit:item.unit,required:item.required,sources:sources.map(source=>({...source,estimatedCents:estimateComponentCost({...source,quantity:item.required}).toString()}))});
  }
  return {...common,status:ingredients.every(row=>row.sources.length>0)?'available' as const:'missing_sources' as const,ingredients};
 },{isolationLevel:'repeatable read',accessMode:'read only'});
}
