import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyAgingReviewMounted} from '../lib/industry/property-aging-review-capability.js';
import {propertyAgingReviewService} from '../lib/industry/property-aging-review.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {isPropertyReceivableReviewMounted} from '../lib/industry/property-receivable-review-integration.js';
import {propertyAssessmentReviewService,assessmentScopeReason} from '../lib/industry/property-assessment-review.js';

const base='/v1/modules/'+slug+'/assessment-reviews';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const reviewPath=z.object({reviewId:uuid}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const preview=z.object({effectiveOn:dateOnly(),label:z.string().trim().min(4).max(120),
  centsPerUnit:z.number().int().min(1).max(1000000),unitIds:z.array(uuid).min(1).max(100),
  excludedUnits:z.array(z.object({unitId:uuid,reason:assessmentScopeReason}).strict()).min(1).max(99).optional()}).strict()
  .refine(input=>new Set(input.unitIds).size===input.unitIds.length);
const confirmation=z.object({reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),scopeDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(),internalOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ASSESSMENT_REVIEW_INVALID',error:'Check the assessment review fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ASSESSMENT_REVIEW_CONFLICT',error:'The review inputs changed or cannot be confirmed. Create a fresh preview.'});
    return reply.code(404).send({code:'HOA_ASSESSMENT_REVIEW_NOT_FOUND',error:'Review or qualifying unit not found.'});
  }
  request.log.error('HOA assessment review operation failed');
  return reply.code(503).send({code:'HOA_ASSESSMENT_REVIEW_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyAssessmentReviewRoutes(app:FastifyInstance,service=propertyAssessmentReviewService(databasePool)){
  function capability<T extends {state:string;planningScope?:unknown}>(review:T){
    return review.state==='approved'&&!review.planningScope&&isPropertyReceivableReviewMounted(app)?{...review,receivableSourceReviewAvailable:true as const}:review;
  }
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:12288,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const staff=actor(request), result=await service.options(staff);
      if(!isPropertyAgingReviewMounted(app))return result;
      const aging=await propertyAgingReviewService(databasePool).assessmentChoices(staff);
      return {...result,agingAssessments:aging.reviews,moreAgingAssessments:aging.more};
    }
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/pending',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.pending(actor(request));}catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/confirm-batch',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({reviews:z.array(confirmation.omit({internalOnlyConfirmed:true}).extend({reviewId:uuid})).min(2).max(8),internalOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.approveBatch(actor(request),input.reviews);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:reviewId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {reviewId}=reviewPath.parse(request.params);
      const result=await service.preview(actor(request),reviewId,preview.parse(request.body));
      return reply.code(result.created?201:200).send(result.review);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:reviewId',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      return capability(await service.read(actor(request),reviewPath.parse(request.params).reviewId));
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:reviewId/confirm',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const input=confirmation.parse(request.body);
      return capability(await service.approve(actor(request),reviewPath.parse(request.params).reviewId,input.reviewDigest,input.scopeDigest));
    }catch(error){return sendError(reply,request,error);}
  });
}
