import type {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {isCateringQuoteWithdrawn,authorizeFoodCatering,FoodCateringError} from './food-catering.js';
import {cateringApproval} from './food-catering-shape.js';

type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const cents=z.number().int().min(0).max(100000000).nullable();
export const cateringCostInput=z.object({
  expectedRevision:z.number().int().min(0).max(2147483646),plannedQty:z.number().int().min(1).max(5000),
  laborCents:cents,materialCents:cents,sourceRef:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),
  sourceDate:z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
    const d=new Date(value+'T00:00:00.000Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===value;
  }),estimateOnly:z.literal(true),
}).strict().refine(x=>x.laborCents!==null||x.materialCents!==null);
type Input=z.infer<typeof cateringCostInput>;
type Stored=Omit<Input,'expectedRevision'|'estimateOnly'>&{lineNo:number;revision:number;commandId:string;actorId:string|null;recordedAt:Date|string};
export class CateringCostError extends Error{
  constructor(readonly code:'COST_NOT_FOUND'|'COST_CHANGED'|'COST_CONFLICT'){super(code);}
}
const fail=(code:CateringCostError['code'])=>new CateringCostError(code);
const basis=(s:Scope)=>sql`tenant_id=${s.tenant} AND quote_id=${s.quote}::uuid`;
const columns=sql`line_no AS "lineNo",revision,command_id AS "commandId",planned_qty AS "plannedQty",
  labor_cents AS "laborCents",material_cents AS "materialCents",source_ref AS "sourceRef",
  source_date::text AS "sourceDate",actor_id AS "actorId",recorded_at AS "recordedAt"`;
const view=({actorId:_,commandId:__,...row}:Stored)=>({...row,recordedAt:new Date(row.recordedAt).toISOString()});

