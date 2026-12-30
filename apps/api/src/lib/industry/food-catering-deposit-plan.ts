import type {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {isCateringQuoteWithdrawn,authorizeFoodCatering,FoodCateringError} from './food-catering.js';
import {cateringApproval,cateringSubtotal} from './food-catering-shape.js';

type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const cents=z.number().int().min(1).max(100000000);
const utc=z.string().regex(/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/).refine(value=>{
  const day=new Date(value);return Number.isFinite(day.valueOf())&&day.toISOString()===value;
});
export const cateringDepositPlanInput=z.object({expectedRevision:z.number().int().min(0).max(2147483646),
  expectedSubtotalCents:cents,depositTargetCents:cents,dueAt:utc,reference:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),
  reviewOnly:z.literal(true)}).strict();
type Input=z.infer<typeof cateringDepositPlanInput>;
type Stored={revision:number;actor:string|null;commandId:string;quoteId:string;quoteSubtotalCents:number;depositTargetCents:number;
  dueAt:Date|string;recordedAt:Date|string;reference:string};
const iso=(x:Date|string)=>new Date(x).toISOString();
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND quote_id=${s.quote}::uuid`;
const columns=sql`revision,actor_id AS actor,command_id AS "commandId",quote_id AS "quoteId",quote_subtotal_cents AS "quoteSubtotalCents",
  deposit_target_cents AS "depositTargetCents",due_at AS "dueAt",recorded_at AS "recordedAt",reference`;
export class CateringDepositPlanError extends Error{
  constructor(readonly code:'DEPOSIT_PLAN_NOT_FOUND'|'DEPOSIT_PLAN_CHANGED'|'DEPOSIT_PLAN_CONFLICT'|'DEPOSIT_PLAN_DUE'){super(code);}
}
const fail=(code:CateringDepositPlanError['code'])=>new CateringDepositPlanError(code);
const wire=({actor:_,commandId:__,...row}:Stored)=>({...row,dueAt:iso(row.dueAt),recordedAt:iso(row.recordedAt),
  postTargetSubtotalCents:row.quoteSubtotalCents-row.depositTargetCents});

export async function ensureFoodCateringDepositPlan(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_deposit_plan (
    tenant_id varchar(36) NOT NULL,quote_id uuid NOT NULL,revision integer NOT NULL,command_id uuid NOT NULL,
    quote_subtotal_cents integer NOT NULL,deposit_target_cents integer NOT NULL,due_at timestamptz NOT NULL,
    reference varchar(40) NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,quote_id,revision),UNIQUE(tenant_id,command_id),
    CONSTRAINT food_catering_deposit_plan_quote_fk FOREIGN KEY(tenant_id,quote_id)
      REFERENCES food_catering_quotes(tenant_id,command_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_deposit_plan_values_ck CHECK(revision>0 AND quote_subtotal_cents BETWEEN 1 AND 100000000
      AND deposit_target_cents BETWEEN 1 AND quote_subtotal_cents AND due_at>recorded_at
      AND reference ~ '^[A-Z0-9][A-Z0-9-]{5,39}$')
  )`);
}
export async function verifyFoodCateringDepositPlan(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{valid:boolean}>(`SELECT count(*)=5 AS valid FROM pg_constraint
    WHERE conrelid=to_regclass('public.food_catering_deposit_plan') AND convalidated
      AND ((contype='p' AND conname='food_catering_deposit_plan_pkey')
        OR (contype='u' AND conname='food_catering_deposit_plan_tenant_id_command_id_key')
        OR (contype='f' AND conname='food_catering_deposit_plan_actor_id_fkey' AND confrelid=to_regclass('public.users'))
        OR (contype='f' AND conname='food_catering_deposit_plan_quote_fk' AND confrelid=to_regclass('public.food_catering_quotes'))
        OR (contype='c' AND conname='food_catering_deposit_plan_values_ck'))`);
  if(!result.rows[0]?.valid)throw new Error('Catering deposit planning schema incomplete');
}
async function quote(tx:Tx,s:Scope,write:boolean){
  try{await authorizeFoodCatering(tx,s);}catch(e){if(e instanceof FoodCateringError)throw fail('DEPOSIT_PLAN_NOT_FOUND');throw e;}
  const row=(await tx.execute<{subtotal:number;lines:unknown;prepDue:Date|string;serviceAt:Date|string;asOf:Date|string}>(sql`
    SELECT q.subtotal_cents AS subtotal,q.line_snapshot AS lines,q.prep_due_at AS "prepDue",i.service_at AS "serviceAt",
      statement_timestamp() AS "asOf" FROM food_catering_quotes q
    JOIN food_catering_inquiries i ON i.tenant_id=q.tenant_id AND i.id=q.inquiry_id
    WHERE q.tenant_id=${s.tenant} AND q.inquiry_id=${s.inquiry}::uuid AND q.command_id=${s.quote}::uuid
    ${write?sql`FOR NO KEY UPDATE OF q`:sql``}`)).rows[0];
  if(!row||await isCateringQuoteWithdrawn(tx,s.tenant,s.quote))throw fail('DEPOSIT_PLAN_NOT_FOUND');
  const approval=cateringApproval.parse({requestId:s.quote,prepDueAt:iso(row.prepDue),managerApproved:true,lines:row.lines});
  if(cateringSubtotal(approval.lines)!==row.subtotal)throw fail('DEPOSIT_PLAN_CHANGED');
  return row;
}
export async function readCateringDepositPlan(s:Scope){
  return db.transaction(async tx=>{
    const q=await quote(tx,s,false), asOf=iso(q.asOf);
    const rows=(await tx.execute<Stored>(sql`SELECT ${columns} FROM food_catering_deposit_plan
      WHERE ${scope(s)} ORDER BY revision DESC LIMIT 6`)).rows;
    const current=rows[0]?wire(rows[0]):null;
    if(current&&current.quoteSubtotalCents!==q.subtotal)throw fail('DEPOSIT_PLAN_CHANGED');
    return {quoteId:s.quote,quoteSubtotalCents:q.subtotal,serviceAt:iso(q.serviceAt),asOf,
      status:!current?'not_reviewed' as const:current.dueAt<=asOf?'target_passed' as const:'planning_only' as const,
      plan:current,priorRevisions:rows.slice(1).map(wire),recordedReceivedCents:null,actualOutstandingCents:null};
  });
}
export async function recordCateringDepositPlan(s:Scope,key:string,input:Input){
  return db.transaction(async tx=>{
    const q=await quote(tx,s,true);
    const prior=(await tx.execute<Stored>(sql`SELECT ${columns} FROM food_catering_deposit_plan
      WHERE ${scope(s)} AND command_id=${key}::uuid`)).rows[0];
    if(prior){
      if(prior.actor!==s.actor||prior.quoteSubtotalCents!==input.expectedSubtotalCents||prior.depositTargetCents!==input.depositTargetCents||
        prior.revision!==input.expectedRevision+1||iso(prior.dueAt)!==input.dueAt||prior.reference!==input.reference)throw fail('DEPOSIT_PLAN_CONFLICT');
      return {created:false,value:wire(prior)};
    }
    // Freeze the exact target once independently observed external receipt evidence exists.
    if((await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
      AND item_type='private_food_catering_deposit_receipt_v1' AND data->>'quoteId'=${s.quote} AND deleted_at IS NULL LIMIT 1`)).rows.length)
      throw fail('DEPOSIT_PLAN_CHANGED');
    const current=(await tx.execute<{revision:number}>(sql`SELECT revision FROM food_catering_deposit_plan WHERE ${scope(s)}
      ORDER BY revision DESC LIMIT 1`)).rows[0];
    if((current?.revision??0)!==input.expectedRevision||q.subtotal!==input.expectedSubtotalCents||
      input.depositTargetCents>q.subtotal)throw fail('DEPOSIT_PLAN_CHANGED');
    const saved=(await tx.execute<Stored>(sql`INSERT INTO food_catering_deposit_plan
      (tenant_id,quote_id,revision,command_id,quote_subtotal_cents,deposit_target_cents,due_at,reference,actor_id)
      SELECT ${s.tenant},${s.quote}::uuid,${input.expectedRevision+1},${key}::uuid,${q.subtotal},${input.depositTargetCents},
        ${input.dueAt}::timestamptz,${input.reference},${s.actor}
      WHERE ${input.dueAt}::timestamptz>statement_timestamp() AND ${input.dueAt}::timestamptz<${iso(q.serviceAt)}::timestamptz
      ON CONFLICT DO NOTHING RETURNING ${columns}`)).rows[0];
    if(!saved){
      if((await tx.execute<{valid:boolean}>(sql`SELECT ${input.dueAt}::timestamptz>statement_timestamp()
        AND ${input.dueAt}::timestamptz<${iso(q.serviceAt)}::timestamptz AS valid`)).rows[0]?.valid===false)throw fail('DEPOSIT_PLAN_DUE');
      throw fail('DEPOSIT_PLAN_CONFLICT');
    }
    return {created:true,value:wire(saved)};
  });
}
