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

const scopeDrawer = (s: Scope) => sql`d.tenant_id=${s.tenant} AND d.id=${s.drawer}
  AND d.station_id IS NOT NULL AND (${s.manager} OR d.cashier_id=${s.actor})`;

export async function readRegisterReceipt(s: Scope, receiptId: string) {
  return findOriginalReceipt(scopeDrawer(s), sql`p.receipt_id=${receiptId}`);
}

export async function findStationReceipt(s: Omit<Scope,'drawer'>, station: string, query: { receiptId?: string; orderId?: string }) {
  return findOriginalReceipt(sql`d.tenant_id=${s.tenant} AND d.station_id=${station}
    AND (${s.manager} OR d.cashier_id=${s.actor})`,
    query.receiptId ? sql`p.receipt_id=${query.receiptId}` : sql`p.order_id=${query.orderId ?? null} AND p.receipt_id IS NOT NULL`);
}

async function findOriginalReceipt(scope: SQL, match: SQL) {
  const result = await db.execute<Summary & { quote: unknown; tenders: Tender[] }>(sql`SELECT ${summary},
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
  return {
    ...row, issuedAt: new Date(row.issuedAt).toISOString(),
    tenders: row.tenders.map(t => ({ ...t, postedAt: new Date(t.postedAt).toISOString() })),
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
