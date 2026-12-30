import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {drawerHasOfflineHold} from './food-register-offline-hold.js';
import {exactRegisterDiscountBasisSQL} from './food-register-discount-basis.js';
import {exactStopRefundCategories} from './food-stop-refund-evidence.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;station:string;drawer:string;actor:string;manager:boolean};
const kind='private_food_shift_journal_v1';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),at=z.string().datetime();
const cents=z.number().int().min(0).max(999_999_999),total=z.number().int().min(0).max(500_000_000_000),signed=z.number().int().min(-500_000_000_000).max(500_000_000_000);
const quote=z.object({subtotalCents:cents,discountCents:cents,taxableCents:cents,taxCents:cents,tipCents:cents,totalCents:cents});
const sale=quote.extend({receiptId:id,orderId:id,issuedAt:at});
const posting=z.object({operationId:z.string().min(1).max(96),orderId:id,receiptId:id.nullable(),receivedCents:cents,appliedCents:cents,remainingCents:cents,version:z.number().int().min(1),postedAt:at});
const refund=z.object({refundId:id,receiptId:id,amountCents:cents,recordedAt:at});
const movement=z.object({movementId:id,kind:z.enum(['pay-in','pay-out','drop']),amountCents:cents,movedAt:at});
const category=z.object({itemsCents:total,taxCents:total,tipCents:total,refundCount:z.number().int().min(1).max(500),digest});
const snapshot=z.object({stationId:id,drawerId:id,openedAt:at,closedAt:at,openingFloatCents:cents,countedCents:cents,
  appliedCashCents:total,movementNetCents:signed,refundedCashCents:total,expectedCents:total,varianceCents:signed,
  subtotalCents:total,discountCents:total,taxableCents:total,taxCents:total,tipCents:total,receivedCents:total,changeCents:total,
  sales:z.array(sale).max(500),postings:z.array(posting).max(500),refunds:z.array(refund).max(500),movements:z.array(movement).max(500),
  refundCategories:category.nullable(),externalCardFeesCents:z.null(),externalCardTenderCents:z.null(),pendingNativeOrders:z.literal(0)}).strict();
export type ShiftJournalSnapshot=z.infer<typeof snapshot>;
export const shiftJournalInput=z.object({basis:digest,previousId:id.nullable(),status:z.enum(['external-followup-pending','no-external-tender-observed']),
  note:z.string().trim().min(5).max(240),reviewed:z.literal(true)}).strict();
type Input=z.infer<typeof shiftJournalInput>;
const record=z.object({stationId:id,drawerId:id,basis:digest,previousId:id.nullable(),status:shiftJournalInput.shape.status,note:shiftJournalInput.shape.note,
  actorId:id,reviewedAt:at,snapshot}).strict();
