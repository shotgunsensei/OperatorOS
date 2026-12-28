import { z } from 'zod';
import {recordNativePosAdmissions,NativePosCapError} from './food-native-pos-cap.js';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import {readCurrentRegisterStopInTransaction,PickupMenuError} from './food-pickup-menu.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { registerMenuDefinition, type RegisterMenuDefinition } from './food-register-menu.js';
import { latestAvailability } from './food-register-availability.js';
import { pinRegisterSaleRecipe } from './food-register-sale-usage.js';
import { quoteRegisterMenuSelection } from '@operatoros/sdk/food-register-pricing';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const instant=z.string().refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);
const stopMenu=z.object({stopId:z.string().uuid().transform(v=>v.toLowerCase()),planRevision:z.number().int().min(1).max(2147483647),windowStart:instant,windowEnd:instant}).strict().refine(v=>v.windowStart<v.windowEnd);
export const registerOrderInput = z.object({
  expectedMenuId: z.string().uuid().transform(value => value.toLowerCase()),
  stopMenu:stopMenu.optional(),
  channel: z.enum(['walk-up','pickup']),
  note: z.string().trim().max(300),
  tipCents: z.number().int().min(0).max(999_999_999),
  lines: z.array(z.object({
    itemId: key, variantId: key, quantity: z.number().int().min(1).max(100),
    modifierIds: z.array(key).max(64).transform(values => [...values].sort()),
  }).strict()).min(1).max(50),
}).strict();

type Input = z.infer<typeof registerOrderInput>;
type Scope = { tenant: string; actor: string; drawer: string };
type Quote = ReturnType<typeof quoteTicket>;
type Order = {
  id: string; menuId: string; stationId: string; drawerId: string; version: number;
  remainingCents: number; quote: Quote; createdAt: string | Date; updatedAt: string | Date;
  channel: Input['channel']; note: string; stopMenu?:Input['stopMenu']|null; voidedAt: string | Date | null;
};
type Refusal = 'REGISTER_DRAWER_OFFLINE_PENDING' | 'REGISTER_ORDER_NOT_FOUND' | 'REGISTER_ORDER_CONFLICT' | 'REGISTER_DRAWER_CLOSED' |
  'REGISTER_MENU_CHANGED' | 'REGISTER_STOP_MENU_CHANGED' | 'REGISTER_INVALID_ORDER' | 'REGISTER_ITEM_SOLD_OUT' | 'REGISTER_NATIVE_CAPACITY' | 'REGISTER_NATIVE_CAP_SCOPE';

export class RegisterOrderError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}

export function quoteTicket(menu: RegisterMenuDefinition, input: Input) {
  try {
    return quoteRegisterMenuSelection(menu,input);
  } catch (error) {
    if (error instanceof RangeError) throw new RegisterOrderError('REGISTER_INVALID_ORDER');
    throw error;
  }
}

const columns = sql`o.id,o.menu_id AS "menuId",o.station_id AS "stationId",o.drawer_id AS "drawerId",o.version,
  o.remaining_cents AS "remainingCents",o.quote,o.created_at AS "createdAt",o.updated_at AS "updatedAt",
  o.voided_at AS "voidedAt",o.create_request->>'channel' AS channel,o.create_request->>'note' AS note,o.create_request->'stopMenu' AS "stopMenu"`;
const serialize = (order: Order) => {
  const {stopMenu,...other}=order;
  return {...other,...(stopMenu?{stopMenu}:{}),voidedAt:order.voidedAt?new Date(order.voidedAt).toISOString():null,
    createdAt:new Date(order.createdAt).toISOString(),updatedAt:new Date(order.updatedAt).toISOString()};
};

