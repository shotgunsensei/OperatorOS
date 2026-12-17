import {and,eq,isNull,or,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Fail=(message:string)=>Error;
type Actor={tenantId:string;actorId:string};
const slug='consignment',countType='industry_v1:cycle_count',resolutionType='industry_v1:cycle_discrepancy_review',stockType='industry_v1:stock_item';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const validVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const invalid=():never=>{throw new Error('CONSIGNMENT_DISCREPANCY_REVIEW_INVALID');};
export function parseConsignmentDiscrepancyReview(raw:unknown):Data{
  const fields=['countId','stockId','expectedVersion','outcome','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid();
  const command=raw as Record<string,unknown>,recovery=command.outcome==='located_after_recount';
  if(Object.keys(command).length!==fields.length+(recovery?2:0)||fields.some(field=>!Object.hasOwn(command,field))||
    (recovery&&(!isId(command.originalReviewId)||command.originalReviewId===command.countId||command.originalReviewId===command.stockId||
      !validVersion(command.originalReviewVersion))))return invalid();
  if(!isId(command.countId)||!isId(command.stockId)||!validVersion(command.expectedVersion)||
    !(command.outcome==='located'||command.outcome==='still_missing'||recovery)||typeof command.reference!=='string'||
    typeof command.reason!=='string'||command.reviewed!==true)return invalid();
  const reference=command.reference.trim().toUpperCase(),reason=command.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)return invalid();
  return {countId:command.countId,stockId:command.stockId,expectedVersion:command.expectedVersion,outcome:String(command.outcome),reference,reason,
    ...(recovery?{originalReviewId:String(command.originalReviewId),originalReviewVersion:Number(command.originalReviewVersion)}:{})};
}
export function getConsignmentNotFoundSource(encoded:unknown,itemId:string){
  if(typeof encoded!=='string'||encoded.length>10_000)return null;
  try{
    const lines=JSON.parse(encoded);
    if(!Array.isArray(lines)||lines.length<1||lines.length>12)return null;
    const matches=lines.filter(line=>line&&typeof line==='object'&&line.id===itemId);
    if(matches.length!==1)return null;
    const line=matches[0];
    if(line.observation!=='missing'||!validVersion(line.version)||typeof line.sku!=='string'||
      !line.sku.trim()||line.sku.length>48)return null;
    return {sku:line.sku,version:line.version};
  }catch{return null;}
}
export function reviewStillMatchesStock(data:Data,source:{sku:string;version:number},
  stock:{status:string;version:number;data:Record<string,unknown>}){
  return source.version===data.expectedVersion&&stock.version===data.expectedVersion&&stock.status==='on_floor'&&stock.data.sku===source.sku;
}

export function supportsMissingItemRecovery(review:{id:string;version:number;createdByUserId:string;data:Record<string,unknown>},
  data:Data,source:{sku:string;version:number},actorId:string){
  return review.id===data.originalReviewId&&review.version===data.originalReviewVersion&&review.createdByUserId!==actorId&&
    review.data.reviewerId===review.createdByUserId&&review.data.countId===data.countId&&review.data.stockId===data.stockId&&
    review.data.expectedVersion===source.version&&review.data.expectedVersion===data.expectedVersion&&
    review.data.sku===source.sku&&review.data.outcome==='still_missing'&&review.data.reference!==data.reference;
}

/** Called within the standard tenant + Consignment advisory lock. Review evidence only; stock remains unchanged. */
export async function recordConsignmentDiscrepancyReview(tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Fail,notFound:()=>Error){
  const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const countId=String(data.countId),stockId=String(data.stockId),recovery=data.outcome==='located_after_recount';
  const [count]=await tx.select().from(items).where(and(...scope,eq(items.itemType,countType),eq(items.status,'recorded'),eq(items.id,countId))).limit(1);
  if(!count)throw notFound();
  if(!recovery&&count.createdByUserId===actorId)throw badState('A different manager must independently review this sealed count.');
  const source=getConsignmentNotFoundSource(count.data.lines,stockId);
  if(!source)throw badState('Choose a missing item in the original sealed count.');
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,resolutionType),or(
    sql`${items.data}->>'reference' = ${data.reference}`,
    and(sql`${items.data}->>'countId' = ${countId}`,sql`${items.data}->>'stockId' = ${stockId}`,
      recovery?sql`${items.data}->>'outcome' = 'located_after_recount'`:sql`${items.data}->>'outcome' IS DISTINCT FROM 'located_after_recount'`),
  ))).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('This count item or evidence reference already has a recorded review.');
  }
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!reviewStillMatchesStock(data,source,stock))throw badState('Stock changed since this count. Run a fresh count before drawing a conclusion.');
  if(recovery){
    const [review]=await tx.select().from(items).where(and(...scope,eq(items.itemType,resolutionType),eq(items.status,'reviewed'),
      eq(items.id,String(data.originalReviewId)))).limit(1);
    if(!review||!supportsMissingItemRecovery(review,data,source,actorId))
      throw badState('An exact still-missing review and a different manager are required to confirm recovery.');
  }
  const tags=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,stockType),
    sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))=${source.sku.trim().toUpperCase()}`)).limit(2);
  if(tags.length!==1||tags[0].id!==stockId)throw badState(recovery?
    'This recovery tag is ambiguous. No recovery evidence was recorded.':
    'This recount tag is ambiguous. No recount evidence was recorded.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:resolutionType,status:'reviewed',title:recovery?'Physical recovery after missing count review':'Independent count discrepancy review',
    data:{...data,sku:source.sku,countReference:count.data.reference,reviewerId:actorId},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:recovery?'consignment_cycle_item_recovery_recorded':'consignment_cycle_discrepancy_reviewed',entityType:resolutionType,
    entityId:record.id,metadata:{moduleSlug:slug,countId,stockId,outcome:data.outcome,reference:data.reference,sourceVersion:source.version,...(recovery?{originalReviewId:data.originalReviewId}:{})}});
  return {record,replay:false};
}