type Saved=z.infer<typeof record>&{id:string};
type Row={id:string;actorId:string;status:string;version:number;data:unknown};
export class ShiftJournalError extends Error{constructor(readonly code:'SHIFT_JOURNAL_NOT_FOUND'|'SHIFT_JOURNAL_UNVERIFIED'|'SHIFT_JOURNAL_CHANGED'|'SHIFT_JOURNAL_INDEPENDENT'|'SHIFT_JOURNAL_CONFLICT'){super(code);}}
const fail=(code:ShiftJournalError['code'])=>new ShiftJournalError(code);
const iso=(value:string|Date)=>new Date(value).toISOString();
const hash=(value:ShiftJournalSnapshot)=>createHash('sha256').update(JSON.stringify(snapshot.parse(value))).digest('hex');
const privateScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL`;
const currentScope=(s:Scope)=>sql`${privateScope(s)} AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer}`;
const fields=sql`id,created_by_user_id AS "actorId",status,version,data`;
function saved(row:Row):Saved{
  const parsed=record.safeParse(row.data);
  if(!parsed.success||row.status!=='reviewed'||row.version!==1||row.actorId!==parsed.data.actorId||hash(parsed.data.snapshot)!==parsed.data.basis||
    parsed.data.stationId!==parsed.data.snapshot.stationId||parsed.data.drawerId!==parsed.data.snapshot.drawerId)throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return {id:row.id,...parsed.data};
}
async function authorization(tx:Tx,s:Scope,write:boolean){
  if(!s.manager)throw fail('SHIFT_JOURNAL_NOT_FOUND');
  const close=(await tx.execute<{role:string;cashierId:string|null;openedAt:Date|string;closedAt:Date|string;openingFloatCents:number;countedCents:number;
    appliedCashCents:string;movementNetCents:string;refundedCashCents:string;expectedCents:string;varianceCents:string}>(sql`
      SELECT m.role,d.cashier_id AS "cashierId",d.opened_at AS "openedAt",c.closed_at AS "closedAt",c.opening_float_cents AS "openingFloatCents",c.counted_cents AS "countedCents",
        c.applied_cash_cents::text AS "appliedCashCents",c.movement_net_cents::text AS "movementNetCents",c.refunded_cash_cents::text AS "refundedCashCents",
        (c.expected_cents+c.movement_net_cents-c.refunded_cash_cents)::text AS "expectedCents",(c.variance_cents-c.movement_net_cents+c.refunded_cash_cents)::text AS "varianceCents"
      FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor} JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${s.drawer} AND d.closed_at=c.closed_at AND d.opened_at<=c.closed_at
        AND d.cashier_id IS NOT DISTINCT FROM c.cashier_id AND d.float_cents=c.opening_float_cents AND m.role IN ('owner','admin','member')
      ${write?sql`FOR UPDATE OF d FOR SHARE OF c,m,u`:sql`FOR SHARE OF d,c,m,u`}`)).rows[0];
  if(!close)throw fail('SHIFT_JOURNAL_NOT_FOUND');
  if(close.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw fail('SHIFT_JOURNAL_NOT_FOUND');
  if(write&&(!close.cashierId||close.cashierId===s.actor))throw fail('SHIFT_JOURNAL_INDEPENDENT');
  return close;
}
async function source(tx:Tx,s:Scope,close:Awaited<ReturnType<typeof authorization>>){
  if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const scoped=sql`tenant_id=${s.tenant} AND drawer_id=${s.drawer}`;
  if((await tx.execute(sql`SELECT 1 FROM food_register_orders WHERE ${scoped} AND remaining_cents>0 AND voided_at IS NULL LIMIT 1`)).rows.length)throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const sales=(await tx.execute<{receiptId:string;orderId:string;issuedAt:Date|string;quote:unknown;matches:boolean;total:number;discountSplitAllowed:boolean}>(sql`
    SELECT p.receipt_id AS "receiptId",o.id AS "orderId",p.posted_at AS "issuedAt",p.receipt_quote AS quote,o.total_cents AS total,
      (p.receipt_quote=o.quote AND o.remaining_cents=0 AND o.voided_at IS NULL AND o.station_id=${s.station} AND o.menu_id IS NOT NULL)::boolean AS matches,
      ${sql.raw(exactRegisterDiscountBasisSQL)} AS "discountSplitAllowed"
    FROM food_register_cash_postings p JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    WHERE p.tenant_id=${s.tenant} AND p.drawer_id=${s.drawer} AND p.receipt_id IS NOT NULL ORDER BY p.receipt_id LIMIT 501`)).rows;
  const postings=(await tx.execute<z.infer<typeof posting>>(sql`SELECT operation_id AS "operationId",order_id AS "orderId",receipt_id AS "receiptId",received_cents AS "receivedCents",
    applied_cents AS "appliedCents",remaining_cents AS "remainingCents",expected_version AS version,posted_at AS "postedAt"
    FROM food_register_cash_postings WHERE ${scoped} ORDER BY order_id,expected_version LIMIT 501`)).rows.map(p=>({...p,postedAt:iso(p.postedAt)}));
  const refunds=(await tx.execute<z.infer<typeof refund>>(sql`SELECT operation_id AS "refundId",receipt_id AS "receiptId",amount_cents AS "amountCents",recorded_at AS "recordedAt"
    FROM food_register_cash_refunds WHERE ${scoped} ORDER BY operation_id LIMIT 501`)).rows.map(r=>({...r,recordedAt:iso(r.recordedAt)}));
  const movements=(await tx.execute<z.infer<typeof movement>>(sql`SELECT operation_id AS "movementId",kind,amount_cents AS "amountCents",moved_at AS "movedAt"
    FROM food_register_movements WHERE ${scoped} ORDER BY operation_id LIMIT 501`)).rows.map(m=>({...m,movedAt:iso(m.movedAt)}));
  if([sales,postings,refunds,movements].some(rows=>rows.length>500))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const openedAt=iso(close.openedAt),closedAt=iso(close.closedAt),timely=(v:string)=>v>=openedAt&&v<=closedAt;
  const exactSales=sales.map(r=>{
    const q=quote.safeParse(r.quote),issuedAt=iso(r.issuedAt);
    if(!q.success||r.matches!==true||!timely(issuedAt)||q.data.totalCents!==r.total||q.data.subtotalCents-q.data.discountCents!==q.data.taxableCents||
      q.data.taxableCents+q.data.taxCents+q.data.tipCents!==r.total)throw fail('SHIFT_JOURNAL_UNVERIFIED');
    const paid=postings.filter(p=>p.orderId===r.orderId);
    // Preserve historic one-tender discounted seals, but require exact
    // immutable discount lineage before accepting multiple adjusted postings.
    if(q.data.discountCents>0&&paid.length>1&&!r.discountSplitAllowed)throw fail('SHIFT_JOURNAL_UNVERIFIED');
    let remainder=r.total,version=q.data.discountCents>0?2:1;
    for(const p of paid){remainder-=p.appliedCents;if(p.version!==version++||remainder!==p.remainingCents||p.receivedCents<p.appliedCents||p.appliedCents<=0||
      remainder>0&&(p.receivedCents!==p.appliedCents||p.receiptId!==null))throw fail('SHIFT_JOURNAL_UNVERIFIED');}
    if(remainder!==0||paid.at(-1)?.receiptId!==r.receiptId||paid.at(-1)?.postedAt!==issuedAt||paid.filter(p=>p.receiptId!==null).length!==1)throw fail('SHIFT_JOURNAL_UNVERIFIED');
    const refunded=refunds.filter(f=>f.receiptId===r.receiptId);
    if(refunded.some(f=>f.recordedAt<issuedAt||f.amountCents<1)||refunded.reduce((n,f)=>n+f.amountCents,0)>r.total)throw fail('SHIFT_JOURNAL_UNVERIFIED');
    return {receiptId:r.receiptId,orderId:r.orderId,issuedAt,...q.data};
  });
  if(postings.some(p=>!timely(p.postedAt)||!exactSales.some(r=>r.orderId===p.orderId))||refunds.some(f=>!timely(f.recordedAt)||!exactSales.some(r=>r.receiptId===f.receiptId))||
    movements.some(m=>!timely(m.movedAt)||m.amountCents<1))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const appliedCashCents=postings.reduce((n,p)=>n+p.appliedCents,0),receivedCents=postings.reduce((n,p)=>n+p.receivedCents,0),refundedCashCents=refunds.reduce((n,r)=>n+r.amountCents,0),
    movementNetCents=movements.reduce((n,m)=>n+(m.kind==='pay-in'?m.amountCents:-m.amountCents),0),expectedCents=close.openingFloatCents+appliedCashCents+movementNetCents-refundedCashCents,
    varianceCents=close.countedCents-expectedCents;
  if([['appliedCashCents',appliedCashCents],['refundedCashCents',refundedCashCents],['movementNetCents',movementNetCents],['expectedCents',expectedCents],['varianceCents',varianceCents]].some(([k,v])=>String(v)!==close[k as keyof typeof close]))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const refundCategories=process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED==='1'?await exactStopRefundCategories(tx,s.tenant,[s.drawer],refundedCashCents):null;
  const amounts=exactSales.reduce((n,r)=>({subtotalCents:n.subtotalCents+r.subtotalCents,discountCents:n.discountCents+r.discountCents,taxableCents:n.taxableCents+r.taxableCents,
    taxCents:n.taxCents+r.taxCents,tipCents:n.tipCents+r.tipCents}),{subtotalCents:0,discountCents:0,taxableCents:0,taxCents:0,tipCents:0});
  const value=snapshot.safeParse({stationId:s.station,drawerId:s.drawer,openedAt,closedAt,openingFloatCents:close.openingFloatCents,countedCents:close.countedCents,
    appliedCashCents,movementNetCents,refundedCashCents,expectedCents,varianceCents,...amounts,receivedCents,changeCents:receivedCents-appliedCashCents,
    sales:exactSales,postings,refunds,movements,refundCategories,externalCardFeesCents:null,externalCardTenderCents:null,pendingNativeOrders:0});
  if(!value.success)throw fail('SHIFT_JOURNAL_UNVERIFIED');return value.data;
}
const history=async(tx:Tx,s:Scope,after?:string)=>{
  if(after&&!(await tx.execute(sql`SELECT id FROM module_workflow_items WHERE ${currentScope(s)} AND id=${after}`)).rows.length)throw fail('SHIFT_JOURNAL_NOT_FOUND');
  const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${currentScope(s)} AND
    (${after??null}::varchar IS NULL OR (created_at,id)<(SELECT created_at,id FROM module_workflow_items WHERE ${currentScope(s)} AND id=${after??null}))
    ORDER BY created_at DESC,id DESC LIMIT 11`)).rows.map(saved);
  return {reviews:rows.slice(0,10),nextCursor:rows.length>10?rows[9].id:null};
};
export async function readShiftJournal(s:Scope,after?:string){return db.transaction(async tx=>{
  const close=await authorization(tx,s,false),value=await source(tx,s,close),page=await history(tx,s,after);
  return {snapshot:value,basis:hash(value),canReview:!!close.cashierId&&close.cashierId!==s.actor,...page};
});}
export async function recordShiftJournal(s:Scope,commandId:string,input:Input){return db.transaction(async tx=>{
  const close=await authorization(tx,s,true);
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${privateScope(s)} AND id=${commandId}`)).rows[0];
  if(prior){const p=saved(prior);if(p.stationId!==s.station||p.drawerId!==s.drawer||p.actorId!==s.actor||p.basis!==input.basis||p.previousId!==input.previousId||p.status!==input.status||p.note!==input.note)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:false,value:p};}
  const value=await source(tx,s,close),{reviews}=await history(tx,s);
  if(hash(value)!==input.basis||(reviews[0]?.id??null)!==input.previousId)throw fail('SHIFT_JOURNAL_CHANGED');
  if(reviews[0]?.basis===input.basis&&reviews[0].status===input.status&&reviews[0].note===input.note)throw fail('SHIFT_JOURNAL_CONFLICT');
  const data={stationId:s.station,drawerId:s.drawer,basis:input.basis,previousId:input.previousId,status:input.status,note:input.note,actorId:s.actor,reviewedAt:new Date().toISOString(),snapshot:value};
  const inserted=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private sealed shift journal','reviewed',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
  if(!inserted)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:true,value:saved(inserted)};
});}

const handoffKind='private_food_closed_drawer_handoff_v1';
const handoffSnapshot=snapshot.pick({stationId:true,drawerId:true,openedAt:true,closedAt:true,openingFloatCents:true,appliedCashCents:true,
  movementNetCents:true,refundedCashCents:true,expectedCents:true,countedCents:true,varianceCents:true}).strip();
const reference=z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/);
const handoffNote=z.string().trim().max(240).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127||c==='@'));
export const shiftHandoffInput=z.object({basis:digest,receivedCents:cents,reference,note:handoffNote,witnessed:z.literal(true)}).strict();
type HandoffInput=z.infer<typeof shiftHandoffInput>;
const evidence=handoffSnapshot.extend({cashierId:id});
const evidenceHash=(v:z.infer<typeof evidence>)=>createHash('sha256').update(JSON.stringify(evidence.parse(v))).digest('hex');
const handoffRecord=z.object({stationId:id,drawerId:id,cashierId:id,actorId:id,basis:digest,receivedCents:cents,reference,note:handoffNote,
  receivedAt:at,evidence,differenceCents:signed,status:z.enum(['matches-counted-close','handoff-difference-recorded'])}).strict();
function readHandoffRecord(row:Row){
  const d=handoffRecord.safeParse(row.data);
  if(!d.success||row.version!==1||row.status!=='received'||row.actorId!==d.data.actorId||d.data.actorId===d.data.cashierId||
    d.data.cashierId!==d.data.evidence.cashierId||d.data.stationId!==d.data.evidence.stationId||d.data.drawerId!==d.data.evidence.drawerId||
    d.data.receivedAt<d.data.evidence.closedAt||evidenceHash(d.data.evidence)!==d.data.basis||
    d.data.differenceCents!==d.data.receivedCents-d.data.evidence.countedCents||
    d.data.status!==(d.data.differenceCents===0?'matches-counted-close':'handoff-difference-recorded'))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return {id:row.id,...d.data};
}
const handoffScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${handoffKind} AND deleted_at IS NULL`;
async function currentHandoff(tx:Tx,s:Scope){
  const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${handoffScope(s)}
    AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer} LIMIT 2`)).rows;
  if(rows.length>1)throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return rows.length?readHandoffRecord(rows[0]):null;
}
async function handoffEvidence(tx:Tx,s:Scope,close:Awaited<ReturnType<typeof authorization>>){
  if(!close.cashierId)throw fail('SHIFT_JOURNAL_UNVERIFIED');
  const native=await source(tx,s,close);
  return evidence.parse({...handoffSnapshot.parse(native),cashierId:close.cashierId});
}
/** Independent physical custody acknowledgment, never a drawer posting or bank deposit. */
export async function readShiftHandoff(s:Scope){return db.transaction(async tx=>{
  const close=await authorization(tx,s,false),v=await handoffEvidence(tx,s,close),saved=await currentHandoff(tx,s);
  if(saved&&saved.basis!==evidenceHash(v))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return {snapshot:v,basis:evidenceHash(v),canReceive:close.cashierId!==s.actor&&!saved,receipt:saved};
});}
async function receiveShiftHandoffInTx(tx:Tx,s:Scope,commandId:string,input:HandoffInput){
  const close=await authorization(tx,s,true);
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${handoffScope(s)} AND id=${commandId}`)).rows[0];
  if(prior){
    const saved=readHandoffRecord(prior);
    if(saved.actorId!==s.actor||saved.stationId!==s.station||saved.drawerId!==s.drawer||saved.basis!==input.basis||
      saved.receivedCents!==input.receivedCents||saved.reference!==input.reference||saved.note!==input.note)throw fail('SHIFT_JOURNAL_CONFLICT');
    return {created:false,value:saved};
  }
  if(await currentHandoff(tx,s))throw fail('SHIFT_JOURNAL_CONFLICT');
  const v=await handoffEvidence(tx,s,close);
  if(evidenceHash(v)!==input.basis)throw fail('SHIFT_JOURNAL_CHANGED');
  const differenceCents=input.receivedCents-v.countedCents;
  if(differenceCents!==0&&input.note.length<5)throw fail('SHIFT_JOURNAL_CHANGED');
  const data={stationId:s.station,drawerId:s.drawer,cashierId:v.cashierId,actorId:s.actor,basis:input.basis,receivedCents:input.receivedCents,
    differenceCents,reference:input.reference,note:input.note,receivedAt:new Date().toISOString(),evidence:v,
    status:differenceCents===0?'matches-counted-close':'handoff-difference-recorded'};
  const inserted=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${handoffKind},'Private closed drawer custody receipt','received',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
  if(!inserted)throw fail('SHIFT_JOURNAL_CONFLICT');
  return {created:true,value:readHandoffRecord(inserted)};
}
export async function receiveShiftHandoff(s:Scope,commandId:string,input:HandoffInput){return db.transaction(tx=>receiveShiftHandoffInTx(tx,s,commandId,input));}

