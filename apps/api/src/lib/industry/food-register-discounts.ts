import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { discountLimit,frozenCompIndex,frozenRegisterComp,frozenRegisterCompLines,frozenRegisterDiscount,MAX_REGISTER_DISCOUNT_CENTS,readDiscountableRegisterQuote } from './food-register-discount-quote.js';

type Scope={tenant:string;actor:string;drawer:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const evidence=z.object({
  expectedVersion:z.number().int().min(1).max(2147483646),
  reason:z.string().trim().min(1).max(240).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),
}).strict();
export const registerDiscountInput=z.union([
  evidence.extend({amountCents:z.number().int().min(1).max(MAX_REGISTER_DISCOUNT_CENTS)}),
  evidence.extend({compLineIndex:z.number().int().min(0).max(49)}),
]);
type Command=z.infer<typeof registerDiscountInput>;
type ErrorCode='REGISTER_DISCOUNT_NOT_FOUND'|'REGISTER_DISCOUNT_CONFLICT'|'REGISTER_DISCOUNT_TENDER_PRESENT'|
  'REGISTER_DISCOUNT_OFFLINE_PENDING'|'REGISTER_DISCOUNT_DRAWER_CLOSED'|'REGISTER_DISCOUNT_VOIDED'|
  'REGISTER_DISCOUNT_ALREADY_APPROVED'|'REGISTER_DISCOUNT_PRICE_CHANGED'|'REGISTER_DISCOUNT_LIMIT'|'REGISTER_DISCOUNT_QUOTE_INVALID'|'REGISTER_COMP_LINE_INVALID';
export class RegisterDiscountError extends Error {
  constructor(readonly code:ErrorCode){super(code);}
}
const unavailable=()=>new RegisterDiscountError('REGISTER_DISCOUNT_NOT_FOUND');
type Drawer={stationId:string;closed:boolean;role:string};
type Audit=z.infer<typeof evidence> & {id:string;orderId:string;actorId:string|null;approvedAt:Date|string;
  amountCents:number;originalQuote:unknown;discountedQuote:unknown};
type Held={orderId:string;version:number;quote:unknown;remainingCents:number;totalCents:number;voided:boolean};
const auditColumns=sql`operation_id AS id,order_id AS "orderId",actor_id AS "actorId",approved_at AS "approvedAt",
  original_version AS "expectedVersion",amount_cents AS "amountCents",reason,
  original_quote AS "originalQuote",discounted_quote AS "discountedQuote"`;
const auditValue=(row:Audit)=>({...row,approvedAt:new Date(row.approvedAt).toISOString(),version:row.expectedVersion+1});
const forDrawer=(s:Scope)=>sql`tenant_id=${s.tenant} AND drawer_id=${s.drawer}`;

async function authorize(tx:Tx,s:Scope,write:boolean){
  // Cash, close, void and offline enrollment share the drawer-first order.
  const chosen=(await tx.execute<Drawer>(sql`SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS closed,m.role
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL AND m.role IN ('owner','admin','member')
    ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!chosen)throw unavailable();
  if(!['owner','admin'].includes(chosen.role)){
    const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a
      JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
      FOR SHARE OF a`);
    if(!grant.rows.length)throw unavailable();
  }
  return chosen;
}

