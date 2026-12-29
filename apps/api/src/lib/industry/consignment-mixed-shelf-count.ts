import type {FastifyInstance} from 'fastify';
import {createHash,randomUUID} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {normalizeConsignmentBin} from './consignment-bin-transfer.js';
import {readLocationCount,parseLocationCount,recordLocationCount,consignmentLocationCountEnabled} from './consignment-location-count.js';
import {ownedCountLine} from './consignment-owned-bin-count.js';
import {consignmentOwnedIntakeEnabled} from './consignment-owned-intake.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Observation={id:string;version:number;sku:string;outcome:'seen'|'missing'|'misplaced';observedBin:string|null};
type Command={requestId:string;bin:string;digest:string;observations:Observation[];reason:string;reviewed:true};
const slug='consignment',path='/v1/modules/consignment/industry-operations/mixed-shelf-count',event='consignment_mixed_shelf_count_v1';
const scope=(t:string)=>[eq(items.tenantId,t),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.sort().join(',')?v as Record<string,unknown>:null;
const enabled=()=>consignmentLocationCountEnabled()&&consignmentOwnedIntakeEnabled();
const ownedLimit=()=>process.env.OPERATOROS_CONSIGNMENT_LARGE_OWNED_COUNT==='1'?24:12;
const consignedLimit=()=>process.env.OPERATOROS_CONSIGNMENT_LARGE_LOCATION_COUNT==='1'?24:12;
const actor=(r:unknown)=>{const q=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:q.tenantContext.tenantId,user:q.user.id};};
function parse(raw:unknown):Command|null{try{
 const x=exact(raw,['requestId','bin','digest','observations','reason','reviewed']);if(!x||!uuid(x.requestId)||typeof x.digest!=='string'||! /^[a-f0-9]{64}$/.test(x.digest)||x.reviewed!==true||typeof x.reason!=='string'||x.reason.trim().length<8||x.reason.trim().length>120||/[\x00-\x1f\x7f]/.test(x.reason)||!Array.isArray(x.observations)||x.observations.length<2||x.observations.length>48)return null;
 const bin=normalizeConsignmentBin(x.bin),observations:Observation[]=[];
 for(const rawLine of x.observations){const l=exact(rawLine,['id','version','sku','outcome','observedBin']);if(!l||!uuid(l.id)||typeof l.version!=='number'||!Number.isSafeInteger(l.version)||l.version<1||typeof l.sku!=='string'||l.sku.length>48||!l.sku.trim()||!['seen','missing','misplaced'].includes(String(l.outcome)))return null;const observedBin=l.observedBin===null?null:normalizeConsignmentBin(l.observedBin);if(l.outcome==='seen'&&observedBin!==bin||l.outcome==='missing'&&l.observedBin!==null||l.outcome==='misplaced'&&(!observedBin||observedBin===bin))return null;observations.push({id:l.id,version:l.version,sku:l.sku,outcome:l.outcome as Observation['outcome'],observedBin});}
 return new Set(observations.map(l=>l.id)).size===observations.length?{requestId:x.requestId,bin,digest:x.digest,observations:observations.sort((a,b)=>a.id.localeCompare(b.id)),reason:x.reason.trim(),reviewed:true}:null;
 }catch{return null;}}
