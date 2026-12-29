import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {db} from '../../db.js';
import {authorizeFoodStockManager,recordStockMovementInTx,reorderDeliveryReasonPrefix} from './food-register-stock.js';
import {exactReorderQuantity,type ReorderDraft,type ReorderReview} from './food-stock-reorder-shape.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;station:string;actor:string;ingredient:string};
type ErrorCode='STOCK_REORDER_NOT_FOUND'|'STOCK_REORDER_CHANGED'|'STOCK_REORDER_NOT_LOW'|
  'STOCK_REORDER_CONFLICT'|'STOCK_REORDER_INVALID_TARGET';
export class StockReorderError extends Error{constructor(readonly code:ErrorCode){super(code);}}
const reject=(code:ErrorCode)=>new StockReorderError(code);
type Snapshot={unit:'g'|'mL'|'each';name:string;onHand:number|null;lowStockAt:number|null;revision:number};
type Count={id:string;countedAt:Date|string;countedQuantity:number};
type Saved=ReorderDraft&{worksheetId:string;ingredientLabel:string;unit:Snapshot['unit'];physicalCountId:string;countedAt:Date|string;
  countedQuantity:number;onHand:number;lowStockAt:number;reorderQuantity:number;createdBy:string|null;createdAt:Date|string;
  reviewId:string|null;reviewReason:string|null;reviewedBy:string|null;reviewedAt:Date|string|null};
