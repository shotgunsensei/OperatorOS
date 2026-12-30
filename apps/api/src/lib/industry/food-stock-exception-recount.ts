import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodStockManager,exceptionRecountReasonPrefix,RegisterStockError,stockId,recipeKey} from './food-register-stock.js';
import {fixedRequirements,type SaleUsageStatus} from './food-register-sale-usage.js';
import {readModifierRecipe,modifierSelection} from './food-modifier-recipe-evidence.js';

type Scope={tenant:string;station:string;actor:string;receipt:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Unit='g'|'mL'|'each';
const limit=12;
const maximum=999_999_999;
const maxRevision=2_147_483_647;
const revision=z.number().int().min(0).max(maxRevision-1);
const count=z.object({ingredientId:stockId,unit:z.enum(['g','mL','each']),revision,quantity:z.number().int().min(0).max(maximum)}).strict();
export const exceptionRecountInput=z.object({confirmed:z.literal(true),counts:z.array(count).min(1).max(limit)
  .refine(rows=>new Set(rows.map(row=>row.ingredientId)).size===rows.length)
  .transform(rows=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)))}).strict();
type Input=z.infer<typeof exceptionRecountInput>;
type Ingredient={ingredientId:string;unit:Unit;name:string;requiredQuantity:number;onHand:number|null;revision:number};
type Usage={usageStatus:SaleUsageStatus;menuId:string;coverage:unknown;requirements:unknown;recipeLines:unknown;acceptedLines:unknown;sourceValid:boolean};
const selectable=z.object({itemId:recipeKey,variantId:recipeKey,quantity:z.number().int().min(1).max(100)}).strict();
const accepted=selectable.extend({modifierIds:z.array(recipeKey).max(64)}).strict().array().min(1).max(50);
const pinned=selectable.extend({recipeId:stockId,recipeRevision:z.number().int().positive(),modifierRecipeId:stockId.optional(),modifierIds:modifierSelection.optional()}).strict().array().min(1).max(50);
const unavailable=(receiptId:string,usageStatus:SaleUsageStatus)=>({state:'unavailable' as const,receiptId,usageStatus,ingredients:[] as Ingredient[]});
const notFound=()=>new RegisterStockError('REGISTER_STOCK_NOT_FOUND');
const changed=()=>new RegisterStockError('REGISTER_STOCK_CHANGED');
const conflict=()=>new RegisterStockError('REGISTER_STOCK_CONFLICT');
const unusable=()=>new RegisterStockError('REGISTER_RECOUNT_UNAVAILABLE');
const sorted=<T extends {ingredientId:string}>(rows:readonly T[])=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId));

