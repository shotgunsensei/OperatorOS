import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import type {db} from '../../db.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Pieces={items:number;tax:number;tip:number};
type Evidence={drawerId:string;receiptId:string;refundId:string;commandId:string|null;amount:number;
  categories:Pieces|null;receipt:unknown;matches:boolean;sourceDate:string|null;sourceRef:string|null;recordedAt:string|null};
const max=999_999_999;
const maxRefundsPerReport=500;
const integer=(value:unknown):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=max;
function original(quote:unknown):Pieces|null{
  if(!quote||typeof quote!=='object')return null;
  const q=quote as Record<string,unknown>;
  const {subtotalCents,discountCents=0,taxableCents,taxCents,tipCents,totalCents}=q;
  if(!integer(subtotalCents)||!integer(discountCents)||!integer(taxableCents)||!integer(taxCents)||
    !integer(tipCents)||!integer(totalCents)||subtotalCents-discountCents!==taxableCents||
    taxableCents+taxCents+tipCents!==totalCents)return null;
  return {items:taxableCents,tax:taxCents,tip:tipCents};
}
const zero=()=>({items:0,tax:0,tip:0});
const sum=(a:Pieces,b:Pieces)=>({items:a.items+b.items,tax:a.tax+b.tax,tip:a.tip+b.tip});
const limit=(a:Pieces,b:Pieces)=>a.items<=b.items&&a.tax<=b.tax&&a.tip<=b.tip;
export async function exactStopRefundCategories(tx:Tx,tenant:string,drawers:string[],expectedRefund:number){
  if(expectedRefund<=0||!drawers.length)return null;
  if(!(await tx.execute<{ready:boolean}>(sql`SELECT to_regclass('food_cash_refund_splits') IS NOT NULL AS ready`)).rows[0]?.ready)return null;
  const rows=(await tx.execute<Evidence>(sql`SELECT r.drawer_id AS "drawerId",r.receipt_id AS "receiptId",r.operation_id AS "refundId",
    f.command_id AS "commandId",r.amount_cents AS amount,p.receipt_quote AS receipt,
    CASE WHEN f.refund_id IS NOT NULL THEN jsonb_build_object('items',f.items_cents,'tax',f.tax_cents,'tip',f.tip_cents) END AS categories,
    to_char(f.source_date,'YYYY-MM-DD') AS "sourceDate",f.source_ref AS "sourceRef",to_char(f.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "recordedAt",
    coalesce(f.amount_cents=r.amount_cents AND f.receipt_id=r.receipt_id AND r.recorded_at>=p.posted_at AND r.recorded_at<=c.closed_at
      AND d.closed_at=c.closed_at AND d.station_id=o.station_id AND o.remaining_cents=0 AND o.menu_id IS NOT NULL
      AND o.voided_at IS NULL AND f.source_date>=(p.posted_at AT TIME ZONE 'UTC')::date
      AND f.source_date<=(f.recorded_at AT TIME ZONE 'UTC')::date AND f.source_ref ~ '^[A-Z0-9][A-Z0-9-]{5,39}$',false) AS matches
    FROM food_register_cash_refunds r LEFT JOIN food_cash_refund_splits f
      ON f.tenant_id=r.tenant_id AND f.drawer_id=r.drawer_id AND f.refund_id=r.operation_id
    LEFT JOIN food_register_cash_postings p ON p.tenant_id=r.tenant_id AND p.drawer_id=r.drawer_id AND p.receipt_id=r.receipt_id
    LEFT JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    LEFT JOIN food_register_drawers d ON d.tenant_id=r.tenant_id AND d.id=r.drawer_id
    LEFT JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    WHERE r.tenant_id=${tenant} AND r.drawer_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(drawers)}::jsonb))
    ORDER BY r.drawer_id,r.receipt_id,r.operation_id LIMIT ${maxRefundsPerReport+1}`)).rows;
  if(!rows.length||rows.length>maxRefundsPerReport)return null;
  const seen=new Set<string>(),byReceipt=new Map<string,Pieces>(),fingerprints:unknown[][]=[];
  let totals=zero(),amount=0;
  for(const row of rows){
    const categories=row.categories,cap=original(row.receipt),key=row.drawerId+':'+row.receiptId;
    const id=row.drawerId+':'+row.refundId;
    if(!row.matches||!row.commandId||!row.sourceDate||!row.sourceRef||!row.recordedAt||!cap||!categories||seen.has(id)
      ||!integer(row.amount)||row.amount<1||!integer(categories.items)||!integer(categories.tax)||!integer(categories.tip)
      ||categories.items+categories.tax+categories.tip!==row.amount)return null;
    seen.add(id);
    const running=sum(byReceipt.get(key)??zero(),categories);
    if(!limit(running,cap))return null;
    byReceipt.set(key,running);amount+=row.amount;totals=sum(totals,categories);
    fingerprints.push([row.drawerId,row.receiptId,row.refundId,row.commandId,row.amount,
      categories.items,categories.tax,categories.tip,row.sourceDate,row.sourceRef,row.recordedAt]);
  }
  if(amount!==expectedRefund)return null;
  return {itemsCents:totals.items,taxCents:totals.tax,tipCents:totals.tip,refundCount:rows.length,receiptCategories:Object.fromEntries(byReceipt),
    digest:createHash('sha256').update(JSON.stringify(['food-stop-refund-proof-v1',tenant,fingerprints])).digest('hex')};
}
