import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {registerPropertyResidentArcIntake} from './property-resident-arc-intake-routes.js';
import {propertyArcService} from '../lib/industry/property-arc.js';

const base='/v1/modules/'+slug+'/architectural-review';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const meetingPath=z.object({caseId:uuid}).strict();
const draftPath=z.object({caseId:uuid,draftId:uuid}).strict();
const versionPath=z.object({caseId:uuid,revision:z.coerce.number().int().min(1).max(10000)}).strict();
const empty=z.object({}).strict();
const draft=z.object({unitId:uuid,title:z.string().trim().min(4).max(120),expectedRevision:z.number().int().min(1).max(9999).nullable(),
  summary:z.string().trim().min(10).max(1500),amendmentReason:z.string().trim().min(8).max(300).nullable(),
  previousDecisionHash:z.string().regex(/^[a-f0-9]{64}$/).optional(),guideline:z.object({documentId:uuid,revision:z.number().int().positive(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional()}).strict();
const assignment=z.object({reviewerId:uuid}).strict();
const routeRound=z.object({entries:z.array(z.object({caseId:uuid,unitId:uuid,revision:z.number().int().min(1).max(10000),draftId:uuid,reviewerId:uuid}).strict()).min(2).max(8),routingOnlyConfirmed:z.literal(true)}).strict();
const replaceUnavailable=z.object({requestId:uuid,digest:z.string().regex(/^[a-f0-9]{64}$/),replacementId:uuid,reason:z.string().trim().min(8).max(260),unchangedEvidenceConfirmed:z.literal(true)}).strict();
const recusal=z.object({reason:z.string().trim().min(5).max(300)}).strict();
const decision=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),internalOnlyConfirmed:z.literal(true),
  outcome:z.enum(['recommended','not_recommended','more_information']),reason:z.string().trim().min(5).max(600)}).strict();
const decisionRound=z.object({entries:z.array(decision.extend({caseId:uuid,unitId:uuid,revision:z.number().int().min(1).max(10000)})).min(2).max(8)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ARC_INVALID',error:'Check the request fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ARC_CONFLICT',error:'This version changed or the reviewer is not eligible. Reload the request.'});
    return reply.code(404).send({code:'HOA_ARC_NOT_FOUND',error:'Request, unit or packet not found.'});
  }
  request.log.error('HOA ARC operation failed');
  return reply.code(503).send({code:'HOA_ARC_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyArcRoutes(app:FastifyInstance,service=propertyArcService(databasePool)){
  registerPropertyResidentArcIntake(app);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:12288,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.queue(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:caseId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),meetingPath.parse(request.params).caseId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/decision-round',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.decisionRoundQueue(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/decision-round',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);return reply.code(201).send(await service.decideRound(actor(request),decisionRound.parse(request.body).entries));}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/decision-round/verify',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);return await service.decideRound(actor(request),decisionRound.parse(request.body).entries,true);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/routing-round',write,async(request,reply)=>{
    try{empty.parse(request.query);return reply.code(201).send(await service.routeRound(actor(request),routeRound.parse(request.body).entries));}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/routing-round/verify',write,async(request,reply)=>{
    try{empty.parse(request.query);return await service.routeRound(actor(request),routeRound.parse(request.body).entries,true);}
    catch(error){return sendError(reply,request,error);}
  });
  const staffWithdrawal=z.object({requestId:uuid,revision:z.number().int().min(1).max(10000),packetDigest:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(8).max(600),internalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/:caseId/withdraw-staff-packet',write,async(request,reply)=>{try{empty.parse(request.query);const {internalOnlyConfirmed,...command}=staffWithdrawal.parse(request.body);const result=await service.withdrawStaffPacket(actor(request),meetingPath.parse(request.params).caseId,command);return reply.code(result.created?201:200).send(result.withdrawal);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:caseId/withdraw-staff-packet/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {internalOnlyConfirmed,...command}=staffWithdrawal.parse(request.body);const result=await service.withdrawStaffPacket(actor(request),meetingPath.parse(request.params).caseId,command,true);return result.withdrawal;}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:caseId/drafts/:draftId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {caseId,draftId}=draftPath.parse(request.params);
      const saved=await service.save(actor(request),caseId,draftId,draft.parse(request.body));
      return reply.code(saved.created?201:200).send(saved.packet);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:caseId/revisions/:revision/assign',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {caseId,revision}=versionPath.parse(request.params);
      return await service.assign(actor(request),caseId,revision,assignment.parse(request.body).reviewerId);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:caseId/revisions/:revision/replace-unavailable',write,async(request,reply)=>{
    try{empty.parse(request.query);const {caseId,revision}=versionPath.parse(request.params);const input=replaceUnavailable.parse(request.body);
      const result=await service.replaceUnavailable(actor(request),caseId,revision,input.requestId,input.digest,input.replacementId,input.reason);
      return reply.code(result.created?201:200).send(result.packet);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:caseId/revisions/:revision/recuse',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {caseId,revision}=versionPath.parse(request.params);
      return await service.recuse(actor(request),caseId,revision,recusal.parse(request.body).reason);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:caseId/revisions/:revision/decide',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {caseId,revision}=versionPath.parse(request.params);
      const reviewed=decision.parse(request.body);
      return await service.decide(actor(request),caseId,revision,reviewed.digest,reviewed.outcome,reviewed.reason);
    }catch(error){return sendError(reply,request,error);}
  });
}