// The physical recount corrects present measured balances, not historical
// recipe deduction, payment or receipt state. Verify the exact immutable paid
// order and original pinned component map before showing a single ingredient.
async function readBasis(tx:Tx,s:Scope,lock:boolean){
  const source=await tx.execute<Usage>(sql`
    SELECT u.status AS "usageStatus",o.menu_id AS "menuId",snap.coverage,snap.requirements,
      snap.recipe_lines AS "recipeLines",o.create_request->'lines' AS "acceptedLines",
      coalesce(o.remaining_cents=0 AND o.voided_at IS NULL AND cash.remaining_cents=0 AND cash.receipt_quote=o.quote
      AND cash.order_id=o.id AND snap.order_id=o.id AND NOT EXISTS (
        SELECT 1 FROM food_register_sale_stock_components c
        WHERE c.tenant_id=u.tenant_id AND c.station_id=u.station_id AND c.drawer_id=u.drawer_id AND c.receipt_id=u.receipt_id
      ),false) AS "sourceValid"
    FROM food_register_sale_stock_usage u
    JOIN food_register_orders o ON o.tenant_id=u.tenant_id AND o.station_id=u.station_id AND o.drawer_id=u.drawer_id AND o.id=u.order_id
    JOIN food_register_cash_postings cash ON cash.tenant_id=u.tenant_id AND cash.drawer_id=u.drawer_id AND cash.receipt_id=u.receipt_id
    LEFT JOIN food_register_sale_recipe_snapshots snap ON snap.tenant_id=o.tenant_id AND snap.station_id=o.station_id
      AND snap.drawer_id=o.drawer_id AND snap.order_id=o.id AND snap.menu_id=o.menu_id
    WHERE u.tenant_id=${s.tenant} AND u.station_id=${s.station} AND u.receipt_id=${s.receipt}`);
  if(source.rows.length!==1)throw notFound();
  const original=source.rows[0],failed=unavailable(s.receipt,original.usageStatus);
  if(!original.sourceValid||!['uncounted_stock','insufficient_stock'].includes(original.usageStatus)||original.coverage!=='covered')return failed;
  const requirements=fixedRequirements.safeParse(original.requirements);
  const lines=pinned.safeParse(original.recipeLines),selection=accepted.safeParse(original.acceptedLines);
  if(!requirements.success||!requirements.data.length||requirements.data.length>limit||!lines.success||!selection.success||
    lines.data.length!==selection.data.length||lines.data.some((line,i)=>line.itemId!==selection.data[i].itemId
      ||line.variantId!==selection.data[i].variantId||line.quantity!==selection.data[i].quantity||
      JSON.stringify(line.modifierIds??[])!==JSON.stringify([...selection.data[i].modifierIds].sort())||
      (selection.data[i].modifierIds.length>0?line.modifierRecipeId!==line.recipeId:line.modifierRecipeId!==undefined)))return failed;

  // Recompute the stored requirement set from the exact immutable recipe
  // editions originally pinned. Missing, duplicate, drifted or invalid
  // components never silently shrink the list of ingredients to count.
  const recipeIds=[...new Set(lines.data.filter(line=>!line.modifierRecipeId).map(line=>line.recipeId))];
  const recipes=await tx.execute<{id:string;itemId:string;variantId:string;revision:number;components:unknown}>(sql`
    SELECT r.id,r.item_id AS "itemId",r.variant_id AS "variantId",r.revision,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('ingredientId',c.ingredient_id,'unit',c.ingredient_unit,
        'quantity',c.quantity) ORDER BY c.ingredient_id),'[]'::jsonb) FROM food_register_recipe_ingredients c
        WHERE c.tenant_id=r.tenant_id AND c.station_id=r.station_id AND c.recipe_id=r.id) AS components
    FROM food_register_recipes r WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND r.menu_id=${original.menuId}
      AND r.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(recipeIds)}::jsonb))`);
  if(recipes.rows.length!==recipeIds.length)return failed;
  const totals=new Map<string,{ingredientId:string;unit:Unit;quantity:number}>();
  for(const line of lines.data){
    let raw:unknown;
    if(line.modifierRecipeId&&line.modifierIds){
      const recipe=await readModifierRecipe(tx,{tenant:s.tenant,station:s.station,menu:original.menuId,itemId:line.itemId,
        variantId:line.variantId,modifierIds:line.modifierIds},line.modifierRecipeId);
      if(recipe.state!=='found'||recipe.value.revision!==line.recipeRevision)return failed;
      raw=recipe.value.ingredients;
    }else{
      const recipe=recipes.rows.find(r=>r.id===line.recipeId);
      if(!recipe||recipe.itemId!==line.itemId||recipe.variantId!==line.variantId||recipe.revision!==line.recipeRevision)return failed;
      raw=recipe.components;
    }
    const components=fixedRequirements.safeParse(raw);
    if(!components.success||!components.data.length)return failed;
    for(const row of components.data){
      const prior=totals.get(row.ingredientId),quantity=BigInt(prior?.quantity??0)+BigInt(row.quantity)*BigInt(line.quantity);
      if((prior&&prior.unit!==row.unit)||quantity>BigInt(maximum))return failed;
      totals.set(row.ingredientId,{ingredientId:row.ingredientId,unit:row.unit,quantity:Number(quantity)});
    }
  }
  const verified=sorted([...totals.values()]),frozen=sorted(requirements.data);
  if(verified.length!==frozen.length||verified.some((r,i)=>r.ingredientId!==frozen[i].ingredientId||r.unit!==frozen[i].unit||r.quantity!==frozen[i].quantity))
    return failed;
  const ids=verified.map(r=>r.ingredientId);
  const current=(await tx.execute< Omit<Ingredient,'requiredQuantity'> >(sql`
    SELECT id AS "ingredientId",name,unit,on_hand AS "onHand",revision FROM food_register_ingredients
    WHERE tenant_id=${s.tenant} AND station_id=${s.station}
      AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
    ORDER BY id ${lock?sql`FOR UPDATE`:sql``}`)).rows;
  if(current.length!==verified.length||current.some((r,i)=>r.ingredientId!==verified[i].ingredientId||r.unit!==verified[i].unit))
    return failed;
  return {state:'countable' as const,receiptId:s.receipt,usageStatus:original.usageStatus,
    ingredients:current.map((r,i)=>({...r,requiredQuantity:verified[i].quantity}))};
}
type Plan=Awaited<ReturnType<typeof readBasis>>;
type Basis=Extract<Plan,{state:'countable'}>;
export async function readExceptionRecount(s:Scope){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);
    const plan=await readBasis(tx,s,false);
    return plan.state==='countable'&&plan.ingredients.some(row=>row.revision>=maxRevision)?unavailable(s.receipt,plan.usageStatus):plan;
  });
}

