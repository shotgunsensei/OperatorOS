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


type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const dispatchKind='private_food_catering_internal_dispatch_v1';
const hash=z.string().regex(/^[a-f0-9]{64}$/),lineNumber=z.number().int().min(1).max(20),units=z.number().int().min(0).max(5000);
const dispatchReason=z.string().trim().max(240).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127||c==='@'));
const dispatchLine=z.object({lineNo:lineNumber,basis:hash,dispatchedUnits:units,reason:dispatchReason}).strict();
export const cateringDispatchInput=z.object({stationId:cateringId,reference:prepHandoffInput.shape.reference,lines:z.array(dispatchLine).min(1).max(20),
  physicallyChecked:z.literal(true)}).strict().refine(v=>new Set(v.lines.map(l=>l.lineNo)).size===v.lines.length);
type DispatchInput=z.infer<typeof cateringDispatchInput>;
const dispatchEvidence=z.object({lineNo:lineNumber,item:z.string().min(1).max(120),lane:z.enum(['hot','cold','pack']),plannedUnits:units,receivedUnits:units,
  originalShortfall:units,reviewRevision:z.number().int().min(1),handoffCommandId:cateringId,handoffActorId:cateringId,
  handoffReference:prepHandoffInput.shape.reference,handoffRecordedAt:z.string().datetime(),basis:hash}).strict();
const dispatchRecord=z.object({inquiryId:cateringId,quoteId:cateringId,stationId:cateringId,actorId:cateringId,reference:prepHandoffInput.shape.reference,
  recordedAt:z.string().datetime(),lines:z.array(dispatchEvidence.extend({dispatchedUnits:units,reason:dispatchReason,undispatchedUnits:units})).min(1).max(20)}).strict();
