import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { databasePool } from '../db.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess, type TenantContext } from '../lib/tenant-auth.js';
import { propertyModuleSlug as slug } from '../lib/industry/property-case-fence.js';
import {residentArcIntakeEnabled} from './property-resident-arc-intake-routes.js';
import { propertyVendorWorkService } from '../lib/industry/property-vendor-work.js';
import { propertyCaseService, PropertyCaseError, closureRequestNotes, closureRequestKey, type PropertyActor } from '../lib/industry/property-cases.js';

const base = `/v1/modules/${slug}/private-cases`;
const uuid = z.string().uuid().transform(s=>s.toLowerCase());
const casePath = z.object({caseId:uuid}).strict();
const followupPath=z.object({caseId:uuid,followupId:uuid}).strict();
const followupBody=z.object({note:z.string().trim().min(1).max(1500)}).strict();
const followupQuery=z.object({forClosure:z.literal('1').optional()}).strict();
const principalPath=z.object({userId:uuid}).strict();
const grantPath = z.object({unitId:uuid,userId:uuid}).strict();
const version = z.number().int().min(1).max(2147483646);
const empty = z.object({}).strict();
const submit = z.object({unitId:uuid,description:z.string().trim().min(10).max(2000)}).strict();
const assignment = z.object({expectedVersion:version,reviewerId:uuid.nullable()}).strict();
const returnRouting=z.object({expectedVersion:version,returnConfirmed:z.literal(true)}).strict();
const routingQuery=z.object({attention:z.enum(['unassigned','unavailable']).optional()}).strict();
const grant = z.object({active:z.boolean()}).strict();
const review = z.object({expectedVersion:version,status:z.enum(['under_review','closed']),
  residentUpdate:z.string().trim().min(1).max(300),internalNote:z.string().trim().min(1).max(2000).nullable(),
  followupReview:z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict().optional()}).strict();

function actor(request: FastifyRequest): PropertyActor {
  const auth = request as FastifyRequest & { tenantContext: TenantContext; user:{id:string}; tenantModuleAccessLevel:string; hoaPortalOnly?:boolean };
  const manager = !auth.hoaPortalOnly && (auth.tenantModuleAccessLevel==='manager' || (auth.tenantModuleAccessLevel==='user' &&
    auth.tenantContext.membershipRole!==null && ['owner','admin'].includes(auth.tenantContext.membershipRole)));
  return { tenantId:auth.tenantContext.tenantId, userId:auth.user.id, manager };
}
function respond(reply: FastifyReply, request: FastifyRequest, error:unknown) {
  if(error instanceof z.ZodError) return reply.code(400).send({code:'HOA_CASE_INVALID',error:'Check the case fields.'});
  if(error instanceof PropertyCaseError) {
    if(error.code==='HOA_CASE_CONFLICT') return reply.code(409).send({code:error.code,error:'The report changed. Reload and try again.'});
    if(error.code==='HOA_MANAGER_REQUIRED') return reply.code(403).send({code:error.code,error:'This operation requires manager access.'});
    return reply.code(404).send({code:error.code,error:'Report or assignment not found.'});
  }
  // Never serialize a database error or a sensitive report into logs or JSON.
  request.log.error('HOA private case operation failed');
  return reply.code(503).send({code:'HOA_CASE_RETRY',error:'Could not confirm the operation. Reload before retrying.'});
}

