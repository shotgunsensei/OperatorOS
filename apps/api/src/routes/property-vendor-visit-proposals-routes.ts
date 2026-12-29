import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyVisitProposalService,PropertyVisitOverlapError} from '../lib/industry/property-vendor-visit-proposals.js';

const base='/v1/modules/'+slug+'/vendor-visit-proposals';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({jobId:uuid}).strict();
const empty=z.object({}).strict();

const proposalPath=path.extend({proposalId:uuid});
const hash=z.string().regex(/^[0-9a-f]{64}$/);
const local=z.string().regex(/^20\d\d-\d{2}-\d{2}T\d{2}:\d{2}$/);
const payload=z.object({offerHash:hash,holdHash:hash,zoneHash:hash,priorHash:hash.nullable(),
 localStart:local,localEnd:local,internalOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_VISIT_PROPOSAL_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyVisitOverlapError)return reply.code(409).send(error.scope==='unit'?{code:'HOA_VISIT_UNIT_WINDOW_OVERLAP',error:'This overlaps another current internal coordination window at the exact managed unit. Choose a different time.'}:{code:'HOA_VISIT_WINDOW_OVERLAP',error:'This overlaps another current internal window for the assigned vendor. Choose a different time.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_VISIT_PROPOSAL_CONFLICT',error:'Refresh the source. Pick an unambiguous future local start and end.'});
    return reply.code(404).send({code:'HOA_VISIT_PROPOSAL_NOT_FOUND',error:'Vendor assignment not found.'});
  }
  request.log.error('HOA preventive maintenance operation failed');
  return reply.code(503).send({code:'HOA_VISIT_PROPOSAL_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyVisitProposalRoutes(app:FastifyInstance,enabled=false,service=propertyVisitProposalService(databasePool),ackEnabled=false){
  if(!enabled)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};



 app.get(base+'/:jobId',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.read(actor(request),path.parse(request.params).jobId,ackEnabled);}
  catch(error){return sendError(reply,request,error);}
 });
 if(ackEnabled){
  const decline=z.object({proposalHash:hash,revision:z.number().int().positive(),reason:z.string().trim().min(8).max(500),requestId:uuid,internalOnlyConfirmed:z.literal(true)}).strict();
  app.put(base+'/:jobId/vendor-window/decline',write,async(request,reply)=>{
   try{empty.parse(request.query);const {internalOnlyConfirmed,...input}=decline.parse(request.body);
    const result=await service.vendorDecline(actor(request),path.parse(request.params).jobId,input);
    return reply.code(result.created?201:200).send(result.receipt);
   }catch(error){return sendError(reply,request,error);}
  });
  app.post(base+'/:jobId/vendor-window/decline/recover',write,async(request,reply)=>{
   try{empty.parse(request.query);const {internalOnlyConfirmed,...input}=decline.parse(request.body);
    return (await service.vendorDecline(actor(request),path.parse(request.params).jobId,input,true)).receipt;
   }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/vendor-window-access',read,async(request,reply)=>{
   try{
    empty.parse(request.query);
    const auth=request as FastifyRequest & {tenantContext:TenantContext;hoaPortalOnly?:boolean;tenantModuleAccessLevel?:string};
    if(!auth.hoaPortalOnly||auth.tenantContext.viaPlatformRole||auth.tenantContext.membershipRole!=='member'||
      !['user','manager'].includes(auth.tenantModuleAccessLevel??''))throw new PropertyCaseError('HOA_CASE_NOT_FOUND');
    return {enabled:true};
   }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:jobId/vendor-window',read,async(request,reply)=>{
   try{empty.parse(request.query);return await service.vendorRead(actor(request),path.parse(request.params).jobId);}
   catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId/vendor-window/:receiptId',write,async(request,reply)=>{
   try{
    empty.parse(request.query);
    const {jobId,receiptId}=path.extend({receiptId:uuid}).parse(request.params);
    const {proposalHash}=z.object({proposalHash:hash,internalOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
    const result=await service.vendorAcknowledge(actor(request),jobId,receiptId,proposalHash);
    return reply.code(result.created?201:200).send(result.acknowledgment);
   }catch(error){return sendError(reply,request,error);}
  });
 }
 const cancel=z.object({proposalHash:hash,revision:z.number().int().positive(),reason:z.string().trim().min(8).max(500),requestId:uuid,internalOnlyConfirmed:z.literal(true)}).strict();
 app.put(base+'/:jobId/cancel',write,async(request,reply)=>{
  try{empty.parse(request.query);const {internalOnlyConfirmed,...input}=cancel.parse(request.body);const result=await service.cancel(actor(request),path.parse(request.params).jobId,input);return reply.code(result.created?201:200).send(result.receipt);}
  catch(error){return sendError(reply,request,error);}
 });
 app.post(base+'/:jobId/cancel/recover',write,async(request,reply)=>{
  try{empty.parse(request.query);const {internalOnlyConfirmed,...input}=cancel.parse(request.body);return (await service.cancel(actor(request),path.parse(request.params).jobId,input,true)).receipt;}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/:jobId/proposals/:proposalId',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {jobId,proposalId}=proposalPath.parse(request.params);
   const {internalOnlyConfirmed,...input}=payload.parse(request.body);
   const result=await service.propose(actor(request),jobId,proposalId,input);
   return reply.code(result.created?201:200).send(result.proposal);
  }catch(error){return sendError(reply,request,error);}
 });
}
