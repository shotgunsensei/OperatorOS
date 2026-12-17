import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyBudgetPlanService} from '../lib/industry/property-budget-plan.js';

const base='/v1/modules/'+slug+'/governance-budget';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const planPath=z.object({planId:uuid}).strict();
const draftPath=z.object({planId:uuid,draftId:uuid}).strict();
const versionPath=z.object({planId:uuid,revision:z.coerce.number().int().min(1).max(10000)}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const item=z.object({id:uuid,fund:z.enum(['operating','reserve']),direction:z.enum(['planned_inflow','planned_use']),
  category:z.string().trim().min(2).max(100),cents:z.number().int().min(0).max(100000000),assumption:z.string().trim().min(4).max(200).nullable()}).strict();
const draft=z.object({title:z.string().trim().min(4).max(120),startsOn:dateOnly(),endsOn:dateOnly(),
  expectedRevision:z.number().int().min(1).max(9999).nullable(),revisionReason:z.string().trim().min(8).max(300).nullable(),
  items:z.array(item).min(2).max(40),planningOnlyConfirmed:z.literal(true)}).strict().refine(input=>
    input.items.some(i=>i.fund==='operating')&&input.items.some(i=>i.fund==='reserve')
    &&new Set(input.items.map(i=>i.id)).size===input.items.length&&input.startsOn<=input.endsOn
    &&Date.parse(input.endsOn)-Date.parse(input.startsOn)<=370*86400000);
const approve=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),planningOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_BUDGET_PLAN_INVALID',error:'Check the planned period, categories and exact amounts.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_BUDGET_PLAN_CONFLICT',error:'The plan revision changed or the review is not independent.'});
    return reply.code(404).send({code:'HOA_BUDGET_PLAN_NOT_FOUND',error:'Governance plan or draft not found.'});
  }
  request.log.error('HOA governance budget operation failed');
  return reply.code(503).send({code:'HOA_BUDGET_PLAN_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyBudgetPlanRoutes(app:FastifyInstance,service=propertyBudgetPlanService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:49152,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/access',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.access(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.list(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:planId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),planPath.parse(request.params).planId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:planId/revisions/:revision',read,async(request,reply)=>{
    try{
      empty.parse(request.query);const {planId,revision}=versionPath.parse(request.params);
      return await service.readVersion(actor(request),planId,revision);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:planId/drafts/:draftId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {planId,draftId}=draftPath.parse(request.params);
      const result=await service.save(actor(request),planId,draftId,draft.parse(request.body));
      return reply.code(result.created?201:200).send(result.plan);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:planId/revisions/:revision/approve',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {planId,revision}=versionPath.parse(request.params);
      return await service.approve(actor(request),planId,revision,approve.parse(request.body).digest);
    }catch(error){return sendError(reply,request,error);}
  });
}