export async function ensureFoodCateringCostPlan(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_cost_estimates (
    tenant_id varchar(36) NOT NULL,quote_id uuid NOT NULL,line_no smallint NOT NULL,revision integer NOT NULL,
    command_id uuid NOT NULL,planned_qty integer NOT NULL,labor_cents integer,material_cents integer,
    source_ref varchar(40) NOT NULL,source_date date NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,quote_id,line_no,revision),UNIQUE(tenant_id,command_id),
    CONSTRAINT food_catering_cost_quote_fk FOREIGN KEY(tenant_id,quote_id)
      REFERENCES food_catering_quotes(tenant_id,command_id) ON DELETE CASCADE,
    CONSTRAINT food_catering_cost_facts_ck CHECK(line_no BETWEEN 1 AND 20 AND revision>0 AND planned_qty BETWEEN 1 AND 5000
      AND (labor_cents IS NOT NULL OR material_cents IS NOT NULL)
      AND (labor_cents IS NULL OR labor_cents BETWEEN 0 AND 100000000)
      AND (material_cents IS NULL OR material_cents BETWEEN 0 AND 100000000)
      AND source_ref ~ '^[A-Z0-9][A-Z0-9-]{5,39}$' AND source_date<=(recorded_at AT TIME ZONE 'UTC')::date)
  )`);
}
export async function verifyFoodCateringCostPlan(pool:Pick<Pool,'query'>=databasePool){
  const r=await pool.query<{valid:boolean}>(`SELECT count(*)=5 AS valid FROM pg_constraint
    WHERE conrelid=to_regclass('food_catering_cost_estimates') AND convalidated AND contype IN ('p','u','f','c')
      AND conname IN ('food_catering_cost_estimates_pkey','food_catering_cost_estimates_tenant_id_command_id_key',
       'food_catering_cost_estimates_actor_id_fkey','food_catering_cost_quote_fk','food_catering_cost_facts_ck')`);
  if(!r.rows[0]?.valid)throw new Error('Catering estimate worksheet schema incomplete');
}
async function quote(tx:Tx,s:Scope,write:boolean){
  try{await authorizeFoodCatering(tx,s);}catch(e){if(e instanceof FoodCateringError)throw fail('COST_NOT_FOUND');throw e;}
  const row=(await tx.execute<{lines:unknown;dueAt:string|Date;today:string}>(sql`
    SELECT line_snapshot AS lines,prep_due_at AS "dueAt",(statement_timestamp() AT TIME ZONE 'UTC')::date::text AS today
    FROM food_catering_quotes WHERE tenant_id=${s.tenant} AND inquiry_id=${s.inquiry}::uuid AND command_id=${s.quote}::uuid
    ${write?sql`FOR NO KEY UPDATE`:sql``}`)).rows[0];
  if(!row||await isCateringQuoteWithdrawn(tx,s.tenant,s.quote))throw fail('COST_NOT_FOUND');
  const known=cateringApproval.parse({requestId:s.quote,prepDueAt:new Date(row.dueAt).toISOString(),managerApproved:true,lines:row.lines});
  return {lines:known.lines,today:row.today};
}
export async function readCateringCostPlan(s:Scope){
  return db.transaction(async tx=>{
    const q=await quote(tx,s,false);
    const rows=(await tx.execute<Stored>(sql`SELECT DISTINCT ON(line_no) ${columns}
      FROM food_catering_cost_estimates WHERE ${basis(s)} ORDER BY line_no,revision DESC`)).rows;
    const by=new Map(rows.map(x=>[x.lineNo,view(x)]));
    const lines=q.lines.map((x,i)=>({lineNo:i+1,item:x.item,quantity:x.quantity,estimate:by.get(i+1)??null}));
    const complete=lines.every(x=>x.estimate?.laborCents!=null&&x.estimate?.materialCents!=null);
    const totals=complete?lines.reduce((total,x)=>({laborCents:total.laborCents+x.estimate!.laborCents!,
      materialCents:total.materialCents+x.estimate!.materialCents!}),{laborCents:0,materialCents:0}):null;
    return {lines,totals};
  });
}
export async function recordCateringCostPlan(s:Scope,lineNo:number,key:string,input:Input){
  return db.transaction(async tx=>{
    const q=await quote(tx,s,true);
    const line=q.lines[lineNo-1];
    if(!line)throw fail('COST_NOT_FOUND');
    const old=(await tx.execute<Stored>(sql`SELECT ${columns} FROM food_catering_cost_estimates
      WHERE ${basis(s)} AND command_id=${key}::uuid`)).rows[0];
    if(old){
      if(old.actorId!==s.actor||old.lineNo!==lineNo||old.revision!==input.expectedRevision+1||
        old.plannedQty!==input.plannedQty||old.laborCents!==input.laborCents||old.materialCents!==input.materialCents||
        old.sourceRef!==input.sourceRef||old.sourceDate!==input.sourceDate)throw fail('COST_CONFLICT');
      return {created:false,value:view(old)};
    }
    const latest=(await tx.execute<{revision:number}>(sql`SELECT revision FROM food_catering_cost_estimates WHERE ${basis(s)}
      AND line_no=${lineNo} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if(input.plannedQty!==line.quantity||input.sourceDate>q.today||(latest?.revision??0)!==input.expectedRevision)
      throw fail('COST_CHANGED');
    const saved=(await tx.execute<Stored>(sql`INSERT INTO food_catering_cost_estimates
      (tenant_id,quote_id,line_no,revision,command_id,planned_qty,labor_cents,material_cents,source_ref,source_date,actor_id)
      VALUES(${s.tenant},${s.quote}::uuid,${lineNo},${input.expectedRevision+1},${key}::uuid,${input.plannedQty},
        ${input.laborCents},${input.materialCents},${input.sourceRef},${input.sourceDate}::date,${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${columns}`)).rows[0];
    if(!saved)throw fail('COST_CONFLICT');
    return {created:true,value:view(saved)};
  });
}
