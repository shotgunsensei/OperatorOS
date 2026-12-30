import { z } from 'zod';
import {createHash} from 'node:crypto';
import {recordNativePosAdmissions,NativePosCapError} from './food-native-pos-cap.js';
import { exactRegisterDiscountBasisSQL } from './food-register-discount-basis.js';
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
  channel: Input['channel']; note: string; stopMenu?:Input['stopMenu']|null; voidedAt: string | Date | null; discountSplitAllowed?:boolean|null;
};
type Refusal = 'REGISTER_DRAWER_OFFLINE_PENDING' | 'REGISTER_ORDER_NOT_FOUND' | 'REGISTER_ORDER_CONFLICT' | 'REGISTER_DRAWER_CLOSED' |
  'REGISTER_MENU_CHANGED' | 'REGISTER_STOP_MENU_CHANGED' | 'REGISTER_INVALID_ORDER' | 'REGISTER_ITEM_SOLD_OUT' | 'REGISTER_NATIVE_CAPACITY' | 'REGISTER_NATIVE_CAP_SCOPE' | 'REGISTER_CORRECTION_UNAVAILABLE' | 'REGISTER_CORRECTION_CONFLICT';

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
  const {stopMenu,discountSplitAllowed,...other}=order;
  return {...other,...(stopMenu?{stopMenu}:{}),...(discountSplitAllowed?{discountSplitAllowed:true as const}:{}),voidedAt:order.voidedAt?new Date(order.voidedAt).toISOString():null,
    createdAt:new Date(order.createdAt).toISOString(),updatedAt:new Date(order.updatedAt).toISOString()};
};

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function createRegisterOrder(scope: Scope, order: string, input: Input) {
  return db.transaction(tx=>createOrderInTransaction(tx,scope,order,input));
}
export async function createOrderInTransaction(tx:Tx,scope: Scope, order: string, input: Input) {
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
}

const drawerScope = (s: Scope) => sql`d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL`;

export async function readRegisterOrder(scope: Scope, order: string) {
  const result = await db.execute<Order>(sql`SELECT ${columns},${sql.raw(exactRegisterDiscountBasisSQL)} AS "discountSplitAllowed"
    FROM food_register_drawers d JOIN food_register_orders o ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id
    WHERE ${drawerScope(scope)} AND o.id=${order} AND o.menu_id IS NOT NULL`);
  if (!result.rows[0]) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  return serialize(result.rows[0]);
}

export async function listPendingRegisterOrders(scope: Scope, after?: string) {
  const result = await db.execute<Order | { id: null }>(sql`SELECT ${columns},${sql.raw(exactRegisterDiscountBasisSQL)} AS "discountSplitAllowed"
    FROM food_register_drawers d LEFT JOIN food_register_orders o
      ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id AND o.menu_id IS NOT NULL AND o.remaining_cents>0 AND o.voided_at IS NULL
      AND (${after ?? null}::varchar IS NULL OR o.id>${after ?? null}::varchar)
    WHERE ${drawerScope(scope)} ORDER BY o.id LIMIT 26`);
  if (result.rows.length === 0) throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  const orders = result.rows.filter((row): row is Order => row.id !== null).slice(0,25).map(serialize);
  return { orders, nextCursor: result.rows.length > 25 ? orders.at(-1)?.id ?? null : null };
}

