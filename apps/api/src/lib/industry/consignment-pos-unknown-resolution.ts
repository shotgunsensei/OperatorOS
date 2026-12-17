import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
const slug='consignment',sourceType='industry_v1:pos_evidence_review',stockType='industry_v1:stock_item',proofType='industry_v1:pos_unknown_resolution';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const number=(v:unknown,low:number,high:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=low&&v<=high;
export function parseConsignmentPosUnknownResolution(raw:unknown):Data{
  const fail=()=>new Error('CONSIGNMENT_POS_UNKNOWN_RESOLUTION_INVALID');
  const required=['sourceId','sourceSha256','rowNumber','stockId','expectedVersion','observedSku','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==required.length||
    required.some(key=>!Object.hasOwn(raw,key)))throw fail();
  const row=raw as Record<string,unknown>;
  if(!isId(row.sourceId)||!isId(row.stockId)||!number(row.rowNumber,2,1001)||!number(row.expectedVersion,1,2147483647)||
    typeof row.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sourceSha256)||typeof row.observedSku!=='string'||
    typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)throw fail();
  const observedSku=row.observedSku.trim(),reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  if(!observedSku||observedSku.length>48||/[\x00-\x1f\x7f]/.test(observedSku)||
    !/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)throw fail();
  return {sourceId:row.sourceId,sourceSha256:row.sourceSha256,rowNumber:row.rowNumber,stockId:row.stockId,
    expectedVersion:row.expectedVersion,observedSku,reference,reason};
}
export function isOriginalUnknownPosEvidence(source:Data,command:Data){
  if(source.sourceSha256!==command.sourceSha256)return false;
  try{
    const row=decodeConsignmentPosEvidence(source).lines.find(line=>line.line===command.rowNumber);
    return row?.reason==='missing_sku'&&row.basis===0;
  }catch{return false;}
}
export function unknownStillMatchesActiveTag(stock:{status:string;version:number;data:Data},command:Data){
  return (stock.status==='received'||stock.status==='on_floor')&&stock.version===command.expectedVersion&&
    typeof stock.data.sku==='string'&&typeof command.observedSku==='string'&&stock.data.sku.toLowerCase()===command.observedSku.toLowerCase();
}

/** Appends identity evidence under the existing tenant-module lock. Does not affect any sale, stock, or payable. */
export async function recordConsignmentPosUnknownResolution(tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Failure,notFound:()=>Error){
  const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const sourceId=String(data.sourceId),stockId=String(data.stockId);
  const [source]=await tx.select({data:items.data}).from(items).where(and(...scope,eq(items.itemType,sourceType),
    eq(items.id,sourceId),eq(items.status,'recorded'))).limit(1);
  if(!source)throw notFound();
  if(!isOriginalUnknownPosEvidence(source.data,data))
    throw badState('Choose an originally unknown SKU row and the exact saved file fingerprint.');
  const prior=await tx.select().from(items).where(and(...scope,eq(items.itemType,proofType),or(
    sql`${items.data}->>'reference' = ${data.reference}`,
    and(sql`${items.data}->>'sourceId' = ${sourceId}`,sql`${items.data}->>'rowNumber' = ${String(data.rowNumber)}`),
  ))).limit(2);
  if(prior.length){
    if(prior.length===1&&prior[0].createdByUserId===actorId&&Object.entries(data).every(([key,value])=>key==='observedSku'?
      String(prior[0].data.observedSku).toLowerCase()===String(value).toLowerCase():prior[0].data[key]===value))
      return {record:prior[0],replay:true};
    throw badState('This original unknown row or evidence reference already has a resolution.');
  }
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!unknownStillMatchesActiveTag(stock,data))
    throw badState('The exact barcode, active stock stage or reviewed version changed. Refresh and scan again.');
  const collisions=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,stockType),
    sql`lower(${items.data}->>'sku') = lower(${data.observedSku})`)).limit(2);
  if(collisions.length!==1||collisions[0].id!==stockId)
    throw badState('The scanned barcode is ambiguous. No original evidence was changed.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:proofType,status:'resolved',title:'Reviewed originally unknown POS SKU',
    data:{...data,observedSku:String(stock.data.sku),stockTitle:stock.title,stageAtReview:stock.status,
      originalDisposition:'missing_sku',reviewerId:actorId},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pos_unknown_sku_resolved',entityType:proofType,
    entityId:record.id,metadata:{moduleSlug:slug,sourceId,rowNumber:data.rowNumber,stockId,stockVersion:stock.version}});
  return {record,replay:false};
}
