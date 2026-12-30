import {registerConstructionJobDocuments} from './construction-job-document-routes.js';
import {turnoverFieldCommand,readTurnoverFieldWork,saveTurnoverFieldWork,listMyTurnoverFieldWork,listTurnoverPreparationReview,turnoverAssignmentGroupCommand,readTurnoverAssignmentGroup,applyTurnoverAssignmentGroup,turnoverSubmitGroupCommand,applyTurnoverSubmitGroup,turnoverReviewGroupCommand,applyTurnoverReviewGroup} from '../lib/industry/construction-turnover-field-work.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {assessConstructionCloseout,closeoutReadinessChecklist,reviewTurnoverSetup,applyTurnoverSetup,listTurnoverSetupWork,applyTurnoverSetupWork,applyTurnoverDueRevision,attestConstructionCloseout,ConstructionCloseoutError,listConstructionCloseout,readConstructionCloseout,reviewConstructionCloseout,reviewSelectedCloseoutHandoff,recordCloseoutHandoffReview,exportReviewedCloseoutPdf,exportVerifiedCloseoutZip,listCloseoutReviewWork,batchCloseoutHandoffReview,turnoverSignoffCommand,readTurnoverSignoffIntake,applyTurnoverSignoffIntake} from '../lib/industry/construction-closeout-store.js';

import {registerConstructionTurnoverKit} from './construction-turnover-kit-routes.js';
import {registerConstructionProjectResponsibility} from './construction-project-responsibility-routes.js';
import {registerConstructionPermitConditions} from './construction-permit-conditions-routes.js';
import {registerConstructionProjectSelections} from './construction-project-selections-routes.js';
import {registerConstructionProjectHold} from './construction-project-hold-routes.js';
import {registerConstructionInspectionScheduleMoves} from './construction-inspection-schedule-routes.js';
import {registerConstructionWarrantyContactWork} from './construction-warranty-contact-work-routes.js';
import {registerConstructionCallbackTriage} from './construction-callback-triage-routes.js';
import {registerConstructionWarrantyDuplicateRoutes} from './construction-warranty-duplicate-routes.js';
import {registerConstructionDeadlineCollisions} from './construction-deadline-collision-routes.js';
import {registerConstructionJurisdictionDeadlines} from './construction-jurisdiction-deadline-routes.js';
import {registerConstructionReadinessRoutes} from './construction-inspection-readiness-routes.js';
import {registerConstructionEquipmentWarrantyRoutes} from './construction-equipment-warranty-routes.js';
import {registerConstructionWorkOrderRoutes} from './construction-subcontractor-work-order-routes.js';
import {registerConstructionWarrantyAssignedServiceRoutes} from './construction-warranty-assigned-service-routes.js';
import {registerConstructionUnitPriceRoutes} from './construction-unit-price-routes.js';
import {registerConstructionEstimateRevisionRoutes} from './construction-estimate-revision-routes.js';
import {registerConstructionExceptionRoutes} from './construction-exception-desk-routes.js';
import {registerConstructionCostRoutes} from './construction-cost-control-routes.js';
import {registerConstructionCrewDispatchRoutes} from './construction-crew-dispatch-routes.js';
import {registerConstructionSubmissionRoutes} from './construction-submission-packet-routes.js';
import {registerConstructionPunchRoutes} from './construction-punch-list-routes.js';
import {registerConstructionIntakeRoutes} from './construction-job-intake-routes.js';
import {registerConstructionCorrectionRoutes,constructionPrivateProofAccess} from './construction-correction-routes.js';

import { registerConstructionHomeownerScheduleStage, registerConstructionHomeownerPortal, registerConstructionHomeownerDefects } from './construction-homeowner-schedule-stage-routes.js';

