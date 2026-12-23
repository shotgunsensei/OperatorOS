import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {consignmentContract,prepareConsignmentPayoutLines,validateConsignmentPayoutRecorded} from './consignment.js';

type Data=Record<string,string|number|boolean|null>;
type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
const validId=(id:Data[string])=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const moduleSlug='consignment';
const stockType='industry_v1:stock_item',receiptType='industry_v1:recorded_batch_payout',
  draftType='industry_v1:payout_worksheet',statementType='industry_v1:period_statement',adjustmentType='industry_v1:period_adjustment';
const scope=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
const matchingRef=(ref:Data[string])=>sql`lower(${items.data} ->> 'externalPayoutRef') = lower(${ref})`;

async function latestWorksheetStatement(tx:Transaction,tenantId:string,consignorId:Data[string],statementId:Data[string],
  badState:Failure,notFound:()=>Error) {
  if(!validId(statementId)||!validId(consignorId))throw notFound();
  const statementLane=[...scope(tenantId),eq(items.itemType,statementType),eq(items.status,'closed')];
  const who=sql`${items.data} ->> 'consignorId' = ${consignorId}`;
  const [selected]=await tx.select().from(items).where(and(...statementLane,who,eq(items.id,String(statementId)))).limit(1);
  if(!selected)throw notFound();
  const {periodThrough,closingCents,sourceDigest}=selected.data;
  const day=typeof periodThrough==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(periodThrough)?new Date(periodThrough+'T00:00:00Z'):null;
  if(typeof periodThrough!=='string'||!Number.isSafeInteger(selected.version)||selected.version<1||!day||!Number.isFinite(+day)||
    day.toISOString().slice(0,10)!==periodThrough||periodThrough>=new Date().toISOString().slice(0,10)||
    typeof closingCents!=='number'||!Number.isSafeInteger(closingCents)||
    typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest))
    throw badState('This exact closed statement cannot be verified. Review the archive before preparing or recording a payout.');
  const [latest,next]=await tx.select({id:items.id,through:sql<string>`${items.data} ->> 'periodThrough'`})
    .from(items).where(and(...statementLane,who))
    .orderBy(desc(sql`${items.data} ->> 'periodThrough'`)).limit(2);
  if(latest&&next&&latest.through===next.through)
    throw badState('The latest closed statement is ambiguous. Review the archive before preparing or recording a payout.');
  if(latest?.id!==selected.id)throw badState('Use the most recent closed statement; do not reuse an older payable balance.');
  return selected;
}
async function currentOpenLines(tx:Transaction,tenantId:string,statement:Awaited<ReturnType<typeof latestWorksheetStatement>>,badState:Failure) {
  const lane=scope(tenantId);
  const party=sql`${items.data} ->> 'consignorId' = ${statement.data.consignorId}`;
  const [hasAdjustment]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,adjustmentType),party,
    sql`${items.data} ->> 'effectiveOn' <= ${statement.data.periodThrough}`)).limit(1);
  if(hasAdjustment)throw badState('This consignor has recorded corrections. Reconcile them separately with finance before preparing a worksheet.');
  const rows=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.status,'sold'),party,
    sql`${items.data} ->> 'saleDate' <= ${statement.data.periodThrough}`)).limit(25);
  try {
    const {payouts,total}=prepareConsignmentPayoutLines(rows,Number(statement.data.closingCents));
    const lines=payouts.map(line=>{
      const stock=rows.find(r=>r.id===line.id)!;
      return {id:stock.id,title:stock.title,sku:String(stock.data.sku),version:stock.version,consignorCents:line.consignorCents};
    });
    return {rows,total,lines,encoded:JSON.stringify(lines)};
  } catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
}

/** This guards the existing single-item manual path from reusing an already recorded batch reference. */
export async function assertConsignmentBatchReferenceUnused(tx:Transaction,tenantId:string,reference:Data[string],badState:Failure){
  if(typeof reference!=='string')return;
  const [existing]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId),eq(items.itemType,receiptType),
    matchingRef(reference))).limit(1);
  if(existing)throw badState('That reference belongs to a recorded batch payout. Do not record it again.');
}

