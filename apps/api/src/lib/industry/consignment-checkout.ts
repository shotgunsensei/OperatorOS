import {randomUUID} from 'node:crypto';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {assertConsignmentCashShift} from './consignment-cash-shift.js';
import {applyConsignmentStockHold,consignmentContract,readConsignmentCheckoutLines,validateRecordedConsignmentTender} from './consignment.js';

type Data=Record<string,string|number|boolean|null>;
type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Failure=(message:string)=>Error;
type Scope={tenantId:string;actorId:string};
const moduleSlug='consignment';
const stockType='industry_v1:stock_item', receiptType='industry_v1:recorded_cart', closedType='industry_v1:period_statement';

type ReceiptRecoveryRow={id:string;status:string;createdByUserId:string;data:Data};
function sameRecordedCheckout(prior:Pick<ReceiptRecoveryRow,'createdByUserId'|'data'>,actorId:string,data:Data){
  return prior.createdByUserId===actorId&&(prior.data.drawerShiftId??null)===(data.drawerShiftId??null)&&
    (prior.data.pricingReview??null)===(data.pricingReview??null)&&Object.keys(data).every(key=>prior.data[key]===data[key]);
}
export function consignmentCheckoutRecoveryReceipt(rows:readonly ReceiptRecoveryRow[],actorId:string,data:Data){
  if(rows.length!==1||rows[0].status!=='recorded'||!sameRecordedCheckout(rows[0],actorId,data))return null;
  return {id:rows[0].id,tenderReference:String(rows[0].data.tenderReference)};
}
/** Called inside the already-held industry tenant+module transaction lock. No network, charge or payout. */
export async function recordConsignmentCheckout(
  tx:Transaction,{tenantId,actorId}:Scope,data:Data,badState:Failure,notFound:()=>Error,
){
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
  const [prior]=await tx.select().from(items).where(and(...lane,eq(items.itemType,receiptType),
    sql`lower(${items.data} ->> 'tenderReference') = lower(${data.tenderReference})`)).limit(1);
  if(prior){
    if(sameRecordedCheckout(prior,actorId,data))
      return {record:prior,replay:true};
    throw badState('This external tender reference is already recorded. Refresh receipts and do not record it again.');
  }

  if(data.pricingReview!==undefined)throw badState('New reviewed-pricing checkout is unavailable on this release. Recover any existing receipt; do not collect payment again.');
  const now=new Date(),today=now.toISOString().slice(0,10);
  if(data.recordedOn!==today)throw badState('This cart is for a different UTC date. Review the actual tender before continuing.');
  if(typeof data.drawerShiftId==='string')await assertConsignmentCashShift(tx,{tenantId,actorId},data.drawerShiftId,today,badState);
  const requested=readConsignmentCheckoutLines(data.itemRefs);
  const rows=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),inArray(items.id,requested.map(x=>x.id))));
  if(rows.length!==requested.length)throw notFound();
  const receiptId=randomUUID();
  const prepared=[];
  let proceeds=0;
  for(const entry of requested){
    const item=rows.find(x=>x.id===entry.id);
    if(!item)throw notFound();
    if(item.status!=='held'||item.version!==entry.version||item.data.askingPriceCents!==entry.askingCents)
      throw badState('A cart item changed or is no longer held. Refresh receipts and do not collect cash again.');
    const [statement]=await tx.select({data:items.data}).from(items).where(and(...lane,eq(items.itemType,closedType),
      sql`${items.data} ->> 'consignorId' = ${item.data.consignorId}`))
      .orderBy(desc(sql`${items.data} ->> 'periodThrough'`)).limit(1);
    if(statement&&today<=String(statement.data.periodThrough))throw badState('This sale date falls in a closed period.');
    const next={status:'sold',data:consignmentContract.stock_item.parse({...item.data,saleCents:entry.askingCents,saleDate:today,
      checkoutReceiptId:receiptId,checkoutTenderRef:data.tenderReference,
    })};
    try{
      applyConsignmentStockHold(next,item,actorId,now.getTime());
      consignmentContract.stock_item.validateState(next,item);
    }catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
    proceeds+=entry.askingCents;
    prepared.push({item,next,proceedsCents:entry.askingCents});
  }
  try{validateRecordedConsignmentTender(data,proceeds);}
  catch(error){if(error instanceof Error)throw badState(error.message);throw error;}

  // Validate the entire basket before the first write. Write and audit all
  // items plus the receipt in the same outer database transaction.
  const receiptLines=[];
  for(const {item,next,proceedsCents} of prepared){
    const [updated]=await tx.update(items).set({status:next.status,data:next.data,version:item.version+1,updatedAt:now})
      .where(and(...lane,eq(items.itemType,stockType),eq(items.id,item.id),eq(items.version,item.version))).returning({id:items.id});
    if(!updated)throw badState('A cart item changed. Refresh receipts before retrying.');
    receiptLines.push({id:item.id,title:item.title,sku:String(item.data.sku),proceedsCents});
    await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_industry_updated',
      entityType:stockType,entityId:item.id,metadata:{moduleSlug,from:'held',status:'sold',version:item.version+1,checkoutReceiptId:receiptId},
    });
  }
  const [record]=await tx.insert(items).values({id:receiptId,tenantId,createdByUserId:actorId,moduleSlug,itemType:receiptType,
    title:'Recorded checkout',status:'recorded',data:{...data,proceedsCents:proceeds,itemCount:prepared.length,receiptLines:JSON.stringify(receiptLines)},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_checkout_recorded',
    entityType:receiptType,entityId:receiptId,metadata:{moduleSlug,itemCount:prepared.length,recordedTenderCents:data.recordedTenderCents,drawerShiftId:data.drawerShiftId??null},
  });
  return {record,replay:false};
}
