import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyVendorWorkService,vendorDirectoryInput,vendorScopeCorrectionInput} from '../lib/industry/property-vendor-work.js';
import {vendorRoutingHoldInput} from '../lib/industry/property-vendor-routing-hold.js';

const base='/v1/modules/'+slug+'/vendor-work';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({jobId:uuid}).strict();
const empty=z.object({}).strict();
const text=z.string().trim().min(10).max(1500);
const dispatch=z.object({unitId:uuid,vendorId:uuid,instructions:text}).strict();
const completion=z.object({proof:text}).strict();
const acceptance=z.object({proofDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_VENDOR_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_VENDOR_CONFLICT',error:'Refresh and check the work state.'});
    return reply.code(404).send({code:'HOA_VENDOR_NOT_FOUND',error:'Work assignment not found.'});
  }
  request.log.error('HOA vendor work operation failed');
  return reply.code(503).send({code:'HOA_VENDOR_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyVendorWorkRoutes(app:FastifyInstance,service=propertyVendorWorkService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/mine',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      if(level!=='user'&&level!=='manager')throw new PropertyCaseError('HOA_CASE_NOT_FOUND');
      return await service.assigned(actor(request));
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/routing',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.queue(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/directory/:vendorId',read,async(request,reply)=>{
    try{empty.parse(request.query);const {vendorId}=z.object({vendorId:uuid}).strict().parse(request.params);
      return await service.directory(actor(request),vendorId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/directory/:vendorId/routing-hold',write,async(request,reply)=>{
    try{empty.parse(request.query);const {vendorId}=z.object({vendorId:uuid}).strict().parse(request.params);return await service.saveRoutingHold(actor(request),vendorId,vendorRoutingHoldInput.parse(request.body));}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/directory/:vendorId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {vendorId}=z.object({vendorId:uuid}).strict().parse(request.params);
      const {expectedVersion,profile}=z.object({expectedVersion:z.number().int().min(0).max(2147483646),profile:vendorDirectoryInput}).strict().parse(request.body);
      return await service.saveDirectory(actor(request),vendorId,expectedVersion,profile);}
    catch(error){return sendError(reply,request,error);}
  });
  const directoryBatch=z.object({entries:z.array(z.object({vendorId:uuid,profile:vendorDirectoryInput}).strict()).min(2).max(10),verifiedEachContact:z.literal(true)}).strict();
  const directoryBatchPath=z.object({requestId:uuid}).strict();
  app.put(base+'/directory-intake-batches/:requestId',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=directoryBatch.parse(request.body),{requestId}=directoryBatchPath.parse(request.params);
      const result=await service.intakeDirectoryBatch(actor(request),requestId,p.entries);return reply.code(result.created?201:200).send({requestId:result.requestId,cards:result.cards});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/directory-intake-batches/:requestId/recover',{...read,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const p=directoryBatch.parse(request.body),{requestId}=directoryBatchPath.parse(request.params);
      const result=await service.intakeDirectoryBatch(actor(request),requestId,p.entries,true);return {requestId:result.requestId,cards:result.cards};}
    catch(error){return sendError(reply,request,error);}
  });
  const dispatchGroup=z.object({vendorId:uuid,instructions:text,units:z.array(z.object({unitId:uuid,jobId:uuid}).strict()).min(2).max(8),eachUnitReviewed:z.literal(true)}).strict();
  const dispatchGroupPath=z.object({requestId:uuid}).strict();
  app.put(base+'/dispatch-cohorts/:requestId',{...write,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);const input=dispatchGroup.parse(request.body);const result=await service.dispatchCohort(actor(request),dispatchGroupPath.parse(request.params).requestId,input);
      return reply.code(result.created?201:200).send({work:result.work});}catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/dispatch-cohorts/:requestId/recover',{...read,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.dispatchCohort(actor(request),dispatchGroupPath.parse(request.params).requestId,dispatchGroup.parse(request.body),true);
      return {work:result.work};}catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {unitId,vendorId,instructions}=dispatch.parse(request.body);
      const result=await service.dispatch(actor(request),path.parse(request.params).jobId,unitId,vendorId,instructions);
      return reply.code(result.created?201:200).send(result.work);
    }catch(error){return sendError(reply,request,error);}
  });
  const progress=z.object({basis:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,previousDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),stage:z.enum(['working','parts_pending','site_blocked','verification_pending']),note:z.string().trim().min(5).max(600),observedConfirmed:z.literal(true)}).strict();
  app.get(base+'/:jobId/progress',read,async(request,reply)=>{try{empty.parse(request.query);return await service.readProgress(actor(request),path.parse(request.params).jobId);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:jobId/progress',write,async(request,reply)=>{try{empty.parse(request.query);const {observedConfirmed,...command}=progress.parse(request.body),result=await service.recordProgress(actor(request),path.parse(request.params).jobId,command);return reply.code(result.created?201:200).send(result.event);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:jobId/progress/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {observedConfirmed,...command}=progress.parse(request.body),result=await service.recordProgress(actor(request),path.parse(request.params).jobId,command,true);return result.event;}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:jobId/proof',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      return await service.submitProof(actor(request),path.parse(request.params).jobId,completion.parse(request.body).proof);
    }catch(error){return sendError(reply,request,error);}
  });
  const correction=z.object({proofDigest:z.string().regex(/^[a-f0-9]{64}$/),instructions:text,internalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/:jobId/return-proof',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=correction.parse(request.body);const result=await service.returnProof(actor(request),path.parse(request.params).jobId,input.proofDigest,input.instructions);return reply.code(result.created?201:200).send({prior:result.prior,replacement:result.replacement});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/:jobId/return-proof/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);const input=correction.parse(request.body);const result=await service.recoverReturnedProof(actor(request),path.parse(request.params).jobId,input.proofDigest,input.instructions);return {prior:result.prior,replacement:result.replacement};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId/correct-unstarted-scope',write,async(request,reply)=>{try{empty.parse(request.query);const {created,...result}=await service.correctUnstartedScope(actor(request),path.parse(request.params).jobId,vendorScopeCorrectionInput.parse(request.body));return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:jobId/correct-unstarted-scope/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {created:_created,...result}=await service.correctUnstartedScope(actor(request),path.parse(request.params).jobId,vendorScopeCorrectionInput.parse(request.body),true);return result;}catch(error){return sendError(reply,request,error);}});
  const correctionCohort=z.object({reviewedWork:z.array(z.object({jobId:uuid,proofDigest:correction.shape.proofDigest,instructions:text}).strict()).min(2).max(8),eachProofReviewed:z.literal(true),internalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/correction-cohort',{...write,bodyLimit:65536},async(request,reply)=>{
    try{empty.parse(request.query);const p=correctionCohort.parse(request.body);const result=await service.returnProofCohort(actor(request),p.reviewedWork);return reply.code(result.created?201:200).send({corrections:result.corrections});}catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/correction-cohort/recover',{...read,bodyLimit:65536},async(request,reply)=>{
    try{empty.parse(request.query);const p=correctionCohort.parse(request.body);const result=await service.returnProofCohort(actor(request),p.reviewedWork,true);return {corrections:result.corrections};}catch(error){return sendError(reply,request,error);}
  });
  const cohort=z.object({reviewedWork:z.array(z.object({jobId:uuid,proofDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(2).max(10),eachProofReviewed:z.literal(true)}).strict();
  app.put(base+'/acceptance-cohort',write,async(request,reply)=>{
    try{empty.parse(request.query);const p=cohort.parse(request.body);const result=await service.acceptReviewedCohort(actor(request),p.reviewedWork);
      return reply.code(result.created?201:200).send({work:result.work});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/acceptance-cohort/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);const p=cohort.parse(request.body);const result=await service.acceptReviewedCohort(actor(request),p.reviewedWork,true);return {work:result.work};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId/accept',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {proofDigest}=acceptance.parse(request.body);
      // Old internal callers may still omit the digest. The desk sends it.
      return await service.accept(actor(request),path.parse(request.params).jobId,proofDigest);
    }catch(error){return sendError(reply,request,error);}
  });
  const revokeCohort=z.object({reviewedWork:z.array(z.object({jobId:uuid,assignmentDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(2).max(10),confirmed:z.literal(true)}).strict();
  app.put(base+'/revocation-cohorts/:requestId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {requestId}=z.object({requestId:uuid}).strict().parse(request.params),p=revokeCohort.parse(request.body),r=await service.revokeUnstartedCohort(actor(request),requestId,p.reviewedWork);return reply.code(r.created?201:200).send({requestId:r.requestId,work:r.work});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/revocation-cohorts/:requestId/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);const {requestId}=z.object({requestId:uuid}).strict().parse(request.params),p=revokeCohort.parse(request.body),r=await service.revokeUnstartedCohort(actor(request),requestId,p.reviewedWork,true);return {requestId:r.requestId,work:r.work};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId/revoke',write,async(request,reply)=>{
    try{
      empty.parse(request.query);empty.parse(request.body);
      return await service.revoke(actor(request),path.parse(request.params).jobId);
    }catch(error){return sendError(reply,request,error);}
  });
}