const within=(s:Scope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station} AND ingredient_id=${s.ingredient}::uuid`;
const fields=sql`worksheet_id AS "worksheetId",stock_revision AS "stockRevision",ingredient_label AS "ingredientLabel",unit,
  physical_count_id AS "physicalCountId",counted_at AS "countedAt",counted_quantity AS "countedQuantity",on_hand AS "onHand",
  low_stock_at AS "lowStockAt",target_quantity AS "targetQuantity",reorder_quantity AS "reorderQuantity",source_ref AS "sourceRef",note,
  created_by AS "createdBy",created_at AS "createdAt",review_id AS "reviewId",review_reason AS "reviewReason",
  reviewed_by AS "reviewedBy",reviewed_at AS "reviewedAt"`;
const iso=(value:string|Date)=>new Date(value).toISOString();
const view=(saved:Saved,current:Snapshot)=>({...saved,countedAt:iso(saved.countedAt),createdAt:iso(saved.createdAt),
  reviewedAt:saved.reviewedAt?iso(saved.reviewedAt):null,
  status:saved.stockRevision!==current.revision||saved.onHand!==current.onHand||
    saved.lowStockAt!==current.lowStockAt||saved.unit!==current.unit?'stale' as const:
    saved.reviewId?'reviewed' as const:'draft' as const});
async function stock(tx:Tx,s:Scope,write:boolean){
  await authorizeFoodStockManager(tx,s,write);
  const item=(await tx.execute<Snapshot>(sql`SELECT name,unit,on_hand AS "onHand",low_stock_at AS "lowStockAt",revision
    FROM food_register_ingredients WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${s.ingredient}::uuid
    ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`)).rows[0];
  if(!item)throw reject('STOCK_REORDER_NOT_FOUND');
  return item;
}
async function physicalSource(tx:Tx,s:Scope,currentRevision:number){
  return (await tx.execute<Count>(sql`SELECT id,recorded_at AS "countedAt",quantity AS "countedQuantity"
    FROM food_register_stock_movements WHERE ${within(s)} AND kind='count' AND revision<=${currentRevision}
    ORDER BY revision DESC LIMIT 1`)).rows[0]??null;
}
async function worksheet(tx:Tx,s:Scope,id:string){
  return (await tx.execute<Saved>(sql`SELECT ${fields} FROM food_stock_reorder_worksheets
    WHERE ${within(s)} AND worksheet_id=${id}::uuid`)).rows[0]??null;
}
export async function readFoodReorder(s:Scope){
  return db.transaction(async tx=>{
    const item=await stock(tx,s,false);
    const basis=await physicalSource(tx,s,item.revision);
    const recent=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_stock_reorder_worksheets
      WHERE ${within(s)} ORDER BY created_at DESC,worksheet_id DESC LIMIT 11`)).rows;
    return {current:item,eligible:!!basis&&item.onHand!==null&&item.lowStockAt!==null&&item.onHand<=item.lowStockAt,
      basis:basis?{...basis,countedAt:iso(basis.countedAt)}:null,more:recent.length>10,worksheets:recent.slice(0,10).map(row=>view(row,item))};
  });
}
export async function draftFoodReorder(s:Scope,id:string,input:ReorderDraft){
  return db.transaction(async tx=>{
    const current=await stock(tx,s,true),saved=await worksheet(tx,s,id);
    if(saved){
      if(saved.createdBy!==s.actor||saved.stockRevision!==input.stockRevision||saved.targetQuantity!==input.targetQuantity||
        saved.sourceRef!==input.sourceRef||saved.note!==input.note)throw reject('STOCK_REORDER_CONFLICT');
      return {created:false,value:view(saved,current)};
    }
    if(current.revision!==input.stockRevision)throw reject('STOCK_REORDER_CHANGED');
    const basis=await physicalSource(tx,s,current.revision);
    if(!basis||current.onHand===null||current.lowStockAt===null||current.onHand>current.lowStockAt)throw reject('STOCK_REORDER_NOT_LOW');
    const amount=exactReorderQuantity(current.onHand,current.lowStockAt,input.targetQuantity);
    if(amount===null)throw reject('STOCK_REORDER_INVALID_TARGET');
    const inserted=(await tx.execute<Saved>(sql`INSERT INTO food_stock_reorder_worksheets
      (tenant_id,station_id,ingredient_id,worksheet_id,stock_revision,ingredient_label,unit,physical_count_id,counted_at,counted_quantity,
       on_hand,low_stock_at,target_quantity,reorder_quantity,source_ref,note,created_by)
      VALUES (${s.tenant},${s.station},${s.ingredient}::uuid,${id}::uuid,${current.revision},${current.name},${current.unit},
        ${basis.id}::uuid,${iso(basis.countedAt)}::timestamptz,${basis.countedQuantity},${current.onHand},${current.lowStockAt},
        ${input.targetQuantity},${amount},${input.sourceRef},${input.note},${s.actor})
      RETURNING ${fields}`)).rows[0];
    if(!inserted)throw new Error('Could not confirm reorder worksheet');
    return {created:true,value:view(inserted,current)};
  });
}
export async function reviewFoodReorder(s:Scope,id:string,reviewId:string,input:ReorderReview){
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'food-stock-reorder-review:'+s.tenant+':'+reviewId},0))`);
    const current=await stock(tx,s,true),saved=await worksheet(tx,s,id);
    if(!saved)throw reject('STOCK_REORDER_NOT_FOUND');
    if(saved.reviewId){
      if(saved.reviewId!==reviewId||saved.reviewedBy!==s.actor||saved.reviewReason!==input.reason)throw reject('STOCK_REORDER_CONFLICT');
      return {created:false,value:view(saved,current)};
    }
    if(view(saved,current).status==='stale')throw reject('STOCK_REORDER_CHANGED');
    const duplicate=await tx.execute(sql`SELECT 1 FROM food_stock_reorder_worksheets
      WHERE tenant_id=${s.tenant} AND review_id=${reviewId}::uuid`);
    if(duplicate.rows.length)throw reject('STOCK_REORDER_CONFLICT');
    const updated=(await tx.execute<Saved>(sql`UPDATE food_stock_reorder_worksheets
      SET review_id=${reviewId}::uuid,review_reason=${input.reason},reviewed_by=${s.actor},reviewed_at=statement_timestamp()
      WHERE ${within(s)} AND worksheet_id=${id}::uuid AND review_id IS NULL RETURNING ${fields}`)).rows[0];
    if(!updated)throw reject('STOCK_REORDER_CONFLICT');
    return {created:true,value:view(updated,current)};
  });
}

const deliveryKind='private_food_reorder_delivery_v1';
const deliveryId=z.string().uuid(),whole=z.number().int().min(1).max(999999999),nonnegative=z.number().int().min(0).max(999999999),digest=z.string().regex(/^[a-f0-9]{64}$/);
const sourceDate=z.string().regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/).refine(v=>{const date=new Date(v+'T00:00:00Z');return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===v;});
export const reorderDeliveryInput=z.object({basis:digest,stockRevision:z.number().int().min(0).max(2147483646),quantity:whole,netCents:nonnegative,
  purchaseDate:sourceDate,sourceRef:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/),witnessed:z.literal(true)}).strict();
type DeliveryInput=z.infer<typeof reorderDeliveryInput>;
const receiptShape=reorderDeliveryInput.omit({witnessed:true}).extend({worksheetId:deliveryId,reviewId:deliveryId,stationId:deliveryId,ingredientId:deliveryId,actorId:deliveryId,
  unit:z.enum(['g','mL','each']),plannedQuantity:whole,receivedBefore:nonnegative,receivedAfter:whole,remaining:nonnegative,
  movementId:deliveryId,receivedAt:z.string().datetime(),onHand:nonnegative,movementRevision:z.number().int().min(1).max(2147483647)}).strict();
type Row={id:string;actorId:string;status:string;version:number;data:unknown};
const deliveryScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${deliveryKind} AND deleted_at IS NULL AND data->>'stationId'=${s.station} AND data->>'ingredientId'=${s.ingredient}`;
const deliveryFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
function parseDelivery(row:Row){
  const v=receiptShape.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.status!=='received'||row.version!==1||row.id!==v.data.movementId||
    v.data.receivedBefore+v.data.quantity!==v.data.receivedAfter||v.data.plannedQuantity-v.data.receivedAfter!==v.data.remaining||
    v.data.movementRevision!==v.data.stockRevision+1)throw reject('STOCK_REORDER_CONFLICT');
  return {id:row.id,...v.data};
}
const worksheetBasis=(s:Scope,w:Saved)=>createHash('sha256').update(JSON.stringify([s.tenant,s.station,s.ingredient,w.worksheetId,w.reviewId,w.unit,w.reorderQuantity,
  w.stockRevision,w.physicalCountId,iso(w.createdAt),w.reviewedAt&&iso(w.reviewedAt)])).digest('hex');
