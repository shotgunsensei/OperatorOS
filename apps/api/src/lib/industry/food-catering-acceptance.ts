import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodCatering,FoodCateringError} from './food-catering.js';

export const cateringAcceptance=z.object({
  sourceRef:z.string().regex(/^[A-Z0-9][A-Z0-9-]{7,39}$/),
  receivedAt:z.string().regex(/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value=>{
    const d=new Date(value);return !Number.isNaN(d.valueOf())&&d.toISOString()===value;
  }),
  term:z.literal('as_quoted_no_changes'),approvedSubtotalCents:z.number().int().min(1).max(100000000),
  managerAttested:z.literal(true),
}).strict();
type Input=z.infer<typeof cateringAcceptance>;
type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Row=Omit<Input,'managerAttested'|'receivedAt'>&{receivedAt:string|Date;recordedAt:string|Date;attestedBy:string|null;commandId:string;quoteId:string};
const projection=sql`quote_id AS "quoteId",command_id AS "commandId",source_ref AS "sourceRef",term,
  approved_subtotal_cents AS "approvedSubtotalCents",received_at AS "receivedAt",
  recorded_at AS "recordedAt",attested_by AS "attestedBy"`;
const iso=(value:string|Date)=>new Date(value).toISOString();
const view=(row:Row)=>({...row,receivedAt:iso(row.receivedAt),recordedAt:iso(row.recordedAt)});
const missing=()=>new FoodCateringError('CATERING_UNAVAILABLE');
const conflict=()=>new FoodCateringError('CATERING_ACCEPTANCE_CONFLICT');
export async function readCateringAcceptance(s:Scope) {
  return db.transaction(async tx=>{
    await authorizeFoodCatering(tx,s);
    const quote=await tx.execute(sql`SELECT 1 FROM food_catering_quotes WHERE tenant_id=${s.tenant}
      AND inquiry_id=${s.inquiry}::uuid AND command_id=${s.quote}::uuid`);
    if(!quote.rows.length)throw missing();
    const prior=(await tx.execute<Row>(sql`SELECT ${projection} FROM food_catering_acceptance
      WHERE tenant_id=${s.tenant} AND quote_id=${s.quote}::uuid`)).rows[0];
    return {evidence:prior?view(prior):null};
  });
}
export async function recordCateringAcceptance(s:Scope,command:string,input:Input) {
  return db.transaction(async tx=>{
    await authorizeFoodCatering(tx,s);
    const quote=(await tx.execute<{subtotal:number}>(sql`SELECT subtotal_cents AS subtotal
      FROM food_catering_quotes WHERE tenant_id=${s.tenant} AND inquiry_id=${s.inquiry}::uuid
        AND command_id=${s.quote}::uuid FOR NO KEY UPDATE`)).rows[0];
    if(!quote)throw missing();
    const prior=(await tx.execute<Row>(sql`SELECT ${projection} FROM food_catering_acceptance
      WHERE tenant_id=${s.tenant} AND quote_id=${s.quote}::uuid`)).rows[0];
    if(prior){
      if(prior.commandId!==command||prior.attestedBy!==s.actor||prior.sourceRef!==input.sourceRef||prior.term!==input.term
        ||prior.approvedSubtotalCents!==input.approvedSubtotalCents||iso(prior.receivedAt)!==input.receivedAt)throw conflict();
      return {created:false,value:view(prior)};
    }
    if(quote.subtotal!==input.approvedSubtotalCents)throw conflict();
    const allowed=(await tx.execute<{valid:boolean}>(sql`SELECT
      ${input.receivedAt}::timestamptz>=q.approved_at AND ${input.receivedAt}::timestamptz<=statement_timestamp()
        AND i.service_at>statement_timestamp() AND ${input.receivedAt}::timestamptz<i.service_at AS valid
      FROM food_catering_quotes q JOIN food_catering_inquiries i ON i.tenant_id=q.tenant_id AND i.id=q.inquiry_id
      WHERE q.tenant_id=${s.tenant} AND q.command_id=${s.quote}::uuid`)).rows[0]?.valid;
    if(!allowed)throw new FoodCateringError('CATERING_ACCEPTANCE_TIME');
    const saved=(await tx.execute<Row>(sql`INSERT INTO food_catering_acceptance AS a
      (tenant_id,quote_id,command_id,source_ref,received_at,term,approved_subtotal_cents,attested_by)
      VALUES(${s.tenant},${s.quote}::uuid,${command}::uuid,${input.sourceRef},${input.receivedAt}::timestamptz,${input.term},
        ${quote.subtotal},${s.actor}) ON CONFLICT DO NOTHING RETURNING ${projection}`)).rows[0];
    if(!saved)throw conflict();
    return {created:true,value:view(saved)};
  });
}
