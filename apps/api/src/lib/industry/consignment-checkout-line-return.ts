import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import {randomUUID} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {applyConsignmentSaleReturn,consignmentContract,readConsignmentCheckoutLines} from './consignment.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;actorId:string};
type ErrorFor=(text:string)=>Error;
const slug='consignment',stockType='industry_v1:stock_item',checkoutType='industry_v1:recorded_cart',returnType='industry_v1:checkout_line_return';

export function originalUntaxedReturnLine(receipt:Data,command:Data){
  if(receipt.externalTaxCents!==0||typeof receipt.drawerShiftId==='string'||receipt.tenderReference!==command.originalReference||
    typeof receipt.receiptLines!=='string'||receipt.receiptLines.length>6000)return null;
  try{
    const lines=JSON.parse(receipt.receiptLines);
    if(!Array.isArray(lines)||lines.length<1||lines.length>8||lines.length!==receipt.itemCount)return null;
    const seen=new Set<string>();
    let total=0;
    for(const line of lines){
      if(!line||typeof line.id!=='string'||seen.has(line.id)||typeof line.sku!=='string'||
        !Number.isSafeInteger(line.proceedsCents)||line.proceedsCents<1||line.proceedsCents>99_999_999)return null;
      seen.add(line.id);total+=line.proceedsCents;
    }
    if(receipt.proceedsCents!==total||receipt.recordedTenderCents!==total)return null;
    if(receipt.pricingReview!==undefined){
      const pricing=consignmentCheckoutPricing(readConsignmentCheckoutLines(receipt.itemRefs),receipt.pricingReview);
      if(pricing.taxCents!==0||pricing.proceedsCents!==total||pricing.netLines.length!==lines.length||
        lines.some(l=>!pricing.netLines.some(r=>r.id===l.id&&r.proceedsCents===l.proceedsCents&&r.askingCents===l.askingCents&&r.discountCents===l.discountCents)))return null;
    }
    const line=lines.find(item=>item.id===command.stockId);
    if(!line||line.proceedsCents!==command.refundedItemCents)return null;
    return {sku:String(line.sku),cents:Number(line.proceedsCents),basketSize:lines.length};
  }catch{return null;}
}
export function returnStillMatchesStock(command:Data,receipt:Data,line:{sku:string;cents:number},
  stock:{status:string;version:number;data:Data}){
  return stock.status==='sold'&&stock.version===command.expectedVersion&&stock.data.checkoutReceiptId===command.checkoutId&&
    stock.data.checkoutTenderRef===command.originalReference&&stock.data.sku===line.sku&&stock.data.saleCents===line.cents&&
    stock.data.saleDate===receipt.recordedOn;
}

/** Manager's externally completed, untaxed receipt line return, under the shared Consignment transaction lock. */
export async function recordConsignmentCheckoutLineReturn(tx:Tx,{tenantId,actorId}:Actor,data:Data,
  closedThrough:(consignorId:string)=>Promise<string|null>,badState:ErrorFor,notFound:()=>Error){
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const checkoutId=String(data.checkoutId),stockId=String(data.stockId);
  const [prior]=await tx.select().from(items).where(and(...lane,eq(items.itemType,returnType),
    sql`lower(${items.data}->>'refundReference') = lower(${data.refundReference})`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('This refund reference already identifies a different recorded return.');
  }
  const [receipt]=await tx.select({data:items.data}).from(items).where(and(...lane,eq(items.itemType,checkoutType),
    eq(items.status,'recorded'),eq(items.id,checkoutId))).limit(1);
  if(!receipt)throw notFound();
  if(receipt.data.externalTaxCents!==0)
    throw badState('A taxed basket needs finance review. This workflow does not allocate original tax or refund funds.');
  if(typeof receipt.data.drawerShiftId==='string')
    throw badState('Cash-shift-linked returns require separate register reconciliation. No return was recorded here.');
  const line=originalUntaxedReturnLine(receipt.data,data);
  if(!line)throw badState('Match the exact original checkout reference and amount for one original receipt line.');
  const [stock]=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!returnStillMatchesStock(data,receipt.data,line,stock))
    throw badState('This item is not the exact unreturned, unsettled stock line on that receipt.');
  const closed=await closedThrough(String(stock.data.consignorId));
  if(closed&&String(data.returnDate)<=closed)
    throw badState('The refund date is in an archived period. Keep the actual date and refer this to finance.');
  const [existing]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.status,'sale_returned'),
    sql`lower(${items.data}->>'refundReceiptReference')=lower(${data.refundReference})`)).limit(1);
  if(existing)throw badState('That refund evidence has already been used for an original stock line.');
  const returnId=randomUUID(),now=new Date();
  const next:{status:string;data:Data}={status:'sale_returned',data:{...stock.data,returnDate:data.returnDate,saleReceiptReference:data.originalReference,
    refundReceiptReference:data.refundReference,returnDisposition:data.disposition,refundedItemCents:data.refundedItemCents,returnReceiptId:returnId}};
  try{
    applyConsignmentSaleReturn(next,stock,now.toISOString().slice(0,10));
    next.data=consignmentContract.stock_item.parse(next.data);
    consignmentContract.stock_item.validateState(next,stock);
  }catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
  const [updated]=await tx.update(items).set({status:'sale_returned',data:next.data,version:stock.version+1,updatedAt:now})
    .where(and(...lane,eq(items.id,stockId),eq(items.itemType,stockType),eq(items.status,'sold'),eq(items.version,stock.version)))
    .returning({id:items.id});
  if(!updated)throw badState('The original stock line changed. Refresh the receipt before trying again.');
  const [record]=await tx.insert(items).values({
    id:returnId,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:returnType,status:'recorded',title:'Recorded original checkout line return',
    data:{...data,sku:line.sku,basketSize:line.basketSize,consignorShareReversalCents:next.data.returnConsignorCents,
      shopShareReversalCents:next.data.returnShopCents},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_checkout_line_return_recorded',
    entityType:returnType,entityId:record.id,metadata:{moduleSlug:slug,checkoutId,stockId,refundReference:data.refundReference,
      refundCents:line.cents,disposition:data.disposition,priorVersion:stock.version,stockVersion:stock.version+1}});
  return {record,replay:false};
}
