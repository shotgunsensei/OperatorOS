import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyPolicyRecordsService} from '../lib/industry/property-policy-records.js';

const base='/v1/modules/'+slug+'/policy-records';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const empty=z.object({}).strict();
const docPath=z.object({documentId:uuid}).strict();
const versionPath=z.object({documentId:uuid,versionId:uuid}).strict();
const requestPath=z.object({requestId:uuid}).strict();
const eventPath=z.object({requestId:uuid,eventId:uuid}).strict();
const revision=z.number().int().min(1).max(9999);
const reference=z.string().trim().min(4).max(100).regex(/^[A-Za-z0-9_. -]+$/);
const receiptQuery=z.object({expectedVersion:z.string().regex(/^[1-9]\d{0,3}$/).transform(Number)}).strict();
const record=z.object({title:z.string().trim().min(4).max(120),expectedRevision:revision.nullable(),sourceRef:reference,
  note:z.string().trim().min(8).max(300)}).strict();
const open=z.object({documentId:uuid,revision,digest:z.string().regex(/^[a-f0-9]{64}$/),officerId:uuid,purpose:z.string().trim().min(10).max(600)}).strict();
const batchPath=z.object({batchId:uuid}).strict();
const batch=z.object({documents:z.array(z.object({documentId:uuid,revision,digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(2).max(5),
  officerId:uuid,purpose:z.string().trim().min(10).max(600)}).strict();
const move=z.object({expectedVersion:revision,state:z.enum(['working','closed','withdrawn']),note:z.string().trim().min(5).max(600),
  responseRef:reference.nullable()}).strict();
const transfer=z.object({expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),officerId:uuid,
  reason:z.string().trim().min(8).max(600),closedEventId:uuid.optional(),transferConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_POLICY_RECORDS_INVALID',error:'Check the internal document or request fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_POLICY_RECORDS_CONFLICT',error:'The version or request status changed. Reload before trying again.'});
    return reply.code(404).send({code:'HOA_POLICY_RECORDS_NOT_FOUND',error:'Document or record request not found.'});
  }
  request.log.error('HOA internal policy records operation failed');
  return reply.code(503).send({code:'HOA_POLICY_RECORDS_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyPolicyRecordsRoutes(app:FastifyInstance,service=propertyPolicyRecordsService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.overview(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  const indexRows=z.array(record.omit({expectedRevision:true}).extend({documentId:uuid,versionId:uuid})).min(2).max(8);
  const indexImport=z.object({rows:indexRows,previewDigest:z.string().regex(/^[a-f0-9]{64}$/),sourceConfirmed:z.literal(true)}).strict();
  app.post(base+'/index-import/preview',{...read,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);return await service.previewIndexImport(actor(request),z.object({rows:indexRows}).strict().parse(request.body).rows);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/index-import/:batchId',{...write,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);const input=indexImport.parse(request.body);const {created,...r}=await service.importIndex(actor(request),batchPath.parse(request.params).batchId,input.rows,input.previewDigest);return reply.code(created?201:200).send(r);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/index-import/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{
    try{empty.parse(request.query);const input=indexImport.parse(request.body);const {created:_created,...r}=await service.importIndex(actor(request),batchPath.parse(request.params).batchId,input.rows,input.previewDigest,true);return r;}
    catch(error){return sendError(reply,request,error);}
  });
  const editionRows=z.array(z.object({documentId:uuid,versionId:uuid,expectedRevision:revision,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),sourceRef:reference,note:z.string().trim().min(8).max(300)}).strict()).min(2).max(8);
  const editionCommand=z.object({rows:editionRows,previewDigest:z.string().regex(/^[a-f0-9]{64}$/),eachEditionReviewed:z.literal(true)}).strict();
  app.post(base+'/edition-batches/preview',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);return await service.previewEditions(actor(request),z.object({rows:editionRows}).strict().parse(request.body).rows);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/edition-batches/:batchId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const input=editionCommand.parse(request.body),{created,...r}=await service.supersedeEditions(actor(request),batchPath.parse(request.params).batchId,input.rows,input.previewDigest);return reply.code(created?201:200).send(r);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/edition-batches/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const input=editionCommand.parse(request.body),{created,...r}=await service.supersedeEditions(actor(request),batchPath.parse(request.params).batchId,input.rows,input.previewDigest,true);return r;}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/documents/:documentId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.document(actor(request),docPath.parse(request.params).documentId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/documents/:documentId/versions/:versionId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {documentId,versionId}=versionPath.parse(request.params);
      const result=await service.save(actor(request),documentId,versionId,record.parse(request.body));
      return reply.code(result.created?201:200).send(result.document);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/requests/:requestId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.readRequest(actor(request),requestPath.parse(request.params).requestId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/board-preparation-packet',{...read,bodyLimit:8192},async(request,reply)=>{
    try{
      empty.parse(request.query);
      const input=z.object({entries:z.array(z.object({requestId:uuid,expectedVersion:revision,
        documentDigest:z.string().regex(/^[a-f0-9]{64}$/),closedEventId:uuid}).strict()).min(2).max(5)}).strict().parse(request.body);
      return await service.boardPreparationPacket(actor(request),input.entries);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/requests/:requestId/preparation-targets/:eventId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);
      const p=z.object({expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),expectedSequence:z.number().int().min(0).max(9999),dueOn:z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===v;}),reason:z.string().trim().min(8).max(300),internalTargetConfirmed:z.literal(true)}).strict().parse(request.body);
      const {internalTargetConfirmed,...input}=p,result=await service.setPreparationTarget(actor(request),requestId,eventId,input);return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  const targetBatch=z.object({entries:z.array(z.object({requestId:uuid,eventId:uuid,expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),expectedSequence:z.number().int().min(0).max(9999)}).strict()).min(2).max(8),
    dueOn:z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===v;}),reason:z.string().trim().min(8).max(300),eachInternalTargetConfirmed:z.literal(true)}).strict();
  app.put(base+'/preparation-target-batches/:batchId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=batchPath.parse(request.params),{eachInternalTargetConfirmed,...input}=targetBatch.parse(request.body),{created,...result}=await service.setPreparationTargetBatch(actor(request),batchId,input);return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/preparation-target-batches/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=batchPath.parse(request.params),{eachInternalTargetConfirmed,...input}=targetBatch.parse(request.body),{created,...result}=await service.setPreparationTargetBatch(actor(request),batchId,input,true);return result;}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/requests/:requestId/preparation-receipt',read,async(request,reply)=>{
    try{
      const {expectedVersion}=receiptQuery.parse(request.query);
      return await service.preparationReceipt(actor(request),requestPath.parse(request.params).requestId,expectedVersion);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/requests/:requestId/recall-receipt',read,async(request,reply)=>{
    try{const {expectedVersion}=receiptQuery.parse(request.query);
      return await service.preparedRecallReceipt(actor(request),requestPath.parse(request.params).requestId,expectedVersion);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/requests/:requestId/recalls/:eventId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);
      const input=z.object({expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),closedEventId:uuid,
        reason:z.string().trim().min(8).max(600),recallConfirmed:z.literal(true)}).strict().parse(request.body);
      const result=await service.recallPrepared(actor(request),requestId,eventId,input);
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  const replacement=z.object({expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),latestRevision:revision,latestDigest:z.string().regex(/^[a-f0-9]{64}$/),closedEventId:uuid.optional(),reason:z.string().trim().min(8).max(600),replacementConfirmed:z.literal(true)}).strict();
  app.put(base+'/requests/:requestId/replace-source/:eventId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params),result=await service.replaceRequestSource(actor(request),requestId,eventId,replacement.parse(request.body));return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/requests/:requestId/replace-source/:eventId/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);return (await service.recoverRequestSource(actor(request),requestId,eventId,replacement.parse(request.body))).receipt;}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/requests/:requestId/transfers/:eventId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);
      const result=await service.transferRequest(actor(request),requestId,eventId,transfer.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/requests/:requestId/transfers/:eventId/recover',{...read,bodyLimit:8192},async(request,reply)=>{
    try{empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);
      return (await service.recoverTransfer(actor(request),requestId,eventId,transfer.parse(request.body))).receipt;}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/request-batches/:batchId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {batchId}=batchPath.parse(request.params);
      const result=await service.openBatch(actor(request),batchId,batch.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/requests/:requestId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.open(actor(request),requestPath.parse(request.params).requestId,open.parse(request.body));
      return reply.code(result.created?201:200).send(result.request);
    }catch(error){return sendError(reply,request,error);}
  });
  const startCohort=z.object({entries:z.array(z.object({requestId:uuid,eventId:uuid,expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),note:z.string().trim().min(5).max(600)}).strict()).min(2).max(5),eachSourceReviewed:z.literal(true)}).strict();
  app.put(base+'/preparation-start-cohort',{...write,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);const p=startCohort.parse(request.body);const result=await service.startPreparationCohort(actor(request),p.entries);return reply.code(result.created?201:200).send({receipts:result.receipts});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/preparation-start-cohort/recover',{...read,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);const p=startCohort.parse(request.body);return {receipts:(await service.startPreparationCohort(actor(request),p.entries,true)).receipts};}
    catch(error){return sendError(reply,request,error);}
  });
  const closeCohort=z.object({entries:z.array(z.object({requestId:uuid,eventId:uuid,expectedVersion:revision,documentDigest:z.string().regex(/^[a-f0-9]{64}$/),note:z.string().trim().min(5).max(600),responseRef:reference}).strict()).min(2).max(5),eachPreparationConfirmed:z.literal(true)}).strict();
  app.put(base+'/preparation-closure-cohort',{...write,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);const p=closeCohort.parse(request.body);const result=await service.closePreparationCohort(actor(request),p.entries);return reply.code(result.created?201:200).send({receipts:result.receipts});}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/preparation-closure-cohort/recover',{...read,bodyLimit:24576},async(request,reply)=>{
    try{empty.parse(request.query);const p=closeCohort.parse(request.body);return {receipts:(await service.closePreparationCohort(actor(request),p.entries,true)).receipts};}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/requests/:requestId/events/:eventId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {requestId,eventId}=eventPath.parse(request.params);
      const result=await service.move(actor(request),requestId,eventId,move.parse(request.body));
      return reply.code(result.created?201:200).send({request:result.request,event:result.event});
    }catch(error){return sendError(reply,request,error);}
  });
}
