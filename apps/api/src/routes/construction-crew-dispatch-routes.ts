import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {readConstructionResources,writeConstructionResource,recordConstructionResourceCustody,readConstructionResourceCustody,ResourceScheduleError} from '../lib/industry/construction-resource-scheduling.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {siteLogisticsCommand,readSiteLogistics,writeSiteLogistics,fieldTakeoffCommand,readFieldTakeoff,writeFieldTakeoff,fieldProductionCommand,readFieldProduction,writeFieldProduction,fieldBlockerTaskCommand,readBlockerTask,createBlockerTask,readBlockerTaskReceipt,crewLaborCommand,readCrewLabor,writeCrewLabor,applyCrewScheduleMove,listBatchDispatchCandidates,reviewBatchDispatch,applyBatchDispatch,listCrewScheduleMoves,previewCrewScheduleMove,crewFinalizeCommand,finalizeCrewHandoff,readCrewFinalization,completeReviewedCrewMilestone,changeCrew,crewFieldBlockReasons,DispatchError,listCrewDependencies,listCrewDispatch,listPersonalCrewWork,listCrewCompletionReviewWork,recordBatchCrewReviews,previewCrewWindow,readCrewAgenda,readCrewWeek,readCrewCompletionHandoff,recordCrewDependency,scheduleCrew,writeCrewCompletionHandoff,crewVisitObservationCommand,readCrewVisitObservation,writeCrewVisitObservation,sameSlotResumeBasis,sameSlotResumeCommand,previewSameSlotResume,applySameSlotResume,readSameSlotResume} from '../lib/industry/construction-crew-dispatch.js';

const slug='permit-warranty';
const base='/v1/modules/'+slug+'/projects/:projectId/crew-dispatch';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const path=project.extend({id:uuid});
const query=z.object({}).strict();
const instant=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(s=>{
  const d=new Date(s);return Number.isFinite(d.getTime())&&d.toISOString()===s;
});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const reason=z.string().trim().min(1).max(750);
const appointment=z.object({requestId:uuid,milestoneId:uuid,assigneeId:uuid,startsAt:instant,endsAt:instant,
  assignmentNote:z.string().trim().max(750)}).strict();
const preflight=appointment.omit({requestId:true,assignmentNote:true}).extend({replacing:z.object({id:uuid,expectedVersion:version,expectedMilestoneVersion:version.optional()}).strict().optional()});
const replacement=appointment.extend({expectedVersion:version,reason});
const recovery=replacement.extend({expectedMilestoneVersion:version,reviewSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()});
const stage=z.discriminatedUnion('action',[
  z.object({action:z.literal('acknowledge'),expectedVersion:version}).strict(),
  z.object({action:z.literal('report_blocker'),expectedVersion:version,expectedMilestoneVersion:version,
    reasonCode:z.enum(crewFieldBlockReasons),reason:z.string().trim().min(6).max(300)}).strict(),
  z.object({action:z.literal('cancel'),expectedVersion:version,reason}).strict(),
]);
const dependencyBase=z.object({requestId:uuid,milestoneId:uuid,expectedMilestoneVersion:version,previousLinkId:uuid.nullable(),reason}).strict();
const dependencies=z.discriminatedUnion('action',[
  dependencyBase.extend({action:z.literal('link'),predecessorId:uuid,expectedPredecessorVersion:version}),
  dependencyBase.extend({action:z.literal('clear')}),
]);
const handoffDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const d=new Date(s+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;
});
const agendaDay=z.object({date:handoffDay.refine(value=>/^20\d{2}-/.test(value))}).strict();
const handoffBase=z.object({requestId:uuid,expectedVersion:version,expectedMilestoneVersion:version}).strict();
const handoff=z.discriminatedUnion('action',[
  handoffBase.extend({action:z.literal('offer'),previousReceiptId:uuid.nullable(),workOn:handoffDay,
    reference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/)}),
  handoffBase.extend({action:z.literal('review'),offerId:uuid,offerSha256:z.string().regex(/^[a-f0-9]{64}$/),
    decision:z.enum(['ready_for_manager_completion','return_for_new_reference'])}),
]);
const reviewedCompletion=handoffBase.extend({offerId:uuid,offerSha256:z.string().regex(/^[a-f0-9]{64}$/),
  reviewId:uuid,reviewSha256:z.string().regex(/^[a-f0-9]{64}$/),workOn:handoffDay,
  reference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/),note:z.string().trim().min(1).max(550)});
