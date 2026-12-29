import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {db} from '../../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentContract} from './consignment.js';
import {assertConsignmentIntakeCanMoveToFloor} from './consignment-intake-resolution.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',path='/v1/modules/consignment/industry-operations/manual-floor-release',stockType='industry_v1:stock_item';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const int=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=max;
const text=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const scope=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
type Command={requestId:string;stockId:string;version:number;sku:string;title:string;askingCents:number;consignorId:string;movementId:string;binCode:string;condition:string;observation:string;reviewed:true};
const keys=['requestId','stockId','version','sku','title','askingCents','consignorId','movementId','binCode','condition','observation','reviewed'];
function parse(v:unknown):Command|null{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))return null;const c=v as Record<string,unknown>;if(!uuid(c.requestId)||!uuid(c.stockId)||!uuid(c.consignorId)||!uuid(c.movementId)||!int(c.version,2147483646)||!int(c.askingCents,99_999_999)||!text(c.sku,1,48)||!text(c.title,2,200)||!text(c.binCode,1,51)||!['new','excellent','good','fair'].includes(String(c.condition))||!text(c.observation,10,160)||c.reviewed!==true)return null;return Object.fromEntries(keys.map(k=>[k,c[k]])) as Command;}
const hash=(tenant:string,user:string,c:Command)=>createHash('sha256').update(JSON.stringify([tenant,user,c])).digest('hex');
type Event=typeof activityFeed.$inferSelect;
function view(row:Event,tenant:string,user:string){try{const c=parse(JSON.parse(String(row.metadata?.command)));if(!c||row.tenantId!==tenant||row.userId!==user||row.entityId!==c.stockId||row.metadata?.digest!==hash(tenant,user,c)||row.metadata.newVersion!==c.version+1)return null;return {receiptId:row.id,stockId:c.stockId,sku:c.sku,requestId:c.requestId,priorVersion:c.version,newVersion:c.version+1,binCode:c.binCode,askingCents:c.askingCents,condition:c.condition,status:'on_floor'};}catch{return null;}}
async function original(tx:Tx,tenant:string,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,stockType),eq(activityFeed.action,'consignment_manual_floor_released'),sql`${activityFeed.metadata}->>'requestId'=${requestId}`)).limit(2);}
async function performRelease(tx:Tx,tenant:string,user:string,c:Command){
  const rows=await tx.select().from(items).where(and(...scope(tenant),inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${c.sku.toUpperCase()}`)).limit(2);
  const stock=rows[0];if(rows.length!==1||!stock||stock.itemType!==stockType||stock.id!==c.stockId||stock.version!==c.version||stock.status!=='received'||stock.title!==c.title||stock.data.sku!==c.sku||stock.data.askingPriceCents!==c.askingCents||stock.data.consignorId!==c.consignorId||stock.data.binTransferId!==c.movementId||stock.data.binCode!==c.binCode||stock.data.batchIntakeId||stock.data.intakeSplitExceptionId||stock.data.saleCents!==null)throw Error('SOURCE_CHANGED');
  const [party]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:consignor'),eq(items.id,c.consignorId),eq(items.status,'active'))).limit(1);
  const [move]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,c.movementId),eq(items.itemType,'industry_v1:bin_transfer'),eq(items.status,'recorded'))).limit(1);
  if(!party||!move||move.data.stockId!==stock.id||move.data.sku!==c.sku||move.data.stageAtMove!=='received'||move.data.destination!==c.binCode||move.data.newVersion!==stock.version||move.data.expectedVersion!==stock.version-1)throw Error('SOURCE_CHANGED');
  await assertConsignmentIntakeCanMoveToFloor(tx,tenant,stock,reason=>new Error(reason));consignmentContract.stock_item.validateState({status:'on_floor',data:stock.data},stock);
  const [updated]=await tx.update(items).set({status:'on_floor',version:stock.version+1,updatedAt:new Date()}).where(and(...scope(tenant),eq(items.itemType,stockType),eq(items.id,stock.id),eq(items.version,stock.version),eq(items.status,'received'))).returning({id:items.id});if(!updated)throw Error('SOURCE_CHANGED');
  const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_manual_floor_released',entityType:stockType,entityId:stock.id,metadata:{moduleSlug:slug,requestId:c.requestId,command:JSON.stringify(c),digest:hash(tenant,user,c),newVersion:stock.version+1}}).returning();const receipt=view(saved,tenant,user);if(!receipt)throw Error('SOURCE_CHANGED');return receipt;
}
type Batch={requestId:string;lines:Command[];reviewed:true};
function parseBatch(v:unknown):Batch|null{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='lines,requestId,reviewed')return null;
 const b=v as Record<string,unknown>;if(!uuid(b.requestId)||b.reviewed!==true||!Array.isArray(b.lines)||b.lines.length<2||b.lines.length>8)return null;
 const lines=b.lines.map(parse);if(lines.some(l=>!l))return null;const parsed=lines as Command[];
 if(new Set(parsed.map(l=>l.stockId)).size!==parsed.length||new Set(parsed.map(l=>l.sku.toUpperCase())).size!==parsed.length||new Set(parsed.map(l=>l.requestId)).size!==parsed.length||parsed.some(l=>l.requestId===b.requestId))return null;
 return {requestId:b.requestId,lines:parsed.sort((a,b)=>a.stockId.localeCompare(b.stockId)),reviewed:true};
}
const batchHash=(tenant:string,user:string,b:Batch)=>createHash('sha256').update(JSON.stringify([tenant,user,b])).digest('hex');
async function priorBatch(tx:Tx,tenant:string,id:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'consignment_manual_floor_batch'),eq(activityFeed.entityId,id),eq(activityFeed.action,'consignment_manual_floor_batch_released'))).limit(2);}
async function batchView(tx:Tx,row:Event,tenant:string,user:string){
 try{const c=parseBatch(JSON.parse(String(row.metadata?.command)));if(!c||row.tenantId!==tenant||row.userId!==user||row.entityId!==c.requestId||row.metadata?.digest!==batchHash(tenant,user,c))return null;
 const lines=[];for(const l of c.lines){const found=await original(tx,tenant,l.requestId),saved=found.length===1&&found[0].metadata?.digest===hash(tenant,user,l)?view(found[0],tenant,user):null;if(!saved)return null;lines.push(saved);}return {receiptId:row.id,requestId:c.requestId,lines};
 }catch{return null;}
}
export function registerConsignmentManualFloorRelease(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
 app.get(path+'/batch',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as {requestId?:unknown};if(!q||Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use exact original batch reference.'});const {tenant,user}=actor(r),requestId=q.requestId;const outcome=await db.transaction(async tx=>{const rows=await priorBatch(tx,tenant,requestId);return rows.length===1?batchView(tx,rows[0],tenant,user):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return outcome??reply.code(404).send({error:'Original batch release not confirmed.'});});
 app.post(path+'/batch',{preHandler:guards,bodyLimit:18000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const b=parseBatch(r.body);if(!b)return reply.code(400).send({error:'Review two to eight distinct exact manual receiving tags and their own physical conditions.'});const {tenant,user}=actor(r);
 try{const outcome=await db.transaction(async tx=>{await lock(tx,tenant);const previous=await priorBatch(tx,tenant,b.requestId);if(previous.length){const receipt=previous.length===1&&previous[0].metadata?.digest===batchHash(tenant,user,b)?await batchView(tx,previous[0],tenant,user):null;if(!receipt)throw Error('SOURCE_CHANGED');return {status:200,receipt};}
 for(const line of b.lines){if((await original(tx,tenant,line.requestId)).length)throw Error('SOURCE_CHANGED');}
 for(const line of b.lines)await performRelease(tx,tenant,user,line);
 const [saved]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_manual_floor_batch_released',entityType:'consignment_manual_floor_batch',entityId:b.requestId,metadata:{moduleSlug:slug,command:JSON.stringify(b),digest:batchHash(tenant,user,b)}}).returning();const receipt=await batchView(tx,saved,tenant,user);if(!receipt)throw Error('SOURCE_CHANGED');return {status:201,receipt};
 });return reply.code(outcome.status).send(outcome.receipt);}catch(error){if(error instanceof Error&&error.message==='SOURCE_CHANGED')return reply.code(409).send({error:'At least one original manual receiving tag or physical evidence changed. No new batch release was recorded.',code:'FLOOR_BATCH_CHANGED'});return reply.code(503).send({error:'Original floor release batch could not be confirmed. Recover exact original request.'});}});
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as {requestId?:unknown};if(!q||Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use original release reference.'});const requestId=q.requestId,{tenant,user}=actor(r);const rows=await db.transaction(tx=>original(tx,tenant,requestId));const outcome=rows.length===1?view(rows[0],tenant,user):null;return outcome??reply.code(404).send({error:'Original reviewed floor release unavailable.'});});
 app.post(path,{preHandler:guards,bodyLimit:2400},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parse(r.body);if(!c)return reply.code(400).send({error:'Review current exact tag, bin, asking price and acceptable physical condition.'});const {tenant,user}=actor(r);
 try{const result=await db.transaction(async tx=>{
  await lock(tx,tenant);const prior=await original(tx,tenant,c.requestId);if(prior.length){const receipt=prior.length===1&&prior[0].metadata?.digest===hash(tenant,user,c)?view(prior[0],tenant,user):null;if(!receipt)throw Error('SOURCE_CHANGED');return {status:200,receipt};}
  return {status:201,receipt:await performRelease(tx,tenant,user,c)};
 });return reply.code(result.status).send(result.receipt);}catch(error){if(error instanceof Error&&error.message==='SOURCE_CHANGED')return reply.code(409).send({error:'Exact receiving stock, current bin evidence, active consignor or condition changed. Review current records.',code:'FLOOR_REVIEW_CHANGED'});return reply.code(503).send({error:'Original release could not be confirmed. Recover the exact reference before another change.'});}});
}
