import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {changePunch,createPunch,listPunch,PunchError} from '../lib/industry/construction-punch-list.js';

const base='/v1/modules/permit-warranty/projects/:projectId/punch-list';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const item=project.extend({id:uuid});
const queries=z.object({}).strict();
const create=z.object({requestId:uuid,title:z.string().trim().min(2).max(160),location:z.string().trim().min(1).max(180),
  trade:z.string().trim().min(1).max(120),assigneeId:uuid,beforeEvidenceId:uuid,instructions:z.string().trim().min(1).max(750)}).strict();
const revision=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const change=z.discriminatedUnion('action',[
  z.object({action:z.literal('reassign'),expectedVersion:revision,expectedAssigneeId:uuid,assigneeId:uuid,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('reopen'),expectedVersion:revision,expectedAcceptanceId:uuid,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('submit'),expectedVersion:revision,afterEvidenceId:uuid}).strict(),
  z.object({action:z.literal('accept'),expectedVersion:revision,acceptance:z.string().trim().min(1).max(750)}).strict(),
  z.object({action:z.literal('return'),expectedVersion:revision,reason:z.string().trim().min(1).max(750)}).strict(),
]);
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_PUNCH_INVALID',error:'Check the punch list request.'});
function failure(reply:FastifyReply,e:unknown) {
  if(!(e instanceof PunchError))throw e;
  return reply.code(e.status).send({code:'PERMIT_PUNCH_REJECTED',error:e.message});
}
export function registerConstructionPunchRoutes(app:FastifyInstance,hasManager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')],write=[...read,requireTenantModuleWriteAccess];
  function scope(r:FastifyRequest,projectId:string){
    const identity=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
    return {tenantId:identity.tenantContext.tenantId,actorId:identity.user.id,manager:hasManager(r),projectId};
  }
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({records:await listPunch(scope(r,p.data.projectId))});}
    catch(e){return failure(reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),c=create.safeParse(r.body);
    if(!p.success||!c.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await createPunch(scope(r,p.data.projectId),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.patch(base+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=item.safeParse(r.params),c=change.safeParse(r.body);
    if(!p.success||!c.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({record:await changePunch(scope(r,p.data.projectId),p.data.id,c.data)});}
    catch(e){return failure(reply,e);}
  });
}
