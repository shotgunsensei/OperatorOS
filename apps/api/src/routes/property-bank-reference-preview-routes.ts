import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyReceivableReviewSchema} from '../lib/industry/property-receivable-review.js';
import {isPropertyReceivableReviewMounted} from '../lib/industry/property-receivable-review-integration.js';
import {isPropertyBankReferencePreviewMounted,markPropertyBankReferencePreviewMounted} from '../lib/industry/property-bank-reference-preview-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyBankReferencePreviewService} from '../lib/industry/property-bank-reference-preview.js';

const base='/v1/modules/'+slug+'/assessment-reference-preview';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({reviewId:uuid,unitId:uuid}).strict();
const body=z.object({internalReferencesOnlyConfirmed:z.literal(true),referenceCsv:z.string().min(1).max(12000)}).strict();
const empty=z.object({}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_BANK_REFERENCE_PREVIEW_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_BANK_REFERENCE_PREVIEW_CONFLICT',error:'Refresh the exact assessment source.'});
    return reply.code(404).send({code:'HOA_BANK_REFERENCE_PREVIEW_NOT_FOUND',error:'Exact internal assessment and unit not found.'});
  }
  request.log.error('HOA internal assessment reference preview failed');
  return reply.code(503).send({code:'HOA_BANK_REFERENCE_PREVIEW_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyBankReferencePreviewIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_BANK_REFERENCE_PREVIEW_ENABLED!=='1'||environment.OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED!=='1'||
    !isPropertyReceivableReviewMounted(app))return 'disabled' as const;
  if(isPropertyBankReferencePreviewMounted(app))return 'registered' as const;
  try{await verifyPropertyReceivableReviewSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyBankReferencePreviewService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };



 app.post(base+'/:reviewId/units/:unitId',{...read,bodyLimit:24576},async(request,reply)=>{
  try{
   empty.parse(request.query);
   const scope=path.parse(request.params),input=body.parse(request.body);
   const result=await service.preview(actor(request),scope.reviewId,scope.unitId,input.referenceCsv);
   if(!result)return reply.code(400).send({code:'HOA_BANK_REFERENCE_FORMAT_INVALID',error:'Enter only the exact internal reference worksheet format.'});
   return result;
  }catch(error){return sendError(reply,request,error);}
 });
 markPropertyBankReferencePreviewMounted(app);
 return 'registered' as const;
}