async function reviewedWorksheet(tx:Tx,s:Scope,id:string){
  const w=await worksheet(tx,s,id);
  if(!w?.reviewId||!w.reviewedAt||!w.reviewedBy||!w.reviewReason||exactReorderQuantity(w.onHand,w.lowStockAt,w.targetQuantity)!==w.reorderQuantity)throw reject('STOCK_REORDER_NOT_FOUND');
  return {...w,reviewId:w.reviewId};
}
async function deliveryHistory(tx:Tx,s:Scope,w:Awaited<ReturnType<typeof reviewedWorksheet>>){
  const rows=(await tx.execute<Row>(sql`SELECT ${deliveryFields} FROM module_workflow_items WHERE ${deliveryScope(s)} AND data->>'worksheetId'=${w.worksheetId}
    ORDER BY (data->>'movementRevision')::integer,id LIMIT 101`)).rows;
  if(rows.length>100)throw reject('STOCK_REORDER_CONFLICT');
  let received=0;
  const receipts=rows.map(row=>{
    const r=parseDelivery(row);
    if(r.worksheetId!==w.worksheetId||r.reviewId!==w.reviewId||r.basis!==worksheetBasis(s,w)||r.unit!==w.unit||r.plannedQuantity!==w.reorderQuantity||r.receivedBefore!==received)throw reject('STOCK_REORDER_CONFLICT');
    received=r.receivedAfter;return r;
  });
  // Verify each private receipt against its actual immutable native receive movement.
  const movements=(await tx.execute<{id:string;quantity:number;revision:number;onHand:number;actorId:string|null;reason:string}>(sql`
    SELECT m.id,m.quantity,m.revision,m.on_hand AS "onHand",m.recorded_by AS "actorId",m.reason FROM food_register_stock_movements m
    WHERE ${within(s)} AND m.kind='receive' AND m.id IN (SELECT x.value::uuid FROM jsonb_array_elements_text(${JSON.stringify(receipts.map(r=>r.movementId))}::jsonb) AS x(value))`)).rows;
  if(movements.length!==receipts.length||receipts.some(r=>!movements.some(m=>m.id===r.movementId&&m.quantity===r.quantity&&m.revision===r.movementRevision&&m.onHand===r.onHand&&m.actorId===r.actorId&&m.reason===reorderDeliveryReasonPrefix+w.worksheetId)))throw reject('STOCK_REORDER_CONFLICT');
  return {receipts,received,remaining:w.reorderQuantity-received};
}
/** Actual measured supplier receipts, verified against original worksheet and native receive movement. */
export async function prepDeliveryCostSources(tx:Tx,s:Scope,unit:Snapshot['unit']){
 const recent=(await tx.execute<Row>(sql`SELECT ${deliveryFields} FROM module_workflow_items WHERE ${deliveryScope(s)} ORDER BY created_at DESC,id DESC LIMIT 5`)).rows;
 const sources=[];
 for(const raw of recent){
  const r=parseDelivery(raw);if(r.unit!==unit||r.purchaseDate>new Date().toISOString().slice(0,10))continue;
  const w=await reviewedWorksheet(tx,s,r.worksheetId),h=await deliveryHistory(tx,s,w);
  if(!h.receipts.some(saved=>saved.id===r.id))throw reject('STOCK_REORDER_CONFLICT');
  sources.push({id:r.id,sourceRef:r.sourceRef,purchaseDate:r.purchaseDate,netCents:r.netCents,netQuantity:r.quantity,unit:r.unit});
 }
 return sources;
}
async function readReorderDeliveriesInTx(tx:Tx,s:Scope,id:string){
  const current=await stock(tx,s,false),w=await reviewedWorksheet(tx,s,id),h=await deliveryHistory(tx,s,w),cancellation=await deliveryCancellation(tx,s,w,h);
  return {worksheetId:id,reviewId:w.reviewId,basis:worksheetBasis(s,w),unit:w.unit,plannedQuantity:w.reorderQuantity,
    currentRevision:current.revision,currentOnHand:current.onHand,canReceive:current.onHand!==null&&current.unit===w.unit&&h.remaining>0&&h.receipts.length<100&&!cancellation,...h,cancellation};
}
export async function readReorderDeliveries(s:Scope,id:string){return db.transaction(tx=>readReorderDeliveriesInTx(tx,s,id));}
async function receiveReorderDeliveryInTx(tx:Tx,s:Scope,id:string,command:string,input:DeliveryInput){
  const current=await stock(tx,s,true),w=await reviewedWorksheet(tx,s,id);
  const prior=(await tx.execute<Row>(sql`SELECT ${deliveryFields} FROM module_workflow_items WHERE ${deliveryScope(s)} AND id=${command}`)).rows[0];
  if(prior){
    const r=parseDelivery(prior);
    if(r.actorId!==s.actor||r.worksheetId!==id||r.basis!==input.basis||r.stockRevision!==input.stockRevision||r.quantity!==input.quantity||
      r.netCents!==input.netCents||r.purchaseDate!==input.purchaseDate||r.sourceRef!==input.sourceRef)throw reject('STOCK_REORDER_CONFLICT');
    if(!(await deliveryHistory(tx,s,w)).receipts.some(saved=>saved.id===r.id))throw reject('STOCK_REORDER_CONFLICT');
    return {created:false,value:r};
  }
  const basis=worksheetBasis(s,w),h=await deliveryHistory(tx,s,w);
  if(await deliveryCancellation(tx,s,w,h))throw reject('STOCK_REORDER_CONFLICT');
  if(input.basis!==basis||current.revision!==input.stockRevision||current.onHand===null||current.unit!==w.unit||input.quantity>h.remaining||h.receipts.length>=100||
    input.purchaseDate>new Date().toISOString().slice(0,10))throw reject('STOCK_REORDER_CHANGED');
  if((await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE ${deliveryScope(s)} AND lower(data->>'sourceRef')=lower(${input.sourceRef}) LIMIT 1`)).rows.length)throw reject('STOCK_REORDER_CONFLICT');
  const moved=await recordStockMovementInTx(tx,s,s.ingredient,command,{kind:'receive',revision:input.stockRevision,quantity:input.quantity,reason:reorderDeliveryReasonPrefix+id});
  if(!moved.created)throw reject('STOCK_REORDER_CONFLICT');
  const {witnessed:_confirmed,...actual}=input;
  const data={...actual,worksheetId:id,reviewId:w.reviewId,stationId:s.station,ingredientId:s.ingredient,actorId:s.actor,unit:w.unit,
    plannedQuantity:w.reorderQuantity,receivedBefore:h.received,receivedAfter:h.received+input.quantity,remaining:h.remaining-input.quantity,
    movementId:command,receivedAt:moved.value.recordedAt,onHand:moved.value.onHand,movementRevision:moved.value.revision};
  const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${deliveryKind},'Private measured reorder delivery','received',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${deliveryFields}`)).rows[0];
  if(!row)throw reject('STOCK_REORDER_CONFLICT');return {created:true,value:parseDelivery(row)};
}
export async function receiveReorderDelivery(s:Scope,id:string,command:string,input:DeliveryInput){return db.transaction(tx=>receiveReorderDeliveryInTx(tx,s,id,command,input));}

