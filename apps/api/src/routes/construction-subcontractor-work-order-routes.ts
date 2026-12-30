import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {listWorkOrderTemplates,saveWorkOrderTemplate,readWorkOrderBlocker,writeWorkOrderBlocker,readWorkOrderCompletion,writeWorkOrderCompletion,acknowledgeSubcontractorOrder,listMySubcontractorWork,listMyScopeCompletionWork,applyMyScopeCompletionGroup,listSubcontractorCompletionReviews,reviewWorkOrderCompletionBatch,applyWorkOrderCompletionBatch,readWorkOrderCompletionBatch,respondToWorkOrderBatch,answerSubcontractorClarification,issueSubcontractorOrder,listSubcontractorOrders,withdrawSubcontractorOrder,WorkOrderError,workOrderWithdrawalReasons} from '../lib/industry/construction-subcontractor-work-orders.js';

const slug='permit-warranty';
const path='/v1/modules/'+slug+'/projects/:projectId/subcontractor-work-orders';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const order=project.extend({id:uuid});
const empty=z.object({}).strict();
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const issue=z.object({requestId:uuid,dispatchId:uuid,title:z.string().trim().min(2).max(160),trade:z.string().trim().min(1).max(120),
  workRole:z.string().trim().min(1).max(120),scope:z.string().trim().min(1).max(1800),due:day,templateId:uuid.optional(),templateSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const replace=issue.extend({expectedVersion:version,reason:z.string().trim().min(1).max(750)});
const response=z.object({requestId:uuid,expectedVersion:version,decision:z.enum(['acknowledged','clarification_requested','unable_to_accept']),
  note:z.string().trim().max(750)}).strict();
const clarification=z.object({requestId:uuid,expectedVersion:version,expectedReceiptId:uuid,
  expectedEditionSha256:z.string().regex(/^[a-f0-9]{64}$/),answer:z.string().trim().min(4).max(1500)}).strict();
const withdrawal=z.object({requestId:uuid,expectedVersion:version,expectedEditionSha256:z.string().regex(/^[a-f0-9]{64}$/),
  expectedReceiptId:uuid.nullable(),reasonCode:z.enum(workOrderWithdrawalReasons)}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_WORK_ORDER_INVALID',error:'Check the work order request.'});
function failure(reply:FastifyReply,e:unknown){
  if(!(e instanceof WorkOrderError))throw e;
  return reply.code(e.status).send({code:'PERMIT_WORK_ORDER_REJECTED',error:e.message});
}
export function registerConstructionWorkOrderRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const scope=(request:FastifyRequest,projectId:string)=>{
    const actor=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(request),projectId};
  };
  const daily='/v1/modules/'+slug+'/my-subcontractor-work';
  app.get('/v1/modules/'+slug+'/subcontractor-completion-reviews',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
   if(!manager(r)||actor.tenantContext.viaPlatformRole)return reply.code(403).send({error:'Independent work-order review requires the current tenant manager.'});
   if(!empty.safeParse(r.query).success)return invalid(reply);
   try{return await listSubcontractorCompletionReviews(actor.tenantContext.tenantId,actor.user.id);}catch(e){return failure(reply,e);}
  });
  const batchReview='/v1/modules/'+slug+'/subcontractor-completion-reviews/batch';
  const selected=z.array(order.extend({version,editionSha256:z.string().regex(/^[a-f0-9]{64}$/),receiptId:uuid}).strict()).min(2).max(10);
  const batchRequest=z.object({requestId:uuid,selected,decisions:z.array(z.object({id:uuid,requestId:uuid,action:z.enum(['verify','return']),note:z.string().trim().min(6).max(550)}).strict()).min(2).max(10)}).strict();
  const managerOnly=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  app.post(batchReview+'/review',{onRequest:noStore,preHandler:read,bodyLimit:16384},async(r,reply)=>{if(!managerOnly(r))return reply.code(403).send({error:'Independent review unavailable.'});const b=z.object({selected}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await reviewWorkOrderCompletionBatch(scope(r,''),b.data.selected);}catch(e){return failure(reply,e);}});
  app.post(batchReview+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{if(!managerOnly(r))return reply.code(403).send({error:'Independent review unavailable.'});const b=z.object({input:batchRequest,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedInternalScope:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);try{const result=await applyWorkOrderCompletionBatch(scope(r,''),b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(batchReview+'/receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!managerOnly(r))return reply.code(403).send({error:'Independent review unavailable.'});const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await readWorkOrderCompletionBatch(scope(r,''),p.data.requestId);}catch(e){return failure(reply,e);}});
  app.get(daily,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
   if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned directions unavailable.'});
   if(!empty.safeParse(r.query).success)return invalid(reply);
   try{return await listMySubcontractorWork(actor.tenantContext.tenantId,actor.user.id);}catch(e){return failure(reply,e);}
  });
  app.post(daily+'/batch',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
   if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned directions unavailable.'});
   const b=z.object({requestId:uuid,items:z.array(order.extend({editionSha256:z.string().regex(/^[a-f0-9]{64}$/),command:response}).strict()).min(1).max(10)}).strict().safeParse(r.body);
   if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);
   try{const result=await respondToWorkOrderBatch(actor.tenantContext.tenantId,actor.user.id,b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  const template=z.object({requestId:uuid,title:z.string().trim().min(2).max(160),trade:z.string().trim().min(1).max(120),workRole:z.string().trim().min(1).max(120),scope:z.string().trim().min(1).max(1800),confirmedReusable:z.literal(true)}).strict();
  app.get(path+'/templates',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!managerOnly(r))return reply.code(404).send({error:'Reusable work-order directions unavailable.'});const p=project.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await listWorkOrderTemplates(scope(r,p.data.projectId));}catch(e){return failure(reply,e);}});
  app.post(path+'/templates',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{if(!managerOnly(r))return reply.code(404).send({error:'Reusable work-order directions unavailable.'});const p=project.safeParse(r.params),c=template.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);try{return await saveWorkOrderTemplate(scope(r,p.data.projectId),c.data);}catch(e){return failure(reply,e);}});
  app.get(path,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listSubcontractorOrders(scope(r,p.data.projectId)));}catch(e){return failure(reply,e);}
  });
  app.post(path,{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    const p=project.safeParse(r.params),c=issue.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await issueSubcontractorOrder(scope(r,p.data.projectId),c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.post(path+'/:id/replace',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    const p=order.safeParse(r.params),c=replace.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const {expectedVersion,reason,...input}=c.data;
      const result=await issueSubcontractorOrder(scope(r,p.data.projectId),input,{id:p.data.id,expectedVersion,reason});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.post(path+'/:id/resolve-clarification',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    const p=order.safeParse(r.params),c=clarification.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await answerSubcontractorClarification(scope(r,p.data.projectId),p.data.id,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){
      if(e instanceof WorkOrderError)return failure(reply,e);
      r.log.error('Unexpected error in protected Permit work-order clarification.');
      return reply.code(500).send({code:'PERMIT_WORK_ORDER_UNAVAILABLE',error:'The exact clarification could not be confirmed.'});
    }
  });
  app.post(path+'/:id/withdraw',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    const p=order.safeParse(r.params),c=withdrawal.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await withdrawSubcontractorOrder(scope(r,p.data.projectId),p.data.id,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  const completionBase=z.object({requestId:uuid,expectedBasisSha256:z.string().regex(/^[a-f0-9]{64}$/),previousReceiptId:uuid.nullable()}).strict();
  const completion=z.discriminatedUnion('action',[
    completionBase.extend({action:z.literal('report'),workOn:day,reference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/),summary:z.string().trim().min(6).max(750)}),
    completionBase.extend({action:z.literal('verify'),note:z.string().trim().min(6).max(550)}),completionBase.extend({action:z.literal('return'),note:z.string().trim().min(6).max(550)})]);
  app.get(daily+'/completion-report-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned completion work unavailable.'});
   if(!empty.safeParse(r.query).success)return invalid(reply);try{return await listMyScopeCompletionWork(actor.tenantContext.tenantId,actor.user.id);}catch(e){return failure(reply,e);}
  });
  const scopeReport=completionBase.extend({action:z.literal('report'),workOn:day,reference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/),summary:z.string().trim().min(6).max(750)});
  app.post(daily+'/completion-report-group',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(actor.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned completion work unavailable.'});
   const b=z.object({requestId:uuid,items:z.array(order.extend({version,editionSha256:z.string().regex(/^[a-f0-9]{64}$/),command:scopeReport}).strict()).min(2).max(10),confirmedActual:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return invalid(reply);try{const {confirmedActual:_,...input}=b.data,result=await applyMyScopeCompletionGroup(actor.tenantContext.tenantId,actor.user.id,input);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  const barrierBase=z.object({requestId:uuid,expectedBasisSha256:z.string().regex(/^[a-f0-9]{64}$/),previousId:uuid.nullable(),note:z.string().trim().min(6).max(550),confirmedActual:z.literal(true)});
  const barrier=z.discriminatedUnion('action',[barrierBase.extend({action:z.literal('block'),category:z.enum(['materials','access','scope','equipment','prior_work'])}).strict(),barrierBase.extend({action:z.literal('clear')}).strict()]);
  for(const method of ['GET','POST'] as const)app.route({method,url:path+'/:id/obstruction',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current work obstruction unavailable.'});
   const p=order.safeParse(r.params),c=method==='POST'?barrier.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return invalid(reply);
   try{return c?.success?await writeWorkOrderBlocker(scope(r,p.data.projectId),p.data.id,c.data):await readWorkOrderBlocker(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  app.get(path+'/:id/work-completion',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=order.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await readWorkOrderCompletion(scope(r,p.data.projectId),p.data.id));}catch(e){return failure(reply,e);}
  });
  app.post(path+'/:id/work-completion',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=order.safeParse(r.params),c=completion.safeParse(r.body);if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{const result=await writeWorkOrderCompletion(scope(r,p.data.projectId),p.data.id,c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.post(path+'/:id/respond',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=order.safeParse(r.params),c=response.safeParse(r.body);
    if(!p.success||!c.success||!empty.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await acknowledgeSubcontractorOrder(scope(r,p.data.projectId),p.data.id,c.data));}
    catch(e){return failure(reply,e);}
  });
}
