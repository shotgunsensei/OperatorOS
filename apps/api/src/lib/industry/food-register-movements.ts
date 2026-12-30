import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { registerRefundTotal } from './food-register-refund-totals.js';

type Scope = { tenant: string; actor: string; drawer: string; manager: boolean };
export const registerMovementInput = z.object({
  kind: z.enum(['pay-in','pay-out','drop']), amountCents: z.number().int().min(1).max(999_999_999),
  reason: z.string().trim().min(1).max(240),
}).strict();
type Input = z.infer<typeof registerMovementInput>;
type Movement = Input & { id: string; movedAt: string | Date; actorId: string | null };
type Refusal = 'REGISTER_DRAWER_OFFLINE_PENDING' | 'REGISTER_DRAWER_NOT_FOUND' | 'REGISTER_DRAWER_CLOSED' | 'REGISTER_MOVEMENT_CONFLICT' |
  'REGISTER_MOVEMENT_EXCEEDS_CASH' | 'REGISTER_MOVEMENT_LIMIT';

export class RegisterMovementError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}

const columns = sql`m.operation_id AS id,m.kind,m.amount_cents AS "amountCents",m.reason,
  m.moved_at AS "movedAt",m.actor_id AS "actorId"`;
const value = (m: Movement) => ({ ...m, movedAt: new Date(m.movedAt).toISOString() });
const scope = (s: Scope) => sql`d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL
  AND (d.cashier_id=${s.actor} OR ${s.manager})`;

// This is a SQL expression, not a signed amount supplied by a client.
export const registerMovementNet = (tenant: string, drawer: string) => sql`(
  SELECT coalesce(sum(CASE WHEN kind='pay-in' THEN amount_cents ELSE -amount_cents END),0)::bigint
  FROM food_register_movements WHERE tenant_id=${tenant} AND drawer_id=${drawer}
)`;

