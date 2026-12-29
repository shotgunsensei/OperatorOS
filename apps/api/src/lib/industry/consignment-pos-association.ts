import {posSourceIsSuperseded} from './consignment-pos-source-replacement.js';
import {and,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
const slug='consignment',sourceType='industry_v1:pos_evidence_review',stockType='industry_v1:stock_item';
const checkoutType='industry_v1:recorded_cart',linkType='industry_v1:pos_sale_association';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const number=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const date=(value:unknown):string|null=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value?value:null;
};
export function parseConsignmentPosAssociation(raw:unknown):Data{
  const fail=()=>new Error('CONSIGNMENT_POS_ASSOCIATION_INVALID');
  const required=['sourceId','sourceSha256','rowNumber','stockId','expectedVersion','sourceSku','sourceSaleOn','externalReference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==required.length||
    required.some(k=>!Object.hasOwn(raw,k)))throw fail();
  const r=raw as Record<string,unknown>,sourceSaleOn=date(r.sourceSaleOn);
  if(!isId(r.sourceId)||!isId(r.stockId)||!number(r.rowNumber,2,1001)||!number(r.expectedVersion,1,2147483647)||
    typeof r.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(r.sourceSha256)||typeof r.sourceSku!=='string'||!sourceSaleOn||
    typeof r.externalReference!=='string'||typeof r.reason!=='string'||r.reviewed!==true)throw fail();
  const sourceSku=r.sourceSku.trim(),externalReference=r.externalReference.trim(),reason=r.reason.trim();
  if(!sourceSku||sourceSku.length>48||!externalReference||externalReference.length>90||reason.length<8||reason.length>180)
    throw fail();
  return {sourceId:r.sourceId,sourceSha256:r.sourceSha256,rowNumber:r.rowNumber,stockId:r.stockId,expectedVersion:r.expectedVersion,
    sourceSku,sourceSaleOn,externalReference,reason};
}
export function findPosPositiveBasis(source:Data,command:Data){
  if(source.sourceSha256!==command.sourceSha256)return null;
  try{
    const evidence=decodeConsignmentPosEvidence(source).lines.find(line=>line.line===command.rowNumber);
    return evidence?.reason==='matched'&&evidence.basis>0?evidence.basis:null;
  }catch{return null;}
}
export function matchesExistingPosSale(stock:{version:number;status:string;data:Data},command:Data,basis:number){
  return ['sold','settled'].includes(stock.status)&&stock.version===command.expectedVersion&&stock.data.saleCents===basis&&
    typeof stock.data.sku==='string'&&stock.data.sku.toLowerCase()===String(command.sourceSku).toLowerCase()&&
    stock.data.saleDate===command.sourceSaleOn&&stock.data.checkoutTenderRef===command.externalReference&&isId(stock.data.checkoutReceiptId);
}
export function matchesExistingPosReceipt(receipt:Data,command:Data,basis:number){
  if(receipt.tenderReference!==command.externalReference||receipt.recordedOn!==command.sourceSaleOn||
    typeof receipt.receiptLines!=='string'||receipt.receiptLines.length>6000)return false;
  try{
    const lines=JSON.parse(receipt.receiptLines);
    if(!Array.isArray(lines)||!lines.length||lines.length>8)return false;
    const matching=lines.filter(line=>line&&line.id===command.stockId);
    return matching.length===1&&matching[0].proceedsCents===basis&&typeof matching[0].sku==='string'&&
      matching[0].sku.toLowerCase()===String(command.sourceSku).toLowerCase();
  }catch{return false;}
}
/** Under the standard tenant + Consignment lock. Association evidence only; never creates or updates a sale. */
export async function recordConsignmentPosAssociation(tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Failure,notFound:()=>Error){
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const [source]=await tx.select({data:items.data}).from(items)
    .where(and(...lane,eq(items.itemType,sourceType),eq(items.status,'recorded'),eq(items.id,String(data.sourceId)))).limit(1);
  if(!source)throw notFound();
  const basis=findPosPositiveBasis(source.data,data);
  if(basis===null)throw badState('Choose one positive matched row from the original saved POS fingerprint.');
  const stockId=String(data.stockId);
  const existing=await tx.select().from(items).where(and(...lane,eq(items.itemType,linkType),or(
    sql`${items.data}->>'stockId' = ${stockId}`,
    and(sql`${items.data}->>'sourceId' = ${data.sourceId}`,sql`${items.data}->>'rowNumber' = ${String(data.rowNumber)}`),
  ))).limit(2);
  if(existing.length){
    if(existing.length===1&&existing[0].createdByUserId===actorId&&Object.entries(data).every(([key,value])=>key==='sourceSku'?
      String(existing[0].data.sourceSku).toLowerCase()===String(value).toLowerCase():existing[0].data[key]===value))
      return {record:existing[0],replay:true};
    throw badState('This source row or original sale already has a POS evidence association.');
  }
  if(await posSourceIsSuperseded(tx,tenantId,String(data.sourceId)))throw badState('This original source was replaced by a corrected export. Open the corrected source.');
  const [stock]=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!matchesExistingPosSale(stock,data,basis))
    throw badState('The recorded sale version, SKU, original date, exact cents or checkout reference did not match.');
  // New source associations must identify one physical inventory tag across
  // both ownership ledgers. Original actor-bound replay above stays readable.
  const exactTags=await tx.select({id:items.id}).from(items).where(and(...lane,inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=upper(btrim(${String(stock.data.sku)}))`)).limit(2);
  if(exactTags.length!==1||exactTags[0].id!==stockId)throw badState('The original physical stock tag is ambiguous. No association was recorded.');
  const checkoutId=String(stock.data.checkoutReceiptId);
  const [receipt]=await tx.select({data:items.data}).from(items)
    .where(and(...lane,eq(items.itemType,checkoutType),eq(items.status,'recorded'),eq(items.id,checkoutId))).limit(1);
  if(!receipt||!matchesExistingPosReceipt(receipt.data,data,basis))
    throw badState('The original checkout receipt did not prove this exact stock line. No association was recorded.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:linkType,status:'recorded',title:'Manager-attested POS sale association',
    data:{...data,sourceSku:String(stock.data.sku),checkoutId,basisCents:basis,managerId:actorId},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pos_sale_associated',entityType:linkType,
    entityId:record.id,metadata:{moduleSlug:slug,sourceId:data.sourceId,rowNumber:data.rowNumber,stockId,checkoutId,basisCents:basis}});
  return {record,replay:false};
}
