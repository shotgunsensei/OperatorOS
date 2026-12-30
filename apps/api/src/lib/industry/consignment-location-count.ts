import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {normalizeConsignmentBin,parseConsignmentBinTransfer,recordConsignmentBinTransfer} from './consignment-bin-transfer.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Row={id:string;version:number;sku:string;title:string;status:string;binCode:string};
type Observation={id:string;version:number;sku:string;outcome:'seen'|'missing'|'misplaced';observedBin:string|null};
const slug='consignment',stock='industry_v1:stock_item',count='industry_v1:location_cycle_count',reviewKind='industry_v1:location_count_review';
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,hash=/^[a-f0-9]{64}$/;
const id=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
const invalid=():never=>{throw new Error('CONSIGNMENT_LOCATION_COUNT_INVALID');};
const status=(v:unknown):v is 'received'|'on_floor'=>v==='received'||v==='on_floor';
function exact(raw:unknown,keys:string[]){if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();return raw as Record<string,unknown>;}
function text(raw:unknown,min:number,max:number){if(typeof raw!=='string')return invalid();const v=raw.trim();return v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v:invalid();}
function ref(v:unknown){const r=text(v,3,80).toUpperCase();return /^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(r)?r:invalid();}
export const consignmentLocationCountEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_LOCATION_COUNT==='1';
const largeLocationCountEnabled=()=>consignmentLocationCountEnabled()&&process.env.OPERATOROS_CONSIGNMENT_LARGE_LOCATION_COUNT==='1';
const legacyCountLimit=12,largeCountLimit=24;
const digest=(tenant:string,bin:string,stage:string,rows:Row[])=>createHash('sha256').update(JSON.stringify({tenant,bin,stage,rows})).digest('hex');
/** Complete server-owned cohort for one named bin and physical stock state; no client-selected subset can masquerade as a full location count. */
export async function readLocationCount(tx:Tx,tenant:string,bin:string,stage:'received'|'on_floor'){
  const scope=lane(tenant),matches=await tx.select().from(items).where(and(...scope,eq(items.itemType,stock),eq(items.status,stage),sql`${items.data}->>'binCode'=${bin}`)).orderBy(items.id).limit((largeLocationCountEnabled()?largeCountLimit:legacyCountLimit)+1);
  if(matches.length>(largeLocationCountEnabled()?largeCountLimit:legacyCountLimit))return {state:'over_limit' as const,maximum:largeLocationCountEnabled()?largeCountLimit:legacyCountLimit};
  if(!matches.length)return {state:'empty' as const};
  const rows:Row[]=matches.map(r=>({id:r.id,version:r.version,sku:String(r.data.sku??''),title:r.title,status:r.status,binCode:bin}));
  const tags=rows.map(r=>r.sku.trim().toUpperCase());
  if(tags.some(t=>!t||t.length>48)||new Set(tags).size!==tags.length)return {state:'ambiguous' as const};
  const unique=await tx.select({id:items.id,sku:sql<string>`upper(btrim(${items.data}->>'sku'))`}).from(items).where(and(...scope,inArray(items.itemType,[stock,'industry_v1:owned_stock_item']),inArray(sql<string>`upper(btrim(${items.data}->>'sku'))`,tags)));
  if(rows.some((r,i)=>unique.filter(x=>x.sku===tags[i]).length!==1||!unique.some(x=>x.id===r.id&&x.sku===tags[i])))return {state:'ambiguous' as const};
  return {state:'ready' as const,tenantId:tenant,bin,stage,rows,digest:digest(tenant,bin,stage,rows)};
}
export function parseLocationCount(raw:unknown,large=false):Data{
  const d=exact(raw,['bin','stage','cohortDigest','reference','reason','observations','verified']),bin=normalizeConsignmentBin(d.bin);
  if(!status(d.stage)||typeof d.cohortDigest!=='string'||!hash.test(d.cohortDigest)||d.verified!==true||typeof d.observations!=='string'||d.observations.length>(large?5000:2000))return invalid();
  let input:unknown;try{input=JSON.parse(d.observations);}catch{return invalid();}
  if(!Array.isArray(input)||!input.length||input.length>(large?largeCountLimit:legacyCountLimit)||large&&input.length<=legacyCountLimit)return invalid();
  const seen=new Set<string>();
  const observations:Observation[]=input.map(value=>{
    if(!Array.isArray(value)||value.length!==5)return invalid();
    const [idValue,versionValue,skuValue,outcomeValue,binValue]=value;
    const line={id:idValue,version:versionValue,sku:skuValue,outcome:outcomeValue,observedBin:binValue};
    if(!id(line.id)||!version(line.version)||seen.has(line.id)||!['seen','missing','misplaced'].includes(String(line.outcome)))return invalid();
    const sku=text(line.sku,1,48),observedBin=line.observedBin===null?null:normalizeConsignmentBin(line.observedBin),outcome=line.outcome as Observation['outcome'];
    if(outcome==='seen'&&observedBin!==bin||outcome==='missing'&&observedBin!==null||outcome==='misplaced'&&(!observedBin||observedBin===bin))return invalid();
    seen.add(line.id);return {id:line.id,version:line.version,sku,outcome,observedBin};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const reason=text(d.reason,observations.some(o=>o.outcome!=='seen')?8:0,240);
  if(observations.every(o=>o.outcome==='seen')&&reason!=='')return invalid();
  return {bin,stage:d.stage,cohortDigest:d.cohortDigest,reference:ref(d.reference),reason,observations:JSON.stringify(observations.map(o=>[o.id,o.version,o.sku,o.outcome,o.observedBin]))};
}
export async function recordLocationCount(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,conflict:(s:string)=>Error){
  const scope=lane(tenantId);
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,count),sql`${items.data}->>'reference'=${data.reference}`)).limit(1);
  if(prior){if(prior.createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior.data[k]===v))return {record:prior,replay:true};throw conflict('Count reference already records a different cohort.');}
  if(!consignmentLocationCountEnabled())throw conflict('Location counts are not enabled.');
  const observationCount=(JSON.parse(String(data.observations)) as unknown[]).length;if(observationCount>legacyCountLimit&&!largeLocationCountEnabled())throw conflict('Larger complete location counts are not enabled.');
  const cohort=await readLocationCount(tx,tenantId,String(data.bin),data.stage as 'received'|'on_floor'),observations=(JSON.parse(String(data.observations)) as Array<[string,number,string,Observation['outcome'],string|null]>).map(([id,version,sku,outcome,observedBin])=>({id,version,sku,outcome,observedBin}));
  if(cohort.state!=='ready'||cohort.digest!==data.cohortDigest||cohort.rows.length!==observations.length||!cohort.rows.every(r=>observations.some(o=>o.id===r.id&&o.version===r.version&&o.sku===r.sku)))throw conflict('Complete location cohort changed or a tag is unconfirmed. Reload and recount before sealing.');
  const lines=cohort.rows.map(row=>({...row,...observations.find(o=>o.id===row.id)!})),missingCount=lines.filter(l=>l.outcome==='missing').length,misplacedCount=lines.filter(l=>l.outcome==='misplaced').length;
  const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:count,status:'recorded',title:'Reviewed full location cohort count',data:{...data,lines:JSON.stringify(lines),expectedCount:lines.length,seenCount:lines.length-missingCount-misplacedCount,missingCount,misplacedCount,recordedOn:new Date().toISOString().slice(0,10)}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_location_count_recorded',entityType:count,entityId:record.id,metadata:{moduleSlug:slug,bin:data.bin,stage:data.stage,missingCount,misplacedCount}});return {record,replay:false};
}
export function parseLocationReview(raw:unknown):Data{
  const d=exact(raw,['countId','stockId','expectedVersion','reference','outcome','observedBin','reason','verified']);
  if(!id(d.countId)||!id(d.stockId)||!version(d.expectedVersion)||!['located_in_expected_bin','still_missing','located_elsewhere','physically_quarantined'].includes(String(d.outcome))||d.verified!==true)return invalid();
  const outcome=String(d.outcome),observedBin=d.observedBin===null?null:normalizeConsignmentBin(d.observedBin);
  if((outcome==='still_missing')!==(observedBin===null))return invalid();
  return {countId:d.countId,stockId:d.stockId,expectedVersion:d.expectedVersion,reference:ref(d.reference),outcome,observedBin,reason:text(d.reason,8,240)};
}
export async function recordLocationReview(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,conflict:(s:string)=>Error,notFound:()=>Error){
  const scope=lane(tenantId),[source]=await tx.select().from(items).where(and(...scope,eq(items.itemType,count),eq(items.id,String(data.countId)),eq(items.status,'recorded'))).limit(1);
  if(!source)throw notFound();
  if(source.createdByUserId===actorId)throw conflict('A different manager must independently investigate this sealed count.');
  const [prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,reviewKind),sql`(${items.data}->>'reference'=${data.reference} OR (${items.data}->>'countId'=${data.countId} AND ${items.data}->>'stockId'=${data.stockId}))`)).limit(1);
  if(prior){if(prior.createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior.data[k]===v))return {record:prior,replay:true};throw conflict('A review already records this variance or reference.');}
  if(!consignmentLocationCountEnabled())throw conflict('Location count reviews are not enabled.');
  let line:Row&Observation|undefined;
  try{const lines=JSON.parse(String(source.data.lines));if(Array.isArray(lines)&&lines.length===source.data.expectedCount&&new Set(lines.map(r=>r.id)).size===lines.length)line=lines.find(r=>r.id===data.stockId);}catch{/* Invalid retained evidence. */}
  if(!line||!['missing','misplaced'].includes(line.outcome)||line.version!==data.expectedVersion||source.data.bin!==line.binCode||source.data.stage!==line.status)throw conflict('Choose an exact original location discrepancy.');
  const [item]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stock),eq(items.id,line.id))).limit(1);
  if(!item)throw notFound();
  const tags=await tx.select({id:items.id}).from(items).where(and(...scope,inArray(items.itemType,[stock,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${line.sku.trim().toUpperCase()}`)).limit(2);
  if(item.version!==line.version||item.status!==line.status||item.data.binCode!==line.binCode||item.data.sku!==line.sku||tags.length!==1||tags[0].id!==item.id)throw conflict('Stock changed or its tag is ambiguous; recount before drawing a conclusion.');
  if(data.outcome==='located_in_expected_bin'&&data.observedBin!==line.binCode||['located_elsewhere','physically_quarantined'].includes(String(data.outcome))&&data.observedBin===line.binCode)throw conflict('Observed physical location does not match the selected finding.');
  const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:reviewKind,status:'reviewed',title:'Independent location variance review',data:{...data,sku:line.sku,expectedBin:line.binCode,expectedStatus:line.status,originalOutcome:line.outcome,recordedOn:new Date().toISOString().slice(0,10)}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:reviewKind,entityId:record.id,action:'consignment_location_variance_reviewed',metadata:{moduleSlug:slug,countId:source.id,stockId:item.id,outcome:data.outcome}});return {record,replay:false};
}
type Correction={requestId:string;countId:string;reviewId:string;stockId:string;expectedVersion:number;sku:string;from:string;to:string;reason:string;reviewed:true};
function correctionInput(v:unknown):Correction|null{try{const d=exact(v,['requestId','countId','reviewId','stockId','expectedVersion','sku','from','to','reason','reviewed']);if(!id(d.requestId)||!id(d.countId)||!id(d.reviewId)||!id(d.stockId)||!version(d.expectedVersion)||d.expectedVersion>=2147483647||d.reviewed!==true)return null;const from=normalizeConsignmentBin(d.from),to=normalizeConsignmentBin(d.to);if(from===to)return null;return {requestId:d.requestId,countId:d.countId,reviewId:d.reviewId,stockId:d.stockId,expectedVersion:d.expectedVersion,sku:text(d.sku,1,48),from,to,reason:text(d.reason,10,140),reviewed:true};}catch{return null;}}
const correctionDigest=(tenant:string,user:string,c:Correction)=>createHash('sha256').update(JSON.stringify([tenant,user,c])).digest('hex');
async function correctionOriginal(tx:Tx,tenant:string,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'consignment_location_correction'),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'consignment_location_correction_recorded'))).limit(2);}
async function correctionView(tx:Tx,tenant:string,user:string,row:typeof activityFeed.$inferSelect){
 try{const c=correctionInput(JSON.parse(String(row.metadata?.command)));if(!c||row.tenantId!==tenant||row.userId!==user||row.entityId!==c.requestId||row.metadata?.digest!==correctionDigest(tenant,user,c)||!id(row.metadata?.movementId))return null;
 const [move]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,'industry_v1:bin_transfer'),eq(items.id,row.metadata.movementId),eq(items.status,'recorded'))).limit(1);
 if(!move||move.version!==1||move.createdByUserId!==user||move.data.stockId!==c.stockId||move.data.expectedVersion!==c.expectedVersion||move.data.newVersion!==c.expectedVersion+1||move.data.sku!==c.sku||move.data.expectedFrom!==c.from||move.data.destination!==c.to||move.data.reference!=='COUNT-CORRECTION-'+c.requestId.toUpperCase())return null;
 return {receiptId:row.id,requestId:c.requestId,countId:c.countId,reviewId:c.reviewId,stockId:c.stockId,sku:c.sku,from:c.from,to:c.to,priorVersion:c.expectedVersion,newVersion:c.expectedVersion+1,movementId:move.id};
 }catch{return null;}
}
// Independent manager reviews an exact set of existing count discrepancies
// together. Each child is the normal independent review, never a stock move.
const reviewBatchKind='consignment_location_variance_batch',reviewBatchAction='consignment_location_variance_batch_reviewed';
type ReviewBatch={requestId:string;countId:string;cohortDigest:string;lines:{stockId:string;expectedVersion:number;sku:string;outcome:string;observedBin:string|null;reason:string}[]};
function parseReviewBatch(raw:unknown):ReviewBatch|null{
 try{const b=exact(raw,['requestId','countId','cohortDigest','lines','verified']);if(!id(b.requestId)||!id(b.countId)||typeof b.cohortDigest!=='string'||!hash.test(b.cohortDigest)||b.verified!==true||!Array.isArray(b.lines)||b.lines.length<2||b.lines.length>12)return null;
 const lines=b.lines.map((raw,i)=>{const l=exact(raw,['stockId','expectedVersion','sku','outcome','observedBin','reason']);const d=parseLocationReview({countId:b.countId,stockId:l.stockId,expectedVersion:l.expectedVersion,reference:'COUNT-REVIEW-'+String(b.requestId).toUpperCase()+'/TAG-'+(i+1),outcome:l.outcome,observedBin:l.observedBin,reason:l.reason,verified:true});return {stockId:String(d.stockId),expectedVersion:Number(d.expectedVersion),sku:text(l.sku,1,48),outcome:String(d.outcome),observedBin:d.observedBin===null?null:String(d.observedBin),reason:String(d.reason)};}).sort((a,b)=>a.stockId.localeCompare(b.stockId));
 if(new Set(lines.map(l=>l.stockId)).size!==lines.length||new Set(lines.map(l=>l.sku.trim().toUpperCase())).size!==lines.length)return null;return {requestId:b.requestId,countId:b.countId,cohortDigest:b.cohortDigest,lines};
 }catch{return null;}
}
async function exactSealedCount(tx:Tx,tenant:string,c:ReviewBatch){
 const [source]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,count),eq(items.id,c.countId),eq(items.status,'recorded'))).limit(1);
 if(!source||source.version!==1||source.data.cohortDigest!==c.cohortDigest||typeof source.data.bin!=='string'||!status(source.data.stage))return null;
 try{const lines: (Row&Observation)[]=JSON.parse(String(source.data.lines)),observed=JSON.parse(String(source.data.observations));
  if(!Array.isArray(lines)||!Array.isArray(observed)||lines.length!==source.data.expectedCount||lines.length<1||lines.length>largeCountLimit||new Set(lines.map(l=>l.id)).size!==lines.length||!lines.every(l=>id(l.id)&&version(l.version)&&typeof l.sku==='string'&&typeof l.title==='string'&&l.binCode===source.data.bin&&l.status===source.data.stage&&['seen','missing','misplaced'].includes(l.outcome)))return null;
  const rows=lines.map(({id,version,sku,title,status,binCode})=>({id,version,sku,title,status,binCode}));
  if(digest(tenant,source.data.bin,source.data.stage,rows)!==c.cohortDigest||JSON.stringify(lines.map(l=>[l.id,l.version,l.sku,l.outcome,l.observedBin]))!==JSON.stringify(observed)||lines.filter(l=>l.outcome==='missing').length!==source.data.missingCount||lines.filter(l=>l.outcome==='misplaced').length!==source.data.misplacedCount||lines.filter(l=>l.outcome==='seen').length!==source.data.seenCount)return null;
  return c.lines.every(l=>lines.some(o=>o.id===l.stockId&&o.version===l.expectedVersion&&o.sku===l.sku&&['missing','misplaced'].includes(o.outcome)))?source:null;
 }catch{return null;}
}
const batchDigest=(t:string,u:string,c:ReviewBatch)=>createHash('sha256').update(JSON.stringify([t,u,c])).digest('hex');
const batchRows=(tx:Tx,t:string,requestId:string)=>tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,reviewBatchKind),eq(activityFeed.entityId,requestId),eq(activityFeed.action,reviewBatchAction))).limit(2);
async function reviewBatchReceipt(tx:Tx,t:string,u:string,row:typeof activityFeed.$inferSelect){
 try{const stored=JSON.parse(String(row.metadata?.command)),c=parseReviewBatch({...stored,verified:true});if(!c||row.userId!==u||row.entityId!==c.requestId||row.metadata?.digest!==batchDigest(t,u,c)||!await exactSealedCount(tx,t,c))return null;
  const ids=row.metadata?.reviewIds;if(!Array.isArray(ids)||ids.length!==c.lines.length||!ids.every(id)||new Set(ids).size!==ids.length)return null;
  const reviews=await tx.select().from(items).where(and(...lane(t),eq(items.itemType,reviewKind),inArray(items.id,ids)));
  if(reviews.length!==ids.length)return null;
  const lines=[];for(let i=0;i<c.lines.length;i++){const l=c.lines[i],r=reviews.find(x=>x.id===ids[i]);
   if(!r||r.version!==1||r.status!=='reviewed'||r.createdByUserId!==u||r.data.countId!==c.countId||r.data.stockId!==l.stockId||r.data.expectedVersion!==l.expectedVersion||r.data.sku!==l.sku||r.data.outcome!==l.outcome||r.data.observedBin!==l.observedBin||r.data.reason!==l.reason||r.data.reference!=='COUNT-REVIEW-'+c.requestId.toUpperCase()+'/TAG-'+(i+1)||r.data.batchDigest!==row.metadata?.digest)return null;
   lines.push({reviewId:r.id,stockId:l.stockId,expectedVersion:l.expectedVersion,sku:l.sku,outcome:l.outcome,observedBin:l.observedBin});
  }
  return {receiptId:row.id,requestId:c.requestId,countId:c.countId,cohortDigest:c.cohortDigest,lines};
 }catch{return null;}
}
function registerVarianceBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],path='/v1/modules/consignment/industry-operations/location-count-variance-batch',actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as {requestId?:unknown};if(!q||Object.keys(q).length!==1||!id(q.requestId))return reply.code(400).send({error:'Choose original variance review request.'});const {tenant,user}=actor(r),requestId=q.requestId;const result=await db.transaction(async tx=>{const prior=await batchRows(tx,tenant,requestId);return prior.length===1?reviewBatchReceipt(tx,tenant,user,prior[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original independent variance batch not confirmed.'});});
 app.post(path,{preHandler:guards,bodyLimit:16000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parseReviewBatch(r.body);if(!c)return reply.code(400).send({error:'Review two to twelve distinct exact counted discrepancies and actual findings.'});const {tenant,user}=actor(r),hash=batchDigest(tenant,user,c);
  try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await batchRows(tx,tenant,c.requestId);if(prior.length){const saved=prior.length===1&&prior[0].metadata?.digest===hash?await reviewBatchReceipt(tx,tenant,user,prior[0]):null;if(!saved)throw Error('VARIANCE_CHANGED');return {status:200,body:saved};}
   const source=await exactSealedCount(tx,tenant,c);if(!consignmentLocationCountEnabled()||!source||source.createdByUserId===user)throw Error('VARIANCE_CHANGED');
   const reviewIds=[];for(let i=0;i<c.lines.length;i++){const l=c.lines[i],data=parseLocationReview({countId:c.countId,stockId:l.stockId,expectedVersion:l.expectedVersion,reference:'COUNT-REVIEW-'+c.requestId.toUpperCase()+'/TAG-'+(i+1),outcome:l.outcome,observedBin:l.observedBin,reason:l.reason,verified:true});const result=await recordLocationReview(tx,{tenantId:tenant,actorId:user},{...data,batchDigest:hash},()=>Error('VARIANCE_CHANGED'),()=>Error('VARIANCE_CHANGED'));if(result.replay)throw Error('VARIANCE_CHANGED');reviewIds.push(result.record.id);}
   const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:reviewBatchKind,entityId:c.requestId,action:reviewBatchAction,metadata:{moduleSlug:slug,command:JSON.stringify(c),digest:hash,reviewIds}}).returning();const body=await reviewBatchReceipt(tx,tenant,user,saved);if(!body)throw Error('VARIANCE_CHANGED');return {status:201,body};
  });return reply.code(result.status).send(result.body);}catch{return reply.code(409).send({error:'Exact original count, independent reviewer, physical finding or current stock changed. No new variance batch was recorded.'});}
 });
}
type Found={requestId:string;countId:string;cohortDigest:string;reviewId:string;stockId:string;expectedVersion:number;sku:string;from:string;foundBin:string;reason:string;reviewed:true};
const foundKind='consignment_count_missing_found',foundAction='consignment_count_missing_found_recorded',foundPath='/v1/modules/consignment/industry-operations/location-count-missing-found';
function foundInput(raw:unknown):Found|null{try{const d=exact(raw,['requestId','countId','cohortDigest','reviewId','stockId','expectedVersion','sku','from','foundBin','reason','reviewed']);if(!id(d.requestId)||!id(d.countId)||!id(d.reviewId)||!id(d.stockId)||!version(d.expectedVersion)||d.expectedVersion>=2147483647||typeof d.cohortDigest!=='string'||!hash.test(d.cohortDigest)||d.reviewed!==true)return null;return {requestId:d.requestId,countId:d.countId,cohortDigest:d.cohortDigest,reviewId:d.reviewId,stockId:d.stockId,expectedVersion:d.expectedVersion,sku:text(d.sku,1,48),from:normalizeConsignmentBin(d.from),foundBin:normalizeConsignmentBin(d.foundBin),reason:text(d.reason,10,140),reviewed:true};}catch{return null;}}
const foundDigest=(tenant:string,user:string,c:Found)=>createHash('sha256').update(JSON.stringify([tenant,user,c])).digest('hex');
function foundEvents(tx:Tx,tenant:string,requestId?:string,reviewId?:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,foundKind),eq(activityFeed.action,foundAction),...(requestId?[eq(activityFeed.entityId,requestId)]:[]),...(reviewId?[sql`${activityFeed.metadata}->>'reviewId'=${reviewId}`]:[]))).limit(2);}
async function foundBasis(tx:Tx,tenant:string,user:string,c:Found){const source=await exactSealedCount(tx,tenant,{requestId:c.requestId,countId:c.countId,cohortDigest:c.cohortDigest,lines:[{stockId:c.stockId,expectedVersion:c.expectedVersion,sku:c.sku,outcome:'still_missing',observedBin:null,reason:c.reason}]});if(!source||source.createdByUserId===user||source.data.bin!==c.from)return null;const [review]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,reviewKind),eq(items.id,c.reviewId),eq(items.status,'reviewed'))).limit(1);if(!review||review.version!==1||review.createdByUserId!==user||review.data.countId!==c.countId||review.data.stockId!==c.stockId||review.data.expectedVersion!==c.expectedVersion||review.data.sku!==c.sku||review.data.expectedBin!==c.from||review.data.expectedStatus!==source.data.stage||review.data.outcome!=='still_missing'||review.data.observedBin!==null)return null;const lines: (Row&Observation)[]=JSON.parse(String(source.data.lines)),line=lines.find(l=>l.id===c.stockId);if(!line||review.data.originalOutcome!==line.outcome)return null;return {source,review,line};}
async function foundView(tx:Tx,tenant:string,user:string,event:typeof activityFeed.$inferSelect){try{const c=foundInput(JSON.parse(String(event.metadata?.command)));if(!c||event.userId!==user||event.tenantId!==tenant||event.entityId!==c.requestId||event.metadata?.reviewId!==c.reviewId||event.metadata?.digest!==foundDigest(tenant,user,c)||!await foundBasis(tx,tenant,user,c))return null;const moved=c.from!==c.foundBin,movementId=event.metadata.movementId;if(event.metadata.newVersion!==c.expectedVersion+(moved?1:0)||(moved?!id(movementId):movementId!==null))return null;if(moved){const [move]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,'industry_v1:bin_transfer'),eq(items.id,movementId as string),eq(items.status,'recorded'))).limit(1);if(!move||move.version!==1||move.createdByUserId!==user||move.data.stockId!==c.stockId||move.data.expectedVersion!==c.expectedVersion||move.data.newVersion!==c.expectedVersion+1||move.data.sku!==c.sku||move.data.expectedFrom!==c.from||move.data.destination!==c.foundBin||move.data.reference!=='COUNT-FOUND-'+c.requestId.toUpperCase()||move.data.reason!=='Located original missing tag: '+c.reason)return null;}return {receiptId:event.id,command:c,movementId,newVersion:c.expectedVersion+(moved?1:0)};}catch{return null;}}
function registerMissingFound(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
 app.get(foundPath,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const {tenant,user}=actor(r),q=r.query as Record<string,unknown>;if(!q||Object.keys(q).length!==1||!id(q.requestId)&&!id(q.reviewId))return reply.code(400).send({error:'Choose original recovery or review reference.'});const result=await db.transaction(async tx=>{const rows=await foundEvents(tx,tenant,id(q.requestId)?q.requestId:undefined,id(q.reviewId)?q.reviewId:undefined);if(rows.length===1)return foundView(tx,tenant,user,rows[0]);if(rows.length||!id(q.reviewId))return null;const [review]=await tx.select().from(items).where(and(...lane(tenant),eq(items.itemType,reviewKind),eq(items.id,q.reviewId),eq(items.status,'reviewed'))).limit(1);return review?.createdByUserId===user&&review.data.outcome==='still_missing'?{reviewId:q.reviewId,status:'not_recorded'}:null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original missing item finding unavailable.'});});
 app.post(foundPath,{preHandler:guards,bodyLimit:2300},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=foundInput(r.body),{tenant,user}=actor(r);if(!c)return reply.code(400).send({error:'Review the exact original missing tag and actual physical location.'});try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await foundEvents(tx,tenant,c.requestId);if(prior.length){const view=prior.length===1&&prior[0].metadata?.digest===foundDigest(tenant,user,c)?await foundView(tx,tenant,user,prior[0]):null;if(!view)throw Error('FOUND_CHANGED');return {status:200,view};}if(!consignmentLocationCountEnabled()||(await foundEvents(tx,tenant,undefined,c.reviewId)).length)throw Error('FOUND_CHANGED');const basis=await foundBasis(tx,tenant,user,c);if(!basis)throw Error('FOUND_CHANGED');const rows=await tx.select().from(items).where(and(...lane(tenant),inArray(items.itemType,[stock,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${c.sku.toUpperCase()}`)).limit(2),item=rows[0];if(rows.length!==1||!item||item.itemType!==stock||item.id!==c.stockId||item.version!==c.expectedVersion||item.title!==basis.line.title||item.status!==basis.line.status||item.data.sku!==c.sku||item.data.binCode!==c.from)throw Error('FOUND_CHANGED');let movementId:string|null=null;if(c.from!==c.foundBin){const cmd=parseConsignmentBinTransfer({stockId:c.stockId,expectedVersion:c.expectedVersion,expectedFrom:c.from,destination:c.foundBin,sku:c.sku,reference:'COUNT-FOUND-'+c.requestId.toUpperCase(),reason:'Located original missing tag: '+c.reason,reviewed:true}),moved=await recordConsignmentBinTransfer(tx,{tenantId:tenant,actorId:user},cmd,()=>Error('FOUND_CHANGED'),()=>Error('FOUND_CHANGED'));if(moved.replay)throw Error('FOUND_CHANGED');movementId=moved.record.id;}const [event]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:foundAction,entityType:foundKind,entityId:c.requestId,metadata:{moduleSlug:slug,reviewId:c.reviewId,command:JSON.stringify(c),digest:foundDigest(tenant,user,c),movementId,newVersion:c.expectedVersion+(movementId?1:0)}}).returning();const view=await foundView(tx,tenant,user,event);if(!view)throw Error('FOUND_CHANGED');return {status:201,view};});return reply.code(result.status).send(result.view);}catch(e){if(e instanceof Error&&e.message==='FOUND_CHANGED')return reply.code(409).send({error:'The original missing review, tag or location changed or has a finding already. No movement recorded.',code:'COUNT_FOUND_CHANGED'});return reply.code(503).send({error:'Original found item not confirmed. Recover exact original request.'});}});
}
async function recordLocationCorrection(tx:Tx,tenant:string,user:string,c:Correction){
 const prior=await correctionOriginal(tx,tenant,c.requestId);if(prior.length){const saved=prior.length===1&&prior[0].metadata?.digest===correctionDigest(tenant,user,c)?await correctionView(tx,tenant,user,prior[0]):null;if(!saved)throw Error('LOCATION_CHANGED');return {status:200,body:saved};}
 if(!consignmentLocationCountEnabled())throw Error('LOCATION_CHANGED');
 const scope=lane(tenant),[source]=await tx.select().from(items).where(and(...scope,eq(items.itemType,count),eq(items.id,c.countId),eq(items.status,'recorded'))).limit(1);
 const [review]=await tx.select().from(items).where(and(...scope,eq(items.itemType,reviewKind),eq(items.id,c.reviewId),eq(items.status,'reviewed'))).limit(1);
 if(!source||!review||source.version!==1||review.version!==1||source.createdByUserId===user||review.createdByUserId!==user||review.data.countId!==source.id||review.data.stockId!==c.stockId||review.data.expectedVersion!==c.expectedVersion||review.data.sku!==c.sku||review.data.expectedBin!==c.from||review.data.observedBin!==c.to||review.data.outcome!=='located_elsewhere')throw Error('LOCATION_CHANGED');
 let line:Row&Observation|undefined;try{const rows=JSON.parse(String(source.data.lines));if(Array.isArray(rows)&&rows.length===source.data.expectedCount&&rows.length<=largeCountLimit&&new Set(rows.map(r=>r.id)).size===rows.length)line=rows.find(r=>r.id===c.stockId);}catch{/* invalid source */}
 if(!line||!['missing','misplaced'].includes(line.outcome)||line.version!==c.expectedVersion||line.sku!==c.sku||line.binCode!==c.from||line.status!==source.data.stage||source.data.bin!==c.from||review.data.expectedStatus!==line.status||review.data.originalOutcome!==line.outcome)throw Error('LOCATION_CHANGED');
 const tags=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[stock,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${c.sku.toUpperCase()}`)).limit(2),item=tags[0];
 if(tags.length!==1||!item||item.itemType!==stock||item.id!==c.stockId||item.version!==c.expectedVersion||item.status!==line.status||item.data.sku!==c.sku||item.data.binCode!==c.from)throw Error('LOCATION_CHANGED');
 const cmd=parseConsignmentBinTransfer({stockId:c.stockId,expectedVersion:c.expectedVersion,expectedFrom:c.from,destination:c.to,sku:c.sku,reference:'COUNT-CORRECTION-'+c.requestId.toUpperCase(),reason:'Reviewed count correction: '+c.reason,reviewed:true});
 const moved=await recordConsignmentBinTransfer(tx,{tenantId:tenant,actorId:user},cmd,()=>Error('LOCATION_CHANGED'),()=>Error('LOCATION_CHANGED'));if(moved.replay)throw Error('LOCATION_CHANGED');
 const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_location_correction_recorded',entityType:'consignment_location_correction',entityId:c.requestId,metadata:{moduleSlug:slug,command:JSON.stringify(c),digest:correctionDigest(tenant,user,c),movementId:moved.record.id}}).returning();const body=await correctionView(tx,tenant,user,saved);if(!body)throw Error('LOCATION_CHANGED');return {status:201,body};
}
type CorrectionGroup={requestId:string;countId:string;cohortDigest:string;lines:Omit<Correction,'requestId'|'countId'|'reviewed'>[]};
const correctionGroupKind='consignment_location_correction_batch',correctionGroupAction='consignment_location_correction_batch_recorded';
function parseCorrectionGroup(raw:unknown):CorrectionGroup|null{
 try{const d=exact(raw,['requestId','countId','cohortDigest','lines','reviewed']);if(!id(d.requestId)||!id(d.countId)||typeof d.cohortDigest!=='string'||!hash.test(d.cohortDigest)||d.reviewed!==true||!Array.isArray(d.lines)||d.lines.length<2||d.lines.length>12)return null;
 const lines=[];for(const raw of d.lines){const p=exact(raw,['reviewId','stockId','expectedVersion','sku','from','to','reason']),c=correctionInput({...p,requestId:d.requestId,countId:d.countId,reviewed:true});if(!c)return null;const {requestId:_,countId:__,reviewed:___,...line}=c;lines.push(line);}
 if(new Set(lines.map(l=>l.stockId)).size!==lines.length||new Set(lines.map(l=>l.reviewId)).size!==lines.length||new Set(lines.map(l=>l.sku.trim().toUpperCase())).size!==lines.length)return null;return {requestId:d.requestId,countId:d.countId,cohortDigest:d.cohortDigest,lines};
 }catch{return null;}
}
const correctionGroupHash=(tenant:string,user:string,c:CorrectionGroup)=>createHash('sha256').update(JSON.stringify([tenant,user,c])).digest('hex');
const correctionGroupEvents=(tx:Tx,tenant:string,requestId:string)=>tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,correctionGroupKind),eq(activityFeed.entityId,requestId),eq(activityFeed.action,correctionGroupAction))).limit(2);
async function correctionGroupBasis(tx:Tx,tenant:string,user:string,c:CorrectionGroup){
 const source=await exactSealedCount(tx,tenant,{requestId:c.requestId,countId:c.countId,cohortDigest:c.cohortDigest,lines:c.lines.map(l=>({stockId:l.stockId,expectedVersion:l.expectedVersion,sku:l.sku,outcome:'located_elsewhere',observedBin:l.to,reason:l.reason}))});
 return Boolean(source&&source.createdByUserId!==user&&c.lines.every(l=>l.from===source.data.bin));
}
async function correctionGroupView(tx:Tx,tenant:string,user:string,row:typeof activityFeed.$inferSelect){
 try{const c=parseCorrectionGroup({...JSON.parse(String(row.metadata?.command)),reviewed:true});if(!c||row.userId!==user||row.tenantId!==tenant||row.entityId!==c.requestId||row.metadata?.digest!==correctionGroupHash(tenant,user,c)||!await correctionGroupBasis(tx,tenant,user,c))return null;
 const childRequests=row.metadata?.childRequests;if(!Array.isArray(childRequests)||childRequests.length!==c.lines.length||!childRequests.every(id)||new Set(childRequests).size!==childRequests.length)return null;
 const lines=[];for(const [i,requestId] of childRequests.entries()){const rows=await correctionOriginal(tx,tenant,requestId);if(rows.length!==1)return null;const saved=await correctionView(tx,tenant,user,rows[0]),l=c.lines[i],original=correctionInput(JSON.parse(String(rows[0].metadata?.command)));
 if(!saved||!original||original.countId!==c.countId||original.requestId!==requestId||Object.entries(l).some(([k,v])=>original[k as keyof Correction]!==v))return null;lines.push(saved);}
 return {receiptId:row.id,requestId:c.requestId,countId:c.countId,cohortDigest:c.cohortDigest,lines};
 }catch{return null;}
}
function registerCorrectionGroup(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],path='/v1/modules/consignment/industry-operations/location-count-bin-correction-batch',actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as {requestId?:unknown};if(!q||Object.keys(q).length!==1||!id(q.requestId))return reply.code(400).send({error:'Choose original bin correction batch.'});const {tenant,user}=actor(r),requestId=q.requestId;const result=await db.transaction(async tx=>{const rows=await correctionGroupEvents(tx,tenant,requestId);return rows.length===1?correctionGroupView(tx,tenant,user,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original bin correction batch not confirmed.'});});
 app.post(path,{preHandler:guards,bodyLimit:12000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parseCorrectionGroup(r.body);if(!c)return reply.code(400).send({error:'Review two to twelve exact original independently located tags and physical destinations.'});const {tenant,user}=actor(r),digest=correctionGroupHash(tenant,user,c);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const rows=await correctionGroupEvents(tx,tenant,c.requestId);if(rows.length){const prior=rows.length===1&&rows[0].metadata?.digest===digest?await correctionGroupView(tx,tenant,user,rows[0]):null;if(!prior)throw Error('LOCATION_CHANGED');return {status:200,body:prior};}
 if(!consignmentLocationCountEnabled()||!await correctionGroupBasis(tx,tenant,user,c))throw Error('LOCATION_CHANGED');
 const childRequests=[];for(const l of c.lines){const requestId=randomUUID(),moved=await recordLocationCorrection(tx,tenant,user,{...l,requestId,countId:c.countId,reviewed:true});if(moved.status!==201)throw Error('LOCATION_CHANGED');childRequests.push(requestId);}
 const [row]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:correctionGroupKind,entityId:c.requestId,action:correctionGroupAction,metadata:{moduleSlug:slug,command:JSON.stringify(c),digest,childRequests}}).returning();const view=await correctionGroupView(tx,tenant,user,row);if(!view)throw Error('LOCATION_CHANGED');return {status:201,body:view};});return reply.code(result.status).send(result.body);}catch(e){if(e instanceof Error&&e.message==='LOCATION_CHANGED')return reply.code(409).send({error:'An independently reviewed tag, actual destination, original count or current stock changed. No batch correction was recorded.'});return reply.code(503).send({error:'Original batch correction not confirmed. Recover exact request first.'});}});
}
export function registerConsignmentLocationCount(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 registerVarianceBatch(app,manager,lock);
 registerCorrectionGroup(app,manager,lock);
 registerMissingFound(app,manager,lock);
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],correctionPath='/v1/modules/consignment/industry-operations/location-count-bin-correction',actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
 app.get(correctionPath,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as {requestId?:unknown};if(!q||Object.keys(q).length!==1||!id(q.requestId))return reply.code(400).send({error:'Use original correction reference.'});const {tenant,user}=actor(r),requestId=q.requestId;const result=await db.transaction(async tx=>{const rows=await correctionOriginal(tx,tenant,requestId);return rows.length===1?correctionView(tx,tenant,user,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original bin correction not confirmed.'});});
 app.post(correctionPath,{preHandler:guards,bodyLimit:1800},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=correctionInput(r.body);if(!c)return reply.code(400).send({error:'Review original counted tag, independent finding and actual physical bin.'});const {tenant,user}=actor(r);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);return recordLocationCorrection(tx,tenant,user,c);
 });return reply.code(result.status).send(result.body);}catch(e){if(e instanceof Error&&e.message==='LOCATION_CHANGED')return reply.code(409).send({error:'Exact independent located-elsewhere review or stock changed, or location counts are disabled. No correction recorded.',code:'LOCATION_CORRECTION_CHANGED'});return reply.code(503).send({error:'Original location correction not confirmed. Recover original request before another change.'});}});

 // Keep the generic industry string limit unchanged. Larger complete counts
 // use a dedicated bounded command and the same native immutable count record.
 app.post('/v1/modules/consignment/industry-operations/location-count-large',{preHandler:guards,bodyLimit:12000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  let data:Data;try{data=parseLocationCount(request.body,true);}catch{return reply.code(400).send({error:'Review all thirteen to twenty-four distinct exact physical observations.'});}
  const {tenant,user}=actor(request);
  try{const result=await db.transaction(async tx=>{await lock(tx,tenant);return recordLocationCount(tx,{tenantId:tenant,actorId:user},data,()=>Error('LARGE_COUNT_CHANGED'));});
   const r=result.record;return reply.code(result.replay?200:201).send({id:r.id,tenantId:r.tenantId,kind:'location_cycle_count',status:r.status,version:r.version,data:{...r.data,recordedByMe:true}});
  }catch{return reply.code(409).send({error:'The full larger cohort changed, is incomplete or the larger workflow is disabled. No count was sealed.'});}
 });
 app.get('/v1/modules/consignment/industry-operations/location-count-preview',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  if(!consignmentLocationCountEnabled())return {state:'disabled'};
  let bin:string,stage:'received'|'on_floor';try{const q=exact(request.query,['bin','stage']);bin=normalizeConsignmentBin(q.bin);if(!status(q.stage))return invalid();stage=q.stage;}catch{return reply.code(400).send({error:'Choose an exact named bin and stock stage.'});}
  const tenant=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
  return db.transaction(tx=>readLocationCount(tx,tenant,bin,stage),{isolationLevel:'repeatable read',accessMode:'read only'});
 });
}
