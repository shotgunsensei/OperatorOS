import {createHash} from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { registerMovementNet } from './food-register-movements.js';
import { registerRefundTotal } from './food-register-refund-totals.js';
import {refundRequestKind} from './food-register-refunds.js';
import {registerPickupAdmissionEligible} from './food-register-pickup.js';

type Scope = { tenant: string; actor: string; drawer: string; pickupPilotTenantId?:string|null };
type Closure = {
  drawerId: string; cashierId: string | null; closedAt: string | Date; openingFloatCents: number;
  appliedCashCents: string | number; movementNetCents: string | number; refundedCashCents: string | number; expectedCents: string | number; countedCents: number; varianceCents: string | number;
};
type Refusal = 'REGISTER_DRAWER_OFFLINE_PENDING' | 'REGISTER_DRAWER_NOT_FOUND' | 'REGISTER_DRAWER_ORDERS_PENDING' |
  'REGISTER_DRAWER_CLOSE_CONFLICT' | 'REGISTER_DRAWER_CLOSE_NOT_FOUND' | 'REGISTER_DRAWER_CLOSE_REVIEW_CHANGED' | 'REGISTER_DRAWER_PICKUPS_PENDING' | 'REGISTER_DRAWER_REFUND_REQUESTS_PENDING';

export class RegisterCloseError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}
const columns = sql`c.drawer_id AS "drawerId",c.cashier_id AS "cashierId",c.closed_at AS "closedAt",
  c.opening_float_cents AS "openingFloatCents",c.applied_cash_cents AS "appliedCashCents",
  c.movement_net_cents AS "movementNetCents",c.refunded_cash_cents AS "refundedCashCents",
  c.expected_cents+c.movement_net_cents-c.refunded_cash_cents AS "expectedCents",
  c.counted_cents AS "countedCents",
  c.variance_cents-c.movement_net_cents+c.refunded_cash_cents AS "varianceCents"`;
const serialize = (c: Closure) => ({
  ...c, closedAt: new Date(c.closedAt).toISOString(), appliedCashCents: Number(c.appliedCashCents),
  movementNetCents: Number(c.movementNetCents), refundedCashCents: Number(c.refundedCashCents), expectedCents: Number(c.expectedCents), varianceCents: Number(c.varianceCents),
});