type DispatchRow={id:string;actorId:string;status:string;version:number;data:unknown};
const dispatchFields=sql`id,created_by_user_id AS "actorId",status,version,data`;
const dispatchScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${dispatchKind} AND deleted_at IS NULL`;
const exactDispatchScope=(s:Scope)=>sql`${dispatchScope(s)} AND data->>'inquiryId'=${s.inquiry} AND data->>'quoteId'=${s.quote}`;
function parseDispatch(row:DispatchRow){
  const v=dispatchRecord.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.version!==1||row.status!=='recorded'||new Set(v.data.lines.map(l=>l.lineNo)).size!==v.data.lines.length||
    v.data.lines.some(l=>l.handoffActorId===row.actorId||l.plannedUnits!==l.receivedUnits+l.originalShortfall||l.dispatchedUnits+l.undispatchedUnits!==l.receivedUnits||
      l.dispatchedUnits>l.receivedUnits||(l.undispatchedUnits>0&&l.reason.length<5)||v.data.recordedAt<l.handoffRecordedAt))throw reject('HANDOFF_CONFLICT');
  return {id:row.id,...v.data};
}
async function dispatchHistory(tx:Tx,s:Scope){
  const rows=(await tx.execute<DispatchRow>(sql`SELECT ${dispatchFields} FROM module_workflow_items WHERE ${exactDispatchScope(s)} ORDER BY created_at DESC,id DESC LIMIT 21`)).rows.map(parseDispatch);
  if(rows.length>20||new Set(rows.flatMap(r=>r.lines.map(l=>l.lineNo))).size!==rows.reduce((n,r)=>n+r.lines.length,0))throw reject('HANDOFF_CONFLICT');
  return rows;
}
async function dispatchDesk(tx:Tx,s:Scope,brief:Awaited<ReturnType<typeof findBrief>>){
  const rows=(await tx.execute<Saved&{currentRevision:number;currentState:string;currentShortfall:number|null}>(sql`
    SELECT h.line_no AS "lineNo",h.station_id AS "stationId",h.station_label AS "stationLabel",h.readiness_revision AS "reviewRevision",
      h.ready_units AS "readyUnits",h.shortfall,h.reference,h.actor_id AS "actorId",h.command_id AS "commandId",h.recorded_at AS "recordedAt",
      r.revision AS "currentRevision",r.state AS "currentState",r.shortfall AS "currentShortfall"
    FROM food_catering_prep_handoffs h JOIN LATERAL (SELECT revision,state,shortfall FROM food_catering_prep_reviews r
      WHERE r.tenant_id=h.tenant_id AND r.inquiry_id=h.inquiry_id AND r.quote_id=h.quote_id AND r.line_no=h.line_no ORDER BY revision DESC LIMIT 1) r ON true
    JOIN food_register_stations st ON st.tenant_id=h.tenant_id AND st.id=h.station_id
    WHERE h.tenant_id=${s.tenant} AND h.inquiry_id=${s.inquiry}::uuid AND h.quote_id=${s.quote}::uuid ORDER BY h.line_no`)).rows;
  const history=await dispatchHistory(tx,s),byLine=new Map(history.flatMap(r=>r.lines.map(l=>[l.lineNo,{receipt:r,line:l}] as const)));
  const lines=rows.map(h=>{
    const line=brief.lines.find(l=>l.lineNo===h.lineNo),prior=byLine.get(h.lineNo);
    if(!line||!h.actorId||h.readyUnits+h.shortfall!==line.quantity)throw reject('HANDOFF_CHANGED');
    const evidence={lineNo:line.lineNo,item:line.item,lane:line.lane,plannedUnits:line.quantity,receivedUnits:h.readyUnits,originalShortfall:h.shortfall,
      reviewRevision:h.reviewRevision,handoffCommandId:h.commandId,handoffActorId:h.actorId,handoffReference:h.reference,handoffRecordedAt:new Date(h.recordedAt).toISOString()};
    const basis=createHash('sha256').update(JSON.stringify([s.tenant,s.inquiry,s.quote,h.stationId,evidence])).digest('hex');
    if(prior&&(prior.receipt.stationId!==h.stationId||prior.line.basis!==basis))throw reject('HANDOFF_CHANGED');
    const current=h.currentRevision===h.reviewRevision&&(h.currentState==='ready'?0:h.currentState==='shortage'?h.currentShortfall:null)===h.shortfall;
    return {stationId:h.stationId,stationLabel:h.stationLabel,...evidence,basis,canDispatch:!prior&&current&&h.actorId!==s.actor,
      status:prior?'recorded' as const:!current?'readiness-changed' as const:h.actorId===s.actor?'different-manager-required' as const:'eligible' as const};
  });
  if(history.some(r=>r.lines.some(l=>!lines.some(x=>x.lineNo===l.lineNo&&x.basis===l.basis))))throw reject('HANDOFF_CHANGED');
  return {inquiryId:s.inquiry,quoteId:s.quote,matchCode:brief.matchCode,lines,history};
}
/** Records physical internal dispatch disposition of already-received catering portions.
 * No customer delivery, sale, invoice, stock decrement, or notification is inferred. */
export async function readCateringDispatch(s:Scope){return db.transaction(async tx=>dispatchDesk(tx,s,await findBrief(tx,s,false)),{isolationLevel:'repeatable read'});}
export async function recordCateringDispatch(s:Scope,commandId:string,input:DispatchInput){return db.transaction(async tx=>{
  const brief=await findBrief(tx,s,true);
  const prior=(await tx.execute<DispatchRow>(sql`SELECT ${dispatchFields} FROM module_workflow_items WHERE ${dispatchScope(s)} AND id=${commandId}`)).rows[0];
  const proposed=[...input.lines].sort((a,b)=>a.lineNo-b.lineNo);
  if(prior){
    const r=parseDispatch(prior);
    if(r.actorId!==s.actor||r.inquiryId!==s.inquiry||r.quoteId!==s.quote||r.stationId!==input.stationId||r.reference!==input.reference||
      r.lines.length!==proposed.length||proposed.some(l=>!r.lines.some(x=>x.lineNo===l.lineNo&&x.basis===l.basis&&x.dispatchedUnits===l.dispatchedUnits&&x.reason===l.reason)))throw reject('HANDOFF_CONFLICT');
    return {created:false,value:r};
  }
  const desk=await dispatchDesk(tx,s,brief);
  const lines=proposed.map(l=>{
    const current=desk.lines.find(x=>x.lineNo===l.lineNo&&x.stationId===input.stationId);
    if(!current||current.basis!==l.basis||current.status==='readiness-changed'||current.status==='recorded')throw reject('HANDOFF_CHANGED');
    if(!current.canDispatch)throw reject('HANDOFF_INDEPENDENT');
    if(l.dispatchedUnits>current.receivedUnits||l.dispatchedUnits<current.receivedUnits&&l.reason.length<5)throw reject('HANDOFF_CHANGED');
    const {stationId:_,stationLabel:__,canDispatch:___,status:____,...exact}=current;const evidence=dispatchEvidence.parse(exact);
    return {...evidence,dispatchedUnits:l.dispatchedUnits,reason:l.reason,undispatchedUnits:current.receivedUnits-l.dispatchedUnits};
  });
  const data={inquiryId:s.inquiry,quoteId:s.quote,stationId:input.stationId,actorId:s.actor,reference:input.reference,
    recordedAt:new Date().toISOString(),lines};
  const row=(await tx.execute<DispatchRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${dispatchKind},'Private catering internal dispatch disposition','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${dispatchFields}`)).rows[0];
  if(!row)throw reject('HANDOFF_CONFLICT');return {created:true,value:parseDispatch(row)};
});}


const closeoutKind='private_food_catering_internal_closeout_v1';
export const cateringCloseoutInput=z.object({basis:hash,confirmedInternalOnly:z.literal(true)}).strict();
const closedLine=z.object({lineNo:lineNumber,item:z.string().min(1).max(120),plannedUnits:units,preparedUnits:units,shortfall:units,dispatchedUnits:units,retainedUnits:units,
  reviewRevision:z.number().int().min(1),dispatchId:cateringId.nullable()}).strict();