export async function recordRegisterMovement(s: Scope, id: string, command: Input) {
  return db.transaction(async tx => {
    const locked = await tx.execute<{ floatCents: number; isClosed: boolean }>(sql`SELECT d.float_cents AS "floatCents",
      d.closed_at IS NOT NULL AS "isClosed" FROM food_register_drawers d
      JOIN tenant_users u ON u.tenant_id=d.tenant_id AND u.user_id=${s.actor}
      WHERE ${scope(s)} AND u.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF u`);
    const drawer = locked.rows[0];
    if (!drawer) throw new RegisterMovementError('REGISTER_DRAWER_NOT_FOUND');
    const prior = await tx.execute<Movement>(sql`SELECT ${columns} FROM food_register_movements m
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND m.operation_id=${id}::uuid`);
    const saved = prior.rows[0];
    if (saved) {
      if (saved.actorId !== s.actor || saved.kind !== command.kind || saved.amountCents !== command.amountCents ||
          saved.reason !== command.reason) throw new RegisterMovementError('REGISTER_MOVEMENT_CONFLICT');
      return { created:false, value:value(saved) };
    }
    if (drawer.isClosed) throw new RegisterMovementError('REGISTER_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterMovementError('REGISTER_DRAWER_OFFLINE_PENDING');
    const net = await tx.execute<{ cash: string }>(sql`SELECT ${drawer.floatCents}::integer +
      (SELECT coalesce(sum(applied_cents),0)::bigint FROM food_register_cash_postings
        WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer}) +
      ${registerMovementNet(s.tenant,s.drawer)} - ${registerRefundTotal(s.tenant,s.drawer)} AS cash`);
    const available = BigInt(net.rows[0].cash), magnitude = BigInt(command.amountCents);
    const postBalance = available + (command.kind === 'pay-in' ? magnitude : -magnitude);
    if (postBalance < 0n) throw new RegisterMovementError('REGISTER_MOVEMENT_EXCEEDS_CASH');
    if (postBalance > BigInt(Number.MAX_SAFE_INTEGER)) throw new RegisterMovementError('REGISTER_MOVEMENT_LIMIT');
    const inserted = await tx.execute<Movement>(sql`INSERT INTO food_register_movements AS m
      (tenant_id,drawer_id,operation_id,actor_id,kind,amount_cents,reason)
      VALUES (${s.tenant},${s.drawer},${id}::uuid,${s.actor},${command.kind},${command.amountCents},${command.reason})
      RETURNING ${columns}`);
    if (!inserted.rows[0]) throw new Error('Register cash movement did not commit');
    return { created:true, value:value(inserted.rows[0]) };
  });
}

// A cashier recovering an interrupted write needs the original signed movement, not a fresh cash action.
export async function readOwnRegisterMovement(s: Scope,id:string) {
  const result=await db.execute<Movement>(sql`SELECT ${columns} FROM food_register_drawers d
    JOIN food_register_movements m ON m.tenant_id=d.tenant_id AND m.drawer_id=d.id
    JOIN tenant_users u ON u.tenant_id=d.tenant_id AND u.user_id=${s.actor}
    WHERE ${scope(s)} AND m.operation_id=${id}::uuid AND m.actor_id=${s.actor}
      AND u.role IN ('owner','admin','member')`);
  if(!result.rows[0])throw new RegisterMovementError('REGISTER_DRAWER_NOT_FOUND');
  return value(result.rows[0]);
}

export async function listRegisterMovements(s: Scope, after?: string) {
  const result = await db.execute<Movement | { id: null }>(sql`SELECT ${columns}
    FROM food_register_drawers d LEFT JOIN food_register_movements m
      ON m.tenant_id=d.tenant_id AND m.drawer_id=d.id
      AND (${after ?? null}::uuid IS NULL OR m.operation_id > ${after ?? null}::uuid)
    WHERE ${scope(s)} ORDER BY m.operation_id LIMIT 26`);
  if (!result.rows.length) throw new RegisterMovementError('REGISTER_DRAWER_NOT_FOUND');
  const movements = result.rows.filter((m): m is Movement => m.id !== null).slice(0,25).map(value);
  return { movements, nextCursor: result.rows.length > 25 ? movements.at(-1)?.id ?? null : null };
}

export async function listClosedRegisterMovements(s: Scope, station: string, after?: string) {
  if (!s.manager) throw new RegisterMovementError('REGISTER_DRAWER_NOT_FOUND');
  type AuditMovement = Movement & { actorName: string | null };
  const cursor = after ?? null;
  const result = await db.execute<(AuditMovement | { id: null }) & { cursorValid: boolean }>(sql`
    WITH closed_drawer AS (
      SELECT d.tenant_id,d.id FROM food_register_drawers d
      JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      WHERE d.tenant_id=${s.tenant} AND d.station_id=${station} AND d.id=${s.drawer} AND d.closed_at IS NOT NULL
    ), marker AS (
      SELECT m.moved_at,m.operation_id FROM closed_drawer d JOIN food_register_movements m
        ON m.tenant_id=d.tenant_id AND m.drawer_id=d.id
      WHERE m.operation_id=${cursor}::uuid
    )
    SELECT page.*, (${cursor}::uuid IS NULL OR EXISTS(SELECT 1 FROM marker)) AS "cursorValid"
    FROM closed_drawer d LEFT JOIN LATERAL (
      SELECT ${columns}, u.name AS "actorName" FROM food_register_movements m
      LEFT JOIN tenant_users membership ON membership.tenant_id=m.tenant_id AND membership.user_id=m.actor_id
      LEFT JOIN users u ON u.id=membership.user_id AND u.status<>'deleted'
      WHERE m.tenant_id=d.tenant_id AND m.drawer_id=d.id AND (${cursor}::uuid IS NULL OR
        (m.moved_at,m.operation_id) > (SELECT moved_at,operation_id FROM marker))
      ORDER BY m.moved_at,m.operation_id LIMIT 26
    ) page ON true ORDER BY page."movedAt",page.id`);
  if (!result.rows[0]?.cursorValid) throw new RegisterMovementError('REGISTER_DRAWER_NOT_FOUND');
  const movements = result.rows.filter((m): m is AuditMovement & { cursorValid: boolean } => m.id !== null)
    .slice(0,25).map(({ cursorValid: _validated, actorName, ...movement }) => ({ ...value(movement), actorName }));
  return { movements, nextCursor: result.rows.length > 25 ? movements.at(-1)?.id ?? null : null };
}
