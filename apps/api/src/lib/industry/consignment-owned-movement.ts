import {createHash,randomUUID} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import type {FastifyInstance} from 'fastify';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {normalizeConsignmentBin} from './consignment-bin-transfer.js';
import {BATCH_CONDITIONS} from './consignment-batch-intake.js';
import {consignmentOwnedIntakeEnabled,ownedIntakeBasisMatches,type OwnedIntakeLine} from './consignment-owned-intake.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='consignment',stock='industry_v1:owned_stock_item',acquisition='industry_v1:owned_intake',event='industry_v1:owned_stock_movement';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId=(s:unknown):s is string=>typeof s==='string'&&uuid.test(s);
export const ownedConditionInspectionEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_OWNED_CONDITION_INSPECTION==='1';
const bad=():never=>{throw new Error('CONSIGNMENT_OWNED_MOVEMENT_INVALID');};
export function parseOwnedMovement(raw:unknown):Data{
  const keys=['stockId','intakeId','expectedVersion','expectedStatus','expectedBin','expectedCondition','action','destination','condition','reference','reason','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return bad();
  const d=raw as Record<string,unknown>;
  if(!validId(d.stockId)||!validId(d.intakeId)||typeof d.expectedVersion!=='number'||!Number.isSafeInteger(d.expectedVersion)||d.expectedVersion<1||d.expectedVersion>2147483646||
    !['received','quarantined'].includes(String(d.expectedStatus))||!BATCH_CONDITIONS.some(c=>c===d.expectedCondition)||!['move','quarantine','release','retire','inspect'].includes(String(d.action))||d.verified!==true||typeof d.reference!=='string'||typeof d.reason!=='string')return bad();
  const reference=d.reference.trim().toUpperCase(),reason=d.reason.trim(),expectedBin=normalizeConsignmentBin(d.expectedBin),destination=normalizeConsignmentBin(d.destination);
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>180||/[\x00-\x1f\x7f]/.test(reason)||!BATCH_CONDITIONS.some(c=>c===d.condition))return bad();
  if(d.action==='move'&&(destination===expectedBin||d.condition!==d.expectedCondition)||
    d.action==='quarantine'&&(d.expectedStatus!=='received'||d.condition!=='needs_review')||
    d.action==='release'&&(d.expectedStatus!=='quarantined'||d.condition==='needs_review')||
    d.action==='retire'&&(destination!==expectedBin||d.condition!==d.expectedCondition)||
    d.action==='inspect'&&(d.expectedStatus!=='received'||destination!==expectedBin||d.condition==='needs_review'||d.expectedCondition==='needs_review'))return bad();
  return {stockId:d.stockId,intakeId:d.intakeId,expectedVersion:d.expectedVersion,expectedStatus:String(d.expectedStatus),expectedBin,expectedCondition:String(d.expectedCondition),action:String(d.action),destination,condition:String(d.condition),reference,reason};
}
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
/** Native, manager-confirmed physical lifecycle evidence only. No accounting, disposal authorization or funds. */
export async function recordOwnedMovement(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},d:Data,conflict:(s:string)=>Error,notFound:()=>Error){
  const scope=lane(tenantId);
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,event),sql`${items.data}->>'reference'=${d.reference}`)).limit(1);
  if(prior){if(prior.createdByUserId===actorId&&prior.status==='recorded'&&Object.entries(d).every(([k,v])=>prior.data[k]===v))return {record:prior,replay:true};throw conflict('This reference already records a different owned-stock action.');}
  if(!consignmentOwnedIntakeEnabled()||d.action==='inspect'&&!ownedConditionInspectionEnabled())throw conflict('Shop-owned stock actions are not enabled. Original records remain readable.');
  const [item]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stock),eq(items.id,String(d.stockId)))).limit(1);
  const [receipt]=await tx.select().from(items).where(and(...scope,eq(items.itemType,acquisition),eq(items.id,String(d.intakeId)))).limit(1);
  if(!item||!receipt)throw notFound();
  let original:OwnedIntakeLine|undefined;
  try{
    const rows=JSON.parse(String(receipt.data.receiptRows)),requested=JSON.parse(String(receipt.data.requestedRows));
    if(receipt.status==='recorded'&&receipt.version===1&&Array.isArray(rows)&&Array.isArray(requested)&&rows.length===requested.length&&rows.length===receipt.data.itemCount&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every((r,i)=>Object.entries(requested[i]).every(([k,v])=>r[k]===v)))original=rows.find(r=>r.id===item.id);
  }catch{/* Source missing or malformed means no mutation. */}
  if(!original||item.createdByUserId!==receipt.createdByUserId||!ownedIntakeBasisMatches(item,receipt.id,receipt.data,original)||item.version!==d.expectedVersion||item.status!==d.expectedStatus||item.data.binCode!==d.expectedBin||item.data.condition!==d.expectedCondition)throw conflict('Original ownership or observed physical state changed. Refresh and recheck the exact tag.');
  const tags=await tx.select({id:items.id}).from(items).where(and(...scope,inArray(items.itemType,[stock,'industry_v1:stock_item']),sql`upper(btrim(${items.data}->>'sku'))=upper(btrim(${String(item.data.sku)}))`)).limit(2);
  if(tags.length!==1||tags[0].id!==item.id)throw conflict('The original owned physical tag is ambiguous. No stock action was recorded.');
  if(item.version>1){
    const last=item.data.lastOwnedMovementId;
    if(!validId(last))throw conflict('Current physical state has no retained movement receipt.');
    const [previous]=await tx.select().from(items).where(and(...scope,eq(items.itemType,event),eq(items.id,last))).limit(1);
    if(!previous||previous.status!=='recorded'||previous.data.stockId!==item.id||previous.data.intakeId!==receipt.id||previous.data.newVersion!==item.version||previous.data.newStatus!==item.status||previous.data.destination!==item.data.binCode||previous.data.condition!==item.data.condition)throw conflict('Current stock does not match its latest physical action receipt.');
  }
  const newStatus=d.action==='quarantine'?'quarantined':d.action==='release'?'received':d.action==='retire'?'retired':item.status,now=new Date(),id=randomUUID();
  const data={...item.data,intakeCondition:original.condition,intakeBinCode:original.binCode,binCode:d.destination,condition:d.condition,lastOwnedMovementId:id};
  const [updated]=await tx.update(items).set({data,status:newStatus,version:item.version+1,updatedAt:now}).where(and(...scope,eq(items.itemType,stock),eq(items.id,item.id),eq(items.version,item.version))).returning({id:items.id});
  if(!updated)throw conflict('The observed stock changed. No movement was recorded.');
  const [record]=await tx.insert(items).values({id,tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:event,status:'recorded',title:'Reviewed shop-owned stock action',data:{...d,sku:item.data.sku,newStatus,newVersion:item.version+1,recordedOn:now.toISOString().slice(0,10),previousMovementId:item.data.lastOwnedMovementId??null}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_owned_stock_action_recorded',entityType:event,entityId:id,metadata:{moduleSlug:slug,stockId:item.id,intakeId:receipt.id,action:d.action,newVersion:item.version+1}});
  return {record,replay:false};
}

/** Move a bounded group of witnessed owned tags together, retaining the same exact per-item custody receipts. */
const inspectionAction='consignment_owned_receiving_inspection';
async function inspectionReceipt(tx:Tx,tenant:string,actor:string,requestId:string){
 const receipts=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'owned_receiving_inspection'),eq(activityFeed.entityId,requestId),eq(activityFeed.action,inspectionAction))).limit(2);
 if(receipts.length!==1||receipts[0].userId!==actor)return null;
 const m=receipts[0].metadata,lines=m?.lines;if(m?.requestId!==requestId||typeof m.digest!=='string'||!/^[a-f0-9]{64}$/.test(m.digest)||!Array.isArray(lines)||lines.length<1||lines.length>8||new Set(lines.map(l=>l?.id)).size!==lines.length||!lines.every(l=>validId(l?.id)&&validId(l?.stockId)))return null;
 const children=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,event),inArray(items.id,lines.map(l=>l.id))));
 if(children.length!==lines.length||!lines.every((l,i)=>{const c=children.find(row=>row.id===l.id);return c&&c.createdByUserId===actor&&c.status==='recorded'&&c.data.stockId===l.stockId&&c.data.sku===l.sku&&c.data.action==='inspect'&&c.data.reference===requestId.toUpperCase()+'/TAG-'+(i+1)&&c.data.expectedVersion===l.expectedVersion&&c.data.newVersion===l.newVersion&&c.data.expectedBin===l.bin&&c.data.destination===l.bin&&c.data.condition===l.condition&&c.data.expectedCondition===l.previousCondition&&c.data.newStatus==='received'&&String(c.data.reason).endsWith(' [inspection:'+m.digest+']');}))return null;
 return {receiptId:receipts[0].id,requestId,digest:m.digest,lines};
}
function registerOwnedInspection(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const path='/v1/modules/consignment/industry-operations/owned-receiving-inspection';
 app.get(path,{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}},q=request.query as Record<string,unknown>;
  if(!q||Object.keys(q).length===0)return {enabled:consignmentOwnedIntakeEnabled()&&ownedConditionInspectionEnabled()};
  if(Object.keys(q).length!==1||!validId(q.requestId))return reply.code(400).send({error:'Choose the original inspection request.'});const requestId=q.requestId;
  const result=await db.transaction(async tx=>{
   const tenant=context.tenantContext.tenantId;await lock(tx,tenant);
   const receipt=await inspectionReceipt(tx,tenant,context.user.id,requestId);if(receipt)return receipt;
   const [audit]=await tx.select({id:activityFeed.id}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'owned_receiving_inspection'),eq(activityFeed.entityId,requestId),eq(activityFeed.action,inspectionAction))).limit(1);
   const [child]=await tx.select({id:items.id}).from(items).where(and(...lane(tenant),eq(items.itemType,event),sql`left(${items.data}->>'reference',length(${requestId.toUpperCase()+'/TAG-'}))=${requestId.toUpperCase()+'/TAG-'}`)).limit(1);
   return audit||child?null:{requestId,status:'not_recorded'};
  });
  return result??reply.code(404).send({error:'Original receiving inspection not confirmed.'});
 });
 app.post(path,{preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}},tenantId=context.tenantContext.tenantId,actorId=context.user.id,c=request.body as Record<string,unknown>;
  if(!c||Object.keys(c).sort().join(',')!=='lines,requestId,reviewed'||!validId(c.requestId)||!Array.isArray(c.lines)||c.lines.length<1||c.lines.length>8||c.reviewed!==true)return reply.code(400).send({error:'Review one to eight exact physically inspected tags.'});
  const requestId=c.requestId;
  try{
   const selected=c.lines.map(raw=>{if(!raw||typeof raw!=='object'||Object.keys(raw).sort().join(',')!=='condition,expectedBin,expectedCondition,expectedVersion,intakeId,reason,sku,stockId'||typeof raw.sku!=='string'||! /^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(raw.sku)||typeof raw.reason!=='string'||raw.reason.trim().length>90)throw Error('INSPECTION_INVALID');return {...raw,reason:raw.reason.trim()};});
   if(new Set(selected.map(r=>r.stockId)).size!==selected.length||new Set(selected.map(r=>r.sku)).size!==selected.length)throw Error('INSPECTION_INVALID');
   const commands=selected.map((r,i)=>parseOwnedMovement({stockId:r.stockId,intakeId:r.intakeId,expectedVersion:r.expectedVersion,expectedStatus:'received',expectedBin:r.expectedBin,expectedCondition:r.expectedCondition,action:'inspect',destination:r.expectedBin,condition:r.condition,reference:requestId.toUpperCase()+'/TAG-'+(i+1),reason:r.reason,verified:true}));
   const digest=createHash('sha256').update(JSON.stringify([tenantId,actorId,requestId,commands,selected.map(r=>r.sku)])).digest('hex');
   const result=await db.transaction(async tx=>{
    await lock(tx,tenantId);
    const prior=await inspectionReceipt(tx,tenantId,actorId,requestId);if(prior){if(prior.digest!==digest)throw Error('INSPECTION_CONFLICT');return {receipt:prior,replay:true};}
    const [used]=await tx.select({id:activityFeed.id}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityType,'owned_receiving_inspection'),eq(activityFeed.entityId,requestId),eq(activityFeed.action,inspectionAction))).limit(1);
    if(used||!ownedConditionInspectionEnabled()||!consignmentOwnedIntakeEnabled())throw Error('INSPECTION_CONFLICT');
    const lines=[];
    for(let i=0;i<commands.length;i++){
     const cmd=commands[i],r=selected[i],matches=await tx.select().from(items).where(and(...lane(tenantId),inArray(items.itemType,[stock,'industry_v1:stock_item']),sql`lower(btrim(${items.data}->>'sku'))=lower(${r.sku})`)).limit(2);
     if(matches.length!==1||matches[0].id!==r.stockId||matches[0].itemType!==stock||matches[0].data.sku!==r.sku)throw Error('INSPECTION_CONFLICT');
     const done=await recordOwnedMovement(tx,{tenantId,actorId},{...cmd,reason:String(cmd.reason)+' [inspection:'+digest+']'},()=>Error('INSPECTION_CONFLICT'),()=>Error('INSPECTION_CONFLICT'));
     if(done.replay)throw Error('INSPECTION_CONFLICT');const d=done.record.data;
     lines.push({id:done.record.id,stockId:r.stockId,sku:r.sku,expectedVersion:d.expectedVersion,newVersion:d.newVersion,bin:d.destination,previousCondition:d.expectedCondition,condition:d.condition});
    }
    const [audit]=await tx.insert(activityFeed).values({tenantId,userId:actorId,action:inspectionAction,entityType:'owned_receiving_inspection',entityId:requestId,metadata:{requestId,digest,lines}}).returning();
    return {receipt:{receiptId:audit.id,requestId,digest,lines},replay:false};
   });
   return reply.code(result.replay?200:201).send(result.receipt);
  }catch(e){return reply.code(e instanceof Error&&['INSPECTION_INVALID','CONSIGNMENT_OWNED_MOVEMENT_INVALID'].includes(e.message)?400:409).send({error:'One or more exact owned tags, conditions or original physical records changed. No new inspections were recorded.'});}
 });
}
function ownedMovementCommand(raw:unknown,tenantId:string,actorId:string){
  const exact=(raw:unknown,keys:string[])=>{if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return bad();return raw as Record<string,unknown>;};
   const body=exact(raw,['reference','action','destination','reason','selection','verified']);
   const reference=typeof body.reference==='string'?body.reference.trim().toUpperCase():'';
   if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,64}$/.test(reference)||!['move','quarantine','release','retire'].includes(String(body.action))||body.verified!==true||typeof body.reason!=='string'||body.reason.trim().length>100||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return bad();
   const release=body.action==='release',retire=body.action==='retire',quarantineWitnessed=body.action==='quarantine'&&body.selection.some(r=>!!r&&typeof r==='object'&&Object.hasOwn(r,'finding')),witnessed=release||retire||quarantineWitnessed;if(retire&&body.destination!==null)return bad();
   const selected=body.selection.map(raw=>exact(raw,['stockId','intakeId','expectedVersion','expectedStatus','expectedBin','expectedCondition',...(release?['sku','condition','finding']:witnessed?['sku','finding']:[])]));
   if(new Set(selected.map(r=>r.stockId)).size!==selected.length)return bad();
   if(witnessed&&(new Set(selected.map(r=>r.sku)).size!==selected.length||selected.some(r=>typeof r.sku!=='string'||!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(r.sku)||typeof r.finding!=='string'||r.finding.trim().length<8||r.finding.trim().length>70||/[\x00-\x1f\x7f]/.test(r.finding))))return bad();
   const commands=selected.map((r,i)=>parseOwnedMovement({stockId:r.stockId,intakeId:r.intakeId,expectedVersion:r.expectedVersion,expectedStatus:r.expectedStatus,expectedBin:r.expectedBin,expectedCondition:r.expectedCondition,action:body.action,destination:retire?r.expectedBin:body.destination,condition:release?r.condition:body.action==='quarantine'?'needs_review':r.expectedCondition,reference:reference+'/TAG-'+(i+1),reason:witnessed?String(body.reason).trim()+'; '+String(r.finding).trim():body.reason,verified:true}));
   // Pin the complete ordered cohort in each existing immutable child receipt; a subset cannot replay the batch.
   const digest=createHash('sha256').update(JSON.stringify({tenantId,actorId,reference,commands,...(witnessed?{skus:selected.map(r=>r.sku)}:{})})).digest('hex');
   const pinned:Data[]=commands.map(command=>({...command,reason:String(command.reason)+' [batch:'+digest+']'}));
 return {reference,release,retire,quarantineWitnessed,selected,pinned};
}
const movementProjection=(r:RowForMovement)=>({id:r.id,stockId:r.data.stockId,reference:r.data.reference,expectedVersion:r.data.expectedVersion,newVersion:r.data.newVersion,newStatus:r.data.newStatus,destination:r.data.destination,condition:r.data.condition});
type RowForMovement={id:string;data:Data};
export function registerOwnedMovementBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 registerOwnedInspection(app,manager,lock);
 app.post('/v1/modules/consignment/industry-operations/owned-movement-receipt',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],bodyLimit:3000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}},tenant=context.tenantContext.tenantId,user=context.user.id;
  try{
   const c=parseOwnedMovement(request.body),rows=await db.select().from(items).where(and(...lane(tenant),eq(items.itemType,event),sql`${items.data}->>'reference'=${c.reference}`)).limit(2),r=rows[0];
   const status=c.action==='quarantine'?'quarantined':c.action==='release'?'received':c.action==='retire'?'retired':c.expectedStatus;
   if(rows.length!==1||!r||r.status!=='recorded'||r.version!==1||r.createdByUserId!==user||!Object.entries(c).every(([k,v])=>r.data[k]===v)||r.data.newVersion!==Number(c.expectedVersion)+1||r.data.newStatus!==status)return reply.code(404).send({error:'Exact original stock action not confirmed; no action was attempted.'});
   return {id:r.id,data:r.data};
  }catch{return reply.code(400).send({error:'Original stock action request could not be verified.'});}
 });

 // Readback is a separate read-only operation, never another movement submission.
 app.post('/v1/modules/consignment/industry-operations/owned-movement-batch/receipt',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],bodyLimit:8000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}},tenantId=context.tenantContext.tenantId,actorId=context.user.id;
  try{
   const {reference,pinned}=ownedMovementCommand(request.body,tenantId,actorId);
   const result=await db.transaction(async tx=>{
    const rows=await tx.select().from(items).where(and(...lane(tenantId),eq(items.itemType,event),inArray(sql<string>`${items.data}->>'reference'`,pinned.map(c=>String(c.reference))))).limit(pinned.length+1);
    if(rows.length!==pinned.length)return null;
    const ordered=pinned.map(c=>rows.find(r=>r.data.reference===c.reference&&r.createdByUserId===actorId&&r.status==='recorded'&&r.version===1&&Object.entries(c).every(([k,v])=>r.data[k]===v)&&r.data.newVersion===Number(c.expectedVersion)+1&&r.data.newStatus===(c.action==='quarantine'?'quarantined':c.action==='release'?'received':c.action==='retire'?'retired':c.expectedStatus)));
    if(ordered.some(r=>!r)||new Set(ordered.map(r=>r?.id)).size!==pinned.length)return null;
    return {reference,replay:true,records:ordered.map(r=>movementProjection(r!))};
   },{isolationLevel:'repeatable read',accessMode:'read only'});
   return result??reply.code(404).send({error:'Exact original movement batch not confirmed. No movement was attempted.'});
  }catch{return reply.code(400).send({error:'Original movement receipt request could not be verified.'});}
 });
 app.post('/v1/modules/consignment/industry-operations/owned-movement-batch',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};const tenantId=context.tenantContext.tenantId,actorId=context.user.id;
  try{
   const {reference,release,retire,quarantineWitnessed,selected,pinned}=ownedMovementCommand(request.body,tenantId,actorId);
   const result=await db.transaction(async tx=>{
    await lock(tx,tenantId);const records=[];
    for(let i=0;i<pinned.length;i++){
     const command=pinned[i];
     if(release||retire||quarantineWitnessed){
      const sku=String(selected[i].sku),matches=await tx.select().from(items).where(and(...lane(tenantId),inArray(items.itemType,[stock,'industry_v1:stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${sku}`)).limit(2);
      if(matches.length!==1||matches[0].id!==command.stockId||matches[0].itemType!==stock||matches[0].data.sku!==sku)throw Error('OWNED_BATCH_CONFLICT');
     }
     records.push(await recordOwnedMovement(tx,{tenantId,actorId},command,()=>Error('OWNED_BATCH_CONFLICT'),()=>Error('OWNED_BATCH_CONFLICT')));
    }
    if(records.some(r=>r.replay)!==records.every(r=>r.replay))throw Error('OWNED_BATCH_CONFLICT');
    return {reference,replay:records.every(r=>r.replay),records:records.map(r=>movementProjection(r.record))};
   });return reply.code(result.replay?200:201).send(result);
  }catch(e){return reply.code(e instanceof Error&&e.message==='CONSIGNMENT_OWNED_MOVEMENT_INVALID'?400:409).send({error:'One or more original custody records, observed tags or physical action references did not match. No new batch movements were recorded.'});}
 });
}
