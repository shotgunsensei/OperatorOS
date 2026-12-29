import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyCasesSchema} from '../lib/industry/property-cases-db.js';
import {isPropertyPreventiveWorkOrderMounted,markPropertyPreventiveWorkOrderMounted} from '../lib/industry/property-preventive-work-order-capability.js';
import {verifyPropertyPreventiveSchema} from '../lib/industry/property-preventive.js';
import {verifyPropertyPreventiveExceptionsSchema} from '../lib/industry/property-preventive-exceptions.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyPreventiveWorkOrderService,verifyPropertyPreventiveWorkOrderSchema,acceptedInspectionInput,preventiveAssetBindingInput,preventiveAutoConfigInput,preventiveSuccessorInput,preventiveRetirementInput,preventiveBoundPlanInput,preventiveBoundPlanBatchInput,preventiveMultiLocationBoundPlanInput,preventiveCadenceInput} from '../lib/industry/property-preventive-work-order.js';

const base='/v1/modules/'+slug+'/preventive-work-orders';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const day=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===value;
});
const path=z.object({planId:uuid,dueOn:day}).strict();
const input=z.object({sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),internalOrderConfirmed:z.literal(true)}).strict();
const basis=z.object({basis:z.literal('completed-correction').optional()}).strict();
const correction=z.object({sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),correctionDue:day,
 correctionRequiredConfirmed:z.literal(true)}).strict();
