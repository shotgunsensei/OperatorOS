import { sql, type SQL } from 'drizzle-orm';
import { db } from '../../db.js';

type Scope = { tenant: string; actor: string; drawer: string; manager: boolean };
type Summary = {
  id: string; orderId: string; drawerId: string; stationId: string; menuId: string;
  issuedAt: Date | string; totalCents: number; channel: 'walk-up' | 'pickup';
};
type Tender = {
  kind: 'cash'; receivedCents: number; appliedCents: number; changeCents: number; postedAt: string;
};

export class RegisterReceiptNotFound extends Error {
  constructor() { super('REGISTER_RECEIPT_NOT_FOUND'); }
}

const summary = sql`p.receipt_id AS id,p.order_id AS "orderId",p.drawer_id AS "drawerId",
  o.station_id AS "stationId",o.menu_id AS "menuId",p.posted_at AS "issuedAt",
  o.total_cents AS "totalCents",o.create_request->>'channel' AS channel`;

export function receiptCashRefundSnapshot(original:number, raw:string|null) {
  if(!Number.isSafeInteger(original)||original<=0||raw===null||!/^\d{1,16}$/.test(raw))return null;
  const refundedCents=Number(raw);
  if(!Number.isSafeInteger(refundedCents)||refundedCents>original)return null;
  const status=refundedCents===0?'none' as const:refundedCents===original?'full' as const:'partial' as const;
  return {status,refundedCents,recordedCashAfterRefundsCents:original-refundedCents};
}

const scopeDrawer = (s: Scope) => sql`d.tenant_id=${s.tenant} AND d.id=${s.drawer}
  AND d.station_id IS NOT NULL AND (${s.manager} OR d.cashier_id=${s.actor})`;

export async function readRegisterReceipt(s: Scope, receiptId: string) {
  return (await findOriginalReceipt(scopeDrawer(s), sql`p.receipt_id=${receiptId}`,false)).receipt;
}

export async function readSealedRegisterReceiptSuffix(s:Scope,suffix:string){
  if(!/^[a-f0-9]{6}$/.test(suffix))throw new RegisterReceiptNotFound();
  return (await findOriginalReceipt(sql`${scopeDrawer(s)} AND o.station_id=d.station_id
    AND o.remaining_cents=0 AND o.voided_at IS NULL AND EXISTS (
      SELECT 1 FROM food_register_closes c WHERE c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      AND c.closed_at=d.closed_at AND p.posted_at<=c.closed_at
  )`,sql`right(p.receipt_id::text,6)=${suffix}`,false)).receipt;
}

export async function findStationReceipt(s: Omit<Scope,'drawer'>, station: string, query: { receiptId?: string; orderId?: string; cashRefund?: '1' }) {
  const includeCashStatus = query.cashRefund === '1';
  const found = await findOriginalReceipt(sql`d.tenant_id=${s.tenant} AND d.station_id=${station}
    AND (${s.manager} OR d.cashier_id=${s.actor})`,
    query.receiptId ? sql`p.receipt_id=${query.receiptId}` : sql`p.order_id=${query.orderId ?? null} AND p.receipt_id IS NOT NULL`,includeCashStatus);
  return includeCashStatus ? found : found.receipt;
}

async function findOriginalReceipt(scope: SQL, match: SQL, includeCashStatus:boolean) {
  const cashProjection=includeCashStatus?sql`CASE WHEN o.remaining_cents=0 AND o.voided_at IS NULL THEN (
    SELECT coalesce(sum(r.amount_cents),0)::text FROM food_register_cash_refunds r
    WHERE r.tenant_id=p.tenant_id AND r.drawer_id=p.drawer_id AND r.receipt_id=p.receipt_id
  ) ELSE NULL END`:sql`NULL::text`;
  const result = await db.execute<Summary & { quote: unknown; tenders: Tender[]; cashRefundTotal:string|null }>(sql`SELECT ${summary},
    ${cashProjection} AS "cashRefundTotal",
    p.receipt_quote AS quote, (
      SELECT json_agg(json_build_object('kind','cash','receivedCents',c.received_cents,
        'appliedCents',c.applied_cents,'changeCents',c.received_cents-c.applied_cents,
        'postedAt',c.posted_at) ORDER BY c.expected_version)
      FROM food_register_cash_postings c
      WHERE c.tenant_id=p.tenant_id AND c.drawer_id=p.drawer_id AND c.order_id=p.order_id
        AND c.expected_version<=p.expected_version
    ) AS tenders
    FROM food_register_drawers d JOIN food_register_cash_postings p
      ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
    JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    WHERE ${scope} AND o.menu_id IS NOT NULL AND ${match} LIMIT 2`);
  const row = result.rows[0];
  if (!row || result.rows.length !== 1) throw new RegisterReceiptNotFound();
  const {cashRefundTotal,...original}=row;
  return {
    receipt:{...original, issuedAt:new Date(original.issuedAt).toISOString(),
      tenders:original.tenders.map(t=>({...t,postedAt:new Date(t.postedAt).toISOString()}))},
    cashRefund: original.tenders.every(tender=>tender.kind==='cash' && Number.isSafeInteger(tender.appliedCents) && tender.appliedCents>0) &&
      original.tenders.reduce((sum,tender)=>sum+tender.appliedCents,0)===original.totalCents
      ? receiptCashRefundSnapshot(original.totalCents,cashRefundTotal) : null,
  };
}

export async function listRegisterReceipts(s: Scope, query: { after?: string; orderId?: string }) {
  const result = await db.execute<(Summary | { id: null }) & { cursorValid: boolean }>(sql`
    WITH scoped AS (SELECT d.tenant_id,d.id FROM food_register_drawers d WHERE ${scopeDrawer(s)}),
    marker AS (
      SELECT p.posted_at,p.receipt_id
      FROM scoped d JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
      JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
      WHERE p.receipt_id=${query.after ?? null} AND o.menu_id IS NOT NULL
        AND (${query.orderId ?? null}::varchar IS NULL OR o.id=${query.orderId ?? null}::varchar)
    )
    SELECT page.*, (${query.after ?? null}::varchar IS NULL OR EXISTS(SELECT 1 FROM marker)) AS "cursorValid"
    FROM scoped d LEFT JOIN LATERAL (
      SELECT ${summary}
      FROM food_register_cash_postings p
      JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
      WHERE p.tenant_id=d.tenant_id AND p.drawer_id=d.id AND p.receipt_id IS NOT NULL AND o.menu_id IS NOT NULL
        AND (${query.orderId ?? null}::varchar IS NULL OR o.id=${query.orderId ?? null}::varchar)
        AND (${query.after ?? null}::varchar IS NULL OR
          (p.posted_at,p.receipt_id) < (SELECT posted_at,receipt_id FROM marker))
      ORDER BY p.posted_at DESC,p.receipt_id DESC LIMIT 26
    ) page ON true ORDER BY page."issuedAt" DESC,page.id DESC`);
  if (!result.rows[0]?.cursorValid) throw new RegisterReceiptNotFound();
  const receipts = result.rows.filter((row): row is Summary & { cursorValid: true } => row.id !== null)
    .slice(0,25).map(({ cursorValid: _validated, ...row }) => ({ ...row, issuedAt: new Date(row.issuedAt).toISOString() }));
  return { receipts, nextCursor: result.rows.length > 25 ? receipts.at(-1)?.id ?? null : null };
}
