import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentOwnedIntakeEnabled,ownedIntakeBasisMatches,type OwnedIntakeLine} from './consignment-owned-intake.js';
import {normalizeConsignmentBin} from './consignment-bin-transfer.js';
import {parseOwnedMovement,recordOwnedMovement} from './consignment-owned-movement.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',kind='consignment_owned_count_v1',path='/v1/modules/consignment/industry-operations/owned-bin-count',owned='industry_v1:owned_stock_item';
const legacyLimit=12,largerLimit=24;
const largerEnabled=()=>consignmentOwnedIntakeEnabled()&&process.env.OPERATOROS_CONSIGNMENT_LARGE_OWNED_COUNT==='1';
const scope=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact=(v:unknown,keys:string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
function bin(v:unknown){try{return normalizeConsignmentBin(v);}catch{return null;}}
type Line={id:string;version:number;sku:string;condition:string;intakeId:string;title:string};
type Observation={id:string;version:number;sku:string;outcome:'seen'|'missing'|'misplaced';observedBin:string|null};
type Command={requestId:string;bin:string;stage:'received'|'quarantined';digest:string;observations:Observation[];reason:string;correctMisplaced:boolean;reviewed:true};
function parse(v:unknown,large=false):Command|null{const c=exact(v,['requestId','bin','stage','digest','observations','reason','correctMisplaced','reviewed']),b=bin(c?.bin);if(!c||!uuid(c.requestId)||!b||!['received','quarantined'].includes(String(c.stage))||typeof c.digest!=='string'||!/^[a-f0-9]{64}$/.test(c.digest)||!Array.isArray(c.observations)||c.observations.length<1||c.observations.length>(large?largerLimit:legacyLimit)||large&&c.observations.length<=legacyLimit||typeof c.reason!=='string'||c.reason.trim()!==c.reason||c.reason.length<8||c.reason.length>120||/[\x00-\x1f\x7f]/.test(c.reason)||typeof c.correctMisplaced!=='boolean'||c.reviewed!==true)return null;
 const observations:Observation[]=[];for(const raw of c.observations){const l=exact(raw,['id','version','sku','outcome','observedBin']);if(!l||!uuid(l.id)||typeof l.version!=='number'||!Number.isSafeInteger(l.version)||l.version<1||typeof l.sku!=='string'||!l.sku||l.sku.length>48||!['seen','missing','misplaced'].includes(String(l.outcome)))return null;const observed=l.observedBin===null?null:bin(l.observedBin);if(l.outcome==='seen'&&observed!==b||l.outcome==='missing'&&l.observedBin!==null||l.outcome==='misplaced'&&(!observed||observed===b))return null;observations.push({id:l.id,version:l.version,sku:l.sku,outcome:l.outcome as Observation['outcome'],observedBin:observed});}
 if(new Set(observations.map(o=>o.id)).size!==observations.length)return null;return {requestId:c.requestId,bin:b,stage:c.stage as Command['stage'],digest:c.digest,observations:observations.sort((a,b)=>a.id.localeCompare(b.id)),reason:c.reason,correctMisplaced:c.correctMisplaced,reviewed:true};}
export async function ownedCountLine(tx:Tx,tenant:string,item:typeof items.$inferSelect):Promise<Line|null>{
  const sku=String(item.data.sku??''),intakeId=String(item.data.ownedIntakeId??'');if(!uuid(intakeId)||!sku||sku.length>48)return null;
  const same=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),inArray(items.itemType,[owned,'industry_v1:stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${sku.trim().toUpperCase()}`)).limit(2);if(same.length!==1||same[0].id!==item.id)return null;
  const [receipt]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,intakeId),eq(items.itemType,'industry_v1:owned_intake'),eq(items.status,'recorded'))).limit(1);
  if(!receipt||receipt.version!==1)return null;
  try{const rows=JSON.parse(String(receipt.data.receiptRows)),requested=JSON.parse(String(receipt.data.requestedRows));if(!Array.isArray(rows)||!Array.isArray(requested)||rows.length!==requested.length||rows.length!==receipt.data.itemCount||new Set(rows.map(r=>r.id)).size!==rows.length||!rows.every((r,i)=>Object.entries(requested[i]).every(([key,value])=>r[key]===value)))return null;
   const original=rows.find(r=>r.id===item.id) as OwnedIntakeLine|undefined;if(!original||!ownedIntakeBasisMatches(item,intakeId,receipt.data,original))return null;
  }catch{return null;}
  return {id:item.id,version:item.version,sku,condition:String(item.data.condition),intakeId,title:item.title};
}
async function cohort(tx:Tx,tenant:string,b:string,stage:string,maximum=legacyLimit){
 const matches=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,owned),eq(items.status,stage),sql`${items.data}->>'binCode'=${b}`)).orderBy(items.id).limit(maximum+1);
 if(!matches.length||matches.length>maximum)return null;
 const lines:Line[]=[];for(const item of matches){
  const line=await ownedCountLine(tx,tenant,item);if(!line)return null;
  lines.push(line);
 }return {bin:b,stage,lines,digest:hash([tenant,b,stage,lines])};
}
const actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
async function prior(tx:Tx,tenant:string,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,kind),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'owned_bin_count_reviewed'))).limit(2);}
function receipt(row:typeof activityFeed.$inferSelect,user:string){return row.userId===user?{receiptId:row.id,...row.metadata}:null;}
export function registerConsignmentOwnedBinCount(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const {tenant,user}=actor(r),q=r.query as Record<string,unknown>;if(q?.requestId!==undefined){if(Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use original count reference.'});const requestId=q.requestId,rows=await db.transaction(tx=>prior(tx,tenant,requestId)),saved=rows.length===1?receipt(rows[0],user):null;return saved??reply.code(404).send({error:'Original count unavailable.'});}
 const b=bin(q?.bin);if(!b||!['received','quarantined'].includes(String(q?.stage)))return reply.code(400).send({error:'Choose an exact owned-stock bin and physical state.'});const stage=String(q.stage),maximum=largerEnabled()?largerLimit:legacyLimit,data=await db.transaction(tx=>cohort(tx,tenant,b,stage,maximum),{isolationLevel:'repeatable read',accessMode:'read only'});return data?{...data,maximum,writeEnabled:consignmentOwnedIntakeEnabled()}:reply.code(409).send({error:'No complete unique original owned stock cohort (one to '+maximum+' items) in this bin/state. Review current inventory.'});});
 for(const large of [false,true])app.post(path+(large?'-large':''),{preHandler:guards,bodyLimit:large?13000:6500},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const {tenant,user}=actor(r),c=parse(r.body,large);if(!c)return reply.code(400).send({error:'Review every original owned tag and actual count observation.'});const digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const old=await prior(tx,tenant,c.requestId);if(old.length){const saved=old.length===1&&old[0].metadata?.commandDigest===digest?receipt(old[0],user):null;if(!saved)throw Error('COUNT_CHANGED');return {status:200,body:saved};}
 if(!consignmentOwnedIntakeEnabled()||large&&!largerEnabled())throw Error('COUNT_CHANGED');const current=await cohort(tx,tenant,c.bin,c.stage,large?largerLimit:legacyLimit);if(!current||current.digest!==c.digest||current.lines.length!==c.observations.length||!current.lines.every(l=>c.observations.some(o=>o.id===l.id&&o.version===l.version&&o.sku===l.sku)))throw Error('COUNT_CHANGED');
 const outcomes=[];for(const l of current.lines){const o=c.observations.find(o=>o.id===l.id)!;let movementId:string|null=null;
  if(c.correctMisplaced&&o.outcome==='misplaced'){const move=parseOwnedMovement({stockId:l.id,intakeId:l.intakeId,expectedVersion:l.version,expectedStatus:c.stage,expectedBin:c.bin,expectedCondition:l.condition,action:'move',destination:o.observedBin,condition:l.condition,reference:c.requestId+'/TAG-'+(outcomes.length+1),reason:'Physical owned bin count: '+c.reason,verified:true});const result=await recordOwnedMovement(tx,{tenantId:tenant,actorId:user},move,()=>Error('COUNT_CHANGED'),()=>Error('COUNT_CHANGED'));if(result.replay)throw Error('COUNT_CHANGED');movementId=result.record.id;}
  outcomes.push({...o,movementId,resultingVersion:l.version+(movementId?1:0)});
 }
 const metadata={...(large?{cohortLimit:largerLimit}:{}),requestId:c.requestId,commandDigest:digest,cohortDigest:c.digest,bin:c.bin,stage:c.stage,reason:c.reason,correctMisplaced:c.correctMisplaced,outcomes,missingCount:outcomes.filter(o=>o.outcome==='missing').length,correctedCount:outcomes.filter(o=>o.movementId).length};
 const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:kind,entityId:c.requestId,action:'owned_bin_count_reviewed',metadata}).returning();return {status:201,body:{receiptId:saved.id,...metadata}};
 });return reply.code(result.status).send(result.body);}catch(e){if(e instanceof Error&&e.message==='COUNT_CHANGED')return reply.code(409).send({error:'Exact owned cohort or native movement changed; review current records before recounting.',code:'OWNED_COUNT_CHANGED'});return reply.code(503).send({error:'Original owned count could not be confirmed. Recover the original before another count.'});}});
}