const closeoutRecord=z.object({inquiryId:cateringId,quoteId:cateringId,actorId:cateringId,basis:hash,recordedAt:z.string().datetime(),lines:z.array(closedLine).min(1).max(20)}).strict();
function parseCloseout(row:DispatchRow){const r=closeoutRecord.safeParse(row.data);if(!r.success||row.actorId!==r.data.actorId||row.status!=='recorded'||row.version!==1||
 new Set(r.data.lines.map(l=>l.lineNo)).size!==r.data.lines.length||r.data.lines.some(l=>l.preparedUnits+l.shortfall!==l.plannedUnits||l.dispatchedUnits+l.retainedUnits!==l.preparedUnits))throw reject('HANDOFF_CONFLICT');return {id:row.id,...r.data};}
const closeoutScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${closeoutKind} AND deleted_at IS NULL`;
async function currentCloseout(tx:Tx,s:Scope){const rows=(await tx.execute<DispatchRow>(sql`SELECT ${dispatchFields} FROM module_workflow_items WHERE ${closeoutScope(s)} AND data->>'inquiryId'=${s.inquiry} AND data->>'quoteId'=${s.quote} LIMIT 2`)).rows;
 if(rows.length>1)throw reject('HANDOFF_CONFLICT');return rows[0]?parseCloseout(rows[0]):null;}
async function closeoutDesk(tx:Tx,s:Scope,brief:Awaited<ReturnType<typeof findBrief>>){
 const desk=await dispatchDesk(tx,s,brief),recorded=await currentCloseout(tx,s);
 if(recorded)return {inquiryId:s.inquiry,quoteId:s.quote,eligible:false,basis:recorded.basis,lines:recorded.lines,blocked:[],recorded};
 const reviews=(await tx.execute<{lineNo:number;revision:number;state:string;shortfall:number|null;actorId:string|null}>(sql`SELECT DISTINCT ON(line_no) line_no AS "lineNo",revision,state,shortfall,actor_id AS "actorId"
  FROM food_catering_prep_reviews WHERE ${scope(s)} ORDER BY line_no,revision DESC`)).rows;
 const lines: z.infer<typeof closedLine>[]=[],blocked:number[]=[];
 for(const l of brief.lines){const review=reviews.find(r=>r.lineNo===l.lineNo),handoff=desk.lines.find(r=>r.lineNo===l.lineNo),dispatch=desk.history.find(r=>r.lines.some(d=>d.lineNo===l.lineNo)),out=dispatch?.lines.find(d=>d.lineNo===l.lineNo);
  if(review&&handoff&&dispatch&&out&&review.actorId&&review.revision===out.reviewRevision&&(review.state==='ready'?0:review.state==='shortage'?review.shortfall:null)===out.originalShortfall){
   lines.push(closedLine.parse({lineNo:l.lineNo,item:l.item,plannedUnits:l.quantity,preparedUnits:out.receivedUnits,shortfall:out.originalShortfall,dispatchedUnits:out.dispatchedUnits,retainedUnits:out.undispatchedUnits,reviewRevision:review.revision,dispatchId:dispatch.id}));
  }else if(review&&review.actorId&&review.actorId!==s.actor&&review.state==='shortage'&&review.shortfall===l.quantity&&!handoff&&!dispatch){
   // Zero prepared portions need a different manager's exact witnessed shortage; no fictional handoff.
   lines.push(closedLine.parse({lineNo:l.lineNo,item:l.item,plannedUnits:l.quantity,preparedUnits:0,shortfall:l.quantity,dispatchedUnits:0,retainedUnits:0,reviewRevision:review.revision,dispatchId:null}));
  }else blocked.push(l.lineNo);
 }
 const basis=createHash('sha256').update(JSON.stringify([s.tenant,s.inquiry,s.quote,lines,blocked])).digest('hex');
 return {inquiryId:s.inquiry,quoteId:s.quote,eligible:blocked.length===0&&lines.length===brief.lines.length,basis,lines,blocked,recorded:null};
}
export async function readCateringCloseout(s:Scope){return db.transaction(async tx=>closeoutDesk(tx,s,await findBrief(tx,s,false)),{isolationLevel:'repeatable read'});}
export async function recordCateringCloseout(s:Scope,commandId:string,input:z.infer<typeof cateringCloseoutInput>){return db.transaction(async tx=>{
 const brief=await findBrief(tx,s,true),old=await currentCloseout(tx,s);
 if(old){if(old.id!==commandId||old.actorId!==s.actor||old.basis!==input.basis)throw reject('HANDOFF_CONFLICT');return {created:false,value:old};}
 const desk=await closeoutDesk(tx,s,brief);if(!desk.eligible||desk.basis!==input.basis)throw reject('HANDOFF_CHANGED');
 const data=closeoutRecord.parse({inquiryId:s.inquiry,quoteId:s.quote,actorId:s.actor,basis:desk.basis,lines:desk.lines,recordedAt:new Date().toISOString()});
 const row=(await tx.execute<DispatchRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
 VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${closeoutKind},'Private catering internal prep closeout','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING ${dispatchFields}`)).rows[0];
 if(!row)throw reject('HANDOFF_CONFLICT');return {created:true,value:parseCloseout(row)};
});}
