import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {commandConstructionCorrection,captureAndSubmitCorrection,captureAndSubmitCorrectionGroup,readCorrectionCaptureGroup,CorrectionError,getConstructionCorrectionFile,listConstructionStagedCorrectionFiles,listConstructionCorrections,listMyCorrectionWork,listManagerCorrectionReviewWork,listCorrectionTeam,stageConstructionCorrectionFile,retryConstructionCorrectionFileScan} from '../lib/industry/construction-correction-store.js';

import {getAttachmentServiceStatus} from '../lib/shared-attachments.js';
import {configuredPrivateProofPolicy,privateProofPolicyForTenant} from '../lib/industry/construction-private-proof-policy.js';
import {parsePrivateCorrectionFile,privateCorrectionFileBodyLimit,PrivateCorrectionFileInputError} from '../lib/industry/construction-private-correction-file.js';

const base='/v1/modules/permit-warranty/projects/:projectId/inspection-corrections';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const change=project.extend({id:uuid});
const assign=z.object({action:z.literal('assign'),failureId:uuid,assigneeId:uuid,instructions:z.string().trim().min(1).max(750)}).strict();
const version=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const privateFileSelection=z.object({id:uuid,attachmentVersion:version.max(2_147_483_647),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const update=z.discriminatedUnion('action',[
  z.object({action:z.literal('reassign'),requestId:uuid,expectedVersion:version,expectedAssigneeId:uuid,
    assigneeId:uuid,reason:z.string().trim().min(6).max(200)}).strict(),
  z.object({action:z.literal('return'),requestId:uuid,expectedVersion:version,expectedEvidenceId:uuid,expectedEvidenceVersion:version,
    reason:z.string().trim().min(6).max(400)}).strict(),
  z.object({action:z.literal('submit'),expectedVersion:version,evidenceId:uuid,privateFile:privateFileSelection.optional()}).strict(),
  z.object({action:z.literal('verify'),expectedVersion:version,reinspectionId:uuid}).strict(),
]);
function failure(reply:FastifyReply,error:unknown) {
  if(!(error instanceof CorrectionError))return reply.code(500).send({code:'INSPECTION_CORRECTION_UNAVAILABLE',error:'The exact correction could not be verified.'});
  return reply.code(error.status).send({code:'INSPECTION_CORRECTION_REJECTED',error:error.message});
}
const query=z.object({}).strict();
const filePath=change.extend({fileId:uuid});
const proofQuery=z.object({
  revision:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().max(2_147_483_647)),
  sha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const downloadNames:Readonly<Record<string,string>>={
  'application/pdf':'inspection-proof.pdf','image/png':'inspection-proof.png','image/jpeg':'inspection-proof.jpg',
};
const bad=(reply:FastifyReply)=>reply.code(400).send({code:'INSPECTION_CORRECTION_INVALID',error:'Check the correction request.'});
const onRequest=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};

export function constructionPrivateProofAccess(options:{privateFilePilotTenantId?:string}={}){
  // The explicit pilot option exists for disposable signed tests only.
  const pilot=process.env.NODE_ENV==='test'&&process.env.APP_ENV!=='production'
    ? uuid.safeParse(options.privateFilePilotTenantId) : uuid.safeParse(undefined);
  // Recheck the exact policy for each operation. Revoking a tenant or removing
  // service/retention configuration withdraws access, not the stored bytes.
  const retentionForTenant=(tenantId:string)=>pilot.success&&pilot.data===tenantId?30:
    privateProofPolicyForTenant(configuredPrivateProofPolicy(process.env,getAttachmentServiceStatus()),tenantId);
  const privateFilesAvailable=(tenantId:string)=>retentionForTenant(tenantId)!==null;
  return {retentionForTenant,privateFilesAvailable,mounted:!!(pilot.success||configuredPrivateProofPolicy(process.env,getAttachmentServiceStatus()))};
}

export function registerConstructionCorrectionRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean,
  options:{privateFilePilotTenantId?:string}={}) {
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')];
  const write=[...read,requireTenantModuleWriteAccess];
  const {retentionForTenant,privateFilesAvailable,mounted}=constructionPrivateProofAccess(options);
  const unavailable=(reply:FastifyReply)=>reply.code(404).send({code:'PRIVATE_FILE_UNAVAILABLE',error:'Current private proof file not available.'});
  const scope=(r:FastifyRequest,projectId:string)=>{
    const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
    return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(r),projectId};
  };
  // Register nowhere absent an approved explicit runtime configuration or an
  // isolated test registration. Enabling the feature requires a controlled restart.
  if(mounted){
    const privateFile=base+'/:id/private-files';
    app.get(privateFile,{onRequest,preHandler:write},async(r,reply)=>{
      const p=change.safeParse(r.params),q=z.object({revision:proofQuery.shape.revision}).strict().safeParse(r.query);
      if(!p.success||!q.success)return bad(reply);
      try{
        const audience=scope(r,p.data.projectId);
        if(!privateFilesAvailable(audience.tenantId))return unavailable(reply);
        return reply.send({files:await listConstructionStagedCorrectionFiles(audience,p.data.id,q.data.revision)});
      }catch(err){return failure(reply,err);}
    });
    app.post(privateFile,{onRequest,preHandler:write,bodyLimit:privateCorrectionFileBodyLimit},async(r,reply)=>{
      const p=change.safeParse(r.params);
      if(!p.success||!query.safeParse(r.query).success)return bad(reply);
      try{
        const audience=scope(r,p.data.projectId);
        const retentionDays=retentionForTenant(audience.tenantId);
        if(retentionDays===null)return unavailable(reply);
        const result=await stageConstructionCorrectionFile(audience,p.data.id,parsePrivateCorrectionFile(r.body),retentionDays);
        return reply.code(result.duplicate?200:201).send(result);
      }catch(err){
        if(err instanceof PrivateCorrectionFileInputError)return reply.code(400).send({code:'PRIVATE_FILE_INPUT_INVALID',error:err.message});
        return failure(reply,err);
      }
    });
    app.post(privateFile+'/:fileId/retry-scan',{onRequest,preHandler:write,bodyLimit:256},async(r,reply)=>{
      const p=filePath.safeParse(r.params),q=proofQuery.safeParse(r.query);
      const b=z.object({attachmentVersion:version.max(2_147_483_647)}).strict().safeParse(r.body);
      if(!p.success||!q.success||!b.success)return bad(reply);
      try{
        const audience=scope(r,p.data.projectId);
        if(!privateFilesAvailable(audience.tenantId))return unavailable(reply);
        return reply.code(202).send(await retryConstructionCorrectionFileScan(audience,p.data.id,q.data.revision,
          p.data.fileId,q.data.sha256,b.data.attachmentVersion));
      }catch(err){return failure(reply,err);}
    });
    for(const mode of ['status','download'] as const){
      app.get(privateFile+'/:fileId/'+mode,{onRequest,preHandler:write},async(r,reply)=>{
        const p=filePath.safeParse(r.params),q=proofQuery.safeParse(r.query);
        if(!p.success||!q.success)return bad(reply);
        try{
          const audience=scope(r,p.data.projectId);
          if(!privateFilesAvailable(audience.tenantId))return unavailable(reply);
          const result=await getConstructionCorrectionFile(audience,p.data.id,q.data.revision,p.data.fileId,q.data.sha256,mode==='status');
          if(mode==='status')return reply.send({file:result.file});
          const name=downloadNames[result.file.mimeType];
          if(!result.content||!name)return unavailable(reply);
          return reply.type(result.file.mimeType).header('Content-Disposition',`attachment; filename="${name}"`)
            .header('X-Content-Type-Options','nosniff').send(result.content);
        }catch(err){return failure(reply,err);}
      });
    }
  }
  app.get('/v1/modules/permit-warranty/correction-review-work',{onRequest,preHandler:read},async(r,reply)=>{
    const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string;viaPlatformRole:boolean}};
    if(!manager(r)||actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent correction review unavailable.'});
    if(!query.safeParse(r.query).success)return bad(reply);
    try{return await listManagerCorrectionReviewWork(actor.tenantContext.tenantId,actor.user.id);}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/permit-warranty/my-correction-work',{onRequest,preHandler:read},async(r,reply)=>{
    const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string;viaPlatformRole:boolean}};
    if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned correction work unavailable.'});
    if(!query.safeParse(r.query).success)return bad(reply);
    try{return await listMyCorrectionWork(actor.tenantContext.tenantId,actor.user.id);}catch(e){return failure(reply,e);}
  });
  app.get(base,{onRequest,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return bad(reply);
    try{
      const audience=scope(r,p.data.projectId);
      return reply.send({records:await listConstructionCorrections(audience),capabilities:{manager:audience.manager,...(privateFilesAvailable(audience.tenantId)?{privateFiles:true}:{})}});
    }
    catch(err){return failure(reply,err);}
  });
  app.get(base+'/team',{onRequest,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return bad(reply);
    try{return reply.send({team:await listCorrectionTeam(scope(r,p.data.projectId))});}
    catch(err){return failure(reply,err);}
  });
  app.post(base,{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),b=assign.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return bad(reply);
    try{return reply.code(201).send({record:await commandConstructionCorrection(scope(r,p.data.projectId),undefined,b.data)});}
    catch(err){return failure(reply,err);}
  });
  const observedDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
  const actualReference=z.object({requestId:uuid,expectedVersion:version,inspectionId:uuid,failureId:uuid,title:z.string().trim().min(2).max(160),category:z.enum(['photo_reference','report_reference','correction']),observed:observedDay,reference:z.string().trim().min(2).max(240),observation:z.string().trim().min(6).max(750),confirmedActualReference:z.literal(true)}).strict();
  const captureGroup='/v1/modules/permit-warranty/my-correction-work/capture-group';
  const captureBatch=z.object({requestId:uuid,items:z.array(change.extend({capture:actualReference.omit({confirmedActualReference:true})}).strict()).min(2).max(12),confirmedActualReferences:z.literal(true)}).strict();
  app.post(captureGroup,{onRequest,preHandler:write,bodyLimit:32768},async(r,reply)=>{const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string;viaPlatformRole:boolean}};if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned correction unavailable.'});const b=captureBatch.safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return bad(reply);try{const {confirmedActualReferences:_,...input}=b.data,result=await captureAndSubmitCorrectionGroup(actor.tenantContext.tenantId,actor.user.id,input);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(captureGroup+'/receipts/:requestId',{onRequest,preHandler:read},async(r,reply)=>{const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string;viaPlatformRole:boolean}};if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned correction unavailable.'});const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return bad(reply);try{return await readCorrectionCaptureGroup(actor.tenantContext.tenantId,actor.user.id,p.data.requestId);}catch(e){return failure(reply,e);}});
  app.post(base+'/:id/capture-and-submit',{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=change.safeParse(r.params),b=actualReference.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return bad(reply);
    const audience=scope(r,p.data.projectId);if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned correction unavailable.'});
    try{const {confirmedActualReference:_,...c}=b.data,result=await captureAndSubmitCorrection(audience,p.data.id,c);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.patch(base+'/:id',{onRequest,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const p=change.safeParse(r.params),b=update.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return bad(reply);
    const audience=scope(r,p.data.projectId);
    if(b.data.action==='submit'&&b.data.privateFile&&!privateFilesAvailable(audience.tenantId))return bad(reply);
    try{return reply.send({record:await commandConstructionCorrection(audience,p.data.id,b.data,{privateFilesAvailable:privateFilesAvailable(audience.tenantId)})});}
    catch(err){return failure(reply,err);}
  });
}