// One command identity reserves exact per-ingredient movement references in
// the existing stock history. The reserved reason is not accepted through the
// ordinary movement entry point, so it cannot masquerade as this batch.
function movementId(s:Scope,commandId:string,ingredientId:string){
  const hash=createHash('sha256').update(JSON.stringify(['food-exception-recount:v1',s.tenant,s.station,s.receipt,commandId,ingredientId])).digest('hex');
  return hash.slice(0,8)+'-'+hash.slice(8,12)+'-8'+hash.slice(13,16)+'-8'+hash.slice(17,20)+'-'+hash.slice(20,32);
}
const reason=(s:Scope)=>exceptionRecountReasonPrefix+s.receipt;
type SavedCount={ingredientId:string;movementId:string;quantity:number;onHand:number;revision:number;kind:string;reason:string;actor:string|null};
function movementKeys(s:Scope,commandId:string,basis:Basis){
  return basis.ingredients.map(row=>({ingredientId:row.ingredientId,movementId:movementId(s,commandId,row.ingredientId)}));
}
function recorded(s:Scope,commandId:string,basis:Basis,rows:SavedCount[]){
  const exact=sorted(rows),keys=movementKeys(s,commandId,basis);
  if(exact.length!==keys.length||exact.some((m,i)=>m.ingredientId!==keys[i].ingredientId||m.movementId!==keys[i].movementId
    ||m.kind!=='count'||m.actor!==s.actor||m.reason!==reason(s)||m.quantity!==m.onHand||m.revision<1))throw conflict();
  return {state:'recorded' as const,receiptId:s.receipt,commandId,counts:exact.map((m,i)=>({ingredientId:m.ingredientId,
    movementId:m.movementId,unit:basis.ingredients[i].unit,quantity:m.quantity,revision:m.revision}))};
}
async function readSaved(tx:Tx,s:Scope,commandId:string,basis:Basis){
  const keys=movementKeys(s,commandId,basis);
  const saved=await tx.execute<SavedCount>(sql`SELECT m.ingredient_id AS "ingredientId",m.id AS "movementId",m.quantity,
    m.on_hand AS "onHand",m.revision,m.kind,m.reason,m.recorded_by AS actor
    FROM food_register_stock_movements m
    JOIN jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k("ingredientId" uuid,"movementId" uuid)
      ON k."ingredientId"=m.ingredient_id AND k."movementId"=m.id
    WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station}`);
  return saved.rows.length?recorded(s,commandId,basis,saved.rows):null;
}
export async function readExceptionRecountReceipt(s:Scope,commandId:string){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);
    const basis=await readBasis(tx,s,false);
    if(basis.state!=='countable')throw unusable();
    return await readSaved(tx,s,commandId,basis)??{state:'not_recorded' as const,receiptId:s.receipt,commandId};
  });
}
export async function recordExceptionRecount(s:Scope,commandId:string,input:Input){
  return db.transaction(async tx=>{
    // Ordinary manager stock movements lock station then ingredient; paid
    // recipe use locks sorted ingredients. Keep the same order and no drawer
    // write lock. All measured counts are committed or none are.
    await authorizeFoodStockManager(tx,s,true);
    const basis=await readBasis(tx,s,true);
    if(basis.state!=='countable')throw unusable();
    const submitted=sorted(input.counts);
    if(submitted.length!==basis.ingredients.length||submitted.some((row,i)=>row.ingredientId!==basis.ingredients[i].ingredientId||row.unit!==basis.ingredients[i].unit))
      throw unusable();
    const prior=await readSaved(tx,s,commandId,basis);
    if(prior){
      if(prior.counts.some((saved,i)=>saved.revision!==submitted[i].revision+1||saved.quantity!==submitted[i].quantity))throw conflict();
      return {created:false,value:prior};
    }
    if(submitted.some((row,i)=>row.revision!==basis.ingredients[i].revision||row.revision>=maxRevision))throw changed();
    const movements=submitted.map((row,i)=>({...row,movementId:movementId(s,commandId,row.ingredientId),
      delta:row.quantity-(basis.ingredients[i].onHand??0)}));
    const result=await tx.execute<SavedCount>(sql`
      WITH requested AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(movements)}::jsonb)
          AS p("ingredientId" uuid,"movementId" uuid,unit text,revision int,quantity int,delta int)
      ), changed AS (
        UPDATE food_register_ingredients i SET on_hand=p.quantity,revision=i.revision+1
        FROM requested p WHERE i.tenant_id=${s.tenant} AND i.station_id=${s.station} AND i.id=p."ingredientId"
          AND i.revision=p.revision AND i.unit=p.unit RETURNING i.id,i.on_hand,i.revision
      ) INSERT INTO food_register_stock_movements
      (tenant_id,station_id,ingredient_id,id,kind,quantity,delta,on_hand,revision,reason,recorded_by)
      SELECT ${s.tenant},${s.station},i.id,p."movementId",'count',p.quantity,p.delta,i.on_hand,i.revision,${reason(s)},${s.actor}
      FROM changed i JOIN requested p ON p."ingredientId"=i.id
      RETURNING ingredient_id AS "ingredientId",id AS "movementId",quantity,on_hand AS "onHand",revision,kind,reason,recorded_by AS actor`);
    if(result.rows.length!==movements.length)throw changed();
    return {created:true,value:recorded(s,commandId,basis,result.rows)};
  });
}