type Tx=Pick<typeof db,'execute'>;
/** Drawer lock is held by callers. Admission and collection use its share lock. */
async function unresolvedPaidPickupCodes(tx:Tx,s:Scope){
  // Do not strand a drawer if this tenant's staff pickup desk is disabled.
  if(s.pickupPilotTenantId!==s.tenant)return [];
  const result=await tx.execute<{code:string}>(sql`SELECT e.code FROM food_register_pickup_display e JOIN food_register_cash_postings p ON p.tenant_id=e.tenant_id AND p.drawer_id=e.drawer_id AND p.receipt_id=e.receipt_id JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id AND o.station_id=e.station_id WHERE e.tenant_id=${s.tenant} AND e.drawer_id=${s.drawer} AND e.terminal_action IS NULL AND e.admitted_at>statement_timestamp()-interval '4 hours' AND p.posted_at>statement_timestamp()-interval '4 hours' AND o.remaining_cents=0 AND o.voided_at IS NULL AND o.create_request->>'channel'='pickup' AND NOT EXISTS(SELECT 1 FROM food_register_cash_refunds f WHERE f.tenant_id=e.tenant_id AND f.drawer_id=e.drawer_id AND f.receipt_id=e.receipt_id) ORDER BY e.admitted_at,e.code`);
  return result.rows.map(r=>r.code);
}
// Unadmitted paid pickups may already have been fulfilled manually. Do not
// require a new anonymous code or fabricate collection as a condition of closing.
// Surface exact currently eligible missing-code references as a separate advisory.
async function unadmittedPaidPickupReferences(tx:Tx,s:Scope){
 if(s.pickupPilotTenantId!==s.tenant)return [];
 const result=await tx.execute<{receiptId:string}>(sql`SELECT p.receipt_id AS "receiptId"
  FROM food_register_drawers d JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
  JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id AND o.station_id=d.station_id
  WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND ${registerPickupAdmissionEligible}
  AND NOT EXISTS(SELECT 1 FROM food_register_pickup_display e WHERE e.tenant_id=d.tenant_id AND e.station_id=d.station_id AND e.receipt_id=p.receipt_id)
  ORDER BY p.receipt_id`);
 return result.rows.map(r=>r.receiptId);
}
// Request and decision use the same drawer-first lock. A pending request
// cannot be silently stranded by sealing the only eligible cash drawer.
async function refundRequestBasis(tx:Tx,s:Scope){
  const row=(await tx.execute<{count:number;pending:number;versions:string}>(sql`SELECT count(*)::int AS count,count(*) FILTER(WHERE status='pending')::int AS pending,coalesce(sum(version),0)::text AS versions FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${refundRequestKind} AND deleted_at IS NULL AND data->>'drawerId'=${s.drawer}`)).rows[0];
  if(!row)throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_REVIEW_CHANGED');
  return row;
}
async function blindCloseBasis(tx:Tx,s:Scope){
  // Every cash-affecting journal is append-only and shares the exact drawer lock.
  // Counts and order revision totals change monotonically; no expected cash is exposed.
  const evidence=(await tx.execute<{orders:string;versions:string;held:number;postings:string;movements:string;refunds:string}>(sql`
    SELECT (SELECT count(*)::text FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) AS orders,
      (SELECT coalesce(sum(version),0)::text FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) AS versions,
      (SELECT count(*)::int FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND remaining_cents>0 AND voided_at IS NULL) AS held,
      (SELECT count(*)::text FROM food_register_cash_postings WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) AS postings,
      (SELECT count(*)::text FROM food_register_movements WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) AS movements,
      (SELECT count(*)::text FROM food_register_cash_refunds WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) AS refunds
    `)).rows[0];
  if(!evidence)throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_REVIEW_CHANGED');
  const offline=await drawerHasOfflineHold(tx,s.tenant,s.drawer),pickupCodes=await unresolvedPaidPickupCodes(tx,s),unadmitted=await unadmittedPaidPickupReferences(tx,s),refundRequests=await refundRequestBasis(tx,s);
  const basis=createHash('sha256').update(JSON.stringify([s.tenant,s.actor,s.drawer,evidence.orders,evidence.versions,evidence.held,evidence.postings,evidence.movements,evidence.refunds,offline,...(pickupCodes.length?[pickupCodes]:[]),...(unadmitted.length?[['unadmitted-pickups',unadmitted]]:[]),...(refundRequests.count?[[refundRequests.count,refundRequests.pending,refundRequests.versions]]:[])])).digest('hex');
  return {drawerId:s.drawer,basis,heldTickets:evidence.held,offlinePending:offline,ready:evidence.held===0&&!offline&&pickupCodes.length===0&&refundRequests.pending===0,...(pickupCodes.length?{pendingPickupCodes:pickupCodes}:{}),...(unadmitted.length?{unadmittedPickupCount:unadmitted.length}:{}),...(refundRequests.pending?{pendingRefundRequests:refundRequests.pending}:{})};
}
export async function reviewBlindDrawerClose(s:Scope){
  return db.transaction(async tx=>{
    const row=(await tx.execute(sql`SELECT d.id FROM food_register_drawers d
      JOIN tenant_users u ON u.tenant_id=d.tenant_id AND u.user_id=d.cashier_id
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL
        AND d.closed_at IS NULL AND u.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF u`)).rows[0];
    if(!row)throw new RegisterCloseError('REGISTER_DRAWER_NOT_FOUND');
    return blindCloseBasis(tx,s);
  });
}
export async function closeRegisterDrawer(s: Scope, countedCents: number, reviewBasis?:string) {
  return db.transaction(async tx => {
    // Same drawer-first locking as order creation and cash posting.
    const locked = await tx.execute<{ floatCents: number; isClosed: boolean }>(sql`
      SELECT d.float_cents AS "floatCents",d.closed_at IS NOT NULL AS "isClosed"
      FROM food_register_drawers d JOIN tenant_users u ON u.tenant_id=d.tenant_id AND u.user_id=d.cashier_id
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL
        AND u.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF u`);
    const drawer = locked.rows[0];
    if (!drawer) throw new RegisterCloseError('REGISTER_DRAWER_NOT_FOUND');
    const prior = await tx.execute<Closure>(sql`SELECT ${columns} FROM food_register_closes c
      WHERE c.tenant_id=${s.tenant} AND c.drawer_id=${s.drawer}`);
    const saved = prior.rows[0];
    if (saved) {
      if (saved.countedCents !== countedCents) throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_CONFLICT');
      return { created: false, value: serialize(saved) };
    }
    if (drawer.isClosed) throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_CONFLICT');
    if((await unresolvedPaidPickupCodes(tx,s)).length)throw new RegisterCloseError('REGISTER_DRAWER_PICKUPS_PENDING');
    if((await refundRequestBasis(tx,s)).pending)throw new RegisterCloseError('REGISTER_DRAWER_REFUND_REQUESTS_PENDING');
    if(reviewBasis!==undefined){
      const review=await blindCloseBasis(tx,s);
      if(!review.ready||review.basis!==reviewBasis)throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_REVIEW_CHANGED');
    }
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterCloseError('REGISTER_DRAWER_OFFLINE_PENDING');
    const pending = await tx.execute(sql`SELECT 1 FROM food_register_orders
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND remaining_cents>0 AND voided_at IS NULL LIMIT 1`);
    if (pending.rows.length) throw new RegisterCloseError('REGISTER_DRAWER_ORDERS_PENDING');
    const recorded = await tx.execute<Closure>(sql`WITH tally AS (
      SELECT coalesce(sum(applied_cents),0)::bigint AS cash FROM food_register_cash_postings
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}
    ) INSERT INTO food_register_closes AS c (tenant_id,drawer_id,cashier_id,opening_float_cents,
      applied_cash_cents,expected_cents,counted_cents,variance_cents,movement_net_cents,refunded_cash_cents)
      SELECT ${s.tenant},${s.drawer},${s.actor},${drawer.floatCents}::integer,cash,${drawer.floatCents}::integer+cash,
        ${countedCents}::integer,${countedCents}::integer-(${drawer.floatCents}::integer+cash),
        ${registerMovementNet(s.tenant,s.drawer)}, ${registerRefundTotal(s.tenant,s.drawer)}
      FROM tally RETURNING ${columns}`);
    const updated = await tx.execute(sql`UPDATE food_register_drawers d SET closed_at=c.closed_at
      FROM food_register_closes c WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.closed_at IS NULL
        AND c.tenant_id=d.tenant_id AND c.drawer_id=d.id RETURNING d.id`);
    if (!recorded.rows[0] || updated.rows.length !== 1) throw new Error('Register drawer close did not commit');
    return { created: true, value: serialize(recorded.rows[0]) };
  });
}

