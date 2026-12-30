import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyPreventiveExceptionsService} from '../lib/industry/property-preventive-exceptions.js';

const base='/v1/modules/'+slug+'/preventive-maintenance';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({planId:uuid}).strict();
const occurrence=z.object({planId:uuid,dueOn:dateOnly()}).strict();
const empty=z.object({}).strict();
const reviewBasis=z.object({unitId:uuid,dueOn:dateOnly(),asOf:dateOnly(),reviewDue:z.union([z.literal('none'),dateOnly()])}).strict();
const cohortRow=z.object({planId:uuid,unitId:uuid,dueOn:dateOnly()}).strict();
const distinct=(rows:{planId:string}[])=>new Set(rows.map(row=>row.planId)).size===rows.length;
const cohortReview=z.object({asOf:dateOnly(),rows:z.array(cohortRow).min(2).max(8).refine(distinct)}).strict();
const cohortWrite=z.object({asOf:dateOnly(),reviewDue:dateOnly(),reason:z.string().trim().min(8).max(500),
 rows:z.array(cohortRow.extend({sourceDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(2).max(8).refine(distinct),
 internalFollowupsConfirmed:z.literal(true)}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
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
export function registerPropertyPreventiveExceptionRoutes(app:FastifyInstance,enabled=false,service=propertyPreventiveExceptionsService(databasePool)){
  if(!enabled)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};

 app.get(base+'/missed-exceptions/access',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.access(actor(request));}
  catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/missed-exceptions/queue',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.queue(actor(request));}
  catch(error){return sendError(reply,request,error);}
 });
 app.post(base+'/missed-exceptions/cohorts/review',{...read,bodyLimit:8192},async(request,reply)=>{
  try{empty.parse(request.query);const input=cohortReview.parse(request.body);return await service.reviewCohort(actor(request),input.asOf,input.rows);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/missed-exceptions/cohorts',write,async(request,reply)=>{
  try{empty.parse(request.query);const result=await service.scheduleCohort(actor(request),cohortWrite.parse(request.body));return reply.code(result.created?201:200).send(result);}
  catch(error){return sendError(reply,request,error);}
 });
 app.post(base+'/missed-exceptions/cohorts/recover',{...read,bodyLimit:8192},async(request,reply)=>{
  try{empty.parse(request.query);return await service.recoverCohort(actor(request),cohortWrite.parse(request.body));}
  catch(error){return sendError(reply,request,error);}
 });
 const completionRow=cohortRow.extend({reviewDue:dateOnly().nullable()}).strict();
 const completionReview=z.object({asOf:dateOnly(),rows:z.array(completionRow).min(2).max(8).refine(distinct)}).strict();
 const completionRound=z.object({asOf:dateOnly(),rows:z.array(completionRow.extend({sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),observation:z.string().trim().min(8).max(1500)}).strict()).min(2).max(8).refine(distinct),eachPerformedConfirmed:z.literal(true)}).strict();
 app.post(base+'/missed-exceptions/completion-round/review',{...read,bodyLimit:8192},async(request,reply)=>{
  try{empty.parse(request.query);const p=completionReview.parse(request.body);return await service.reviewCompletionRound(actor(request),p.asOf,p.rows);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/missed-exceptions/completion-round',{...write,bodyLimit:65536},async(request,reply)=>{
  try{empty.parse(request.query);const p=completionRound.parse(request.body);const result=await service.completeRound(actor(request),p.asOf,p.rows);return reply.code(result.created?201:200).send(result);}
  catch(error){return sendError(reply,request,error);}
 });
 app.post(base+'/missed-exceptions/completion-round/recover',{...read,bodyLimit:65536},async(request,reply)=>{
  try{empty.parse(request.query);const p=completionRound.parse(request.body);return await service.completeRound(actor(request),p.asOf,p.rows,true);}
  catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:planId/missed-exceptions',read,async(request,reply)=>{
  try{
   const query=empty.safeParse(request.query).success?undefined:reviewBasis.parse(request.query);
   const expected=query?{...query,reviewDue:query.reviewDue==='none'?null:query.reviewDue}:undefined;
   return await service.history(actor(request),path.parse(request.params).planId,expected);
  }catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:planId/missed-exceptions/:dueOn/inspection-completion',read,async(request,reply)=>{
  try{
   const {planId,dueOn}=occurrence.parse(request.params);
   const query=reviewBasis.omit({dueOn:true}).parse(request.query);
   return await service.ownInspectionReceipt(actor(request),planId,dueOn,{...query,reviewDue:query.reviewDue==='none'?null:query.reviewDue});
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/:planId/missed-exceptions/:dueOn/inspection-completion',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {planId,dueOn}=occurrence.parse(request.params);
   const {observation,unitId,asOf,reviewDue}=z.object({
    observation:z.string().trim().min(8).max(1500),unitId:uuid,asOf:dateOnly(),reviewDue:dateOnly().nullable(),
    inspectionPerformed:z.literal(true),
   }).strict().parse(request.body);
   const result=await service.completeInspection(actor(request),planId,dueOn,{observation,unitId,asOf,reviewDue});
   return reply.code(result.created?201:200).send(result);
  }catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:planId/missed-exceptions/:dueOn',read,async(request,reply)=>{
  try{
   const {planId,dueOn}=occurrence.parse(request.params);
   const {unitId}=z.object({unitId:uuid.optional()}).strict().parse(request.query);
   return await service.ownFollowupReceipt(actor(request),planId,dueOn,unitId);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/:planId/missed-exceptions/:dueOn',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {planId,dueOn}=occurrence.parse(request.params);
   const {reviewDue,reason}=z.object({reviewDue:dateOnly(),reason:z.string().trim().min(8).max(500)}).strict().parse(request.body);
   const result=await service.schedule(actor(request),planId,dueOn,reviewDue,reason);
   return reply.code(result.created?201:200).send(result.exception);
  }catch(error){return sendError(reply,request,error);}
 });
}