const correctionId=z.string().uuid().transform(v=>v.toLowerCase());
const correctionVersion=z.number().int().min(1).max(2147483646);
const correctionReason=z.string().trim().min(1).max(150).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127));
export const registerCorrectionInput=z.object({expectedVersion:correctionVersion,reason:correctionReason,expectedTotalCents:z.number().int().min(1).max(999_999_999),replacement:registerOrderInput}).strict();
export const cancelCorrectionInput=z.object({expectedVersion:correctionVersion}).strict();
type CorrectionInput=z.infer<typeof registerCorrectionInput>;
const correctionKind='private_food_held_correction_v1';
const correctionData=z.object({originalId:correctionId,stationId:correctionId,drawerId:correctionId,actorId:correctionId,expectedVersion:correctionVersion}).strict();
const replacementData=correctionData.extend({replacementId:correctionId,replacementTotalCents:z.number().int().min(1).max(999_999_999),inputHash:z.string().regex(/^[a-f0-9]{64}$/),reason:correctionReason,voidedAt:z.string().datetime()}).strict();
type CorrectionRow={id:string;actorId:string;status:string;version:number;data:unknown};
type OriginalRow=Order&{isClosed:boolean;totalCents:number;createRequest:unknown;definition:unknown;activeMenuId:string|null;hasTender:boolean;voidActorId:string|null;voidReason:string|null;hasPendingDiscount:boolean};
const correUnavailable=()=>new RegisterOrderError('REGISTER_CORRECTION_UNAVAILABLE');
const correConflict=()=>new RegisterOrderError('REGISTER_CORRECTION_CONFLICT');
const privateCorrection=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${correctionKind} AND deleted_at IS NULL`;
const corrFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
function canonical(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
const hashCorrection=(value:unknown)=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const supersededReason=(id:string,reason:string)=>'Superseded by corrected ticket '+id+'; '+reason;
async function loadCorrectionSource(tx:Tx,s:Scope,order:string,lock:boolean){
  const drawer=(await tx.execute<{stationId:string;isClosed:boolean}>(sql`SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS "isClosed"
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL AND m.role IN ('owner','admin','member')
    ${lock?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql``}`)).rows[0];
  if(!drawer)throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  const source=(await tx.execute<OriginalRow>(sql`SELECT ${columns},o.total_cents AS "totalCents",o.create_request AS "createRequest",old.definition,
    o.void_actor_id AS "voidActorId",o.void_reason AS "voidReason",${drawer.isClosed}::boolean AS "isClosed",
    (SELECT id FROM food_register_menus WHERE tenant_id=o.tenant_id AND station_id=o.station_id AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1) AS "activeMenuId",
    EXISTS(SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id) AS "hasTender",
    EXISTS(SELECT 1 FROM module_workflow_items a WHERE a.tenant_id=o.tenant_id AND a.module_slug='food-truck-ops' AND a.item_type='private_food_discount_request_v1'
      AND a.deleted_at IS NULL AND a.status='pending' AND a.data->>'drawerId'=o.drawer_id AND a.data->>'orderId'=o.id) AS "hasPendingDiscount"
    FROM food_register_orders o JOIN food_register_menus old ON old.tenant_id=o.tenant_id AND old.station_id=o.station_id AND old.id=o.menu_id
    WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.station_id=${drawer.stationId} AND o.id=${order}
    ${lock?sql`FOR UPDATE OF o`:sql``}`)).rows[0];
  if(!source)throw new RegisterOrderError('REGISTER_ORDER_NOT_FOUND');
  return source;
}
async function eligibleCorrection(tx:Tx,s:Scope,source:OriginalRow){
  const input=registerOrderInput.safeParse(source.createRequest),menu=registerMenuDefinition.safeParse(source.definition);
  if(!input.success||!menu.success||source.isClosed||source.voidedAt||source.hasTender||source.hasPendingDiscount||source.remainingCents!==source.totalCents||source.totalCents<=0||
    source.version>=2147483647||source.menuId!==source.activeMenuId||await drawerHasOfflineHold(tx,s.tenant,s.drawer))return null;
  let quote:Quote;try{quote=quoteTicket(menu.data,input.data);}catch{return null;}
  if(quote.totalCents!==source.totalCents||hashCorrection(quote)!==hashCorrection(source.quote))return null;
  return {state:'ready' as const,stationId:source.stationId,drawerId:source.drawerId,originalId:source.id,version:source.version,input:input.data,quote};
}
function parseCorrection(s:Scope,row:CorrectionRow,source:OriginalRow){
  const parsed=(row.status==='replaced'?replacementData:correctionData).safeParse(row.data);
  if(!parsed.success||row.version!==1||!correctionId.safeParse(row.id).success||!['replaced','cancelled'].includes(row.status)||row.actorId!==parsed.data.actorId||
    parsed.data.actorId!==s.actor||parsed.data.originalId!==source.id||parsed.data.drawerId!==s.drawer||parsed.data.stationId!==source.stationId)throw correConflict();
  return parsed.data;
}
async function readReplacement(tx:Tx,s:Scope,source:OriginalRow){
  const found=await tx.execute<CorrectionRow>(sql`SELECT ${corrFields} FROM module_workflow_items WHERE ${privateCorrection(s)} AND status='replaced'
    AND data->>'drawerId'=${s.drawer} AND data->>'originalId'=${source.id} LIMIT 2`);
  if(!found.rows.length)return null;if(found.rows.length!==1)throw correConflict();
  const row=found.rows[0],d=replacementData.safeParse(parseCorrection(s,row,source));if(!d.success)throw correConflict();
  const data=d.data;
  if(row.id!==data.replacementId||source.voidActorId!==s.actor||source.version!==data.expectedVersion+1||!source.voidedAt||
    new Date(source.voidedAt).toISOString()!==data.voidedAt||source.voidReason!==supersededReason(row.id,data.reason))throw correConflict();
  const current=(await tx.execute<{input:unknown;definition:unknown}>(sql`SELECT o.create_request AS input,m.definition FROM food_register_orders o JOIN food_register_menus m
    ON m.tenant_id=o.tenant_id AND m.station_id=o.station_id AND m.id=o.menu_id WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer}
    AND o.station_id=${source.stationId} AND o.id=${data.replacementId}`)).rows[0];
  const cmd=registerOrderInput.safeParse(current?.input),menu=registerMenuDefinition.safeParse(current?.definition);
  if(!cmd.success||!menu.success||hashCorrection(cmd.data)!==data.inputHash||quoteTicket(menu.data,cmd.data).totalCents!==data.replacementTotalCents)throw correConflict();
  return {state:'replaced' as const,...data};
}
async function commandRow(tx:Tx,s:Scope,id:string){return (await tx.execute<CorrectionRow>(sql`SELECT ${corrFields} FROM module_workflow_items WHERE ${privateCorrection(s)} AND id=${id}`)).rows[0];}
export async function readRegisterCorrection(s:Scope,order:string,command?:string){
  return db.transaction(async tx=>{
    const source=await loadCorrectionSource(tx,s,order,false);
    const replaced=await readReplacement(tx,s,source);if(replaced)return replaced;
    if(command){const row=await commandRow(tx,s,command);if(row){const saved=parseCorrection(s,row,source);if(row.status!=='cancelled')throw correConflict();return {state:'cancelled' as const,commandId:row.id,...saved};}}
    return await eligibleCorrection(tx,s,source)??{state:'unavailable' as const,originalId:order,drawerId:s.drawer,stationId:source.stationId};
  });
}
export async function replaceRegisterOrder(s:Scope,order:string,commandId:string,input:CorrectionInput){
  return db.transaction(async tx=>{
    if(input.replacement.stopMenu)await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
    const source=await loadCorrectionSource(tx,s,order,true);
    const existing=await readReplacement(tx,s,source);
    if(existing){if(existing.replacementId!==commandId||existing.expectedVersion!==input.expectedVersion||existing.reason!==input.reason||
      existing.replacementTotalCents!==input.expectedTotalCents||existing.inputHash!==hashCorrection(input.replacement))throw correConflict();return {created:false,value:existing};}
    if(commandId===order||await commandRow(tx,s,commandId))throw correConflict();
    const original=await eligibleCorrection(tx,s,source);
    if(!original||original.version!==input.expectedVersion||input.replacement.expectedMenuId!==original.input.expectedMenuId||
      hashCorrection(input.replacement.stopMenu??null)!==hashCorrection(original.input.stopMenu??null)||await tx.execute(sql`SELECT 1 FROM food_register_orders WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${commandId}`).then(r=>r.rows.length>0))throw correUnavailable();
    const frozenMenu=registerMenuDefinition.parse(source.definition),expected=quoteTicket(frozenMenu,input.replacement);
    if(expected.totalCents!==input.expectedTotalCents||hashCorrection(original.input)===hashCorrection(input.replacement))throw correUnavailable();
    // Void the original only inside the same native admission transaction. This releases any original cap admission
    // from its active count; a sold-out/cap/recipe/stop rejection of the new ticket rolls the void back.
    const voided=(await tx.execute<{voidedAt:Date|string}>(sql`UPDATE food_register_orders SET voided_at=statement_timestamp(),void_reason=${supersededReason(commandId,input.reason)},
      void_actor_id=${s.actor},version=version+1,updated_at=statement_timestamp() WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND id=${order}
      AND version=${input.expectedVersion} AND voided_at IS NULL AND remaining_cents=total_cents RETURNING voided_at AS "voidedAt"`)).rows[0];
    if(!voided)throw correUnavailable();
    const replacement=await createOrderInTransaction(tx,s,commandId,input.replacement);
    if(!replacement.created||replacement.value.quote.totalCents!==input.expectedTotalCents||replacement.value.version!==1)throw correConflict();
    const saved=replacementData.parse({originalId:order,stationId:source.stationId,drawerId:s.drawer,actorId:s.actor,expectedVersion:input.expectedVersion,
      replacementId:commandId,replacementTotalCents:input.expectedTotalCents,inputHash:hashCorrection(input.replacement),reason:input.reason,voidedAt:new Date(voided.voidedAt).toISOString()});
    const journal=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${commandId},${s.tenant},${s.actor},'food-truck-ops',${correctionKind},'Private held-ticket correction','replaced',${JSON.stringify(saved)}::jsonb,1) ON CONFLICT(id) DO NOTHING RETURNING id`);
    if(journal.rows.length!==1)throw correConflict();return {created:true,value:{state:'replaced' as const,...saved}};
  });
}
/** Fence an uncertain, absent replacement command under the native drawer lock. A delayed request using that command can never void the original afterward. */
export async function cancelRegisterCorrection(s:Scope,order:string,commandId:string,expectedVersion:number){
  return db.transaction(async tx=>{
    const source=await loadCorrectionSource(tx,s,order,true);
    const replaced=await readReplacement(tx,s,source);if(replaced)return replaced;
    const previous=await commandRow(tx,s,commandId);
    if(previous){const d=parseCorrection(s,previous,source);if(previous.status!=='cancelled'||d.expectedVersion!==expectedVersion)throw correConflict();return {state:'cancelled' as const,commandId,...d};}
    const data=correctionData.parse({originalId:order,stationId:source.stationId,drawerId:s.drawer,actorId:s.actor,expectedVersion});
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${commandId},${s.tenant},${s.actor},'food-truck-ops',${correctionKind},'Private held-ticket correction cancellation','cancelled',${JSON.stringify(data)}::jsonb,1) ON CONFLICT(id) DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw correConflict();return {state:'cancelled' as const,commandId,...data};
  });
}
