import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodStockManager,paidWasteReasonPrefix,RegisterStockError,stockId} from './food-register-stock.js';
import {fixedRequirements,type SaleUsageStatus} from './food-register-sale-usage.js';

type Scope={tenant:string;station:string;drawer:string;receipt:string;actor:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const kind='private_food_paid_extra_waste_v1';
const unit=z.enum(['g','mL','each']),quantity=z.number().int().min(1).max(999_999_999),nonnegative=z.number().int().min(0).max(999_999_999);
const revision=z.number().int().min(1).max(2_147_483_646);
const basisHash=z.string().regex(/^[a-f0-9]{64}$/);
const reason=z.string().trim().min(1).max(160).refine(value=>![...value].some(ch=>ch.charCodeAt(0)<32||ch.charCodeAt(0)===127));
const measurement=z.object({ingredientId:stockId,unit,revision,quantity}).strict();
export const paidWasteInput=z.object({basis:basisHash,reason,additionalOnly:z.literal(true),measurements:z.array(measurement).min(1).max(12)
  .refine(rows=>new Set(rows.map(r=>r.ingredientId)).size===rows.length).transform(rows=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)))}).strict();
type Input=z.infer<typeof paidWasteInput>;
const recordedLine=measurement.extend({name:z.string().min(1).max(80),movementId:stockId,originalQuantity:quantity,priorOnHand:nonnegative,onHand:nonnegative}).strict();
const document=z.object({stationId:stockId,drawerId:stockId,receiptId:stockId,orderId:stockId,actorId:stockId,recordedAt:z.string().datetime(),basis:basisHash,reason,
  measurements:z.array(recordedLine).min(1).max(12).refine(rows=>new Set(rows.map(r=>r.ingredientId)).size===rows.length)}).strict();
