import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {consignmentContract,readConsignmentCheckoutLines,validateRecordedConsignmentTender} from '../lib/industry/consignment.js';
import {consignmentCheckoutRecoveryReceipt} from '../lib/industry/consignment-checkout.js';

const moduleSlug='consignment',receiptType='industry_v1:recorded_cart';
type Data=typeof items.$inferSelect.data;

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const safeText=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const lane=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,moduleSlug),eq(items.itemType,receiptType),isNull(items.deletedAt));
/** Original immutable native sale evidence only; never infer current inventory,
 * payment status, balance, or return eligibility from a receipt copy. */
async function exactPrintableReceipt(tx:Tx,t:string,mode:'receipt_id'|'external_reference'|'sold_tag',reference:string){
 let originalTag:{id:string;sku:string}|null=null;
 if(mode==='sold_tag'){
  const matches=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=upper(${reference})`)).limit(2);
  const item=matches[0];if(matches.length!==1||!item||item.itemType!=='industry_v1:stock_item'||!['sold','sale_returned'].includes(item.status)||!uuid(item.data.checkoutReceiptId)||!safeText(item.data.sku,48)||item.data.sku.trim().toUpperCase()!==reference.toUpperCase())return null;
  originalTag={id:item.id,sku:item.data.sku};reference=item.data.checkoutReceiptId;mode='receipt_id';
 }
 const rows=await tx.select().from(items).where(and(lane(t),mode==='receipt_id'?eq(items.id,reference):sql`lower(${items.data}->>'tenderReference')=lower(${reference})`)).limit(2);
 const row=rows[0];if(rows.length!==1||!row||row.status!=='recorded'||row.version!==1||!uuid(row.id)||!safeText(row.data.tenderReference,90))return null;
 const duplicates=await tx.select({id:items.id}).from(items).where(and(lane(t),sql`lower(${items.data}->>'tenderReference')=lower(${row.data.tenderReference})`)).limit(2);if(duplicates.length!==1||duplicates[0].id!==row.id)return null;
 try{
  const d=row.data,request=consignmentContract.recorded_cart.parse({tenderReference:d.tenderReference,tenderMethod:d.tenderMethod,recordedOn:d.recordedOn,itemRefs:d.itemRefs,externalTaxCents:d.externalTaxCents,recordedTenderCents:d.recordedTenderCents,...(typeof d.pricingReview==='string'?{pricingReview:d.pricingReview}:{}),...(typeof d.drawerShiftId==='string'?{drawerShiftId:d.drawerShiftId}:{})});
  if(!Object.entries(request).every(([k,v])=>d[k]===v)||typeof d.receiptLines!=='string'||d.receiptLines.length>6000)return null;
  const refs=readConsignmentCheckoutLines(request.itemRefs),priced=consignmentCheckoutPricing(refs,request.pricingReview);validateRecordedConsignmentTender(request,priced.proceedsCents);
  const original=JSON.parse(d.receiptLines);if(!Array.isArray(original)||original.length!==refs.length||d.itemCount!==refs.length||d.proceedsCents!==priced.proceedsCents||new Set(original.map(x=>x?.id)).size!==refs.length)return null;
  const lines=[];
  for(const l of original){const basis=priced.netLines.find(x=>x.id===l?.id);if(!basis||!safeText(l.title,180)||!safeText(l.sku,48)||l.proceedsCents!==basis.proceedsCents||priced.review&&(l.askingCents!==basis.askingCents||l.discountCents!==basis.discountCents||!Number.isInteger(l.consignorShareBps)||l.consignorShareBps<0||l.consignorShareBps>10000))return null;
   lines.push({id:l.id,title:l.title,sku:l.sku,proceedsCents:l.proceedsCents,...(priced.review?{askingCents:l.askingCents,discountCents:l.discountCents}:{})});}
  if(originalTag&&lines.filter(l=>l.id===originalTag!.id&&l.sku===originalTag!.sku).length!==1)return null;
  const receipts=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,receiptType),eq(activityFeed.entityId,row.id),eq(activityFeed.action,'consignment_checkout_recorded'))).limit(2);
  if(receipts.length!==1||receipts[0].userId!==row.createdByUserId||receipts[0].metadata?.itemCount!==refs.length||receipts[0].metadata?.recordedTenderCents!==d.recordedTenderCents||(receipts[0].metadata?.drawerShiftId??null)!==(d.drawerShiftId??null)||priced.review&&(receipts[0].metadata?.pricingManagerId!==row.createdByUserId||receipts[0].metadata?.taxRateBps!==priced.review.taxRateBps||receipts[0].metadata?.discountCents!==priced.discountCents))return null;
  const sold=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,'industry_v1:stock_item'),eq(activityFeed.action,'consignment_industry_updated'),inArray(activityFeed.entityId,refs.map(x=>x.id)),sql`${activityFeed.metadata}->>'checkoutReceiptId'=${row.id}`)).limit(refs.length+1);
  if(sold.length!==refs.length||!refs.every(ref=>sold.filter(s=>s.entityId===ref.id&&s.userId===row.createdByUserId&&s.metadata?.from==='held'&&s.metadata?.status==='sold'&&s.metadata?.version===ref.version+1).length===1))return null;
  const data={tenderReference:request.tenderReference,tenderMethod:request.tenderMethod,recordedOn:request.recordedOn,itemRefs:request.itemRefs,externalTaxCents:request.externalTaxCents,recordedTenderCents:request.recordedTenderCents,...(priced.canonicalReview?{pricingReview:priced.canonicalReview}:{}),proceedsCents:priced.proceedsCents,itemCount:refs.length,receiptLines:JSON.stringify(lines)};
  const receipt={id:row.id,tenantId:t,kind:'recorded_cart',status:'recorded',version:1,data};
  return {receipt,snapshotDigest:createHash('sha256').update(JSON.stringify(receipt)).digest('hex')};
 }catch{return null;}
}
function registerExactReceiptLookup(app:FastifyInstance){
 app.post('/v1/modules/consignment/industry-operations/checkout-receipt-lookup',{preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:1024},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');const b=request.body as Record<string,unknown>;
  if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).sort().join(',')!=='mode,reference'||(b.mode!=='receipt_id'&&b.mode!=='external_reference'&&b.mode!=='sold_tag')||!safeText(b.reference,90)||b.reference!==b.reference.trim()||b.mode==='receipt_id'&&!uuid(b.reference)||b.mode==='sold_tag'&&b.reference.length>48)return reply.code(400).send({error:'Enter one exact external reference, original receipt ID or sold item tag.'});
  const {tenantContext}=request as unknown as {tenantContext:{tenantId:string}},mode=b.mode,reference=b.reference;
  const result=await db.transaction(tx=>exactPrintableReceipt(tx,tenantContext.tenantId,mode,reference),{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(404).send({error:'No unique verified original checkout receipt. Review the original records; never take a second tender.'});
 });
}
export function registerConsignmentCheckoutRecovery(app:FastifyInstance){
  registerExactReceiptLookup(app);
  app.post('/v1/modules/consignment/industry-operations/checkout-recovery',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    let data:Data;
    try{
      data=consignmentContract.recorded_cart.parse(request.body);
      validateRecordedConsignmentTender(data,consignmentCheckoutPricing(readConsignmentCheckoutLines(data.itemRefs),data.pricingReview).proceedsCents);
    }catch{return reply.code(400).send({error:'Original checkout details did not validate. Verify the external tender independently.'});}
    const {tenantContext,user}=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    // POST carries the transient reference privately in the body; this action only reads.
    const rows=await db.select({id:items.id,status:items.status,createdByUserId:items.createdByUserId,data:items.data}).from(items)
      .where(and(eq(items.tenantId,tenantContext.tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt),
        eq(items.itemType,receiptType),sql`lower(${items.data}->>'tenderReference')=lower(${data.tenderReference})`)).limit(2);
    const receipt=consignmentCheckoutRecoveryReceipt(rows,user.id,data);
    return receipt??reply.code(404).send({error:'The exact original receipt could not be confirmed. Do not take another tender.'});
  });
}
