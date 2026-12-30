import {posSourceIsSuperseded} from './consignment-pos-source-replacement.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {decodeConsignmentPosEvidence,CONSIGNMENT_MAPPED_POS_MAPPING} from '@operatoros/sdk/consignment-pos-evidence';
import {originalUntaxedReturnLine} from './consignment-checkout-line-return.js';
import {matchesExistingPosReceipt,parseConsignmentPosAssociation,recordConsignmentPosAssociation} from './consignment-pos-association.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='consignment',sourceType='industry_v1:pos_evidence_review',stockType='industry_v1:stock_item',returnType='industry_v1:checkout_line_return',checkoutType='industry_v1:recorded_cart',positiveLink='industry_v1:pos_sale_association',negativeLink='industry_v1:pos_refund_association',snapshotType='industry_v1:pos_reconciliation_receipt';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,sha=/^[a-f0-9]{64}$/;
const id=(x:unknown):x is string=>typeof x==='string'&&uuid.test(x),num=(x:unknown,a:number,b:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=a&&x<=b;
const invalid=():never=>{throw Error('CONSIGNMENT_POS_RECONCILIATION_INVALID');};
function exact(raw:unknown,keys:string[]){if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();return raw as Record<string,unknown>;}
function text(raw:unknown,min:number,max:number){if(typeof raw!=='string')return invalid();const value=raw.trim();return value.length>=min&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value:invalid();}
function date(raw:unknown){if(typeof raw!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(raw))return invalid();const d=new Date(raw+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===raw?raw:invalid();}
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
export const consignmentPosReconciliationEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_POS_RECONCILIATION==='1';
export function parsePosRefundAssociation(raw:unknown):Data{
 const d=exact(raw,['sourceId','sourceSha256','rowNumber','returnId','expectedReturnVersion','sourceSku','sourceRefundOn','refundReference','originalReference','reason','reviewed']);
 if(!id(d.sourceId)||!id(d.returnId)||!num(d.rowNumber,2,1001)||!num(d.expectedReturnVersion,1,2147483647)||typeof d.sourceSha256!=='string'||!sha.test(d.sourceSha256)||d.reviewed!==true)return invalid();
 return {sourceId:d.sourceId,sourceSha256:d.sourceSha256,rowNumber:d.rowNumber,returnId:d.returnId,expectedReturnVersion:d.expectedReturnVersion,sourceSku:text(d.sourceSku,1,48),sourceRefundOn:date(d.sourceRefundOn),refundReference:text(d.refundReference,1,90),originalReference:text(d.originalReference,1,90),reason:text(d.reason,8,180)};
}
function nativeRefundMatches(ret:Data,receipt:Data,item:Data,command:Data,basis:number){
 const original=originalUntaxedReturnLine(receipt,ret);
 return basis<0&&!!original&&original.cents===-basis&&ret.refundedItemCents===-basis&&ret.sku===item.sku&&String(ret.sku).toLowerCase()===String(command.sourceSku).toLowerCase()&&ret.returnDate===command.sourceRefundOn&&ret.refundReference===command.refundReference&&ret.originalReference===command.originalReference&&
   item.returnReceiptId===command.returnId&&item.checkoutReceiptId===ret.checkoutId&&item.refundedItemCents===-basis&&item.returnDate===ret.returnDate&&item.saleCents===-basis&&item.refundReceiptReference===ret.refundReference&&item.saleReceiptReference===ret.originalReference&&
   typeof ret.consignorShareReversalCents==='number'&&typeof ret.shopShareReversalCents==='number'&&ret.consignorShareReversalCents+ret.shopShareReversalCents===-basis&&item.returnConsignorCents===ret.consignorShareReversalCents&&item.returnShopCents===ret.shopShareReversalCents;
}
/** Existing recorded untaxed full return only; no new sale, refund, ledger or stock write. */
export async function recordPosRefundAssociation(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,conflict:(s:string)=>Error,notFound:()=>Error){
 const scope=lane(tenantId),[source]=await tx.select().from(items).where(and(...scope,eq(items.itemType,sourceType),eq(items.id,String(data.sourceId)),eq(items.status,'recorded'))).limit(1);
 if(!source)throw notFound();
 let basis=0;try{const row=decodeConsignmentPosEvidence(source.data).lines.find(r=>r.line===data.rowNumber);if(row?.reason==='matched'&&source.data.sourceSha256===data.sourceSha256)basis=row.basis;}catch{/* Invalid source cannot be associated. */}
 if(basis>=0)throw conflict('Choose an exact negative matched row from the saved fingerprint.');
 const prior=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[positiveLink,negativeLink]),or(and(sql`${items.data}->>'sourceId'=${data.sourceId}`,sql`${items.data}->>'rowNumber'=${String(data.rowNumber)}`),and(eq(items.itemType,negativeLink),sql`${items.data}->>'returnId'=${data.returnId}`)))).limit(2);
 if(prior.length){if(prior.length===1&&prior[0].itemType===negativeLink&&prior[0].createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior[0].data[k]===v))return {record:prior[0],replay:true};throw conflict('This source row or native return has already been associated.');}
 if(await posSourceIsSuperseded(tx,tenantId,String(data.sourceId)))throw conflict('This original source was replaced by a corrected export.');
 if(!consignmentPosReconciliationEnabled())throw conflict('Native POS refund reconciliation is not enabled.');
 const [ret]=await tx.select().from(items).where(and(...scope,eq(items.itemType,returnType),eq(items.id,String(data.returnId)),eq(items.status,'recorded'))).limit(1);
 if(!ret||!id(ret.data.stockId)||!id(ret.data.checkoutId))throw notFound();
 const [receipt]=await tx.select().from(items).where(and(...scope,eq(items.itemType,checkoutType),eq(items.id,ret.data.checkoutId),eq(items.status,'recorded'))).limit(1);
 const [item]=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),eq(items.id,ret.data.stockId),eq(items.status,'sale_returned'))).limit(1);
 if(!receipt||!item||ret.version!==data.expectedReturnVersion||!nativeRefundMatches(ret.data,receipt.data,item.data,data,basis))throw conflict('Native return, exact original checkout, stock reversal, dates, references or cents did not match. No import association was recorded.');
 const exactTags=await tx.select({id:items.id}).from(items).where(and(...scope,inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=upper(btrim(${String(item.data.sku)}))`)).limit(2);
 if(exactTags.length!==1||exactTags[0].id!==item.id)throw conflict('The original returned physical tag is ambiguous. No import association was recorded.');
 const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:negativeLink,status:'recorded',title:'Manager-attested POS native refund association',data:{...data,stockId:item.id,checkoutId:receipt.id,basisCents:basis,managerId:actorId}}).returning();
 await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pos_refund_associated',entityType:negativeLink,entityId:record.id,metadata:{moduleSlug:slug,sourceId:source.id,rowNumber:data.rowNumber,returnId:ret.id,stockId:item.id,basisCents:basis}});return {record,replay:false};
}
/** Independently read retained classified rows plus immutable native links. Explicit unmatched/excluded rows do not enter linked totals. */
export async function readPosReconciliation(tx:Tx,tenant:string,sourceId:string){
 const scope=lane(tenant),[source]=await tx.select().from(items).where(and(...scope,eq(items.itemType,sourceType),eq(items.id,sourceId),eq(items.status,'recorded'))).limit(1);if(!source)return null;
 const decoded=decodeConsignmentPosEvidence(source.data),links=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[positiveLink,negativeLink]),sql`${items.data}->>'sourceId'=${sourceId}`)).limit(1001);
 if(links.length>1000||new Set(links.map(r=>r.data.rowNumber)).size!==links.length||new Set(links.filter(r=>r.itemType===positiveLink).map(r=>r.data.stockId)).size!==links.filter(r=>r.itemType===positiveLink).length||new Set(links.filter(r=>r.itemType===negativeLink).map(r=>r.data.returnId)).size!==links.filter(r=>r.itemType===negativeLink).length)return {state:'conflict' as const};
 const checkoutIds=links.map(l=>l.data.checkoutId).filter(id),refundLinks=links.filter(l=>l.itemType===negativeLink),returnIds=refundLinks.map(l=>l.data.returnId).filter(id),stockIds=refundLinks.map(l=>l.data.stockId).filter(id);
 const receiptRows=checkoutIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,checkoutType),inArray(items.id,checkoutIds),eq(items.status,'recorded'))):[];
 const returnRows=returnIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,returnType),inArray(items.id,returnIds),eq(items.status,'recorded'))):[];
 const stockRows=stockIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),inArray(items.id,stockIds),eq(items.status,'sale_returned'))):[];
 const receipts=new Map(receiptRows.map(r=>[r.id,r])),returns=new Map(returnRows.map(r=>[r.id,r])),stocks=new Map(stockRows.map(r=>[r.id,r]));
 const records=[];let linkedSalesCents=0,linkedRefundCents=0,linkedCount=0;
 for(const row of decoded.lines){
   const link=links.find(l=>l.data.rowNumber===row.line);
   if(!link){records.push({row:row.line,basis:row.basis,state:row.reason==='matched'?'unmatched':'excluded',linkId:null});continue;}
   if(link.status!=='recorded'||link.data.sourceSha256!==source.data.sourceSha256||link.data.basisCents!==row.basis||row.reason!=='matched'||(row.basis>0)!==(link.itemType===positiveLink)||!id(link.data.checkoutId)||!id(link.data.stockId))return {state:'conflict' as const};
   const receipt=receipts.get(link.data.checkoutId);
   if(!receipt)return {state:'conflict' as const};
   if(row.basis>0){if(!matchesExistingPosReceipt(receipt.data,link.data,row.basis))return {state:'conflict' as const};linkedSalesCents+=row.basis;}
   else{
     if(!id(link.data.returnId))return {state:'conflict' as const};
     const ret=returns.get(link.data.returnId);
     const item=stocks.get(link.data.stockId);
     if(!ret||!item||ret.version!==link.data.expectedReturnVersion||!nativeRefundMatches(ret.data,receipt.data,item.data,link.data,row.basis))return {state:'conflict' as const};linkedRefundCents-=row.basis;
   }
   linkedCount++;records.push({row:row.line,basis:row.basis,state:'linked',linkId:link.id});
 }
 if(linkedCount!==links.length)return {state:'conflict' as const};
 const totals={sourceRows:decoded.lines.length,linkedCount,linkedSalesCents,linkedRefundCents,unmatchedCount:records.filter(r=>r.state==='unmatched').length,excludedCount:records.filter(r=>r.state==='excluded').length,sourceSalesCents:decoded.summary.saleBasisCents,sourceRefundCents:decoded.summary.refundBasisCents};
 const digest=createHash('sha256').update(JSON.stringify({tenant,sourceId,sourceVersion:source.version,sourceSha256:source.data.sourceSha256,records,totals})).digest('hex');
 return {state:'ready' as const,tenantId:tenant,sourceId,sourceVersion:source.version,sourceSha256:source.data.sourceSha256,digest,totals,records};
}
export function parsePosReconciliationReceipt(raw:unknown):Data{
 const d=exact(raw,['sourceId','sourceSha256','sourceVersion','digest','reference','reviewed']);if(!id(d.sourceId)||!num(d.sourceVersion,1,2147483647)||typeof d.sourceSha256!=='string'||!sha.test(d.sourceSha256)||typeof d.digest!=='string'||!sha.test(d.digest)||d.reviewed!==true)return invalid();
 const reference=text(d.reference,3,80).toUpperCase();if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference))return invalid();return {sourceId:d.sourceId,sourceSha256:d.sourceSha256,sourceVersion:d.sourceVersion,digest:d.digest,reference};
}
export async function recordPosReconciliationReceipt(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,conflict:(s:string)=>Error,notFound:()=>Error){
 const scope=lane(tenantId),[prior]=await tx.select().from(items).where(and(...scope,eq(items.itemType,snapshotType),sql`${items.data}->>'reference'=${data.reference}`)).limit(1);
 if(prior){if(prior.createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior.data[k]===v))return {record:prior,replay:true};throw conflict('Reference already records a different reconciliation.');}
 if(await posSourceIsSuperseded(tx,tenantId,String(data.sourceId)))throw conflict('This original source was replaced by a corrected export.');
 if(!consignmentPosReconciliationEnabled())throw conflict('Native POS reconciliation is not enabled.');
 const result=await readPosReconciliation(tx,tenantId,String(data.sourceId));if(!result)throw notFound();if(result.state!=='ready'||result.digest!==data.digest||result.sourceSha256!==data.sourceSha256||result.sourceVersion!==data.sourceVersion)throw conflict('Source or native associations changed. Refresh the full reconciliation before saving.');
 const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:snapshotType,status:'recorded',title:'Reviewed POS file reconciliation snapshot',data:{...data,...result.totals,linkedRowPins:JSON.stringify(result.records.filter(r=>r.state==='linked').map(r=>[r.row,r.basis,r.linkId])),recordedOn:new Date().toISOString().slice(0,10)}}).returning();await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:snapshotType,entityId:record.id,action:'consignment_pos_reconciliation_recorded',metadata:{moduleSlug:slug,sourceId:data.sourceId,linkedCount:result.totals.linkedCount,unmatchedCount:result.totals.unmatchedCount}});return {record,replay:false};
}
export function registerPosReconciliation(app:FastifyInstance,manager:(r:unknown)=>boolean){app.get('/v1/modules/consignment/industry-operations/pos-reconciliation/:sourceId',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
 reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});const sourceId=(request.params as {sourceId:string}).sourceId;if(!id(sourceId))return reply.code(404).send({error:'Source unavailable.'});const tenant=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
 try{const result=await db.transaction(async tx=>{const view=await readPosReconciliation(tx,tenant,sourceId);return view?{...view,writeEnabled:consignmentPosReconciliationEnabled()&&!await posSourceIsSuperseded(tx,tenant,sourceId)}:null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result?result:reply.code(404).send({error:'Source unavailable.'});}catch{return reply.code(409).send({error:'Retained POS evidence is incomplete. No reconciliation is inferred.'});}
});}

/** Atomic evidence-only association of a reviewed bounded group. Every native line is checked by the existing authority. */
export function registerPosSaleBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 for(const refund of [false,true]){
 const path='/v1/modules/consignment/industry-operations/'+(refund?'pos-refund-batch':'pos-sale-batch');
 app.post(path,{preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:16000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Manager access required.'});
  const context=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};const tenantId=context.tenantContext.tenantId,actorId=context.user.id;
  let commands:Data[];
  try{
   const keys=['sourceId','sourceSha256','sourceVersion','selection','reason','reviewed'];
   const mappedKeys=['mappingSha256','normalizedRowsSha256','sourceProfile'];
   const raw=request.body as Record<string,unknown>|null;const mapped=!!raw&&mappedKeys.some(k=>Object.hasOwn(raw,k));
   const body=exact(raw,mapped?[...keys,...mappedKeys]:keys);
   if(mapped&&(typeof body.mappingSha256!=='string'||!sha.test(body.mappingSha256)||typeof body.normalizedRowsSha256!=='string'||!sha.test(body.normalizedRowsSha256)||!['item_detail','item_lines'].includes(String(body.sourceProfile))))return reply.code(400).send({error:'Reverify the original source mapping and normalized row fingerprints.'});
   if(!id(body.sourceId)||typeof body.sourceSha256!=='string'||!sha.test(body.sourceSha256)||!num(body.sourceVersion,1,2147483647)||body.reviewed!==true||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>20)return reply.code(400).send({error:'Review two to twenty exact sales from one original file.'});
   commands=body.selection.map(raw=>{const row=exact(raw,refund?['rowNumber','returnId','expectedReturnVersion','sourceSku','sourceRefundOn','refundReference','originalReference']:['rowNumber','stockId','expectedVersion','sourceSku','sourceSaleOn','externalReference']);const command={...row,sourceId:body.sourceId,sourceSha256:body.sourceSha256,reason:body.reason,reviewed:true};return refund?parsePosRefundAssociation(command):parseConsignmentPosAssociation(command);});
   if(new Set(commands.map(c=>refund?c.returnId:c.stockId)).size!==commands.length||new Set(commands.map(c=>c.rowNumber)).size!==commands.length)return reply.code(400).send({error:'Choose distinct source rows and stock items.'});
   const result=await db.transaction(async tx=>{
    await lock(tx,tenantId);
    const [source]=await tx.select().from(items).where(and(...lane(tenantId),eq(items.itemType,sourceType),eq(items.id,String(body.sourceId)),eq(items.status,'recorded'))).limit(1);
    if(!source||source.version!==body.sourceVersion||source.data.sourceSha256!==body.sourceSha256||(source.data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING)!==mapped||(mapped&&(source.data.mappingSha256!==body.mappingSha256||source.data.normalizedRowsSha256!==body.normalizedRowsSha256||source.data.sourceProfile!==body.sourceProfile)))throw Error('SOURCE_CHANGED');
    const results=[];
    for(const command of commands){const record=refund?recordPosRefundAssociation:recordConsignmentPosAssociation;const result=await record(tx,{tenantId,actorId},command,()=>Error('NATIVE_LINE_CHANGED'),()=>Error('NATIVE_LINE_CHANGED'));results.push(result);}
    if(results.some(r=>r.replay)!==results.every(r=>r.replay))throw Error('PARTIAL_REPLAY');
    if(!results.every(r=>r.replay)&&!consignmentPosReconciliationEnabled())throw Error('WRITE_DISABLED');
    return {sourceId:source.id,sourceSha256:source.data.sourceSha256,sourceVersion:source.version,...(mapped?{mappingSha256:source.data.mappingSha256,normalizedRowsSha256:source.data.normalizedRowsSha256,sourceProfile:source.data.sourceProfile}:{}),replay:results.every(r=>r.replay),links:results.map(r=>({id:r.record.id,rowNumber:r.record.data.rowNumber,stockId:r.record.data.stockId,...(refund?{returnId:r.record.data.returnId}:{}),basisCents:r.record.data.basisCents}))};
   });
   return reply.code(result.replay?200:201).send(result);
  }catch(e){const message=e instanceof Error?e.message:'';return reply.code(message==='CONSIGNMENT_POS_ASSOCIATION_INVALID'||message==='CONSIGNMENT_POS_RECONCILIATION_INVALID'?400:409).send({error:'The reviewed file, existing links or native sale evidence did not match. No new batch associations were recorded.'});}
 });
 }
}