const batchKind='private_food_drawer_custody_batch_v1';
const batchEntry=shiftHandoffInput.extend({drawerId:id});
export const shiftHandoffBatchInput=z.object({entries:z.array(batchEntry).min(2).max(8)
  .refine(rows=>new Set(rows.map(r=>r.drawerId)).size===rows.length&&new Set(rows.map(r=>r.reference)).size===rows.length)
  .transform(rows=>[...rows].sort((a,b)=>a.drawerId.localeCompare(b.drawerId)))}).strict();
type BatchInput=z.infer<typeof shiftHandoffBatchInput>;
type BatchScope=Omit<Scope,'drawer'>;
const batchDocument=z.object({stationId:id,actorId:id,input:shiftHandoffBatchInput,receipts:z.array(handoffRecord.extend({id})).min(2).max(8)}).strict();
const batchScope=(s:BatchScope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL`;
function childId(s:BatchScope,command:string,drawer:string){
  const h=createHash('sha256').update(JSON.stringify([batchKind,s.tenant,s.station,command,drawer])).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
/** All selected sealed drawer receipts are recorded together; no physical cash, till or bank posting occurs here. */
export async function receiveShiftHandoffBatch(s:BatchScope,command:string,input:BatchInput){return db.transaction(async tx=>{
  // All requests, including recovery, recheck independent manager authority in sorted native drawer lock order.
  for(const entry of input.entries)await authorization(tx,{...s,drawer:entry.drawerId},true);
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${batchScope(s)} AND id=${command}`)).rows[0];
  if(prior){
    const parsed=batchDocument.safeParse(prior.data);
    if(!parsed.success||parsed.data.actorId!==s.actor||prior.actorId!==s.actor||parsed.data.stationId!==s.station||prior.version!==1||prior.status!=='received'||
      JSON.stringify(parsed.data.input)!==JSON.stringify(input)||parsed.data.receipts.length!==input.entries.length)throw fail('SHIFT_JOURNAL_CONFLICT');
    for(const [i,entry] of input.entries.entries()){
      const {drawerId,...body}=entry;
      const original=await receiveShiftHandoffInTx(tx,{...s,drawer:drawerId},childId(s,command,drawerId),body);
      if(original.created||JSON.stringify(handoffRecord.extend({id}).parse(original.value))!==JSON.stringify(parsed.data.receipts[i]))throw fail('SHIFT_JOURNAL_CONFLICT');
    }
    return {created:false,value:{id:command,...parsed.data}};
  }
  const receipts=[];
  for(const entry of input.entries){
    const {drawerId,...body}=entry;
    const result=await receiveShiftHandoffInTx(tx,{...s,drawer:drawerId},childId(s,command,drawerId),body);
    if(!result.created)throw fail('SHIFT_JOURNAL_CONFLICT');
    receipts.push(result.value);
  }
  const data=batchDocument.parse({stationId:s.station,actorId:s.actor,input,receipts});
  const out=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${batchKind},'Private sealed drawer custody batch','received',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
  if(!out)throw fail('SHIFT_JOURNAL_CONFLICT');
  return {created:true,value:{id:command,...data}};
});}

