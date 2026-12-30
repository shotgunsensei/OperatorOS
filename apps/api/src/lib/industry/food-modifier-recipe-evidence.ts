import {sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../../db.js';

export const modifierRecipeKind='private_food_modifier_recipe_v1';
const id=z.string().uuid();
const key=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
export const modifierSelection=z.array(key).min(1).max(64).refine(v=>new Set(v).size===v.length).transform(v=>[...v].sort());
const component=z.object({ingredientId:id,unit:z.enum(['g','mL','each']),quantity:z.number().int().min(1).max(999999999)}).strict();
export const modifierRecipeDocument=z.object({stationId:id,menuId:id,itemId:key,variantId:key,modifierIds:modifierSelection,
  actorId:id,revision:z.number().int().min(1).max(2147483647),baseRecipeId:id.nullable(),publishedAt:z.string().datetime(),
  ingredients:z.array(component).min(1).max(25).refine(v=>new Set(v.map(c=>c.ingredientId)).size===v.length)}).strict();
export type ModifierRecipeDocument=z.infer<typeof modifierRecipeDocument>;
type Scope={tenant:string;station:string;menu:string;itemId:string;variantId:string;modifierIds:readonly string[]};
type Row={id:string;actorId:string;status:string;version:number;data:unknown};
const fields=sql`id,created_by_user_id AS "actorId",status,version,data`;
export const modifierPrivate=(tenant:string)=>sql`tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${modifierRecipeKind} AND deleted_at IS NULL`;
export function parseModifierRecipe(row:Row){
  const parsed=modifierRecipeDocument.safeParse(row.data);
  if(!parsed.success||!id.safeParse(row.id).success||row.status!=='published'||row.version!==1||row.actorId!==parsed.data.actorId)return null;
  return {id:row.id,...parsed.data};
}
export function matchesModifierRecipe(row:ReturnType<typeof parseModifierRecipe>,s:Scope){
  return !!row&&row.stationId===s.station&&row.menuId===s.menu&&row.itemId===s.itemId&&row.variantId===s.variantId&&
    JSON.stringify(row.modifierIds)===JSON.stringify([...s.modifierIds].sort());
}
export async function readModifierRecipe(tx:Pick<typeof db,'execute'>,s:Scope,exactId?:string){
  const rows=await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${modifierPrivate(s.tenant)}
    AND data->>'stationId'=${s.station} AND data->>'menuId'=${s.menu} AND data->>'itemId'=${s.itemId}
    AND data->>'variantId'=${s.variantId} AND data->'modifierIds'=${JSON.stringify([...s.modifierIds].sort())}::jsonb
    AND (${exactId??null}::varchar IS NULL OR id=${exactId??null})
    ORDER BY CASE WHEN data->>'revision' ~ '^[1-9][0-9]{0,9}$' THEN (data->>'revision')::bigint ELSE 0 END DESC LIMIT 2`);
  if(!rows.rows.length)return {state:'missing' as const};
  const first=parseModifierRecipe(rows.rows[0]),second=rows.rows[1]?parseModifierRecipe(rows.rows[1]):null;
  if(!first||!matchesModifierRecipe(first,s)||rows.rows[1]&&(!second||second.revision===first.revision||
    !matchesModifierRecipe(second,s)))return {state:'invalid' as const};
  return {state:'found' as const,value:first};
}
