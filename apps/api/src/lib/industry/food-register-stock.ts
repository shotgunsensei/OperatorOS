import {createHash} from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { estimateComponentCost } from './food-register-cost-estimate.js';
import {normalizeFoodRecipeBatch} from './food-recipe-yield.js';
import type { SaleUsageStatus } from './food-register-sale-usage.js';

type Scope={tenant:string;station:string;actor:string};
type Executor=Pick<typeof db,'execute'>;
const max=999_999_999;
const bounded=(maxLength:number)=>z.string().trim().min(1).max(maxLength)
  .refine(text=>![...text].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127));
export const stockId=z.string().uuid().transform(input=>input.toLowerCase());
export const recipeKey=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
export const ingredientInput=z.object({
  name:bounded(80),unit:z.enum(['g','mL','each']),lowStockAt:z.number().int().min(0).max(max).nullable(),
}).strict();
export const registerCostEvidenceInput=z.object({
  commandId:stockId,unit:z.enum(['g','mL','each']),
  purchaseDate:z.string().regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00.000Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
  }),sourceRef:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/),
  netCents:z.number().int().min(0).max(max),netQuantity:z.number().int().min(1).max(max),
}).strict();
type CostInput=z.infer<typeof registerCostEvidenceInput>;
export const exceptionRecountReasonPrefix='Physical recount for paid stock exception ';
export const paidWasteReasonPrefix='Extra measured waste for paid receipt ';
export const reorderDeliveryReasonPrefix='Physical delivery for reviewed reorder ';
export const wasteBatchReasonPrefix='Measured spoilage batch ';
export const countBatchReasonPrefix='Measured physical count batch ';
export const stockMovementInput=z.object({
  kind:z.enum(['count','receive','waste']),quantity:z.number().int().min(0).max(max),
  revision:z.number().int().min(0).max(2_147_483_646),reason:bounded(200),
}).strict().refine(command=>(command.kind==='count'||command.quantity>0)&&!command.reason.startsWith(exceptionRecountReasonPrefix)&&!command.reason.startsWith(paidWasteReasonPrefix)&&!command.reason.startsWith(reorderDeliveryReasonPrefix)&&!command.reason.startsWith(wasteBatchReasonPrefix)&&!command.reason.startsWith(countBatchReasonPrefix));
export const recipeInput=z.object({
  baseRecipeId:stockId.nullable(),itemId:recipeKey,variantId:recipeKey,
  batchYield:z.number().int().min(1).max(1000).default(1),
  ingredients:z.array(z.object({ingredientId:stockId,quantity:z.number().int().min(1).max(max)}).strict())
    .min(1).max(25).refine(lines=>new Set(lines.map(line=>line.ingredientId)).size===lines.length),
}).strict().refine(input=>normalizeFoodRecipeBatch(input.ingredients,input.batchYield)!==null,
  {message:'Every batch amount must divide evenly into the planned yield.'});

type IngredientInput=z.infer<typeof ingredientInput>;
type Ingredient=IngredientInput & {id:string;onHand:number|null;revision:number;createdBy:string|null};
type MovementInput=z.infer<typeof stockMovementInput>;
type Movement=Omit<MovementInput,'kind'> & {kind:MovementInput['kind']|'sale';id:string;delta:number;onHand:number;
  recordedBy:string|null;recordedAt:Date|string};
type RecipeInput=z.infer<typeof recipeInput>;
type Recipe=Omit<RecipeInput,'ingredients'> & {id:string;menuId:string;revision:number;publishedBy:string|null;
  publishedAt:Date|string;ingredients:Array<RecipeInput['ingredients'][number] & Pick<IngredientInput,'name'|'unit'>>};

type Refusal='REGISTER_STOCK_NOT_FOUND'|'REGISTER_STOCK_MANAGER_REQUIRED'|'REGISTER_INGREDIENT_CONFLICT'|
  'REGISTER_STOCK_CONFLICT'|'REGISTER_STOCK_CHANGED'|'REGISTER_STOCK_INITIAL_COUNT_REQUIRED'|'REGISTER_STOCK_TOO_LOW'|'REGISTER_RECOUNT_UNAVAILABLE'|
  'REGISTER_PAID_WASTE_UNAVAILABLE'|'REGISTER_PAID_WASTE_CONFLICT'|'REGISTER_COST_CONFLICT'|'REGISTER_COST_SOURCE_MISMATCH'|'REGISTER_STOCK_LIMIT'|'REGISTER_RECIPE_MENU_CHANGED'|'REGISTER_RECIPE_CONFLICT'|'REGISTER_RECIPE_CHANGED';
export class RegisterStockError extends Error {
  constructor(readonly code:Refusal){super(code);}
}

