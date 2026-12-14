import type {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';

const cents=z.number().int().min(0).max(999_999_999);
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>{
  const d=new Date(v+'T00:00:00.000Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===v;
});
export const cashRefundSplitInput=z.object({
  expectedRefundCents:cents.min(1),itemsCents:cents,taxCents:cents,tipCents:cents,sourceDate:day,
  sourceRef:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),evidenceConfirmed:z.literal(true),
}).strict();
type Input=z.infer<typeof cashRefundSplitInput>;
type Scope={tenant:string;station:string;drawer:string;actor:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Exact={itemsCents:number;taxCents:number;tipCents:number};
type Entry=Exact&{refundId:string;commandId:string;actor:string|null;recordedAt:Date|string;sourceDate:string;sourceRef:string;amountCents:number};
const wire=({actor:_,commandId:__,...e}:Entry)=>({...e,recordedAt:new Date(e.recordedAt).toISOString()});
export class CashRefundSplitError extends Error{
  constructor(readonly code:'REFUND_SPLIT_NOT_FOUND'|'REFUND_SPLIT_UNVERIFIED'|'REFUND_SPLIT_CHANGED'|'REFUND_SPLIT_EXCEEDS'|'REFUND_SPLIT_CONFLICT'){super(code);}
}
const fail=(code:CashRefundSplitError['code'])=>new CashRefundSplitError(code);

export async function ensureFoodCashRefundSplit(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_cash_refund_splits (
    tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,refund_id uuid NOT NULL,command_id uuid NOT NULL,
    receipt_id varchar(36) NOT NULL,amount_cents integer NOT NULL,items_cents integer NOT NULL,tax_cents integer NOT NULL,tip_cents integer NOT NULL,
    source_ref varchar(40) NOT NULL,source_date date NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    CONSTRAINT fcrs_pk PRIMARY KEY(tenant_id,drawer_id,refund_id), CONSTRAINT fcrs_command_uq UNIQUE(tenant_id,command_id),
    CONSTRAINT fcrs_refund_fk FOREIGN KEY(tenant_id,drawer_id,refund_id)
      REFERENCES food_register_cash_refunds(tenant_id,drawer_id,operation_id) ON DELETE CASCADE,
    CONSTRAINT fcrs_amounts_ck CHECK(amount_cents BETWEEN 1 AND 999999999 AND items_cents>=0 AND tax_cents>=0 AND tip_cents>=0
      AND items_cents::bigint+tax_cents+tip_cents=amount_cents AND source_ref ~ '^[A-Z0-9][A-Z0-9-]{5,39}$'
      AND source_date<=(recorded_at AT TIME ZONE 'UTC')::date)
  )`);
}
export async function verifyFoodCashRefundSplit(pool:Pick<Pool,'query'>=databasePool){
  const x=await pool.query<{ok:boolean}>(`SELECT (SELECT count(*)=5 FROM pg_constraint
    WHERE conrelid=to_regclass('food_cash_refund_splits') AND convalidated AND contype IN ('p','u','f','c'))
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conname='fcrs_refund_fk' AND convalidated
      AND conrelid=to_regclass('food_cash_refund_splits') AND confrelid=to_regclass('food_register_cash_refunds') AND confdeltype='c') AS ok`);
  if(!x.rows[0]?.ok)throw new Error('Cash refund evidence schema incomplete');
}
async function verifyManager(tx:Tx,s:Scope,lock:boolean){
  if(!s.manager)throw fail('REFUND_SPLIT_NOT_FOUND');
  const d=(await tx.execute<{role:string}>(sql`SELECT m.role FROM food_register_drawers d
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id=${s.station}
      AND m.role IN ('owner','admin','member') ${lock?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!d)throw fail('REFUND_SPLIT_NOT_FOUND');
  if(d.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw fail('REFUND_SPLIT_NOT_FOUND');
}
const quoteShape=z.object({totalCents:cents,subtotalCents:cents,taxCents:cents,tipCents:cents,discountCents:cents.optional()});
async function basis(tx:Tx,s:Scope,receipt:string,refund:string){
  const rows=(await tx.execute<{amountCents:number;quote:unknown;total:number;paid:string;refundTotal:string;refundCount:number;
    finalCount:string;timingOk:boolean;issuedDay:string;today:string}>(sql`
    SELECT r.amount_cents AS "amountCents",p.receipt_quote AS quote,o.total_cents AS total,c.paid,c.final_count AS "finalCount",
      x.amount AS "refundTotal",x.entries AS "refundCount",r.recorded_at>=p.posted_at AS "timingOk",
      to_char(p.posted_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "issuedDay",
      to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today
    FROM food_register_cash_refunds r JOIN food_register_cash_postings p
      ON p.tenant_id=r.tenant_id AND p.drawer_id=r.drawer_id AND p.receipt_id=r.receipt_id
    JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    CROSS JOIN LATERAL(SELECT sum(k.applied_cents)::text AS paid,(count(*) FILTER(WHERE k.receipt_id IS NOT NULL))::text AS final_count
      FROM food_register_cash_postings k WHERE k.tenant_id=o.tenant_id AND k.drawer_id=o.drawer_id AND k.order_id=o.id) c
    CROSS JOIN LATERAL(SELECT sum(z.amount_cents)::text AS amount,count(*)::int AS entries FROM food_register_cash_refunds z
      WHERE z.tenant_id=r.tenant_id AND z.drawer_id=r.drawer_id AND z.receipt_id=r.receipt_id) x
    WHERE r.tenant_id=${s.tenant} AND r.drawer_id=${s.drawer} AND r.receipt_id=${receipt} AND r.operation_id=${refund}::uuid
      AND o.station_id=${s.station} AND o.voided_at IS NULL AND o.remaining_cents=0 AND o.menu_id IS NOT NULL LIMIT 2`)).rows;
  if(rows.length!==1)throw fail('REFUND_SPLIT_NOT_FOUND');
  const x=rows[0],q=quoteShape.safeParse(x.quote);
  if(!q.success||!x.timingOk||x.finalCount!=='1'||x.paid!==String(x.total)||q.data.totalCents!==x.total||
    !/^\d{1,10}$/.test(x.refundTotal)||Number(x.refundTotal)>x.total||x.amountCents<1||x.amountCents>Number(x.refundTotal))
    throw fail('REFUND_SPLIT_UNVERIFIED');
  const itemsCents=q.data.subtotalCents-(q.data.discountCents??0);
  const original={itemsCents,taxCents:q.data.taxCents,tipCents:q.data.tipCents};
  if(itemsCents<0||itemsCents+original.taxCents+original.tipCents!==x.total)throw fail('REFUND_SPLIT_UNVERIFIED');
  return {...x,original};
}
const cols=sql`f.refund_id AS "refundId",f.command_id AS "commandId",f.amount_cents AS "amountCents",f.items_cents AS "itemsCents",
  f.tax_cents AS "taxCents",f.tip_cents AS "tipCents",to_char(f.source_date,'YYYY-MM-DD') AS "sourceDate",
  f.source_ref AS "sourceRef",f.actor_id AS actor,f.recorded_at AS "recordedAt"`;
async function entries(tx:Tx,s:Scope,receipt:string){
  const rows=(await tx.execute<Entry & {matches:boolean}>(sql`SELECT ${cols},r.amount_cents=f.amount_cents AND r.receipt_id=f.receipt_id AS matches
    FROM food_cash_refund_splits f JOIN food_register_cash_refunds r
      ON r.tenant_id=f.tenant_id AND r.drawer_id=f.drawer_id AND r.operation_id=f.refund_id
    WHERE f.tenant_id=${s.tenant} AND f.drawer_id=${s.drawer} AND (f.receipt_id=${receipt} OR r.receipt_id=${receipt}) LIMIT 101`)).rows;
  if(rows.length>100||rows.some(x=>!x.matches))throw fail('REFUND_SPLIT_UNVERIFIED');
  return rows.map(({matches:_,...row})=>row);
}
const details=(rows:Entry[])=>rows.reduce((sum,r)=>({itemsCents:sum.itemsCents+r.itemsCents,taxCents:sum.taxCents+r.taxCents,
  tipCents:sum.tipCents+r.tipCents}),{itemsCents:0,taxCents:0,tipCents:0});
const over=(x:Exact,cap:Exact)=>x.itemsCents>cap.itemsCents||x.taxCents>cap.taxCents||x.tipCents>cap.tipCents;
export async function readCashRefundSplit(s:Scope,receipt:string,refund:string){
  return db.transaction(async tx=>{
    await verifyManager(tx,s,false);
    const x=await basis(tx,s,receipt,refund),all=await entries(tx,s,receipt),classified=details(all);
    if(over(classified,x.original)||all.length>x.refundCount)throw fail('REFUND_SPLIT_UNVERIFIED');
    const current=all.find(r=>r.refundId===refund);
    return {receiptId:receipt,refundId:refund,amountCents:x.amountCents,original:x.original,classifiedCount:all.length,
      refundCount:x.refundCount,allRefundCategories:all.length===x.refundCount?classified:null,split:current?wire(current):null,
      evidenceOnly:true as const};
  });
}
export async function recordCashRefundSplit(s:Scope,receipt:string,refund:string,key:string,input:Input){
  return db.transaction(async tx=>{
    await verifyManager(tx,s,true);
    const x=await basis(tx,s,receipt,refund),all=await entries(tx,s,receipt);
    const previous=all.find(r=>r.refundId===refund);
    if(previous){
      if(previous.commandId!==key||previous.actor!==s.actor||previous.amountCents!==input.expectedRefundCents||
        previous.itemsCents!==input.itemsCents||previous.taxCents!==input.taxCents||previous.tipCents!==input.tipCents||
        previous.sourceDate!==input.sourceDate||previous.sourceRef!==input.sourceRef)throw fail('REFUND_SPLIT_CONFLICT');
      return {created:false,value:wire(previous)};
    }
    if(input.expectedRefundCents!==x.amountCents||input.sourceDate<x.issuedDay||input.sourceDate>x.today||
      input.itemsCents+input.taxCents+input.tipCents!==x.amountCents)throw fail('REFUND_SPLIT_CHANGED');
    const used=details(all);
    if(over(used,x.original)||all.length>=100)throw fail('REFUND_SPLIT_UNVERIFIED');
    if(over({itemsCents:used.itemsCents+input.itemsCents,taxCents:used.taxCents+input.taxCents,tipCents:used.tipCents+input.tipCents},x.original))
      throw fail('REFUND_SPLIT_EXCEEDS');
    const saved=(await tx.execute<Entry>(sql`INSERT INTO food_cash_refund_splits AS f
      (tenant_id,drawer_id,refund_id,command_id,receipt_id,amount_cents,items_cents,tax_cents,tip_cents,source_ref,source_date,actor_id)
      VALUES(${s.tenant},${s.drawer},${refund}::uuid,${key}::uuid,${receipt},${x.amountCents},${input.itemsCents},
        ${input.taxCents},${input.tipCents},${input.sourceRef},${input.sourceDate}::date,${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${cols}`)).rows[0];
    if(!saved)throw fail('REFUND_SPLIT_CONFLICT');
    return {created:true,value:wire(saved)};
  });
}
