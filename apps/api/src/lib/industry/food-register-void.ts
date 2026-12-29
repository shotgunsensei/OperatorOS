import { sql } from 'drizzle-orm';
import { db } from '../../db.js';

type Scope = { tenant: string; actor: string; drawer: string; manager: boolean };
type Command = { expectedVersion: number; reason: string };
type VoidRow = { orderId: string; version: number; voidedAt: Date | string | null; actorId: string | null;
  reason: string | null; remainingCents: number; totalCents: number };
type Refusal = 'REGISTER_ORDER_NOT_FOUND' | 'REGISTER_ORDER_HAS_TENDER' | 'REGISTER_DRAWER_CLOSED' |
  'REGISTER_VERSION_CONFLICT' | 'REGISTER_VOID_CONFLICT';

export class RegisterVoidError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}

const columns = sql`o.id AS "orderId",o.version,o.voided_at AS "voidedAt",o.void_actor_id AS "actorId",
  o.void_reason AS reason,o.remaining_cents AS "remainingCents",o.total_cents AS "totalCents"`;
function serialize(row: VoidRow) {
  if (!row.voidedAt || !row.reason) throw new Error('Missing stored register void');
  return { orderId: row.orderId, version: row.version, voidedAt: new Date(row.voidedAt).toISOString(),
    actorId: row.actorId, reason: row.reason };
}

export async function voidRegisterOrderInTx(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],s: Scope, order: string, command: Command) {
    // Same drawer -> current membership -> order sequence as cash and close.
    const drawer = await tx.execute<{ isClosed: boolean }>(sql`SELECT d.closed_at IS NOT NULL AS "isClosed"
      FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL
        AND (d.cashier_id=${s.actor} OR ${s.manager}) AND m.role IN ('owner','admin','member')
      FOR UPDATE OF d FOR SHARE OF m`);
    if (!drawer.rows[0]) throw new RegisterVoidError('REGISTER_ORDER_NOT_FOUND');
    const found = await tx.execute<VoidRow>(sql`SELECT ${columns} FROM food_register_orders o
      WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.id=${order} AND o.menu_id IS NOT NULL FOR UPDATE`);
    const row = found.rows[0];
    if (!row) throw new RegisterVoidError('REGISTER_ORDER_NOT_FOUND');
    if (row.voidedAt) {
      if (row.actorId !== s.actor || row.reason !== command.reason || row.version !== command.expectedVersion + 1) {
        throw new RegisterVoidError('REGISTER_VOID_CONFLICT');
      }
      return { created: false, value: serialize(row) };
    }
    if (drawer.rows[0].isClosed) throw new RegisterVoidError('REGISTER_DRAWER_CLOSED');
    if (row.version !== command.expectedVersion) throw new RegisterVoidError('REGISTER_VERSION_CONFLICT');
    const tender = await tx.execute(sql`SELECT 1 FROM food_register_cash_postings
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND order_id=${order} LIMIT 1`);
    if (row.remainingCents <= 0 || row.remainingCents !== row.totalCents || tender.rows.length) {
      throw new RegisterVoidError('REGISTER_ORDER_HAS_TENDER');
    }
    const saved = await tx.execute<VoidRow>(sql`UPDATE food_register_orders AS o
      SET voided_at=statement_timestamp(),void_reason=${command.reason},void_actor_id=${s.actor},
          version=version+1,updated_at=statement_timestamp()
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${order} RETURNING ${columns}`);
    if (!saved.rows[0]) throw new Error('Register void did not commit');
    return { created: true, value: serialize(saved.rows[0]) };
}
export async function voidRegisterOrder(s:Scope,order:string,command:Command){return db.transaction(tx=>voidRegisterOrderInTx(tx,s,order,command));}