async function cohort(tx:Tx,tenant:string,bin:string){
 const consigned=await readLocationCount(tx,tenant,bin,'on_floor');if(consigned.state!=='ready'||consigned.rows.length>consignedLimit())return null;
 const owned=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:owned_stock_item'),eq(items.status,'received'),sql`${items.data}->>'binCode'=${bin}`)).orderBy(items.id).limit(ownedLimit()+1);
 if(!owned.length||owned.length>ownedLimit())return null;
 const lines=[];for(const row of owned){const line=await ownedCountLine(tx,tenant,row);if(!line)return null;lines.push(line);}
 const ownedDigest=hash([tenant,bin,'received',lines]),rows=[...consigned.rows.map(r=>({id:r.id,version:r.version,sku:r.sku,title:r.title,ownership:'consigned' as const})),...lines.map(r=>({id:r.id,version:r.version,sku:r.sku,title:r.title,ownership:'shop_owned' as const}))].sort((a,b)=>a.id.localeCompare(b.id));
 return {bin,rows,consignedDigest:consigned.digest,ownedDigest,digest:hash([tenant,bin,consigned.digest,ownedDigest,rows])};
}
const originals=(tx:Tx,t:string,requestId:string)=>tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,event),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'consignment_mixed_shelf_count_recorded'))).limit(2);
async function view(tx:Tx,t:string,u:string,row:typeof activityFeed.$inferSelect){
 try{
 const m=row.metadata,c=parse(JSON.parse(String(m?.command)));if(!m||!c||row.userId!==u||row.entityId!==c.requestId||m?.commandDigest!==hash([t,u,c])||!uuid(m.consignedId)||!uuid(m.ownedReceiptId)||!uuid(m.ownedRequestId))return null;
 const [consigned]=await tx.select().from(items).where(and(...scope(t),eq(items.id,m.consignedId),eq(items.itemType,'industry_v1:location_cycle_count'),eq(items.status,'recorded'))).limit(1);
 const [owned]=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.id,m.ownedReceiptId),eq(activityFeed.entityId,m.ownedRequestId),eq(activityFeed.entityType,'consignment_owned_count_v1'),eq(activityFeed.action,'owned_bin_count_reviewed'))).limit(1);
 if(!consigned||consigned.createdByUserId!==u||consigned.version!==1||consigned.data.bin!==c.bin||consigned.data.stage!=='on_floor'||consigned.data.reference!==c.requestId.toUpperCase()+'/CONSIGNED'||!owned||!owned.metadata||owned.userId!==u||owned.metadata.bin!==c.bin||owned.metadata?.stage!=='received'||owned.metadata?.correctMisplaced!==false||owned.metadata?.reason!==c.reason||owned.metadata?.requestId!==m.ownedRequestId)return null;
 const consignedLines=JSON.parse(String(consigned.data.lines)),ownedLines=owned.metadata.outcomes;
 if(!Array.isArray(consignedLines)||!Array.isArray(ownedLines)||!consignedLines.length||!ownedLines.length||consignedLines.length>24||ownedLines.length>24||consignedLines.length+ownedLines.length!==c.observations.length)return null;
 const raw=[...consignedLines.map(l=>({...l,ownership:'consigned'})),...ownedLines.map(l=>({...l,ownership:'shop_owned'}))];
 if(new Set(raw.map(l=>l.id)).size!==raw.length||!c.observations.every(o=>raw.filter(l=>l.id===o.id&&l.version===o.version&&l.sku===o.sku&&l.outcome===o.outcome&&l.observedBin===o.observedBin&&(l.ownership==='consigned'||l.movementId===null&&l.resultingVersion===o.version)).length===1))return null;
 if(consigned.data.cohortDigest!==m.consignedDigest||owned.metadata.cohortDigest!==m.ownedDigest||m.cohortDigest!==c.digest)return null;
 const ownedObservations=c.observations.filter(o=>ownedLines.some(l=>l.id===o.id));if(owned.metadata.commandDigest!==hash([t,u,{requestId:m.ownedRequestId,bin:c.bin,stage:'received',digest:m.ownedDigest,observations:ownedObservations,reason:c.reason,correctMisplaced:false,reviewed:true}])||owned.metadata.missingCount!==ownedObservations.filter(o=>o.outcome==='missing').length||owned.metadata.correctedCount!==0||consigned.data.expectedCount!==consignedLines.length||consigned.data.missingCount!==consignedLines.filter(l=>l.outcome==='missing').length||consigned.data.misplacedCount!==consignedLines.filter(l=>l.outcome==='misplaced').length||consigned.data.seenCount!==consignedLines.filter(l=>l.outcome==='seen').length||consigned.data.reason!==(consignedLines.some(l=>l.outcome!=='seen')?c.reason:'')||consigned.data.observations!==JSON.stringify(c.observations.filter(o=>consignedLines.some(l=>l.id===o.id)).map(o=>[o.id,o.version,o.sku,o.outcome,o.observedBin])))return null;
 return {requestId:c.requestId,receiptId:row.id,digest:c.digest,bin:c.bin,consignedId:consigned.id,ownedReceiptId:owned.id,ownedRequestId:m.ownedRequestId,lines:c.observations.map(o=>({...o,ownership:raw.find(l=>l.id===o.id)!.ownership}))};
 }catch{return null;}
}
export function registerMixedShelfCount(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)];
 app.get(path,{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const {tenant,user}=actor(r),q=r.query as Record<string,unknown>;
 if(q&&Object.hasOwn(q,'requestId')){if(Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use exact original mixed shelf count request.'});const id=q.requestId,result=await db.transaction(async tx=>{const rows=await originals(tx,tenant,id);return rows.length===1?view(tx,tenant,user,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original count receipt not confirmed.'});}
 if(!q||Object.keys(q).length!==1||typeof q.bin!=='string')return reply.code(400).send({error:'Choose exact mixed sales-floor bin.'});let bin:string;try{bin=normalizeConsignmentBin(q.bin);}catch{return reply.code(400).send({error:'Invalid bin.'});}
 if(!enabled())return reply.code(409).send({error:'Existing native consigned and owned count workflows must both be enabled.'});const current=await db.transaction(tx=>cohort(tx,tenant,bin),{isolationLevel:'repeatable read',accessMode:'read only'});return current??reply.code(409).send({error:'No complete unique mixed eligible cohort within the enabled native ownership limits. Review the separate ownership groups.'});
 });
 app.post(path,{preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:18000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parse(r.body),{tenant,user}=actor(r);if(!c)return reply.code(400).send({error:'Review every exact physical shelf observation.'});
 try{const result=await db.transaction(async tx=>{
 await lock(tx,tenant);const old=await originals(tx,tenant,c.requestId);if(old.length){const saved=old.length===1&&old[0].metadata?.commandDigest===hash([tenant,user,c])?await view(tx,tenant,user,old[0]):null;if(!saved)throw Error('CHANGED');return {status:200,saved};}
 if(!enabled())throw Error('CHANGED');const current=await cohort(tx,tenant,c.bin);if(!current||current.digest!==c.digest||current.rows.length!==c.observations.length||!current.rows.every(l=>c.observations.some(o=>o.id===l.id&&o.version===l.version&&o.sku===l.sku)))throw Error('CHANGED');
 const consigned=c.observations.filter(o=>current.rows.find(l=>l.id===o.id)?.ownership==='consigned'),owned=c.observations.filter(o=>current.rows.find(l=>l.id===o.id)?.ownership==='shop_owned');
 const data=parseLocationCount({bin:c.bin,stage:'on_floor',cohortDigest:current.consignedDigest,reference:c.requestId.toUpperCase()+'/CONSIGNED',reason:consigned.some(o=>o.outcome!=='seen')?c.reason:'',observations:JSON.stringify(consigned.map(o=>[o.id,o.version,o.sku,o.outcome,o.observedBin])),verified:true},consigned.length>12);
 const native=await recordLocationCount(tx,{tenantId:tenant,actorId:user},data,()=>Error('CHANGED'));if(native.replay)throw Error('CHANGED');
 const ownedRequestId=randomUUID(),ownedCommand={requestId:ownedRequestId,bin:c.bin,stage:'received',digest:current.ownedDigest,observations:owned,reason:c.reason,correctMisplaced:false,reviewed:true};
 const [ownedReceipt]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:'consignment_owned_count_v1',entityId:ownedRequestId,action:'owned_bin_count_reviewed',metadata:{requestId:ownedRequestId,commandDigest:hash([tenant,user,ownedCommand]),cohortDigest:current.ownedDigest,bin:c.bin,stage:'received',reason:c.reason,correctMisplaced:false,outcomes:owned.map(o=>({...o,movementId:null,resultingVersion:o.version})),missingCount:owned.filter(o=>o.outcome==='missing').length,correctedCount:0}}).returning();
 const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:event,entityId:c.requestId,action:'consignment_mixed_shelf_count_recorded',metadata:{command:JSON.stringify(c),commandDigest:hash([tenant,user,c]),cohortDigest:c.digest,consignedId:native.record.id,ownedReceiptId:ownedReceipt.id,ownedRequestId,consignedDigest:current.consignedDigest,ownedDigest:current.ownedDigest}}).returning();
 const receipt=await view(tx,tenant,user,saved);if(!receipt)throw Error('CHANGED');return {status:201,saved:receipt};
 });return reply.code(result.status).send(result.saved);}catch{return reply.code(409).send({error:'Original shelf count was not confirmed; check the exact request before counting again. No automatic corrections are performed.'});}
 });
}
