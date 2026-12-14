import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {consignmentContract} from './consignment.js';
import {matchesIntakeConditionSnapshot,matchesOriginalIntakeSnapshot} from './consignment-intake-condition.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type ErrorFor=(message:string)=>Error;
const slug='consignment',kind='industry_v1:intake_floor_resolution',handoffType='industry_v1:intake_review',
  stockType='industry_v1:stock_item';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483646;
const issue=(v:unknown):v is 'damaged'|'tag_mismatch'|'not_located'=>v==='damaged'||v==='tag_mismatch'||v==='not_located';
const scope=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
type Finding={id:string;sku:string;result:string;version:number};
export function intakeObservedFinding(raw:unknown,stockId:string,sku:unknown):Finding|null{
  if(typeof raw!=='string'||raw.length>3600||typeof sku!=='string')return null;
  try{
    const rows=JSON.parse(raw);
    if(!Array.isArray(rows)||!rows.length||rows.length>8||rows.some(r=>!r||!id(r.id)||typeof r.sku!=='string'||
      !version(r.version)||(!issue(r.result)&&r.result!=='present'))||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
    return rows.find(r=>r.id===stockId&&r.sku===sku)??null;
  }catch{return null;}
}
export function canResolveIntakeFinding(source:Finding|null,current:{id:string;sku:unknown;status:string;version:number},
  expectedVersion:unknown,expectedFinding:unknown,needsConditionReview=false){
  const eligible=source&&(issue(source.result)&&source.result===expectedFinding||
    needsConditionReview&&source.result==='present'&&expectedFinding==='condition_review');
  return !!source&&Boolean(eligible)&&source.id===current.id&&source.sku===current.sku&&
    current.status==='received'&&current.version===expectedVersion&&current.version>=source.version;
}
export function parseConsignmentIntakeFloorResolution(raw:unknown){
  const fields=['handoffId','handoffVersion','stockId','stockVersion','expectedFinding','reference','reason','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid exact floor-resolution evidence.');
  const body=raw as Record<string,unknown>,retained=Object.hasOwn(body,'decision'),retainedReason=body.retainedReason;
  if(Object.keys(body).length!==fields.length+(retained?2:0)||fields.some(f=>!Object.hasOwn(body,f))||
    (retained&&(body.decision!=='retain_received'||typeof retainedReason!=='string'||
      !['condition_unresolved','tag_unverified','item_not_found','insufficient_evidence'].includes(retainedReason))))
    throw new Error('Invalid exact floor-resolution evidence.');
  const {handoffId,handoffVersion,stockId,stockVersion,expectedFinding,reference,reason,verified}=body;
  if(!id(handoffId)||!version(handoffVersion)||!id(stockId)||!version(stockVersion)||(!issue(expectedFinding)&&expectedFinding!=='condition_review')||
    typeof reference!=='string'||typeof reason!=='string'||verified!==true)throw new Error('Invalid exact floor-resolution evidence.');
  const ref=reference.trim().toUpperCase(),note=reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(ref)||note.length<10||note.length>160||/[\x00-\x1f\x7f]/.test(note))
    throw new Error('Invalid exact floor-resolution evidence.');
  return {handoffId,handoffVersion,stockId,stockVersion,expectedFinding,reference:ref,reason:note,
    ...(retained?{decision:'retain_received',retainedReason:String(retainedReason)}:{})};
}
/** Protect already sealed exceptions on generic received-to-floor movement. */
export async function assertConsignmentIntakeCanMoveToFloor(tx:Tx,tenantId:string,
  current:{id:string;status:string;data:Data},bad:ErrorFor){
  if(current.status!=='received'||!current.data.batchIntakeId)return;
  if(current.data.batchCondition==='needs_review')
    throw bad('Presence alone does not release this item. Record its manager condition review from the original batch handoff.');
  const reviews=await tx.select({status:items.status,data:items.data}).from(items).where(and(...scope(tenantId),
    eq(items.itemType,handoffType),sql`${items.data}->>'batchId' = ${current.data.batchIntakeId}`)).limit(2);
  if(!reviews.length)return;
  const finding=intakeObservedFinding(reviews[0].data.recordedRows,current.id,current.data.sku);
  if(reviews.length!==1||reviews[0].status!=='recorded'||finding?.result!=='present')
    throw bad('This sealed intake needs manager floor resolution before placing the item on the floor.');
}
export async function recordConsignmentIntakeFloorResolution(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},
  command:Data,bad:ErrorFor,missing:ErrorFor){
  // Serialized by the same native module transaction lock as regular stock movement.
  const lane=scope(tenantId),retained=command.decision==='retain_received';
  const conflicts=retained?sql`(
    ${items.data}->>'decision' IS DISTINCT FROM 'retain_received' OR ${items.data}->>'stockVersion' = ${String(command.stockVersion)}
  )`:sql`${items.data}->>'decision' IS DISTINCT FROM 'retain_received'`;
  const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,kind),sql`(
    ${items.data}->>'reference' = ${command.reference} OR (${items.data}->>'stockId' = ${command.stockId} AND ${conflicts}))`)).limit(2);
  if(prior.length){
    if(prior.length===1&&prior[0].createdByUserId===actorId&&prior[0].data.decision===command.decision&&
      Object.entries(command).every(([k,v])=>prior[0].data[k]===v))
      return {record:prior[0],replay:true};
    throw bad('This evidence reference was used, or a decision already exists for this exact review.');
  }
  const [handoff]=await tx.select().from(items).where(and(...lane,eq(items.itemType,handoffType),eq(items.status,'recorded'),
    eq(items.id,String(command.handoffId)))).limit(1);
  const [stock]=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),eq(items.id,String(command.stockId)))).limit(1);
  if(!handoff||!stock)throw missing('Original intake evidence is unavailable.');
  if(handoff.version!==command.handoffVersion||!id(handoff.data.batchId)||stock.data.batchIntakeId!==handoff.data.batchId)
    throw bad('The original handoff or batch item did not match.');
  const checks=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,handoffType),
    sql`${items.data}->>'batchId' = ${handoff.data.batchId}`)).limit(2);
  const finding=intakeObservedFinding(handoff.data.recordedRows,stock.id,stock.data.sku);
  if(checks.length!==1||!finding||!canResolveIntakeFinding(finding,{id:stock.id,sku:stock.data.sku,status:stock.status,version:stock.version},
    command.stockVersion,command.expectedFinding,stock.data.batchCondition==='needs_review'))throw bad('Evidence or stock changed. Recheck the exact original receipt and current item.');
  const conditionReview=stock.data.batchCondition==='needs_review';
  if(conditionReview||retained){
    const [batch]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:batch_intake'),
      eq(items.id,String(stock.data.batchIntakeId)))).limit(1);
    const match=conditionReview?matchesIntakeConditionSnapshot:matchesOriginalIntakeSnapshot;
    if(!batch||!match(batch,{batchId:handoff.data.batchId,batchVersion:handoff.data.batchVersion},stock))
      throw bad('The exact original condition, tag, asking price or frozen agreement did not match. No stock changed.');
  }
  if(retained){
    const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:kind,status:'recorded',
      title:'Inspected and left in receiving',data:{...command,batchId:handoff.data.batchId,originalBatchVersion:handoff.data.batchVersion,
        sku:finding.sku,originalObservedVersion:finding.version,recordedOn:new Date().toISOString().slice(0,10)}}).returning();
    await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_intake_retained_after_review',entityType:kind,entityId:record.id,
      metadata:{moduleSlug:slug,handoffId:handoff.id,stockId:stock.id,retainedReason:command.retainedReason}});
    return {record,replay:false};
  }
  try{consignmentContract.stock_item.validateState({status:'on_floor',data:stock.data},stock);}
  catch(err){throw bad(err instanceof Error?err.message:'Original stock validation failed.');}
  const now=new Date(),resultingVersion=stock.version+1;
  const [moved]=await tx.update(items).set({status:'on_floor',version:resultingVersion,updatedAt:now}).where(and(...lane,
    eq(items.itemType,stockType),eq(items.id,stock.id),eq(items.version,stock.version),eq(items.status,'received'))).returning({id:items.id});
  if(!moved)throw bad('The item changed. Nothing was placed on the floor.');
  const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:kind,status:'recorded',
    title:'Reviewed floor release after intake discrepancy',data:{...command,batchId:handoff.data.batchId,sku:finding.sku,
      originalObservedVersion:finding.version,...(conditionReview?{conditionReview:true,originalBatchVersion:handoff.data.batchVersion}:{}),
      resultingVersion,recordedOn:now.toISOString().slice(0,10)}}).returning();
  await tx.insert(activityFeed).values([
    {tenantId,userId:actorId,action:'consignment_industry_updated',entityType:stockType,entityId:stock.id,
      metadata:{moduleSlug:slug,from:'received',status:'on_floor',version:resultingVersion,resolutionId:record.id}},
    {tenantId,userId:actorId,action:'consignment_intake_discrepancy_resolved',entityType:kind,entityId:record.id,
      metadata:{moduleSlug:slug,handoffId:handoff.id,stockId:stock.id}},
  ]);
  return {record,replay:false};
}
