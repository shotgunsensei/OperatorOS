import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {commandConstructionCorrection,CorrectionError,deliverWorkerCorrectionAttachment,listConstructionCorrections,listCorrectionTeam,readWorkerCorrectionAttachmentProgress} from '../lib/industry/construction-correction-store.js';

const base='/v1/modules/permit-warranty/projects/:projectId/inspection-corrections';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const change=project.extend({id:uuid});
const workerRevisionPath=change.extend({revision:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(value=>value<=2147483647)});
const assign=z.object({action:z.literal('assign'),failureId:uuid,assigneeId:uuid,instructions:z.string().trim().min(1).max(750)}).strict();
const version=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const update=z.discriminatedUnion('action',[
  z.object({action:z.literal('reassign'),requestId:uuid,expectedVersion:version,expectedAssigneeId:uuid,
    assigneeId:uuid,reason:z.string().trim().min(6).max(200)}).strict(),
  z.object({action:z.literal('return'),requestId:uuid,expectedVersion:version,expectedEvidenceId:uuid,expectedEvidenceVersion:version,
    reason:z.string().trim().min(6).max(400)}).strict(),
  z.object({action:z.literal('submit'),expectedVersion:version,evidenceId:uuid}).strict(),
  z.object({action:z.literal('verify'),expectedVersion:version,reinspectionId:uuid}).strict(),
]);
function failure(reply:FastifyReply,error:unknown) {
  if(!(error instanceof CorrectionError))return reply.code(500).send({code:'INSPECTION_CORRECTION_UNAVAILABLE',error:'The exact correction could not be verified.'});
  return reply.code(error.status).send({code:'INSPECTION_CORRECTION_REJECTED',error:error.message});
}
const query=z.object({}).strict();
const downloadModifiers=['range','if-range','if-match','if-none-match','if-modified-since','if-unmodified-since'] as const;
const bad=(reply:FastifyReply)=>reply.code(400).send({code:'INSPECTION_CORRECTION_INVALID',error:'Check the correction request.'});
const onRequest=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};

export function registerConstructionCorrectionRoutes(
  app:FastifyInstance,
  manager:(r:unknown)=>boolean,
  options:{workerAttachmentProgress?:true;workerAttachmentDelivery?:true}={},
) {
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')];
  const write=[...read,requireTenantModuleWriteAccess];
  const scope=(r:FastifyRequest,projectId:string)=>{
    const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
    return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(r),projectId};
  };
  app.get(base,{onRequest,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return bad(reply);
    try{
      const audience=scope(r,p.data.projectId);
      return reply.send({records:await listConstructionCorrections(audience),capabilities:{manager:audience.manager}});
    }
    catch(err){return failure(reply,err);}
  });
  app.get(base+'/team',{onRequest,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return bad(reply);
    try{return reply.send({team:await listCorrectionTeam(scope(r,p.data.projectId))});}
    catch(err){return failure(reply,err);}
  });
  // The production bootstrap does not opt in. Only the signed test harness
  // registers this no-content route while private file custody is incomplete.
  if(options.workerAttachmentProgress===true){
    app.get(base+'/:id/revisions/:revision/private-file-progress',{
      exposeHeadRoute:false,
      onRequest:async(r,reply)=>{await onRequest(r,reply);reply.header('X-Content-Type-Options','nosniff');},
      preHandler:read,
    },async(r,reply)=>{
      const parsed=workerRevisionPath.safeParse(r.params);
      if(!parsed.success||!query.safeParse(r.query).success)return bad(reply);
      const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
      const {projectId,id,revision}=parsed.data;
      try{
        const result=await readWorkerCorrectionAttachmentProgress({
          tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,projectId,correctionId:id,revision,
        });
        if(!result)return reply.code(404).send({code:'PRIVATE_CORRECTION_PROGRESS_NOT_FOUND',error:'No status is available for this correction.'});
        return reply.send({state:result.state});
      }catch(err){return failure(reply,err);}
    });
  }
  // Explicit test-harness opt-in only. Ordinary bootstrap provides no option
  // that would mount this protected download in the live application.
  if(options.workerAttachmentDelivery===true){
    app.get(base+'/:id/revisions/:revision/private-file-download',{
      exposeHeadRoute:false,
      onRequest:async(r,reply)=>{
        await onRequest(r,reply);
        reply.header('X-Content-Type-Options','nosniff').header('Cross-Origin-Resource-Policy','same-origin');
      },
      preHandler:read,
    },async(r,reply)=>{
      const parsed=workerRevisionPath.safeParse(r.params);
      if(!parsed.success||!query.safeParse(r.query).success||downloadModifiers.some(key=>r.headers[key]!==undefined))return bad(reply);
      const {projectId,id,revision}=parsed.data;
      const actor=scope(r,projectId);
      try{
        const result=await deliverWorkerCorrectionAttachment({
          tenantId:actor.tenantId,actorId:actor.actorId,projectId,correctionId:id,revision,
        });
        if(!result)return reply.code(404).send({code:'PRIVATE_CORRECTION_DELIVERY_NOT_FOUND',error:'No file is available for this correction.'});
        const extension=result.mime==='image/jpeg'?'jpg':'png';
        return reply.type('application/octet-stream')
          .header('Content-Disposition','attachment; filename="correction-proof.'+extension+'"')
          .send(result.content);
      }catch(err){return failure(reply,err);}
    });
  }
  app.post(base,{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),b=assign.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return bad(reply);
    try{return reply.code(201).send({record:await commandConstructionCorrection(scope(r,p.data.projectId),undefined,b.data)});}
    catch(err){return failure(reply,err);}
  });
  app.patch(base+'/:id',{onRequest,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const p=change.safeParse(r.params),b=update.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return bad(reply);
    try{return reply.send({record:await commandConstructionCorrection(scope(r,p.data.projectId),p.data.id,b.data)});}
    catch(err){return failure(reply,err);}
  });
}
