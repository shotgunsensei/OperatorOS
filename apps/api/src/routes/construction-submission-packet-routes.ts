import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {collectionCommand,readPacketCollection,writePacketCollection,listMyPacketCollection,collectionReviewGroupCommand,listPacketCollectionReview,applyPacketCollectionReview,freezeSubmissionReadiness,listMissingReferenceWork,reviewMissingReferences,applyMissingReferences,getSubmissionDesk,logActualSubmission,saveSubmissionDraft,SubmissionPacketError,recordSubmissionDeficiency,verifySubmissionResponse,getJurisdictionLibrary,saveJurisdictionTemplate,applyJurisdictionTemplate,recordSubmissionSourceReview,listTemplateBatchCandidates,previewTemplateBatch,applyTemplateBatch,readTemplateBatch,listReadyTemplateCandidates,previewReadyTemplateBatch,freezeReadyTemplateBatch,readReadyTemplateBatch,deficiencyDraftBasis,deficiencyDraftCommand,reviewDeficiencyDraftCorrection,applyDeficiencyDraftCorrection,readDeficiencyDraftCorrection} from '../lib/industry/construction-submission-packets.js';

const base='/v1/modules/permit-warranty/projects/:projectId/permits/:permitId/submission-packets';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const path=z.object({projectId:uuid,permitId:uuid}).strict();
const receiptPath=path.extend({id:uuid});
const empty=z.object({}).strict();
const index=z.object({before:z.string().regex(/^[1-9][0-9]{0,14}$/).transform(Number).optional()}).strict();
const checklist=z.object({expectedVersion:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),requirements:z.array(z.object({
  label:z.string().trim().min(1).max(160),reference:z.string().trim().max(240),
}).strict()).min(1).max(14)}).strict();
const freeze=z.object({requestId:uuid,reviewToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const parsed=new Date(s+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===s;
});
const receipt=z.object({requestId:uuid,externalReference:z.string().trim().min(2).max(240),
  submittedOn:date,method:z.enum(['authority_portal','in_person','mail','other'])}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_SUBMISSION_REQUEST_INVALID',error:'Check the permit packet request.'});
const hidden=(reply:FastifyReply)=>reply.code(404).send({code:'PERMIT_SUBMISSION_PACKET_NOT_FOUND',error:'Permit or submission packet not found.'});
function failure(reply:FastifyReply,e:unknown){
  if(!(e instanceof SubmissionPacketError))throw e;
  return reply.code(e.status).send({code:'PERMIT_SUBMISSION_PACKET_REJECTED',error:e.message});
}
export function registerConstructionSubmissionRoutes(app:FastifyInstance,manager:(request:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')],write=[...read,requireTenantModuleWriteAccess];
  const scope=(request:FastifyRequest,p:z.output<typeof path>)=>{
    const actor=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {...p,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};
  };
  const sha=z.string().regex(/^[a-f0-9]{64}$/),version=z.number().int().nonnegative();
  const templateBasis=z.object({templateId:uuid,templateVersion:version.min(1),templateDigest:sha}).strict();
  const templateBatch=templateBasis.extend({permits:z.array(z.object({projectId:uuid,permitId:uuid,permitVersion:version.min(1),draftVersion:version}).strict()).min(2).max(20)}).strict();
  const readyBatch=templateBasis.extend({permits:z.array(z.object({projectId:uuid,permitId:uuid,permitVersion:version.min(1),draftVersion:version.min(1),reviewToken:sha,sourceReviewId:uuid,sourceDigest:sha}).strict()).min(2).max(20)}).strict();
  const missingBase='/v1/modules/permit-warranty/packet-missing-reference-work';
  const missingInput=z.object({requestId:uuid,permits:z.array(path.extend({permitVersion:version.min(1),draftVersion:version.min(1),bindings:z.array(z.object({label:z.string().trim().min(1).max(160),evidenceId:uuid,evidenceVersion:version.min(1)}).strict()).min(1).max(14)}).strict()).min(1).max(20)}).strict();
  const currentManager=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  const myCollection='/v1/modules/permit-warranty/my-packet-reference-work';
  app.get(myCollection,{onRequest:noStore,preHandler:read},async(r,reply)=>{if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);if(!empty.safeParse(r.query).success)return invalid(reply);try{return await listMyPacketCollection(scope(r,{projectId:'',permitId:''}));}catch(e){return failure(reply,e);}});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/reference-collection',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);const p=path.safeParse(r.params),c=method==='POST'?collectionCommand.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const audience={...scope(r,p.data),manager:currentManager(r)};try{return c?.success?await writePacketCollection(audience,c.data):await readPacketCollection(audience);}catch(e){return failure(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:'/v1/modules/permit-warranty/packet-reference-review-workday',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:32768}:{}),handler:async(r,reply)=>{
   if(!currentManager(r))return hidden(reply);const c=method==='POST'?collectionReviewGroupCommand.safeParse(r.body):undefined;if(!empty.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const audience=scope(r,{projectId:'',permitId:''});try{return c?.success?await applyPacketCollectionReview(audience,c.data):await listPacketCollectionReview(audience);}catch(e){return failure(reply,e);}
  }});
  app.get(missingBase,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!currentManager(r))return hidden(reply);if(!empty.safeParse(r.query).success)return invalid(reply);
   try{return await listMissingReferenceWork(scope(r,{projectId:'',permitId:''}));}catch(e){return failure(reply,e);}
  });
  app.post(missingBase+'/review',{onRequest:noStore,preHandler:read,bodyLimit:65536},async(r,reply)=>{if(!currentManager(r))return hidden(reply);const b=missingInput.safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);
   try{return await reviewMissingReferences(scope(r,{projectId:'',permitId:''}),b.data);}catch(e){return failure(reply,e);}
  });
  app.post(missingBase+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:65536},async(r,reply)=>{if(!currentManager(r))return hidden(reply);const b=z.object({input:missingInput,expectedSha256:sha}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);
   try{const result=await applyMissingReferences(scope(r,{projectId:'',permitId:''}),b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/jurisdiction-library/readiness-candidates',{onRequest:noStore,preHandler:read,bodyLimit:2048},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=templateBasis.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await listReadyTemplateCandidates(scope(r,p.data),c.data);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/readiness-review',{onRequest:noStore,preHandler:read,bodyLimit:16384},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=readyBatch.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await previewReadyTemplateBatch(scope(r,p.data),c.data);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/readiness-freeze',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=z.object({input:readyBatch,requestId:uuid,expectedSha256:sha,confirmedInternalReadiness:z.literal(true)}).strict().safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await freezeReadyTemplateBatch(scope(r,p.data),c.data.input,c.data.requestId,c.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(base+'/jurisdiction-library/readiness-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await readReadyTemplateBatch(scope(r,p.data),p.data.requestId);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/batch-candidates',{onRequest:noStore,preHandler:read,bodyLimit:2048},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=templateBasis.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await listTemplateBatchCandidates(scope(r,p.data),c.data);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/batch-review',{onRequest:noStore,preHandler:read,bodyLimit:8192},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=templateBatch.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await previewTemplateBatch(scope(r,p.data),c.data);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/batch-apply',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=z.object({input:templateBatch,requestId:uuid,expectedSha256:sha,confirmedInternalDrafts:z.literal(true)}).strict().safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await applyTemplateBatch(scope(r,p.data),c.data.input,c.data.requestId,c.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(base+'/jurisdiction-library/batch-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await readTemplateBatch(scope(r,p.data),p.data.requestId);}catch(e){return failure(reply,e);}});
  app.get(base+'/jurisdiction-library',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await getJurisdictionLibrary(scope(r,p.data));}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=z.object({requestId:uuid,templateId:uuid.nullable(),expectedVersion:version,title:z.string().trim().min(2).max(160),labels:z.array(z.string().trim().min(1).max(160)).min(1).max(14)}).strict().safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await saveJurisdictionTemplate(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.post(base+'/jurisdiction-library/apply',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=z.object({requestId:uuid,templateId:uuid,templateVersion:version.min(1),templateDigest:sha,expectedDraftVersion:version}).strict().safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await applyJurisdictionTemplate(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.post(base+'/source-review',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{if(!manager(r))return hidden(reply);const p=path.safeParse(r.params),c=z.object({requestId:uuid,reviewToken:sha,checks:z.array(z.object({label:z.string().trim().min(1).max(160),reference:z.string().trim().min(1).max(240),kind:z.enum(['recorded_job_reference','reviewed_external_reference']),evidenceId:uuid.nullable(),evidenceVersion:version.min(1).nullable(),reviewed:z.literal(true)}).strict()).min(1).max(14)}).strict().safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await recordSubmissionSourceReview(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=path.safeParse(r.params),q=index.safeParse(r.query);
    if(!p.success||!q.success)return invalid(reply);
    try{return reply.send(await getSubmissionDesk(scope(r,p.data),q.data.before));}catch(e){return failure(reply,e);}
  });
  app.put(base+'/draft',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=path.safeParse(r.params),c=checklist.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({review:await saveSubmissionDraft(scope(r,p.data),c.data)});}catch(e){return failure(reply,e);}
  });
  app.post(base+'/ready',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=path.safeParse(r.params),c=freeze.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{const result=await freezeSubmissionReadiness(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/receipt',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=receiptPath.safeParse(r.params),c=receipt.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{const {id,...parent}=p.data;const result=await logActualSubmission(scope(r,parent),id,c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/deficiencies',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=receiptPath.safeParse(r.params);
    const digest=z.string().regex(/^[a-f0-9]{64}$/),details=z.object({requestId:uuid,digest,receiptId:uuid});
    const c=z.discriminatedUnion('action',[
      details.extend({action:z.literal('report'),requirementIndex:z.number().int().min(0).max(13),reportedOn:date,
        deficiency:z.enum(['missing','unusable']),reference:z.string().trim().min(2).max(120)}).strict(),
      details.extend({action:z.literal('record_response'),findingId:uuid,successorId:uuid,successorDigest:digest,successorReceiptId:uuid}).strict(),
    ]).safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data;
      const result=await recordSubmissionDeficiency(scope(r,parent),id,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  const correctionPath=base+'/:id/deficiencies/:findingId/correct-draft';
  app.post(correctionPath+'/review',{onRequest:noStore,preHandler:read,bodyLimit:1024},async(r,reply)=>{if(!currentManager(r))return hidden(reply);const p=receiptPath.extend({findingId:uuid}).safeParse(r.params),c=deficiencyDraftBasis.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const {id,findingId,...parent}=p.data;return await reviewDeficiencyDraftCorrection(scope(r,parent),id,findingId,c.data);}catch(e){return failure(reply,e);}});
  app.post(correctionPath,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!currentManager(r))return hidden(reply);const p=receiptPath.extend({findingId:uuid}).safeParse(r.params),c=deficiencyDraftCommand.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{const {id,findingId,...parent}=p.data;return await applyDeficiencyDraftCorrection(scope(r,parent),id,findingId,c.data);}catch(e){return failure(reply,e);}});
  app.get(correctionPath+'/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!currentManager(r))return hidden(reply);const p=receiptPath.extend({findingId:uuid,requestId:uuid}).safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{const {id,findingId,requestId,...parent}=p.data;return await readDeficiencyDraftCorrection(scope(r,parent),id,findingId,requestId);}catch(e){return failure(reply,e);}});
  app.post(base+'/:id/deficiencies/:findingId/verify-response',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=receiptPath.extend({findingId:uuid}).safeParse(r.params),digest=z.string().regex(/^[a-f0-9]{64}$/);
    const c=z.object({requestId:uuid,digest,receiptId:uuid,responseId:uuid,successorDigest:digest,successorReceiptId:uuid}).strict().safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,findingId,...parent}=p.data;
      const result=await verifySubmissionResponse(scope(r,parent),id,findingId,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
}
