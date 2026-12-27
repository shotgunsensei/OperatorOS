import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentContract} from './consignment.js';
import {matchesOriginalIntakeSnapshot} from './consignment-intake-condition.js';
import {projectIntakeReceipt} from './consignment-intake-receipt.js';
import {assertConsignmentIntakeCanMoveToFloor,intakeObservedFinding} from './consignment-intake-resolution.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='consignment',lane='consignment-intake-floor-batch-private',kind='intake_floor_batch_release_v1';
const path='/v1/modules/consignment/industry-operations/intake-floor-batch/:batchId';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const int=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=max;
const object=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const scope=(tenant:string,module:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const tagKey=(s:string)=>s.trim().toUpperCase();
const healthy=['new','excellent','good','fair'];
type Line={id:string;version:number;sku:string;askingCents:number};
type Command={requestId:string;batchVersion:number;handoffId:string;handoffVersion:number;reviewed:true;selection:Line[]};
function parse(raw:unknown):Command|null{
 if(!object(raw,['requestId','batchVersion','handoffId','handoffVersion','reviewed','selection'])||!uuid(raw.requestId)||!uuid(raw.handoffId)||!int(raw.batchVersion,2147483646)||!int(raw.handoffVersion,2147483646)||raw.reviewed!==true||!Array.isArray(raw.selection)||raw.selection.length<2||raw.selection.length>8)return null;
 const selection:Line[]=[];
 for(const line of raw.selection){if(!object(line,['id','version','sku','askingCents'])||!uuid(line.id)||!int(line.version,2147483646)||typeof line.sku!=='string'||!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(line.sku)||!int(line.askingCents,99999999))return null;
  selection.push({id:line.id,version:line.version,sku:line.sku,askingCents:line.askingCents});}
 if(new Set(selection.map(x=>x.id)).size!==selection.length||new Set(selection.map(x=>tagKey(x.sku))).size!==selection.length)return null;
 return {requestId:raw.requestId,batchVersion:raw.batchVersion,handoffId:raw.handoffId,handoffVersion:raw.handoffVersion,reviewed:true,selection};
}
const digest=(tenant:string,actor:string,batchId:string,command:Command)=>createHash('sha256').update(JSON.stringify({tenant,actor,batchId,command})).digest('hex');
function receiptView(row:Row,tenant:string,actor:string,batchId:string){
 if(row.status!=='recorded'||row.version!==1||row.createdByUserId!==actor||row.data.batchId!==batchId||typeof row.data.command!=='string')return null;
 try{const command=parse(JSON.parse(row.data.command));if(!command||row.data.requestId!==command.requestId||row.data.digest!==digest(tenant,actor,batchId,command))return null;
 const lines=command.selection.map(line=>({...line,resultingVersion:line.version+1}));
 if(row.data.lines!==JSON.stringify(lines))return null;
 return {receiptId:row.id,tenantId:tenant,batchId,requestId:command.requestId,batchVersion:command.batchVersion,handoffId:command.handoffId,handoffVersion:command.handoffVersion,lines};
 }catch{return null;}
}
async function sources(tx:Tx,tenant:string,batchId:string,command:Command){
 const native=scope(tenant,slug);
 const [batch]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:batch_intake'),eq(items.id,batchId))).limit(1);
 if(!batch)return {status:404 as const};
 if(batch.version!==command.batchVersion||batch.status!=='recorded'||!projectIntakeReceipt(batch))return {status:409 as const};
 const handoffs=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:intake_review'),sql`${items.data}->>'batchId'=${batchId}`)).limit(2);
 const handoff=handoffs[0];
 if(handoffs.length!==1||handoff.id!==command.handoffId||handoff.version!==command.handoffVersion||handoff.status!=='recorded'||handoff.data.batchVersion!==batch.version)return {status:409 as const};
 const original=JSON.parse(String(batch.data.receiptRows)) as Array<{id:string;sku:string}>;
 // Require complete original handoff coverage, not just the selected healthy lines.
 let observed:unknown;try{observed=JSON.parse(String(handoff.data.recordedRows));}catch{return {status:409 as const};}
 if(!Array.isArray(observed)||observed.length!==original.length||original.some(line=>!intakeObservedFinding(handoff.data.recordedRows,line.id,line.sku)))return {status:409 as const};
 const [party]=await tx.select({id:items.id}).from(items).where(and(...native,eq(items.itemType,'industry_v1:consignor'),eq(items.id,String(batch.data.consignorId)),eq(items.status,'active'))).limit(1);
 if(!party)return {status:409 as const};
 const key=sql<string>`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))`;
 const rows=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),inArray(key,command.selection.map(x=>tagKey(x.sku))))).limit(command.selection.length+1);
 if(rows.length!==command.selection.length)return {status:409 as const};
 const selected:Row[]=[];
 for(const line of command.selection){
  const matches=rows.filter(r=>typeof r.data.sku==='string'&&tagKey(r.data.sku)===tagKey(line.sku));const stock=matches[0];
  const finding=intakeObservedFinding(handoff.data.recordedRows,line.id,line.sku);
  if(matches.length!==1||stock.id!==line.id||stock.version!==line.version||stock.status!=='received'||stock.data.sku!==line.sku||stock.data.askingPriceCents!==line.askingCents||!healthy.includes(String(stock.data.batchCondition))||finding?.result!=='present'||finding.version!==stock.version||!matchesOriginalIntakeSnapshot(batch,{batchId,batchVersion:command.batchVersion},stock))return {status:409 as const};
  try{await assertConsignmentIntakeCanMoveToFloor(tx,tenant,stock,reason=>new Error(reason));consignmentContract.stock_item.validateState({status:'on_floor',data:stock.data},stock);}catch{return {status:409 as const};}
  selected.push(stock);
 }
 return {status:200 as const,selected};
}
function actor(request:unknown){const r=request as {tenantContext:{tenantId:string};user:{id:string};params:{batchId:string}};return {tenant:r.tenantContext.tenantId,actorId:r.user.id,batchId:r.params.batchId};}
export function registerConsignmentIntakeFloorBatch(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 app.get(path,{preHandler:guards},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Floor release requires a manager.'});
  const {tenant,actorId,batchId}=actor(request),q=(request.query??{}) as Record<string,unknown>;
  if(!uuid(batchId)||Object.keys(q).length>1||(Object.keys(q).length===1&&!uuid(q.requestId)))return reply.code(400).send({error:'Choose the exact original release request.'});
  if(!Object.keys(q).length){
   const [batch]=await db.select({id:items.id}).from(items).where(and(...scope(tenant,slug),eq(items.itemType,'industry_v1:batch_intake'),eq(items.id,batchId))).limit(1);
   if(!batch)return reply.code(404).send({error:'Original intake batch not found.'});
   const rows=await db.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),eq(items.createdByUserId,actorId),sql`${items.data}->>'batchId'=${batchId}`)).limit(5);
   const receipts=rows.map(row=>receiptView(row,tenant,actorId,batchId));
   if(rows.length>4||receipts.some(r=>!r))return reply.code(409).send({error:'Original batch receipt evidence is incomplete.'});
   return {tenantId:tenant,batchId,receipts};
  }
  const rows=await db.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${q.requestId}`)).limit(2);
  const receipt=rows.length===1?receiptView(rows[0],tenant,actorId,batchId):null;
  return receipt??reply.code(404).send({error:'Exact release receipt not available. No stock was changed by this check.'});
 });
 app.post(path,{preHandler:guards,bodyLimit:6000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Floor release requires a manager.'});
  const {tenant,actorId,batchId}=actor(request),command=parse(request.body);
  if(!uuid(batchId)||!command)return reply.code(400).send({error:'Review two to eight exact matched received tags.'});
  const result=await db.transaction(async tx=>{
   await lock(tx,tenant);
   const prior=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${command.requestId}`)).limit(2);
   if(prior.length){const view=prior.length===1?receiptView(prior[0],tenant,actorId,batchId):null;
    return view&&prior[0].data.digest===digest(tenant,actorId,batchId,command)?{status:200 as const,view}:{status:409 as const};}
   const basis=await sources(tx,tenant,batchId,command);if(basis.status!==200)return {status:basis.status};
   const now=new Date();
   for(const stock of basis.selected){const [updated]=await tx.update(items).set({status:'on_floor',version:stock.version+1,updatedAt:now}).where(and(...scope(tenant,slug),eq(items.itemType,'industry_v1:stock_item'),eq(items.id,stock.id),eq(items.status,'received'),eq(items.version,stock.version))).returning({id:items.id});
    if(!updated)throw new Error('Atomic floor release conflict');}
   const lines=command.selection.map(line=>({...line,resultingVersion:line.version+1}));
   const [receipt]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actorId,moduleSlug:lane,itemType:kind,status:'recorded',title:'Reviewed matched intake floor release',data:{batchId,requestId:command.requestId,command:JSON.stringify(command),digest:digest(tenant,actorId,batchId,command),lines:JSON.stringify(lines)}}).returning();
   await tx.insert(activityFeed).values([...basis.selected.map(stock=>({tenantId:tenant,userId:actorId,action:'consignment_industry_updated',entityType:stock.itemType,entityId:stock.id,metadata:{moduleSlug:slug,batchFloorReleaseId:receipt.id}})),{tenantId:tenant,userId:actorId,action:'consignment_intake_floor_batch_released',entityType:kind,entityId:receipt.id,metadata:{moduleSlug:slug,batchId}}]);
   const view=receiptView(receipt,tenant,actorId,batchId);if(!view)throw new Error('Atomic floor release witness invalid');return {status:201 as const,view};
  });
  return 'view' in result?reply.code(result.status).send(result.view):reply.code(result.status).send({error:result.status===404?'Original intake batch not found.':'The exact selection, original handoff or recorded stock changed. No batch was released.'});
 });
}