const followupKind='private_food_drawer_custody_followup_v1';
export const shiftHandoffFollowupInput=z.object({handoffId:id,basis:digest,previousId:id.nullable(),
  outcome:z.enum(['investigation-open','explanation-documented']),reference,note:handoffNote.refine(v=>v.length>=5),reviewed:z.literal(true)}).strict();
type FollowupInput=z.infer<typeof shiftHandoffFollowupInput>;
const followupRecord=z.object({stationId:id,drawerId:id,actorId:id,handoffId:id,basis:digest,previousId:id.nullable(),
  outcome:shiftHandoffFollowupInput.shape.outcome,reference,note:shiftHandoffFollowupInput.shape.note,reviewedAt:at,
  countedCents:cents,receivedCents:cents,differenceCents:signed}).strict();
const followupScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${followupKind} AND deleted_at IS NULL`;
function readFollowup(row:Row){
  const d=followupRecord.safeParse(row.data);
  if(!d.success||row.version!==1||row.status!=='reviewed'||row.actorId!==d.data.actorId||
    d.data.differenceCents===0||d.data.differenceCents!==d.data.receivedCents-d.data.countedCents)throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return {id:row.id,...d.data};
}
async function currentFollowups(tx:Tx,s:Scope,handoff:NonNullable<Awaited<ReturnType<typeof currentHandoff>>>,after?:string){
  const scope=sql`${followupScope(s)} AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer} AND data->>'handoffId'=${handoff.id}`;
  if(after&&!(await tx.execute(sql`SELECT id FROM module_workflow_items WHERE ${scope} AND id=${after}`)).rows.length)throw fail('SHIFT_JOURNAL_NOT_FOUND');
  const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope} AND
    (${after??null}::varchar IS NULL OR (created_at,id)<(SELECT created_at,id FROM module_workflow_items WHERE ${scope} AND id=${after??null}))
    ORDER BY created_at DESC,id DESC LIMIT 11`)).rows.map(readFollowup);
  if(rows.some(r=>r.basis!==followupBasis(handoff)||r.countedCents!==handoff.evidence.countedCents||r.receivedCents!==handoff.receivedCents||
    r.differenceCents!==handoff.differenceCents||r.reviewedAt<handoff.receivedAt||r.actorId===handoff.cashierId))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  return {reviews:rows.slice(0,10),nextCursor:rows.length>10?rows[9].id:null};
}
function followupBasis(handoff:NonNullable<Awaited<ReturnType<typeof currentHandoff>>>){
  return createHash('sha256').update(JSON.stringify([handoff.id,handoff.basis,handoff.actorId,handoff.cashierId,handoff.receivedAt,
    handoff.receivedCents,handoff.differenceCents,handoff.reference,handoff.note])).digest('hex');
}
async function verifiedHandoff(tx:Tx,s:Scope,close:Awaited<ReturnType<typeof authorization>>){
  const h=await currentHandoff(tx,s),v=await handoffEvidence(tx,s,close);
  if(!h||h.differenceCents===0||h.basis!==evidenceHash(v))throw fail('SHIFT_JOURNAL_NOT_FOUND');
  return h;
}
/** Custody discrepancy investigation, never a new receipt, accounting correction or cash adjustment. */
export async function readShiftHandoffFollowups(s:Scope,after?:string){return db.transaction(async tx=>{
  const close=await authorization(tx,s,false),h=await verifiedHandoff(tx,s,close);
  return {handoffId:h.id,basis:followupBasis(h),canReview:s.actor!==h.cashierId,...await currentFollowups(tx,s,h,after)};
});}
export async function recordShiftHandoffFollowup(s:Scope,commandId:string,input:FollowupInput){return db.transaction(async tx=>{
  const close=await authorization(tx,s,true),h=await verifiedHandoff(tx,s,close);
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${followupScope(s)} AND id=${commandId}`)).rows[0];
  if(prior){const r=readFollowup(prior);if(r.actorId!==s.actor||r.stationId!==s.station||r.drawerId!==s.drawer||
    r.handoffId!==input.handoffId||r.basis!==input.basis||r.previousId!==input.previousId||r.outcome!==input.outcome||
    r.reference!==input.reference||r.note!==input.note)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:false,value:r};}
  const basis=followupBasis(h),{reviews}=await currentFollowups(tx,s,h);
  if(input.handoffId!==h.id||input.basis!==basis||input.previousId!==(reviews[0]?.id??null))throw fail('SHIFT_JOURNAL_CHANGED');
  if(reviews[0]?.outcome===input.outcome&&reviews[0].reference===input.reference&&reviews[0].note===input.note)throw fail('SHIFT_JOURNAL_CONFLICT');
  const data={stationId:s.station,drawerId:s.drawer,actorId:s.actor,handoffId:h.id,basis,previousId:input.previousId,
    outcome:input.outcome,reference:input.reference,note:input.note,reviewedAt:new Date().toISOString(),
    countedCents:h.evidence.countedCents,receivedCents:h.receivedCents,differenceCents:h.differenceCents};
  const inserted=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${followupKind},'Private drawer custody discrepancy follow-up','reviewed',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
  if(!inserted)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:true,value:readFollowup(inserted)};
});}

// Internal custody preparation only: a sealed drawer's remaining cash and its
// preceding independently received safe drops are distinct source receipts.
// Never claim a bank deposit, reconcile a bank account, or change the ledger.
const manifestKind='private_food_cash_custody_manifest_v1';
const dropEvidence=z.object({movementId:id,commandId:id,reference,amountCents:cents.min(1),acceptedAt:at,movedAt:at}).strict();
const manifestSnapshot=z.object({stationId:id,drawerId:id,closedAt:at,countedCents:cents,closeVarianceCents:signed,
  remainingDrawer:z.object({id,reference,receivedCents:cents,receivedAt:at}).strict(),drops:z.array(dropEvidence).max(500),preparedCents:total}).strict();
type ManifestSnapshot=z.infer<typeof manifestSnapshot>;
const manifestHash=(v:ManifestSnapshot)=>createHash('sha256').update(JSON.stringify(manifestSnapshot.parse(v))).digest('hex');
export const cashCustodyManifestInput=z.object({expectedActorId:id,basis:digest,reference,note:handoffNote,reviewed:z.literal(true)}).strict();
type ManifestInput=z.infer<typeof cashCustodyManifestInput>;
const manifestRecord=z.object({stationId:id,drawerId:id,actorId:id,basis:digest,reference,note:handoffNote,recordedAt:at,snapshot:manifestSnapshot}).strict();
const manifestScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${manifestKind} AND deleted_at IS NULL`;
function readManifestRecord(row:Row){const p=manifestRecord.safeParse(row.data);if(!p.success||row.status!=='prepared'||row.version!==1||row.actorId!==p.data.actorId||p.data.stationId!==p.data.snapshot.stationId||p.data.drawerId!==p.data.snapshot.drawerId||p.data.basis!==manifestHash(p.data.snapshot))throw fail('SHIFT_JOURNAL_UNVERIFIED');
 const v=p.data.snapshot;
 if(v.remainingDrawer.receivedCents!==v.countedCents||v.remainingDrawer.receivedAt<v.closedAt||v.remainingDrawer.receivedAt>p.data.recordedAt||v.drops.some(d=>d.movedAt>v.closedAt||d.acceptedAt<v.closedAt||d.acceptedAt>p.data.recordedAt)||new Set(v.drops.map(d=>d.movementId)).size!==v.drops.length||new Set([v.remainingDrawer.id,...v.drops.map(d=>d.commandId)]).size!==1+v.drops.length||new Set([v.remainingDrawer.reference,...v.drops.map(d=>d.reference)]).size!==1+v.drops.length||v.preparedCents!==v.remainingDrawer.receivedCents+v.drops.reduce((n,d)=>n+d.amountCents,0))throw fail('SHIFT_JOURNAL_UNVERIFIED');
 return {id:row.id,...p.data};}
async function currentManifest(tx:Tx,s:Scope){const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${manifestScope(s)} AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer} LIMIT 2`)).rows;if(rows.length>1)throw fail('SHIFT_JOURNAL_UNVERIFIED');return rows[0]?readManifestRecord(rows[0]):null;}
async function manifestSource(tx:Tx,s:Scope,close:Awaited<ReturnType<typeof authorization>>){
 const native=await source(tx,s,close),h=await currentHandoff(tx,s),dropMoves=native.movements.filter(m=>m.kind==='drop');
 if(!h)return {state:'awaiting-drawer-custody' as const,snapshot:null,waitingDrops:null};
 if(!close.cashierId||h.basis!==evidenceHash(evidence.parse({...handoffSnapshot.parse(native),cashierId:close.cashierId})))throw fail('SHIFT_JOURNAL_UNVERIFIED');
 if(h.differenceCents!==0)return {state:'custody-difference' as const,snapshot:null,waitingDrops:null};
 const rows=(await tx.execute<{movementId:string;commandId:string|null;reference:string|null;amountCents:number;movedAt:Date|string;acceptedAt:Date|string|null;validMove:boolean;validReceipt:boolean}>(sql`
  SELECT m.operation_id AS "movementId",r.command_id AS "commandId",r.source_ref AS reference,m.amount_cents AS "amountCents",m.moved_at AS "movedAt",r.accepted_at AS "acceptedAt",
    (m.kind='drop' AND m.actor_id IS NOT NULL AND m.moved_at<=c.closed_at) AS "validMove",
    coalesce(r.amount_cents=m.amount_cents AND r.moved_at=m.moved_at AND r.sealed_at=c.closed_at AND r.accepted_at>=c.closed_at AND r.accepted_by<>m.actor_id AND r.accepted_by<>c.cashier_id,false) AS "validReceipt"
  FROM food_register_movements m JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
  LEFT JOIN food_safe_drop_receipts r ON r.tenant_id=m.tenant_id AND r.drawer_id=m.drawer_id AND r.movement_id=m.operation_id
  WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND (m.kind='drop' OR r.movement_id IS NOT NULL) ORDER BY m.operation_id LIMIT 501`)).rows;
 if(rows.length!==dropMoves.length||new Set(rows.map(r=>r.movementId)).size!==rows.length||rows.some(r=>!r.validMove||!dropMoves.some(m=>m.movementId===r.movementId&&m.amountCents===r.amountCents&&m.movedAt===iso(r.movedAt))||r.commandId!==null&&!r.validReceipt))throw fail('SHIFT_JOURNAL_UNVERIFIED');
 const waitingDrops=rows.filter(r=>r.commandId===null).length;if(waitingDrops)return {state:'awaiting-safe-drops' as const,snapshot:null,waitingDrops};
 const drops=rows.map(r=>dropEvidence.parse({movementId:r.movementId,commandId:r.commandId,reference:r.reference,amountCents:r.amountCents,movedAt:iso(r.movedAt),acceptedAt:iso(r.acceptedAt!)}));
 if(new Set([h.reference,...drops.map(d=>d.reference)]).size!==1+drops.length||new Set([h.id,...drops.map(d=>d.commandId)]).size!==1+drops.length)return {state:'duplicate-reference' as const,snapshot:null,waitingDrops:0};
 const value=manifestSnapshot.parse({stationId:s.station,drawerId:s.drawer,closedAt:native.closedAt,countedCents:native.countedCents,closeVarianceCents:native.varianceCents,
  remainingDrawer:{id:h.id,reference:h.reference,receivedCents:h.receivedCents,receivedAt:h.receivedAt},drops,preparedCents:h.receivedCents+drops.reduce((n,d)=>n+d.amountCents,0)});
 return {state:'ready' as const,snapshot:value,waitingDrops:0};
}
export async function readCashCustodyManifest(s:Scope){return db.transaction(async tx=>{
 const close=await authorization(tx,s,false),basis=await manifestSource(tx,s,close),receipt=await currentManifest(tx,s);
 if(receipt&&(!basis.snapshot||manifestHash(basis.snapshot)!==receipt.basis))throw fail('SHIFT_JOURNAL_UNVERIFIED');
 return {...basis,stationId:s.station,drawerId:s.drawer,actorId:s.actor,basis:basis.snapshot?manifestHash(basis.snapshot):null,canPrepare:!!basis.snapshot&&!receipt&&close.cashierId!==s.actor,receipt};
},{isolationLevel:'repeatable read'});}
export async function recordCashCustodyManifest(s:Scope,commandId:string,input:ManifestInput){return db.transaction(async tx=>{
 if(input.expectedActorId!==s.actor)throw fail('SHIFT_JOURNAL_NOT_FOUND');const close=await authorization(tx,s,true);
 const previous=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${manifestScope(s)} AND id=${commandId}`)).rows[0];
 if(previous){const v=readManifestRecord(previous);if(v.actorId!==s.actor||v.stationId!==s.station||v.drawerId!==s.drawer||v.basis!==input.basis||v.reference!==input.reference||v.note!==input.note)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:false,value:v};}
 if(await currentManifest(tx,s))throw fail('SHIFT_JOURNAL_CONFLICT');const v=await manifestSource(tx,s,close);if(!v.snapshot||manifestHash(v.snapshot)!==input.basis)throw fail('SHIFT_JOURNAL_CHANGED');
 if([v.snapshot.remainingDrawer.reference,...v.snapshot.drops.map(d=>d.reference)].includes(input.reference))throw fail('SHIFT_JOURNAL_CONFLICT');
 const data={stationId:s.station,drawerId:s.drawer,actorId:s.actor,basis:input.basis,reference:input.reference,note:input.note,recordedAt:new Date().toISOString(),snapshot:v.snapshot};
 const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${manifestKind},'Internal cash custody preparation manifest','prepared',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
 if(!row)throw fail('SHIFT_JOURNAL_CONFLICT');return {created:true,value:readManifestRecord(row)};
});}

