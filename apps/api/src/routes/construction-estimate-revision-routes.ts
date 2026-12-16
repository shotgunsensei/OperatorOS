import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {createEstimateSuccessor,EstimateRevisionError,listEstimateRevisions} from '../lib/industry/construction-estimate-revisions.js';

const slug='permit-warranty';
const path='/v1/modules/'+slug+'/projects/:projectId/estimates/:estimateId/revisions';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const scopePath=z.object({projectId:uuid,estimateId:uuid}).strict();
const query=z.object({}).strict();
const price=z.string().regex(/^(0|[1-9]\d{0,8})$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const date=new Date(s+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===s;
});
const draft=z.object({requestId:uuid,expectedVersion:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),relationship:z.enum(['revision','alternate']),
  title:z.string().trim().min(2).max(160),scope:z.string().trim().min(1).max(1400),laborCents:price,materialCents:price,allowanceCents:price,validThrough:day}).strict();
const noStore=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_ESTIMATE_REVISION_INVALID',error:'Check the estimate revision request.'});
const hidden=(reply:FastifyReply)=>reply.code(404).send({code:'PERMIT_ESTIMATE_REVISION_NOT_FOUND',error:'Project, estimate or revision not found.'});
function failure(reply:FastifyReply,e:unknown){
  if(!(e instanceof EstimateRevisionError))throw e;
  return reply.code(e.status).send({code:'PERMIT_ESTIMATE_REVISION_REJECTED',error:e.message});
}
function scope(request:FastifyRequest,p:z.output<typeof scopePath>){
  const identity=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
  return {...p,tenantId:identity.tenantContext.tenantId,actorId:identity.user.id};
}
export function registerConstructionEstimateRevisionRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  app.get(path,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=scopePath.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listEstimateRevisions(scope(r,p.data)));}catch(e){return failure(reply,e);}
  });
  app.post(path,{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=scopePath.safeParse(r.params),d=draft.safeParse(r.body);
    if(!p.success||!d.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await createEstimateSuccessor(scope(r,p.data),d.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
}
