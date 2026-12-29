import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyPreventiveWorkOrderMounted} from '../lib/industry/property-preventive-work-order-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyPreventiveService} from '../lib/industry/property-preventive.js';

const base='/v1/modules/'+slug+'/preventive-maintenance';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({planId:uuid}).strict();
const occurrence=z.object({planId:uuid,dueOn:dateOnly()}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const create=z.object({unitId:uuid,assetLabel:z.string().trim().min(2).max(100),
  checkScope:z.string().trim().min(8).max(1000),intervalDays:z.number().int().min(1).max(366),firstDue:dateOnly()}).strict();
const cohort=z.object({unitId:uuid,plans:z.array(create.omit({unitId:true}).extend({id:uuid}).strict()).min(2).max(12),
  separateSchedulesConfirmed:z.literal(true)}).strict().refine(value=>new Set(value.plans.map(plan=>plan.id)).size===value.plans.length&&
    new Set(value.plans.map(plan=>JSON.stringify([plan.assetLabel,plan.checkScope,plan.intervalDays,plan.firstDue]))).size===value.plans.length);
const fieldCohort=z.object({inspectionsPerformedConfirmed:z.literal(true),items:z.array(create.extend({id:uuid,dueOn:dateOnly(),observation:z.string().trim().min(8).max(1500)}).strict()).min(2).max(8)}).strict()
  .refine(value=>new Set(value.items.map(item=>item.id)).size===value.items.length);
const completion=z.object({observation:z.string().trim().min(8).max(1500)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_PREVENTIVE_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_PREVENTIVE_CONFLICT',error:'Refresh and check the work state.'});
    return reply.code(404).send({code:'HOA_PREVENTIVE_NOT_FOUND',error:'Inspection schedule not found.'});
  }
  request.log.error('HOA preventive maintenance operation failed');
  return reply.code(503).send({code:'HOA_PREVENTIVE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyPreventiveRoutes(app:FastifyInstance,service=propertyPreventiveService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const result=await service.queue(actor(request));
      return isPropertyPreventiveWorkOrderMounted(app)?{...result,workOrderPilotAvailable:true as const}:result;
    }
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:planId/completions',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.history(actor(request),path.parse(request.params).planId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/field-inspection-cohort',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const input=fieldCohort.parse(request.body);const result=await service.completeFieldCohort(actor(request),input.items);
      return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/schedule-cohort',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const input=cohort.parse(request.body);const result=await service.createCohort(actor(request),input.unitId,input.plans);
      return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:planId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const result=await service.create(actor(request),path.parse(request.params).planId,create.parse(request.body));
      return reply.code(result.created?201:200).send(result.plan);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:planId/completions/:dueOn',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {planId,dueOn}=occurrence.parse(request.params);
      const result=await service.complete(actor(request),planId,dueOn,completion.parse(request.body).observation);
      return reply.code(result.created?201:200).send({check:result.check,plan:result.plan});
    }catch(error){return sendError(reply,request,error);}
  });
}
