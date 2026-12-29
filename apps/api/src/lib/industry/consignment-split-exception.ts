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


const cohortType='industry_v1:intake_split_cohort';
export const consignmentSplitCohortEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_SPLIT_COHORT==='1';
type CohortLine={sku:string;itemTitle:string;askingCents:number;exceptionShareBps:number};
const cohortCommand=(data:Data,line:CohortLine,index:number)=>({consignorId:data.consignorId,agreementId:data.agreementId,agreementVersion:data.agreementVersion,
  baseShareBps:data.baseShareBps,...line,reference:String(data.reference)+'/'+(index+1),reason:data.reason});
function parseSplitCohort(raw:unknown):Data{
  const fields=['consignorId','agreementId','agreementVersion','baseShareBps','reference','reason','rows','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(k=>!Object.hasOwn(raw,k)))return invalid();
  const x=raw as Record<string,unknown>;
  if(x.verified!==true||typeof x.rows!=='string'||x.rows.length>2000)return invalid();
  const reference=label(x.reference,3,70).toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,69}$/.test(reference))return invalid();
  let rows:unknown;try{rows=JSON.parse(x.rows);}catch{return invalid();}
  if(!Array.isArray(rows)||rows.length<2||rows.length>6)return invalid();
  const lines:CohortLine[]=[];
  for(const [i,line] of rows.entries()){
    if(!line||typeof line!=='object'||Array.isArray(line)||Object.keys(line).length!==4||!['sku','itemTitle','askingCents','exceptionShareBps'].every(k=>Object.hasOwn(line,k)))return invalid();
    const input=parseConsignmentSplitException({...line,consignorId:x.consignorId,agreementId:x.agreementId,agreementVersion:x.agreementVersion,
      baseShareBps:x.baseShareBps,reference:reference+'/'+(i+1),reason:x.reason,verified:true});
    if(lines.some(r=>r.sku===input.sku))return invalid();
    lines.push({sku:input.sku,itemTitle:input.itemTitle,askingCents:input.askingCents,exceptionShareBps:input.exceptionShareBps});
  }
  return {consignorId:String(x.consignorId),agreementId:String(x.agreementId),agreementVersion:Number(x.agreementVersion),baseShareBps:Number(x.baseShareBps),
    reference,reason:label(x.reason,10,160),rows:JSON.stringify(lines)};
}
export function parseConsignmentSplitCohort(raw:unknown):Data{
  try{return parseSplitCohort(raw);}catch{throw new Error('CONSIGNMENT_SPLIT_COHORT_INVALID');}
}
/** Same manager and transaction lock as one-item intake. Every child preserves the existing frozen stock contract. */
export async function recordConsignmentSplitCohort(tx:Tx,scope:{tenantId:string;actorId:string},data:Data,bad:(message:string)=>Error){
  const lane=[eq(items.tenantId,scope.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const lines=JSON.parse(String(data.rows)) as CohortLine[];
  const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,cohortType),sql`${items.data}->>'reference'=${data.reference}`)).limit(2);
  if(prior.length){
    const saved=prior[0];
    if(prior.length!==1||saved.status!=='recorded'||saved.version!==1||saved.createdByUserId!==scope.actorId||!Object.entries(data).every(([k,v])=>saved.data[k]===v))throw bad('This cohort reference already identifies different reviewed intake.');
    let links:unknown;try{links=JSON.parse(String(saved.data.receiptRows));}catch{throw bad('Original cohort receipt is incomplete.');}
    if(!Array.isArray(links)||links.length!==lines.length||links.some(l=>!l||!id(l.receiptId)||!id(l.stockId))||
      new Set(links.map(l=>l.receiptId)).size!==links.length||new Set(links.map(l=>l.stockId)).size!==links.length)throw bad('Original cohort receipt is incomplete.');
    const children=await tx.select().from(items).where(and(...lane,eq(items.itemType,receiptType),inArray(items.id,links.map(l=>l.receiptId))));
    if(children.length!==links.length||!links.every((link,i)=>{
      const child=children.find(r=>r.id===link.receiptId);
      return child?.status==='recorded'&&child.version===1&&child.createdByUserId===scope.actorId&&child.data.stockId===link.stockId&&
        child.data.agreementEffectiveOn===saved.data.agreementEffectiveOn&&child.data.receivedOn===saved.data.receivedOn&&
        Object.entries(cohortCommand(data,lines[i],i)).every(([k,v])=>child.data[k]===v)&&Object.entries(lines[i]).every(([k,v])=>link[k]===v);
    }))throw bad('Original cohort and item receipts cannot be reconciled.');
    return {record:saved,replay:true};
  }
  if(!consignmentSplitCohortEnabled())throw bad('Reviewed split cohorts are not enabled.');
  const links:Array<CohortLine&{receiptId:string;stockId:string}>=[];let effectiveOn:Data[string]=null,receivedOn:Data[string]=null;
  for(const [i,line] of lines.entries()){
    const child=await recordConsignmentSplitException(tx,scope,cohortCommand(data,line,i),bad);
    if(child.replay||!id(child.record.data.stockId))throw bad('A child reference belongs to an existing intake. No cohort items were saved.');
    if(i===0){effectiveOn=child.record.data.agreementEffectiveOn;receivedOn=child.record.data.receivedOn;}
    if(child.record.data.agreementEffectiveOn!==effectiveOn||child.record.data.receivedOn!==receivedOn)throw bad('Agreement or intake date changed. No cohort items were saved.');
    links.push({...line,receiptId:child.record.id,stockId:child.record.data.stockId});
  }
  const [record]=await tx.insert(items).values({tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug:slug,itemType:cohortType,status:'recorded',
    title:'Reviewed item split cohort intake',data:{...data,itemCount:links.length,receiptRows:JSON.stringify(links),agreementEffectiveOn:effectiveOn,receivedOn}}).returning();
  await tx.insert(activityFeed).values({tenantId:scope.tenantId,userId:scope.actorId,action:'consignment_split_cohort_received',entityType:cohortType,entityId:record.id,
    metadata:{moduleSlug:slug,agreementId:data.agreementId,itemCount:links.length}});
  return {record,replay:false};
}