const exactOccurrence=z.object({planId:uuid,dueOn:day}).strict();
const occurrenceWithDigest=exactOccurrence.extend({sourceDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const unique=(rows:{planId:string}[])=>new Set(rows.map(row=>row.planId)).size===rows.length;
const reviewInput=z.object({occurrences:z.array(exactOccurrence).min(2).max(8).refine(unique)}).strict();
const batchInput=z.object({requestId:uuid,occurrences:z.array(occurrenceWithDigest).min(2).max(8).refine(unique),internalOrdersConfirmed:z.literal(true)}).strict();
const empty=z.object({}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_PREVENTIVE_WORK_ORDER_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_PREVENTIVE_WORK_ORDER_CONFLICT',error:'The occurrence or hold changed. Refresh the exact schedule.'});
    return reply.code(404).send({code:'HOA_PREVENTIVE_WORK_ORDER_NOT_FOUND',error:'Exact preventive plan not found.'});
  }
  request.log.error('HOA preventive work-order operation failed');
  return reply.code(503).send({code:'HOA_PREVENTIVE_WORK_ORDER_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyPreventiveWorkOrderIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_PREVENTIVE_WORK_ORDER_ENABLED!=='1')return 'disabled' as const;
  if(isPropertyPreventiveWorkOrderMounted(app))return 'registered' as const;
  try{await verifyPropertyCasesSchema(databasePool);await verifyPropertyPreventiveSchema(databasePool);await verifyPropertyPreventiveExceptionsSchema(databasePool);await verifyPropertyPreventiveWorkOrderSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyPreventiveWorkOrderService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };



 app.get(base+'/origins/:workOrderId',read,async(request,reply)=>{
  try{
   const {workOrderId}=z.object({workOrderId:uuid}).strict().parse(request.params);
   const {expectedVersion}=z.object({expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(n=>n<=2_147_483_647)}).strict().parse(request.query);
   return await service.origin(actor(request),workOrderId,expectedVersion);
  }catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:planId/history',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.history(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}
  catch(error){return sendError(reply,request,error);}
 });
 if(environment.OPERATOROS_HOA_PREVENTIVE_AUTO_ORDER_ENABLED==='1'){
  const autoPath=base+'/:planId/auto-order';
  app.get(autoPath,read,async(request,reply)=>{
   try{empty.parse(request.query);return await service.autoConfiguration(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}
   catch(error){return sendError(reply,request,error);}
  });
  app.put(autoPath,{...read,bodyLimit:2048,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
   try{empty.parse(request.query);return await service.configureAutomatic(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveAutoConfigInput.parse(request.body));}
   catch(error){return sendError(reply,request,error);}
  });
  let timer:ReturnType<typeof setInterval>|undefined,running=false;
  app.addHook('onReady',async()=>{timer=setInterval(()=>{
   if(running)return;running=true;void service.runAutomaticCycle().catch(()=>app.log.warn('HOA preventive auto-order cycle could not complete.')).finally(()=>{running=false;});
  },60_000);timer.unref?.();});
  app.addHook('onClose',async()=>{if(timer)clearInterval(timer);});
 }
 app.get(base+'/bound-plan-options',read,async(request,reply)=>{
  try{return await service.boundPlanOptions(actor(request),z.object({unitId:uuid}).strict().parse(request.query).unitId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/multi-location-bound-options',read,async(request,reply)=>{try{empty.parse(request.query);return await service.multiLocationBoundOptions(actor(request));}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/multi-location-bound-batches/:batchId',{...read,bodyLimit:16384,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=z.object({batchId:uuid}).strict().parse(request.params),{created,...result}=await service.createMultiLocationBoundPlans(actor(request),batchId,preventiveMultiLocationBoundPlanInput.parse(request.body));return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(base+'/multi-location-bound-batches/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=z.object({batchId:uuid}).strict().parse(request.params),{created,...result}=await service.createMultiLocationBoundPlans(actor(request),batchId,preventiveMultiLocationBoundPlanInput.parse(request.body),true);return result;}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/bound-plan-batches/:batchId',{...read,bodyLimit:16384,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=z.object({batchId:uuid}).strict().parse(request.params),{created,...result}=await service.createBoundPlanBatch(actor(request),batchId,preventiveBoundPlanBatchInput.parse(request.body));return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(base+'/bound-plan-batches/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=z.object({batchId:uuid}).strict().parse(request.params),{created,...result}=await service.createBoundPlanBatch(actor(request),batchId,preventiveBoundPlanBatchInput.parse(request.body),true);return result;}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/bound-plans/:planId',{...read,bodyLimit:4096,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{empty.parse(request.query);const result=await service.createBoundPlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveBoundPlanInput.parse(request.body));return reply.code(result.created?201:200).send(result.receipt);}
  catch(error){return sendError(reply,request,error);}
 });
 const bindingPath=base+'/:planId/asset-binding';
 app.get(bindingPath,read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.assetBinding(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(bindingPath,{...read,bodyLimit:2048,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{empty.parse(request.query);const result=await service.bindAsset(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveAssetBindingInput.parse(request.body));return reply.code(result.created?201:200).send(result.binding);}
  catch(error){return sendError(reply,request,error);}
 });
 const replacementPath=base+'/:planId/replacement-plan';
 app.get(replacementPath,read,async(request,reply)=>{try{empty.parse(request.query);return await service.reviewReplacementPlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}catch(error){return sendError(reply,request,error);}});
 const replacementWrite={...read,bodyLimit:4096,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.put(replacementPath,replacementWrite,async(request,reply)=>{try{empty.parse(request.query);const result=await service.createReplacementPlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveSuccessorInput.parse(request.body));return reply.code(result.created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(replacementPath+'/recover',replacementWrite,async(request,reply)=>{try{empty.parse(request.query);return await service.createReplacementPlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveSuccessorInput.parse(request.body),true);}catch(error){return sendError(reply,request,error);}});
 const cadencePath=base+'/:planId/cadence-successor';
 app.get(cadencePath,read,async(request,reply)=>{try{empty.parse(request.query);return await service.reviewCadence(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}catch(error){return sendError(reply,request,error);}});
 app.put(cadencePath,replacementWrite,async(request,reply)=>{try{empty.parse(request.query);const result=await service.createCadenceSuccessor(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveCadenceInput.parse(request.body));return reply.code(result.created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(cadencePath+'/recover',replacementWrite,async(request,reply)=>{try{empty.parse(request.query);return await service.createCadenceSuccessor(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveCadenceInput.parse(request.body),true);}catch(error){return sendError(reply,request,error);}});
 const retirementPath=base+'/:planId/retirement';
 app.get(retirementPath,read,async(request,reply)=>{try{empty.parse(request.query);return await service.reviewRetirement(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId);}catch(error){return sendError(reply,request,error);}});
 app.put(retirementPath,replacementWrite,async(request,reply)=>{try{empty.parse(request.query);const result=await service.retirePlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveRetirementInput.parse(request.body));return reply.code(result.created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(retirementPath+'/recover',replacementWrite,async(request,reply)=>{try{empty.parse(request.query);return await service.retirePlan(actor(request),z.object({planId:uuid}).strict().parse(request.params).planId,preventiveRetirementInput.parse(request.body),true);}catch(error){return sendError(reply,request,error);}});
 const exact=base+'/:planId/occurrences/:dueOn';
 const accepted=exact+'/accepted-inspection';
 app.get(accepted,read,async(request,reply)=>{
  try{empty.parse(request.query);const a=path.parse(request.params);return await service.acceptedInspectionReview(actor(request),a.planId,a.dueOn);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(accepted,{...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{
   empty.parse(request.query);const a=path.parse(request.params);
   const result=await service.recordAcceptedInspection(actor(request),a.planId,a.dueOn,acceptedInspectionInput.parse(request.body));
   return reply.code(result.created?201:200).send(result.receipt);
  }catch(error){return sendError(reply,request,error);}
 });
 // Carry the exact original observation and source pins in a read-only POST,
 // never in URL/logged query fields; no second completion or cadence advance.
 app.post(accepted+'/recover',{...read,bodyLimit:8192},async(request,reply)=>{
  try{
   empty.parse(request.query);const a=path.parse(request.params);
   return await service.recoverAcceptedInspection(actor(request),a.planId,a.dueOn,acceptedInspectionInput.parse(request.body));
  }catch(error){return sendError(reply,request,error);}
 });
 app.get(exact,read,async(request,reply)=>{
  try{
   const a=path.parse(request.params),query=basis.parse(request.query);
   return query.basis?await service.reviewCorrection(actor(request),a.planId,a.dueOn):await service.review(actor(request),a.planId,a.dueOn);
  }
  catch(error){return sendError(reply,request,error);}
 });
 app.put(exact,{...read,bodyLimit:2048,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{
   const a=path.parse(request.params),query=basis.parse(request.query);
   const result=query.basis?await service.createCorrection(actor(request),a.planId,a.dueOn,correction.parse(request.body)):
     await service.create(actor(request),a.planId,a.dueOn,input.parse(request.body).sourceDigest);
   return reply.code(result.created?201:200).send(result.receipt);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/accepted-inspections/batch',{...read,bodyLimit:32768,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{empty.parse(request.query);const {entries}=z.object({entries:z.array(exactOccurrence.extend({inspection:acceptedInspectionInput})).min(2).max(8).refine(unique)}).strict().parse(request.body);return reply.code(201).send(await service.recordAcceptedInspectionBatch(actor(request),entries));}
  catch(error){return sendError(reply,request,error);}
 });
 app.post(base+'/batches/review',{...read,bodyLimit:4096},async(request,reply)=>{
  try{
   empty.parse(request.query);
   return await service.reviewBatch(actor(request),reviewInput.parse(request.body).occurrences);
  }catch(error){return sendError(reply,request,error);}
 });
 // POST carries the complete original pinned payload without putting private
 // occurrence digests in URLs. This operation is read-only, not a retry.
 app.post(base+'/batches/recover',{...read,bodyLimit:4096},async(request,reply)=>{
  try{
   empty.parse(request.query);
   const input=batchInput.parse(request.body);
   return await service.recoverBatch(actor(request),input.requestId,input.occurrences);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/batches',{...read,bodyLimit:4096,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]},async(request,reply)=>{
  try{
   empty.parse(request.query);
   const input=batchInput.parse(request.body);
   const result=await service.createBatch(actor(request),input.requestId,input.occurrences);
   return reply.code(result.created?201:200).send(result.body);
  }catch(error){return sendError(reply,request,error);}
 });
 markPropertyPreventiveWorkOrderMounted(app);
 return 'registered' as const;
}
