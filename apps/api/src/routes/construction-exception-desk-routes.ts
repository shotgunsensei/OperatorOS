import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {listPermitExceptions,permitExceptionUrgency,recheckPermitFollowup,recordExceptionTriage,readExceptionTriage,listExceptionFollowthrough,takeExceptionFollowthrough,finishExceptionFollowthrough,reviseExceptionFollowthrough,readExceptionFollowthroughRevision,offerExceptionHandoff,acceptExceptionHandoff,readDailyExceptionReminders,acknowledgeDailyExceptionReminder} from '../lib/industry/construction-exception-desk.js';

const slug='permit-warranty';
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
});
const query=z.object({asOf:day,kind:z.enum(['correction','warranty','crew','permit','inspection','project']).optional(),
  urgency:z.enum(['overdue','due_today','due_soon']).optional(),
  afterDate:day.optional(),afterRank:z.enum(['1','2','3','4','5','6']).transform(Number).optional(),
  afterId:z.string().uuid().transform(s=>s.toLowerCase()).optional(),
 }).strict().refine(value=>[value.afterDate,value.afterRank,value.afterId].filter(v=>v!==undefined).length%3===0&&
  (!value.afterDate||!value.urgency||permitExceptionUrgency(value.afterDate,value.asOf)===value.urgency));
const denied=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_EXCEPTION_FILTER_INVALID',error:'Check the exception desk filters.'});
const noStore=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};

const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const triage=z.object({requestId:uuid,sourceId:uuid,jobId:uuid,kind:z.enum(['correction','warranty','crew','permit','inspection','project']),
  version:z.number().int().positive(),due:day,asOf:day,action:z.enum(['contact_authority','coordinate_crew','follow_up_claim','review_correction','review_project']),note:z.string().trim().min(6).max(750)}).strict();
