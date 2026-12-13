import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyAgingReviewMounted} from '../lib/industry/property-aging-review-capability.js';
import {isPropertyBankReferencePreviewMounted} from '../lib/industry/property-bank-reference-preview-capability.js';
import {isPropertyPeriodEvidenceMounted} from '../lib/industry/property-period-evidence-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyReceivableReviewService} from '../lib/industry/property-receivable-review.js';

const base='/v1/modules/'+slug+'/receivable-source-review';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({reviewId:uuid,unitId:uuid}).strict();
const entryPath=path.extend({entryId:uuid});
const empty=z.object({}).strict();
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const attestation=z.object({reviewDigest:hash,referenceToken:z.string().regex(/^REF-[A-Z0-9][A-Z0-9_.-]{3,27}$/),
 enteredCents:z.number().int().min(1).max(1000000),historicalSourceAttested:z.literal(true)}).strict();
const witness=z.object({receiptHash:hash,independentEvidenceReviewed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_RECEIVABLE_REVIEW_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_RECEIVABLE_REVIEW_CONFLICT',error:'Refresh the exact historical source or resolve the amount mismatch.'});
    return reply.code(404).send({code:'HOA_RECEIVABLE_REVIEW_NOT_FOUND',error:'Exact dated review and unit not found.'});
  }
  request.log.error('HOA receivable source review failed');
  return reply.code(503).send({code:'HOA_RECEIVABLE_REVIEW_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyReceivableReviewRoutes(app:FastifyInstance,enabled=false,service=propertyReceivableReviewService(databasePool)){
  if(!enabled)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};




 const exact=base+'/:reviewId/units/:unitId';
 app.get(exact,read,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {reviewId,unitId}=path.parse(request.params);
   const result=await service.read(actor(request),reviewId,unitId);
   return {...result,
     ...(isPropertyAgingReviewMounted(app)&&result.sourceCurrent&&result.attestation?.reviewHash?{agingWorksheetAvailable:true as const}:{}),
     ...(isPropertyBankReferencePreviewMounted(app)&&result.attestation?{bankReferencePreviewAvailable:true as const}:{}),
     ...(isPropertyPeriodEvidenceMounted(app)&&result.sourceCurrent&&result.attestation?.reviewHash?{periodEvidenceAvailable:true as const}:{})};
  }
  catch(error){return sendError(reply,request,error);}
 });
 app.put(exact+'/entries/:entryId',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {reviewId,unitId,entryId}=entryPath.parse(request.params);
   const {reviewDigest,referenceToken,enteredCents}=attestation.parse(request.body);
   const result=await service.attest(actor(request),reviewId,unitId,entryId,reviewDigest,referenceToken,enteredCents);
   return reply.code(result.created?201:200).send(result.attestation);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(exact+'/review',write,async(request,reply)=>{
  try{empty.parse(request.query);const {reviewId,unitId}=path.parse(request.params);
   return await service.approve(actor(request),reviewId,unitId,witness.parse(request.body).receiptHash);}
  catch(error){return sendError(reply,request,error);}
 });
}
