import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {verifyClosedCashDrop} from './consignment-native-cash-drop.js';
import {readDrawerDiscrepancy} from './consignment-drawer-review.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Source=NonNullable<ReturnType<typeof readDrawerDiscrepancy>>;
const slug='consignment',lane='consignment-drawer-recount-private',type='cash_drawer_independent_recount_v1';
const path='/v1/modules/consignment/industry-operations/drawer-recounts/:close';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=4_500_099_954_999;
const scope=(tenantId:string,moduleSlug:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
export function recountEvidence(source:Pick<Source,'cashierId'|'countedCents'|'expectedCents'>,firstReviewer:string,actorId:string,recountedCents:unknown){
 if(actorId===source.cashierId||actorId===firstReviewer||source.cashierId===firstReviewer||!amount(recountedCents))return null;
 return {recountedCents,differenceFromSealedCount:recountedCents-source.countedCents,
   differenceFromExpected:recountedCents-source.expectedCents,comparison:recountedCents===source.countedCents?'matches_sealed_count':'differs_from_sealed_count'};
}
async function load(tx:Tx,tenantId:string,closeId:string){
 const native=scope(tenantId,slug);
 const [closed]=await tx.select().from(items).where(and(...native,eq(items.id,closeId),eq(items.itemType,'industry_v1:cash_shift_close'),eq(items.status,'closed'))).limit(1);
 const source=closed&&await verifyClosedCashDrop(tx,tenantId,closed)?readDrawerDiscrepancy(closed):null;
 if(!source)return null;
 const reviews=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:cash_drawer_discrepancy_review'),
   eq(items.status,'reviewed'),sql`${items.data}->>'closeId'=${closeId}`)).limit(2);
 const review=reviews[0];
 if(reviews.length!==1||!review||review.createdByUserId===source.cashierId||review.data.reviewerId!==review.createdByUserId||
   review.data.cashierId!==source.cashierId||review.data.expectedVersion!==source.version||review.data.receiptDigest!==source.receiptDigest||
   review.data.countedCents!==source.countedCents||review.data.expectedCents!==source.expectedCents||review.data.varianceCents!==source.varianceCents)
   return null;
 const records=await tx.select().from(items).where(and(...scope(tenantId,lane),eq(items.itemType,type),
   sql`${items.data}->>'closeId'=${closeId}`)).limit(2);
 if(records.length>1)return null;
 const existing=records[0];
 if(existing){
   const d=existing.data;
   const rederived=recountEvidence(source,review.createdByUserId,existing.createdByUserId,d.recountedCents);
   if(existing.status!=='verified'||existing.version!==1||!id(existing.createdByUserId)||!id(d.reference)||!rederived||
     d.closeId!==source.id||d.closeVersion!==source.version||d.reviewId!==review.id||d.receiptDigest!==source.receiptDigest||
     d.originalVarianceCents!==source.varianceCents||
     Object.entries(rederived).some(([key,value])=>d[key]!==value))return null;
 }
 return {source,review,existing};
}
function view(s:NonNullable<Awaited<ReturnType<typeof load>>>,actorId:string,current:Row|undefined=s.existing){
 const {source,review}=s;
 return {closeId:source.id,closeVersion:source.version,reviewId:review.id,receiptDigest:source.receiptDigest,sealedCents:source.countedCents,
   expectedCents:source.expectedCents,canRecord:!current&&Boolean(recountEvidence(source,review.createdByUserId,actorId,0)),
   receipt:current?{id:current.id,reference:current.data.reference,recountedCents:current.data.recountedCents,
     comparison:current.data.comparison,differenceFromSealedCount:current.data.differenceFromSealedCount,
     differenceFromExpected:current.data.differenceFromExpected,recordedOn:current.createdAt.toISOString().slice(0,10)}:null};
}
function actor(request:unknown){
 const req=request as {tenantContext:{tenantId:string};user:{id:string};params:{close:string}};
 return {tenantId:req.tenantContext.tenantId,actorId:req.user.id,closeId:req.params.close};
}
const dispositionType='cash_drawer_operational_disposition_v1';
type Loaded=NonNullable<Awaited<ReturnType<typeof load>>>;
function dispositionBasis(s:Loaded){if(!s.existing)return null;return {closeId:s.source.id,closeVersion:s.source.version,reviewId:s.review.id,receiptDigest:s.source.receiptDigest,recountId:s.existing.id,sealedCents:s.source.countedCents,expectedCents:s.source.expectedCents,recountedCents:Number(s.existing.data.recountedCents),differenceFromExpected:Number(s.existing.data.differenceFromExpected)};}
function requiredDisposition(b:NonNullable<ReturnType<typeof dispositionBasis>>){return b.differenceFromExpected===0?'operational_recount_complete':'finance_review_required';}
function note(v:unknown):v is string{return typeof v==='string'&&v.trim()===v&&v.length>=12&&v.length<=240&&!/[\x00-\x1f\x7f]/.test(v);}
async function disposition(tx:Tx,tenant:string,s:Loaded,actorId:string){const b=dispositionBasis(s);if(!b)return null;const records=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,dispositionType),sql`${items.data}->>'closeId'=${b.closeId}`)).limit(2);if(records.length>1)return null;const existing=records[0];if(existing){const d=existing.data;if(existing.status!=='recorded'||existing.version!==1||existing.createdByUserId===s.source.cashierId||!id(existing.createdByUserId)||!Object.entries(b).every(([k,v])=>d[k]===v)||d.outcome!==requiredDisposition(b)||!id(d.reference)||!note(d.note))return null;}
 return {basis:b,requiredOutcome:requiredDisposition(b),canRecord:!existing&&actorId!==s.source.cashierId,receipt:existing?{id:existing.id,reference:existing.data.reference,outcome:existing.data.outcome,note:existing.data.note,recordedAt:existing.createdAt.toISOString(),recordedByCurrentManager:existing.createdByUserId===actorId}:null};}
