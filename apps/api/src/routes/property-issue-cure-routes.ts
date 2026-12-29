import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyIssueCureService} from '../lib/industry/property-issue-cure.js';

const base='/v1/modules/'+slug+'/issue-cure';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const unitPath=z.object({unitId:uuid}).strict();
const issuePath=z.object({issueId:uuid}).strict();
const evidencePath=z.object({issueId:uuid,evidenceId:uuid}).strict();
const asOfQuery=z.object({asOf:dateOnly()}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const revision=z.number().int().min(1).max(1000);
const open=z.object({unitId:uuid,title:z.string().trim().min(4).max(120),summary:z.string().trim().min(10).max(1500),dueOn:dateOnly(),
  representation:z.object({asOf:dateOnly(),receiptId:uuid,confirmed:z.literal(true)}).strict().nullable()}).strict();
const routing=z.object({revision,investigatorId:uuid,reviewerId:uuid}).strict();
// Older authorized clients can still append to an active issue. The native desk sends its exact observed revision.
const evidence=z.object({revision:revision.optional(),kind:z.enum(['observation','cure_check','appeal_record']),
  sourceRef:z.string().trim().min(4).max(100).regex(/^[A-Za-z0-9_. -]+$/),notes:z.string().trim().min(5).max(600)}).strict();
const resolution=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),outcome:z.enum(['cure_recorded','insufficient_evidence']),
  reason:z.string().trim().min(5).max(600),internalOnlyConfirmed:z.literal(true),reviewedMaintenanceDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const reinspection=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),resolutionHash:z.string().regex(/^[a-f0-9]{64}$/),
  dueOn:dateOnly(),plan:z.string().trim().min(10).max(1500),routing:z.object({investigatorId:uuid,reviewerId:uuid}).strict().optional(),confirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ISSUE_CURE_INVALID',error:'Check the internal issue fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ISSUE_CURE_CONFLICT',error:'The evidence or designation changed, or the actor is ineligible. Reload the issue.'});
    return reply.code(404).send({code:'HOA_ISSUE_CURE_NOT_FOUND',error:'Issue or unit not found.'});
  }
  request.log.error('HOA internal issue cure operation failed');
  return reply.code(503).send({code:'HOA_ISSUE_CURE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyIssueCureRoutes(app:FastifyInstance,service=propertyIssueCureService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.queue(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/designation/:unitId',read,async(request,reply)=>{
    try{
      const {unitId}=unitPath.parse(request.params),{asOf}=asOfQuery.parse(request.query);
      return await service.designation(actor(request),unitId,asOf);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:issueId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),issuePath.parse(request.params).issueId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.open(actor(request),issuePath.parse(request.params).issueId,open.parse(request.body));
      return reply.code(result.created?201:200).send(result.issue);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/accepted-maintenance-check',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,issueDigest:z.string().regex(/^[a-f0-9]{64}$/),workId:uuid,workVersion:z.number().int().positive(),
      workDigest:z.string().regex(/^[a-f0-9]{64}$/),evidenceId:uuid,notes:z.string().trim().min(5).max(600),performedConfirmed:z.literal(true)}).strict().parse(request.body);
      const {performedConfirmed:_confirmed,...command}=input;
      const result=await service.recordMaintenanceCheck(actor(request),issuePath.parse(request.params).issueId,command);
      return reply.code(result.created?201:200).send({issue:result.issue,evidence:result.evidence,link:result.link});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/create-maintenance',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),title:z.string().trim().min(4).max(160),
      description:z.string().trim().min(10).max(2000),category:z.enum(['plumbing','electrical','exterior','grounds','common_area','other']),
      priority:z.enum(['urgent','standard','planned']),dueDate:dateOnly(),operationalOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      const {operationalOnlyConfirmed:_confirmed,...command}=input;
      const result=await service.createMaintenance(actor(request),issuePath.parse(request.params).issueId,command);
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/correct-initial-draft',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),title:z.string().trim().min(4).max(120),
      summary:z.string().trim().min(10).max(1500),reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict().parse(request.body);
      const {confirmed:_confirmed,...command}=input;
      return await service.correctInitialDraft(actor(request),issuePath.parse(request.params).issueId,command);
    }catch(error){return sendError(reply,request,error);}
  });
  const followUp=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),oldDueOn:dateOnly(),newDueOn:dateOnly(),reason:z.string().trim().min(8).max(500),internalOnlyConfirmed:z.literal(true)}).strict();
  const followRound=z.object({entries:z.array(followUp.extend({issueId:uuid,unitId:uuid})).min(2).max(8)}).strict();
  app.put(base+'/internal-follow-up-round',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);return await service.rescheduleFollowUpRound(actor(request),followRound.parse(request.body).entries);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/internal-follow-up-round/recover',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);return await service.rescheduleFollowUpRound(actor(request),followRound.parse(request.body).entries,true);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:issueId/internal-follow-up',write,async(request,reply)=>{
    try{empty.parse(request.query);return await service.rescheduleFollowUp(actor(request),issuePath.parse(request.params).issueId,followUp.parse(request.body));}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/:issueId/internal-follow-up/recover',write,async(request,reply)=>{
    try{empty.parse(request.query);return await service.rescheduleFollowUp(actor(request),issuePath.parse(request.params).issueId,followUp.parse(request.body),true);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/replace-investigator',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),oldInvestigatorId:uuid,newInvestigatorId:uuid,reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict().parse(request.body);
      return await service.replaceInvestigator(actor(request),issuePath.parse(request.params).issueId,input);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/replace-unavailable-reviewer',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,digest:z.string().regex(/^[a-f0-9]{64}$/),oldReviewerId:uuid,newReviewerId:uuid,reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict().parse(request.body);
      return await service.replaceUnavailableReviewer(actor(request),issuePath.parse(request.params).issueId,input);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/recuse-reviewer',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({revision,reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict().parse(request.body);
      return await service.recuseReviewer(actor(request),issuePath.parse(request.params).issueId,input.revision,input.reason);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/reinspection',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const result=await service.reinspection(actor(request),issuePath.parse(request.params).issueId,reinspection.parse(request.body));
      return reply.code(result.created?201:200).send({issue:result.issue});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/route',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {issueId}=issuePath.parse(request.params),r=routing.parse(request.body);
      return await service.route(actor(request),issueId,r.revision,r.investigatorId,r.reviewerId);
    }catch(error){return sendError(reply,request,error);}
  });
  const fieldRound=z.object({entries:z.array(z.object({issueId:uuid,unitId:uuid,revision,digest:z.string().regex(/^[a-f0-9]{64}$/),evidenceId:uuid,
    kind:z.enum(['observation','cure_check']),sourceRef:z.string().trim().min(4).max(100).regex(/^[A-Za-z0-9_. -]+$/),notes:z.string().trim().min(5).max(600)}).strict()).min(2).max(8),eachObservedConfirmed:z.literal(true)}).strict();
  app.put(base+'/field-observation-round',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=fieldRound.parse(request.body);const result=await service.fieldRound(actor(request),p.entries);return reply.code(result.created?201:200).send({receipts:result.receipts});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/field-observation-round/recover',{...read,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=fieldRound.parse(request.body);return {receipts:(await service.fieldRound(actor(request),p.entries,true)).receipts};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/evidence/:evidenceId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {issueId,evidenceId}=evidencePath.parse(request.params);
      const result=await service.addEvidence(actor(request),issueId,evidenceId,evidence.parse(request.body));
      return reply.code(result.created?201:200).send({issue:result.issue,evidence:result.evidence});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/appeal-disposition',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const input=resolution.extend({appealEvidenceId:uuid}).strict().parse(request.body);
      return await service.resolveAppeal(actor(request),issuePath.parse(request.params).issueId,input);
    }catch(error){return sendError(reply,request,error);}
  });
  const reviewRound=z.object({entries:z.array(z.object({issueId:uuid,unitId:uuid,revision,digest:z.string().regex(/^[a-f0-9]{64}$/),outcome:z.enum(['cure_recorded','insufficient_evidence']),reason:z.string().trim().min(5).max(600)}).strict()).min(2).max(8),eachIndependentlyReviewed:z.literal(true)}).strict();
  app.put(base+'/independent-review-round',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=reviewRound.parse(request.body);const result=await service.reviewRound(actor(request),p.entries);return reply.code(result.created?201:200).send({receipts:result.receipts});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/independent-review-round/recover',{...read,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=reviewRound.parse(request.body);return {receipts:(await service.reviewRound(actor(request),p.entries,true)).receipts};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:issueId/resolve',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {issueId}=issuePath.parse(request.params),r=resolution.parse(request.body);
      return await service.resolve(actor(request),issueId,r.revision,r.digest,r.outcome,r.reason,r.reviewedMaintenanceDigest);
    }catch(error){return sendError(reply,request,error);}
  });
}
