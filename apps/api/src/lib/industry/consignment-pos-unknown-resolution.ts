import {posSourceIsSuperseded} from './consignment-pos-source-replacement.js';
import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {and,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
const slug='consignment',sourceType='industry_v1:pos_evidence_review',stockType='industry_v1:stock_item',proofType='industry_v1:pos_unknown_resolution';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const number=(v:unknown,low:number,high:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=low&&v<=high;
export function parseConsignmentPosUnknownResolution(raw:unknown):Data{
  const fail=()=>new Error('CONSIGNMENT_POS_UNKNOWN_RESOLUTION_INVALID');
  const required=['sourceId','sourceSha256','rowNumber','stockId','expectedVersion','observedSku','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==required.length||
    required.some(key=>!Object.hasOwn(raw,key)))throw fail();
  const row=raw as Record<string,unknown>;
  if(!isId(row.sourceId)||!isId(row.stockId)||!number(row.rowNumber,2,1001)||!number(row.expectedVersion,1,2147483647)||
    typeof row.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sourceSha256)||typeof row.observedSku!=='string'||
    typeof row.reference!=='string'||typeof row.reason!=='string'||row.reviewed!==true)throw fail();
  const observedSku=row.observedSku.trim(),reference=row.reference.trim().toUpperCase(),reason=row.reason.trim();
  if(!observedSku||observedSku.length>48||/[\x00-\x1f\x7f]/.test(observedSku)||
    !/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)throw fail();
  return {sourceId:row.sourceId,sourceSha256:row.sourceSha256,rowNumber:row.rowNumber,stockId:row.stockId,
    expectedVersion:row.expectedVersion,observedSku,reference,reason};
}
export function isOriginalUnknownPosEvidence(source:Data,command:Data){
  if(source.sourceSha256!==command.sourceSha256)return false;
  try{
    const row=decodeConsignmentPosEvidence(source).lines.find(line=>line.line===command.rowNumber);
    return row?.reason==='missing_sku'&&row.basis===0;
  }catch{return false;}
}
export function unknownStillMatchesActiveTag(stock:{status:string;version:number;data:Data},command:Data){
  return (stock.status==='received'||stock.status==='on_floor')&&stock.version===command.expectedVersion&&
    typeof stock.data.sku==='string'&&typeof command.observedSku==='string'&&stock.data.sku.toLowerCase()===command.observedSku.toLowerCase();
}

/** Appends identity evidence under the existing tenant-module lock. Does not affect any sale, stock, or payable. */
export async function recordConsignmentPosUnknownResolution(tx:Tx,{tenantId,actorId}:Actor,data:Data,badState:Failure,notFound:()=>Error){
  const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
  const sourceId=String(data.sourceId),stockId=String(data.stockId);
  const [source]=await tx.select({data:items.data}).from(items).where(and(...scope,eq(items.itemType,sourceType),
    eq(items.id,sourceId),eq(items.status,'recorded'))).limit(1);
  if(!source)throw notFound();
  if(!isOriginalUnknownPosEvidence(source.data,data))
    throw badState('Choose an originally unknown SKU row and the exact saved file fingerprint.');
  const prior=await tx.select().from(items).where(and(...scope,eq(items.itemType,proofType),or(
    sql`${items.data}->>'reference' = ${data.reference}`,
    and(sql`${items.data}->>'sourceId' = ${sourceId}`,sql`${items.data}->>'rowNumber' = ${String(data.rowNumber)}`),
  ))).limit(2);
  if(prior.length){
    if(prior.length===1&&prior[0].createdByUserId===actorId&&Object.entries(data).every(([key,value])=>key==='observedSku'?
      String(prior[0].data.observedSku).toLowerCase()===String(value).toLowerCase():prior[0].data[key]===value))
      return {record:prior[0],replay:true};
    throw badState('This original unknown row or evidence reference already has a resolution.');
  }
  if(await posSourceIsSuperseded(tx,tenantId,sourceId))throw badState('This original source was replaced by a corrected export. Open the corrected source.');
  const [stock]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,stockId))).limit(1);
  if(!stock)throw notFound();
  if(!unknownStillMatchesActiveTag(stock,data))
    throw badState('The exact barcode, active stock stage or reviewed version changed. Refresh and scan again.');
  const collisions=await tx.select({id:items.id}).from(items).where(and(...scope,inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),
    sql`upper(btrim(${items.data}->>'sku')) = upper(btrim(${String(data.observedSku)}))`)).limit(2);
  if(collisions.length!==1||collisions[0].id!==stockId)
    throw badState('The scanned barcode is ambiguous. No original evidence was changed.');
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:proofType,status:'resolved',title:'Reviewed originally unknown POS SKU',
    data:{...data,observedSku:String(stock.data.sku),stockTitle:stock.title,stageAtReview:stock.status,
      originalDisposition:'missing_sku',reviewerId:actorId},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pos_unknown_sku_resolved',entityType:proofType,
    entityId:record.id,metadata:{moduleSlug:slug,sourceId,rowNumber:data.rowNumber,stockId,stockVersion:stock.version}});
  return {record,replay:false};
}

