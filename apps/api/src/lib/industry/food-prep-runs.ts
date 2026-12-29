import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodStockManager,RegisterStockError,stockId} from './food-register-stock.js';
import {prepPlanBasis,prepPlanInput,prepRunDigest,readFoodPrepPlanInTransaction} from './food-prep-ingredient-plan.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;station:string;actor:string};
const planKind='private_food_prep_run_v1',measureKind='private_food_prep_run_measured_v1',cancelKind='private_food_prep_run_cancelled_v1';
const hash=z.string().regex(/^[a-f0-9]{64}$/),max=999999999,unit=z.enum(['g','mL','each']);
const positive=z.number().int().min(1).max(max),nonnegative=z.number().int().min(0).max(max);
const component=z.object({ingredientId:stockId,unit,quantity:positive}).strict();
const key=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const line=z.object({itemId:key,variantId:key,modifierIds:z.array(key).max(64).optional(),quantity:z.number().int().min(1).max(500),
  name:z.string().min(1).max(100),variantName:z.string().min(1).max(100),recipeId:stockId,recipeRevision:z.number().int().min(1).max(2147483647),
  status:z.literal('covered'),recipeKind:z.enum(['base','exact_modifier']).optional(),components:z.array(component).min(1).max(25)}).strict();
const ingredient=z.object({ingredientId:stockId,name:z.string().min(1).max(80),unit,required:positive,onHand:nonnegative,
  revision:z.number().int().min(1).max(2147483647),shortage:nonnegative}).strict();
const snapshot=z.object({stationId:stockId,menuId:stockId,observedAt:z.string().datetime(),status:z.literal('recorded_balances'),
  lines:z.array(line).min(1).max(12),ingredients:z.array(ingredient).min(1).max(300)}).strict();
const reference=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/);
export const prepRunCreate=prepPlanInput.extend({menuId:stockId,basis:hash,reference,internalOnly:z.literal(true)}).strict();
const measurement=z.object({planBasis:hash,outputs:z.array(z.object({lineNo:z.number().int().min(1).max(12),quantity:z.number().int().min(0).max(500)}).strict()).min(1).max(12),
  consumed:z.array(z.object({ingredientId:stockId,unit,quantity:nonnegative}).strict()).min(1).max(300),
  note:z.string().trim().min(1).max(160).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),measuredOnly:z.literal(true)}).strict();
