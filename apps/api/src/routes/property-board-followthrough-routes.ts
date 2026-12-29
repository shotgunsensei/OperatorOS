import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyBoardFollowthroughService} from '../lib/industry/property-board-followthrough.js';
import {boardCompletionInput,boardReturnInput} from '../lib/industry/property-board-action-evidence.js';

const base='/v1/modules/'+slug+'/board-followthrough';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const trackPath=z.object({followId:uuid}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const assignment=z.object({meetingId:uuid,revision:z.number().int().min(1).max(10000),itemId:uuid,sourceDigest:digest,
  officerId:uuid,dueOn:dateOnly(),directive:z.string().trim().min(5).max(600)}).strict();
const acknowledgment=z.object({sourceDigest:digest,notes:z.string().trim().min(5).max(600)}).strict();
const handoff=z.object({meetingId:uuid,revision:z.number().int().min(1).max(10000),
  items:z.array(z.object({followId:uuid,itemId:uuid,sourceDigest:digest}).strict()).min(2).max(8)
    .refine(items=>new Set(items.map(i=>i.followId)).size===items.length&&new Set(items.map(i=>i.itemId)).size===items.length),
  signedAssignmentsConfirmed:z.literal(true)}).strict();
const reviewCohort=z.object({items:z.array(z.object({followId:uuid,sourceDigest:digest,evidenceDigest:digest,evidenceReviewedConfirmed:z.literal(true)}).strict())
  .min(2).max(8).refine(items=>new Set(items.map(item=>item.followId)).size===items.length)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_FOLLOWTHROUGH_INVALID',error:'Check the action fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_FOLLOWTHROUGH_CONFLICT',error:'The governing minutes changed or this assignment conflicts. Reload current signed actions.'});
    return reply.code(404).send({code:'HOA_FOLLOWTHROUGH_NOT_FOUND',error:'Signed source or follow-through item not found.'});
  }
  request.log.error('HOA board follow-through operation failed');
  return reply.code(503).send({code:'HOA_FOLLOWTHROUGH_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyBoardFollowthroughRoutes(app:FastifyInstance,service=propertyBoardFollowthroughService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.queue(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/my-completion-reviews',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.myCompletionReviews(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/signed-handoff',write,async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.handoffSignedActions(actor(request),handoff.parse(request.body));
      return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/signed-handoff/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);return await service.recoverSignedHandoff(actor(request),handoff.parse(request.body));}
    catch(error){return sendError(reply,request,error);}
  });
  const submitCohort=z.object({items:z.array(boardCompletionInput.omit({supersedesReturnDigest:true}).extend({followId:uuid}).strict()).min(2).max(8)
    .refine(items=>new Set(items.map(item=>item.followId)).size===items.length)}).strict();
  app.put(base+'/completion-cohort',{...write,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.submitCompletionCohort(actor(request),submitCohort.parse(request.body).items);return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/completion-cohort/recover',{...read,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);return await service.submitCompletionCohort(actor(request),submitCohort.parse(request.body).items,true);}
    catch(error){return sendError(reply,request,error);}
  });
  const corrections=z.object({items:z.array(boardCompletionInput.extend({followId:uuid,supersedesReturnDigest:digest})).min(2).max(8)}).strict();
  app.put(base+'/correction-cohort',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.submitCorrectionCohort(actor(request),corrections.parse(request.body).items);return reply.code(201).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/correction-cohort/recover',{...read,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);return await service.submitCorrectionCohort(actor(request),corrections.parse(request.body).items,true);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/review-cohort',write,async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.reviewCompletionCohort(actor(request),reviewCohort.parse(request.body).items.map(({followId,sourceDigest,evidenceDigest})=>({followId,sourceDigest,evidenceDigest})));
      return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/review-cohort/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);return await service.recoverCompletionCohort(actor(request),reviewCohort.parse(request.body).items.map(({followId,sourceDigest,evidenceDigest})=>({followId,sourceDigest,evidenceDigest})));}
    catch(error){return sendError(reply,request,error);}
  });
  const returnCohort=z.object({items:z.array(boardReturnInput.extend({followId:uuid})).min(2).max(8)}).strict();
  app.put(base+'/return-cohort',{...write,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.returnCompletionCohort(actor(request),returnCohort.parse(request.body).items);return reply.code(201).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/return-cohort/recover',{...read,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);return await service.returnCompletionCohort(actor(request),returnCohort.parse(request.body).items,true);}
    catch(error){return sendError(reply,request,error);}
  });
  const acknowledgeCohort=z.object({items:z.array(z.object({followId:uuid,sourceDigest:digest,notes:acknowledgment.shape.notes}).strict()).min(2).max(8),assignmentsReviewedConfirmed:z.literal(true)}).strict();
  app.put(base+'/acknowledge-cohort',write,async(request,reply)=>{
    try{empty.parse(request.query);return await service.acknowledgeCohort(actor(request),acknowledgeCohort.parse(request.body).items);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/acknowledge-cohort/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);return await service.acknowledgeCohort(actor(request),acknowledgeCohort.parse(request.body).items,true);}
    catch(error){return sendError(reply,request,error);}
  });
  const officerTransfer=z.object({sourceDigest:digest,basis:digest,previousOfficerId:uuid.nullable(),officerId:uuid,requestId:uuid,reason:z.string().trim().min(5).max(600),acknowledgmentDigest:digest.optional(),confirmed:z.literal(true)}).strict();
  app.get(base+'/:followId/officer-transfer',read,async(request,reply)=>{try{empty.parse(request.query);const {followId}=trackPath.parse(request.params);return await service.reviewOfficerTransfer(actor(request),followId);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:followId/officer-transfer',write,async(request,reply)=>{try{empty.parse(request.query);const {followId}=trackPath.parse(request.params);const {confirmed,...input}=officerTransfer.parse(request.body);return await service.transferUnavailableOfficer(actor(request),followId,input);}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/:followId/officer-transfer/:requestId',read,async(request,reply)=>{try{empty.parse(request.query);const {followId,requestId}=trackPath.extend({requestId:uuid}).parse(request.params);return await service.recoverOfficerTransfer(actor(request),followId,requestId);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:followId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {followId}=trackPath.parse(request.params);
      const result=await service.assign(actor(request),followId,assignment.parse(request.body));
      return reply.code(result.created?201:200).send(result.entry);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:followId/completion/receipt',write,async(request,reply)=>{
    try{
      const {followId}=trackPath.parse(request.params);
      const input=z.discriminatedUnion('kind',[z.object({kind:z.literal('complete'),sourceDigest:digest,evidenceDigest:digest}).strict(),
        z.object({kind:z.literal('verify'),sourceDigest:digest,evidenceDigest:digest}).strict(),
        z.object({kind:z.literal('return'),sourceDigest:digest,evidenceDigest:digest,returnDigest:digest}).strict()]).parse(request.query);
      return await service.completionReceipt(actor(request),followId,input.kind,input.sourceDigest,input.evidenceDigest,input.kind==='return'?input.returnDigest:undefined);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/completion',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {followId}=trackPath.parse(request.params);
      const result=await service.recordCompletion(actor(request),followId,boardCompletionInput.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/completion/replace-reviewer',write,async(request,reply)=>{
    try{empty.parse(request.query);const {followId}=trackPath.parse(request.params);
      const input=z.object({sourceDigest:digest,evidenceDigest:digest,reviewerId:uuid,reason:z.string().trim().min(8).max(500),replacementConfirmed:z.literal(true)}).strict().parse(request.body);
      const result=await service.replaceCompletionReviewer(actor(request),followId,input);
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/completion/return',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {followId}=trackPath.parse(request.params);
      const result=await service.returnCompletion(actor(request),followId,boardReturnInput.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/completion/verify',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {followId}=trackPath.parse(request.params);
      const input=z.object({sourceDigest:digest,evidenceDigest:digest,evidenceReviewedConfirmed:z.literal(true)}).strict().parse(request.body);
      const result=await service.verifyCompletion(actor(request),followId,input.sourceDigest,input.evidenceDigest);
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:followId/progress',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.readProgress(actor(request),trackPath.parse(request.params).followId);}catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/progress',write,async(request,reply)=>{
    try{empty.parse(request.query);const {followId}=trackPath.parse(request.params);const input=z.object({requestId:uuid,sourceDigest:digest,previousDigest:digest.nullable(),stage:z.enum(['working','blocked','awaiting_input']),note:z.string().trim().min(5).max(600),forecastOn:dateOnly().nullable(),progressConfirmed:z.literal(true)}).strict().parse(request.body);const result=await service.recordProgress(actor(request),followId,input);return reply.code(result.created?201:200).send(result.event);}catch(error){return sendError(reply,request,error);}
  });
  const trackingTarget=z.object({sourceDigest:digest,checkpointDigest:digest,directionDigest:digest,requestId:uuid,previousDigest:digest.nullable(),priorDueOn:dateOnly(),targetDueOn:dateOnly(),reason:z.string().trim().min(5).max(600),confirmed:z.literal(true)}).strict();
  app.put(base+'/:followId/progress/target',write,async(request,reply)=>{try{empty.parse(request.query);const {confirmed,...command}=trackingTarget.parse(request.body);const result=await service.recordTrackingTarget(actor(request),trackPath.parse(request.params).followId,command);return reply.code(result.created?201:200).send(result.event);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:followId/progress/target/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {confirmed,...command}=trackingTarget.parse(request.body);const result=await service.recordTrackingTarget(actor(request),trackPath.parse(request.params).followId,command,true);return result.event;}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:followId/progress/direction',write,async(request,reply)=>{
    try{empty.parse(request.query);const {followId}=trackPath.parse(request.params);const {confirmed,...input}=z.object({requestId:uuid,sourceDigest:digest,checkpointDigest:digest,nextAction:z.string().trim().min(5).max(600),confirmed:z.literal(true)}).strict().parse(request.body);const result=await service.recordDirection(actor(request),followId,input);return reply.code(result.created?201:200).send(result.event);}catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:followId/acknowledge',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {followId}=trackPath.parse(request.params),a=acknowledgment.parse(request.body);
      return await service.acknowledge(actor(request),followId,a.sourceDigest,a.notes);
    }catch(error){return sendError(reply,request,error);}
  });
}
