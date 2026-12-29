import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { registerMovementNet } from './food-register-movements.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { registerRefundTotal } from './food-register-refund-totals.js';

type Scope={tenant:string;drawer:string;actor:string;manager:boolean};
export const registerCashRefundInput=z.object({
  amountCents:z.number().int().min(1).max(999_999_999),
  reason:z.string().trim().min(1).max(240).refine(value=>![...value].some(ch=>ch.charCodeAt(0)<32||ch.charCodeAt(0)===127)),
}).strict();
type Input=z.infer<typeof registerCashRefundInput>;
type Refund=Input & { id:string;receiptId:string;recordedBy:string|null;recordedAt:string|Date };
type Refusal='REGISTER_REFUND_NOT_FOUND'|'REGISTER_REFUND_MANAGER_REQUIRED'|'REGISTER_REFUND_CONFLICT'|
  'REGISTER_REFUND_EXCEEDS_RECEIPT'|'REGISTER_REFUND_EXCEEDS_DRAWER_CASH'|'REGISTER_REFUND_REQUEST_PENDING'|
  'REGISTER_DRAWER_CLOSED'|'REGISTER_DRAWER_OFFLINE_PENDING';

export class RegisterRefundError extends Error {
  constructor(readonly code:Refusal){super(code);}
}
const columns=sql`r.operation_id AS id,r.receipt_id AS "receiptId",r.amount_cents AS "amountCents",r.reason,
  r.actor_id AS "recordedBy",r.recorded_at AS "recordedAt"`;
const serialize=(row:Refund)=>({
  id:row.id,receiptId:row.receiptId,amountCents:row.amountCents,reason:row.reason,
  recordedBy:row.recordedBy,recordedAt:new Date(row.recordedAt).toISOString(),
});

// Every refund is charged to the original open drawer. No after-close payout,
// cross-drawer adjustment, transfer, reprinting change, or provider operation.
export const refundRequestKind='private_food_cash_refund_request_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function recordRegisterCashRefundInTx(tx:Tx,s:Scope,receiptId:string,id:string,input:Input,requestId?:string) {
  if(!s.manager)throw new RegisterRefundError('REGISTER_REFUND_MANAGER_REQUIRED');
    // Serialize with close, cash postings, drawer movements and offline grants.
    // Locks and the current actor/role are checked before even reading a replay.
    const drawer=(await tx.execute<{floatCents:number;closed:boolean;role:string}>(sql`
      SELECT d.float_cents AS "floatCents",d.closed_at IS NOT NULL AS closed,m.role
      FROM food_register_drawers d
      JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
      JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL
        AND m.role IN ('owner','admin','member')
      FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!drawer)throw new RegisterRefundError('REGISTER_REFUND_NOT_FOUND');
    if(!['owner','admin'].includes(drawer.role)){
      const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a
        JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
        FOR SHARE OF a`);
      if(!grant.rows.length)throw new RegisterRefundError('REGISTER_REFUND_MANAGER_REQUIRED');
    }
    const existing=(await tx.execute<Refund>(sql`SELECT ${columns} FROM food_register_cash_refunds r
      WHERE r.tenant_id=${s.tenant} AND r.drawer_id=${s.drawer} AND r.operation_id=${id}::uuid`)).rows[0];
    if(existing){
      if(existing.receiptId!==receiptId||existing.recordedBy!==s.actor||existing.amountCents!==input.amountCents||existing.reason!==input.reason)
        throw new RegisterRefundError('REGISTER_REFUND_CONFLICT');
      return {created:false,value:serialize(existing)};
    }
    const pending=(await tx.execute<{id:string}>(sql`SELECT id FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
      AND item_type=${refundRequestKind} AND deleted_at IS NULL AND status='pending' AND data->>'drawerId'=${s.drawer} AND data->>'receiptId'=${receiptId} LIMIT 2`)).rows;
    if(requestId?pending.length!==1||pending[0].id!==requestId:pending.length>0)throw new RegisterRefundError('REGISTER_REFUND_REQUEST_PENDING');
    if(drawer.closed)throw new RegisterRefundError('REGISTER_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterRefundError('REGISTER_DRAWER_OFFLINE_PENDING');
    const receipt=(await tx.execute<{totalCents:number;paid:string;refunded:string}>(sql`
      SELECT o.total_cents AS "totalCents",
        (SELECT sum(paid.applied_cents)::bigint FROM food_register_cash_postings paid
          WHERE paid.tenant_id=p.tenant_id AND paid.drawer_id=p.drawer_id AND paid.order_id=p.order_id) AS paid,
        (SELECT coalesce(sum(prior.amount_cents),0)::bigint FROM food_register_cash_refunds prior
          WHERE prior.tenant_id=p.tenant_id AND prior.drawer_id=p.drawer_id AND prior.receipt_id=p.receipt_id) AS refunded
      FROM food_register_cash_postings p
      JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
      WHERE p.tenant_id=${s.tenant} AND p.drawer_id=${s.drawer} AND p.receipt_id=${receiptId}
        AND o.menu_id IS NOT NULL AND o.remaining_cents=0 AND o.voided_at IS NULL`)).rows[0];
    if(!receipt)throw new RegisterRefundError('REGISTER_REFUND_NOT_FOUND');
    const paid=BigInt(receipt.paid), amount=BigInt(input.amountCents), prior=BigInt(receipt.refunded);
    if(paid!==BigInt(receipt.totalCents))throw new Error('Cash receipt failed refund accounting invariants');
    if(prior+amount>paid)throw new RegisterRefundError('REGISTER_REFUND_EXCEEDS_RECEIPT');
    const balance=(await tx.execute<{cash:string}>(sql`
      SELECT ${drawer.floatCents}::integer +
        (SELECT coalesce(sum(applied_cents),0)::bigint FROM food_register_cash_postings
          WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) +
        ${registerMovementNet(s.tenant,s.drawer)} - ${registerRefundTotal(s.tenant,s.drawer)} AS cash`)).rows[0];
    if(!balance||amount>BigInt(balance.cash))throw new RegisterRefundError('REGISTER_REFUND_EXCEEDS_DRAWER_CASH');
    const saved=(await tx.execute<Refund>(sql`INSERT INTO food_register_cash_refunds AS r
      (tenant_id,drawer_id,receipt_id,operation_id,actor_id,amount_cents,reason)
      VALUES (${s.tenant},${s.drawer},${receiptId},${id}::uuid,${s.actor},${input.amountCents},${input.reason})
      RETURNING ${columns}`)).rows[0];
    if(!saved)throw new Error('Register cash refund did not commit');
    return {created:true,value:serialize(saved)};
}
export async function recordRegisterCashRefund(s:Scope,receiptId:string,id:string,input:Input){
  return db.transaction(tx=>recordRegisterCashRefundInTx(tx,s,receiptId,id,input));
}

