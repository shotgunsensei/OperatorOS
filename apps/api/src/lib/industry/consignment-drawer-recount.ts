import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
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
 const source=closed?readDrawerDiscrepancy(closed):null;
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
export function registerConsignmentDrawerRecount(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug)];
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
