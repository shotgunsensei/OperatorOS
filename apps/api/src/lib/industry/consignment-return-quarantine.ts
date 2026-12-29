import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {originalUntaxedReturnLine} from './consignment-checkout-line-return.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const module='consignment',lane='consignment-quarantine-custody-private',kind='return_quarantine_handoff_v1',storageKind='return_quarantine_storage_v1';
const storageEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_STORAGE==='1';
const bin=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v);
const safeRef=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=90&&!/[\x00-\x1f\x7f]/.test(v);
const conditions=['inspection_pending','damaged','ready_for_consignor'] as const;
const path='/v1/modules/consignment/industry-operations/return-quarantine/:returnId';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&
 Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const scope=(tenantId:string,slug:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];

export function quarantineReturnStillMatches(source:Pick<Row,'id'|'data'>,stock:Pick<Row,'id'|'data'|'status'|'version'>){
 const a=source.data,b=stock.data;
 return a.disposition==='quarantine'&&stock.status==='sale_returned'&&source.id===b.returnReceiptId&&a.stockId===stock.id&&
   id(b.consignorId)&&id(a.checkoutId)&&a.checkoutId===b.checkoutReceiptId&&a.sku===b.sku&&
   integer(a.expectedVersion,1,2147483646)&&stock.version===a.expectedVersion+1&&day(a.returnDate)&&a.returnDate===b.returnDate&&
   typeof a.originalReference==='string'&&a.originalReference===b.checkoutTenderRef&&a.originalReference===b.saleReceiptReference&&
   typeof a.refundReference==='string'&&a.refundReference===b.refundReceiptReference&&b.returnDisposition==='quarantine'&&
   integer(a.refundedItemCents,1,99_999_999)&&a.refundedItemCents===b.refundedItemCents&&a.refundedItemCents===b.saleCents&&
   integer(a.consignorShareReversalCents,0,a.refundedItemCents)&&integer(a.shopShareReversalCents,0,a.refundedItemCents)&&
   a.refundedItemCents===a.consignorShareReversalCents+a.shopShareReversalCents&&
   a.consignorShareReversalCents===b.returnConsignorCents&&a.shopShareReversalCents===b.returnShopCents;
}
export function maySealQuarantineHandoff(author:string,reviewer:string,originalOn:unknown,handoffOn:unknown,today:string){
 return author!==reviewer&&day(originalOn)&&day(handoffOn)&&handoffOn>=originalOn&&handoffOn<=today;
}
async function load(tx:Tx,tenantId:string,returnId:string){
 const native=scope(tenantId,module);
 const [source]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:checkout_line_return'),
   eq(items.status,'recorded'),eq(items.id,returnId))).limit(1);
 if(!source||!id(source.data.stockId)||!id(source.data.checkoutId))return null;
 const [stock]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),
   eq(items.id,source.data.stockId))).limit(1);
 if(!stock||!quarantineReturnStillMatches(source,stock))return null;
 const [checkout]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:recorded_cart'),
   eq(items.status,'recorded'),eq(items.id,source.data.checkoutId))).limit(1);
 const line=checkout&&originalUntaxedReturnLine(checkout.data,source.data);
 if(!line||line.sku!==source.data.sku||line.cents!==source.data.refundedItemCents)return null;
 const prior=await tx.select().from(items).where(and(...scope(tenantId,lane),eq(items.itemType,kind),
   sql`${items.data}->>'returnId'=${returnId}`)).limit(2);
 if(prior.length>1)return null;
 const receipt=prior[0];
 if(receipt&&(receipt.status!=='recorded'||receipt.version!==1||receipt.createdByUserId===source.createdByUserId||
   receipt.data.returnVersion!==source.version||receipt.data.stockVersion!==stock.version||receipt.data.stockId!==stock.id||
   receipt.data.checkoutId!==source.data.checkoutId||receipt.data.originalConsignorId!==stock.data.consignorId||
   receipt.data.originalReturnedOn!==source.data.returnDate||!id(receipt.data.reference)||
   ((receipt.data.physicalTag!==undefined||receipt.data.consignorReference!==undefined)&&(receipt.data.physicalTag!==stock.data.sku||!safeRef(receipt.data.consignorReference)))||
   !day(receipt.data.handoffOn)||receipt.data.handoffOn<String(source.data.returnDate)||
   receipt.data.handoffOn>new Date().toISOString().slice(0,10)))return null;
 const history=await tx.select().from(items).where(and(...scope(tenantId,lane),eq(items.itemType,storageKind),
   sql`${items.data}->>'returnId'=${returnId}`)).limit(21);
 if(history.length>20)return null;
 history.sort((a,b)=>Number(a.data.sequence)-Number(b.data.sequence));
 for(const [i,r] of history.entries()){
   const d=r.data,prev=history[i-1];
   if(r.status!=='recorded'||r.version!==1||r.createdByUserId===source.createdByUserId||
     d.sequence!==i+1||d.priorId!==(prev?.id??null)||d.previousBin!==(prev?.data.destination??null)||
     !bin(d.destination)||!conditions.some(c=>c===d.condition)||
     (d.inspection===true?(!prev||d.destination!==d.previousBin||d.condition===prev.data.condition||d.physicalTag!==stock.data.sku):(d.inspection!==undefined||d.physicalTag!==undefined||d.destination===d.previousBin))||
     d.returnVersion!==source.version||d.stockVersion!==stock.version||d.stockId!==stock.id||d.checkoutId!==source.data.checkoutId||
     !id(d.reference)||!day(d.movedOn)||d.movedOn<String(prev?.data.movedOn??source.data.returnDate)||
     d.movedOn>new Date().toISOString().slice(0,10))return null;
 }
 if(receipt&&history.length&&(receipt.data.storageId!==history.at(-1)?.id||String(receipt.data.handoffOn)<String(history.at(-1)?.data.movedOn)))return null;
 const [party]=await tx.select({id:items.id,data:items.data}).from(items).where(and(...native,eq(items.itemType,'industry_v1:consignor'),eq(items.id,String(stock.data.consignorId)))).limit(1);
 return {source,stock,prior:prior[0],history,party};
}
function view(s:NonNullable<Awaited<ReturnType<typeof load>>>,actorId:string,prior:Row|undefined=s.prior){
 return {returnId:s.source.id,returnVersion:s.source.version,stockVersion:s.stock.version,returnedOn:s.source.data.returnDate,
   canRecord:!prior&&s.source.createdByUserId!==actorId,
   ...(s.party&&safeRef(s.party.data.reference)&&safeRef(s.stock.data.sku)?{physicalBasis:{sku:s.stock.data.sku,consignorReference:s.party.data.reference}}:{}),
   ...(storageEnabled()||s.history.length?{storage:{canRecord:storageEnabled()&&!prior&&s.source.createdByUserId!==actorId&&s.history.length<20,history:s.history.map(r=>({id:r.id,sequence:r.data.sequence,destination:r.data.destination,previousBin:r.data.previousBin,condition:r.data.condition,movedOn:r.data.movedOn,reference:r.data.reference,recordedByCurrentManager:r.createdByUserId===actorId,...(r.data.inspection===true?{inspection:true,physicalTag:r.data.physicalTag}:{})}))}}:{}),
   handoff:prior?{id:prior.id,handoffOn:prior.data.handoffOn,reference:prior.data.reference,
     recordedByCurrentManager:prior.createdByUserId===actorId,...(safeRef(prior.data.physicalTag)&&safeRef(prior.data.consignorReference)?{physicalTag:prior.data.physicalTag,consignorReference:prior.data.consignorReference}:{})}:null};
}
function actor(request:unknown){
 const r=request as {tenantContext:{tenantId:string};user:{id:string};params:{returnId:string}};
 return {tenantId:r.tenantContext.tenantId,actorId:r.user.id,returnId:r.params.returnId};
}
type Loaded=NonNullable<Awaited<ReturnType<typeof load>>>;
type Handoff={returnId:string;returnVersion:number;stockVersion:number;handoffOn:string;reference:string;storageId?:string;physicalTag?:string;consignorReference?:string};
async function recordHandoff(tx:Tx,tenantId:string,actorId:string,s:Loaded,input:Handoff,cohortDigest?:string){
 const {returnId,returnVersion,stockVersion,handoffOn,reference,storageId,physicalTag,consignorReference}=input;
     if(s.source.version!==returnVersion||s.stock.version!==stockVersion||
       !maySealQuarantineHandoff(s.source.createdByUserId,actorId,s.source.data.returnDate,handoffOn,new Date().toISOString().slice(0,10))||
       [s.source.data.originalReference,s.source.data.refundReference].some(value=>String(value).trim().toLowerCase()===reference))
       return {status:409 as const};
     if(physicalTag!==undefined){if(!s.party||s.stock.data.sku!==physicalTag||s.party.data.reference!==consignorReference)return {status:409 as const};
      const tags=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,module),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${physicalTag.toUpperCase()}`)).limit(2);if(tags.length!==1||tags[0].id!==s.stock.id)return {status:409 as const};}
     const currentStorage=s.history.at(-1);
     if(cohortDigest&&(!currentStorage||currentStorage.data.condition!=='ready_for_consignor'))return {status:409 as const};
     if(currentStorage&&(storageId!==currentStorage.id||handoffOn<String(currentStorage.data.movedOn))||!currentStorage&&storageId!==undefined)return {status:409 as const};
     const data={returnId,returnVersion,stockVersion,handoffOn,reference,...(currentStorage?{storageId:currentStorage.id}:{}),...(cohortDigest?{cohortDigest}:{}),...(physicalTag!==undefined?{physicalTag,consignorReference}:{})};
     const prior=s.prior;
     if(prior)return prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value)?
       {status:200 as const,payload:view(s,actorId)}:{status:409 as const};
     const duplicates=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),or(and(eq(items.itemType,kind),sql`${items.data}->>'stockId'=${s.stock.id}`),and(or(eq(items.itemType,kind),eq(items.itemType,storageKind)),sql`${items.data}->>'reference'=${reference}`)))).limit(1);
     if(duplicates.length)return {status:409 as const};
     const [handoff]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:kind,status:'recorded',
       title:'Witnessed quarantined return handoff to original consignor',data:{...data,stockId:s.stock.id,checkoutId:s.source.data.checkoutId,
         originalConsignorId:s.stock.data.consignorId,originalReturnedOn:s.source.data.returnDate}}).returning();
     return {status:201 as const,payload:view(s,actorId,handoff)};
}

type Placement={returnId:string;returnVersion:number;stockVersion:number;priorId:string|null;destination:string;condition:string;movedOn:string;reference:string;inspection?:true;physicalTag?:string};
async function recordPlacement(tx:Tx,tenantId:string,actorId:string,s:Loaded,input:Placement,cohortDigest?:string){
 const {returnId,returnVersion,stockVersion,priorId,destination,condition,movedOn,reference,inspection,physicalTag}=input;
     if(s.source.version!==returnVersion||s.stock.version!==stockVersion||s.source.createdByUserId===actorId||
       [s.source.data.originalReference,s.source.data.refundReference].some(v=>String(v).trim().toLowerCase()===reference))return {status:409 as const};
     const data={returnId,returnVersion,stockVersion,priorId,destination,condition,movedOn,reference,...(inspection===true?{inspection:true,physicalTag}:{}),...(cohortDigest?{cohortDigest}:{})};
     const [existing]=await tx.select().from(items).where(and(...scope(tenantId,lane),or(eq(items.itemType,kind),eq(items.itemType,storageKind)),sql`${items.data}->>'reference'=${reference}`)).limit(1);
     if(existing)return existing.itemType===storageKind&&Boolean(existing.data.inspection)===Boolean(inspection)&&existing.createdByUserId===actorId&&s.history.some(r=>r.id===existing.id)&&Object.entries(data).every(([k,v])=>existing.data[k]===v)?{status:200 as const,payload:view(s,actorId)}:{status:409 as const};
     const current=s.history.at(-1);
     if(!storageEnabled()||s.prior||s.history.length>=20||(current?.id??null)!==priorId||
       (inspection===true?(!current||current.data.destination!==destination||current.data.condition===condition||physicalTag!==s.stock.data.sku):current?.data.destination===destination)||
       !maySealQuarantineHandoff(s.source.createdByUserId,actorId,current?.data.movedOn??s.source.data.returnDate,movedOn,new Date().toISOString().slice(0,10)))return {status:409 as const};
     if(inspection===true){
       const matches=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,module),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${String(physicalTag).trim().toUpperCase()}`)).limit(2);
       if(matches.length!==1||matches[0].id!==s.stock.id)return {status:409 as const};
     }
     const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:storageKind,status:'recorded',title:inspection?'Witnessed quarantined return condition inspection':'Witnessed quarantined return placement',data:{...data,sequence:s.history.length+1,previousBin:current?.data.destination??null,stockId:s.stock.id,checkoutId:s.source.data.checkoutId}}).returning();
     await tx.insert(activityFeed).values({tenantId,userId:actorId,action:inspection?'consignment_return_condition_inspected':'consignment_return_storage_recorded',entityType:storageKind,entityId:record.id,metadata:{moduleSlug:module,returnId,sequence:s.history.length+1}});
     return {status:201 as const,payload:view({...s,history:[...s.history,record]},actorId)};
}