// Read-only recovery of the manager's own exact returned-cash receipt, including after closing the drawer.
export async function readOwnRegisterCashRefund(s:Scope,receiptId:string,id:string){
  if(!s.manager)throw new RegisterRefundError('REGISTER_REFUND_MANAGER_REQUIRED');
  const result=await db.execute<Refund>(sql`SELECT ${columns} FROM food_register_cash_refunds r
    JOIN food_register_drawers d ON d.tenant_id=r.tenant_id AND d.id=r.drawer_id AND d.station_id IS NOT NULL
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE r.tenant_id=${s.tenant} AND r.drawer_id=${s.drawer} AND r.receipt_id=${receiptId} AND r.operation_id=${id}::uuid AND r.actor_id=${s.actor}
      AND (m.role IN ('owner','admin') OR (m.role='member' AND EXISTS(SELECT 1 FROM tenant_user_module_access a
      JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      WHERE a.tenant_id=d.tenant_id AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin'))))`);
  if(result.rows.length!==1)throw new RegisterRefundError('REGISTER_REFUND_NOT_FOUND');return serialize(result.rows[0]);
}

export async function listRegisterCashRefunds(s:Scope,receiptId:string,after?:string) {
  const cursor=after??null;
  const result=await db.execute<(Refund | { id:null }) & {totalRefunded:string;totalCents:number;open:boolean;cursorOk:boolean}>(sql`
    WITH receipt AS (
      SELECT d.tenant_id,d.id AS drawer_id,p.receipt_id,o.total_cents,
        d.closed_at IS NULL AND NOT EXISTS(
          SELECT 1 FROM food_register_offline_grants f
          WHERE f.tenant_id=d.tenant_id AND f.drawer_id=d.id AND f.reconciled_at IS NULL
        ) AS open
      FROM food_register_drawers d
      JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
      JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL
        AND (${s.manager} OR d.cashier_id=${s.actor}) AND p.receipt_id=${receiptId}
        AND o.menu_id IS NOT NULL AND o.remaining_cents=0 AND o.voided_at IS NULL
    ), related AS (
      SELECT r.* FROM receipt p JOIN food_register_cash_refunds r
        ON r.tenant_id=p.tenant_id AND r.drawer_id=p.drawer_id AND r.receipt_id=p.receipt_id
    ), anchor AS (
      SELECT recorded_at,operation_id FROM related WHERE operation_id=${cursor}::uuid
    ), tally AS (SELECT coalesce(sum(amount_cents),0)::bigint AS total FROM related)
    SELECT page.*,p.total_cents AS "totalCents",p.open,t.total AS "totalRefunded",
      (${cursor}::uuid IS NULL OR EXISTS(SELECT 1 FROM anchor)) AS "cursorOk"
    FROM receipt p CROSS JOIN tally t LEFT JOIN LATERAL (
      SELECT ${columns} FROM related r WHERE ${cursor}::uuid IS NULL
        OR (r.recorded_at,r.operation_id)<(SELECT recorded_at,operation_id FROM anchor)
      ORDER BY r.recorded_at DESC,r.operation_id DESC LIMIT 26
    ) page ON true ORDER BY page."recordedAt" DESC,page.id DESC`);
  const row=result.rows[0];
  if(!row?.cursorOk)throw new RegisterRefundError('REGISTER_REFUND_NOT_FOUND');
  const refunds=result.rows.filter((item):item is Refund & typeof row=>item.id!==null).slice(0,25).map(serialize);
  const totalRefundedCents=Number(row.totalRefunded), remainingRefundableCents=row.totalCents-totalRefundedCents;
  return {refunds,totalRefundedCents,remainingRefundableCents,
    canRecord:s.manager&&row.open&&remainingRefundableCents>0,
    nextCursor:result.rows.length>25?refunds.at(-1)?.id??null:null};
}
