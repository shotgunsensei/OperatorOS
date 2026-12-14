import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {commandConstructionCorrection,CorrectionError,listConstructionCorrections,listCorrectionTeam} from '../lib/industry/construction-correction-store.js';

const base='/v1/modules/permit-warranty/projects/:projectId/inspection-corrections';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const change=project.extend({id:uuid});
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
const bad=(reply:FastifyReply)=>reply.code(400).send({code:'INSPECTION_CORRECTION_INVALID',error:'Check the correction request.'});
const onRequest=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};

export function registerConstructionCorrectionRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean) {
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