const scoped=(s:Scope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station}`;
const ingredientColumns=sql`i.id,i.name,i.unit,i.low_stock_at AS "lowStockAt",i.on_hand AS "onHand",i.revision,i.created_by AS "createdBy"`;
const movementColumns=sql`m.id,m.kind,m.quantity,m.delta,m.on_hand AS "onHand",m.revision,m.reason,
  m.recorded_by AS "recordedBy",m.recorded_at AS "recordedAt"`;
const recipeColumns=sql`r.id,r.menu_id AS "menuId",r.item_id AS "itemId",r.variant_id AS "variantId",r.revision,
  r.base_recipe_id AS "baseRecipeId",r.batch_yield AS "batchYield",r.published_by AS "publishedBy",r.published_at AS "publishedAt",
  (SELECT jsonb_agg(jsonb_build_object('ingredientId',c.ingredient_id,'quantity',c.quantity,
      'name',c.ingredient_name,'unit',c.ingredient_unit) ORDER BY c.ingredient_id)
    FROM food_register_recipe_ingredients c
    WHERE c.tenant_id=r.tenant_id AND c.station_id=r.station_id AND c.recipe_id=r.id) AS ingredients`;
const movementValue=(m:Movement)=>({...m,recordedAt:new Date(m.recordedAt).toISOString()});
const recipeValue=(r:Recipe)=>({...r,publishedAt:new Date(r.publishedAt).toISOString()});
const notFound=()=>new RegisterStockError('REGISTER_STOCK_NOT_FOUND');

// The mounted route uses central entitlement and write checks; money/stock
// roles are rechecked in the write transaction against current membership.
export async function authorizeFoodStockManager(tx:Executor,s:Scope,lock:boolean){
  const station=(await tx.execute<{role:string}>(sql`
    SELECT m.role FROM food_register_stations st
    JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND m.role IN ('owner','admin','member')
    ${lock?sql`FOR UPDATE OF st FOR SHARE OF m,u`:sql``}`)).rows[0];
  if(!station)throw notFound();
  if(!['owner','admin'].includes(station.role)){
    const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a
      JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
      ${lock?sql`FOR SHARE OF a`:sql``}`);
    if(!grant.rows.length)throw new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED');
  }
}

const authorize=authorizeFoodStockManager;

const thresholdKind='private_food_stock_threshold_revision_v1';
const lowThreshold=z.number().int().min(0).max(max).nullable();
export const stockThresholdInput=z.object({expectedStockRevision:z.number().int().min(0).max(2147483646),expectedThresholdRevision:z.number().int().min(0).max(2147483646),
 expectedLowStockAt:lowThreshold,lowStockAt:lowThreshold,reason:bounded(200),reviewed:z.literal(true)}).strict().refine(x=>x.expectedLowStockAt!==x.lowStockAt);
const thresholdReceipt=z.object({stationId:stockId,ingredientId:stockId,actorId:stockId,commandId:stockId,thresholdRevision:z.number().int().min(1),
 input:stockThresholdInput,recordedAt:z.string().datetime()}).strict();