const batchKind='consignment_pos_unknown_batch_v1',batchPath='/v1/modules/consignment/industry-operations/pos-unknown-batch';
const batchEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_POS_UNKNOWN_BATCH==='1';
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
type Batch={requestId:string;sourceId:string;sourceVersion:number;sourceSha256:string;commands:Data[]};
function parseBatch(raw:unknown):Batch|null{try{
 const b=exact(raw,['requestId','sourceId','sourceVersion','sourceSha256','selection','reviewed']);if(!b||!isId(b.requestId)||!isId(b.sourceId)||b.sourceVersion!==1||typeof b.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(b.sourceSha256)||b.reviewed!==true||!Array.isArray(b.selection)||b.selection.length<2||b.selection.length>8)return null;
 const commands=b.selection.map(line=>{const l=exact(line,['rowNumber','stockId','expectedVersion','observedSku','reference','reason']);if(!l)throw Error('INVALID');return parseConsignmentPosUnknownResolution({...l,sourceId:b.sourceId,sourceSha256:b.sourceSha256,reviewed:true});});
 if(new Set(commands.map(c=>c.rowNumber)).size!==commands.length||new Set(commands.map(c=>c.stockId)).size!==commands.length||new Set(commands.map(c=>c.reference)).size!==commands.length||new Set(commands.map(c=>String(c.observedSku).trim().toUpperCase())).size!==commands.length)return null;
 return {requestId:b.requestId,sourceId:b.sourceId,sourceVersion:b.sourceVersion,sourceSha256:b.sourceSha256,commands};
 }catch{return null;}}
const digest=(tenant:string,user:string,b:Batch)=>createHash('sha256').update(JSON.stringify([tenant,user,b])).digest('hex');
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const prior=(tx:Tx,tenant:string,requestId:string)=>tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,batchKind),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'consignment_pos_unknown_batch_recorded'))).limit(2);
async function batchView(tx:Tx,tenant:string,user:string,row:typeof activityFeed.$inferSelect){
 try{const original=JSON.parse(String(row.metadata?.command)) as Batch,ids=row.metadata?.children;
 if(row.tenantId!==tenant||row.userId!==user||row.entityId!==original.requestId||row.metadata?.digest!==digest(tenant,user,original)||!Array.isArray(original.commands)||original.commands.length<2||original.commands.length>8||!Array.isArray(ids)||ids.length!==original.commands.length||!ids.every(isId)||new Set(ids).size!==ids.length)return null;
 const children=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,proofType),inArray(items.id,ids)));
 const lines=original.commands.map((c,i)=>{const child=children.find(r=>r.id===ids[i]);if(!child||child.version!==1||child.status!=='resolved'||child.createdByUserId!==user||child.data.reviewerId!==user||child.data.originalDisposition!=='missing_sku'||!Object.entries(c).every(([k,v])=>k==='observedSku'?String(child.data[k]).toUpperCase()===String(v).toUpperCase():child.data[k]===v))return null;return {id:child.id,rowNumber:c.rowNumber,stockId:c.stockId,expectedVersion:c.expectedVersion,observedSku:child.data.observedSku,reference:c.reference,reason:c.reason};});
 return lines.every(Boolean)?{receiptId:row.id,requestId:original.requestId,sourceId:original.sourceId,sourceVersion:original.sourceVersion,sourceSha256:original.sourceSha256,lines}:null;
 }catch{return null;}
}
export function registerConsignmentPosUnknownBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const x=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:x.tenantContext.tenantId,user:x.user.id};};
 app.get(batchPath,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=(r.query??{}) as Record<string,unknown>,{tenant,user}=actor(r);if(!Object.keys(q).length)return {writeEnabled:batchEnabled()};if(Object.keys(q).length!==1||!isId(q.requestId))return reply.code(400).send({error:'Choose exact original batch reference.'});const requestId=q.requestId,result=await db.transaction(async tx=>{const rows=await prior(tx,tenant,requestId);return rows.length===1?batchView(tx,tenant,user,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original identity review batch unavailable.'});});
 app.post(batchPath,{preHandler:guards,bodyLimit:12000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const b=parseBatch(r.body),{tenant,user}=actor(r);if(!b)return reply.code(400).send({error:'Review two to eight distinct original unknown rows and physical tags.'});
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const old=await prior(tx,tenant,b.requestId);if(old.length){const saved=old.length===1&&old[0].metadata?.digest===digest(tenant,user,b)?await batchView(tx,tenant,user,old[0]):null;if(!saved)throw Error('SOURCE');return {status:200,saved};}
 if(!batchEnabled())throw Error('SOURCE');const [source]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,sourceType),eq(items.id,b.sourceId),eq(items.status,'recorded'),eq(items.version,b.sourceVersion))).limit(1);if(!source||source.data.sourceSha256!==b.sourceSha256)throw Error('SOURCE');
 const children:string[]=[];for(const c of b.commands){const child=await recordConsignmentPosUnknownResolution(tx,{tenantId:tenant,actorId:user},c,()=>Error('SOURCE'),()=>Error('SOURCE'));if(child.replay)throw Error('SOURCE');children.push(child.record.id);}
 const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:batchKind,entityId:b.requestId,action:'consignment_pos_unknown_batch_recorded',metadata:{moduleSlug:slug,command:JSON.stringify(b),digest:digest(tenant,user,b),children}}).returning();const body=await batchView(tx,tenant,user,saved);if(!body)throw Error('SOURCE');return {status:201,saved:body};
 });return reply.code(result.status).send(result.saved);}catch{return reply.code(409).send({error:'Original unknown rows, physical tags, evidence or write readiness changed. No new batch was recorded.'});}
 });
}