const base='/v1/modules/permit-warranty/projects/:projectId/closeout-packets';
const projectPath=z.object({projectId:z.string().uuid()}).strict();
const packetPath=projectPath.extend({packetId:z.string().uuid()});
const attestation=z.object({expectedVersion:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),expectedSourceSha256:z.string().regex(/^[a-f0-9]{64}$/),expectedPreviousSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),requestId:z.string().uuid()}).strict();
const listQuery=z.object({before:z.string().regex(/^[1-9][0-9]{0,14}$/).transform(Number).optional()}).strict();
const noQuery=z.object({}).strict();
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'CLOSEOUT_REQUEST_INVALID',error:'Check the closeout request.'});
const noStore=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
function failure(reply:FastifyReply,error:unknown) {
  if(!(error instanceof ConstructionCloseoutError))throw error;
  const status=error.code==='PROJECT_NOT_FOUND'?404:error.code==='INDEPENDENT_MANAGER_REQUIRED'?403:409;
  return reply.code(status).send({code:error.code,error:error.message});
}
function scope(request:FastifyRequest,projectId:string) {
  const actor=request as unknown as {user:{id:string};tenantContext:{tenantId:string}};
  return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,projectId};
}

/** Mount only with the existing industry effective-manager resolver. */
export function registerConstructionCloseoutRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,options:{privateFilePilotTenantId?:string}={}) {
  registerConstructionHomeownerScheduleStage(app,hasManagerAccess);
  registerConstructionHomeownerPortal(app,hasManagerAccess);
  registerConstructionHomeownerDefects(app,hasManagerAccess);
  registerConstructionCorrectionRoutes(app,hasManagerAccess,options);
  registerConstructionJobDocuments(app,hasManagerAccess);
  const privateProof=constructionPrivateProofAccess(options);
  registerConstructionIntakeRoutes(app,hasManagerAccess);
  registerConstructionProjectHold(app,hasManagerAccess);
  registerConstructionProjectSelections(app,hasManagerAccess);
  registerConstructionPermitConditions(app,hasManagerAccess);
  registerConstructionProjectResponsibility(app,hasManagerAccess);
  registerConstructionTurnoverKit(app,hasManagerAccess);
  registerConstructionPunchRoutes(app,hasManagerAccess);
  registerConstructionSubmissionRoutes(app,hasManagerAccess);
  registerConstructionCrewDispatchRoutes(app,hasManagerAccess);
  registerConstructionCostRoutes(app,hasManagerAccess);
  registerConstructionExceptionRoutes(app,hasManagerAccess);
  registerConstructionEstimateRevisionRoutes(app,hasManagerAccess);
  registerConstructionUnitPriceRoutes(app,hasManagerAccess);
  registerConstructionWarrantyAssignedServiceRoutes(app,hasManagerAccess);
  registerConstructionWorkOrderRoutes(app,hasManagerAccess);
  registerConstructionEquipmentWarrantyRoutes(app,hasManagerAccess);
  registerConstructionReadinessRoutes(app,hasManagerAccess);
  registerConstructionJurisdictionDeadlines(app,hasManagerAccess);
  registerConstructionDeadlineCollisions(app,hasManagerAccess);
  registerConstructionWarrantyDuplicateRoutes(app,hasManagerAccess);
  registerConstructionCallbackTriage(app,hasManagerAccess);
  registerConstructionWarrantyContactWork(app,hasManagerAccess);
  registerConstructionInspectionScheduleMoves(app,hasManagerAccess);
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')];
  const setup='/v1/modules/permit-warranty/projects/:projectId/turnover-setup';
  const setupDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
  const setupRequest=z.object({requestId:z.string().uuid(),expectedProjectVersion:z.number().int().positive(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedMissingRequirements:z.literal(true),requirements:z.array(z.object({title:z.string().trim().min(2).max(160),due:setupDay,note:z.string().trim().max(550)}).strict()).min(1).max(12)}).strict();
  const canSetup=(request:FastifyRequest)=>hasManagerAccess(request)&&!(request as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  app.get(setup,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover planning not found.'});
   const p=projectPath.safeParse(r.params);if(!p.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{return await reviewTurnoverSetup(scope(r,p.data.projectId));}catch(e){return failure(reply,e);}
  });
  app.post(setup,{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:16384},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover planning not found.'});
   const p=projectPath.safeParse(r.params),b=setupRequest.safeParse(r.body);if(!p.success||!b.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{const {confirmedMissingRequirements:_,...c}=b.data,result=await applyTurnoverSetup(scope(r,p.data.projectId),c);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  const setupWork='/v1/modules/permit-warranty/turnover-planning-work';
  app.get(setupWork,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover planning not found.'});if(!noQuery.safeParse(r.query).success)return invalid(reply);
   try{return await listTurnoverSetupWork(scope(r,''));}catch(e){return failure(reply,e);}
  });
  app.post(setupWork,{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:65536},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover planning not found.'});const b=z.object({confirmedActualRequirements:z.literal(true),selections:z.array(projectPath.extend({command:setupRequest.omit({confirmedMissingRequirements:true})})).min(2).max(10)}).strict().safeParse(r.body);if(!b.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{const result=await applyTurnoverSetupWork(scope(r,''),b.data.selections);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  const dueRequest=z.object({requestId:z.string().uuid(),expectedProjectVersion:z.number().int().positive(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(3).max(550),confirmedInternalDates:z.literal(true),changes:z.array(z.object({id:z.string().uuid(),expectedVersion:z.number().int().positive(),due:setupDay}).strict()).min(1).max(12)}).strict();
  app.post(setup+'/due-revision',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:16384},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover planning not found.'});
   const p=projectPath.safeParse(r.params),b=dueRequest.safeParse(r.body);if(!p.success||!b.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{const {confirmedInternalDates:_,...c}=b.data,result=await applyTurnoverDueRevision(scope(r,p.data.projectId),c);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/permit-warranty/my-turnover-field-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned turnover work not found.'});
   if(!noQuery.safeParse(r.query).success)return invalid(reply);
   const s=scope(r,'');try{return await listMyTurnoverFieldWork({tenantId:s.tenantId,actorId:s.actorId});}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/permit-warranty/turnover-preparation-review-work',{onRequest:noStore,preHandler:read},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current independent preparation review not found.'});
   if(!noQuery.safeParse(r.query).success)return invalid(reply);
   const s=scope(r,'');try{return await listTurnoverPreparationReview({tenantId:s.tenantId,actorId:s.actorId});}catch(e){return failure(reply,e);}
  });
  const groupPath='/v1/modules/permit-warranty/projects/:projectId/turnover-field-assignment-group';
  for(const method of ['GET','POST'] as const)app.route({method,url:groupPath,onRequest:noStore,preHandler:method==='POST'?[...read,requireTenantModuleWriteAccess]:read,...(method==='POST'?{bodyLimit:16384}:{}),handler:async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover group planning not found.'});
   const p=projectPath.safeParse(r.params),c=method==='POST'?turnoverAssignmentGroupCommand.safeParse(r.body):undefined;
   if(!p.success||!noQuery.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const audience={...scope(r,p.data.projectId),itemId:'',manager:true};
   try{return c?.success?await applyTurnoverAssignmentGroup(audience,c.data):await readTurnoverAssignmentGroup(audience);}catch(e){return failure(reply,e);}
  }});
  app.post('/v1/modules/permit-warranty/projects/:projectId/turnover-field-submit-group',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:16384},async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned turnover work not found.'});
   const p=projectPath.safeParse(r.params),c=turnoverSubmitGroupCommand.safeParse(r.body);if(!p.success||!c.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{return await applyTurnoverSubmitGroup({...scope(r,p.data.projectId),itemId:'',manager:false},c.data);}catch(e){return failure(reply,e);}
  });
  app.post('/v1/modules/permit-warranty/projects/:projectId/turnover-field-review-group',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:16384},async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current independent turnover preparation review not found.'});
   const p=projectPath.safeParse(r.params),c=turnoverReviewGroupCommand.safeParse(r.body);if(!p.success||!c.success||!noQuery.safeParse(r.query).success)return invalid(reply);
   try{return await applyTurnoverReviewGroup({...scope(r,p.data.projectId),itemId:'',manager:true},c.data);}catch(e){return failure(reply,e);}
  });
  const fieldWorkPath='/v1/modules/permit-warranty/projects/:projectId/turnover-field-work/:itemId';
  for(const method of ['GET','POST'] as const)app.route({method,url:fieldWorkPath,onRequest:noStore,preHandler:method==='POST'?[...read,requireTenantModuleWriteAccess]:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned turnover work not found.'});
   const p=projectPath.extend({itemId:z.string().uuid()}).safeParse(r.params),c=method==='POST'?turnoverFieldCommand.safeParse(r.body):undefined;
   if(!p.success||!noQuery.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const audience={...scope(r,p.data.projectId),itemId:p.data.itemId,manager:canSetup(r)};
   try{return c?.success?await saveTurnoverFieldWork(audience,c.data):await readTurnoverFieldWork(audience);}catch(e){return failure(reply,e);}
  }});
  const signoffPath='/v1/modules/permit-warranty/projects/:projectId/turnover-signoff/:itemId';
  for(const method of ['GET','POST'] as const)app.route({method,url:signoffPath,onRequest:noStore,preHandler:method==='POST'?[...read,requireTenantModuleWriteAccess]:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if(!canSetup(r))return reply.code(404).send({error:'Current turnover sign-off intake not found.'});
   const p=projectPath.extend({itemId:z.string().uuid()}).safeParse(r.params),c=method==='POST'?turnoverSignoffCommand.safeParse(r.body):undefined;
   if(!p.success||!noQuery.safeParse(r.query).success||c?.success===false)return invalid(reply);
   try{return c?.success?await applyTurnoverSignoffIntake(scope(r,p.data.projectId),p.data.itemId,c.data):await readTurnoverSignoffIntake(scope(r,p.data.projectId),p.data.itemId);}catch(e){return failure(reply,e);}
  }});
  const work='/v1/modules/permit-warranty/closeout-review-work';
  const batch=z.object({confirmedInternalReview:z.literal(true),items:z.array(z.object({projectId:z.string().uuid(),
    packetId:z.string().uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid()}).strict()).min(1).max(10)}).strict();
  app.get(work,{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    if(!noQuery.safeParse(request.query).success)return invalid(reply);
    const actor=scope(request,'');
    try{return reply.send(await listCloseoutReviewWork(actor.tenantId,actor.actorId));}catch(error){return failure(reply,error);}
  });
  app.post(work,{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:8192},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const payload=batch.safeParse(request.body);
    if(!payload.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    const actor=scope(request,'');
    try{const result=await batchCloseoutHandoffReview(actor.tenantId,actor.actorId,payload.data.items);return reply.code(result.replayed?200:201).send(result);}
    catch(error){return failure(reply,error);}
  });
  app.post(base,{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:1024},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(403).send({code:'CLOSEOUT_MANAGER_REQUIRED',error:'A manager must attest this packet.'});
    const path=projectPath.safeParse(request.params),payload=attestation.safeParse(request.body);
    if(!path.success||!payload.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{
      const result=await attestConstructionCloseout(scope(request,path.data.projectId),{
        expectedVersion:payload.data.expectedVersion,expectedSourceSha256:payload.data.expectedSourceSha256,
        expectedPreviousSha256:payload.data.expectedPreviousSha256,requestId:payload.data.requestId.toLowerCase(),
      });
      return reply.code(result.replayed?200:201).send(result);
    }catch(error){return failure(reply,error);}
  });
  app.get(base,{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=projectPath.safeParse(request.params),query=listQuery.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return reply.send(await listConstructionCloseout(scope(request,path.data.projectId),query.data.before));}
    catch(error){return failure(reply,error);}
  });
  app.get(base+'/readiness',{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or checklist not found.'});
    const path=projectPath.safeParse(request.params);
    if(!path.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{return reply.send(await closeoutReadinessChecklist(scope(request,path.data.projectId)));}
    catch(error){
      if(error instanceof ConstructionCloseoutError)return failure(reply,error);
      request.log.error('Unexpected error loading protected Permit closeout readiness.');
      return reply.code(500).send({code:'CLOSEOUT_READINESS_UNAVAILABLE',error:'The exact job evidence could not be checked.'});
    }
  });
  app.get(base+'/applicability',{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=projectPath.safeParse(request.params);
    if(!path.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{return reply.send(await assessConstructionCloseout(scope(request,path.data.projectId)));}
    catch(error){return failure(reply,error);}
  });
  app.get(base+'/review',{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=projectPath.safeParse(request.params);
    if(!path.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{return reply.send(await reviewConstructionCloseout(scope(request,path.data.projectId)));}
    catch(error){return failure(reply,error);}
  });
  app.get(base+'/:packetId/handoff',{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=packetPath.safeParse(request.params);
    const query=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{
      const audience=scope(request,path.data.projectId);
      const result=await reviewSelectedCloseoutHandoff(audience,path.data.packetId,query.data.digest);
      return reply.send({...result,...(privateProof.mounted&&privateProof.privateFilesAvailable(audience.tenantId)?{privateBundleAvailable:true}:{})});
    }
    catch(error){
      if(error instanceof ConstructionCloseoutError)return failure(reply,error);
      return reply.code(500).send({code:'CLOSEOUT_HANDOFF_UNAVAILABLE',error:'The selected handoff could not be verified.'});
    }
  });
  app.get(base+'/:packetId/reviewed-pdf',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess]},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=packetPath.safeParse(request.params),query=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),receiptId:z.string().uuid()}).strict().safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{
      const result=await exportReviewedCloseoutPdf(scope(request,path.data.projectId),path.data.packetId,query.data.digest,query.data.receiptId);
      return reply.type('application/pdf').header('Content-Disposition','attachment; filename="reviewed-internal-closeout-v'+result.serial+'.pdf"')
        .header('X-Content-Type-Options','nosniff').header('X-Closeout-Packet-Digest',result.digest).header('X-Closeout-Review-Receipt',result.receiptId)
        .header('X-Closeout-Pdf-Sha256',result.pdfDigest).send(result.content);
    }catch(error){return failure(reply,error);}
  });
  // The export is mounted only under the same explicit private-proof pilot as native correction downloads.
  if(privateProof.mounted)app.get(base+'/:packetId/zip',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess]},async(request,reply)=>{
    const deny=()=>reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    if(!hasManagerAccess(request))return deny();
    const path=packetPath.safeParse(request.params),query=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    const audience=scope(request,path.data.projectId);
    if(!privateProof.privateFilesAvailable(audience.tenantId))return deny();
    try{
      const result=await exportVerifiedCloseoutZip(audience,path.data.packetId,query.data.digest);
      if(!privateProof.privateFilesAvailable(audience.tenantId))return deny();
      return reply.type('application/zip').header('Content-Disposition','attachment; filename="internal-closeout-v'+result.serial+'.zip"')
        .header('X-Content-Type-Options','nosniff').header('X-Closeout-Packet-Digest',result.digest)
        .header('X-Closeout-Zip-Sha256',result.zipDigest).send(result.content);
    }catch(error){return failure(reply,error);}
  });
  app.post(base+'/:packetId/handoff',{onRequest:noStore,preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:1024},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=packetPath.safeParse(request.params);
    const command=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid(),confirmedInternalReview:z.literal(true)}).strict().safeParse(request.body);
    if(!path.success||!command.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{
      const saved=await recordCloseoutHandoffReview(scope(request,path.data.projectId),path.data.packetId,command.data);
      return reply.code(saved.replayed?200:201).send(saved);
    }catch(error){return failure(reply,error);}
  });
  app.get(base+'/:packetId',{onRequest:noStore,preHandler:read},async(request,reply)=>{
    if(!hasManagerAccess(request))return reply.code(404).send({code:'PROJECT_NOT_FOUND',error:'Project or packet not found.'});
    const path=packetPath.safeParse(request.params);
    if(!path.success||!noQuery.safeParse(request.query).success)return invalid(reply);
    try{return reply.send({packet:await readConstructionCloseout(scope(request,path.data.projectId),path.data.packetId)});}
    catch(error){return failure(reply,error);}
  });
}
