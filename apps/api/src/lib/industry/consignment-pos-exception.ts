import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {posSourceIsSuperseded} from './consignment-pos-source-replacement.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {decodeConsignmentPosEvidence,type PosEvidenceLine} from '@operatoros/sdk/consignment-pos-evidence';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const module='consignment',lane='consignment-pos-exception-private',receiptType='pos_source_exception_disposition_v1';
const path='/v1/modules/consignment/industry-operations/pos-exceptions/:source/:row';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483647;
const scope=(tenantId:string,slug:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
export function posExceptionDispositions(row:Pick<PosEvidenceLine,'basis'|'flag'>){
 if(row.basis!==0)return [];
 if(row.flag==='duplicate')return ['confirmed_duplicate','source_reexport_required'];
 if(row.flag==='conflict'||row.flag==='invalid')return ['confirmed_nonposting','source_reexport_required'];
 return [];
}
export function parsePosDisposition(body:unknown){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==6)return null;
 const {expectedVersion,sourceSha256,sourceReason,reference,disposition,reviewed}=body as Record<string,unknown>;
 if(!version(expectedVersion)||!digest(sourceSha256)||typeof sourceReason!=='string'||!id(reference)||
    typeof disposition!=='string'||reviewed!==true)return null;
 return {expectedVersion,sourceSha256,sourceReason,reference,disposition};
}
function context(request:unknown){
 const r=request as {tenantContext:{tenantId:string};user:{id:string};params:{source:string;row:string}};
 return {tenantId:r.tenantContext.tenantId,actorId:r.user.id,sourceId:r.params.source,rowNumber:Number(r.params.row),
   valid:id(r.params.source)&&/^[1-9][0-9]{0,3}$/.test(r.params.row)&&Number(r.params.row)>=2&&Number(r.params.row)<=1001};
}
async function load(tx:Tx,tenantId:string,sourceId:string,rowNumber:number){
 const [source]=await tx.select().from(items).where(and(...scope(tenantId,module),eq(items.itemType,'industry_v1:pos_evidence_review'),
   eq(items.status,'recorded'),eq(items.id,sourceId))).limit(1);
 if(!source||!digest(source.data.sourceSha256))return null;
 let line:PosEvidenceLine|undefined;
 try{line=decodeConsignmentPosEvidence(source.data).lines.find(x=>x.line===rowNumber);}catch{return null;}
 if(!line)return null;
 const options=posExceptionDispositions(line);
 if(!options.length)return null;
 const receipts=await tx.select().from(items).where(and(...scope(tenantId,lane),eq(items.itemType,receiptType),
   sql`${items.data}->>'sourceId'=${sourceId} AND ${items.data}->>'rowNumber'=${String(rowNumber)}`)).limit(2);
 if(receipts.length>1)return null;
 return {source,line,options,prior:receipts[0]};
}
function view(s:NonNullable<Awaited<ReturnType<typeof load>>>,prior:Row|undefined=s.prior){
 return {sourceVersion:s.source.version,sourceSha256:s.source.data.sourceSha256,sourceReason:s.line.reason,options:s.options,
   receipt:prior?{id:prior.id,reference:prior.data.reference,disposition:prior.data.disposition,reviewedAt:prior.createdAt.toISOString()}:null};
}
const batchPath='/v1/modules/consignment/industry-operations/pos-exceptions/:source/batch';
const batchContext=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string};params:{source:string}};return {tenantId:c.tenantContext.tenantId,actorId:c.user.id,sourceId:c.params.source};};
const validReceipt=(r:Row,s:Row,l:PosEvidenceLine)=>r.status==='recorded'&&r.version===1&&r.data.sourceId===s.id&&r.data.expectedVersion===s.version&&r.data.sourceSha256===s.data.sourceSha256&&r.data.rowNumber===l.line&&r.data.sourceReason===l.reason&&id(r.data.reference)&&typeof r.data.disposition==='string'&&posExceptionDispositions(l).includes(r.data.disposition);
async function batchState(tx:Tx,tenantId:string,sourceId:string){
 const [source]=await tx.select().from(items).where(and(...scope(tenantId,module),eq(items.itemType,'industry_v1:pos_evidence_review'),eq(items.status,'recorded'),eq(items.id,sourceId))).limit(1);
 if(!source||!digest(source.data.sourceSha256))return null;
 const lines=decodeConsignmentPosEvidence(source.data).lines.filter(l=>posExceptionDispositions(l).length);
 const existing=await tx.select().from(items).where(and(...scope(tenantId,lane),eq(items.itemType,receiptType),sql`${items.data}->>'sourceId'=${sourceId}`)).limit(1001);
 if(existing.length>1000||new Set(existing.map(r=>r.data.rowNumber)).size!==existing.length||new Set(existing.map(r=>r.data.reference)).size!==existing.length||existing.some(r=>!lines.some(l=>validReceipt(r,source,l))))return null;
 const rows=lines.map(l=>{const prior=existing.find(r=>r.data.rowNumber===l.line);return {row:l.line,sourceReason:l.reason,options:posExceptionDispositions(l),receipt:prior?{id:prior.id,reference:prior.data.reference,disposition:prior.data.disposition}:null};});
 return {sourceVersion:source.version,sourceSha256:source.data.sourceSha256,sourceId,writeEnabled:!await posSourceIsSuperseded(tx,tenantId,sourceId),rows};
}
function parseBatch(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).sort().join(',')!=='expectedVersion,reviewed,selection,sourceSha256')return null;
 const c=raw as Record<string,unknown>;if(!version(c.expectedVersion)||!digest(c.sourceSha256)||c.reviewed!==true||!Array.isArray(c.selection)||c.selection.length<2||c.selection.length>20)return null;
 const entries=[];
 for(const row of c.selection){
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join(',')!=='disposition,reference,row,sourceReason'||!Number.isSafeInteger(row.row)||row.row<2||row.row>1001)return null;
  const p=parsePosDisposition({expectedVersion:c.expectedVersion,sourceSha256:c.sourceSha256,sourceReason:row.sourceReason,reference:row.reference,disposition:row.disposition,reviewed:true});
  if(!p)return null;entries.push({...p,rowNumber:row.row as number});
 }
 if(new Set(entries.map(e=>e.rowNumber)).size!==entries.length||new Set(entries.map(e=>e.reference)).size!==entries.length)return null;
 return entries.sort((a,b)=>a.rowNumber-b.rowNumber);
}
function registerBatch(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(module)];
 app.get(batchPath,{preHandler:guards},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(r))return reply.code(403).send({error:'POS exception disposition requires a manager.'});
  const {tenantId,sourceId}=batchContext(r);if(!id(sourceId))return reply.code(404).send({error:'Source unavailable.'});
  try{return await db.transaction(tx=>batchState(tx,tenantId,sourceId),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(409).send({error:'Exact retained excluded rows or dispositions cannot be verified.'});}catch{return reply.code(409).send({error:'Exact retained excluded rows or dispositions cannot be verified.'});}
 });
 app.post(batchPath,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:16000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(r))return reply.code(403).send({error:'POS exception disposition requires a manager.'});
  const {tenantId,actorId,sourceId}=batchContext(r),entries=parseBatch(r.body);
  if(!id(sourceId)||!entries)return reply.code(400).send({error:'Review two to twenty distinct exact excluded rows and evidence references.'});
  const batchDigest=createHash('sha256').update(JSON.stringify([tenantId,actorId,sourceId,entries])).digest('hex');
  try{const result=await db.transaction(async tx=>{
   await lock(tx,tenantId);const state=await batchState(tx,tenantId,sourceId);
   if(!state||entries.some(e=>e.expectedVersion!==state.sourceVersion||e.sourceSha256!==state.sourceSha256||!state.rows.some(l=>l.row===e.rowNumber&&l.sourceReason===e.sourceReason&&l.options.includes(e.disposition))))throw Error('EXCEPTION_BATCH_CHANGED');
   const results=[];
   for(const entry of entries){
    const current=await load(tx,tenantId,sourceId,entry.rowNumber);if(!current)throw Error('EXCEPTION_BATCH_CHANGED');
    if(current.prior){if(current.prior.createdByUserId!==actorId||current.prior.data.batchDigest!==batchDigest||!Object.entries(entry).every(([k,v])=>current.prior.data[k]===v))throw Error('EXCEPTION_BATCH_CHANGED');results.push({record:current.prior,replay:true});continue;}
    if(!state.writeEnabled)throw Error('EXCEPTION_BATCH_CHANGED');
    const used=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),eq(items.itemType,receiptType),sql`${items.data}->>'reference'=${entry.reference}`)).limit(1);
    if(used.length)throw Error('EXCEPTION_BATCH_CHANGED');
    const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:receiptType,title:'Reviewed excluded POS source row',status:'recorded',data:{...entry,sourceId,batchDigest}}).returning();results.push({record,replay:false});
   }
   if(results.some(x=>x.replay)!==results.every(x=>x.replay))throw Error('EXCEPTION_BATCH_CHANGED');
   return {sourceId,sourceVersion:state.sourceVersion,sourceSha256:state.sourceSha256,batchDigest,replay:results.every(x=>x.replay),receipts:results.map(({record})=>({id:record.id,row:record.data.rowNumber,sourceReason:record.data.sourceReason,reference:record.data.reference,disposition:record.data.disposition}))};
  });return reply.code(result.replay?200:201).send(result);}catch{return reply.code(409).send({error:'The saved source, exact row, disposition or reference changed. No new batch dispositions were recorded.'});}
 });
}
export function registerConsignmentPosException(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 registerBatch(app,isManager,lock);
 const preHandler=[requireTenantMember,requireTenantModuleAccess(module)];
 app.get(path,{preHandler},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'POS exception disposition requires a manager.'});
   const {valid,tenantId,sourceId,rowNumber}=context(request);
   if(!valid)return reply.code(404).send({error:'Excluded source row not found.'});
   const result=await db.transaction(tx=>load(tx,tenantId,sourceId,rowNumber),{isolationLevel:'repeatable read',accessMode:'read only'});
   return result?view(result):reply.code(404).send({error:'Excluded source row not found.'});
 });
 app.post(path,{preHandler:[...preHandler,requireTenantModuleWriteAccess],bodyLimit:1200},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'POS exception disposition requires a manager.'});
   const {valid,tenantId,actorId,sourceId,rowNumber}=context(request),input=parsePosDisposition(request.body);
   if(!valid||!input)return reply.code(400).send({error:'Confirm exact row evidence, disposition and an opaque evidence UUID.'});
   const result=await db.transaction(async tx=>{
     await lock(tx,tenantId);
     const s=await load(tx,tenantId,sourceId,rowNumber);
     if(!s)return {status:404 as const};
     if(s.source.version!==input.expectedVersion||s.source.data.sourceSha256!==input.sourceSha256||
       s.line.reason!==input.sourceReason||!s.options.includes(input.disposition))return {status:409 as const};
     const prior=s.prior;
     if(prior)return prior.createdByUserId===actorId&&Object.entries(input).every(([key,value])=>prior.data[key]===value)?
       {status:200 as const,payload:view(s)}:{status:409 as const};
     if(await posSourceIsSuperseded(tx,tenantId,sourceId))return {status:409 as const};
     const equivalent=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),eq(items.itemType,receiptType),
       sql`${items.data}->>'reference'=${input.reference}`)).limit(1);
     if(equivalent.length)return {status:409 as const};
     const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:receiptType,
       title:'Reviewed excluded POS source row',status:'recorded',data:{...input,sourceId,rowNumber}}).returning();
     return {status:201 as const,payload:view(s,record)};
   });
   if(!('payload' in result))return reply.code(result.status).send({error:result.status===404?'Excluded source row not found.':
     'The original classification changed, or this row or evidence reference is already recorded. Reload before reviewing.'});
   return reply.code(result.status).send(result.payload);
 });
}