const cancellationKind='private_food_reorder_delivery_cancellation_v1';
const cancellationReason=z.string().trim().min(5).max(240).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127||c==='@'));
export const reorderCancellationInput=z.object({basis:digest,expectedReceived:nonnegative,expectedRemaining:whole,reason:cancellationReason,confirmed:z.literal(true)}).strict();
type CancellationInput=z.infer<typeof reorderCancellationInput>;
const cancellationShape=reorderCancellationInput.omit({confirmed:true}).extend({worksheetId:deliveryId,reviewId:deliveryId,stationId:deliveryId,ingredientId:deliveryId,actorId:deliveryId,
  unit:z.enum(['g','mL','each']),plannedQuantity:whole,cancelledAt:z.string().datetime(),deliveryIds:z.array(deliveryId).max(100)}).strict();
const cancellationScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${cancellationKind} AND deleted_at IS NULL AND data->>'stationId'=${s.station} AND data->>'ingredientId'=${s.ingredient}`;
function parseCancellation(row:Row){
  const v=cancellationShape.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.status!=='cancelled'||row.version!==1||
    v.data.expectedReceived+v.data.expectedRemaining!==v.data.plannedQuantity||new Set(v.data.deliveryIds).size!==v.data.deliveryIds.length)throw reject('STOCK_REORDER_CONFLICT');
  return {id:row.id,...v.data};
}
async function deliveryCancellation(tx:Tx,s:Scope,w:Awaited<ReturnType<typeof reviewedWorksheet>>,h:Awaited<ReturnType<typeof deliveryHistory>>){
  const rows=(await tx.execute<Row>(sql`SELECT ${deliveryFields} FROM module_workflow_items WHERE ${cancellationScope(s)}
    AND data->>'worksheetId'=${w.worksheetId} LIMIT 2`)).rows;
  if(rows.length>1)throw reject('STOCK_REORDER_CONFLICT');if(!rows.length)return null;
  const r=parseCancellation(rows[0]);
  if(r.reviewId!==w.reviewId||r.unit!==w.unit||r.plannedQuantity!==w.reorderQuantity||r.basis!==worksheetBasis(s,w)||
    r.expectedReceived!==h.received||r.expectedRemaining!==h.remaining||JSON.stringify(r.deliveryIds)!==JSON.stringify(h.receipts.map(d=>d.id)))throw reject('STOCK_REORDER_CONFLICT');
  return r;
}
/** Abandon only the unreceived portion of an internal plan. This neither cancels a supplier order nor reverses stock or a payment. */
export async function cancelReorderRemainder(s:Scope,id:string,command:string,input:CancellationInput){return db.transaction(async tx=>{
  await stock(tx,s,true);const w=await reviewedWorksheet(tx,s,id),h=await deliveryHistory(tx,s,w),saved=await deliveryCancellation(tx,s,w,h);
  if(saved){
    if(saved.id!==command||saved.actorId!==s.actor||saved.basis!==input.basis||saved.expectedReceived!==input.expectedReceived||saved.expectedRemaining!==input.expectedRemaining||saved.reason!==input.reason)throw reject('STOCK_REORDER_CONFLICT');
    return {created:false,value:saved};
  }
  if(input.basis!==worksheetBasis(s,w)||input.expectedReceived!==h.received||input.expectedRemaining!==h.remaining||h.remaining<=0)throw reject('STOCK_REORDER_CHANGED');
  const {confirmed:_confirmed,...review}=input;
  const data={...review,worksheetId:id,reviewId:w.reviewId,stationId:s.station,ingredientId:s.ingredient,actorId:s.actor,unit:w.unit,
    plannedQuantity:w.reorderQuantity,cancelledAt:new Date().toISOString(),deliveryIds:h.receipts.map(r=>r.id)};
  const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${cancellationKind},'Private unreceived reorder remainder cancellation','cancelled',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${deliveryFields}`)).rows[0];
  if(!row)throw reject('STOCK_REORDER_CONFLICT');return {created:true,value:parseCancellation(row)};
});}