export function registerConsignmentDrawerRecount(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug)];
 app.get(path+'/disposition',{preHandler:guards},async(request,reply)=>{reply.header('Cache-Control','private, no-store');if(!hasManagerAccess(request))return reply.code(403).send({error:'Manager access required.'});const {tenantId,actorId,closeId}=actor(request);const result=id(closeId)?await db.transaction(async tx=>{const s=await load(tx,tenantId,closeId);return s?disposition(tx,tenantId,s,actorId):null;},{isolationLevel:'repeatable read',accessMode:'read only'}):null;return result??reply.code(404).send({error:'Exact original drawer review and independent recount not verified.'});});
 app.post(path+'/disposition',{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:2200},async(request,reply)=>{reply.header('Cache-Control','private, no-store');if(!hasManagerAccess(request))return reply.code(403).send({error:'Manager access required.'});const {tenantId,actorId,closeId}=actor(request),raw=request.body;if(!id(closeId)||!raw||typeof raw!=='object'||Array.isArray(raw))return reply.code(400).send({error:'Review the exact independent recount and internal disposition.'});const c=raw as Record<string,unknown>,keys=['closeVersion','reviewId','receiptDigest','recountId','recountedCents','outcome','reference','note','reviewed'];if(Object.keys(c).length!==keys.length||!keys.every(k=>Object.hasOwn(c,k))||typeof c.closeVersion!=='number'||!Number.isInteger(c.closeVersion)||c.closeVersion<1||c.closeVersion>2147483647||!id(c.reviewId)||!id(c.recountId)||typeof c.receiptDigest!=='string'||!/^[a-f0-9]{64}$/.test(c.receiptDigest)||!amount(c.recountedCents)||!['operational_recount_complete','finance_review_required'].includes(String(c.outcome))||!id(c.reference)||!note(c.note)||c.reviewed!==true)return reply.code(400).send({error:'Review the exact recount, factual finding and unique evidence UUID.'});
 const reference=c.reference, finding=c.note;
 const result=await db.transaction(async tx=>{await lock(tx,tenantId);const s=await load(tx,tenantId,closeId),v=s?await disposition(tx,tenantId,s,actorId):null;if(!s||!v||actorId===s.source.cashierId)return {status:409 as const};const b=v.basis;if(c.closeVersion!==b.closeVersion||c.reviewId!==b.reviewId||c.receiptDigest!==b.receiptDigest||c.recountId!==b.recountId||c.recountedCents!==b.recountedCents||c.outcome!==v.requiredOutcome)return {status:409 as const};if(v.receipt)return v.receipt.recordedByCurrentManager&&v.receipt.reference===c.reference&&v.receipt.note===c.note?{status:200 as const,view:v}:{status:409 as const};if(!v.canRecord)return {status:409 as const};const duplicates=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),eq(items.itemType,dispositionType),sql`${items.data}->>'reference'=${c.reference}`)).limit(1);if(duplicates.length||c.reference===s.existing?.data.reference)return {status:409 as const};await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:dispositionType,status:'recorded',title:'Reviewed operational drawer disposition',data:{...b,outcome:v.requiredOutcome,reference,note:finding}});const confirmed=await disposition(tx,tenantId,s,actorId);if(!confirmed?.receipt)throw Error('Drawer disposition could not be verified.');return {status:201 as const,view:confirmed};});return 'view'in result?reply.code(result.status).send(result.view):reply.code(409).send({error:'Original independent recount changed, a different outcome is required, or the disposition already exists.'});});
 app.get(path,{preHandler:guards},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Independent drawer recount requires a manager.'});
   const {tenantId,actorId,closeId}=actor(request);
   const s=id(closeId)?await db.transaction(tx=>load(tx,tenantId,closeId),{isolationLevel:'repeatable read',accessMode:'read only'}):null;
   return s?view(s,actorId):reply.code(404).send({error:'Exact sealed variance and its first manager review were not found.'});
 });
 app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1400},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Independent drawer recount requires a manager.'});
   const {tenantId,actorId,closeId}=actor(request),raw=request.body;
   if(!id(closeId)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==6)
     return reply.code(400).send({error:'Confirm exact close, review, recount and evidence UUID.'});
   const {closeVersion,reviewId,receiptDigest,recountedCents,reference,reviewed}=raw as Record<string,unknown>;
   if(typeof closeVersion!=='number'||!Number.isInteger(closeVersion)||closeVersion<1||closeVersion>2147483647||!id(reviewId)||
     typeof receiptDigest!=='string'||!/^[a-f0-9]{64}$/.test(receiptDigest)||!amount(recountedCents)||!id(reference)||reviewed!==true)
     return reply.code(400).send({error:'Confirm exact close, review, recount and evidence UUID.'});
   const result=await db.transaction(async tx=>{
     await lock(tx,tenantId);
     const s=await load(tx,tenantId,closeId);
     if(!s)return {status:404 as const};
     const {source,review,existing}=s;
     const evidence=recountEvidence(source,review.createdByUserId,actorId,recountedCents);
     if(!evidence||source.version!==closeVersion||source.receiptDigest!==receiptDigest||review.id!==reviewId)
       return {status:409 as const};
     const input={closeId,closeVersion,reviewId,receiptDigest,recountedCents,reference};
     if(existing){
       return existing.createdByUserId===actorId&&Object.entries(input).every(([k,v])=>existing.data[k]===v)?
         {status:200 as const,payload:view(s,actorId)}:{status:409 as const};
     }
     const duplicate=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),eq(items.itemType,type),
       or(sql`${items.data}->>'reference'=${reference}`,sql`${items.data}->>'closeId'=${closeId}`))).limit(1);
     if(duplicate.length)return {status:409 as const};
     const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:type,status:'verified',
       title:'Independent drawer variance recount',data:{...input,...evidence,originalVarianceCents:source.varianceCents}}).returning();
     return {status:201 as const,payload:view(s,actorId,record)};
   });
   if(!('payload' in result))return reply.code(result.status).send({error:result.status===404?'Exact sealed variance not found.':
     'A different manager must recount the exact reviewed drawer. The review changed or this evidence is already recorded.'});
   return reply.code(result.status).send(result.payload);
 });
}