const scope=(request:FastifyRequest)=>{const r=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};return {tenantId:r.tenantContext.tenantId,actorId:r.user.id,manager:true};};
export function registerConstructionExceptionRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  app.get('/v1/modules/'+slug+'/exception-desk',{onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},
    async(request,reply)=>{
      const q=query.safeParse(request.query);
      if(!q.success)return denied(reply);
      const r=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const {asOf,kind,urgency,afterDate,afterRank,afterId}=q.data;
      const after=afterDate&&afterRank&&afterId?{due:afterDate,rank:afterRank,id:afterId}:undefined;
      return reply.send(await listPermitExceptions({tenantId:r.tenantContext.tenantId,actorId:r.user.id,manager:manager(request)},{asOf,kind,urgency,after}));
    });
  const follow='/v1/modules/'+slug+'/exception-desk/followthrough';
  const canFollow=(request:FastifyRequest)=>manager(request)&&!(request as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  const take=triage.omit({action:true}).extend({followDue:day}).strict();
  const finish=z.object({expectedVersion:z.number().int().positive(),action:z.enum(['complete','release']),outcome:z.string().trim().min(6).max(750)}).strict();
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const noQuery=z.object({}).strict();
  app.get(follow+'/daily-reminders',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!canFollow(r)||!noQuery.safeParse(r.query).success)return reply.code(404).send({error:'Internal reminders unavailable.'});const result=await readDailyExceptionReminders(scope(r));return result??reply.code(404).send({error:'Internal reminders unavailable.'});
  });
  app.post(follow+'/daily-reminders',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
   if(!canFollow(r)||!noQuery.safeParse(r.query).success)return reply.code(404).send({error:'Internal reminders unavailable.'});const c=z.object({planId:uuid,planVersion:z.number().int().positive(),followDue:day,day,confirmed:z.literal(true)}).strict().safeParse(r.body);
   if(!c.success)return denied(reply);const {confirmed,...value}=c.data;const result=await acknowledgeDailyExceptionReminder(scope(r),value);return result??reply.code(409).send({error:'The exact reminder or workday changed. Reload current internal actions.'});
  });
  app.get(follow,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});if(!noQuery.safeParse(r.query).success)return denied(reply);return listExceptionFollowthrough(scope(r));});
  app.post(follow,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});const c=take.safeParse(r.body);if(!c.success||!noQuery.safeParse(r.query).success)return denied(reply);const result=await takeExceptionFollowthrough(scope(r),c.data);return result.state==='saved'?reply.code(result.replayed?200:201).send(result.task):reply.code(409).send({error:'The exact source changed or another manager owns its current follow-through.'});});
  const revise=z.object({requestId:uuid,expectedVersion:z.number().int().positive(),expectedFollowDue:day,expectedNote:z.string().trim().min(6).max(750),followDue:day,note:z.string().trim().min(6).max(750),reason:z.string().trim().min(6).max(400)}).strict();
  app.post(follow+'/:id/revisions',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});
    const p=z.object({id:uuid}).strict().safeParse(r.params),c=revise.safeParse(r.body);
    if(!p.success||!c.success||!noQuery.safeParse(r.query).success)return denied(reply);
    const result=await reviseExceptionFollowthrough(scope(r),p.data.id,c.data);
    return result.state==='saved'?reply.code(result.replayed?200:201).send({receipt:result.receipt}):reply.code(result.state==='missing'?404:409).send({error:'Review the exact owned open plan and unchanged underlying exception before revising it.'});
  });
  app.get(follow+'/:id/revisions/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});
    const p=z.object({id:uuid,requestId:uuid}).strict().safeParse(r.params);
    if(!p.success||!noQuery.safeParse(r.query).success)return denied(reply);
    const receipt=await readExceptionFollowthroughRevision(scope(r),p.data.id,p.data.requestId);
    return receipt?reply.send({receipt}):reply.code(404).send({error:'Original plan revision receipt unavailable.'});
  });
  const handoffOffer=z.object({requestId:uuid,expectedVersion:z.number().int().positive(),reason:z.string().trim().min(6).max(400)}).strict();
  const handoffAccept=z.object({requestId:uuid,expectedVersion:z.number().int().positive(),offerId:uuid}).strict();
  app.post(follow+'/:id/handoff-offer',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});
    const p=z.object({id:uuid}).strict().safeParse(r.params),c=handoffOffer.safeParse(r.body);
    if(!p.success||!c.success||!noQuery.safeParse(r.query).success)return denied(reply);
    const result=await offerExceptionHandoff(scope(r),p.data.id,c.data);
    return result.state==='saved'?reply.send({receipt:result.receipt}):reply.code(result.state==='missing'?404:409).send({error:'Review the exact open action and unchanged source before offering a handoff.'});
  });
  app.post(follow+'/:id/handoff-accept',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});
    const p=z.object({id:uuid}).strict().safeParse(r.params),c=handoffAccept.safeParse(r.body);
    if(!p.success||!c.success||!noQuery.safeParse(r.query).success)return denied(reply);
    const result=await acceptExceptionHandoff(scope(r),p.data.id,c.data);
    return result.state==='saved'?reply.send({receipt:result.receipt}):reply.code(result.state==='missing'?404:409).send({error:'The exact offer or source changed. Refresh the work queue.'});
  });
  app.patch(follow+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!canFollow(r))return reply.code(404).send({error:'Internal follow-through not found.'});const id=z.object({id:uuid}).strict().safeParse(r.params),c=finish.safeParse(r.body);if(!id.success||!c.success||!noQuery.safeParse(r.query).success)return denied(reply);const result=await finishExceptionFollowthrough(scope(r),id.data.id,c.data);return result.state==='saved'?reply.send(result.task):reply.code(result.state==='missing'?404:409).send({error:'The exact owned follow-through is no longer available.'});});
  app.get('/v1/modules/'+slug+'/exception-desk/triage',{onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
    if(!manager(request))return reply.code(404).send({error:'Exception triage not found.'});
    return {receipts:await readExceptionTriage(scope(request))};
  });
  app.get('/v1/modules/'+slug+'/exception-desk/triage/:sourceId',{onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
    if(!manager(request))return reply.code(404).send({error:'Exception triage not found.'});
    const id=z.object({sourceId:uuid}).strict().safeParse(request.params);if(!id.success)return denied(reply);
    return {receipts:await readExceptionTriage(scope(request),id.data.sourceId)};
  });
  app.post('/v1/modules/'+slug+'/exception-desk/triage',{onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    if(!manager(request))return reply.code(404).send({error:'Exception triage not found.'});
    const parsed=triage.safeParse(request.body);if(!parsed.success)return denied(reply);
    const result=await recordExceptionTriage(scope(request),parsed.data);
    if(result.state==='changed')return reply.code(409).send({error:'The exact exception or request changed. Refresh before planning.'});
    return result.receipt;
  });
  app.get('/v1/modules/'+slug+'/exception-desk/permit/:jobId/:permitId',
    {onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
      const missing=()=>reply.code(404).send({error:'Permit follow-up not found.'});
      if(!manager(request))return missing();
      const id=z.string().uuid().transform(s=>s.toLowerCase());
      const path=z.object({jobId:id,permitId:id}).strict().safeParse(request.params);
      const parsed=z.object({asOf:day,due:day,version:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().max(2147483647))})
        .strict().safeParse(request.query);
      if(!path.success||!parsed.success)return denied(reply);
      const r=request as unknown as {tenantContext:{tenantId:string}};
      const detail=await recheckPermitFollowup(r.tenantContext.tenantId,path.data.jobId,path.data.permitId,parsed.data);
      if(detail.state==='missing')return missing();
      if(detail.state==='changed')return reply.code(409).send({error:'The permit follow-up changed. Refresh the exception desk.'});
      return detail.focus;
  });
}