const thresholdScope=(s:Scope,id:string)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${thresholdKind}
 AND data->>'stationId'=${s.station} AND data->>'ingredientId'=${id} AND status='recorded' AND version=1 AND deleted_at IS NULL`;
async function readThresholdRevision(tx:Executor,s:Scope,id:string,first=false){
 const row=(await tx.execute<{data:unknown}>(sql`SELECT data FROM module_workflow_items WHERE ${thresholdScope(s,id)}
    ORDER BY (data->>'thresholdRevision')::int ${first?sql`ASC`:sql`DESC`} LIMIT 1`)).rows[0];
 return row?thresholdReceipt.parse(row.data):null;
}
export async function reviewStockThreshold(s:Scope,ingredient:string){
 return db.transaction(async tx=>{
  await authorize(tx,s,false);
  const current=(await tx.execute<Ingredient>(sql`SELECT ${ingredientColumns} FROM food_register_ingredients i WHERE ${scoped(s)} AND id=${ingredient}::uuid`)).rows[0];
  if(!current)throw notFound();
  return {stationId:s.station,ingredient:current,thresholdRevision:(await readThresholdRevision(tx,s,ingredient))?.thresholdRevision??0};
 },{isolationLevel:'repeatable read',accessMode:'read only'});
}
export async function reviseStockThreshold(s:Scope,ingredient:string,commandId:string,input:z.infer<typeof stockThresholdInput>){
 return db.transaction(async tx=>{
  await authorize(tx,s,true);
  const current=(await tx.execute<Ingredient>(sql`SELECT ${ingredientColumns} FROM food_register_ingredients i WHERE ${scoped(s)} AND id=${ingredient}::uuid FOR UPDATE`)).rows[0];
  if(!current)throw notFound();
  const conflict=()=>new RegisterStockError('REGISTER_STOCK_CONFLICT');
  const prior=(await tx.execute<{data:unknown;actorId:string}>(sql`SELECT data,created_by_user_id AS "actorId" FROM module_workflow_items WHERE ${thresholdScope(s,ingredient)} AND id=${commandId}`)).rows[0];
  if(prior){const r=thresholdReceipt.safeParse(prior.data);
   if(!r.success||prior.actorId!==s.actor||r.data.actorId!==s.actor||r.data.commandId!==commandId||r.data.stationId!==s.station||r.data.ingredientId!==ingredient||JSON.stringify(r.data.input)!==JSON.stringify(input))throw conflict();
   return {created:false,value:r.data};}
  const revision=(await readThresholdRevision(tx,s,ingredient))?.thresholdRevision??0;
  if(current.revision!==input.expectedStockRevision||current.lowStockAt!==input.expectedLowStockAt||revision!==input.expectedThresholdRevision)throw new RegisterStockError('REGISTER_STOCK_CHANGED');
  const updated=await tx.execute(sql`UPDATE food_register_ingredients SET low_stock_at=${input.lowStockAt} WHERE ${scoped(s)} AND id=${ingredient}::uuid
    AND revision=${current.revision} RETURNING id`);
  if(!updated.rows.length)throw new RegisterStockError('REGISTER_STOCK_CHANGED');
  const value=thresholdReceipt.parse({stationId:s.station,ingredientId:ingredient,actorId:s.actor,commandId,thresholdRevision:revision+1,input,recordedAt:new Date().toISOString()});
  const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${thresholdKind},'Private ingredient low-stock threshold revision','recorded',${JSON.stringify(value)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
  if(!saved.rows.length)throw conflict();
  return {created:true,value};
 });
}

export async function createIngredient(s:Scope,id:string,input:IngredientInput) {
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    const prior=(await tx.execute<Ingredient>(sql`SELECT ${ingredientColumns} FROM food_register_ingredients i
      WHERE ${scoped(s)} AND id=${id}::uuid`)).rows[0];
    if(prior){
      const first=await readThresholdRevision(tx,s,id,true);
      const originalLow=first?first.input.expectedLowStockAt:prior.lowStockAt;
      if(prior.name!==input.name||prior.unit!==input.unit||originalLow!==input.lowStockAt||prior.createdBy!==s.actor)
        throw new RegisterStockError('REGISTER_INGREDIENT_CONFLICT');
      // Return the original create response, not a later counted balance.
      return {created:false,value:{...prior,lowStockAt:originalLow,onHand:null,revision:0}};
    }
    const inserted=(await tx.execute<Ingredient>(sql`INSERT INTO food_register_ingredients AS i
      (tenant_id,station_id,id,name,unit,low_stock_at,created_by)
      VALUES (${s.tenant},${s.station},${id}::uuid,${input.name},${input.unit},${input.lowStockAt},${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${ingredientColumns}`)).rows[0];
    if(!inserted)throw new RegisterStockError('REGISTER_INGREDIENT_CONFLICT');
    return {created:true,value:inserted};
  });
}

export async function listIngredients(s:Scope,after?:string) {
  await authorize(db,s,false);
  const cursor=after??null;
  if(cursor&&!(await db.execute(sql`SELECT 1 FROM food_register_ingredients WHERE ${scoped(s)} AND id=${cursor}::uuid`)).rows.length)
    throw notFound();
  const result=await db.execute<Ingredient>(sql`SELECT ${ingredientColumns} FROM food_register_ingredients i
    WHERE ${scoped(s)} AND (${cursor}::uuid IS NULL OR id>${cursor}::uuid) ORDER BY id LIMIT 26`);
  const ingredients=result.rows.slice(0,25);
  return {ingredients,nextCursor:result.rows.length>25?ingredients.at(-1)?.id??null:null};
}

export async function recordStockMovementInTx(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],s:Scope,ingredient:string,id:string,input:MovementInput) {
    await authorize(tx,s,true);
    const current=(await tx.execute<Ingredient>(sql`SELECT ${ingredientColumns} FROM food_register_ingredients i
      WHERE ${scoped(s)} AND id=${ingredient}::uuid FOR UPDATE`)).rows[0];
    if(!current)throw notFound();
    const saved=(await tx.execute<Movement>(sql`SELECT ${movementColumns} FROM food_register_stock_movements m
      WHERE ${scoped(s)} AND ingredient_id=${ingredient}::uuid AND id=${id}::uuid`)).rows[0];
    if(saved){
      if(saved.recordedBy!==s.actor||saved.revision!==input.revision+1||saved.kind!==input.kind||saved.quantity!==input.quantity||
          saved.reason!==input.reason)throw new RegisterStockError('REGISTER_STOCK_CONFLICT');
      return {created:false,value:movementValue(saved)};
    }
    if(current.revision!==input.revision)throw new RegisterStockError('REGISTER_STOCK_CHANGED');
    if(input.kind!=='count'&&current.onHand===null)throw new RegisterStockError('REGISTER_STOCK_INITIAL_COUNT_REQUIRED');
    const previous=current.onHand??0;
    const onHand=input.kind==='count'?input.quantity:previous+(input.kind==='receive'?input.quantity:-input.quantity);
    if(onHand<0)throw new RegisterStockError('REGISTER_STOCK_TOO_LOW');
    if(onHand>max)throw new RegisterStockError('REGISTER_STOCK_LIMIT');
    const updated=await tx.execute(sql`UPDATE food_register_ingredients SET on_hand=${onHand},revision=revision+1
      WHERE ${scoped(s)} AND id=${ingredient}::uuid AND revision=${input.revision} RETURNING revision`);
    if(!updated.rows.length)throw new RegisterStockError('REGISTER_STOCK_CHANGED');
    const movement=(await tx.execute<Movement>(sql`INSERT INTO food_register_stock_movements AS m
      (tenant_id,station_id,ingredient_id,id,kind,quantity,delta,on_hand,revision,reason,recorded_by)
      VALUES (${s.tenant},${s.station},${ingredient}::uuid,${id}::uuid,${input.kind},${input.quantity},${onHand-previous},
        ${onHand},${input.revision+1},${input.reason},${s.actor}) RETURNING ${movementColumns}`)).rows[0];
    if(!movement)throw new Error('Food Truck stock movement did not commit');
    return {created:true,value:movementValue(movement)};
}
export async function recordStockMovement(s:Scope,ingredient:string,id:string,input:MovementInput){return db.transaction(tx=>recordStockMovementInTx(tx,s,ingredient,id,input));}

type WasteRow={ingredientId:string;name:string;unit:Ingredient['unit'];wastedQuantity:string;entries:string;
  lastRecordedAt:Date|string;onHand:number|null;lowStockAt:number|null;lowStock:boolean};

export async function readRegisterWasteReview(s:Scope) {
  await authorize(db,s,false);
  const result=await db.execute<{
    from:Date|string;through:Date|string;ingredientCount:string;
    ingredients:WasteRow[];
  }>(sql`
    WITH period AS (
      SELECT statement_timestamp() AS until,statement_timestamp()-INTERVAL '168 hours' AS since
    ), recorded AS (
      SELECT m.ingredient_id,SUM(m.quantity)::text AS quantity,COUNT(*)::text AS entries,MAX(m.recorded_at) AS latest
      FROM food_register_stock_movements m CROSS JOIN period
      WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station} AND m.kind='waste'
        AND m.recorded_at>=period.since AND m.recorded_at<=period.until
      GROUP BY m.ingredient_id
    ), ranked AS (
      SELECT i.id AS "ingredientId",i.name,i.unit,r.quantity AS "wastedQuantity",r.entries,r.latest AS "lastRecordedAt",
        i.on_hand AS "onHand",i.low_stock_at AS "lowStockAt",
        COALESCE(i.on_hand<=i.low_stock_at,false) AS "lowStock"
      FROM recorded r JOIN food_register_ingredients i ON i.tenant_id=${s.tenant} AND i.station_id=${s.station} AND i.id=r.ingredient_id
    )
    SELECT p.since AS "from",p.until AS "through",(SELECT COUNT(*)::text FROM ranked) AS "ingredientCount",
      COALESCE((SELECT json_agg(v ORDER BY v."lowStock" DESC,v."lastRecordedAt" DESC,v."ingredientId") FROM (
        SELECT * FROM ranked ORDER BY "lowStock" DESC,"lastRecordedAt" DESC,"ingredientId" LIMIT 25
      ) v),'[]'::json) AS ingredients
    FROM period p
  `);
  const row=result.rows[0];
  if(!row)throw new Error('Register waste review did not return a window');
  return {...row,from:new Date(row.from).toISOString(),through:new Date(row.through).toISOString(),
    ingredients:row.ingredients.map(i=>({...i,lastRecordedAt:new Date(i.lastRecordedAt).toISOString()}))};
}

export async function listStockMovements(s:Scope,ingredient:string,after?:string) {
  await authorize(db,s,false);
  if(!(await db.execute(sql`SELECT 1 FROM food_register_ingredients WHERE ${scoped(s)} AND id=${ingredient}::uuid`)).rows.length)
    throw notFound();
  const history=sql`WITH timeline AS (
    SELECT ${movementColumns} FROM food_register_stock_movements m
    WHERE ${scoped(s)} AND ingredient_id=${ingredient}::uuid
    UNION ALL
    SELECT c.id,'sale',c.quantity,-c.quantity,c.on_hand,c.revision,'Paid recipe usage',u.recorded_by,u.recorded_at
    FROM food_register_sale_stock_components c JOIN food_register_sale_stock_usage u
      ON u.tenant_id=c.tenant_id AND u.station_id=c.station_id AND u.drawer_id=c.drawer_id AND u.receipt_id=c.receipt_id
    WHERE c.tenant_id=${s.tenant} AND c.station_id=${s.station} AND c.ingredient_id=${ingredient}::uuid
  )`;
  let revision:number|null=null;
  if(after){
    const anchor=(await db.execute<{revision:number}>(sql`${history} SELECT revision FROM timeline WHERE id=${after}::uuid`)).rows[0];
    if(!anchor)throw notFound();
    revision=anchor.revision;
  }
  const page=await db.execute<Movement>(sql`${history} SELECT * FROM timeline
    WHERE (${revision}::int IS NULL OR revision<${revision}::int) ORDER BY revision DESC LIMIT 26`);
  const movements=page.rows.slice(0,25).map(movementValue);
  return {movements,nextCursor:page.rows.length>25?movements.at(-1)?.id??null:null};
}

export async function listRegisterSaleUsage(s:Scope,after?:string,outcome?:'exceptions'){
  await authorize(db,s,false);
  const marker=after??null;
  const eligible=outcome==='exceptions'?sql` AND status<>'deducted'`:sql``;
  const observed=await db.execute<{
    receiptId:string|null;status:SaleUsageStatus;recordedAt:Date|string;cursorOk:boolean;
  }>(sql`WITH anchor AS (
    SELECT recorded_at,receipt_id FROM food_register_sale_stock_usage WHERE ${scoped(s)}${eligible} AND receipt_id=${marker}
  )
  SELECT page.*,(${marker}::varchar IS NULL OR EXISTS(SELECT 1 FROM anchor)) AS "cursorOk"
  FROM (SELECT 1) base LEFT JOIN LATERAL (
    SELECT receipt_id AS "receiptId",status,recorded_at AS "recordedAt"
    FROM food_register_sale_stock_usage WHERE ${scoped(s)}${eligible}
      AND (${marker}::varchar IS NULL OR (recorded_at,receipt_id)<(SELECT recorded_at,receipt_id FROM anchor))
    ORDER BY recorded_at DESC,receipt_id DESC LIMIT 26
  ) page ON true ORDER BY page."recordedAt" DESC,page."receiptId" DESC`);
  if(!observed.rows[0]?.cursorOk)throw notFound();
  const entries=observed.rows.filter(row=>row.receiptId!==null).slice(0,25)
    .map(({receiptId,status,recordedAt})=>({receiptId,status,recordedAt:new Date(recordedAt).toISOString()}));
  return {entries,nextCursor:observed.rows.length>25?entries.at(-1)?.receiptId??null:null};
}

type ReceiptCostScope=Scope & {drawer:string;receipt:string};
type StoreCostRow=CostInput & {recordedBy:string|null;recordedAt:string|Date};
const costScope=(s:ReceiptCostScope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station} AND drawer_id=${s.drawer} AND receipt_id=${s.receipt}`;
const costColumns=sql`e.command_id AS "commandId",e.unit,to_char(e.purchase_date,'YYYY-MM-DD') AS "purchaseDate",
  e.source_ref AS "sourceRef",e.net_cents AS "netCents",e.net_quantity AS "netQuantity",
  e.recorded_by AS "recordedBy",e.recorded_at AS "recordedAt"`;
const costValue=(row:StoreCostRow)=>({...row,recordedAt:new Date(row.recordedAt).toISOString()});
const findUsage=async(tx:Executor,s:ReceiptCostScope)=>{
  const sale=(await tx.execute<{status:SaleUsageStatus;paidDay:string}>(sql`
    SELECT u.status,to_char(p.posted_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "paidDay"
    FROM food_register_sale_stock_usage u JOIN food_register_cash_postings p
      ON p.tenant_id=u.tenant_id AND p.drawer_id=u.drawer_id AND p.receipt_id=u.receipt_id
    WHERE u.tenant_id=${s.tenant} AND u.station_id=${s.station} AND u.drawer_id=${s.drawer} AND u.receipt_id=${s.receipt}
  `)).rows[0];
  if(!sale)throw notFound();
  return sale;
};

export async function readReceiptCostEstimate(s:ReceiptCostScope){
  await authorize(db,s,false);
  const usage=await findUsage(db,s);
  if(usage.status!=='deducted')return {status:'untracked' as const,reason:usage.status,estimatedCents:null,components:[]};
  const rows=await db.execute<{ingredientId:string;name:string;unit:Ingredient['unit'];quantity:number;basis:StoreCostRow|null}>(sql`
    SELECT c.ingredient_id AS "ingredientId",i.name,c.unit,c.quantity,
      CASE WHEN e.command_id IS NULL THEN NULL ELSE json_build_object('commandId',e.command_id,'unit',e.unit,
      'purchaseDate',to_char(e.purchase_date,'YYYY-MM-DD'),'sourceRef',e.source_ref,'netCents',e.net_cents,'netQuantity',e.net_quantity,
      'recordedAt',e.recorded_at,'recordedBy',e.recorded_by) END AS basis
    FROM food_register_sale_stock_components c JOIN food_register_ingredients i
      ON i.tenant_id=c.tenant_id AND i.station_id=c.station_id AND i.id=c.ingredient_id
    LEFT JOIN food_register_receipt_cost_evidence e ON e.tenant_id=c.tenant_id AND e.station_id=c.station_id
      AND e.drawer_id=c.drawer_id AND e.receipt_id=c.receipt_id AND e.ingredient_id=c.ingredient_id
    WHERE c.tenant_id=${s.tenant} AND c.station_id=${s.station} AND c.drawer_id=${s.drawer} AND c.receipt_id=${s.receipt}
    ORDER BY i.name,c.ingredient_id
  `);
  let total=0n;
  const components=rows.rows.map(row=>{
    const {basis,...component}=row;
    if(!basis||basis.unit!==row.unit||basis.purchaseDate>usage.paidDay)return {...component,evidence:null,estimatedCents:null};
    const cents=estimateComponentCost({...basis,quantity:row.quantity});
    total+=cents;
    return {...component,evidence:costValue(basis),estimatedCents:cents.toString()};
  });
  const complete=components.length>0&&components.every(row=>row.evidence!==null);
  // Do not present a partial estimate as the price of the recipe.
  return {status:complete?'complete' as const:'missing_evidence' as const,estimatedCents:complete?total.toString():null,
    components:complete?components:components.map(row=>({...row,estimatedCents:null}))};
}

type CostTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function recordReceiptCostEvidenceInTx(tx:CostTx,s:ReceiptCostScope,ingredient:string,input:CostInput){
    await authorize(tx,s,true);
    const usage=await findUsage(tx,s);
    if(usage.status!=='deducted')throw notFound();
    const component=(await tx.execute<{unit:Ingredient['unit']}>(sql`SELECT unit FROM food_register_sale_stock_components
      WHERE ${costScope(s)} AND ingredient_id=${ingredient}::uuid`)).rows[0];
    if(!component)throw notFound();
    if(input.unit!==component.unit||input.purchaseDate>usage.paidDay)
      throw new RegisterStockError('REGISTER_COST_SOURCE_MISMATCH');
    const existing=(await tx.execute<StoreCostRow>(sql`SELECT ${costColumns} FROM food_register_receipt_cost_evidence e
      WHERE ${costScope(s)} AND ingredient_id=${ingredient}::uuid`)).rows[0];
    if(existing){
      if(existing.recordedBy!==s.actor||existing.commandId!==input.commandId||existing.unit!==input.unit||
        existing.purchaseDate!==input.purchaseDate||existing.sourceRef!==input.sourceRef||
        existing.netCents!==input.netCents||existing.netQuantity!==input.netQuantity)
        throw new RegisterStockError('REGISTER_COST_CONFLICT');
      return {created:false,value:costValue(existing)};
    }
    const saved=(await tx.execute<StoreCostRow>(sql`INSERT INTO food_register_receipt_cost_evidence AS e
      (tenant_id,station_id,drawer_id,receipt_id,ingredient_id,command_id,unit,purchase_date,source_ref,net_cents,net_quantity,recorded_by)
      VALUES (${s.tenant},${s.station},${s.drawer},${s.receipt},${ingredient}::uuid,${input.commandId}::uuid,${input.unit},
        ${input.purchaseDate}::date,${input.sourceRef},${input.netCents},${input.netQuantity},${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${costColumns}`)).rows[0];
    if(!saved)throw new RegisterStockError('REGISTER_COST_CONFLICT');
    return {created:true,value:costValue(saved)};
}
export async function recordReceiptCostEvidence(s:ReceiptCostScope,ingredient:string,input:CostInput){
  return db.transaction(tx=>recordReceiptCostEvidenceInTx(tx,s,ingredient,input));
}
const batchKind='private_food_receipt_cost_batch_v1';
const costEntry=registerCostEvidenceInput.omit({commandId:true}).extend({ingredientId:stockId,consumedQuantity:z.number().int().min(1).max(max)});
export const receiptCostBatchInput=z.object({reviewedSource:z.literal(true),entries:z.array(costEntry).min(2).max(12)
  .refine(rows=>new Set(rows.map(r=>r.ingredientId)).size===rows.length).transform(rows=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)))}).strict();