export async function createRegisterOrder(scope: Scope, order: string, input: Input) {
  return db.transaction(async tx => {
    // Stop-bound commands take the shared industry lock before drawer/station;
    // capacity/stop revisions take its exclusive counterpart. Normal tickets are unchanged.
    if(input.stopMenu)await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'industry-v1:'+scope.tenant+':food-truck-ops'},0))`);
    // Same lock order as cash: drawer first, current write-capable membership next.
    const locked = await tx.execute<{ stationId: string; isClosed: boolean }>(sql`
      SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS "isClosed"
      FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
      WHERE d.tenant_id=${scope.tenant} AND d.id=${scope.drawer} AND d.cashier_id=${scope.actor}
        AND d.station_id IS NOT NULL AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m`);
    const drawer = locked.rows[0];
    if (!drawer) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
    const command = JSON.stringify(input);
    const prior = await tx.execute<Order & { same: boolean }>(sql`
      SELECT ${columns},o.create_request=${command}::jsonb AS same FROM food_register_orders o
      WHERE o.tenant_id=${scope.tenant} AND o.drawer_id=${scope.drawer} AND o.id=${order} AND o.menu_id IS NOT NULL`);
    const saved = prior.rows[0];
    if (saved) {
      const { same, ...value } = saved;
      if (!same) throw new RegisterOrderError('REGISTER_ORDER_CONFLICT');
      return { created: false, value: serialize(value) };
    }
    if (drawer.isClosed) throw new RegisterOrderError('REGISTER_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,scope.tenant,scope.drawer))throw new RegisterOrderError('REGISTER_DRAWER_OFFLINE_PENDING');
    // Serialize *new* admissions with sold-out/restock and menu publishing; immutable prior receipts/retries bypass this check.
    const station = await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${scope.tenant}
      AND id=${drawer.stationId} FOR NO KEY UPDATE`);
    if (!station.rows.length) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
    const active = await tx.execute<{ id: string; definition: unknown }>(sql`SELECT id,definition FROM food_register_menus
      WHERE tenant_id=${scope.tenant} AND station_id=${drawer.stationId} AND effective_at <= statement_timestamp()
      ORDER BY effective_at DESC LIMIT 1`);
    const menu = active.rows[0];
    if (!menu || menu.id !== input.expectedMenuId) throw new RegisterOrderError('REGISTER_MENU_CHANGED');
    if(input.stopMenu){
      let reviewed;
      try{reviewed=await readCurrentRegisterStopInTransaction(tx,{tenant:scope.tenant,actor:scope.actor,station:drawer.stationId});}
      catch(error){if(error instanceof PickupMenuError)throw new RegisterOrderError('REGISTER_STOP_MENU_CHANGED');throw error;}
      if(!reviewed||reviewed.menuId!==menu.id||reviewed.stopId!==input.stopMenu.stopId||reviewed.planRevision!==input.stopMenu.planRevision||
        reviewed.windowStart!==input.stopMenu.windowStart||reviewed.windowEnd!==input.stopMenu.windowEnd)throw new RegisterOrderError('REGISTER_STOP_MENU_CHANGED');
    }
    const parsed = registerMenuDefinition.safeParse(menu.definition);
    if (!parsed.success) throw new Error('Stored register menu definition is invalid');
    const quote = quoteTicket(parsed.data,input);
    const items = JSON.stringify([...new Set(input.lines.map(line=>line.itemId))]);
    const unavailable = await tx.execute(sql`SELECT 1 FROM jsonb_array_elements_text(${items}::jsonb) AS selected(item_id)
      CROSS JOIN LATERAL (${latestAvailability(sql`${scope.tenant}`,sql`${drawer.stationId}`,sql`selected.item_id`)}) state
      WHERE state.sold_out LIMIT 1`);
    if (unavailable.rows.length) throw new RegisterOrderError('REGISTER_ITEM_SOLD_OUT');
    const inserted = await tx.execute<Order>(sql`INSERT INTO food_register_orders AS o
      (tenant_id,drawer_id,id,station_id,menu_id,create_request,total_cents,remaining_cents,quote,created_at,updated_at)
      SELECT ${scope.tenant},${scope.drawer},${order},${drawer.stationId},${menu.id},${command}::jsonb,
        ${quote.totalCents},${quote.totalCents},${JSON.stringify(quote)}::jsonb,statement_timestamp(),statement_timestamp()
      WHERE ${input.stopMenu?sql`${input.stopMenu.windowStart}::timestamptz<=statement_timestamp() AND ${input.stopMenu.windowEnd}::timestamptz>statement_timestamp()`:sql`true`}
      ON CONFLICT (tenant_id,drawer_id,id) DO NOTHING RETURNING ${columns}`);
    if (!inserted.rows[0]) throw new RegisterOrderError(input.stopMenu?'REGISTER_STOP_MENU_CHANGED':'REGISTER_ORDER_CONFLICT');
    try{await recordNativePosAdmissions(tx,{tenant:scope.tenant,drawer:scope.drawer,station:drawer.stationId,menu:menu.id,order,stopMenu:input.stopMenu,lines:input.lines});}
    catch(e){if(e instanceof NativePosCapError&&(e.code==='REGISTER_NATIVE_CAPACITY'||e.code==='REGISTER_NATIVE_CAP_SCOPE'))throw new RegisterOrderError(e.code);throw e;}
    await pinRegisterSaleRecipe(tx,{tenant:scope.tenant,drawer:scope.drawer,station:drawer.stationId,menu:menu.id,order},input.lines);
    return { created: true, value: serialize(inserted.rows[0]) };
  });
}

const drawerScope = (s: Scope) => sql`d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL`;

export async function readRegisterOrder(scope: Scope, order: string) {
  const result = await db.execute<Order>(sql`SELECT ${columns}
    FROM food_register_drawers d JOIN food_register_orders o ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id
    WHERE ${drawerScope(scope)} AND o.id=${order} AND o.menu_id IS NOT NULL`);
  if (!result.rows[0]) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  return serialize(result.rows[0]);
}

export async function listPendingRegisterOrders(scope: Scope, after?: string) {
  const result = await db.execute<Order | { id: null }>(sql`SELECT ${columns}
    FROM food_register_drawers d LEFT JOIN food_register_orders o
      ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id AND o.menu_id IS NOT NULL AND o.remaining_cents>0 AND o.voided_at IS NULL
      AND (${after ?? null}::varchar IS NULL OR o.id>${after ?? null}::varchar)
    WHERE ${drawerScope(scope)} ORDER BY o.id LIMIT 26`);
  if (result.rows.length === 0) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  const orders = result.rows.filter((row): row is Order => row.id !== null).slice(0,25).map(serialize);
  return { orders, nextCursor: result.rows.length > 25 ? orders.at(-1)?.id ?? null : null };
}