export async function readRegisterDrawerClose(s: Scope & { manager: boolean }) {
  const result = await db.execute<Closure>(sql`SELECT ${columns}
    FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL AND d.closed_at IS NOT NULL
      AND (${s.manager} OR d.cashier_id=${s.actor})`);
  if (!result.rows[0]) throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_NOT_FOUND');
  return serialize(result.rows[0]);
}

export async function readClosedRegisterShift(s: Scope & { manager: boolean }, station: string) {
  const result = await db.execute<Closure & { openedAt: string | Date }>(sql`
    SELECT ${columns},d.opened_at AS "openedAt"
    FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    WHERE d.tenant_id=${s.tenant} AND d.station_id=${station} AND d.id=${s.drawer} AND d.closed_at IS NOT NULL
      AND (${s.manager} OR d.cashier_id=${s.actor})
  `);
  const row=result.rows[0];
  if(!row)throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_NOT_FOUND');
  const {openedAt,cashierId: _privateCashierId,...close}=row;
  const {drawerId,closedAt,openingFloatCents,appliedCashCents,movementNetCents,refundedCashCents,expectedCents,countedCents,varianceCents}=serialize({...close,cashierId:null});
  return {stationId:station,drawerId,openedAt:new Date(openedAt).toISOString(),closedAt,openingFloatCents,
    appliedCashCents,movementNetCents,refundedCashCents,expectedCents,countedCents,varianceCents};
}

export async function listClosedRegisterShifts(s: Omit<Scope,'drawer'> & { manager: boolean }, station: string, after?: string) {
  type Entry = Closure & { openedAt: string | Date };
  const marker = after ?? null;
  const result = await db.execute<(Entry | { drawerId: null }) & { cursorValid: boolean }>(sql`
    WITH station AS (
      SELECT s.tenant_id,s.id FROM food_register_stations s WHERE s.tenant_id=${s.tenant} AND s.id=${station}
       AND (${s.manager} OR s.cashier_id=${s.actor} OR EXISTS (
         SELECT 1 FROM food_register_drawers d WHERE d.tenant_id=s.tenant_id AND d.station_id=s.id AND d.cashier_id=${s.actor}
       ))
    ), authorized AS (
      SELECT ${columns},d.opened_at AS "openedAt" FROM station s
      JOIN food_register_drawers d ON d.tenant_id=s.tenant_id AND d.station_id=s.id
      JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      WHERE d.closed_at IS NOT NULL AND (${s.manager} OR d.cashier_id=${s.actor})
    ), anchor AS (
      SELECT "closedAt","drawerId" FROM authorized WHERE "drawerId"=${marker}
    )
    SELECT page.*, (${marker}::varchar IS NULL OR EXISTS (SELECT 1 FROM anchor)) AS "cursorValid"
    FROM station LEFT JOIN LATERAL (
      SELECT * FROM authorized a WHERE ${marker}::varchar IS NULL OR
        (a."closedAt",a."drawerId") < (SELECT "closedAt","drawerId" FROM anchor)
      ORDER BY a."closedAt" DESC,a."drawerId" DESC LIMIT 26
    ) page ON true ORDER BY page."closedAt" DESC,page."drawerId" DESC`);
  if (!result.rows[0]?.cursorValid) throw new RegisterCloseError('REGISTER_DRAWER_CLOSE_NOT_FOUND');
  const shifts = result.rows.filter((row): row is Entry & { cursorValid: true } => row.drawerId !== null)
    .slice(0,25).map(({ cursorValid: _validated, openedAt, ...close }) => ({
      ...serialize(close), openedAt: new Date(openedAt).toISOString(),
    }));
  return { shifts, nextCursor: result.rows.length > 25 ? shifts.at(-1)?.drawerId ?? null : null };
}
