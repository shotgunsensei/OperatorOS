import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {isCateringQuoteWithdrawn,authorizeFoodCatering,FoodCateringError} from './food-catering.js';
import {cateringApproval} from './food-catering-shape.js';

import type {CateringReadiness,CateringPrepBatch} from './food-catering-readiness-shape.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;actor:string;inquiry:string;quote:string};
type Stored={state:CateringReadiness['state'];shortfall:number|null;revision:number;quoteId:string;inquiryId:string;lineNo:number;actorId:string|null;reviewedAt:string|Date};
type Code='CATERING_PREP_UNAVAILABLE'|'CATERING_PREP_VERSION'|'CATERING_PREP_REPLAY'|'CATERING_PREP_QUANTITY';
export class CateringReadinessError extends Error { constructor(readonly code:Code){super(code);} }
const refuse=(code:Code)=>new CateringReadinessError(code);
const columns=sql`state,shortfall,revision,quote_id AS "quoteId",inquiry_id AS "inquiryId",
  line_no AS "lineNo",actor_id AS "actorId",reviewed_at AS "reviewedAt"`;
const iso=(value:string|Date)=>new Date(value).toISOString();
const wire=(row:Stored)=>({state:row.state,shortfall:row.shortfall,revision:row.revision,reviewedAt:iso(row.reviewedAt)});
const target=(s:Scope)=>sql`tenant_id=${s.tenant} AND inquiry_id=${s.inquiry}::uuid AND quote_id=${s.quote}::uuid`;
async function closedPrep(tx:Tx,s:Scope){return (await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
 AND item_type='private_food_catering_internal_closeout_v1' AND status='recorded' AND version=1 AND deleted_at IS NULL AND data->>'inquiryId'=${s.inquiry} AND data->>'quoteId'=${s.quote}`)).rows.length>0;}
async function refuseClosedPrep(tx:Tx,s:Scope){if(await closedPrep(tx,s))throw refuse('CATERING_PREP_VERSION');}
export async function findBrief(tx:Tx,s:Scope,write:boolean){
  try{await authorizeFoodCatering(tx,s);}
  catch(e){if(e instanceof FoodCateringError)throw refuse('CATERING_PREP_UNAVAILABLE');throw e;}
  const row=(await tx.execute<{commandId:string;lines:unknown;dueAt:string|Date;serviceAt:string|Date;headcount:number}>(sql`
    SELECT q.command_id AS "commandId",q.line_snapshot AS lines,q.prep_due_at AS "dueAt",i.service_at AS "serviceAt",i.headcount
    FROM food_catering_quotes q JOIN food_catering_inquiries i ON i.tenant_id=q.tenant_id AND i.id=q.inquiry_id
    WHERE q.tenant_id=${s.tenant} AND q.inquiry_id=${s.inquiry}::uuid AND q.command_id=${s.quote}::uuid
    ${write?sql`FOR UPDATE OF q`:sql``}
  `)).rows[0];
  if(!row||await isCateringQuoteWithdrawn(tx,s.tenant,s.quote))throw refuse('CATERING_PREP_UNAVAILABLE');
  const approval=cateringApproval.parse({requestId:row.commandId,prepDueAt:iso(row.dueAt),lines:row.lines,managerApproved:true});
  const matchCode=createHash('sha256').update('operatoros:approved-catering-prep-match:v1:').update(row.commandId).digest('hex').slice(0,12);
  return {serviceAt:iso(row.serviceAt),dueAt:approval.prepDueAt,headcount:row.headcount,matchCode,
    lines:approval.lines.map(({item,quantity,lane},index)=>({lineNo:index+1,item,quantity,lane}))};
}
export async function readCateringReadiness(s:Scope){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,false);
    const rows=await tx.execute<Stored>(sql`SELECT DISTINCT ON(line_no) ${columns}
      FROM food_catering_prep_reviews WHERE ${target(s)} ORDER BY line_no,revision DESC`);
    const reviewed=new Map(rows.rows.map(row=>[row.lineNo,wire(row)]));
    return {...brief,lines:brief.lines.map(line=>({...line,review:reviewed.get(line.lineNo)??null})),...(await closedPrep(tx,s)?{internalCloseout:true as const}:{})};
  });
}
export async function recordCateringReadiness(s:Scope,lineNo:number,commandId:string,input:CateringReadiness){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,true);
    const line=brief.lines.find(row=>row.lineNo===lineNo);
    if(!line)throw refuse('CATERING_PREP_UNAVAILABLE');
    const shortfall=input.state==='shortage'?input.shortfall:null;
    if(shortfall!==null&&shortfall>line.quantity)throw refuse('CATERING_PREP_QUANTITY');
    const existing=(await tx.execute<Stored>(sql`SELECT ${columns} FROM food_catering_prep_reviews
      WHERE tenant_id=${s.tenant} AND command_id=${commandId}::uuid`)).rows[0];
    if(existing){
      if(existing.inquiryId!==s.inquiry||existing.quoteId!==s.quote||existing.lineNo!==lineNo||existing.actorId!==s.actor||
        existing.revision!==input.revision+1||existing.state!==input.state||existing.shortfall!==shortfall)throw refuse('CATERING_PREP_REPLAY');
      return {created:false,value:wire(existing)};
    }
    await refuseClosedPrep(tx,s);
    const current=(await tx.execute<{revision:number}>(sql`SELECT revision FROM food_catering_prep_reviews
      WHERE ${target(s)} AND line_no=${lineNo} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if((current?.revision??0)!==input.revision)throw refuse('CATERING_PREP_VERSION');
    const saved=(await tx.execute<Stored>(sql`INSERT INTO food_catering_prep_reviews
      (tenant_id,inquiry_id,quote_id,line_no,revision,command_id,state,shortfall,actor_id)
      VALUES (${s.tenant},${s.inquiry}::uuid,${s.quote}::uuid,${lineNo},${input.revision+1},${commandId}::uuid,${input.state},${shortfall},${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${columns}`)).rows[0];
    if(!saved)throw refuse('CATERING_PREP_REPLAY');
    return {created:true,value:wire(saved)};
  });
}