export const prepRunMeasurement=measurement;
const planDoc=z.object({stationId:stockId,actorId:stockId,reference,basis:hash,snapshot,createdAt:z.string().datetime()}).strict();
export const prepRunCancellation=z.object({planBasis:hash,reason:z.string().trim().min(2).max(160).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),notStarted:z.literal(true)}).strict();
const cancelDoc=z.object({stationId:stockId,planId:stockId,actorId:stockId,input:prepRunCancellation,recordedAt:z.string().datetime()}).strict();
const outcomeDoc=z.object({stationId:stockId,planId:stockId,actorId:stockId,input:measurement,recordedAt:z.string().datetime()}).strict();
type Plan=z.infer<typeof planDoc> & {id:string};type Measurement=z.infer<typeof measurement>;
type Row={id:string;actorId:string;status:string;version:number;data:unknown};
const fields=sql`id,created_by_user_id AS "actorId",status,version,data`;
const scope=(s:Scope,kind:string)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL AND data->>'stationId'=${s.station}`;
const missing=()=>new RegisterStockError('REGISTER_STOCK_NOT_FOUND'),changed=()=>new RegisterStockError('REGISTER_STOCK_CHANGED'),conflict=()=>new RegisterStockError('REGISTER_STOCK_CONFLICT');
const sortMeasure=(input:Measurement)=>({...input,outputs:[...input.outputs].sort((a,b)=>a.lineNo-b.lineNo),
  consumed:[...input.consumed].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))});
function expectedFor(plan:Plan,outputs:Measurement['outputs']){
  const totals=new Map<string,{unit:z.infer<typeof unit>;quantity:bigint}>();
  if(outputs.length!==plan.snapshot.lines.length||outputs.some((o,i)=>o.lineNo!==i+1))throw conflict();
  for(const [i,line] of plan.snapshot.lines.entries()){
    if(new Set(line.components.map(c=>c.ingredientId)).size!==line.components.length)throw conflict();
    for(const c of line.components){
      const prior=totals.get(c.ingredientId),quantity=(prior?.quantity??0n)+BigInt(c.quantity)*BigInt(outputs[i].quantity);
      if(prior&&prior.unit!==c.unit||quantity>BigInt(max))throw conflict();
      totals.set(c.ingredientId,{unit:c.unit,quantity});
    }
  }
  if(totals.size!==plan.snapshot.ingredients.length)throw conflict();
  return plan.snapshot.ingredients.map(i=>{
    const row=totals.get(i.ingredientId);if(!row||row.unit!==i.unit)throw conflict();
    return {ingredientId:i.ingredientId,unit:i.unit,expected:Number(row.quantity)};
  });
}
function parsePlan(row:Row,s:Scope):Plan{
  const d=planDoc.safeParse(row.data);
  if(!d.success||row.status!=='planned'||row.version!==1||row.actorId!==d.data.actorId||d.data.stationId!==s.station||
    d.data.snapshot.stationId!==s.station||!stockId.safeParse(row.id).success||
    prepPlanBasis(d.data.snapshot)!==d.data.basis)throw conflict();
  const result={id:row.id,...d.data};
  if(result.snapshot.lines.some(l=>l.modifierIds!==undefined&&new Set(l.modifierIds).size!==l.modifierIds.length||
    !!l.modifierIds?.length&&l.recipeKind!=='exact_modifier'||l.recipeKind==='exact_modifier'&&!l.modifierIds?.length))throw conflict();
  const totals=expectedFor(result,result.snapshot.lines.map((l,i)=>({lineNo:i+1,quantity:l.quantity})));
  if(new Set(result.snapshot.ingredients.map(i=>i.ingredientId)).size!==totals.length||
    result.snapshot.ingredients.some((i,n)=>i.required!==totals[n].expected||i.shortage!==Math.max(0,i.required-i.onHand)))throw conflict();
  return result;
}
function measureView(plan:Plan,row:Row,s:Scope){
  const d=outcomeDoc.safeParse(row.data);
  if(!d.success||row.status!=='recorded'||row.version!==1||row.actorId!==d.data.actorId||d.data.stationId!==s.station||
    d.data.planId!==plan.id||d.data.input.planBasis!==plan.basis||!stockId.safeParse(row.id).success)throw conflict();
  const input=sortMeasure(d.data.input),expected=expectedFor(plan,input.outputs);
  if(input.consumed.length!==expected.length||new Set(input.consumed.map(c=>c.ingredientId)).size!==expected.length)throw conflict();
  const ingredients=expected.map(e=>{const observed=input.consumed.find(c=>c.ingredientId===e.ingredientId);
    if(!observed||observed.unit!==e.unit)throw conflict();return {...e,measured:observed.quantity,variance:observed.quantity-e.expected};});
  return {id:row.id,recordedAt:d.data.recordedAt,actorId:d.data.actorId,note:input.note,outputs:input.outputs.map((o,i)=>({
    ...o,planned:plan.snapshot.lines[i].quantity,variance:o.quantity-plan.snapshot.lines[i].quantity})),ingredients};
}
async function readPlan(tx:Tx,s:Scope,id:string){
  const row=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s,planKind)} AND id=${id}`)).rows[0];
  if(!row)throw missing();return parsePlan(row,s);
}
async function readOutcome(tx:Tx,s:Scope,plan:Plan){
  const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s,measureKind)}
    AND data->>'planId'=${plan.id} LIMIT 2`)).rows;
  if(rows.length>1)throw conflict();
  return rows[0]?{row:rows[0],value:measureView(plan,rows[0],s)}:null;
}
async function readCancellation(tx:Tx,s:Scope,plan:Plan){
 const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s,cancelKind)} AND data->>'planId'=${plan.id} LIMIT 2`)).rows;
 if(rows.length>1)throw conflict();if(!rows.length)return null;
 const row=rows[0],d=cancelDoc.safeParse(row.data);if(!d.success||row.status!=='recorded'||row.version!==1||row.actorId!==d.data.actorId||d.data.stationId!==s.station||d.data.planId!==plan.id||d.data.input.planBasis!==plan.basis||!stockId.safeParse(row.id).success)throw conflict();
 return {id:row.id,...d.data};
}
export async function cancelPrepRun(s:Scope,planId:string,id:string,input:z.infer<typeof prepRunCancellation>){
 return db.transaction(async tx=>{
  await authorizeFoodStockManager(tx,s,true);const plan=await readPlan(tx,s,planId);if(plan.basis!==input.planBasis)throw changed();
  const prior=await readCancellation(tx,s,plan);if(prior){if(prior.id!==id||prior.actorId!==s.actor||prepRunDigest(prior.input)!==prepRunDigest(input))throw conflict();return {created:false,value:prior};}
  if(await readOutcome(tx,s,plan))throw conflict();const data=cancelDoc.parse({stationId:s.station,planId,actorId:s.actor,input,recordedAt:new Date().toISOString()});
  const saved=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${cancelKind},'Private unstarted prep run cancellation','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];if(!saved)throw conflict();return {created:true,value:{id,...data}};
 });
}
// Return the oldest actual unfinished operation, even if it fell off the recent 25-run history.
export async function nextUnfinishedPrepRun(s:Scope){return db.transaction(async tx=>{
 await authorizeFoodStockManager(tx,s,false);
 const row=(await tx.execute<Row>(sql`SELECT p.id,p.created_by_user_id AS "actorId",p.status,p.version,p.data FROM module_workflow_items p
  WHERE p.tenant_id=${s.tenant} AND p.module_slug='food-truck-ops' AND p.item_type=${planKind} AND p.deleted_at IS NULL AND p.data->>'stationId'=${s.station}
  AND NOT EXISTS(SELECT 1 FROM module_workflow_items outcome WHERE outcome.tenant_id=p.tenant_id AND outcome.module_slug=p.module_slug
    AND outcome.item_type IN (${measureKind},${cancelKind}) AND outcome.deleted_at IS NULL AND outcome.data->>'stationId'=${s.station} AND outcome.data->>'planId'=p.id::text)
  ORDER BY p.created_at,p.id LIMIT 1`)).rows[0];if(!row)return {run:null};
 const plan=parsePlan(row,s);if(await readOutcome(tx,s,plan)||await readCancellation(tx,s,plan))throw changed();return {run:{...plan,measurement:null}};
 },{isolationLevel:'repeatable read'});}
