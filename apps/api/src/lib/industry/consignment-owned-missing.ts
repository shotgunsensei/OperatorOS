import type {FastifyInstance} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentOwnedIntakeEnabled} from './consignment-owned-intake.js';
import {normalizeConsignmentBin} from './consignment-bin-transfer.js';
import {ownedCountLine} from './consignment-owned-bin-count.js';
import {parseOwnedMovement,recordOwnedMovement} from './consignment-owned-movement.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Event=typeof activityFeed.$inferSelect;
const slug='consignment',countKind='consignment_owned_count_v1',resolutionKind='consignment_owned_missing_v1',path='/v1/modules/consignment/industry-operations/owned-count-missing',owned='industry_v1:owned_stock_item';
const scope=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function bin(v:unknown){try{return normalizeConsignmentBin(v);}catch{return null;}}
type Missing={id:string;version:number;sku:string;outcome:'missing';observedBin:null;movementId:null;resultingVersion:number};
type Command={requestId:string;countId:string;stockId:string;version:number;sku:string;foundBin:string;observation:string;reviewed:true};
function parse(v:unknown):Command|null{const keys=['requestId','countId','stockId','version','sku','foundBin','observation','reviewed'];if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))return null;const c=v as Record<string,unknown>,b=bin(c.foundBin);if(!uuid(c.requestId)||!uuid(c.countId)||!uuid(c.stockId)||typeof c.version!=='number'||!Number.isSafeInteger(c.version)||c.version<1||typeof c.sku!=='string'||!c.sku||c.sku.length>48||!b||typeof c.observation!=='string'||c.observation.trim()!==c.observation||c.observation.length<10||c.observation.length>120||/[\x00-\x1f\x7f]/.test(c.observation)||c.reviewed!==true)return null;return {requestId:c.requestId,countId:c.countId,stockId:c.stockId,version:c.version,sku:c.sku,foundBin:b,observation:c.observation,reviewed:true};}
function missing(row:Event):Missing[]{const m=row.metadata;if(!uuid(row.entityId)||!m||m.requestId!==row.entityId||!bin(m.bin)||!['received','quarantined'].includes(String(m.stage))||!Array.isArray(m.outcomes)||m.outcomes.length>12||new Set(m.outcomes.map(o=>o?.id)).size!==m.outcomes.length)return [];const rows=m.outcomes.filter(o=>o?.outcome==='missing');if(rows.length!==m.missingCount||!rows.every(o=>uuid(o.id)&&Number.isSafeInteger(o.version)&&o.version>0&&typeof o.sku==='string'&&o.observedBin===null&&o.movementId===null&&o.resultingVersion===o.version))return [];return rows;}
async function prior(tx:Tx,tenant:string,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,resolutionKind),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'owned_missing_found'))).limit(2);}
async function existing(tx:Tx,tenant:string,countId:string,stockId:string){return tx.select({id:activityFeed.id}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,resolutionKind),eq(activityFeed.action,'owned_missing_found'),sql`${activityFeed.metadata}->>'countId'=${countId}`,sql`${activityFeed.metadata}->>'stockId'=${stockId}`)).limit(2);}
async function basis(tx:Tx,tenant:string,row:Event,o:Missing){
 const [item]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,owned),eq(items.id,o.id))).limit(1);
 if(!item||item.version!==o.version||item.status!==row.metadata?.stage||item.data.binCode!==row.metadata?.bin||item.data.sku!==o.sku)return null;
 return ownedCountLine(tx,tenant,item);
}
const actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
export function registerConsignmentOwnedMissing(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const {tenant,user}=actor(r),q=r.query as Record<string,unknown>;
 if(q?.requestId!==undefined){if(Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use original found-item reference.'});const requestId=q.requestId,rows=await db.transaction(tx=>prior(tx,tenant,requestId));return rows.length===1&&rows[0].userId===user?{receiptId:rows[0].id,...rows[0].metadata}:reply.code(404).send({error:'Original finding unavailable.'});}
 const result=await db.transaction(async tx=>{const counts=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,countKind),eq(activityFeed.action,'owned_bin_count_reviewed'),sql`${activityFeed.metadata}->>'missingCount'<>'0'`)).orderBy(desc(activityFeed.createdAt),desc(activityFeed.id)).limit(21);const rows=[];
 for(const row of counts.slice(0,20))for(const o of missing(row)){if((await existing(tx,tenant,String(row.entityId),o.id)).length)continue;const current=await basis(tx,tenant,row,o);rows.push({countId:row.entityId,stockId:o.id,version:o.version,sku:o.sku,originalBin:row.metadata?.bin,stage:row.metadata?.stage,countedAt:row.createdAt.toISOString(),title:current?.title??null,eligible:!!current});}
 return {rows,truncated:counts.length>20,writeEnabled:consignmentOwnedIntakeEnabled()};},{isolationLevel:'repeatable read',accessMode:'read only'});return result;
 });
 app.post(path,{preHandler:guards,bodyLimit:1500},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parse(r.body),{tenant,user}=actor(r);if(!c)return reply.code(400).send({error:'Verify exact original missing tag and observed physical location.'});const digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const previous=await prior(tx,tenant,c.requestId);if(previous.length){if(previous.length!==1||previous[0].userId!==user||previous[0].metadata?.commandDigest!==digest)throw Error('MISSING_CHANGED');return {status:200,body:{receiptId:previous[0].id,...previous[0].metadata}};}
 if(!consignmentOwnedIntakeEnabled())throw Error('MISSING_CHANGED');
 const counts=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,countKind),eq(activityFeed.entityId,c.countId),eq(activityFeed.action,'owned_bin_count_reviewed'))).limit(2),row=counts[0],o=counts.length===1&&row?missing(row).find(x=>x.id===c.stockId&&x.version===c.version&&x.sku===c.sku):null;
 if(!row||!o||(await existing(tx,tenant,c.countId,c.stockId)).length)throw Error('MISSING_CHANGED');const current=await basis(tx,tenant,row,o);if(!current)throw Error('MISSING_CHANGED');
 const originalBin=String(row.metadata?.bin);let movementId:string|null=null;
 if(c.foundBin!==originalBin){const move=parseOwnedMovement({stockId:current.id,intakeId:current.intakeId,expectedVersion:current.version,expectedStatus:String(row.metadata?.stage),expectedBin:originalBin,expectedCondition:current.condition,action:'move',destination:c.foundBin,condition:current.condition,reference:c.requestId+'/FOUND',reason:'Located original missing stock: '+c.observation,verified:true});const moved=await recordOwnedMovement(tx,{tenantId:tenant,actorId:user},move,()=>Error('MISSING_CHANGED'),()=>Error('MISSING_CHANGED'));if(moved.replay)throw Error('MISSING_CHANGED');movementId=moved.record.id;}
 const metadata={requestId:c.requestId,commandDigest:digest,countId:c.countId,stockId:c.stockId,priorVersion:c.version,newVersion:c.version+(movementId?1:0),sku:c.sku,originalBin,foundBin:c.foundBin,observation:c.observation,movementId,stage:row.metadata?.stage};const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:resolutionKind,entityId:c.requestId,action:'owned_missing_found',metadata}).returning();return {status:201,body:{receiptId:saved.id,...metadata}};
 });return reply.code(result.status).send(result.body);}catch(e){if(e instanceof Error&&e.message==='MISSING_CHANGED')return reply.code(409).send({error:'The original missing item changed or already has a finding. Review current stock and original count.',code:'OWNED_MISSING_CHANGED'});return reply.code(503).send({error:'Original finding could not be confirmed. Recover the exact reference before another action.'});}});
}
