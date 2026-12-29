import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyMaintenanceHandoffService} from '../lib/industry/property-maintenance-handoff.js';

const base='/v1/modules/'+slug+'/maintenance-handoffs';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const handoffPath=z.object({handoffId:uuid}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const opening=z.object({caseId:uuid,sourceVersion:z.number().int().min(1).max(100000),sourceDigest:digest,replacesId:uuid.nullable(),
  title:z.string().trim().min(4).max(120),scope:z.string().trim().min(8).max(600),dueOn:dateOnly(),assigneeId:uuid,
  sourceConfirmed:z.literal(true)}).strict();
const evidence=z.object({reference:z.string().trim().min(4).max(100).regex(/^[A-Za-z][A-Za-z0-9_. -]+$/),
  note:z.string().trim().min(8).max(600)}).strict();
const finish=z.object({snapshotDigest:digest,outcome:z.enum(['accepted','superseded']),
  reason:z.string().trim().min(8).max(600),internalOnlyConfirmed:z.literal(true)}).strict();
const correction=z.object({snapshotDigest:digest,scope:z.string().trim().min(8).max(600),dueOn:dateOnly(),assigneeId:uuid.optional(),
  reason:z.string().trim().min(8).max(600),returnConfirmed:z.literal(true)}).strict();
const publication=z.object({sourceVersion:z.number().int().min(1).max(2147483646),snapshotDigest:digest,reviewDigest:digest,
  residentVisibleConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_MAINTENANCE_HANDOFF_INVALID',error:'Check the handoff and evidence fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_MAINTENANCE_HANDOFF_CONFLICT',error:'The exact source or evidence changed, a handoff already exists, or the officer is ineligible.'});
    return reply.code(404).send({code:'HOA_MAINTENANCE_HANDOFF_NOT_FOUND',error:'Private maintenance handoff not found.'});
  }
  request.log.error('HOA maintenance handoff operation failed');
  return reply.code(503).send({code:'HOA_MAINTENANCE_HANDOFF_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyMaintenanceHandoffRoutes(app:FastifyInstance,service=propertyMaintenanceHandoffService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/access',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.access(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.overview(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:handoffId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),handoffPath.parse(request.params).handoffId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:handoffId/resident-update',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.residentUpdatePreview(actor(request),handoffPath.parse(request.params).handoffId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/resident-update',write,async(request,reply)=>{
    try{empty.parse(request.query);const result=await service.publishResidentUpdate(actor(request),handoffPath.parse(request.params).handoffId,publication.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.open(actor(request),handoffPath.parse(request.params).handoffId,opening.parse(request.body));
      return reply.code(result.created?201:200).send(result.handoff);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/evidence',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const e=evidence.parse(request.body);
      return await service.evidence(actor(request),handoffPath.parse(request.params).handoffId,e.reference,e.note);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/rebase-source',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({snapshotDigest:digest,sourceVersion:z.number().int().min(1).max(2147483646),sourceDigest:digest,scope:z.string().trim().min(8).max(600),assigneeId:uuid,dueOn:dateOnly(),reason:z.string().trim().min(8).max(600),currentSourceConfirmed:z.literal(true)}).strict().parse(request.body);
      const result=await service.rebaseSource(actor(request),handoffPath.parse(request.params).handoffId,input);
      return reply.code(result.created?201:200).send({handoff:result.handoff});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/reschedule',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({snapshotDigest:digest,assigneeId:uuid,dueOn:dateOnly(),reason:z.string().trim().min(8).max(600),internalOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      const result=await service.reschedule(actor(request),handoffPath.parse(request.params).handoffId,input);
      return reply.code(result.created?201:200).send({handoff:result.handoff});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/return-for-correction',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const result=await service.returnForCorrection(actor(request),handoffPath.parse(request.params).handoffId,correction.parse(request.body));
      return reply.code(result.created?201:200).send({handoff:result.handoff});
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:handoffId/finish',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=finish.parse(request.body);
      return await service.finish(actor(request),handoffPath.parse(request.params).handoffId,result.snapshotDigest,result.outcome,result.reason);
    }catch(error){return sendError(reply,request,error);}
  });
}