export function registerConsignmentReturnQuarantine(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(module)];
 registerQuarantineHandoffBatch(app,isManager,lock);
 registerQuarantinePlacementBatch(app,isManager,lock);
 app.get(path,{preHandler:guards},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'Quarantine handoff requires a manager.'});
   const {tenantId,actorId,returnId}=actor(request);
   const s=id(returnId)?await db.transaction(tx=>load(tx,tenantId,returnId),{isolationLevel:'repeatable read',accessMode:'read only'}):null;
   return s?view(s,actorId):reply.code(404).send({error:'Exact original quarantined return not found.'});
 });
 app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1200},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'Quarantine handoff requires a manager.'});
   const {tenantId,actorId,returnId}=actor(request),raw=request.body;
   if(!id(returnId)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['returnVersion','stockVersion','handoffOn','reference','reviewed','storageId','physicalTag','consignorReference'].includes(k)))
     return reply.code(400).send({error:'Confirm an exact original quarantined item, verified handoff date and evidence UUID.'});
   const {returnVersion,stockVersion,handoffOn,reference,reviewed,storageId,physicalTag,consignorReference}=raw as Record<string,unknown>;
   if(storageId!==undefined&&!id(storageId))return reply.code(400).send({error:'Match the current recorded quarantine location.'});
   if(!integer(returnVersion,1,2147483647)||!integer(stockVersion,1,2147483647)||!day(handoffOn)||!id(reference)||reviewed!==true||((physicalTag!==undefined||consignorReference!==undefined)&&(!safeRef(physicalTag)||physicalTag.length>48||!safeRef(consignorReference))))
     return reply.code(400).send({error:'Confirm an exact original quarantined item, verified handoff date and evidence UUID.'});
   const result=await db.transaction(async tx=>{
     await lock(tx,tenantId);
     const s=await load(tx,tenantId,returnId);
     if(!s)return {status:404 as const};
     return recordHandoff(tx,tenantId,actorId,s,{returnId,returnVersion,stockVersion,handoffOn,reference,...(typeof storageId==='string'?{storageId}:{}),...(typeof physicalTag==='string'&&typeof consignorReference==='string'?{physicalTag,consignorReference}:{})});
   });
   if(!('payload' in result))return reply.code(result.status).send({error:result.status===404?'Exact original quarantined return not found.':
     'The evidence was used, original return changed, or a different manager must verify the completed physical handoff.'});
   return reply.code(result.status).send(result.payload);
 });
 for(const inspection of [false,true])app.post(path+(inspection?'/storage-condition':'/storage'),{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1500},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'Quarantine custody requires a manager.'});
   const {tenantId,actorId,returnId}=actor(request),raw=request.body;
   const keys=['returnVersion','stockVersion','priorId','destination','condition','movedOn','reference','reviewed',...(inspection?['physicalTag']:[])];
   if(!id(returnId)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return reply.code(400).send({error:'Review exact physical quarantine placement.'});
   const {returnVersion,stockVersion,priorId,destination,condition,movedOn,reference,reviewed,physicalTag}=raw as Record<string,unknown>;
   if(!integer(returnVersion,1,2147483647)||!integer(stockVersion,1,2147483647)||(priorId!==null&&!id(priorId))||!bin(destination)||!conditions.some(c=>c===condition)||!day(movedOn)||!id(reference)||reviewed!==true||inspection&&(!id(priorId)||!safeRef(physicalTag)||physicalTag.length>48))return reply.code(400).send({error:'Review exact physical quarantine placement.'});
   const result=await db.transaction(async tx=>{
     await lock(tx,tenantId);const s=await load(tx,tenantId,returnId);if(!s)return {status:404 as const};
     return recordPlacement(tx,tenantId,actorId,s,{returnId,returnVersion,stockVersion,priorId,destination,condition:String(condition),movedOn,reference,...(inspection?{inspection:true,physicalTag:String(physicalTag)}:{})});
   });
   return 'payload' in result?reply.code(result.status).send(result.payload):reply.code(result.status).send({error:'The exact return, location or custody evidence changed, or placement is unavailable. No stock or payable changed.'});
 });
}