/** First line reserves the original batch reference. Other command IDs bind the
 * whole canonical input; all rows share one native INSERT statement timestamp.
 * There is no extra batch table or modification of the approved quote. */
function batchCommand(batchId:string,s:Scope,lines:CateringPrepBatch['lines'],lineNo:number){
  if(lineNo===lines[0].lineNo)return batchId;
  const bytes=createHash('sha256').update(JSON.stringify(['operatoros:catering-prep-batch:v1',s.tenant,s.inquiry,s.quote,s.actor,batchId,lines,lineNo])).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
  const hex=bytes.toString('hex');return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
export async function recordCateringPrepBatch(s:Scope,batchId:string,input:CateringPrepBatch){
  return db.transaction(async tx=>{
    const brief=await findBrief(tx,s,true);
    const lines=[...input.lines].sort((a,b)=>a.lineNo-b.lineNo).map(({lineNo,revision,planned,ready})=>({lineNo,revision,planned,ready}));
    const commands=lines.map(line=>{
      const approved=brief.lines.find(row=>row.lineNo===line.lineNo);
      if(!approved||approved.quantity!==line.planned||line.ready>approved.quantity)throw refuse('CATERING_PREP_QUANTITY');
      return {...line,commandId:batchCommand(batchId,s,lines,line.lineNo),state:line.ready===line.planned?'ready':'shortage',
        shortfall:line.ready===line.planned?null:line.planned-line.ready};
    });
    if(new Set(commands.map(c=>c.commandId)).size!==commands.length)throw refuse('CATERING_PREP_REPLAY');
    type BatchStored=Stored&{commandId:string;batchStamp:string};
    const existing=await tx.execute<BatchStored>(sql`SELECT ${columns},command_id AS "commandId",reviewed_at::text AS "batchStamp"
      FROM food_catering_prep_reviews WHERE tenant_id=${s.tenant} AND command_id IN (${sql.join(commands.map(c=>sql`${c.commandId}::uuid`),sql`,`)})`);
    const exact=(rows:BatchStored[])=>{
      if(rows.length!==commands.length||new Set(rows.map(row=>row.batchStamp)).size!==1)throw refuse('CATERING_PREP_REPLAY');
      return commands.map(c=>{
        const row=rows.find(r=>r.commandId===c.commandId);
        if(!row||row.inquiryId!==s.inquiry||row.quoteId!==s.quote||row.actorId!==s.actor||row.lineNo!==c.lineNo||
           row.revision!==c.revision+1||row.state!==c.state||row.shortfall!==c.shortfall)throw refuse('CATERING_PREP_REPLAY');
        return {lineNo:c.lineNo,planned:c.planned,ready:c.ready,...wire(row)};
      });
    };
    const result=(rows:BatchStored[],created:boolean)=>({created,value:{inquiryId:s.inquiry,quoteId:s.quote,batchId,lines:exact(rows)}});
    if(existing.rows.length)return result(existing.rows,false);
    await refuseClosedPrep(tx,s);
    const current=await tx.execute<{lineNo:number;revision:number}>(sql`SELECT DISTINCT ON(line_no) line_no AS "lineNo",revision
      FROM food_catering_prep_reviews WHERE ${target(s)} ORDER BY line_no,revision DESC`);
    if(commands.some(c=>(current.rows.find(row=>row.lineNo===c.lineNo)?.revision??0)!==c.revision))throw refuse('CATERING_PREP_VERSION');
    const inserted=await tx.execute<BatchStored>(sql`INSERT INTO food_catering_prep_reviews
      (tenant_id,inquiry_id,quote_id,line_no,revision,command_id,state,shortfall,actor_id) VALUES
      ${sql.join(commands.map(c=>sql`(${s.tenant},${s.inquiry}::uuid,${s.quote}::uuid,${c.lineNo},${c.revision+1},
       ${c.commandId}::uuid,${c.state},${c.shortfall},${s.actor})`),sql`,`)}
      ON CONFLICT DO NOTHING RETURNING ${columns},command_id AS "commandId",reviewed_at::text AS "batchStamp"`);
    // A conflict or incomplete insert throws inside the transaction and rolls
    // back every line, including any otherwise valid new command.
    return result(inserted.rows,true);
  });
}