export async function approveRegisterDiscount(s:Scope,order:string,id:string,input:Command){
  return db.transaction(async tx=>{
    const drawer=await authorize(tx,s,true);
    const prior=(await tx.execute<Audit>(sql`SELECT ${auditColumns} FROM food_register_order_discounts
      WHERE ${forDrawer(s)} AND operation_id=${id}::uuid`)).rows[0];
    if(prior){
      if(prior.orderId!==order||prior.actorId!==s.actor||prior.expectedVersion!==input.expectedVersion||
        prior.reason!==input.reason||('compLineIndex' in input
          ?frozenCompIndex(prior.discountedQuote)!==input.compLineIndex
          :frozenCompIndex(prior.discountedQuote)!==null||prior.amountCents!==input.amountCents))
        throw new RegisterDiscountError('REGISTER_DISCOUNT_CONFLICT');
      return {created:false,value:auditValue(prior)};
    }
    const current=(await tx.execute<Held>(sql`SELECT id AS "orderId",version,quote,remaining_cents AS "remainingCents",
      total_cents AS "totalCents",voided_at IS NOT NULL AS voided FROM food_register_orders
      WHERE ${forDrawer(s)} AND id=${order} AND station_id=${drawer.stationId} AND menu_id IS NOT NULL FOR UPDATE`)).rows[0];
    if(!current)throw unavailable();
    if(drawer.closed)throw new RegisterDiscountError('REGISTER_DISCOUNT_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterDiscountError('REGISTER_DISCOUNT_OFFLINE_PENDING');
    if(current.voided)throw new RegisterDiscountError('REGISTER_DISCOUNT_VOIDED');
    const money=await tx.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE ${forDrawer(s)} AND order_id=${order} LIMIT 1`);
    if(money.rows.length||current.remainingCents===0||current.remainingCents!==current.totalCents)
      throw new RegisterDiscountError('REGISTER_DISCOUNT_TENDER_PRESENT');
    const applied=await tx.execute(sql`SELECT 1 FROM food_register_order_discounts WHERE ${forDrawer(s)} AND order_id=${order}`);
    if(applied.rows.length)throw new RegisterDiscountError('REGISTER_DISCOUNT_ALREADY_APPROVED');
    if(current.version!==input.expectedVersion)throw new RegisterDiscountError('REGISTER_DISCOUNT_PRICE_CHANGED');
    const initial=readDiscountableRegisterQuote(current.quote);
    if(!initial||initial.totalCents!==current.totalCents)throw new RegisterDiscountError('REGISTER_DISCOUNT_QUOTE_INVALID');
    const comp='compLineIndex' in input;
    const adjusted=comp?frozenRegisterComp(initial,input.compLineIndex):frozenRegisterDiscount(initial,input.amountCents);
    if(!adjusted)throw new RegisterDiscountError(comp?'REGISTER_COMP_LINE_INVALID':'REGISTER_DISCOUNT_LIMIT');
    const immutable=JSON.stringify(current.quote), sale=JSON.stringify(adjusted);
    const recorded=(await tx.execute<Audit>(sql`INSERT INTO food_register_order_discounts
      (tenant_id,drawer_id,station_id,order_id,operation_id,actor_id,original_version,amount_cents,reason,original_quote,discounted_quote)
      VALUES (${s.tenant},${s.drawer},${drawer.stationId},${order},${id}::uuid,${s.actor},${input.expectedVersion},
        ${adjusted.discountCents},${input.reason},${immutable}::jsonb,${sale}::jsonb) RETURNING ${auditColumns}`)).rows[0];
    if(!recorded)throw new Error('Register discount approval did not commit');
    const changed=await tx.execute(sql`UPDATE food_register_orders SET total_cents=${adjusted.totalCents},
      remaining_cents=${adjusted.totalCents},quote=${sale}::jsonb,version=version+1,updated_at=statement_timestamp()
      WHERE ${forDrawer(s)} AND id=${order} AND version=${input.expectedVersion} AND voided_at IS NULL
        AND remaining_cents=total_cents RETURNING id`);
    if(changed.rows.length!==1)throw new RegisterDiscountError('REGISTER_DISCOUNT_PRICE_CHANGED');
    return {created:true,value:auditValue(recorded)};
  });
}

export async function readRegisterDiscount(s:Scope,order:string) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const audit=(await tx.execute<Audit>(sql`SELECT ${auditColumns} FROM food_register_order_discounts
      WHERE ${forDrawer(s)} AND order_id=${order}`)).rows[0];
    if(!audit)throw unavailable();
    return auditValue(audit);
  });
}

export async function listDiscountCandidates(s:Scope,after?:string){
  return db.transaction(async tx=>{
    const drawer=await authorize(tx,s,false);
    if(drawer.closed)throw new RegisterDiscountError('REGISTER_DISCOUNT_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterDiscountError('REGISTER_DISCOUNT_OFFLINE_PENDING');
    const cursor=after??null;
    const rows=(await tx.execute<Held>(sql`SELECT o.id AS "orderId",o.version,o.quote,o.total_cents AS "totalCents"
      FROM food_register_orders o WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.station_id=${drawer.stationId}
        AND o.menu_id IS NOT NULL AND o.voided_at IS NULL AND o.remaining_cents=o.total_cents AND o.total_cents>0
        AND (${cursor}::varchar IS NULL OR o.id>${cursor}) AND o.version<2147483647
        AND NOT EXISTS (SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)
        AND NOT EXISTS (SELECT 1 FROM food_register_order_discounts a WHERE a.tenant_id=o.tenant_id AND a.drawer_id=o.drawer_id AND a.order_id=o.id)
      ORDER BY o.id LIMIT 26`)).rows;
    const selected=rows.slice(0,25);
    const tickets=selected.flatMap(row=>{
      const q=readDiscountableRegisterQuote(row.quote);
      if(!q||q.totalCents!==row.totalCents||discountLimit(q.subtotalCents)<=0)return [];
      const compLines=frozenRegisterCompLines(q);
      return [{orderId:row.orderId,version:row.version,subtotalCents:q.subtotalCents,taxCents:q.taxCents,
        totalCents:q.totalCents,limitCents:discountLimit(q.subtotalCents),...(compLines.length?{compLines}:{})}];
    });
    return {tickets,nextCursor:rows.length>25?selected.at(-1)?.orderId??null:null};
  });
}