/** A completed same-consignor handback is recorded atomically using the native return witness. */
function registerQuarantineHandoffBatch(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const path='/v1/modules/consignment/industry-operations/return-quarantine-batch',guards=[requireTenantMember,requireTenantModuleAccess(module),requireTenantModuleWriteAccess];
 const context=(request:unknown)=>{const r=request as {tenantContext:{tenantId:string};user:{id:string}};return {tenantId:r.tenantContext.tenantId,actorId:r.user.id};};
 const exact=(raw:unknown,keys:string[])=>raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).length===keys.length&&keys.every(k=>Object.hasOwn(raw,k))?raw as Record<string,unknown>:null;
 app.post(path+'/ready',{preHandler:guards,bodyLimit:6000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const body=exact(request.body,['consignorId','returnIds']);if(!body||!id(body.consignorId)||!Array.isArray(body.returnIds)||body.returnIds.length<1||body.returnIds.length>100||!body.returnIds.every(id)||new Set(body.returnIds).size!==body.returnIds.length)return reply.code(400).send({error:'Choose a bounded set of original returned tags.'});
  const {tenantId,actorId}=context(request);const readyIds=await db.transaction(async tx=>{const ready=[];for(const returnId of body.returnIds as string[]){const s=await load(tx,tenantId,returnId),storage=s?.history.at(-1);if(s&&s.stock.data.consignorId===body.consignorId&&!s.prior&&s.source.createdByUserId!==actorId&&storage?.data.condition==='ready_for_consignor')ready.push(returnId);}return ready;},{isolationLevel:'repeatable read',accessMode:'read only'});
  return {consignorId:body.consignorId,readyIds};
 });
 app.post(path+'/review',{preHandler:guards,bodyLimit:2500},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const body=exact(request.body,['consignorId','returnIds']);if(!body||!id(body.consignorId)||!Array.isArray(body.returnIds)||body.returnIds.length<2||body.returnIds.length>8||!body.returnIds.every(id)||new Set(body.returnIds).size!==body.returnIds.length)return reply.code(400).send({error:'Review two to eight exact returned tags for one original consignor.'});
  const {tenantId,actorId}=context(request);const result=await db.transaction(async tx=>{const lines=[];for(const returnId of body.returnIds as string[]){const s=await load(tx,tenantId,returnId),storage=s?.history.at(-1);
   if(!s||s.stock.data.consignorId!==body.consignorId||s.prior||s.source.createdByUserId===actorId||!storage||storage.data.condition!=='ready_for_consignor')return null;
   lines.push({returnId,returnVersion:s.source.version,stockVersion:s.stock.version,storageId:storage.id,sku:s.source.data.sku,bin:storage.data.destination,movedOn:storage.data.movedOn});}return lines;},{isolationLevel:'repeatable read',accessMode:'read only'});
  return result?{consignorId:body.consignorId,lines:result,writeEnabled:storageEnabled()}:reply.code(409).send({error:'The exact returned items are not all verified ready for the same original consignor and independent manager.'});
 });
 app.post(path,{preHandler:guards,bodyLimit:6000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const body=exact(request.body,['consignorId','handoffOn','selection','reviewed']);if(!body||!id(body.consignorId)||!day(body.handoffOn)||body.reviewed!==true||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return reply.code(400).send({error:'Review two to eight exact witnessed consignor handbacks.'});
  const commands:Handoff[]=[];for(const raw of body.selection){const line=exact(raw,['returnId','returnVersion','stockVersion','storageId','reference']);if(!line||!id(line.returnId)||!id(line.storageId)||!id(line.reference)||!integer(line.returnVersion,1,2147483647)||!integer(line.stockVersion,1,2147483647))return reply.code(400).send({error:'Use each original return, current storage receipt and distinct evidence UUID.'});commands.push({returnId:line.returnId,returnVersion:line.returnVersion,stockVersion:line.stockVersion,storageId:line.storageId,reference:line.reference,handoffOn:body.handoffOn});}
  if(new Set(commands.map(c=>c.returnId)).size!==commands.length||new Set(commands.map(c=>c.reference)).size!==commands.length)return reply.code(400).send({error:'Choose distinct tags and evidence references.'});
  const {tenantId,actorId}=context(request),digest=createHash('sha256').update(JSON.stringify({tenantId,actorId,consignorId:body.consignorId,commands})).digest('hex');
  try{const result=await db.transaction(async tx=>{await lock(tx,tenantId);const records=[];let created=false;for(const command of commands){const s=await load(tx,tenantId,command.returnId);if(!s||s.stock.data.consignorId!==body.consignorId)throw Error('EXACT_BATCH');const r=await recordHandoff(tx,tenantId,actorId,s,command,digest);if(!('payload' in r)||!r.payload)throw Error('EXACT_BATCH');created||=r.status===201;records.push({status:r.status,returnId:command.returnId,returnVersion:command.returnVersion,stockVersion:command.stockVersion,storageId:command.storageId,handoff:r.payload.handoff});}
   if((created&&!storageEnabled())||records.some(r=>r.status===201)!==records.every(r=>r.status===201))throw Error('EXACT_BATCH');return {created,records};});return reply.code(result.created?201:200).send({consignorId:body.consignorId,records:result.records});}
  catch{return reply.code(409).send({error:'One or more original return, custody, manager or handback references changed. No new batch handback was recorded.'});}
 });
}