type ReceiptBatchInput=z.infer<typeof receiptCostBatchInput>;
const batchEvidence=registerCostEvidenceInput.extend({recordedBy:stockId,recordedAt:z.string().datetime()});
const costBatchDocument=z.object({stationId:stockId,drawerId:stockId,receiptId:stockId,actorId:stockId,input:receiptCostBatchInput,
  components:z.array(z.object({ingredientId:stockId,evidence:batchEvidence}).strict()).min(2).max(12)}).strict();
const batchScope=(s:ReceiptCostScope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL`;
const batchConflict=()=>new RegisterStockError('REGISTER_COST_CONFLICT');
function costChildId(s:ReceiptCostScope,id:string,ingredient:string){
  const h=createHash('sha256').update(JSON.stringify([batchKind,s.tenant,s.station,s.drawer,s.receipt,id,ingredient])).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
/** Manager-reviewed purchase evidence for multiple actual frozen recipe components; never a stock or accounting movement. */
export async function recordReceiptCostBatch(s:ReceiptCostScope,id:string,input:ReceiptBatchInput){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    const usage=await findUsage(tx,s);if(usage.status!=='deducted')throw notFound();
    const prior=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data
      FROM module_workflow_items WHERE ${batchScope(s)} AND id=${id}`)).rows[0];
    const parsed=prior?costBatchDocument.safeParse(prior.data):null;
    if(prior&&(!parsed?.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||parsed.data.actorId!==s.actor||
      parsed.data.stationId!==s.station||parsed.data.drawerId!==s.drawer||parsed.data.receiptId!==s.receipt||
      JSON.stringify(parsed.data.input)!==JSON.stringify(input)||parsed.data.components.length!==input.entries.length))throw batchConflict();
    const components=[];
    for(const entry of input.entries){
      const {ingredientId,consumedQuantity,...body}=entry;
      const component=(await tx.execute<{unit:Ingredient['unit'];quantity:number}>(sql`SELECT unit,quantity FROM food_register_sale_stock_components
        WHERE ${costScope(s)} AND ingredient_id=${ingredientId}::uuid`)).rows[0];
      if(!component||component.quantity!==consumedQuantity||component.unit!==body.unit)throw new RegisterStockError('REGISTER_COST_SOURCE_MISMATCH');
      const result=await recordReceiptCostEvidenceInTx(tx,s,ingredientId,{...body,commandId:costChildId(s,id,ingredientId)});
      if(result.created===!!prior)throw batchConflict();
      components.push({ingredientId,evidence:result.value});
    }
    const data=costBatchDocument.parse({stationId:s.station,drawerId:s.drawer,receiptId:s.receipt,actorId:s.actor,input,components});
    if(parsed?.success){
      if(JSON.stringify(data)!==JSON.stringify(parsed.data))throw batchConflict();
      return {created:false,value:{commandId:id,...data}};
    }
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${batchKind},'Private receipt purchase evidence batch','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw batchConflict();
    return {created:true,value:{commandId:id,...data}};
  });
}

