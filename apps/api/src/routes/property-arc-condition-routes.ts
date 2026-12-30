import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyArcConditionService} from '../lib/industry/property-arc-condition.js';

const base='/v1/modules/'+slug+'/architectural-conditions';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const conditionPath=z.object({conditionId:uuid}).strict();
const inspectionPath=z.object({conditionId:uuid,attemptId:uuid}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const opening=z.object({caseId:uuid,revision:z.number().int().min(1).max(10000),decisionHash:digest,
  title:z.string().trim().min(4).max(120),directive:z.string().trim().min(8).max(600),inspectorId:uuid,dueOn:dateOnly(),internalOnlyConfirmed:z.literal(true)}).strict();
const plan=z.object({caseId:uuid,revision:z.number().int().min(1).max(10000),decisionHash:digest,
  conditions:z.array(opening.pick({title:true,directive:true,inspectorId:true,dueOn:true})).min(2).max(5),
  internalOnlyConfirmed:z.literal(true)}).strict();
const inspection=z.object({expectedCount:z.number().int().min(0).max(20),snapshotDigest:digest,inspectedOn:dateOnly(),
  outcome:z.enum(['satisfied_internally','needs_reinspection']),nextDue:dateOnly().nullable(),
  referenceCode:z.string().trim().min(4).max(100).regex(/^[A-Za-z][A-Za-z0-9_. -]+$/),finding:z.string().trim().min(8).max(600),
  internalOnlyConfirmed:z.literal(true)}).strict().refine(input=>(input.outcome==='needs_reinspection')===(input.nextDue!==null));
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ARC_CONDITION_INVALID',error:'Check the condition or inspection fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ARC_CONDITION_CONFLICT',error:'The approved source, inspector, version or date did not qualify.'});
    return reply.code(404).send({code:'HOA_ARC_CONDITION_NOT_FOUND',error:'Authorized recommendation or condition not found.'});
  }
  request.log.error('HOA ARC condition operation failed');
  return reply.code(503).send({code:'HOA_ARC_CONDITION_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyArcConditionRoutes(app:FastifyInstance,service=propertyArcConditionService(databasePool)){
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
  app.get(base+'/:conditionId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),conditionPath.parse(request.params).conditionId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:conditionId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const result=await service.open(actor(request),conditionPath.parse(request.params).conditionId,opening.parse(request.body));
      return reply.code(result.created?201:200).send(result.condition);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/plans/:requestId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {requestId}=z.object({requestId:uuid}).strict().parse(request.params);
      const result=await service.openPlan(actor(request),requestId,plan.parse(request.body));
      return reply.code(result.created?201:200).send(result);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/inspection-round',{...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const {entries}=z.object({entries:z.array(z.object({conditionId:uuid,attemptId:uuid,inspection}).strict()).min(2).max(10)}).strict().parse(request.body);const result=await service.inspectRound(actor(request),entries);
      return reply.code(result.created?201:200).send(result);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/visit-inspections', {...write,bodyLimit:32768},async(request,reply)=>{
    try{empty.parse(request.query);const {entries}=z.object({entries:z.array(z.object({conditionId:uuid,attemptId:uuid,inspection}).strict()).min(2).max(10)}).strict().parse(request.body);
      return reply.code(201).send(await service.inspectVisit(actor(request),entries));}
    catch(error){return sendError(reply,request,error);}
  });
  const transferPath=z.object({conditionId:uuid,requestId:uuid}).strict();
  const reviseDue=z.object({expectedCount:z.number().int().min(1).max(20),attemptId:uuid,attemptHash:digest,snapshotDigest:digest,
    oldDueOn:dateOnly(),newDueOn:dateOnly(),reason:z.string().trim().min(8).max(500),internalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/:conditionId/reinspection-date/:requestId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {conditionId,requestId}=transferPath.parse(request.params),{internalOnlyConfirmed,...input}=reviseDue.parse(request.body);
      const result=await service.reviseReinspectionDate(actor(request),conditionId,requestId,input);return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/:conditionId/reinspection-date/:requestId/recover',read,async(request,reply)=>{
    try{empty.parse(request.query);const {conditionId,requestId}=transferPath.parse(request.params),{internalOnlyConfirmed,...input}=reviseDue.parse(request.body);
      return (await service.reviseReinspectionDate(actor(request),conditionId,requestId,input,true)).receipt;}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:conditionId/inspector-reassignments/:requestId',write,async(request,reply)=>{
    try{empty.parse(request.query);const {conditionId,requestId}=transferPath.parse(request.params),input=z.object({previousInspectorId:uuid,inspectorId:uuid,snapshotDigest:digest,reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict().parse(request.body);
      const {confirmed:_confirmed,...command}=input,result=await service.reassignInspector(actor(request),conditionId,requestId,command);return reply.code(result.created?201:200).send(result.receipt);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:conditionId/inspector-reassignments/:requestId',read,async(request,reply)=>{
    try{empty.parse(request.query);const {conditionId,requestId}=transferPath.parse(request.params);return await service.recoverInspector(actor(request),conditionId,requestId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:conditionId/inspections/:attemptId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {conditionId,attemptId}=inspectionPath.parse(request.params);
      const result=await service.inspect(actor(request),conditionId,attemptId,inspection.parse(request.body));
      return reply.code(result.created?201:200).send(result.attempt);
    }catch(error){return sendError(reply,request,error);}
  });
}
