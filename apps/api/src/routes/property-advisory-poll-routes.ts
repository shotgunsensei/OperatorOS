import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyAdvisoryPollService,pollInput,advisoryCancellationReasons,followUpSource} from '../lib/industry/property-advisory-poll.js';

const base='/v1/modules/'+slug+'/advisory-polls';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const pollPath=z.object({pollId:uuid}).strict();
const empty=z.object({}).strict();
const choice=z.object({id:uuid,label:z.string().trim().min(2).max(80)}).strict();
const creation=z.object({question:z.string().trim().min(8).max(300),choices:z.array(choice).min(2).max(5),
  officerIds:z.array(uuid).min(5).max(50),advisoryOnlyConfirmed:z.literal(true)}).strict()
  .refine(p=>new Set(p.choices.map(option=>option.id)).size===p.choices.length
    &&new Set(p.choices.map(option=>option.label.toLowerCase())).size===p.choices.length
    &&new Set(p.officerIds).size===p.officerIds.length);
const vote=z.object({choiceId:uuid}).strict();
const close=z.object({advisoryOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ADVISORY_POLL_INVALID',error:'Check the poll question, choices or eligible officers.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ADVISORY_POLL_CONFLICT',error:'The poll is closed, the response already exists, or the eligibility selection changed.'});
    return reply.code(404).send({code:'HOA_ADVISORY_POLL_NOT_FOUND',error:'This advisory poll is not available.'});
  }
  request.log.error('HOA advisory poll operation failed');
  return reply.code(503).send({code:'HOA_ADVISORY_POLL_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyAdvisoryPollRoutes(app:FastifyInstance,service=propertyAdvisoryPollService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.overview(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/access',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.access(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:pollId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),pollPath.parse(request.params).pollId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/drafts',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.drafts(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:pollId/follow-up-source',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.followUpSource(actor(request),pollPath.parse(request.params).pollId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/drafts/:pollId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {expectedVersion,reviewerId,question,choices,officerIds,followUpOf}=pollInput.extend({
      followUpOf:followUpSource.optional(),
      reviewerId:uuid,expectedVersion:z.number().int().min(0).max(1000),advisoryOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.saveDraft(actor(request),pollPath.parse(request.params).pollId,expectedVersion,{reviewerId,question,choices,officerIds,followUpOf});}
    catch(error){return sendError(reply,request,error);}
  });
  const reviewerRecovery=z.object({requestId:uuid,expectedVersion:z.number().int().min(1).max(1000),expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),previousReviewerId:uuid,replacementReviewerId:uuid,reason:z.string().trim().min(8).max(500),unchangedProposalConfirmed:z.literal(true)}).strict();
  app.put(base+'/drafts/:pollId/replace-unavailable-reviewer',write,async(request,reply)=>{try{empty.parse(request.query);const {unchangedProposalConfirmed,...command}=reviewerRecovery.parse(request.body),result=await service.replaceUnavailableReviewer(actor(request),pollPath.parse(request.params).pollId,command);return reply.code(result.created?201:200).send(result.receipt);}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/drafts/:pollId/replace-unavailable-reviewer/:requestId',read,async(request,reply)=>{try{empty.parse(request.query);const {pollId,requestId}=pollPath.extend({requestId:uuid}).parse(request.params);return await service.recoverReviewerReplacement(actor(request),pollId,requestId);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/drafts/:pollId/review',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(1).max(1000),digest:z.string().regex(/^[a-f0-9]{64}$/),advisoryOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.reviewDraft(actor(request),pollPath.parse(request.params).pollId,input.expectedVersion,input.digest);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/drafts/:pollId/return',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(1).max(1000),digest:z.string().regex(/^[a-f0-9]{64}$/),
      reason:z.string().trim().min(8).max(500),advisoryOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.returnDraft(actor(request),pollPath.parse(request.params).pollId,input.expectedVersion,input.digest,input.reason);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/drafts/:pollId/withdraw',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(1).max(1000),digest:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(8).max(500),withdrawalConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.withdrawDraft(actor(request),pollPath.parse(request.params).pollId,input.expectedVersion,input.digest,input.reason);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/drafts/:pollId/freeze',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(1).max(1000),digest:z.string().regex(/^[a-f0-9]{64}$/),advisoryOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.freezeDraft(actor(request),pollPath.parse(request.params).pollId,input.expectedVersion,input.digest);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:pollId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.create(actor(request),pollPath.parse(request.params).pollId,creation.parse(request.body));
      return reply.code(result.created?201:200).send(result.poll);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:pollId/ballot',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.vote(actor(request),pollPath.parse(request.params).pollId,vote.parse(request.body).choiceId);
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:pollId/cancel',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),reason:z.enum(advisoryCancellationReasons),advisoryOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.cancel(actor(request),pollPath.parse(request.params).pollId,input.expectedDigest,input.reason);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:pollId/close',write,async(request,reply)=>{
    try{
      empty.parse(request.query);close.parse(request.body);
      return await service.close(actor(request),pollPath.parse(request.params).pollId);
    }catch(error){return sendError(reply,request,error);}
  });
}
