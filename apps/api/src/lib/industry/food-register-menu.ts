import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { latestAvailability, type Availability } from './food-register-availability.js';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const label = z.string().trim().min(1).max(100);
const maximumCents = 999_999_999;
const money = z.number().int().min(0).max(maximumCents);
const option = z.object({ id: key, name: label, cents: money }).strict();
const group = z.object({
  id: key, name: label, minimum: z.number().int().min(0).max(8), maximum: z.number().int().min(1).max(8),
  options: z.array(option).min(1).max(12),
}).strict();
const variant = z.object({ id: key, name: label, priceCents: money.min(1) }).strict();
const item = z.object({
  id: key, name: label, allergyNotes: z.string().trim().max(300),
  prepLane: z.enum(['hot','cold']).optional(),
  variants: z.array(variant).min(1).max(10), modifierGroups: z.array(group).max(8),
}).strict();
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const registerMenuDefinition = z.object({
  label, taxBasisPoints: z.number().int().min(0).max(10_000),
  effectiveAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable(),
  favoriteItemIds: z.array(key).max(24), items: z.array(item).min(1).max(60),
}).strict().superRefine((menu, ctx) => {
  const invalid = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  const ids = menu.items.map(entry => entry.id);
  if (!unique(ids)) invalid(['items'],'Item IDs must be unique.');
  const available = new Set(ids);
  if (!unique(menu.favoriteItemIds) || menu.favoriteItemIds.some(id => !available.has(id))) {
    invalid(['favoriteItemIds'],'Favorites must be distinct items in this menu.');
  }
  for (const [i,entry] of menu.items.entries()) {
    if (!unique(entry.variants.map(v => v.id))) invalid(['items',i,'variants'],'Variant IDs must be unique per item.');
    if (!unique(entry.modifierGroups.map(g => g.id)) || !unique(entry.modifierGroups.flatMap(g => g.options.map(o => o.id)))) {
      invalid(['items',i,'modifierGroups'],'Group and option IDs must be unambiguous per item.');
    }
    let maxPrice = Math.max(...entry.variants.map(v => v.priceCents));
    for (const [j,g] of entry.modifierGroups.entries()) {
      if (g.minimum > g.maximum || g.maximum > g.options.length) {
        invalid(['items',i,'modifierGroups',j],'Selection counts must match the available options.');
      }
      maxPrice += g.options.map(o => o.cents).sort((a,b) => b - a).slice(0,g.maximum).reduce((sum,n) => sum+n,0);
    }
    if (maxPrice > maximumCents) invalid(['items',i],'A variant and its add-ons exceed the maximum sale amount.');
  }
});

export type RegisterMenuDefinition = z.infer<typeof registerMenuDefinition>;
type Menu = {
  id: string; stationId: string; definition: RegisterMenuDefinition;
  effectiveAt: string | Date; publishedAt: string | Date;
};
type Refusal = 'REGISTER_MENU_NOT_FOUND' | 'REGISTER_MENU_CONFLICT' |
  'REGISTER_MENU_BASE_CHANGED' | 'REGISTER_MENU_TIME_TAKEN' | 'REGISTER_MENU_TIME_IN_PAST' | 'REGISTER_STATION_NOT_FOUND';

export class RegisterMenuError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}
const columns = sql`m.id,m.station_id AS "stationId",m.definition,m.effective_at AS "effectiveAt",m.published_at AS "publishedAt"`;
const serialize = (menu: Menu) => ({
  ...menu, effectiveAt: new Date(menu.effectiveAt).toISOString(), publishedAt: new Date(menu.publishedAt).toISOString(),
});

export async function publishRegisterMenu(tenant: string, actor: string, station: string, menu: string, definition: RegisterMenuDefinition, expectedBase?: string|null) {
  return db.transaction(async tx => {
    const scope = await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`);
    if (!scope.rows.length) throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
    const serialized = JSON.stringify(definition);
    const prior = await tx.execute<Menu & { matches: boolean }>(sql`SELECT ${columns},m.definition=${serialized}::jsonb AS matches
      FROM food_register_menus m WHERE m.tenant_id=${tenant} AND m.station_id=${station} AND m.id=${menu}`);
    const saved = prior.rows[0];
    if (saved) {
      const { matches, ...menuValue } = saved;
      if (!matches) throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
      return { created: false, value: serialize(menuValue) };
    }
    if(expectedBase!==undefined) {
      const active=await tx.execute<{id:string}>(sql`SELECT id FROM food_register_menus
        WHERE tenant_id=${tenant} AND station_id=${station} AND effective_at<=clock_timestamp()
        ORDER BY effective_at DESC LIMIT 1`);
      if((active.rows[0]?.id??null)!==expectedBase)throw new RegisterMenuError('REGISTER_MENU_BASE_CHANGED');
    }
    const timing = await tx.execute<{ isFuture: boolean }>(sql`SELECT
      (${definition.effectiveAt}::timestamptz IS NULL OR ${definition.effectiveAt}::timestamptz > now()) AS "isFuture"`);
    if (!timing.rows[0]?.isFuture) throw new RegisterMenuError('REGISTER_MENU_TIME_IN_PAST');
    const inserted = await tx.execute<Menu>(sql`INSERT INTO food_register_menus AS m
      (tenant_id,station_id,id,definition,effective_at,published_by)
      VALUES (${tenant},${station},${menu},${serialized}::jsonb,coalesce(${definition.effectiveAt}::timestamptz,clock_timestamp()),${actor})
      ON CONFLICT (tenant_id,station_id,effective_at) DO NOTHING RETURNING ${columns}`);
    if (!inserted.rows[0]) throw new RegisterMenuError('REGISTER_MENU_TIME_TAKEN');
    return { created: true, value: serialize(inserted.rows[0]) };
  });
}

export async function readActiveRegisterMenu(tenant: string, actor: string, manager: boolean, station: string) {
  const result = await db.execute<Menu & {availability:Availability[]}>(sql`
    WITH active AS (
      SELECT m.* FROM food_register_menus m JOIN food_register_stations s ON s.tenant_id=m.tenant_id AND s.id=m.station_id
      WHERE m.tenant_id=${tenant} AND m.station_id=${station} AND (${manager} OR s.cashier_id=${actor})
        AND m.effective_at <= statement_timestamp() ORDER BY m.effective_at DESC LIMIT 1
    )
    SELECT ${columns},COALESCE((
      SELECT json_agg(json_build_object('itemId',item->>'id','soldOut',state.sold_out,'revision',state.revision)
        ORDER BY item->>'id')
      FROM jsonb_array_elements(m.definition->'items') AS item
      CROSS JOIN LATERAL (${latestAvailability(sql`m.tenant_id`,sql`m.station_id`,sql`item->>'id'`)}) state
    ),'[]'::json) AS availability FROM active m`);
  if (!result.rows[0]) throw new RegisterMenuError('REGISTER_MENU_NOT_FOUND');
  return serialize(result.rows[0]);
}
