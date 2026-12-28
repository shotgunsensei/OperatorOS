import {createHash,randomUUID} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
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
const bad=():never=>{throw new Error('CONSIGNMENT_OWNED_MOVEMENT_INVALID');};
export function parseOwnedMovement(raw:unknown):Data{
  const keys=['stockId','intakeId','expectedVersion','expectedStatus','expectedBin','expectedCondition','action','destination','condition','reference','reason','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return bad();
  const d=raw as Record<string,unknown>;
  if(!validId(d.stockId)||!validId(d.intakeId)||typeof d.expectedVersion!=='number'||!Number.isSafeInteger(d.expectedVersion)||d.expectedVersion<1||d.expectedVersion>2147483646||
    !['received','quarantined'].includes(String(d.expectedStatus))||!BATCH_CONDITIONS.some(c=>c===d.expectedCondition)||!['move','quarantine','release','retire'].includes(String(d.action))||d.verified!==true||typeof d.reference!=='string'||typeof d.reason!=='string')return bad();
  const reference=d.reference.trim().toUpperCase(),reason=d.reason.trim(),expectedBin=normalizeConsignmentBin(d.expectedBin),destination=normalizeConsignmentBin(d.destination);
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>180||/[\x00-\x1f\x7f]/.test(reason)||!BATCH_CONDITIONS.some(c=>c===d.condition))return bad();
  if(d.action==='move'&&(destination===expectedBin||d.condition!==d.expectedCondition)||
    d.action==='quarantine'&&(d.expectedStatus!=='received'||d.condition!=='needs_review')||
    d.action==='release'&&(d.expectedStatus!=='quarantined'||d.condition==='needs_review')||
    d.action==='retire'&&(destination!==expectedBin||d.condition!==d.expectedCondition))return bad();
  return {stockId:d.stockId,intakeId:d.intakeId,expectedVersion:d.expectedVersion,expectedStatus:String(d.expectedStatus),expectedBin,expectedCondition:String(d.expectedCondition),action:String(d.action),destination,condition:String(d.condition),reference,reason};
}
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
/** Native, manager-confirmed physical lifecycle evidence only. No accounting, disposal authorization or funds. */
export async function recordOwnedMovement(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},d:Data,conflict:(s:string)=>Error,notFound:()=>Error){
  const scope=lane(tenantId);
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,event),sql`${items.data}->>'reference'=${d.reference}`)).limit(1);
  if(prior){if(prior.createdByUserId===actorId&&prior.status==='recorded'&&Object.entries(d).every(([k,v])=>prior.data[k]===v))return {record:prior,replay:true};throw conflict('This reference already records a different owned-stock action.');}
  if(!consignmentOwnedIntakeEnabled())throw conflict('Shop-owned stock actions are not enabled. Original records remain readable.');
  const [item]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stock),eq(items.id,String(d.stockId)))).limit(1);
  const [receipt]=await tx.select().from(items).where(and(...scope,eq(items.itemType,acquisition),eq(items.id,String(d.intakeId)))).limit(1);
  if(!item||!receipt)throw notFound();
  let original:OwnedIntakeLine|undefined;
  try{
    const rows=JSON.parse(String(receipt.data.receiptRows)),requested=JSON.parse(String(receipt.data.requestedRows));
    if(receipt.status==='recorded'&&receipt.version===1&&Array.isArray(rows)&&Array.isArray(requested)&&rows.length===requested.length&&rows.length===receipt.data.itemCount&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every((r,i)=>Object.entries(requested[i]).every(([k,v])=>r[k]===v)))original=rows.find(r=>r.id===item.id);
  }catch{/* Source missing or malformed means no mutation. */}
  if(!original||item.createdByUserId!==receipt.createdByUserId||!ownedIntakeBasisMatches(item,receipt.id,receipt.data,original)||item.version!==d.expectedVersion||item.status!==d.expectedStatus||item.data.binCode!==d.expectedBin||item.data.condition!==d.expectedCondition)throw conflict('Original ownership or observed physical state changed. Refresh and recheck the exact tag.');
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
export function registerOwnedMovementBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 app.post('/v1/modules/consignment/industry-operations/owned-movement-batch',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};const tenantId=context.tenantContext.tenantId,actorId=context.user.id;
  const exact=(raw:unknown,keys:string[])=>{if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return bad();return raw as Record<string,unknown>;};
  try{
   const body=exact(request.body,['reference','action','destination','reason','selection','verified']);
   const reference=typeof body.reference==='string'?body.reference.trim().toUpperCase():'';
   if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,64}$/.test(reference)||!['move','quarantine'].includes(String(body.action))||body.verified!==true||typeof body.reason!=='string'||body.reason.trim().length>100||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return reply.code(400).send({error:'Review two to eight exact physical owned tags.'});
   const selected=body.selection.map(raw=>exact(raw,['stockId','intakeId','expectedVersion','expectedStatus','expectedBin','expectedCondition']));
   if(new Set(selected.map(r=>r.stockId)).size!==selected.length)return reply.code(400).send({error:'Choose distinct owned tags.'});
   const commands=selected.map((r,i)=>parseOwnedMovement({...r,action:body.action,destination:body.destination,condition:body.action==='quarantine'?'needs_review':r.expectedCondition,reference:reference+'/TAG-'+(i+1),reason:body.reason,verified:true}));
   // Pin the complete ordered cohort in each existing immutable child receipt; a subset cannot replay the batch.
   const digest=createHash('sha256').update(JSON.stringify({tenantId,actorId,reference,commands})).digest('hex');
   const pinned=commands.map(command=>({...command,reason:String(command.reason)+' [batch:'+digest+']'}));
   const result=await db.transaction(async tx=>{
    await lock(tx,tenantId);const records=[];
    for(const command of pinned)records.push(await recordOwnedMovement(tx,{tenantId,actorId},command,()=>Error('OWNED_BATCH_CONFLICT'),()=>Error('OWNED_BATCH_CONFLICT')));
    if(records.some(r=>r.replay)!==records.every(r=>r.replay))throw Error('OWNED_BATCH_CONFLICT');
    return {reference,replay:records.every(r=>r.replay),records:records.map(r=>({id:r.record.id,stockId:r.record.data.stockId,reference:r.record.data.reference,expectedVersion:r.record.data.expectedVersion,newVersion:r.record.data.newVersion,newStatus:r.record.data.newStatus,destination:r.record.data.destination,condition:r.record.data.condition}))};
   });return reply.code(result.replay?200:201).send(result);
  }catch(e){return reply.code(e instanceof Error&&e.message==='CONSIGNMENT_OWNED_MOVEMENT_INVALID'?400:409).send({error:'One or more original custody records, observed tags or physical action references did not match. No new batch movements were recorded.'});}
 });
}
