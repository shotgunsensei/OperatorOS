import {randomUUID} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;actorId:string};
type Fail=(message:string)=>Error;
type Data=Record<string,string|number|boolean|null>;
const moduleSlug='consignment',stockType='industry_v1:stock_item',transferType='industry_v1:bin_transfer';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function invalid():never {throw new Error('CONSIGNMENT_BIN_TRANSFER_INVALID');}
export function normalizeConsignmentBin(raw:unknown) {
  if(typeof raw!=='string')return invalid();
  const code=raw.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(code))return invalid();
  return code;
}
export function parseConsignmentBinTransfer(raw:unknown):Data{
  const keys=['stockId','expectedVersion','expectedFrom','destination','sku','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid();
  const row=raw as Record<string,unknown>;
  const correcting=Object.hasOwn(row,'correctsId');
  if(Object.keys(row).length!==keys.length+(correcting?1:0)||keys.some(key=>!Object.hasOwn(row,key))||
    (correcting&&(typeof row.correctsId!=='string'||!uuid.test(row.correctsId)||row.expectedFrom===null)))return invalid();
  if(typeof row.stockId!=='string'||!uuid.test(row.stockId)||typeof row.expectedVersion!=='number'||
    !Number.isSafeInteger(row.expectedVersion)||row.expectedVersion<1||row.expectedVersion>2147483646||
    typeof row.sku!=='string'||typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)return invalid();
  const sku=row.sku.trim(),reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  const expectedFrom=row.expectedFrom===null?null:normalizeConsignmentBin(row.expectedFrom);
  const destination=normalizeConsignmentBin(row.destination);
  if(!sku||sku.length>48||! /^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<5||reason.length>180||
    expectedFrom===destination)return invalid();
  return {stockId:row.stockId,expectedVersion:row.expectedVersion,expectedFrom,destination,sku,reference,reason,
    ...(correcting?{correctsId:String(row.correctsId)}:{})};
}
export function consignmentBinTransferIsCurrent(cmd:Data,stock:{version:number;status:string;data:Record<string,unknown>},allowWithdrawn=false){
  return (stock.status==='received'||stock.status==='on_floor'||allowWithdrawn&&stock.status==='withdrawn')&&stock.version===cmd.expectedVersion&&
    (stock.data.binCode??null)===cmd.expectedFrom&&String(stock.data.sku).toLowerCase()===String(cmd.sku).toLowerCase();
}

export function originalConsignmentBinCorrectionMatches(cmd:Data,stock:{id:string;version:number;status:string;data:Record<string,unknown>},
  original:{id:string;status:string;data:Record<string,unknown>}){
  const old=original.data;
  return cmd.correctsId===original.id&&original.status==='recorded'&&old.correctsId==null&&
    stock.id===cmd.stockId&&old.stockId===stock.id&&stock.data.binTransferId===original.id&&
    old.stageAtMove===stock.status&&old.newVersion===stock.version&&old.expectedVersion===stock.version-1&&
    typeof old.expectedFrom==='string'&&old.expectedFrom===cmd.destination&&old.destination===cmd.expectedFrom&&
    typeof old.sku==='string'&&old.sku===stock.data.sku&&cmd.sku===old.sku&&cmd.reference!==old.reference&&
    consignmentBinTransferIsCurrent(cmd,stock);
}

/** Call only inside the existing tenant + Consignment advisory lock. No price, stock stage or ledger change. */
export async function recordConsignmentBinTransfer(tx:Tx,{tenantId,actorId}:Scope,data:Data,badState:Fail,notFound:()=>Error,allowWithdrawn=false){
  const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,transferType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>key==='sku'
      ?String(prior.data.sku).toLowerCase()===String(value).toLowerCase():prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('The inventory move reference is already in use.');
  }
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,String(data.stockId)))).limit(1);
  if(!stock)throw notFound();
  if(!consignmentBinTransferIsCurrent(data,stock,allowWithdrawn)||allowWithdrawn&&(stock.status!=='withdrawn'||!!data.correctsId))
    throw badState('The item tag, source bin, stage or version changed. Refresh and rescan; no location changed.');
  if(data.correctsId){
    const [original]=await tx.select().from(items).where(and(...scope,eq(items.id,String(data.correctsId)),eq(items.itemType,transferType))).limit(1);
    if(!original||!originalConsignmentBinCorrectionMatches(data,stock,original))
      throw badState('This move is no longer the latest exact named-bin evidence. Nothing was corrected.');
  }
  const matching=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,stockType),
    sql`lower(${items.data}->>'sku') = lower(${data.sku})`)).limit(2);
  if(matching.length!==1||matching[0].id!==stock.id)
    throw badState('This tag is ambiguous. Resolve the duplicate before changing locations.');
  const now=new Date(), id=randomUUID();
  const [changed]=await tx.update(items).set({
    data:{...stock.data,binCode:data.destination,binTransferId:id},version:stock.version+1,updatedAt:now,
  }).where(and(...scope,eq(items.id,stock.id),eq(items.itemType,stockType),eq(items.status,stock.status),eq(items.version,stock.version)))
    .returning({id:items.id});
  if(!changed)throw badState('The inventory item changed. Refresh and rescan.');
  const [record]=await tx.insert(items).values({
    id,tenantId,createdByUserId:actorId,moduleSlug,itemType:transferType,status:'recorded',title:'Stock bin movement',
    data:{...data,sku:String(stock.data.sku),stockTitle:stock.title,stageAtMove:stock.status,newVersion:stock.version+1},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_bin_transferred',entityType:transferType,
    entityId:record.id,metadata:{moduleSlug,stockId:stock.id,reference:data.reference,from:data.expectedFrom,to:data.destination,
      ...(data.correctsId?{correctsId:data.correctsId}:{})}});
  return {record,replay:false};
}