/** Register only after the resident/vendor role fences cover other module surfaces. */
export function registerPropertyCaseRoutes(app:FastifyInstance, service=propertyCaseService(databasePool),options:{followups?:boolean;vendorWork?:boolean}={}) {
  const read = {
    onRequest: async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write = { ...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess] };
  app.get(base+'/access',read,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const identity=actor(request);
      const {canFollowupAsResident,...access}=await service.access(identity,options.followups===true);
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      const canReview=access.canReview&&(level==='user'||level==='manager');
      const vendor=options.vendorWork
        ?await propertyVendorWorkService(databasePool).visibility(actor(request),level==='user'||level==='manager')
        :null;
      return {...access,canReview,
        ...(residentArcIntakeEnabled(identity.tenantId)&&(access.portalOnly||access.canRoute)?{architecturalIntake:true}:{}),
        ...(options.followups&&(canFollowupAsResident||canReview)?{followups:true}:{}),
        ...(vendor?.canVendorWork?{canVendorWork:true}:{}),
        ...(vendor?.canDispatchVendorWork?{canDispatchVendorWork:true}:{})};
    } catch(error){return respond(reply,request,error);}
  });
  if(options.followups) {
    app.get(base+'/:caseId/clarification',read,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;return await service.readClarification(actor(request),caseId,level==='user'||level==='manager');}catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/clarification',write,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const input=z.object({expectedVersion:version,question:z.string().trim().min(5).max(220),residentVisibleConfirmed:z.literal(true)}).strict().parse(request.body);return await service.publishClarification(actor(request),caseId,input.expectedVersion,input.question);}catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/clarification-answer',write,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const input=z.object({expectedVersion:version,key:uuid,question:z.string().trim().min(5).max(220),answer:z.string().trim().min(1).max(1000),confirmed:z.literal(true)}).strict().parse(request.body);const saved=await service.answerClarification(actor(request),caseId,input.expectedVersion,input.key,input.question,input.answer);return reply.code(saved.created?201:200).send({caseId,followup:saved.followup});}catch(error){return respond(reply,request,error);}
    });
    app.get(base+'/:caseId/follow-ups',read,async(request,reply)=>{
      try {
        const query=followupQuery.parse(request.query);
        const {caseId}=casePath.parse(request.params);
        const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
        return await service.readFollowups(actor(request),caseId,level==='user'||level==='manager',query.forClosure==='1');
      } catch(error){return respond(reply,request,error);}
    });
    // A reporter's closure request is durable private follow-up evidence, not a
    // case state transition. Only a separately assigned reviewer may close.
    app.get(base+'/:caseId/duplicate-options',read,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;return await service.duplicateOptions(actor(request),caseId,level==='user'||level==='manager');}catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/duplicate-link',write,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const {expectedVersion,targetId,targetVersion,requestId}=z.object({expectedVersion:version,targetId:uuid,targetVersion:version,requestId:uuid,reviewConfirmed:z.literal(true)}).strict().parse(request.body);
       return await service.linkDuplicate(actor(request),caseId,expectedVersion,targetId,targetVersion,requestId);}
      catch(error){return respond(reply,request,error);}
    });
    app.get(base+'/:caseId/duplicate-closure',read,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;return await service.readDuplicateClosure(actor(request),caseId,level==='user'||level==='manager');}catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/duplicate-close',write,async(request,reply)=>{
      try{empty.parse(request.query);const {caseId}=casePath.parse(request.params);const {expectedVersion,targetId,targetVersion,digest,requestId}=z.object({expectedVersion:version,targetId:uuid,targetVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,reviewConfirmed:z.literal(true)}).strict().parse(request.body);
       return await service.closeReviewedDuplicate(actor(request),caseId,expectedVersion,targetId,targetVersion,digest,requestId);}
      catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/closure-decision',write,async(request,reply)=>{
      try{
        empty.parse(request.query);const {caseId}=casePath.parse(request.params);
        const {expectedVersion,digest,requestId,decision,reason}=z.object({expectedVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,
          decision:z.enum(['close','continue']),reason:z.string().trim().min(3).max(240),reviewConfirmed:z.literal(true)}).strict().parse(request.body);
        return await service.decideClosureRequest(actor(request),caseId,expectedVersion,digest,requestId,decision,reason);
      }catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/request-closure',write,async(request,reply)=>{
      try{
        empty.parse(request.query);const identity=actor(request),{caseId}=casePath.parse(request.params);
        const {expectedVersion,reason}=z.object({expectedVersion:version,reason:z.enum(['resolved','no_longer_needed','duplicate']),confirmed:z.literal(true)}).strict().parse(request.body);
        const result=await service.addFollowup(identity,caseId,closureRequestKey(identity,caseId,reason),closureRequestNotes[reason],expectedVersion);
        return reply.code(result.created?201:200).send({caseId,followup:result.followup});
      }catch(error){return respond(reply,request,error);}
    });
    app.put(base+'/:caseId/follow-ups/:followupId',write,async(request,reply)=>{
      try {
        empty.parse(request.query);
        const {caseId,followupId}=followupPath.parse(request.params);
        const {note}=followupBody.parse(request.body);
        const result=await service.addFollowup(actor(request),caseId,followupId,note);
        return reply.code(result.created?201:200).send(result.followup);
      } catch(error){return respond(reply,request,error);}
    });
  }
  app.put(base+'/portal-only/:userId',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      empty.parse(request.body);
      return await service.restrictToPortal(actor(request),principalPath.parse(request.params).userId);
    } catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/residency/:unitId/:userId',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {unitId,userId}=grantPath.parse(request.params);
      return await service.setResident(actor(request),unitId,userId,grant.parse(request.body).active);
    } catch(error) {return respond(reply,request,error);}
  });
  app.get(base+'/residency-ledger/:unitId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.residencyLedger(actor(request),z.object({unitId:uuid}).strict().parse(request.params).unitId);}
    catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/residency-ledger/:unitId/revoke',write,async(request,reply)=>{
    try{empty.parse(request.query);const body=z.object({entries:z.array(z.object({userId:uuid,epoch:z.string().min(10).max(80)}).strict()).min(1).max(20),revocationConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.revokeResidencyCohort(actor(request),z.object({unitId:uuid}).strict().parse(request.params).unitId,body.entries);}
    catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/mine',read,async(request,reply)=>{
    try {empty.parse(request.query);return await service.residentWorkspace(actor(request));}
    catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/assigned',read,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      if(level!=='user' && level!=='manager') throw new PropertyCaseError('HOA_CASE_NOT_FOUND');
      return await service.reviewerWorkspace(actor(request));
    } catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try {empty.parse(request.query);return await service.routingOptions(actor(request));}
    catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/routing',read,async(request,reply)=>{
    try {
      const query=routingQuery.parse(request.query);
      return await service.listRoutingQueue(actor(request),query.attention==='unassigned',query.attention==='unavailable');
    }
    catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/:caseId',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {caseId}=casePath.parse(request.params);
      const {unitId,description}=submit.parse(request.body);
      const result=await service.submit(actor(request),caseId,unitId,description);
      return reply.code(result.created?201:200).send(result.receipt);
    } catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/:caseId',read,async(request,reply)=>{
    try {empty.parse(request.query);return await service.readResidentReceipt(actor(request),casePath.parse(request.params).caseId);}
    catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/:caseId/update-acknowledgment',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      return await service.readUpdateAcknowledgment(actor(request),casePath.parse(request.params).caseId,level==='user'||level==='manager');
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/:caseId/update-acknowledgment',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const command=z.object({expectedVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),readConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.acknowledgeUpdate(actor(request),casePath.parse(request.params).caseId,command.expectedVersion,command.digest);
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/routing-batch/:requestId',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {requestId}=z.object({requestId:uuid}).strict().parse(request.params);
      const {reviewerId,entries}=z.object({reviewerId:uuid,confirmed:z.literal(true),
        entries:z.array(z.object({id:uuid,expectedVersion:version,expectedReviewerId:uuid.nullable().optional()}).strict()).min(2).max(20)}).strict().parse(request.body);
      return await service.assignReviewerBatch(actor(request),requestId,reviewerId,entries);
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/review-start-batch/:requestId',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {requestId}=z.object({requestId:uuid}).strict().parse(request.params);
      const {entries}=z.object({confirmed:z.literal(true),
        entries:z.array(z.object({id:uuid,expectedVersion:version}).strict()).min(2).max(20)}).strict().parse(request.body);
      return await service.beginReviewBatch(actor(request),requestId,entries);
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/review-progress',write,async(request,reply)=>{
    try{empty.parse(request.query);const {entries}=z.object({confirmed:z.literal(true),entries:z.array(z.object({id:uuid,expectedVersion:version,
      stage:z.enum(['assessing','visit_planning','parts_pending','work_in_progress','verification_pending','clarification_needed'])}).strict()).min(1).max(20)}).strict().parse(request.body);
      return await service.updateRepairProgress(actor(request),entries);
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/:caseId/reviewer',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {expectedVersion,reviewerId}=assignment.parse(request.body);
      return await service.assignReviewer(actor(request),casePath.parse(request.params).caseId,expectedVersion,reviewerId);
    } catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/:caseId/replace-unavailable-reviewer',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const input=z.object({expectedVersion:version,expectedReviewerId:uuid,reviewerId:uuid,confirmed:z.literal(true)}).strict().parse(request.body);
      return await service.assignReviewer(actor(request),casePath.parse(request.params).caseId,input.expectedVersion,input.reviewerId,input.expectedReviewerId);
    }catch(error){return respond(reply,request,error);}
  });
  app.put(base+'/:caseId/return-to-routing',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {expectedVersion}=returnRouting.parse(request.body);
      const result=await service.returnReviewToRouting(actor(request),casePath.parse(request.params).caseId,expectedVersion);
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return respond(reply,request,error);}
  });
  const acceptedNativeReview=z.object({workId:uuid,workVersion:version,workDigest:z.string().regex(/^[a-f0-9]{64}$/),sourceVersion:version,reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),residentStatusOnlyConfirmed:z.literal(true)}).strict();
  app.get(base+'/:caseId/accepted-native-review',read,async(request,reply)=>{try{empty.parse(request.query);return await service.reviewAcceptedOperationalMaintenance(actor(request),casePath.parse(request.params).caseId);}catch(error){return respond(reply,request,error);}});
  app.put(base+'/:caseId/accepted-native-review',write,async(request,reply)=>{try{empty.parse(request.query);const {residentStatusOnlyConfirmed,...input}=acceptedNativeReview.parse(request.body),result=await service.recordAcceptedOperationalMaintenance(actor(request),casePath.parse(request.params).caseId,input);return reply.code(result.created?201:200).send(result.receipt);}catch(error){return respond(reply,request,error);}});
  const operationalWork=z.object({expectedVersion:version,title:z.string().trim().min(4).max(160),description:z.string().trim().min(10).max(2000),category:z.enum(['plumbing','electrical','exterior','grounds','common_area','other']),priority:z.enum(['urgent','standard','planned']),dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),operationalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/:caseId/create-maintenance',write,async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.createOperationalMaintenance(actor(request),casePath.parse(request.params).caseId,operationalWork.parse(request.body));return reply.code(result.created?201:200).send(result.receipt);}catch(error){return respond(reply,request,error);}
  });
  app.post(base+'/:caseId/create-maintenance/recover',read,async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.createOperationalMaintenance(actor(request),casePath.parse(request.params).caseId,operationalWork.parse(request.body),true);return result.receipt;}catch(error){return respond(reply,request,error);}
  });
  app.get(base+'/:caseId/review',read,async(request,reply)=>{
    try {
      empty.parse(request.query);
      // A grant downgraded to module viewer must not retain private evidence.
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      if(level!=='user' && level!=='manager') throw new PropertyCaseError('HOA_CASE_NOT_FOUND');
      return await service.readReview(actor(request),casePath.parse(request.params).caseId);
    }
    catch(error){return respond(reply,request,error);}
  });
  app.patch(base+'/:caseId/review',write,async(request,reply)=>{
    try {
      empty.parse(request.query);
      const {expectedVersion,status,residentUpdate,internalNote,followupReview}=review.parse(request.body);
      return await service.updateReview(actor(request),casePath.parse(request.params).caseId,expectedVersion,status,residentUpdate,internalNote,
        {enabled:options.followups===true,reviewedDigest:followupReview?.digest});
    } catch(error){return respond(reply,request,error);}
  });
}