/** Called only inside the authenticated, manager-guarded, serialized tenant module transaction. No funds move. */
export async function createConsignmentPayoutWorksheet(tx:Transaction,s:Scope,data:Data,badState:Failure,notFound:()=>Error){
  const statement=await latestWorksheetStatement(tx,s.tenantId,data.consignorId,data.statementId,badState,notFound);
  const open=await currentOpenLines(tx,s.tenantId,statement,badState);
  const fingerprint=createHash('sha256').update(JSON.stringify({statementId:statement.id,lines:open.lines})).digest('hex');
  const [existing]=await tx.select().from(items).where(and(...scope(s.tenantId),eq(items.itemType,draftType),
    sql`${items.data} ->> 'fingerprint' = ${fingerprint}`)).limit(1);
  if(existing)return {record:existing,replay:true};
  const [record]=await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug,itemType:draftType,
    title:'Draft payout worksheet',status:'draft',data:{...data,fingerprint,worksheetLines:open.encoded,itemCount:open.lines.length,
      totalCents:open.total,periodThrough:String(statement.data.periodThrough),month:String(statement.data.month),
      consignorTitle:String(statement.data.consignorTitle),consignorReference:String(statement.data.consignorReference)},
  }).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:'consignment_payout_worksheet_prepared',
    entityType:draftType,entityId:record.id,metadata:{moduleSlug,statementId:statement.id,itemCount:open.lines.length},
  });
  return {record,replay:false};
}
export async function recordConsignmentBatchPayout(tx:Transaction,s:Scope,data:Data,badState:Failure,notFound:()=>Error){
  const lane=scope(s.tenantId);
  if(!validId(data.worksheetId))throw notFound();
  const [draft]=await tx.select().from(items).where(and(...lane,eq(items.itemType,draftType),eq(items.id,String(data.worksheetId)))).limit(1);
  if(!draft)throw notFound();
  const [prior]=await tx.select().from(items).where(and(...lane,eq(items.itemType,receiptType),
    sql`(${items.data} ->> 'worksheetId' = ${data.worksheetId} OR ${matchingRef(data.externalPayoutRef)})`)).limit(1);
  if(prior){
    if(Object.keys(data).every(key=>prior.data[key]===data[key]))return {record:prior,replay:true};
    throw badState('This worksheet or payout reference already has a recorded result. Do not record or pay it again.');
  }
  const [manual]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.status,'settled'),
    sql`lower(${items.data} ->> 'settlementReference') = lower(${data.externalPayoutRef})`)).limit(1);
  if(manual)throw badState('A manual settlement already uses that reference. Review it before recording a batch.');
  const statement=await latestWorksheetStatement(tx,s.tenantId,draft.data.consignorId,draft.data.statementId,badState,notFound);
  const open=await currentOpenLines(tx,s.tenantId,statement,badState);
  if(open.encoded!==draft.data.worksheetLines||open.total!==draft.data.totalCents)
    throw badState('The worksheet no longer matches current unpaid items. Keep the external evidence and review it with finance.');
  const today=new Date().toISOString().slice(0,10);
  try {validateConsignmentPayoutRecorded(String(draft.data.periodThrough),String(data.externalPaidOn),today,open.total,Number(data.recordedPayoutCents));}
  catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
  const receiptId=randomUUID();
  for(const line of open.lines){
    const item=open.rows.find(r=>r.id===line.id)!;
    const settled={status:'settled',data:consignmentContract.stock_item.parse({...item.data,settledDate:data.externalPaidOn,
      settlementReference:data.externalPayoutRef,payoutReceiptId:receiptId})};
    try {consignmentContract.stock_item.validateState(settled,item);}
    catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
    const [updated]=await tx.update(items).set({status:settled.status,data:settled.data,version:item.version+1,updatedAt:new Date()})
      .where(and(...lane,eq(items.itemType,stockType),eq(items.id,item.id),eq(items.version,line.version))).returning({id:items.id});
    if(!updated)throw badState('A payout item changed. Refresh before continuing.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:'consignment_industry_updated',entityType:stockType,
      entityId:line.id,metadata:{moduleSlug,from:'sold',status:'settled',payoutReceiptId:receiptId,consignorCents:line.consignorCents},
    });
  }
  const [record]=await tx.insert(items).values({id:receiptId,tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug,itemType:receiptType,
    title:'External payout recorded',status:'recorded',data:{...data,statementId:statement.id,consignorId:String(statement.data.consignorId),
      itemCount:open.lines.length,worksheetLines:open.encoded},
  }).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:'consignment_payout_recorded',
    entityType:receiptType,entityId:receiptId,metadata:{moduleSlug,worksheetId:draft.id,itemCount:open.lines.length},
  });
  return {record,replay:false};
}
