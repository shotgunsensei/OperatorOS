import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {applyUnitPriceVersion,listUnitPriceSnapshots,listUnitTemplates,saveUnitTemplate,UnitPriceError,viewUnitTemplate} from '../lib/industry/construction-unit-templates.js';

const slug='permit-warranty';
const templates='/v1/modules/'+slug+'/unit-price-templates';
const applies='/v1/modules/'+slug+'/projects/:projectId/estimates/:estimateId/unit-price-snapshots';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const templateId=z.object({id:uuid}).strict();
const estimateId=z.object({projectId:uuid,estimateId:uuid}).strict();
const query=z.object({}).strict();
const versionQuery=z.object({version:z.string().regex(/^(?:[1-9]|10)$/).transform(Number).optional()}).strict();
const line=z.object({label:z.string().trim().min(1).max(120),unit:z.string().trim().min(1).max(40),
  category:z.enum(['labor','material','allowance']),unitPriceCents:z.number().int().min(0).max(999_999_999)}).strict();
const save=z.object({requestId:uuid,title:z.string().trim().min(2).max(160),lines:z.array(line).min(1).max(18)}).strict();
const revise=save.extend({expectedVersion:z.number().int().min(1).max(10)});
const apply=z.object({requestId:uuid,templateId:uuid,templateVersion:z.number().int().min(1).max(10),
  templateSha256:z.string().regex(/^[a-f0-9]{64}$/),expectedEstimateVersion:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  quantitiesMilli:z.array(z.number().int().min(0).max(1_000_000_000)).min(1).max(18)}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_UNIT_PRICE_INVALID',error:'Check the unit-price request.'});
const hidden=(reply:FastifyReply)=>reply.code(404).send({code:'PERMIT_UNIT_PRICE_NOT_FOUND',error:'Estimate, template or snapshot not found.'});
function failure(reply:FastifyReply,e:unknown){
  if(!(e instanceof UnitPriceError))throw e;
  return reply.code(e.status).send({code:'PERMIT_UNIT_PRICE_REJECTED',error:e.message});
}
function actor(request:FastifyRequest){
  const current=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:current.tenantContext.tenantId,actorId:current.user.id};
}
export function registerConstructionUnitPriceRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  app.get(templates,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    if(!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({templates:await listUnitTemplates(actor(r))});}catch(e){return failure(reply,e);}
  });
  app.get(templates+'/:id',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=templateId.safeParse(r.params),q=versionQuery.safeParse(r.query);
    if(!p.success||!q.success)return invalid(reply);
    try{return reply.send(await viewUnitTemplate(actor(r),p.data.id,q.data.version));}catch(e){return failure(reply,e);}
  });
  app.post(templates,{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const b=save.safeParse(r.body);
    if(!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await saveUnitTemplate(actor(r),b.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.post(templates+'/:id/versions',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=templateId.safeParse(r.params),b=revise.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {expectedVersion,...input}=b.data;
      const result=await saveUnitTemplate(actor(r),input,{id:p.data.id,expectedVersion});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.get(applies,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=estimateId.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listUnitPriceSnapshots({...actor(r),...p.data}));}catch(e){return failure(reply,e);}
  });
  app.post(applies,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=estimateId.safeParse(r.params),b=apply.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await applyUnitPriceVersion({...actor(r),...p.data},b.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
}
