import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager';
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));
function exactCheckTime(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return NaN;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)&&new Date(parsed).toISOString()===(value.includes('.')?value:value.replace('Z','.000Z'))?parsed:NaN;
}
const choiceTime=(value:unknown):value is string=>typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const verdicts=['recorded_checks_passed','blocked','unknown'] as const;
export async function pinPetTimingDisposition(tx:Tx,tenantId:string,request:Item,booking:Item,data:Data,
  badState:(message:string)=>Error,notFound:()=>Error){
  if(request.data.requestType!=='alternate_time'||request.status!=='pending'||booking.status!=='booked'||
    request.data.visitVersion!==booking.version||request.data.originalDate!==booking.data.date||request.data.originalTime!==booking.data.startTime)
    throw badState('Only the exact current timing request and original booked appointment can be closed with saved alternatives.');
  const [review]=await tx.select().from(items).where(and(scope(tenantId,'request_slot_review'),eq(items.id,String(data.timingReviewId)))).limit(1);
  if(!review||review.data.requestId!==request.id||review.data.visitId!==booking.id)throw notFound();
  if(review.status!=='recorded'||review.version!==data.timingReviewVersion||review.data.requestVersion!==request.version||
    review.data.visitVersion!==booking.version||review.data.checkedDate!==request.data.preferredDate||typeof review.data.checkedDate!=='string')
    throw badState('The saved timing review is not for the exact current request.');
  const reviewed=await tx.select({id:items.id,data:items.data}).from(items).where(and(scope(tenantId,'request_slot_review'),
    eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${request.id} and ${items.data}->>'requestVersion'=${String(request.version)}`))
    .limit(101);
  const times=reviewed.map(row=>({id:row.id,stamp:exactCheckTime(row.data.checkedAt)}));
  const recent=Math.max(...times.map(row=>row.stamp));
  const latest=times.filter(row=>row.stamp===recent);
  if(reviewed.length>100||latest.length!==1||latest[0].id!==review.id)
    throw badState('The latest review changed or is ambiguous. Record a fresh exact timing check.');
  let raw:unknown;
  try{raw=JSON.parse(String(review.data.results));}catch{throw badState('The reviewed alternatives could not be verified.');}
  if(!Array.isArray(raw)||raw.length<1||raw.length>2)
    throw badState('The reviewed alternatives could not be verified.');
  const choices=raw.map((item:unknown)=>{
    if(!item||typeof item!=='object')throw badState('The reviewed alternatives could not be verified.');
    const row=item as Record<string,unknown>;
    if(!choiceTime(row.time)||typeof row.verdict!=='string'||!verdicts.some(value=>value===row.verdict)||
      !Array.isArray(row.blocked)||!Array.isArray(row.unknown)||
      (row.verdict==='recorded_checks_passed'&&(row.blocked.length!==0||row.unknown.length!==0))||
      (row.verdict==='blocked'&&row.blocked.length===0)||(row.verdict==='unknown'&&(row.blocked.length!==0||row.unknown.length===0)))
      throw badState('The reviewed alternatives could not be verified.');
    return {time:row.time,verdict:row.verdict};
  });
  if(choices[0]?.time!==review.data.firstTime||choices.length===2&&choices[1].time!==review.data.secondTime||
    choices.length===1&&review.data.secondTime!==null||new Set(choices.map(row=>row.time)).size!==choices.length)
    throw badState('The reviewed options no longer match their original saved times.');
  if(data.timingOutcome==='alternatives_declined'&&!choices.some(row=>row.verdict==='recorded_checks_passed'))
    throw badState('Record withdrawal or an internal review outcome when no checked alternative was available.');
  Object.assign(data,{timingCheckedDate:review.data.checkedDate,timingAlternatives:JSON.stringify(choices)});
}
