import {and,eq,inArray,isNull,ne,notExists,or,sql} from 'drizzle-orm';
import {alias} from 'drizzle-orm/pg-core';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Failure=(message:string)=>Error;
type Data=Record<string,string|number|boolean|null>;
type Scope={tenantId:string;actorId:string};
const moduleSlug='consignment',stockType='industry_v1:stock_item',planType='industry_v1:markdown_plan',eventType='industry_v1:markdown_application',withdrawalType='industry_v1:markdown_withdrawal';
const batchType='industry_v1:markdown_batch_plan';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const count=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=max;
const validDay=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^20\d\d-\d\d-\d\d$/.test(v))return false;
  const parsed=new Date(v+'T00:00:00Z');
  return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===v;
};
function required(raw:unknown,keys:string[]) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||
    keys.some(key=>!Object.hasOwn(raw,key)))throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  return raw as Record<string,unknown>;
}
export function parseConsignmentMarkdownPlan(raw:unknown):Data {
  const row=required(raw,['stockId','expectedVersion','oldCents','newCents','effectiveOn','reference','reason','reviewed']);
  if(!isId(row.stockId)||!count(row.expectedVersion,2147483647)||!count(row.oldCents,99_999_999)||
    !count(row.newCents,99_999_999)||row.newCents>=row.oldCents||!validDay(row.effectiveOn)||
    typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)
    throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  const reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<5||reason.length>180)
    throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  return {stockId:row.stockId,expectedVersion:row.expectedVersion,oldCents:row.oldCents,newCents:row.newCents,
    effectiveOn:row.effectiveOn,reference,reason};
}
export function parseConsignmentMarkdownBatch(raw:unknown):Data {
  const row=required(raw,['effectiveOn','reference','reason','reviewed','lines']);
  const invalid=()=>new Error('CONSIGNMENT_MARKDOWN_INVALID');
  if(typeof row.reference!=='string'||typeof row.lines!=='string'||row.lines.length>2000)throw invalid();
  const reference=row.reference.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(reference))throw invalid();
  let entries:unknown;
  try{entries=JSON.parse(row.lines);}catch{throw invalid();}
  if(!Array.isArray(entries)||entries.length<2||entries.length>8)throw invalid();
  const seen=new Set();
  const lines=entries.map((value,index)=>{
    const input=required(value,['stockId','expectedVersion','oldCents','newCents']);
    const parsed=parseConsignmentMarkdownPlan({...input,effectiveOn:row.effectiveOn,reference:reference+'/'+(index+1),
      reason:row.reason,reviewed:row.reviewed});
    const {stockId,expectedVersion,oldCents,newCents}=parsed;
    if(seen.has(stockId))throw invalid();
    seen.add(stockId);
    return {stockId,expectedVersion,oldCents,newCents};
  });
  return {effectiveOn:String(row.effectiveOn),reference,reason:String(row.reason).trim(),lines:JSON.stringify(lines)};
}
type MarkdownBatchLine=Pick<Data,'stockId'|'expectedVersion'|'oldCents'|'newCents'>;

