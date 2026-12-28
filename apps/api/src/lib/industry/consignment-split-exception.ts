import {randomUUID} from 'node:crypto';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {attachConsignmentCustodyTermsAtIntake} from './consignment-custody-terms.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='consignment',receiptType='industry_v1:intake_split_exception',stockType='industry_v1:stock_item';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max;
const invalid=():never=>{throw new Error('Invalid reviewed split exception intake.');};
function label(v:unknown,min:number,max:number){
  if(typeof v!=='string')return invalid();
  const s=v.trim();
  return s.length>=min&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s)?s:invalid();
}
export function parseConsignmentSplitException(raw:unknown){
  const fields=['consignorId','agreementId','agreementVersion','baseShareBps','exceptionShareBps','sku','itemTitle','askingCents','reference','reason','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))return invalid();
  const d=raw as Record<string,unknown>;
  const {consignorId,agreementId,agreementVersion,baseShareBps,exceptionShareBps,askingCents}=d;
  if(!id(consignorId)||!id(agreementId)||!bounded(agreementVersion,1,2147483647)||!bounded(baseShareBps,0,10_000)||
    !bounded(exceptionShareBps,0,10_000)||exceptionShareBps===baseShareBps||!bounded(askingCents,1,99_999_999)||d.verified!==true)return invalid();
  const sku=label(d.sku,1,48).toUpperCase(),reference=label(d.reference,3,80).toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference))return invalid();
  return {consignorId,agreementId,agreementVersion,baseShareBps,exceptionShareBps,askingCents,sku,reference,
    itemTitle:label(d.itemTitle,2,96),reason:label(d.reason,10,160)};
}
export function matchesSplitExceptionPredecessor(data:Data,row:{id:string;version:number;data:Record<string,unknown>}|undefined){
  return !!row&&row.id===data.agreementId&&row.version===data.agreementVersion&&row.data.consignorShareBps===data.baseShareBps;
}
export async function recordConsignmentSplitException(
  tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,bad:(message:string)=>Error,
){
  // Caller is manager-only and holds the same module transaction lock as agreement activation and intake writes.
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug)];
  const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,receiptType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(2);
  if(prior.length){
    if(prior.length===1&&!prior[0].deletedAt&&prior[0].createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior[0].data[k]===v))
      return {record:prior[0],replay:true};
    throw bad('That split-exception reference belongs to a different intake.');
  }
  const activeLane=[...lane,isNull(items.deletedAt)];
  const today=new Date().toISOString().slice(0,10);
  const active=await tx.select().from(items).where(and(...activeLane,eq(items.itemType,'industry_v1:consignor_agreement'),eq(items.status,'recorded'),
    sql`${items.data}->>'consignorId' = ${data.consignorId}`,sql`${items.data}->>'effectiveOn' <= ${today}`))
    .orderBy(desc(sql`${items.data}->>'effectiveOn'`)).limit(2);
  const agreement=active[0];
  if(!agreement||!matchesSplitExceptionPredecessor(data,agreement)||agreement.data.effectiveOn===active[1]?.data.effectiveOn||
    typeof agreement.data.effectiveOn!=='string')throw bad('The active split agreement differs from the reviewed predecessor. Refresh the consignor before receiving.');
  const taken=await tx.select({id:items.id}).from(items).where(and(...activeLane,inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),
    sql`upper(btrim(${items.data}->>'sku')) = ${data.sku}`)).limit(1);
  if(taken.length)throw bad('That SKU already identifies existing stock. No new inventory was received.');
  const receiptId=randomUUID(),stockId=randomUUID();
  const terms:Data={consignorId:data.consignorId};
  await attachConsignmentCustodyTermsAtIntake(tx,tenantId,terms);
  await tx.insert(items).values({id:stockId,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:stockType,status:'received',
    title:String(data.itemTitle),data:{...terms,sku:data.sku,askingPriceCents:data.askingCents,consignorShareBps:data.exceptionShareBps,
      agreementId:agreement.id,agreementEffectiveOn:agreement.data.effectiveOn,intakeSplitExceptionId:receiptId,
      saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
  const [record]=await tx.insert(items).values({id:receiptId,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:receiptType,status:'recorded',
    title:'Reviewed one-item split exception',data:{...data,stockId,receivedOn:today,agreementEffectiveOn:agreement.data.effectiveOn}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_one_item_split_exception',
    entityType:receiptType,entityId:receiptId,metadata:{moduleSlug:slug,stockId,agreementId:agreement.id}});
  return {record,replay:false};
}