type Saved=z.infer<typeof document>&{commandId:string};
type Ingredient={ingredientId:string;name:string;unit:z.infer<typeof unit>;originalQuantity:number;saleMovementId:string;saleRevision:number;saleOnHand:number;onHand:number|null;revision:number};
type Original={orderId:string;status:SaleUsageStatus;coverage:string|null;requirements:unknown;quoteMatches:boolean;paidAt:Date|string};
const scoped=(s:Scope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station} AND drawer_id=${s.drawer} AND receipt_id=${s.receipt}`;
const privateScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL`;
const missing=()=>new RegisterStockError('REGISTER_STOCK_NOT_FOUND');
const unavailable=()=>new RegisterStockError('REGISTER_PAID_WASTE_UNAVAILABLE');
const changed=()=>new RegisterStockError('REGISTER_STOCK_CHANGED');
const conflict=()=>new RegisterStockError('REGISTER_PAID_WASTE_CONFLICT');
const same=(left:unknown,right:unknown)=>JSON.stringify(left)===JSON.stringify(right);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function movementReason(s:Scope,id:string){return paidWasteReasonPrefix+s.receipt+' event '+id;}
function movementId(s:Scope,id:string,ingredient:string){
  const h=digest(['food-paid-extra-waste:v1',s.tenant,s.station,s.drawer,s.receipt,id,ingredient]);
  return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
async function readBasis(tx:Tx,s:Scope,lock:boolean){
  const original=(await tx.execute<Original>(sql`SELECT u.order_id AS "orderId",u.status,plan.coverage,plan.requirements,
    (p.receipt_quote=o.quote AND o.remaining_cents=0 AND o.voided_at IS NULL) AS "quoteMatches",p.posted_at AS "paidAt"
    FROM food_register_sale_stock_usage u JOIN food_register_cash_postings p
      ON p.tenant_id=u.tenant_id AND p.drawer_id=u.drawer_id AND p.receipt_id=u.receipt_id AND p.order_id=u.order_id
    JOIN food_register_orders o ON o.tenant_id=u.tenant_id AND o.drawer_id=u.drawer_id AND o.id=u.order_id AND o.station_id=u.station_id
    LEFT JOIN food_register_sale_recipe_snapshots plan ON plan.tenant_id=u.tenant_id AND plan.station_id=u.station_id
      AND plan.drawer_id=u.drawer_id AND plan.order_id=u.order_id AND plan.menu_id=o.menu_id
    WHERE u.tenant_id=${s.tenant} AND u.station_id=${s.station} AND u.drawer_id=${s.drawer} AND u.receipt_id=${s.receipt}`)).rows[0];
  if(!original)throw missing();
  const blocked={state:'unavailable' as const,receiptId:s.receipt,usageStatus:original.status};
  const parsed=fixedRequirements.safeParse(original.requirements);
  if(original.status!=='deducted'||!original.quoteMatches||original.coverage!=='covered'||!parsed.success||!parsed.data.length||parsed.data.length>12)return blocked;
  const expected=parsed.data.slice().sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId));
  const rows=(await tx.execute<Ingredient&{currentUnit:string}>(sql`SELECT c.ingredient_id AS "ingredientId",i.name,c.unit,c.quantity AS "originalQuantity",
    c.id AS "saleMovementId",c.revision AS "saleRevision",c.on_hand AS "saleOnHand",i.unit AS "currentUnit",i.on_hand AS "onHand",i.revision
    FROM food_register_sale_stock_components c JOIN food_register_ingredients i
      ON i.tenant_id=c.tenant_id AND i.station_id=c.station_id AND i.id=c.ingredient_id
    WHERE c.tenant_id=${s.tenant} AND c.station_id=${s.station} AND c.drawer_id=${s.drawer} AND c.receipt_id=${s.receipt}
    ORDER BY c.ingredient_id ${lock?sql`FOR UPDATE OF i`:sql``}`)).rows;
  if(rows.length!==expected.length||rows.some((r,i)=>r.ingredientId!==expected[i].ingredientId||r.unit!==expected[i].unit||r.originalQuantity!==expected[i].quantity||
    r.currentUnit!==r.unit||r.onHand===null||r.revision<r.saleRevision||r.revision===r.saleRevision&&r.onHand!==r.saleOnHand))return blocked;
  const ingredients=rows.map(({currentUnit:_unit,...row})=>row);
  const source={stationId:s.station,drawerId:s.drawer,receiptId:s.receipt,orderId:original.orderId,paidAt:new Date(original.paidAt).toISOString()};
  return {state:'ready' as const,...source,ingredients,basis:digest({source,ingredients})};
}
type Ready=Extract<Awaited<ReturnType<typeof readBasis>>,{state:'ready'}>;
async function readSaved(tx:Tx,s:Scope,basis:Ready):Promise<Saved|null>{
  const records=await tx.execute<{id:string;actorId:string;status:string;version:number;data:unknown}>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data
    FROM module_workflow_items WHERE ${privateScope(s)} AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer} AND data->>'receiptId'=${s.receipt} LIMIT 2`);
  if(!records.rows.length)return null;if(records.rows.length!==1)throw conflict();
  const row=records.rows[0],parsed=document.safeParse(row.data);
  if(!parsed.success||row.status!=='recorded'||row.version!==1||row.actorId!==parsed.data.actorId||!stockId.safeParse(row.id).success)throw conflict();
  const saved={commandId:row.id,...parsed.data};
  if(saved.orderId!==basis.orderId||saved.stationId!==s.station||saved.drawerId!==s.drawer||saved.receiptId!==s.receipt||saved.measurements.some(m=>{
    const original=basis.ingredients.find(i=>i.ingredientId===m.ingredientId);
    return !original||original.unit!==m.unit||original.originalQuantity!==m.originalQuantity||m.movementId!==movementId(s,row.id,m.ingredientId)||
      m.priorOnHand-m.quantity!==m.onHand||m.revision<original.saleRevision;
  }))throw conflict();
  const keys=saved.measurements.map(m=>({ingredientId:m.ingredientId,movementId:m.movementId}));
  const actual=await tx.execute<{ingredientId:string;movementId:string;kind:string;quantity:number;delta:number;onHand:number;revision:number;reason:string;actorId:string|null}>(sql`
    SELECT m.ingredient_id AS "ingredientId",m.id AS "movementId",m.kind,m.quantity,m.delta,m.on_hand AS "onHand",m.revision,m.reason,m.recorded_by AS "actorId"
    FROM food_register_stock_movements m JOIN jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) k("ingredientId" uuid,"movementId" uuid)
      ON k."ingredientId"=m.ingredient_id AND k."movementId"=m.id WHERE m.tenant_id=${s.tenant} AND m.station_id=${s.station} ORDER BY m.ingredient_id`);
  if(actual.rows.length!==saved.measurements.length||actual.rows.some((m,i)=>{
    const expected=saved.measurements[i];return m.ingredientId!==expected.ingredientId||m.movementId!==expected.movementId||m.kind!=='waste'||m.quantity!==expected.quantity||
      m.delta!==-expected.quantity||m.onHand!==expected.onHand||m.revision!==expected.revision+1||m.reason!==movementReason(s,row.id)||m.actorId!==saved.actorId;
  }))throw conflict();
  return saved;
}
export async function readPaidWaste(s:Scope){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);
    const basis=await readBasis(tx,s,false);if(basis.state!=='ready')return basis;
    const prior=await readSaved(tx,s,basis);
    return prior?{state:'recorded' as const,receiptId:s.receipt,saved:prior}:basis.ingredients.some(i=>i.revision>=2_147_483_647)
      ?{state:'unavailable' as const,receiptId:s.receipt,usageStatus:'deducted' as const}:basis;
  });
}
export async function recordPaidWaste(s:Scope,id:string,input:Input){
  return db.transaction(async tx=>{
    // Same station → sorted ingredient locks as native physical counts/waste; never acquire a drawer write lock.
    await authorizeFoodStockManager(tx,s,true);
    const basis=await readBasis(tx,s,true);if(basis.state!=='ready')throw unavailable();
    const prior=await readSaved(tx,s,basis);
    if(prior){
      if(prior.commandId!==id||prior.actorId!==s.actor||prior.basis!==input.basis||prior.reason!==input.reason||
        !same(prior.measurements.map(({ingredientId,unit,revision,quantity})=>({ingredientId,unit,revision,quantity})),input.measurements))throw conflict();
      return {created:false,value:prior};
    }
    if(basis.basis!==input.basis)throw changed();
    const entries=input.measurements.map(m=>{
      const current=basis.ingredients.find(i=>i.ingredientId===m.ingredientId);
      if(!current||current.unit!==m.unit||current.revision!==m.revision||current.onHand===null)throw changed();
      if(m.quantity>current.onHand)throw new RegisterStockError('REGISTER_STOCK_TOO_LOW');
      return {...m,name:current.name,originalQuantity:current.originalQuantity,movementId:movementId(s,id,m.ingredientId),priorOnHand:current.onHand,onHand:current.onHand-m.quantity};
    });
    const rows=await tx.execute(sql`WITH measurements AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(entries)}::jsonb)
      AS e("ingredientId" uuid,"movementId" uuid,unit text,revision int,quantity int,"priorOnHand" int,"onHand" int)), changed AS (
      UPDATE food_register_ingredients i SET on_hand=e."onHand",revision=i.revision+1 FROM measurements e
      WHERE i.tenant_id=${s.tenant} AND i.station_id=${s.station} AND i.id=e."ingredientId" AND i.unit=e.unit AND i.revision=e.revision
        AND i.on_hand=e."priorOnHand" RETURNING i.id,i.on_hand,i.revision)
      INSERT INTO food_register_stock_movements(tenant_id,station_id,ingredient_id,id,kind,quantity,delta,on_hand,revision,reason,recorded_by)
      SELECT ${s.tenant},${s.station},i.id,e."movementId",'waste',e.quantity,-e.quantity,i.on_hand,i.revision,${movementReason(s,id)},${s.actor}
      FROM changed i JOIN measurements e ON e."ingredientId"=i.id RETURNING id`);
    if(rows.rows.length!==entries.length)throw changed();
    const data=document.parse({stationId:s.station,drawerId:s.drawer,receiptId:s.receipt,orderId:basis.orderId,actorId:s.actor,recordedAt:new Date().toISOString(),basis:input.basis,reason:input.reason,measurements:entries});
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${id},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private paid receipt extra waste','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT(id) DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw conflict();
    return {created:true,value:{commandId:id,...data}};
  });
}
