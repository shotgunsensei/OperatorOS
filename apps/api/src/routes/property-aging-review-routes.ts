import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyPolicyRecordsSchema} from '../lib/industry/property-policy-records.js';
import {verifyPropertyReceivableReviewSchema} from '../lib/industry/property-receivable-review.js';
import {isPropertyReceivableReviewMounted} from '../lib/industry/property-receivable-review-integration.js';
import {isPropertyAgingReviewMounted,markPropertyAgingReviewMounted} from '../lib/industry/property-aging-review-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyAgingReviewService} from '../lib/industry/property-aging-review.js';

const base='/v1/modules/'+slug+'/assessment-aging-review';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({reviewId:uuid,unitId:uuid}).strict();
const day=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const parsed=new Date(value+'T00:00:00Z');
 return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
});
const query=z.union([
 z.object({mode:z.literal('choices')}).strict(),
 z.object({asOf:day,policyDocumentId:uuid,policyDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);

function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_AGING_REVIEW_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_AGING_REVIEW_CONFLICT',error:'Confirm the current indexed cutoff policy and supported as-of date.'});
    return reply.code(404).send({code:'HOA_AGING_REVIEW_NOT_FOUND',error:'Exact review, unit or indexed policy not found.'});
  }
  request.log.error('HOA assessment aging worksheet failed');
  return reply.code(503).send({code:'HOA_AGING_REVIEW_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyAgingReviewIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_AGING_REVIEW_ENABLED!=='1'||environment.OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED!=='1'||
    !isPropertyReceivableReviewMounted(app))return 'disabled' as const;
  if(isPropertyAgingReviewMounted(app))return 'registered' as const;
  try{await verifyPropertyPolicyRecordsSchema(databasePool);await verifyPropertyReceivableReviewSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyAgingReviewService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };


 app.get(base+'/:reviewId/units/:unitId',read,async(request,reply)=>{
  try{
   const scope=path.parse(request.params), input=query.parse(request.query);
   if('mode' in input)return await service.choices(actor(request),scope.reviewId,scope.unitId);
   return await service.worksheet(actor(request),scope.reviewId,scope.unitId,input.asOf,input.policyDocumentId,input.policyDigest);
  }catch(error){return sendError(reply,request,error);}
 });
 markPropertyAgingReviewMounted(app);
 return 'registered' as const;
}
