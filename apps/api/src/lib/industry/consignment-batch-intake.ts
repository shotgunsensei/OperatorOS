import {randomUUID} from 'node:crypto';
import {and,desc,eq,inArray,isNull,ne,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {attachConsignmentCustodyTermsAtIntake} from './consignment-custody-terms.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
type IntakeLine={title:string;sku:string;askingCents:number;condition:string;category:string};
export const BATCH_CONDITIONS=['new','excellent','good','fair','needs_review'] as const;
const slug='consignment',stockType='industry_v1:stock_item',receiptType='industry_v1:batch_intake',agreementType='industry_v1:consignor_agreement';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const safeSku=/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/;
const number=(v:unknown,low:number,high:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=low&&v<=high;
const failure=():never=>{throw new Error('CONSIGNMENT_BATCH_INTAKE_INVALID');};
function read(raw:unknown,fields:string[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))
    return failure();
  return raw as Record<string,unknown>;
}
function label(raw:unknown,min:number,max:number){
  if(typeof raw!=='string')return failure();
  const v=raw.trim();
  return v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v:failure();
}
export function parseConsignmentBatchIntake(raw:unknown):Data{
  const body=read(raw,['consignorId','reference','consignorShareBps','rowsA','rowsB','verified']);
  if(typeof body.consignorId!=='string'||!uuid.test(body.consignorId)||!number(body.consignorShareBps,0,10_000)||
    body.verified!==true||typeof body.reference!=='string')return failure();
  const reference=body.reference.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference))return failure();
  function rows(wire:unknown):unknown[]{
    if(typeof wire!=='string'||wire.length>2000)return failure();
    try{const parsed=JSON.parse(wire);return Array.isArray(parsed)&&parsed.length<=4?parsed:failure();}
    catch{return failure();}
  }
  const requested=[...rows(body.rowsA),...rows(body.rowsB)];
  if(!requested.length||requested.length>8)return failure();
  const seen=new Set<string>();
  const lines=requested.map(rawLine=>{
    const line=read(rawLine,['title','sku','askingCents','condition','category']);
    const title=label(line.title,2,96),sku=label(line.sku,1,48).toUpperCase(),category=label(line.category,2,32);
    if(!safeSku.test(sku)||seen.has(sku)||!number(line.askingCents,1,99_999_999)||typeof line.condition!=='string'||
      !BATCH_CONDITIONS.some(condition=>condition===line.condition))return failure();
    seen.add(sku);
    return {title,sku,askingCents:line.askingCents,condition:line.condition,category};
  });
  return {consignorId:body.consignorId,reference,consignorShareBps:body.consignorShareBps,requestedRows:JSON.stringify(lines)};
}
const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
/** Existing single intake can retain old duplicate cases but cannot duplicate a protected batch SKU. */
export async function assertConsignmentBatchSkuAvailable(tx:Tx,tenantId:string,sku:unknown,exceptId:string|null,badState:Failure){
  const [prior]=await tx.select({id:items.id}).from(items).where(and(...lane(tenantId),inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),
    sql`(${items.itemType} = 'industry_v1:owned_stock_item' OR ${items.data} ? 'batchIntakeId' OR ${items.data} ? 'intakeSplitExceptionId')`,sql`lower(btrim(${items.data}->>'sku')) = lower(btrim(${String(sku)}))`,exceptId?ne(items.id,exceptId):undefined)).limit(1);
  if(prior)throw badState('This SKU belongs to reviewed intake and cannot be duplicated.');
}
export async function recordConsignmentBatchIntake(
  tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Failure,
){
  const scope=lane(tenantId);
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))return {record:prior,replay:true};
    throw badState('This intake reference belongs to a different reviewed batch.');
  }
  const lines=JSON.parse(String(data.requestedRows)) as IntakeLine[];
  for(const line of lines){
    const [taken]=await tx.select({id:items.id}).from(items).where(and(...scope,inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),
      sql`lower(btrim(${items.data}->>'sku')) = lower(${line.sku})`)).limit(1);
    if(taken)throw badState('A reviewed SKU is already in this shop. No batch item was received.');
  }
  const today=new Date().toISOString().slice(0,10);
  const [active]=await tx.select({id:items.id,data:items.data}).from(items).where(and(...scope,eq(items.itemType,agreementType),
    sql`${items.data}->>'consignorId' = ${data.consignorId}`,sql`${items.data}->>'effectiveOn' <= ${today}`))
    .orderBy(desc(sql`${items.data}->>'effectiveOn'`)).limit(1);
  if(active&&active.data.consignorShareBps!==data.consignorShareBps)
    throw badState('The current consignor agreement changed. Refresh the split before receiving any item.');
  const receiptId=randomUUID();
  const terms:Data={consignorId:data.consignorId};
  await attachConsignmentCustodyTermsAtIntake(tx,tenantId,terms);
  const ids=lines.map(line=>({id:randomUUID(),...line}));
  await tx.insert(items).values(ids.map(line=>({
    id:line.id,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:stockType,status:'received',title:line.title,
    data:{...terms,sku:line.sku,askingPriceCents:line.askingCents,consignorShareBps:data.consignorShareBps,
      saleCents:null,saleDate:null,settledDate:null,settlementReference:null,
      batchIntakeId:receiptId,batchCondition:line.condition,batchCategory:line.category,
      ...(active?{agreementId:active.id,agreementEffectiveOn:String(active.data.effectiveOn)}:{})},
  })));
  const [record]=await tx.insert(items).values({
    id:receiptId,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:receiptType,status:'recorded',title:'Reviewed batch intake',
    data:{...data,...terms,itemCount:ids.length,receivedOn:today,receiptRows:JSON.stringify(ids),
      ...(active?{agreementId:active.id,agreementEffectiveOn:String(active.data.effectiveOn)}:{})},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_batch_intake_recorded',entityType:receiptType,
    entityId:record.id,metadata:{moduleSlug:slug,consignorId:data.consignorId,reference:data.reference,itemIds:ids.map(line=>line.id)}});
  return {record,replay:false};
}