type BatchScope=Omit<Scope,'ingredient'>;
const deliveryBatchKind='private_food_reorder_delivery_batch_v1';
const deliveryEntry=z.object({ingredientId:deliveryId,worksheetId:deliveryId,input:reorderDeliveryInput}).strict();
export const reorderDeliveryBatchInput=z.object({entries:z.array(deliveryEntry).min(2).max(12)
 .refine(rows=>new Set(rows.map(r=>r.ingredientId)).size===rows.length&&new Set(rows.map(r=>r.input.sourceRef.toLowerCase())).size===rows.length)
 .transform(rows=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))),reviewed:z.literal(true)}).strict();
type BatchInput=z.infer<typeof reorderDeliveryBatchInput>;
const deliveryBatchDocument=z.object({stationId:deliveryId,actorId:deliveryId,input:reorderDeliveryBatchInput,
  receipts:z.array(receiptShape.extend({id:deliveryId})).min(2).max(12)}).strict();
function deliveryChildId(s:BatchScope,command:string,ingredient:string){
  const h=createHash('sha256').update(JSON.stringify([deliveryBatchKind,s.tenant,s.station,command,ingredient])).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
export async function readReorderDeliveryBatchDesk(s:BatchScope,after?:string){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,false);
    if(after&&!(await tx.execute(sql`SELECT 1 FROM food_stock_reorder_worksheets WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND review_id=${after}::uuid`)).rows.length)throw reject('STOCK_REORDER_NOT_FOUND');
    const rows=(await tx.execute<{ingredientId:string;worksheetId:string;name:string;sourceRef:string}>(sql`
      SELECT w.ingredient_id AS "ingredientId",w.worksheet_id AS "worksheetId",w.ingredient_label AS name,w.source_ref AS "sourceRef"
      FROM food_stock_reorder_worksheets w WHERE w.tenant_id=${s.tenant} AND w.station_id=${s.station} AND w.review_id IS NOT NULL AND
      (${after??null}::uuid IS NULL OR (w.reviewed_at,w.review_id)<(SELECT reviewed_at,review_id FROM food_stock_reorder_worksheets WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND review_id=${after??null}::uuid))
      ORDER BY w.reviewed_at DESC,w.review_id DESC LIMIT 26`)).rows;
    const entries=[];
    for(const row of rows.slice(0,25)){
      const d=await readReorderDeliveriesInTx(tx,{...s,ingredient:row.ingredientId},row.worksheetId);
      entries.push({...row,reviewId:d.reviewId,basis:d.basis,unit:d.unit,plannedQuantity:d.plannedQuantity,currentRevision:d.currentRevision,currentOnHand:d.currentOnHand,
        canReceive:d.canReceive,received:d.received,remaining:d.remaining,cancelled:!!d.cancellation});
    }
    return {entries,nextCursor:rows.length>25?entries[24].reviewId:null};
  },{isolationLevel:'repeatable read'});
}
/** Physical receipt of several separately reviewed reorder lines. Never orders or pays a supplier. */
export async function receiveReorderDeliveryBatch(s:BatchScope,command:string,input:BatchInput){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,true);
    const prior=(await tx.execute<Row>(sql`SELECT ${deliveryFields} FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
      AND item_type=${deliveryBatchKind} AND id=${command} AND deleted_at IS NULL`)).rows[0];
    const parsed=prior?deliveryBatchDocument.safeParse(prior.data):null;
    if(prior&&(!parsed?.success||prior.actorId!==s.actor||prior.status!=='received'||prior.version!==1||parsed.data.actorId!==s.actor||parsed.data.stationId!==s.station||
      JSON.stringify(parsed.data.input)!==JSON.stringify(input)||parsed.data.receipts.length!==input.entries.length))throw reject('STOCK_REORDER_CONFLICT');
    const receipts=[];
    for(const entry of input.entries){
      const out=await receiveReorderDeliveryInTx(tx,{...s,ingredient:entry.ingredientId},entry.worksheetId,deliveryChildId(s,command,entry.ingredientId),entry.input);
      if(out.created===!!prior)throw reject('STOCK_REORDER_CONFLICT');
      receipts.push(out.value);
    }
    const data=deliveryBatchDocument.parse({stationId:s.station,actorId:s.actor,input,receipts});
    if(parsed?.success){if(JSON.stringify(data)!==JSON.stringify(parsed.data))throw reject('STOCK_REORDER_CONFLICT');return {created:false,value:{id:command,...data}};}
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${deliveryBatchKind},'Private measured reorder delivery batch','received',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw reject('STOCK_REORDER_CONFLICT');
    return {created:true,value:{id:command,...data}};
  });
}
