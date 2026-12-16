import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Failure=(message:string)=>Error;
type Actor={tenantId:string;actorId:string};
const slug='consignment',stockType='industry_v1:stock_item',reviewType='industry_v1:pickup_queue_review';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
function day(value:unknown){
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const stamp=new Date(value+'T00:00:00Z');
  return Number.isFinite(+stamp)&&stamp.toISOString().slice(0,10)===value?value:null;
}
export function parseConsignmentPickupReview(raw:unknown):Data{
  const fail=()=>new Error('CONSIGNMENT_PICKUP_QUEUE_INVALID');
  const keys=['stockId','expectedVersion','lastReviewId','nextCheckOn','outcome','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(key=>!Object.hasOwn(raw,key)))throw fail();
  const row=raw as Record<string,unknown>;
  const nextCheckOn=day(row.nextCheckOn);
  if(!isId(row.stockId)||typeof row.expectedVersion!=='number'||!Number.isSafeInteger(row.expectedVersion)||
    row.expectedVersion<1||row.expectedVersion>2147483647||(row.lastReviewId!==null&&!isId(row.lastReviewId))||!nextCheckOn||
    typeof row.outcome!=='string'||!['awaiting_pickup','verify_documents','escalate_review'].includes(row.outcome)||
    typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)throw fail();
  const reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)throw fail();
  return {stockId:row.stockId,expectedVersion:row.expectedVersion,lastReviewId:row.lastReviewId,nextCheckOn,
    outcome:String(row.outcome),reference,reason};
}
export function custodyQueueFacts(stock:{status:string;version:number;data:Record<string,unknown>},expectedVersion:unknown,today:string){
  const due=day(stock.data.pickupDueOn),noticeOn=day(stock.data.noticeSentOn);
  if(stock.status!=='withdrawn'||stock.version!==expectedVersion||!due||!noticeOn||noticeOn>today||due<noticeOn||
    typeof stock.data.noticeReference!=='string'||!stock.data.noticeReference.trim()||
    !['expiry_reviewed','consignor_request','recall'].includes(String(stock.data.custodyCause)))return null;
  return {due,noticeOn};
}
export function pickupQueueNextCheckValid(value:unknown,now:Date){
  const next=day(value),today=now.toISOString().slice(0,10),max=new Date(+now+90*86_400_000).toISOString().slice(0,10);
  return Boolean(next&&next>=today&&next<=max);
}

/** Tenant + Consignment locked review queue; does not edit custody or contact anyone. */
export async function recordConsignmentPickupReview(tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Failure,notFound:()=>Error){
  const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const [existing]=await tx.select().from(items).where(and(...scope,eq(items.itemType,reviewType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  if(existing){
    if(existing.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>existing.data[key]===value))
      return {record:existing,replay:true};
    throw badState('That pickup review reference is already in use.');
  }
  const stockId=String(data.stockId),now=new Date(),today=now.toISOString().slice(0,10);
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  const facts=custodyQueueFacts(stock,data.expectedVersion,today);
  if(!facts)throw badState('Custody, stock version, or recorded deadline changed. Refresh the pickup queue.');
  if(!pickupQueueNextCheckValid(data.nextCheckOn,now))throw badState('Enter an internal follow-up date from today through the next 90 UTC days.');
  const [last]=await tx.select({id:items.id,data:items.data}).from(items).where(and(...scope,eq(items.itemType,reviewType),
    sql`${items.data}->>'stockId' = ${stockId}`)).orderBy(desc(sql`(${items.data}->>'reviewNumber')::integer`)).limit(1);
  if((last?.id??null)!==data.lastReviewId)throw badState('Another manager updated this queue item. Refresh before adding a follow-up.');
  const reviewNumber=Number(last?.data.reviewNumber??0)+1;
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:reviewType,status:'recorded',title:'Internal pickup follow-up',
    data:{...data,reviewNumber,pickupDueOn:facts.due,noticeSentOn:facts.noticeOn,noticeReference:stock.data.noticeReference,
      sku:String(stock.data.sku),reviewerId:actorId,reviewedOn:today},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pickup_followup_recorded',entityType:reviewType,
    entityId:record.id,metadata:{moduleSlug:slug,stockId,reviewNumber,pickupDueOn:facts.due,nextCheckOn:data.nextCheckOn,outcome:data.outcome}});
  return {record,replay:false};
}