export async function listPrepRuns(s:Scope){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);
    const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s,planKind)}
      ORDER BY created_at DESC,id DESC LIMIT 26`)).rows;
    const runs=[];for(const row of rows.slice(0,25)){const plan=parsePlan(row,s);const measurement=(await readOutcome(tx,s,plan))?.value??null,cancellation=await readCancellation(tx,s,plan);if(measurement&&cancellation)throw conflict();runs.push({...plan,measurement,...(cancellation?{cancellation}:{})});}
    return {runs,more:rows.length>25};
  },{isolationLevel:'repeatable read'});
}
export async function createPrepRun(s:Scope,id:string,input:z.infer<typeof prepRunCreate>){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,true);
    const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s,planKind)} AND id=${id}`)).rows[0];
    if(prior){
      const plan=parsePlan(prior,s);
      if(plan.actorId!==s.actor||plan.reference!==input.reference||plan.basis!==input.basis||plan.snapshot.menuId!==input.menuId||
        prepRunDigest(plan.snapshot.lines.map(({itemId,variantId,quantity,modifierIds})=>({itemId,variantId,quantity,...(modifierIds!==undefined?{modifierIds}:{})})))!==prepRunDigest(input.lines))throw conflict();
      const cancellation=await readCancellation(tx,s,plan);return {created:false,value:{...plan,...(cancellation?{cancellation}:{})}};
    }
    const actual=await readFoodPrepPlanInTransaction(tx,s,input.menuId,{lines:input.lines}),basis=prepPlanBasis(actual);
    const parsed=snapshot.safeParse(actual);
    if(!parsed.success||basis!==input.basis)throw changed();
    const data={stationId:s.station,actorId:s.actor,reference:input.reference,basis,snapshot:parsed.data,createdAt:new Date().toISOString()};
    const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${planKind},'Private prep run','planned',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!row)throw conflict();return {created:true,value:parsePlan(row,s)};
  },{isolationLevel:'repeatable read'});
}
export async function recordPrepRunMeasured(s:Scope,planId:string,id:string,raw:Measurement){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,true);
    const plan=await readPlan(tx,s,planId),input=sortMeasure(raw);
    if(plan.basis!==input.planBasis)throw changed();
    if(await readCancellation(tx,s,plan))throw conflict();
    const prior=await readOutcome(tx,s,plan);
    if(prior){
      const d=outcomeDoc.parse(prior.row.data);
      if(prior.row.id!==id||d.actorId!==s.actor||prepRunDigest(d.input)!==prepRunDigest(input))throw conflict();
      return {created:false,value:prior.value};
    }
    const data={stationId:s.station,planId,actorId:s.actor,input,recordedAt:new Date().toISOString()};
    // Validate complete measured output and ingredient quantities before the immutable write.
    const expected=measureView(plan,{id,actorId:s.actor,status:'recorded',version:1,data},s);
    const saved=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${measureKind},'Private measured prep run','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!saved)throw conflict();return {created:true,value:expected};
  });
}
