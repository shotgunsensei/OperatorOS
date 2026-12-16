import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {authorizeFoodStockManager} from './food-register-stock.js';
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