const forVariant=(menu:string,item:string,variant:string)=>sql`r.menu_id=${menu} AND r.item_id=${item} AND r.variant_id=${variant}`;
const componentKey=(lines:RecipeInput['ingredients'])=>JSON.stringify(lines.map(line=>[line.ingredientId,line.quantity])
  .sort((left,right)=>String(left[0]).localeCompare(String(right[0]))));
export async function publishRegisterRecipe(s:Scope,menu:string,id:string,input:RecipeInput) {
  const perItem=normalizeFoodRecipeBatch(input.ingredients,input.batchYield);
  if(!perItem)throw new Error('Food Truck recipe has an inexact batch yield');
  return db.transaction(async tx=>{
    // Same station lock as menu publication, and no live balance updates.
    await authorize(tx,s,true);
    const prior=(await tx.execute<Recipe>(sql`SELECT ${recipeColumns} FROM food_register_recipes r
      WHERE ${scoped(s)} AND r.id=${id}::uuid`)).rows[0];
    if(prior){
      if(prior.publishedBy!==s.actor||prior.menuId!==menu||prior.itemId!==input.itemId||prior.variantId!==input.variantId||
          prior.baseRecipeId!==input.baseRecipeId||prior.batchYield!==input.batchYield||componentKey(prior.ingredients)!==componentKey(perItem))
        throw new RegisterStockError('REGISTER_RECIPE_CONFLICT');
      return {created:false,value:recipeValue(prior)};
    }
    const active=(await tx.execute<{id:string;hasVariant:boolean}>(sql`
      SELECT m.id,EXISTS(SELECT 1 FROM jsonb_array_elements(m.definition->'items') item
        CROSS JOIN LATERAL jsonb_array_elements(item->'variants') v
        WHERE item->>'id'=${input.itemId} AND v->>'id'=${input.variantId}) AS "hasVariant"
      FROM food_register_menus m WHERE ${scoped(s)} AND m.effective_at<=statement_timestamp()
      ORDER BY effective_at DESC LIMIT 1`)).rows[0];
    if(active?.id!==menu)throw new RegisterStockError('REGISTER_RECIPE_MENU_CHANGED');
    if(!active.hasVariant)throw notFound();
    const latest=(await tx.execute<{id:string;revision:number}>(sql`SELECT r.id,r.revision FROM food_register_recipes r
      WHERE ${scoped(s)} AND ${forVariant(menu,input.itemId,input.variantId)} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if((latest?.id??null)!==input.baseRecipeId||(latest?.revision??0)>=2_147_483_647)
      throw new RegisterStockError('REGISTER_RECIPE_CHANGED');
    const payload=JSON.stringify(perItem);
    const registered=await tx.execute(sql`SELECT i.id FROM food_register_ingredients i
      JOIN jsonb_to_recordset(${payload}::jsonb) AS x("ingredientId" uuid,quantity int) ON x."ingredientId"=i.id
      WHERE ${scoped(s)}`);
    if(registered.rows.length!==input.ingredients.length)throw notFound();
    await tx.execute(sql`INSERT INTO food_register_recipes
      (tenant_id,station_id,id,menu_id,item_id,variant_id,revision,base_recipe_id,published_by,batch_yield)
      VALUES (${s.tenant},${s.station},${id}::uuid,${menu},${input.itemId},${input.variantId},
        ${(latest?.revision??0)+1},${input.baseRecipeId}::uuid,${s.actor},${input.batchYield})`);
    await tx.execute(sql`INSERT INTO food_register_recipe_ingredients
      (tenant_id,station_id,recipe_id,ingredient_id,quantity,ingredient_name,ingredient_unit)
      SELECT i.tenant_id,i.station_id,${id}::uuid,i.id,x.quantity,i.name,i.unit
      FROM food_register_ingredients i JOIN jsonb_to_recordset(${payload}::jsonb)
        AS x("ingredientId" uuid,quantity int) ON x."ingredientId"=i.id
      WHERE ${scoped(s)}`);
    const created=(await tx.execute<Recipe>(sql`SELECT ${recipeColumns} FROM food_register_recipes r
      WHERE ${scoped(s)} AND r.id=${id}::uuid`)).rows[0];
    if(!created)throw new Error('Food Truck recipe did not publish');
    return {created:true,value:recipeValue(created)};
  });
}

export async function listRegisterRecipes(s:Scope,menu:string,item:string,variant:string,after?:string) {
  await authorize(db,s,false);
  const menuFound=await db.execute(sql`SELECT 1 FROM food_register_menus WHERE ${scoped(s)} AND id=${menu}`);
  if(!menuFound.rows.length)throw notFound();
  let revision:number|null=null;
  if(after){
    const anchor=(await db.execute<{revision:number}>(sql`SELECT r.revision FROM food_register_recipes r
      WHERE ${scoped(s)} AND ${forVariant(menu,item,variant)} AND r.id=${after}::uuid`)).rows[0];
    if(!anchor)throw notFound();
    revision=anchor.revision;
  }
  const page=await db.execute<Recipe>(sql`SELECT ${recipeColumns} FROM food_register_recipes r
    WHERE ${scoped(s)} AND ${forVariant(menu,item,variant)} AND
      (${revision}::int IS NULL OR r.revision<${revision}::int) ORDER BY r.revision DESC LIMIT 26`);
  const recipes=page.rows.slice(0,25).map(recipeValue);
  return {recipes,nextCursor:page.rows.length>25?recipes.at(-1)?.id??null:null};
}

/** Explicit source-only carry-forward candidates. Never publish or automatically inherit a recipe. */
export async function listRecipeCarryForward(s:Scope,menu:string,item:string,variant:string){return db.transaction(async tx=>{
 await authorize(tx,s,false);
 const active=(await tx.execute<{id:string;hasVariant:boolean}>(sql`SELECT m.id,EXISTS(SELECT 1 FROM jsonb_array_elements(m.definition->'items') i CROSS JOIN LATERAL jsonb_array_elements(i->'variants') v WHERE i->>'id'=${item} AND v->>'id'=${variant}) AS "hasVariant" FROM food_register_menus m WHERE ${scoped(s)} AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1`)).rows[0];if(active?.id!==menu)throw new RegisterStockError('REGISTER_RECIPE_MENU_CHANGED');if(!active.hasVariant)throw notFound();
 const found=await tx.execute<Recipe&{sourceMenuLabel:string;sourceItemName:string;sourceVariantName:string}>(sql`SELECT ${recipeColumns},m.definition->>'label' AS "sourceMenuLabel",i.value->>'name' AS "sourceItemName",v.value->>'name' AS "sourceVariantName" FROM food_register_recipes r JOIN food_register_menus m ON m.tenant_id=r.tenant_id AND m.station_id=r.station_id AND m.id=r.menu_id CROSS JOIN LATERAL jsonb_array_elements(m.definition->'items') i(value) CROSS JOIN LATERAL jsonb_array_elements(i.value->'variants') v(value) WHERE r.tenant_id=${s.tenant} AND r.station_id=${s.station} AND r.menu_id<>${menu} AND m.effective_at<=statement_timestamp() AND r.item_id=${item} AND r.variant_id=${variant} AND i.value->>'id'=r.item_id AND v.value->>'id'=r.variant_id AND NOT EXISTS (SELECT 1 FROM food_register_recipes newer WHERE newer.tenant_id=r.tenant_id AND newer.station_id=r.station_id AND newer.menu_id=r.menu_id AND newer.item_id=r.item_id AND newer.variant_id=r.variant_id AND newer.revision>r.revision) AND NOT EXISTS (SELECT 1 FROM food_register_recipe_ingredients c LEFT JOIN food_register_ingredients ci ON ci.tenant_id=c.tenant_id AND ci.station_id=c.station_id AND ci.id=c.ingredient_id WHERE c.tenant_id=r.tenant_id AND c.station_id=r.station_id AND c.recipe_id=r.id AND (ci.id IS NULL OR ci.unit<>c.ingredient_unit OR ci.name<>c.ingredient_name)) ORDER BY m.effective_at DESC,r.id LIMIT 25`);
 return {stationId:s.station,menuId:menu,itemId:item,variantId:variant,candidates:found.rows.filter(r=>Array.isArray(r.ingredients)&&r.ingredients.length>0).map(r=>({...recipeValue(r),sourceMenuLabel:r.sourceMenuLabel,sourceItemName:r.sourceItemName,sourceVariantName:r.sourceVariantName}))};
});}
