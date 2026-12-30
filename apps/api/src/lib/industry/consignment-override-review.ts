import {createHash} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseConsignmentSplitException} from './consignment-split-exception.js';
import {readConsignmentCheckoutLines} from './consignment.js';
import {readStockSourceProof} from './consignment-stock-source-proof.js';
import {consignmentCheckoutPricing} from '@operatoros/sdk/consignment-checkout-pricing';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
const slug='consignment',lane='consignment-override-review-private',kind='override_review_v1',path='/v1/modules/consignment/industry-operations/override-review/:sourceId';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_OVERRIDE_REVIEW==='1';
const scope=(tenant:string,module:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Evidence={kind:'split_exception';reference:string;tag:string;baseShareBps:number;exceptionShareBps:number;askingCents:number;reason:string}|{kind:'checkout_pricing';reference:string;itemCount:number;listedCents:number;discountCents:number;proceedsCents:number;taxCents:number;taxRateBps:number;reason:string};
type Actor={tenantId:string;actorId:string;role:'owner_admin'|'delegated_manager';sourceId:string};
async function sourceEvidence(tx:Tx,tenantId:string,source:Item):Promise<Evidence|null>{
 const d=source.data,native=scope(tenantId,slug);
 if(source.version!==1||source.status!=='recorded')return null;
 if(source.itemType==='industry_v1:intake_split_exception'){
  try{
   const parsed=parseConsignmentSplitException({consignorId:d.consignorId,agreementId:d.agreementId,agreementVersion:d.agreementVersion,baseShareBps:d.baseShareBps,exceptionShareBps:d.exceptionShareBps,sku:d.sku,itemTitle:d.itemTitle,askingCents:d.askingCents,reference:d.reference,reason:d.reason,verified:true});
   if(!id(d.stockId)||!Object.entries(parsed).every(([k,v])=>d[k]===v))return null;
   const [agreement]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:consignor_agreement'),eq(items.id,parsed.agreementId),eq(items.status,'recorded'))).limit(1);
   const [stock]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),eq(items.id,d.stockId))).limit(1);
   if(!agreement||agreement.version!==parsed.agreementVersion||agreement.data.consignorId!==parsed.consignorId||agreement.data.consignorShareBps!==parsed.baseShareBps||agreement.data.effectiveOn!==d.agreementEffectiveOn||
     !stock||stock.createdByUserId!==source.createdByUserId||stock.data.intakeSplitExceptionId!==source.id||stock.data.agreementId!==agreement.id||stock.data.sku!==parsed.sku||stock.data.consignorId!==parsed.consignorId||stock.data.consignorShareBps!==parsed.exceptionShareBps)return null;
   return {kind:'split_exception',reference:parsed.reference,tag:parsed.sku,baseShareBps:parsed.baseShareBps,exceptionShareBps:parsed.exceptionShareBps,askingCents:parsed.askingCents,reason:parsed.reason};
  }catch{return null;}
 }
 if(source.itemType==='industry_v1:recorded_cart'&&typeof d.pricingReview==='string'){
  try{
   const refs=readConsignmentCheckoutLines(d.itemRefs),pricing=consignmentCheckoutPricing(refs,d.pricingReview);
   if(!pricing.review||pricing.canonicalReview!==d.pricingReview||pricing.taxCents===undefined||typeof d.tenderReference!=='string'||d.proceedsCents!==pricing.proceedsCents||d.externalTaxCents!==pricing.taxCents||d.recordedTenderCents!==pricing.proceedsCents+pricing.taxCents)return null;
   const stock=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),inArray(items.id,refs.map(r=>r.id))));
   if(stock.length!==refs.length||stock.some(r=>r.data.checkoutReceiptId!==source.id))return null;
   const proof=await readStockSourceProof(tx,tenantId,stock);
   if(stock.some(r=>!['native_sale','native_return'].includes(proof.get(r.id)?.state??'')))return null;
   return {kind:'checkout_pricing',reference:d.tenderReference,itemCount:refs.length,listedCents:pricing.listedCents,discountCents:pricing.discountCents,proceedsCents:pricing.proceedsCents,taxCents:pricing.taxCents,taxRateBps:pricing.review.taxRateBps,reason:pricing.review.reason};
  }catch{return null;}
 }
 return null;
}
async function load(tx:Tx,a:Actor){
 const [source]=await tx.select().from(items).where(and(...scope(a.tenantId,slug),eq(items.id,a.sourceId),inArray(items.itemType,['industry_v1:intake_split_exception','industry_v1:recorded_cart']))).limit(1);
 if(!source)return null;
 const evidence=await sourceEvidence(tx,a.tenantId,source);if(!evidence)return null;
 const action=evidence.kind==='split_exception'?'consignment_one_item_split_exception':'consignment_checkout_recorded';
 const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,source.id),eq(activityFeed.action,action),eq(activityFeed.userId,source.createdByUserId))).limit(2);
 if(audit.length!==1||evidence.kind==='checkout_pricing'&&audit[0].metadata?.pricingManagerId!==source.createdByUserId)return null;
 const digest=hash([a.tenantId,source.id,source.version,source.createdByUserId,source.data,audit[0].id,evidence]);
 const records=await tx.select().from(items).where(and(...scope(a.tenantId,lane),eq(items.itemType,kind),sql`${items.data}->>'sourceId'=${source.id}`)).limit(2);
 if(records.length>1)return null;const prior=records[0];
 if(prior){
  const d=prior.data;
  if(prior.status!=='recorded'||prior.version!==1||prior.createdByUserId===source.createdByUserId||d.sourceDigest!==digest||d.sourceVersion!==source.version||!['verified','needs_followup'].includes(String(d.outcome))||
    !['owner_admin','delegated_manager'].includes(String(d.reviewerRole))||typeof d.reference!=='string'||! /^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(d.reference)||typeof d.reason!=='string'||d.reason.length<10||d.reason.length>180||
    typeof d.reviewedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d.reviewedOn))return null;
  const reviewAudit=await tx.select({id:activityFeed.id,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,prior.id),eq(activityFeed.action,'consignment_override_independently_reviewed'),eq(activityFeed.userId,prior.createdByUserId))).limit(2);
  if(reviewAudit.length!==1||reviewAudit[0].metadata?.sourceId!==source.id||reviewAudit[0].metadata?.outcome!==d.outcome)return null;
 }
 return {source,evidence,digest,prior};
}
function view(a:Actor,s:NonNullable<Awaited<ReturnType<typeof load>>>,prior=s.prior){
 return {sourceId:s.source.id,sourceVersion:s.source.version,sourceDigest:s.digest,evidence:s.evidence,role:a.role,sourceRecordedByMe:s.source.createdByUserId===a.actorId,
  canReview:enabled()&&!prior&&s.source.createdByUserId!==a.actorId,review:prior?{id:prior.id,outcome:prior.data.outcome,reference:prior.data.reference,reason:prior.data.reason,reviewedOn:prior.data.reviewedOn,reviewerRole:prior.data.reviewerRole,recordedByMe:prior.createdByUserId===a.actorId}:null};
}
function actor(request:unknown):Actor|null{
 const r=request as {tenantContext:{tenantId:string;membershipRole?:string;viaPlatformRole?:boolean};user:{id:string};params:{sourceId:string}};
 if(r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))return null;
 return {tenantId:r.tenantContext.tenantId,actorId:r.user.id,sourceId:r.params.sourceId,role:['owner','admin'].includes(r.tenantContext.membershipRole??'')?'owner_admin':'delegated_manager'};
}
export function registerConsignmentOverrideReview(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug)];
 app.get(path,{preHandler:guards},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Independent override review requires existing manager access.'});
  const a=actor(request);if(!a)return reply.code(403).send({error:'The review requires an existing tenant role.'});
  const s=id(a.sourceId)?await db.transaction(tx=>load(tx,a),{isolationLevel:'repeatable read',accessMode:'read only'}):null;
  return s?view(a,s):reply.code(404).send({error:'Exact original override evidence unavailable.'});
 });
 app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1500},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Independent override review requires existing manager access.'});
  const a=actor(request);if(!a)return reply.code(403).send({error:'The review requires an existing tenant role.'});
  const raw=request.body,keys=['sourceVersion','sourceDigest','outcome','reference','reason','reviewed'];
  if(!id(a.sourceId)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return reply.code(400).send({error:'Use exact original evidence and reviewed outcome.'});
  const {sourceVersion,sourceDigest,outcome,reference,reason,reviewed}=raw as Record<string,unknown>;
  if(!version(sourceVersion)||typeof sourceDigest!=='string'||! /^[a-f0-9]{64}$/.test(sourceDigest)||!['verified','needs_followup'].includes(String(outcome))||
    typeof reference!=='string'||! /^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||typeof reason!=='string'||reason.trim()!==reason||reason.length<10||reason.length>180||/[\x00-\x1f\x7f]/.test(reason)||reviewed!==true)return reply.code(400).send({error:'Use a reviewed outcome, original digest and bounded evidence reference.'});
  const data={sourceId:a.sourceId,sourceVersion,sourceDigest,outcome:String(outcome),reference,reason};
  const result=await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const s=await load(tx,a);if(!s)return {status:404 as const};
    if(s.source.version!==sourceVersion||s.digest!==sourceDigest||s.source.createdByUserId===a.actorId||reference===s.evidence.reference.toUpperCase())return {status:409 as const};
    if(s.prior)return s.prior.createdByUserId===a.actorId&&Object.entries(data).every(([k,v])=>s.prior.data[k]===v)?{status:200 as const,body:view(a,s)}:{status:409 as const};
    if(!enabled())return {status:409 as const};
    const reused=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,lane),eq(items.itemType,kind),sql`${items.data}->>'reference'=${reference}`)).limit(1);
    if(reused.length)return {status:409 as const};
    const [record]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.actorId,moduleSlug:lane,itemType:kind,status:'recorded',title:'Independent recorded override review',data:{...data,reviewerRole:a.role,reviewedOn:new Date().toISOString().slice(0,10)}}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.actorId,action:'consignment_override_independently_reviewed',entityType:kind,entityId:record.id,metadata:{moduleSlug:slug,sourceId:a.sourceId,outcome}});
    return {status:201 as const,body:view(a,s,record)};
  });
  return 'body' in result?reply.code(result.status).send(result.body):reply.code(result.status).send({error:'Exact override changed, review is unavailable, or an independent reviewer is required. No operational or financial action was taken.'});
 });
}
