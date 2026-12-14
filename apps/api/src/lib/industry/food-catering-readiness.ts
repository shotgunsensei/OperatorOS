import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {authorizeFoodCatering,FoodCateringError} from './food-catering.js';
import {cateringApproval} from './food-catering-shape.js';

import type {CateringReadiness} from './food-catering-readiness-shape.js';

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
export async function findBrief(tx:Tx,s:Scope,write:boolean){
  try{await authorizeFoodCatering(tx,s);}
  catch(e){if(e instanceof FoodCateringError)throw refuse('CATERING_PREP_UNAVAILABLE');throw e;}
  const row=(await tx.execute<{commandId:string;lines:unknown;dueAt:string|Date;serviceAt:string|Date;headcount:number}>(sql`
    SELECT q.command_id AS "commandId",q.line_snapshot AS lines,q.prep_due_at AS "dueAt",i.service_at AS "serviceAt",i.headcount
    FROM food_catering_quotes q JOIN food_catering_inquiries i ON i.tenant_id=q.tenant_id AND i.id=q.inquiry_id
    WHERE q.tenant_id=${s.tenant} AND q.inquiry_id=${s.inquiry}::uuid AND q.command_id=${s.quote}::uuid
    ${write?sql`FOR UPDATE OF q`:sql``}
  `)).rows[0];
  if(!row)throw refuse('CATERING_PREP_UNAVAILABLE');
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
    return {...brief,lines:brief.lines.map(line=>({...line,review:reviewed.get(line.lineNo)??null}))};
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
