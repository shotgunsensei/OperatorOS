import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodStockManager,RegisterStockError,stockId,recipeKey} from './food-register-stock.js';
import {registerMenuDefinition} from './food-register-menu.js';
import {quoteRegisterMenuSelection} from '@operatoros/sdk/food-register-pricing';
import {modifierRecipeKind,modifierPrivate,modifierSelection,parseModifierRecipe,readModifierRecipe} from './food-modifier-recipe-evidence.js';

type Scope={tenant:string;station:string;actor:string};
const selection=z.object({itemId:recipeKey,variantId:recipeKey,modifierIds:modifierSelection}).strict();
export const modifierRecipeQuery=selection.extend({modifierIds:z.string().max(3200).transform(raw=>raw.split(',')).pipe(modifierSelection)}).strict();
export const modifierRecipeInput=selection.extend({baseRecipeId:stockId.nullable(),completeRecipe:z.literal(true),
  ingredients:z.array(z.object({ingredientId:stockId,quantity:z.number().int().min(1).max(999999999)}).strict()).min(1).max(25)
    .refine(v=>new Set(v.map(c=>c.ingredientId)).size===v.length).transform(v=>[...v].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)))}).strict();
type Input=z.infer<typeof modifierRecipeInput>;
const changed=()=>new RegisterStockError('REGISTER_RECIPE_CHANGED');
const conflict=()=>new RegisterStockError('REGISTER_RECIPE_CONFLICT');
type Tx=Pick<typeof db,'execute'>;
async function checkMenu(tx:Tx,s:Scope,menu:string,input:z.infer<typeof selection>){
  const active=(await tx.execute<{id:string;definition:unknown}>(sql`SELECT id,definition FROM food_register_menus WHERE tenant_id=${s.tenant}
    AND station_id=${s.station} AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1`)).rows[0];
  if(active?.id!==menu)throw new RegisterStockError('REGISTER_RECIPE_MENU_CHANGED');
  const parsed=registerMenuDefinition.safeParse(active.definition);
  if(!parsed.success)throw changed();
  try{quoteRegisterMenuSelection(parsed.data,{tipCents:0,lines:[{...input,quantity:1}]});}
  catch{throw new RegisterStockError('REGISTER_STOCK_NOT_FOUND');}
}
export async function loadModifierRecipe(s:Scope,menu:string,input:z.infer<typeof selection>){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);await checkMenu(tx,s,menu,input);
    const result=await readModifierRecipe(tx,{...s,menu,...input});
    if(result.state==='invalid')throw conflict();return {recipe:result.state==='found'?result.value:null};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
}
/** Historical complete configuration templates are source evidence only, never inherited. */
export async function listModifierRecipeCarryForward(s:Scope,menu:string,input:z.infer<typeof selection>){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);await checkMenu(tx,s,menu,input);
    const menus=await tx.execute<{id:string;definition:unknown}>(sql`SELECT m.id,m.definition FROM food_register_menus m WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station} AND m.id<>${menu} AND m.effective_at<=statement_timestamp() AND EXISTS(SELECT 1 FROM module_workflow_items w WHERE ${modifierPrivate(s.tenant)} AND w.data->>'stationId'=${s.station} AND w.data->>'menuId'=m.id::text AND w.data->>'itemId'=${input.itemId} AND w.data->>'variantId'=${input.variantId} AND w.data->'modifierIds'=${JSON.stringify(input.modifierIds)}::jsonb) ORDER BY m.effective_at DESC,m.id LIMIT 25`);
    const current=await tx.execute<{id:string;name:string;unit:string}>(sql`SELECT id,name,unit FROM food_register_ingredients WHERE tenant_id=${s.tenant} AND station_id=${s.station}`);
    const ingredients=new Map(current.rows.map(row=>[row.id,row]));
    const candidates=[];
    for(const source of menus.rows){
      const parsed=registerMenuDefinition.safeParse(source.definition);if(!parsed.success)continue;
      try{quoteRegisterMenuSelection(parsed.data,{tipCents:0,lines:[{...input,quantity:1}]});}catch{continue;}
      const historical=await readModifierRecipe(tx,{...s,menu:source.id,...input});if(historical.state!=='found')continue;
      const value=historical.value;if(value.ingredients.some(c=>ingredients.get(c.ingredientId)?.unit!==c.unit))continue;
      const item=parsed.data.items.find(i=>i.id===input.itemId),variant=item?.variants.find(v=>v.id===input.variantId);if(!item||!variant)continue;
      candidates.push({...value,sourceMenuLabel:parsed.data.label,sourceItemName:item.name,sourceVariantName:variant.name,sourceOptionNames:item.modifierGroups.flatMap(g=>g.options.filter(o=>input.modifierIds.includes(o.id)).map(o=>o.name))});
    }
    return {stationId:s.station,menuId:menu,...input,candidates};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
}
export async function publishModifierRecipe(s:Scope,menu:string,commandId:string,input:Input){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,true);
    const scope={...s,menu,itemId:input.itemId,variantId:input.variantId,modifierIds:input.modifierIds};
    const prior=(await tx.execute<{id:string;actorId:string;status:string;version:number;data:unknown}>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data
      FROM module_workflow_items WHERE ${modifierPrivate(s.tenant)} AND id=${commandId}`)).rows[0];
    if(prior){
      const row=parseModifierRecipe(prior);
      if(!row||row.actorId!==s.actor||row.stationId!==s.station||row.menuId!==menu||row.itemId!==input.itemId||row.variantId!==input.variantId||
        row.baseRecipeId!==input.baseRecipeId||JSON.stringify(row.modifierIds)!==JSON.stringify(input.modifierIds)||
        JSON.stringify(row.ingredients.map(({ingredientId,quantity})=>({ingredientId,quantity})))!==JSON.stringify(input.ingredients))throw conflict();
      return {created:false,value:row};
    }
    await checkMenu(tx,s,menu,input);
    const latest=await readModifierRecipe(tx,scope);
    if(latest.state==='invalid')throw conflict();
    const current=latest.state==='found'?latest.value:null;
    if((current?.id??null)!==input.baseRecipeId||(current?.revision??0)>=2147483647)throw changed();
    const ingredients=(await tx.execute<{ingredientId:string;unit:'g'|'mL'|'each'}>(sql`SELECT id AS "ingredientId",unit FROM food_register_ingredients
      WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id IN (${sql.join(input.ingredients.map(c=>sql`${c.ingredientId}::uuid`),sql`,`)})
      ORDER BY id FOR SHARE`)).rows;
    if(ingredients.length!==input.ingredients.length||ingredients.some((c,i)=>c.ingredientId!==input.ingredients[i].ingredientId))throw new RegisterStockError('REGISTER_STOCK_NOT_FOUND');
    const data={stationId:s.station,menuId:menu,itemId:input.itemId,variantId:input.variantId,modifierIds:input.modifierIds,
      actorId:s.actor,revision:(current?.revision??0)+1,baseRecipeId:input.baseRecipeId,publishedAt:new Date().toISOString(),
      ingredients:ingredients.map((c,i)=>({...c,quantity:input.ingredients[i].quantity}))};
    const row=(await tx.execute<{id:string;actorId:string;status:string;version:number;data:unknown}>(sql`INSERT INTO module_workflow_items
      (id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${modifierRecipeKind},'Exact modified recipe','published',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0];
    const value=row?parseModifierRecipe(row):null;if(!value)throw conflict();
    return {created:true,value};
  });
}
