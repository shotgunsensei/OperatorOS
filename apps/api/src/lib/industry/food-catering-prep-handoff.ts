import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {findBrief} from './food-catering-readiness.js';
import {cateringId} from './food-catering-shape.js';

type Scope={tenant:string;actor:string;inquiry:string;quote:string};
export const prepHandoffInput=z.object({
  stationId:cateringId,reviewRevision:z.number().int().min(1).max(2147483647),
  readyUnits:z.number().int().min(1).max(5000),shortfall:z.number().int().min(0).max(4999),
  reference:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),internalOnly:z.literal(true),
}).strict();
type Input=z.infer<typeof prepHandoffInput>;
type Saved=Omit<Input,'internalOnly'>&{lineNo:number;stationLabel:string;actorId:string|null;commandId:string;recordedAt:string|Date};
const columns=sql`line_no AS "lineNo",station_id AS "stationId",station_label AS "stationLabel",readiness_revision AS "reviewRevision",
  ready_units AS "readyUnits",shortfall,reference,actor_id AS "actorId",command_id AS "commandId",recorded_at AS "recordedAt"`;
const wire=({actorId:_,commandId:__,...row}:Saved)=>({...row,recordedAt:new Date(row.recordedAt).toISOString()});
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND inquiry_id=${s.inquiry}::uuid AND quote_id=${s.quote}::uuid`;
export class CateringHandoffError extends Error{
  constructor(readonly code:'HANDOFF_NOT_FOUND'|'HANDOFF_CHANGED'|'HANDOFF_INDEPENDENT'|'HANDOFF_CONFLICT'){super(code);}
}
const reject=(code:CateringHandoffError['code'])=>new CateringHandoffError(code);
export async function ensureFoodCateringPrepHandoff(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_catering_prep_handoffs (
    tenant_id varchar(36) NOT NULL,inquiry_id uuid NOT NULL,quote_id uuid NOT NULL,line_no smallint NOT NULL,
    readiness_revision integer NOT NULL,command_id uuid NOT NULL,station_id varchar(36) NOT NULL,station_label varchar(100) NOT NULL,
    ready_units integer NOT NULL,shortfall integer NOT NULL,reference varchar(40) NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,inquiry_id,line_no), UNIQUE(tenant_id,command_id),
    CONSTRAINT food_catering_handoff_review_fk FOREIGN KEY(tenant_id,inquiry_id,line_no,readiness_revision)
      REFERENCES food_catering_prep_reviews(tenant_id,inquiry_id,line_no,revision) ON DELETE CASCADE,
    CONSTRAINT food_catering_handoff_values_ck CHECK(ready_units BETWEEN 1 AND 5000 AND shortfall BETWEEN 0 AND 4999
      AND ready_units+shortfall<=5000 AND reference ~ '^[A-Z0-9][A-Z0-9-]{5,39}$')
  )`);
}
export async function verifyFoodCateringPrepHandoff(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{ok:boolean}>(`SELECT count(*)=5 AS ok FROM pg_constraint
    WHERE conrelid=to_regclass('food_catering_prep_handoffs') AND convalidated AND contype IN ('p','u','f','c')
      AND conname IN ('food_catering_prep_handoffs_pkey','food_catering_prep_handoffs_tenant_id_command_id_key',
       'food_catering_prep_handoffs_actor_id_fkey','food_catering_handoff_review_fk','food_catering_handoff_values_ck')`);
  if(!result.rows[0]?.ok)throw new Error('Food catering handoff schema incomplete');
}
export async function listCateringPrepHandoffs(s:Scope){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,false);
    const rows=(await tx.execute<Saved>(sql`SELECT ${columns} FROM food_catering_prep_handoffs
      WHERE ${scope(s)} ORDER BY line_no`)).rows;
    const reviews=(await tx.execute<{line:number;independent:boolean;state:string;shortfall:number|null}>(sql`SELECT DISTINCT ON(line_no)
      line_no AS line,actor_id IS NOT NULL AND actor_id<>${s.actor} AS independent,state,shortfall
      FROM food_catering_prep_reviews WHERE ${scope(s)} ORDER BY line_no,revision DESC`)).rows;
    const eligible=reviews.filter(r=>r.independent&&(r.state==='ready'||(r.state==='shortage'&&
      (r.shortfall??5000)<(brief.lines.find(l=>l.lineNo===r.line)?.quantity??0)))&&!rows.some(x=>x.lineNo===r.line)).map(r=>r.line);
    return {handoffs:rows.map(wire),eligible};
  });
}
export async function recordCateringPrepHandoff(s:Scope,lineNo:number,commandId:string,input:Input){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,true); // same immutable approved quote row lock as readiness
    const line=brief.lines.find(x=>x.lineNo===lineNo);
    if(!line)throw reject('HANDOFF_NOT_FOUND');
    const prior=(await tx.execute<Saved>(sql`SELECT ${columns} FROM food_catering_prep_handoffs
      WHERE ${scope(s)} AND line_no=${lineNo}`)).rows[0];
    if(prior){
      if(prior.commandId!==commandId||prior.actorId!==s.actor||prior.reviewRevision!==input.reviewRevision||
        prior.stationId!==input.stationId||prior.readyUnits!==input.readyUnits||prior.shortfall!==input.shortfall||prior.reference!==input.reference)
        throw reject('HANDOFF_CONFLICT');
      return {created:false,value:wire(prior)};
    }
    const review=(await tx.execute<{revision:number;state:string;shortfall:number|null;actor:string|null}>(sql`
      SELECT revision,state,shortfall,actor_id AS actor FROM food_catering_prep_reviews
      WHERE ${scope(s)} AND line_no=${lineNo} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if(!review||review.revision!==input.reviewRevision||review.state==='needs_review')throw reject('HANDOFF_CHANGED');
    if(!review.actor||review.actor===s.actor)throw reject('HANDOFF_INDEPENDENT');
    const shortage=review.state==='ready'?0:review.shortfall;
    if(shortage===null||input.shortfall!==shortage||input.readyUnits!==line.quantity-shortage)throw reject('HANDOFF_CHANGED');
    const station=(await tx.execute<{label:string}>(sql`SELECT label FROM food_register_stations
      WHERE tenant_id=${s.tenant} AND id=${input.stationId} FOR SHARE`)).rows[0];
    if(!station)throw reject('HANDOFF_NOT_FOUND');
    const saved=(await tx.execute<Saved>(sql`INSERT INTO food_catering_prep_handoffs
      (tenant_id,inquiry_id,quote_id,line_no,readiness_revision,command_id,station_id,station_label,
        ready_units,shortfall,reference,actor_id)
      VALUES(${s.tenant},${s.inquiry}::uuid,${s.quote}::uuid,${lineNo},${review.revision},${commandId}::uuid,
        ${input.stationId},${station.label},${input.readyUnits},${shortage},${input.reference},${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${columns}`)).rows[0];
    if(!saved)throw reject('HANDOFF_CONFLICT');
    return {created:true,value:wire(saved)};
  });
}

const batchLine=prepHandoffInput.pick({reviewRevision:true,readyUnits:true,shortfall:true}).extend({lineNo:z.number().int().min(1).max(20)}).strict();
export const prepHandoffBatchInput=prepHandoffInput.pick({stationId:true,reference:true,internalOnly:true}).extend({
  lines:z.array(batchLine).min(2).max(20).refine(lines=>new Set(lines.map(l=>l.lineNo)).size===lines.length)
}).strict();
type BatchInput=z.infer<typeof prepHandoffBatchInput>;
function commandFor(s:Scope,batchId:string,input:BatchInput,lineNo:number){
  if(lineNo===input.lines[0].lineNo)return batchId;
  const b=createHash('sha256').update(JSON.stringify(['food-catering-handoff-batch-v1',s.tenant,s.inquiry,s.quote,s.actor,batchId,input,lineNo])).digest().subarray(0,16);
  b[6]=(b[6]&15)|80;b[8]=(b[8]&63)|128;const hex=b.toString('hex');return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
/** All selected physically received lines are sealed in one native transaction.
 * Same lock as readiness and ordinary handoff, no financial or dispatch action. */
export async function recordCateringPrepHandoffBatch(s:Scope,batchId:string,raw:BatchInput){
  const input={...raw,lines:[...raw.lines].sort((a,b)=>a.lineNo-b.lineNo)};
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,true);
    const commands=input.lines.map(line=>{
      const planned=brief.lines.find(l=>l.lineNo===line.lineNo);
      if(!planned||line.readyUnits+line.shortfall!==planned.quantity)throw reject('HANDOFF_CHANGED');
      return {...line,commandId:commandFor(s,batchId,input,line.lineNo)};
    });
    if(new Set(commands.map(c=>c.commandId)).size!==commands.length)throw reject('HANDOFF_CONFLICT');
    type BatchSaved=Saved&{stamp:string;inquiryId:string;quoteId:string};
    const batchCols=sql`${columns},recorded_at::text AS stamp,inquiry_id AS "inquiryId",quote_id AS "quoteId"`;
    const exact=(rows:BatchSaved[],created:boolean)=>{
      if(rows.length!==commands.length||new Set(rows.map(r=>r.stamp)).size!==1)throw reject('HANDOFF_CONFLICT');
      const lines=commands.map(c=>{
        const row=rows.find(r=>r.commandId===c.commandId);
        if(!row||row.inquiryId!==s.inquiry||row.quoteId!==s.quote||row.actorId!==s.actor||row.lineNo!==c.lineNo||
          row.stationId!==input.stationId||row.reference!==input.reference||row.reviewRevision!==c.reviewRevision||
          row.readyUnits!==c.readyUnits||row.shortfall!==c.shortfall)throw reject('HANDOFF_CONFLICT');
        const {stamp:_,inquiryId:__,quoteId:___,...value}=row;return wire(value);
      });
      return {created,value:{inquiryId:s.inquiry,quoteId:s.quote,batchId,lines}};
    };
    const prior=await tx.execute<BatchSaved>(sql`SELECT ${batchCols} FROM food_catering_prep_handoffs
      WHERE tenant_id=${s.tenant} AND command_id IN (${sql.join(commands.map(c=>sql`${c.commandId}::uuid`),sql`,`)})`);
    if(prior.rows.length)return exact(prior.rows,false);
    const latest=await tx.execute<{lineNo:number;revision:number;state:string;shortfall:number|null;actor:string|null}>(sql`
      SELECT DISTINCT ON(line_no) line_no AS "lineNo",revision,state,shortfall,actor_id AS actor FROM food_catering_prep_reviews
      WHERE ${scope(s)} ORDER BY line_no,revision DESC`);
    for(const c of commands){
      const record=latest.rows.find(r=>r.lineNo===c.lineNo);
      if(!record||record.revision!==c.reviewRevision||!['ready','shortage'].includes(record.state))throw reject('HANDOFF_CHANGED');
      if(!record.actor||record.actor===s.actor)throw reject('HANDOFF_INDEPENDENT');
      if((record.state==='ready'?0:record.shortfall)!==c.shortfall)throw reject('HANDOFF_CHANGED');
    }
    const station=(await tx.execute<{label:string}>(sql`SELECT label FROM food_register_stations WHERE tenant_id=${s.tenant}
      AND id=${input.stationId} FOR SHARE`)).rows[0];
    if(!station)throw reject('HANDOFF_NOT_FOUND');
    const rows=await tx.execute<BatchSaved>(sql`INSERT INTO food_catering_prep_handoffs
      (tenant_id,inquiry_id,quote_id,line_no,readiness_revision,command_id,station_id,station_label,ready_units,shortfall,reference,actor_id)
      VALUES ${sql.join(commands.map(c=>sql`(${s.tenant},${s.inquiry}::uuid,${s.quote}::uuid,${c.lineNo},${c.reviewRevision},${c.commandId}::uuid,
      ${input.stationId},${station.label},${c.readyUnits},${c.shortfall},${input.reference},${s.actor})`),sql`,`)}
      ON CONFLICT DO NOTHING RETURNING ${batchCols}`);
    return exact(rows.rows,true);
  });
}
