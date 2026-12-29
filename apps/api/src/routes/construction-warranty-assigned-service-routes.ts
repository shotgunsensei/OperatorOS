import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {readTriageDispatchBasis,readTriageDispatchReceipt,readWarrantyParts,writeWarrantyParts,warrantyPartsCommand,assignWarrantyService,listDailyWarrantyResolution,listDailyWarrantyReview,reviewDailyWarrantyResponses,applyDailyWarrantyResponses,readDailyWarrantyResponses,listMyWarrantyService,reviewDailyWarrantyResolution,applyDailyWarrantyResolution,handbackReasons,listWarrantyService,resolveWarrantyFromVisit,reviewWarrantyHandbackHold,updateWarrantyService,acceptAndCloseWarrantyService,readWarrantyAcceptanceClose,warrantyServiceHistory,WarrantyServiceError,warrantyProofReturnCommand,returnWarrantyProof,readWarrantyProofReturn} from '../lib/industry/construction-warranty-assigned-service.js';

const slug='permit-warranty';
const base='/v1/modules/'+slug+'/projects/:projectId/warranty/:claimId/service-dispatch';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const claim=z.object({projectId:uuid,claimId:uuid}).strict();
const visit=claim.extend({id:uuid});
const query=z.object({}).strict();
const instant=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(s=>{
  const d=new Date(s);return Number.isFinite(d.getTime())&&d.toISOString()===s;
});
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const note=z.string().trim().min(1).max(750);
const reference=z.string().trim().min(2).max(240);
const dispatch=z.object({requestId:uuid,assigneeId:uuid,startsAt:instant,endsAt:instant,workNote:z.string().trim().max(750)}).strict();
const reopen=dispatch.extend({expectedVersion:version,reason:note});
const recurrence=dispatch.extend({expectedVersion:version,expectedClaimVersion:version,reason:note,reportReference:reference,reportDate:day});
const replaceUnstarted=dispatch.extend({expectedVersion:version,expectedAssigneeId:uuid,expectedClaimVersion:version,reason:z.string().trim().min(6).max(300)});
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('acknowledge_dispatch'),expectedVersion:version}).strict(),
  z.object({action:z.literal('hand_back'),expectedVersion:version,reasonCode:z.enum(handbackReasons),detail:z.string().trim().min(6).max(300)}).strict(),
  z.object({action:z.literal('arrive'),expectedVersion:version}).strict(),
  z.object({action:z.literal('submit_proof'),expectedVersion:version,repairSummary:note,proofReference:reference}).strict(),
  z.object({action:z.literal('accept'),expectedVersion:version,ackReference:reference,ackDate:day}).strict(),
  z.object({action:z.literal('decline'),expectedVersion:version,expectedClaimVersion:version,ackReference:reference,ackDate:day,declineReason:z.string().trim().min(6).max(400)}).strict(),
]);
const holdFields=z.object({requestId:uuid,expectedVisitVersion:version,expectedClaimVersion:version,previousReviewId:uuid.nullable(),reason:z.string().trim().min(6).max(400)}).strict();
const holdDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const d=new Date(s+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;
});
const holdCommand=z.discriminatedUnion('action',[holdFields.extend({action:z.literal('hold'),reviewOn:holdDate}),
  holdFields.extend({action:z.literal('release')})]);
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_WARRANTY_SERVICE_INVALID',error:'Check the service visit request.'});
function failure(reply:FastifyReply,error:unknown){
  if(!(error instanceof WarrantyServiceError))throw error;
  return reply.code(error.status).send({code:'PERMIT_WARRANTY_SERVICE_REJECTED',error:error.message});
}
export function registerConstructionWarrantyAssignedServiceRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const scope=(r:FastifyRequest,p:z.output<typeof claim>)=>{
    const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
    return {...p,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(r)};
  };
  const daily='/v1/modules/'+slug+'/warranty-resolution-work';
  const dailyInput=z.object({requestId:uuid,items:z.array(claim.extend({visitId:uuid,requestId:uuid,expectedClaimVersion:version,expectedVisitVersion:version}).strict()).min(2).max(20)}).strict();
  const dailyScope=(r:FastifyRequest)=>r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
  app.get('/v1/modules/'+slug+'/my-warranty-service',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const a=dailyScope(r);if(a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned service unavailable.'});
   if(!query.safeParse(r.query).success)return invalid(reply);
   try{return await listMyWarrantyService(a.tenantContext.tenantId,a.user.id);}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/'+slug+'/warranty-review-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent warranty review unavailable.'});
   if(!query.safeParse(r.query).success)return invalid(reply);
   try{return await listDailyWarrantyReview(a.tenantContext.tenantId,a.user.id,true);}catch(e){return failure(reply,e);}
  });
  const responseGroup='/v1/modules/'+slug+'/warranty-review-work/responses';
  const responseSelected=z.array(claim.extend({visitId:uuid,expectedClaimVersion:version,expectedVisitVersion:version}).strict()).min(2).max(12);
  const responseInput=z.object({requestId:uuid,selected:responseSelected,responses:z.array(z.discriminatedUnion('action',[
   z.object({visitId:uuid,action:z.literal('accept'),ackReference:reference,ackDate:day}).strict(),z.object({visitId:uuid,action:z.literal('decline'),ackReference:reference,ackDate:day,declineReason:z.string().trim().min(6).max(400)}).strict()])).min(2).max(12)}).strict();
  app.post(responseGroup+'/review',{onRequest:noStore,preHandler:read,bodyLimit:16384},async(r,reply)=>{const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent response review unavailable.'});const b=z.object({selected:responseSelected}).strict().safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);try{return await reviewDailyWarrantyResponses(a.tenantContext.tenantId,a.user.id,true,b.data.selected);}catch(e){return failure(reply,e);}});
  app.post(responseGroup+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent response review unavailable.'});const b=z.object({input:responseInput,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedActualResponses:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await applyDailyWarrantyResponses(a.tenantContext.tenantId,a.user.id,true,b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(responseGroup+'/receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent response review unavailable.'});const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readDailyWarrantyResponses(a.tenantContext.tenantId,a.user.id,true,p.data.requestId);}catch(e){return failure(reply,e);}});
  app.get(daily,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Callback resolution work unavailable.'});
   if(!query.safeParse(r.query).success)return invalid(reply);
   try{return await listDailyWarrantyResolution(a.tenantContext.tenantId,a.user.id,true);}catch(e){return failure(reply,e);}
  });
  app.post(daily+'/review',{onRequest:noStore,preHandler:read,bodyLimit:32768},async(r,reply)=>{
   const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Callback resolution work unavailable.'});
   const b=dailyInput.safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await reviewDailyWarrantyResolution(a.tenantContext.tenantId,a.user.id,true,b.data);}catch(e){return failure(reply,e);}
  });
  app.post(daily+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
   const a=dailyScope(r);if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Callback resolution work unavailable.'});
   const b=z.object({input:dailyInput,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);
   try{const result=await applyDailyWarrantyResolution(a.tenantContext.tenantId,a.user.id,true,b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=claim.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({visits:await listWarrantyService(scope(r,p.data))});}catch(e){return failure(reply,e);}
  });
  app.get(base+'/private-history',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=claim.safeParse(r.params),q=z.object({expectedClaimVersion:z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).pipe(version)}).strict().safeParse(r.query);
    if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Private service history unavailable.'});
    if(!p.success||!q.success)return invalid(reply);
    try{return await warrantyServiceHistory(scope(r,p.data),q.data.expectedClaimVersion);}catch(e){return failure(reply,e);}
  });
  const triageDispatch=dispatch.extend({expectedClaimVersion:version,triageId:uuid,triageSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedInternalDispatch:z.literal(true)}).strict();
  app.get(base+'/triage-dispatch-basis',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current triage dispatch unavailable.'});const p=claim.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   try{return await readTriageDispatchBasis(scope(r,p.data));}catch(e){return failure(reply,e);}
  });
  app.post(base+'/triage-dispatch',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current triage dispatch unavailable.'});const p=claim.safeParse(r.params),c=triageDispatch.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
   const {expectedClaimVersion,triageId,triageSha256,confirmedInternalDispatch,...visit}=c.data;
   try{const result=await assignWarrantyService(scope(r,p.data),visit,undefined,{expectedClaimVersion,triageId,triageSha256,confirmedInternalDispatch});return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/triage-dispatch-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current triage dispatch unavailable.'});const p=claim.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   const {requestId,...selected}=p.data;try{return await readTriageDispatchReceipt(scope(r,selected),requestId);}catch(e){return failure(reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=claim.safeParse(r.params),c=dispatch.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await assignWarrantyService(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.patch(base+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=command.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const {id,...parent}=p.data;return reply.send({visit:await updateWarrantyService(scope(r,parent),id,c.data)});}
    catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/accept-and-close',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=z.object({requestId:uuid,expectedVisitVersion:version,expectedClaimVersion:version,expectedAssigneeId:uuid,expectedProofReference:reference,expectedRepairSummary:note,expectedProofSubmittedAt:instant,ackReference:reference,ackDate:day,confirmedActualResponse:z.literal(true),confirmedInternalClosure:z.literal(true)}).strict().safeParse(r.body);
    if(dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent warranty closure unavailable.'});
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const {id,...parent}=p.data,{confirmedActualResponse:_,confirmedInternalClosure:__,...input}=c.data;const result=await acceptAndCloseWarrantyService(scope(r,parent),id,input);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/accept-and-close/receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=visit.extend({requestId:uuid}).safeParse(r.params);
    if(dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent warranty closure unavailable.'});
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const {id,requestId,...parent}=p.data;return await readWarrantyAcceptanceClose(scope(r,parent),id,requestId);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/resolve-callback',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const p=visit.safeParse(r.params);
    const c=z.object({requestId:uuid,expectedClaimVersion:version,expectedVisitVersion:version}).strict().safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data;
      const result=await resolveWarrantyFromVisit(scope(r,parent),id,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){
      if(e instanceof WarrantyServiceError)return failure(reply,e);
      return reply.code(500).send({code:'PERMIT_WARRANTY_RESOLUTION_UNAVAILABLE',error:'The exact callback resolution could not be recorded.'});
    }
  });
  app.post(base+'/:id/return-proof',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent repair proof return unavailable.'});const p=visit.safeParse(r.params),c=warrantyProofReturnCommand.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
   try{const {id,...parent}=p.data;return await returnWarrantyProof(scope(r,parent),id,c.data);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/return-proof/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Independent repair proof return unavailable.'});const p=visit.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
   try{const {id,requestId,...parent}=p.data;return await readWarrantyProofReturn(scope(r,parent),id,requestId);}catch(e){return failure(reply,e);}
  });
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/parts-preparation',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:12288}:{}),handler:async(r,reply)=>{
   if(!manager(r)||dailyScope(r).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current parts preparation unavailable.'});const p=visit.safeParse(r.params),c=method==='POST'?warrantyPartsCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const {id,...parent}=p.data;try{return c?.success?await writeWarrantyParts(scope(r,parent),id,c.data):await readWarrantyParts(scope(r,parent),id);}catch(e){return failure(reply,e);}
  }});
  app.post(base+'/:id/handback-review',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=holdCommand.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data,result=await reviewWarrantyHandbackHold(scope(r,parent),id,c.data);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){
      if(e instanceof WarrantyServiceError)return failure(reply,e);
      return reply.code(500).send({code:'PERMIT_WARRANTY_HOLD_UNAVAILABLE',error:'The internal handback review could not be confirmed.'});
    }
  });
  app.post(base+'/:id/replace-unstarted',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=replaceUnstarted.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data,{expectedVersion,expectedAssigneeId,expectedClaimVersion,reason,...dispatch}=c.data;
      const result=await assignWarrantyService(scope(r,parent),dispatch,{id,expectedVersion,reason,replaceUnstarted:{expectedAssigneeId,expectedClaimVersion}});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/recur',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=recurrence.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data,{expectedVersion,expectedClaimVersion,reason,reportReference,reportDate,...dispatch}=c.data;
      const result=await assignWarrantyService(scope(r,parent),dispatch,{id,expectedVersion,reason,recurrence:{expectedClaimVersion,reportReference,reportDate}});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/reopen',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=visit.safeParse(r.params),c=reopen.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data,{expectedVersion,reason,...dispatch}=c.data;
      const result=await assignWarrantyService(scope(r,parent),dispatch,{id,expectedVersion,reason});
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return failure(reply,e);}
  });
}