/** Physical placements reuse the exact individual custody primitive, with all-or-none review. */
function registerQuarantinePlacementBatch(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const path='/v1/modules/consignment/industry-operations/return-quarantine-placement-batch',guards=[requireTenantMember,requireTenantModuleAccess(module),requireTenantModuleWriteAccess];
 const context=(request:unknown)=>{const r=request as {tenantContext:{tenantId:string};user:{id:string}};return {tenantId:r.tenantContext.tenantId,actorId:r.user.id};};
 const exact=(raw:unknown,keys:string[])=>raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).length===keys.length&&keys.every(k=>Object.hasOwn(raw,k))?raw as Record<string,unknown>:null;
 const allowed=()=>storageEnabled()&&process.env.OPERATOROS_CONSIGNMENT_QUARANTINE_PLACEMENT_BATCH==='1';
 for(const inspection of [false,true]){const operation=inspection?path.replace('placement-batch','inspection-batch'):path;
 app.post(operation+'/review',{preHandler:guards,bodyLimit:2500},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const body=exact(request.body,['returnIds']);if(!body||!Array.isArray(body.returnIds)||body.returnIds.length<2||body.returnIds.length>8||!body.returnIds.every(id)||new Set(body.returnIds).size!==body.returnIds.length)return reply.code(400).send({error:'Scan two to eight unique original returned tags.'});
  const {tenantId,actorId}=context(request),lines=await db.transaction(async tx=>{const result=[];for(const returnId of body.returnIds as string[]){const s=await load(tx,tenantId,returnId),previous=s?.history.at(-1);if(!s||s.prior||s.history.length>=20||s.source.createdByUserId===actorId||inspection&&(!previous||!bin(previous.data.destination)))return null;result.push({returnId,returnVersion:s.source.version,stockVersion:s.stock.version,sku:s.source.data.sku,priorId:previous?.id??null,priorBin:previous?.data.destination??null,priorCondition:previous?.data.condition??null,earliestOn:previous?.data.movedOn??s.source.data.returnDate});}if(inspection&&new Set(result.map(l=>l.priorBin)).size!==1)return null;return result;},{isolationLevel:'repeatable read',accessMode:'read only'});
  return lines?{lines,writeEnabled:allowed()}:reply.code(409).send({error:'Original custody changed, is complete, or needs a different reviewing manager.'});
 });
 app.post(operation,{preHandler:guards,bodyLimit:5500},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const body=exact(request.body,['destination','movedOn','selection','reviewed']);if(!body||!bin(body.destination)||!day(body.movedOn)||body.reviewed!==true||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return reply.code(400).send({error:'Confirm exact reviewed physical placements.'});
  const commands:Placement[]=[];for(const raw of body.selection){const row=exact(raw,['returnId','returnVersion','stockVersion','priorId','condition','reference',...(inspection?['physicalTag']:[])]);if(!row||!id(row.returnId)||!integer(row.returnVersion,1,2147483647)||!integer(row.stockVersion,1,2147483647)||(row.priorId!==null&&!id(row.priorId))||!conditions.some(c=>c===row.condition)||!id(row.reference)||inspection&&(!id(row.priorId)||!safeRef(row.physicalTag)||row.physicalTag.length>48))return reply.code(400).send({error:'Choose each actual condition and distinct physical evidence UUID.'});commands.push({returnId:row.returnId,returnVersion:row.returnVersion,stockVersion:row.stockVersion,priorId:row.priorId,destination:body.destination,condition:String(row.condition),movedOn:body.movedOn,reference:row.reference,...(inspection?{inspection:true,physicalTag:String(row.physicalTag)}:{})});}
  if(new Set(commands.map(c=>c.returnId)).size!==commands.length||new Set(commands.map(c=>c.reference)).size!==commands.length||inspection&&new Set(commands.map(c=>String(c.physicalTag).trim().toUpperCase())).size!==commands.length)return reply.code(400).send({error:'Choose distinct original tags and references.'});
  const {tenantId,actorId}=context(request),digest=createHash('sha256').update(JSON.stringify({tenantId,actorId,commands})).digest('hex');
  try{const result=await db.transaction(async tx=>{await lock(tx,tenantId);const records=[];for(const command of commands){const s=await load(tx,tenantId,command.returnId);if(!s)throw Error('EXACT_PLACEMENT');const r=await recordPlacement(tx,tenantId,actorId,s,command,digest);if(!('payload' in r)||!r.payload)throw Error('EXACT_PLACEMENT');const proof=r.payload.storage?.history.find(h=>h.reference===command.reference);if(!proof)throw Error('EXACT_PLACEMENT');records.push({returnId:command.returnId,returnVersion:command.returnVersion,stockVersion:command.stockVersion,status:r.status,placement:proof});}const fresh=records.every(r=>r.status===201);if((fresh&&!allowed())||(!fresh&&records.some(r=>r.status===201)))throw Error('EXACT_PLACEMENT');return {fresh,records};});return reply.code(result.fresh?201:200).send({records:result.records});}
  catch{return reply.code(409).send({error:'One or more original returns, physical conditions or references changed. No new batch placement was recorded.'});}
 }); }
}
