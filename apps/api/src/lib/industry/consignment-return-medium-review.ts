import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {originalUntaxedReturnLine} from './consignment-checkout-line-return.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type ErrorFor=(message:string)=>Error;
const slug='consignment',kind='industry_v1:return_medium_review';
const keys=['returnId','returnVersion','cents','refundReference','medium','evidenceReference','reason','priorReviewId','reviewed'];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const bounded=(v:unknown,maximum:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=maximum;
const choices=['unresolved','external_cash','external_card','documented_external_store_credit'] as const;
const fail=():never=>{throw new Error('Invalid exact refund medium evidence.');};
export function parseReturnMediumReview(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return fail();
  const {returnId,returnVersion,cents,refundReference,medium,evidenceReference,reason,priorReviewId,reviewed}=raw as Record<string,unknown>;
  if(!uuid(returnId)||!bounded(returnVersion,2147483647)||!bounded(cents,99_999_999)||typeof refundReference!=='string'||
    !refundReference.trim()||refundReference.length>90||!/^[\x20-\x7E]+$/.test(refundReference)||
    !choices.some(choice=>choice===medium)||typeof evidenceReference!=='string'||typeof reason!=='string'||
    (priorReviewId!==null&&!uuid(priorReviewId))||reviewed!==true)return fail();
  const ref=evidenceReference.trim().toUpperCase(),note=reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(ref)||note.length<10||note.length>160||/[\x00-\x1F\x7F]/.test(note))return fail();
  return {returnId,returnVersion,cents,refundReference,medium:String(medium),evidenceReference:ref,reason:note,priorReviewId};
}
export function canRecordReturnMedium(originalActor:string,reviewer:string,priorId:string|null,
  history:ReadonlyArray<{id:string;medium:unknown}>,medium:unknown){
  if(originalActor===reviewer)return false;
  if(!history.length)return priorId===null;
  return history.length===1&&history[0].id===priorId&&history[0].medium==='unresolved'&&medium!=='unresolved';
}
export async function recordReturnMediumReview(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,bad:ErrorFor,missing:ErrorFor){
  // Existing module lock covers both native returns and evidence review. No cash, stock or payable writes.
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const [source]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:checkout_line_return'),
    eq(items.status,'recorded'),eq(items.id,String(data.returnId)))).limit(1);
  if(!source)throw missing('Original native return not found.');
  if(source.version!==data.returnVersion||source.data.refundedItemCents!==data.cents||source.data.refundReference!==data.refundReference||
    !uuid(source.data.checkoutId)||!uuid(source.data.stockId))throw bad('Original return version, reference or exact cents changed.');
  const [receipt]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:recorded_cart'),
    eq(items.status,'recorded'),eq(items.id,source.data.checkoutId))).limit(1);
  const [stock]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),
    eq(items.status,'sale_returned'),eq(items.id,source.data.stockId))).limit(1);
  const line=receipt&&originalUntaxedReturnLine(receipt.data,source.data);
  if(!stock||!line||line.cents!==data.cents||stock.data.sku!==line.sku||stock.data.returnReceiptId!==source.id||
    stock.data.checkoutReceiptId!==receipt?.id||stock.data.refundedItemCents!==line.cents||
    stock.data.refundReceiptReference!==data.refundReference||stock.data.returnDate!==source.data.returnDate||
    typeof source.data.expectedVersion!=='number'||stock.version!==source.data.expectedVersion+1)
    throw bad('The exact untaxed original sale, reversed stock or refund evidence is incomplete.');
  if(source.createdByUserId===actorId)throw bad('A different manager must review the original recorded return.');
  const existing=await tx.select().from(items).where(and(...lane,eq(items.itemType,kind),
    sql`${items.data}->>'evidenceReference' = ${data.evidenceReference}`)).limit(2);
  if(existing.length){
    if(existing.length===1&&existing[0].status==='recorded'&&existing[0].createdByUserId===actorId&&
      Object.entries(data).every(([k,v])=>existing[0].data[k]===v))return {record:existing[0],replay:true};
    throw bad('This evidence reference is already linked to another review.');
  }
  const history=await tx.select().from(items).where(and(...lane,eq(items.itemType,kind),
    sql`${items.data}->>'returnId' = ${source.id}`)).orderBy(asc(items.createdAt),asc(items.id)).limit(3);
  if(!canRecordReturnMedium(source.createdByUserId,actorId,typeof data.priorReviewId==='string'?data.priorReviewId:null,
    history.map(row=>({id:row.id,medium:row.data.medium})),data.medium))
    throw bad('The prior review is stale or already resolved. No existing evidence was overwritten.');
  const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:kind,status:'recorded',
    title:'Reviewed original refund medium',data:{...data,checkoutId:receipt!.id,stockId:stock.id,originalReturnOn:source.data.returnDate,
      recordedOn:new Date().toISOString().slice(0,10),fundsMoved:false,creditIssued:false}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_return_medium_reviewed',entityType:kind,entityId:record.id,
    metadata:{moduleSlug:slug,returnId:source.id,medium:data.medium}});
  return {record,replay:false};
}