// Independent observation of outside deposit receipts, against a verified
// immutable custody preparation. No bank call or money movement occurs here.
const depositKind='private_food_external_deposit_evidence_v1';
const depositDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{
 const date=new Date(v+'T00:00:00.000Z');return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===v;
});
export const cashDepositEvidenceInput=z.object({expectedActorId:id,manifestId:id,basis:digest,reference,
 amountCents:cents.min(1),observedUtcDate:depositDate,note:handoffNote.refine(v=>v.length>=5),reviewed:z.literal(true)}).strict();
type DepositInput=z.infer<typeof cashDepositEvidenceInput>;
const depositRecord=cashDepositEvidenceInput.omit({reviewed:true,expectedActorId:true}).extend({
 stationId:id,drawerId:id,actorId:id,sequence:z.number().int().min(1).max(100),
 preparedCents:total,remainingCents:total,recordedAt:at,verification:z.literal('manager-observed-external-receipt')
}).strict();
type DepositReceipt=z.infer<typeof depositRecord>&{id:string};
type SavedManifest=NonNullable<Awaited<ReturnType<typeof currentManifest>>>;
const depositScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${depositKind} AND deleted_at IS NULL`;
const depositBasis=(manifest:SavedManifest,prior:DepositReceipt[])=>createHash('sha256').update(JSON.stringify([
 manifest.id,manifest.basis,manifest.snapshot.preparedCents,...prior.map(p=>[p.id,p.reference,p.amountCents,p.remainingCents,p.sequence,p.actorId,p.observedUtcDate,p.note,p.recordedAt])
])).digest('hex');
function parseDeposit(row:Row):DepositReceipt{
 const parsed=depositRecord.safeParse(row.data);
 if(!parsed.success||row.version!==1||row.status!=='observed'||row.actorId!==parsed.data.actorId)throw fail('SHIFT_JOURNAL_UNVERIFIED');
 return {id:row.id,...parsed.data};
}
const earliestDeposit=(manifest:SavedManifest)=>[manifest.snapshot.remainingDrawer.receivedAt,...manifest.snapshot.drops.map(d=>d.acceptedAt)]
 .reduce((a,b)=>a>b?a:b).slice(0,10);
async function verifiedDepositManifest(tx:Tx,s:Scope,close:Awaited<ReturnType<typeof authorization>>){
 const manifest=await currentManifest(tx,s);
 if(!manifest)throw fail('SHIFT_JOURNAL_NOT_FOUND');
 const current=await manifestSource(tx,s,close);
 if(!current.snapshot||manifestHash(current.snapshot)!==manifest.basis)throw fail('SHIFT_JOURNAL_UNVERIFIED');
 return manifest;
}
async function depositHistory(tx:Tx,s:Scope,manifest:SavedManifest,cashierId:string){
 const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${depositScope(s)}
   AND data->>'drawerId'=${s.drawer} ORDER BY (data->>'sequence')::int LIMIT 101`)).rows.map(parseDeposit);
 if(rows.length>100)throw fail('SHIFT_JOURNAL_UNVERIFIED');
 const prior:DepositReceipt[]=[],references=new Set([manifest.reference,manifest.snapshot.remainingDrawer.reference,...manifest.snapshot.drops.map(d=>d.reference)]);
 let remaining=manifest.snapshot.preparedCents;
 for(const row of rows){
  if(row.stationId!==s.station||row.drawerId!==s.drawer||row.manifestId!==manifest.id||row.actorId===cashierId||
    row.actorId===manifest.actorId||row.sequence!==prior.length+1||row.basis!==depositBasis(manifest,prior)||
    row.preparedCents!==manifest.snapshot.preparedCents||row.amountCents>remaining||row.remainingCents!==remaining-row.amountCents||
    row.recordedAt<manifest.recordedAt||row.observedUtcDate<earliestDeposit(manifest)||row.observedUtcDate>row.recordedAt.slice(0,10)||
    references.has(row.reference))throw fail('SHIFT_JOURNAL_UNVERIFIED');
  prior.push(row);references.add(row.reference);remaining=row.remainingCents;
 }
 return {prior,remaining,references};
}
export async function readCashDepositEvidence(s:Scope){return db.transaction(async tx=>{
 const close=await authorization(tx,s,false),manifest=await verifiedDepositManifest(tx,s,close);
 if(!close.cashierId)throw fail('SHIFT_JOURNAL_UNVERIFIED');
 const {prior,remaining}=await depositHistory(tx,s,manifest,close.cashierId);
 return {stationId:s.station,drawerId:s.drawer,manifestId:manifest.id,actorId:s.actor,basis:depositBasis(manifest,prior),
  preparedCents:manifest.snapshot.preparedCents,remainingCents:remaining,earliestUtcDate:earliestDeposit(manifest),
  canRecord:s.actor!==manifest.actorId&&s.actor!==close.cashierId&&remaining>0&&prior.length<100,reviews:prior};
},{isolationLevel:'repeatable read'});}
export async function recordCashDepositEvidence(s:Scope,commandId:string,input:DepositInput){return db.transaction(async tx=>{
 if(input.expectedActorId!==s.actor)throw fail('SHIFT_JOURNAL_NOT_FOUND');
 const close=await authorization(tx,s,true),manifest=await verifiedDepositManifest(tx,s,close);
 if(!close.cashierId)throw fail('SHIFT_JOURNAL_UNVERIFIED');
 if(s.actor===manifest.actorId)throw fail('SHIFT_JOURNAL_INDEPENDENT');
 const {prior,remaining,references}=await depositHistory(tx,s,manifest,close.cashierId);
 const replay=prior.find(r=>r.id===commandId);
 if(replay){if(replay.actorId!==s.actor||replay.manifestId!==input.manifestId||replay.basis!==input.basis||replay.reference!==input.reference||
   replay.amountCents!==input.amountCents||replay.observedUtcDate!==input.observedUtcDate||replay.note!==input.note)throw fail('SHIFT_JOURNAL_CONFLICT');
  return {created:false,value:replay};}
 if(input.manifestId!==manifest.id||input.basis!==depositBasis(manifest,prior)||input.amountCents>remaining||
   prior.length>=100||input.observedUtcDate<earliestDeposit(manifest)||input.observedUtcDate>new Date().toISOString().slice(0,10))throw fail('SHIFT_JOURNAL_CHANGED');
 if(references.has(input.reference))throw fail('SHIFT_JOURNAL_CONFLICT');
 // Serialize a tenant's external receipt references across different drawers.
 // This lock does not authorize the receipt or touch bank/payment tables.
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${depositKind+':'+s.tenant+':'+input.reference},0))`);
 if((await tx.execute(sql`SELECT id FROM module_workflow_items WHERE ${depositScope(s)}
   AND data->>'reference'=${input.reference} LIMIT 1`)).rows.length)throw fail('SHIFT_JOURNAL_CONFLICT');
 const data=depositRecord.parse({stationId:s.station,drawerId:s.drawer,actorId:s.actor,manifestId:manifest.id,basis:input.basis,
   reference:input.reference,amountCents:input.amountCents,observedUtcDate:input.observedUtcDate,note:input.note,
   sequence:prior.length+1,preparedCents:manifest.snapshot.preparedCents,remainingCents:remaining-input.amountCents,
   recordedAt:new Date().toISOString(),verification:'manager-observed-external-receipt'});
 const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${depositKind},'Private external deposit receipt observation','observed',${JSON.stringify(data)}::jsonb,1)
   ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
 if(!row)throw fail('SHIFT_JOURNAL_CONFLICT');
 return {created:true,value:parseDeposit(row)};
});}