const reviewKind='private_food_paid_stock_exception_review_v1';
const reviewOutcome=z.enum(['physical_balance_reconciled','recipe_process_followup_required']);
export const exceptionFollowupInput=z.object({recountCommandId:stockId,basis:z.string().regex(/^[a-f0-9]{64}$/),outcome:reviewOutcome,reason:z.string().trim().min(5).max(240),reviewed:z.literal(true)}).strict();
type FollowupInput=z.infer<typeof exceptionFollowupInput>;
const witnessCount=z.object({ingredientId:stockId,movementId:stockId,unit:z.enum(['g','mL','each']),quantity:z.number().int().min(0).max(maximum),revision:z.number().int().positive()}).strict();
const followupReceipt=z.object({commandId:stockId,stationId:stockId,receiptId:stockId,actorId:stockId,recountActorId:stockId,input:exceptionFollowupInput,counts:z.array(witnessCount).min(1).max(limit),recordedAt:z.string().datetime()}).strict();
async function historicalRecount(tx:Tx,s:Scope,commandId:string,basis:Basis){const keys=movementKeys(s,commandId,basis);const actorRows=await tx.execute<{actor:string|null}>(sql`SELECT DISTINCT m.recorded_by AS actor FROM food_register_stock_movements m JOIN jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k("ingredientId" uuid,"movementId" uuid) ON k."ingredientId"=m.ingredient_id AND k."movementId"=m.id WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station}`);if(actorRows.rows.length!==1||!actorRows.rows[0]?.actor)throw unusable();const recountActorId=actorRows.rows[0].actor,original=await readSaved(tx,{...s,actor:recountActorId},commandId,basis);if(!original)throw unusable();const digest=createHash('sha256').update(JSON.stringify([s.station,s.receipt,commandId,recountActorId,original.counts])).digest('hex');return {recountActorId,counts:original.counts,basis:digest};}
async function priorReview(tx:Tx,s:Scope){const rows=await tx.execute<{data:unknown;actorId:string;id:string;version:number;status:string}>(sql`SELECT id,data,created_by_user_id AS "actorId",version,status FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${reviewKind} AND deleted_at IS NULL AND data->>'stationId'=${s.station} AND data->>'receiptId'=${s.receipt}`);if(!rows.rows.length)return null;if(rows.rows.length!==1)throw conflict();const r=rows.rows[0],v=followupReceipt.safeParse(r.data);if(!v.success||r.version!==1||r.status!=='recorded'||v.data.commandId!==r.id||v.data.actorId!==r.actorId||v.data.stationId!==s.station||v.data.receiptId!==s.receipt)throw conflict();return v.data;}
export async function readExceptionFollowup(s:Scope,recountCommandId?:string){return db.transaction(async tx=>{await authorizeFoodStockManager(tx,s,false);const basis=await readBasis(tx,s,false);if(basis.state!=='countable')throw unusable();const prior=await priorReview(tx,s);if(prior){const original=await historicalRecount(tx,s,prior.input.recountCommandId,basis);if(original.basis!==prior.input.basis||original.recountActorId!==prior.recountActorId||JSON.stringify(original.counts)!==JSON.stringify(prior.counts))throw conflict();return {state:'recorded' as const,receiptId:s.receipt,review:prior};}if(!recountCommandId)return {state:'awaiting_recount_reference' as const,receiptId:s.receipt};const witness=await historicalRecount(tx,s,recountCommandId,basis);return {state:'reviewable' as const,receiptId:s.receipt,stationId:s.station,recountCommandId,...witness};});}
export async function recordExceptionFollowup(s:Scope,commandId:string,input:FollowupInput){return db.transaction(async tx=>{await authorizeFoodStockManager(tx,s,true);const basis=await readBasis(tx,s,false);if(basis.state!=='countable')throw unusable();const witness=await historicalRecount(tx,s,input.recountCommandId,basis);if(witness.basis!==input.basis)throw changed();const prior=await priorReview(tx,s);if(prior){if(prior.commandId!==commandId||prior.actorId!==s.actor||JSON.stringify(prior.input)!==JSON.stringify(input))throw conflict();return {created:false,value:prior};}
 const receipt=followupReceipt.parse({commandId,stationId:s.station,receiptId:s.receipt,actorId:s.actor,recountActorId:witness.recountActorId,input,counts:witness.counts,recordedAt:new Date().toISOString()});const result=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${reviewKind},'Paid stock exception physical recount follow-up','recorded',${JSON.stringify(receipt)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(result.rows.length!==1)throw conflict();return {created:true,value:receipt};});}