const allocation=z.object({requestId:uuid,resourceId:uuid,expectedResourceVersion:version,appointmentId:uuid,expectedAppointmentVersion:version,startsAt:instant,endsAt:instant}).strict();
const resourceCommand=z.discriminatedUnion('action',[
 z.object({action:z.literal('register'),requestId:uuid,code:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/).transform(v=>v.toUpperCase()),name:z.string().trim().min(2).max(120),category:z.enum(['equipment','vehicle','shared_space'])}).strict(),
 allocation.extend({action:z.literal('reserve')}),allocation.extend({action:z.literal('replace'),previousSlotId:uuid,expectedSlotVersion:version,reason}),
 z.object({action:z.literal('maintenance_after_return'),requestId:uuid,slotId:uuid,expectedSlotVersion:version,resourceId:uuid,expectedResourceVersion:version,startsAt:instant,endsAt:instant,reason}).strict(),
 z.object({action:z.literal('unavailable'),requestId:uuid,resourceId:uuid,expectedResourceVersion:version,startsAt:instant,endsAt:instant,reason}).strict(),
 z.object({action:z.literal('release'),requestId:uuid,slotId:uuid,expectedSlotVersion:version,reason}).strict(),
 z.object({action:z.literal('retire'),requestId:uuid,resourceId:uuid,expectedResourceVersion:version,reason}).strict(),
]);
function resourceFailure(reply:FastifyReply,e:unknown){if(e instanceof ResourceScheduleError)return reply.code(e.status).send({error:e.message,code:'PERMIT_RESOURCE_SCHEDULE_REJECTED'});throw e;}
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_CREW_DISPATCH_INVALID',error:'Check the crew appointment request.'});
function failure(reply:FastifyReply,e:unknown){
  if(!(e instanceof DispatchError))throw e;
  return reply.code(e.status).send({code:'PERMIT_CREW_DISPATCH_REJECTED',error:e.message});
}
function dependencyFailure(r:FastifyRequest,reply:FastifyReply,e:unknown){
  if(e instanceof DispatchError)return failure(reply,e);
  r.log.error('Unexpected error in protected Permit predecessor review.');
  return reply.code(500).send({code:'PERMIT_CREW_PREDECESSOR_UNAVAILABLE',error:'The exact milestone predecessor could not be checked.'});
}
export function registerConstructionCrewDispatchRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const scope=(r:FastifyRequest,projectId:string)=>{
    const actor=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(r),projectId};
  };
  app.get('/v1/modules/'+slug+'/crew-completion-review-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
    if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Crew review work not available.'});
    if(!query.safeParse(r.query).success)return invalid(reply);
    try{return await listCrewCompletionReviewWork({tenantId:tenantContext.tenantId,actorId:user.id});}catch(e){return failure(reply,e);}
  });
  app.post('/v1/modules/'+slug+'/crew-completion-review-work/batch',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
    if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Crew review work not available.'});
    const review=handoffBase.extend({action:z.literal('review'),offerId:uuid,offerSha256:z.string().regex(/^[a-f0-9]{64}$/),
      decision:z.enum(['ready_for_manager_completion','return_for_new_reference'])});
    const parsed=z.object({items:z.array(z.object({projectId:uuid,appointmentId:uuid,command:review}).strict()).min(2).max(20)}).strict().safeParse(r.body);
    if(!parsed.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordBatchCrewReviews({tenantId:tenantContext.tenantId,actorId:user.id},parsed.data.items);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  const batchDispatch=z.object({batchId:uuid,items:z.array(project.extend({expectedMilestoneVersion:version,appointment}).strict()).min(2).max(10)}).strict();
  const batchScope=(r:FastifyRequest)=>r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
  const batchBase='/v1/modules/'+slug+'/crew-batch-dispatch';
  app.get(batchBase,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const {tenantContext,user}=batchScope(r);if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Batch dispatch unavailable.'});
   if(!query.safeParse(r.query).success)return invalid(reply);
   try{return await listBatchDispatchCandidates(tenantContext.tenantId,user.id);}catch(e){return failure(reply,e);}
  });
  app.post(batchBase+'/review',{onRequest:noStore,preHandler:read,bodyLimit:32768},async(r,reply)=>{
   const {tenantContext,user}=batchScope(r);if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Batch dispatch unavailable.'});
   const p=batchDispatch.safeParse(r.body);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await reviewBatchDispatch(tenantContext.tenantId,user.id,p.data);}catch(e){return failure(reply,e);}
  });
  app.post(batchBase+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
   const {tenantContext,user}=batchScope(r);if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Batch dispatch unavailable.'});
   const p=z.object({body:batchDispatch,reviewSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   try{const result=await applyBatchDispatch(tenantContext.tenantId,user.id,p.data.body,p.data.reviewSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/'+slug+'/my-crew-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
    if(tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned field work not available.'});
    if(!query.safeParse(r.query).success)return invalid(reply);
    try{return await listPersonalCrewWork({tenantId:tenantContext.tenantId,actorId:user.id});}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/'+slug+'/crew-agenda',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const {tenantContext}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean}};
    if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Crew agenda not available.'});
    const parsed=agendaDay.safeParse(r.query);
    if(!parsed.success)return reply.code(400).send({error:'Choose one valid UTC date.'});
    try{return reply.send(await readCrewAgenda(tenantContext.tenantId,parsed.data.date));}
    catch(e){
      if(e instanceof DispatchError)return failure(reply,e);
      r.log.error('Unexpected error in protected cross-job crew agenda.');
      return reply.code(500).send({error:'The recorded crew agenda could not be checked.'});
    }
  });
  app.get('/v1/modules/'+slug+'/crew-week',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
    if(!manager(r)||tenantContext.viaPlatformRole)return reply.code(404).send({error:'Crew week not available.'});
    const parsed=z.object({start:handoffDay.refine(value=>/^20\d{2}-/.test(value))}).strict().safeParse(r.query);
    if(!parsed.success)return reply.code(400).send({error:'Choose one valid UTC week start.'});
    try{return reply.send(await readCrewWeek(tenantContext.tenantId,user.id,parsed.data.start));}
    catch(e){
      if(e instanceof DispatchError)return failure(reply,e);
      r.log.error('Unexpected error in protected cross-job crew week.');
      return reply.code(500).send({error:'The recorded crew week could not be checked.'});
    }
  });
  const custody=z.object({requestId:uuid,action:z.enum(['issue','return']),expectedSlotVersion:version,expectedResourceVersion:version,expectedAppointmentId:uuid,observedAt:instant,reference:z.string().trim().min(2).max(240),condition:z.string().trim().min(6).max(400),confirmedActualObservation:z.literal(true)}).strict();
  app.post(base+'/resources/:id/custody',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=path.safeParse(r.params),c=custody.safeParse(r.body),ctx=batchScope(r).tenantContext;
    if(!manager(r)||ctx.viaPlatformRole)return reply.code(404).send({error:'Resource custody not found.'});
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordConstructionResourceCustody(scope(r,p.data.projectId),p.data.id,c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return resourceFailure(reply,e);}
  });
  app.get(base+'/resources/:id/custody/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=path.extend({requestId:uuid}).strict().safeParse(r.params),ctx=batchScope(r).tenantContext;
    if(!manager(r)||ctx.viaPlatformRole)return reply.code(404).send({error:'Resource custody not found.'});
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return await readConstructionResourceCustody(scope(r,p.data.projectId),p.data.id,p.data.requestId);}catch(e){return resourceFailure(reply,e);}
  });
  app.get(base+'/resources',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const p=project.safeParse(r.params),ctx=(r as any).tenantContext;
   if(!manager(r)||ctx.viaPlatformRole)return reply.code(404).send({error:'Resource scheduling unavailable.'});
   if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readConstructionResources(scope(r,p.data.projectId));}catch(e){return resourceFailure(reply,e);}
  });
  app.post(base+'/resources',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
   const p=project.safeParse(r.params),c=resourceCommand.safeParse(r.body),ctx=(r as any).tenantContext;
   if(!manager(r)||ctx.viaPlatformRole)return reply.code(404).send({error:'Resource scheduling unavailable.'});
   if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);try{return await writeConstructionResource(scope(r,p.data.projectId),c.data);}catch(e){return resourceFailure(reply,e);}
  });
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({appointments:await listCrewDispatch(scope(r,p.data.projectId))});}catch(e){return failure(reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),c=appointment.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await scheduleCrew(scope(r,p.data.projectId),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.get(base+'/dependencies',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listCrewDependencies(scope(r,p.data.projectId)));}
    catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/dependencies',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),c=dependencies.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordCrewDependency(scope(r,p.data.projectId),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return dependencyFailure(r,reply,e);}
  });
  const move=z.object({milestoneId:uuid,deltaDays:z.number().int().min(-90).max(90).refine(n=>n!==0)}).strict();
  app.get(base+'/dependency-schedule-moves',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listCrewScheduleMoves(scope(r,p.data.projectId)));}catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/dependency-schedule-moves/preview',{onRequest:noStore,preHandler:read,bodyLimit:1024},async(r,reply)=>{
    const p=project.safeParse(r.params),c=move.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({review:await previewCrewScheduleMove(scope(r,p.data.projectId),c.data)});}catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/dependency-schedule-moves',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    const p=project.safeParse(r.params),c=move.extend({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(6).max(550),confirmMove:z.literal(true)}).strict().safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await applyCrewScheduleMove(scope(r,p.data.projectId),c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/preflight',{onRequest:noStore,preHandler:read,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),c=preflight.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await previewCrewWindow(scope(r,p.data.projectId),c.data));}
    catch(e){
      if(e instanceof DispatchError)return failure(reply,e);
      r.log.error('Unexpected error checking the protected Permit dispatch preflight.');
      return reply.code(500).send({code:'PERMIT_CREW_PREFLIGHT_UNAVAILABLE',error:'The recorded window could not be checked.'});
    }
  });
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/visit-observation',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Visit observations unavailable.'});
    const p=path.safeParse(r.params),c=method==='POST'?crewVisitObservationCommand.safeParse(r.body):undefined;
    if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
    try{return c?.success?await writeCrewVisitObservation(scope(r,p.data.projectId),p.data.id,c.data):await readCrewVisitObservation(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/labor-reconciliation',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Internal field labor unavailable.'});
    const p=path.safeParse(r.params),c=method==='POST'?crewLaborCommand.safeParse(r.body):undefined;
    if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
    try{return c?.success?await writeCrewLabor(scope(r,p.data.projectId),p.data.id,c.data):await readCrewLabor(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/corrective-task',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Corrective work unavailable.'});const p=path.safeParse(r.params),c=method==='POST'?fieldBlockerTaskCommand.safeParse(r.body):undefined;
    if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);try{return c?.success?await createBlockerTask(scope(r,p.data.projectId),p.data.id,c.data):await readBlockerTask(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  app.get(base+'/:id/corrective-task/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Corrective work unavailable.'});const p=path.extend({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readBlockerTaskReceipt(scope(r,p.data.projectId),p.data.id,p.data.requestId);}catch(e){return failure(reply,e);}});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/production-report',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Field production report unavailable.'});
    const p=path.safeParse(r.params),c=method==='POST'?fieldProductionCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
    try{return c?.success?await writeFieldProduction(scope(r,p.data.projectId),p.data.id,c.data):await readFieldProduction(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/field-takeoff',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Field measurements unavailable.'});const p=path.safeParse(r.params),c=method==='POST'?fieldTakeoffCommand.safeParse(r.body):undefined;
    if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);try{return c?.success?await writeFieldTakeoff(scope(r,p.data.projectId),p.data.id,c.data):await readFieldTakeoff(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/site-logistics',onRequest:noStore,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Site logistics unavailable.'});const p=path.safeParse(r.params),c=method==='POST'?siteLogisticsCommand.safeParse(r.body):undefined;
    if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);try{return c?.success?await writeSiteLogistics(scope(r,p.data.projectId),p.data.id,c.data):await readSiteLogistics(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  app.get(base+'/:id/completion-handoff',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=path.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await readCrewCompletionHandoff(scope(r,p.data.projectId),p.data.id));}
    catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/completion-handoff',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    const p=path.safeParse(r.params),c=handoff.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const result=await writeCrewCompletionHandoff(scope(r,p.data.projectId),p.data.id,c.data);
      return reply.code(result.replayed?200:201).send({...result,appointmentId:p.data.id,requestId:c.data.requestId});
    }catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/completion-handoff/complete',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    const p=path.safeParse(r.params),c=reviewedCompletion.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await completeReviewedCrewMilestone(scope(r,p.data.projectId),p.data.id,c.data);
      return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  const normalManager=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  app.get(base+'/:id/completion-finalize',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=path.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    if(!normalManager(r))return reply.code(404).send({error:'Exact native completion is unavailable.'});
    try{return reply.send(await readCrewFinalization(scope(r,p.data.projectId),p.data.id));}
    catch(e){return dependencyFailure(r,reply,e);}
  });
  app.get(base+'/:id/completion-finalize/receipt/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=path.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    if(!normalManager(r))return reply.code(404).send({error:'Exact native completion is unavailable.'});
    try{return reply.send(await readCrewFinalization(scope(r,p.data.projectId),p.data.id,p.data.requestId));}
    catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/:id/completion-finalize',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=path.safeParse(r.params),c=crewFinalizeCommand.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    if(!normalManager(r))return reply.code(404).send({error:'Exact native completion is unavailable.'});
    try{const result=await finalizeCrewHandoff(scope(r,p.data.projectId),p.data.id,c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return dependencyFailure(r,reply,e);}
  });
  app.post(base+'/:id/resume-same-slot/preview',{onRequest:noStore,preHandler:read,bodyLimit:1024},async(r,reply)=>{
   if(!normalManager(r))return reply.code(404).send({error:'Original slot recovery unavailable.'});const p=path.safeParse(r.params),c=sameSlotResumeBasis.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await previewSameSlotResume(scope(r,p.data.projectId),p.data.id,c.data);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/resume-same-slot',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
   if(!normalManager(r))return reply.code(404).send({error:'Original slot recovery unavailable.'});const p=path.safeParse(r.params),c=sameSlotResumeCommand.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await applySameSlotResume(scope(r,p.data.projectId),p.data.id,c.data);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/resume-same-slot/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!normalManager(r))return reply.code(404).send({error:'Original slot recovery unavailable.'});const p=path.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await readSameSlotResume(scope(r,p.data.projectId),p.data.id,p.data.requestId);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/replace',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=path.safeParse(r.params),c=replacement.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const {expectedVersion,reason,...data}=c.data;
      const result=await scheduleCrew(scope(r,p.data.projectId),data,{id:p.data.id,expectedVersion,reason});
      return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/recover',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=path.safeParse(r.params),c=recovery.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {expectedVersion,expectedMilestoneVersion,reason,reviewSha256,...data}=c.data;
      const result=await scheduleCrew(scope(r,p.data.projectId),data,{id:p.data.id,expectedVersion,expectedMilestoneVersion,reason,...(reviewSha256?{reviewSha256}:{})});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){
      if(e instanceof DispatchError)return failure(reply,e);
      return reply.code(500).send({code:'PERMIT_CREW_RECOVERY_UNAVAILABLE',error:'The field recovery could not be confirmed.'});
    }
  });
  app.patch(base+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=path.safeParse(r.params),c=stage.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({appointment:await changeCrew(scope(r,p.data.projectId),p.data.id,c.data)});}catch(e){return failure(reply,e);}
  });
}