/** The caller holds the same tenant/module lock as stock holds, sale and individual markdowns. */
export async function scheduleConsignmentMarkdownBatch(tx:Tx,scope:Scope,data:Data,badState:Failure){
  const laneFilters=lane(scope.tenantId);
  const [prior]=await tx.select().from(items).where(and(...laneFilters,eq(items.itemType,batchType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  const lines=JSON.parse(String(data.lines)) as MarkdownBatchLine[];
  const command=(line:MarkdownBatchLine,index:number)=>({...line,effectiveOn:data.effectiveOn,
    reference:String(data.reference)+'/'+(index+1),reason:data.reason});
  if(prior){
    if(prior.createdByUserId!==scope.actorId||!Object.entries(data).every(([key,value])=>prior.data[key]===value))
      throw badState('This reference already identifies a different reviewed batch.');
    let ids:unknown;
    try{ids=JSON.parse(String(prior.data.planIds));}catch{throw badState('The original batch receipt is incomplete.');}
    if(!Array.isArray(ids)||ids.length!==lines.length||!ids.every(isId)||new Set(ids).size!==ids.length)
      throw badState('The original batch receipt is incomplete.');
    const existing=await tx.select().from(items).where(and(...laneFilters,eq(items.itemType,planType),inArray(items.id,ids)));
    if(existing.length!==ids.length||!ids.every((id,index)=>{
      const match=existing.find(row=>row.id===id);
      return match?.createdByUserId===scope.actorId&&Object.entries(command(lines[index],index)).every(([key,value])=>match.data[key]===value);
    }))throw badState('The original plans no longer match the batch receipt.');
    return {record:prior,replay:true};
  }
  const planIds:string[]=[];
  for(const [index,line] of lines.entries()){
    const result=await scheduleConsignmentMarkdown(tx,scope,command(line,index),badState,
      ()=>badState('A selected item is unavailable. No plans in the batch were saved.'));
    if(result.replay)throw badState('A line reference already belongs to a plan outside this batch.');
    planIds.push(result.record.id);
  }
  const [record]=await tx.insert(items).values({tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug,itemType:batchType,
    status:'scheduled',title:'Scheduled markdown batch',data:{...data,planIds:JSON.stringify(planIds)}}).returning();
  await tx.insert(activityFeed).values({tenantId:scope.tenantId,userId:scope.actorId,action:'consignment_markdown_batch_scheduled',
    entityType:batchType,entityId:record.id,metadata:{moduleSlug,effectiveOn:data.effectiveOn,planCount:planIds.length}});
  return {record,replay:false};
}
export function parseConsignmentMarkdownApply(raw:unknown):Data {
  const row=required(raw,['planId','reviewed']);
  if(!isId(row.planId)||row.reviewed!==true)throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  return {planId:row.planId};
}
export function parseConsignmentMarkdownWithdrawal(raw:unknown):Data {
  const row=required(raw,['planId','stockId','expectedVersion','oldCents','newCents','effectiveOn','reference','reason','reviewed']);
  if(!isId(row.planId)||!isId(row.stockId)||!count(row.expectedVersion,2147483647)||!count(row.oldCents,99_999_999)||
    !count(row.newCents,99_999_999)||row.newCents>=row.oldCents||!validDay(row.effectiveOn)||
    typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)
    throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  const reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>180)
    throw new Error('CONSIGNMENT_MARKDOWN_INVALID');
  return {planId:row.planId,stockId:row.stockId,expectedVersion:row.expectedVersion,oldCents:row.oldCents,
    newCents:row.newCents,effectiveOn:row.effectiveOn,reference,reason};
}
export function withdrawalStillMatchesMarkdown(command:Data,plan:Data){
  return ['stockId','expectedVersion','oldCents','newCents','effectiveOn'].every(key=>command[key]===plan[key])&&command.reference!==plan.reference;
}
export function markdownStockStillExact(plan:Data, stock:{status:string;version:number;data:Record<string,unknown>}) {
  return stock.status==='on_floor'&&stock.version===plan.expectedVersion&&stock.data.askingPriceCents===plan.oldCents;
}
const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
const day=(now:Date)=>now.toISOString().slice(0,10);

async function existingFloorMarkdown(tx:Tx,tenantId:string,version:Data,exceptId?:string){
  const terminal=alias(items,'terminal_markdown_evidence');
  const exists=tx.select({id:terminal.id}).from(terminal).where(and(
    eq(terminal.tenantId,tenantId),eq(terminal.moduleSlug,moduleSlug),isNull(terminal.deletedAt),
    inArray(terminal.itemType,[eventType,withdrawalType]),sql`${terminal.data}->>'planId' = ${items.id}::text`,
  ));
  const [other]=await tx.select({id:items.id}).from(items).where(and(
    ...lane(tenantId),eq(items.itemType,planType),eq(items.status,'scheduled'),
    sql`${items.data}->>'stockId' = ${String(version.stockId)}`,
    sql`${items.data}->>'expectedVersion' = ${String(version.expectedVersion)}`,
    sql`${items.data}->>'oldCents' = ${String(version.oldCents)}`,
    exceptId?ne(items.id,exceptId):undefined,notExists(exists),
  )).limit(1);
  return Boolean(other);
}

/** Both commands are invoked under the existing tenant + Consignment advisory lock. */
export async function scheduleConsignmentMarkdown(tx:Tx,{tenantId,actorId}:Scope,data:Data,badState:Failure,notFound:()=>Error){
  const scope=lane(tenantId);
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,planType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('This markdown reference already identifies a different plan.');
  }
  const now=new Date();
  if(String(data.effectiveOn)<=day(now))throw badState('Schedule a markdown for a future UTC date.');
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,String(data.stockId)))).limit(1);
  if(!stock)throw notFound();
  if(!markdownStockStillExact(data,stock))throw badState('Stock is no longer on the same floor price/version. Refresh before scheduling.');
  if(await existingFloorMarkdown(tx,tenantId,data))
    throw badState('An open markdown already covers this floor price/version. Review or withdraw it before scheduling another. No new price was recorded.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug,itemType:planType,status:'scheduled',title:'Scheduled markdown',
    data:{...data,sku:String(stock.data.sku),stockTitle:stock.title},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_markdown_scheduled',entityType:planType,
    entityId:record.id,metadata:{moduleSlug,stockId:stock.id,oldCents:data.oldCents,newCents:data.newCents,effectiveOn:data.effectiveOn}});
  return {record,replay:false};
}
export async function applyConsignmentMarkdown(tx:Tx,{tenantId,actorId}:Scope,data:Data,badState:Failure,notFound:()=>Error){
  const scope=lane(tenantId),planId=String(data.planId);
  const [plan]=await tx.select().from(items).where(and(...scope,eq(items.itemType,planType),eq(items.id,planId))).limit(1);
  if(!plan)throw notFound();
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,eventType),
    sql`${items.data}->>'planId' = ${planId}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId)return {record:prior,replay:true};
    throw badState('Another manager already applied this markdown. Review the original application.');
  }
  const [withdrawn]=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,withdrawalType),
    sql`${items.data}->>'planId' = ${planId}`)).limit(1);
  if(withdrawn)throw badState('This markdown plan was withdrawn. No price was changed.');
  const now=new Date(),appliedOn=day(now);
  if(appliedOn<String(plan.data.effectiveOn))throw badState('This markdown is not due yet (UTC).');
  const stockId=String(plan.data.stockId);
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  const newCents=plan.data.newCents;
  if(!markdownStockStillExact(plan.data,stock)||!count(newCents,99_999_999)||newCents>=Number(stock.data.askingPriceCents))
    throw badState('The original floor price/version is no longer eligible. No price was changed.');
  if(await existingFloorMarkdown(tx,tenantId,plan.data,planId))
    throw badState('Multiple open markdowns cover this floor price/version. Withdraw overlapping plans before applying any price.');
  const [changed]=await tx.update(items).set({
    data:{...stock.data,askingPriceCents:newCents},version:stock.version+1,updatedAt:now,
  }).where(and(...scope,eq(items.id,stockId),eq(items.itemType,stockType),eq(items.status,'on_floor'),eq(items.version,stock.version)))
    .returning({id:items.id});
  if(!changed)throw badState('The stock changed. Refresh before reviewing another markdown.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug,itemType:eventType,status:'applied',title:'Applied markdown',
    data:{planId,stockId,appliedOn,reference:plan.data.reference,oldCents:plan.data.oldCents,newCents,
      priorVersion:stock.version,newVersion:stock.version+1},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_markdown_applied',entityType:eventType,
    entityId:record.id,metadata:{moduleSlug,planId,stockId,oldCents:plan.data.oldCents,newCents}});
  return {record,replay:false};
}
/** Ends one unapplied plan without modifying the plan, stock, or financial records. */
export async function withdrawConsignmentMarkdown(tx:Tx,{tenantId,actorId}:Scope,data:Data,badState:Failure,notFound:()=>Error){
  const scope=lane(tenantId),planId=String(data.planId),stockId=String(data.stockId);
  const [plan]=await tx.select().from(items).where(and(...scope,eq(items.itemType,planType),eq(items.status,'scheduled'),eq(items.id,planId))).limit(1);
  if(!plan)throw notFound();
  const matches=await tx.select().from(items).where(and(...scope,eq(items.itemType,withdrawalType),or(
    sql`${items.data}->>'planId' = ${planId}`,
    sql`${items.data}->>'reference' = ${data.reference}`,
  ))).limit(2);
  if(matches.length){
    if(matches.length===1&&matches[0].createdByUserId===actorId&&Object.entries(data).every(([key,value])=>matches[0].data[key]===value))
      return {record:matches[0],replay:true};
    throw badState('This plan or withdrawal evidence reference was already used.');
  }
  const [applied]=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,eventType),
    sql`${items.data}->>'planId' = ${planId}`)).limit(1);
  if(applied)throw badState('This plan was applied. A withdrawal cannot reprice stock or rewrite the application record.');
  if(!withdrawalStillMatchesMarkdown(data,plan.data))throw badState('Match the original markdown dates and reviewed stock price/version.');
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!markdownStockStillExact(plan.data,stock))
    throw badState('The original floor price/version is no longer eligible. Refresh before reviewing any plan.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug,itemType:withdrawalType,status:'withdrawn',title:'Withdrawn markdown plan',
    data:{...data,sku:String(stock.data.sku),withdrawnOn:day(new Date()),reviewerId:actorId},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_markdown_withdrawn',entityType:withdrawalType,
    entityId:record.id,metadata:{moduleSlug,planId,stockId,reference:data.reference,scheduledOn:data.effectiveOn}});
  return {record,replay:false};
}
