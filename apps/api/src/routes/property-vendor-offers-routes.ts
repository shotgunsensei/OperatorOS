import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyVendorOfferService} from '../lib/industry/property-vendor-offers.js';

const base='/v1/modules/'+slug+'/vendor-offers';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const empty=z.object({}).strict();
const jobPath=z.object({jobId:uuid}).strict();
const eventPath=z.object({jobId:uuid,eventId:uuid}).strict();
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const revision=z.number().int().min(0).max(99);
const reason=z.string().trim().min(5).max(400);
const response=z.object({revision,offerDigest:digest,decision:z.enum(['acknowledged','declined']),reason:reason.nullable()}).strict()
  .refine(input=>(input.decision==='declined')===(input.reason!==null));
const reassignment=z.union([z.object({revision,declineHash:digest,nextVendorId:uuid,reason,internalOnlyConfirmed:z.literal(true)}).strict(),z.object({revision,activeOfferDigest:digest,nextVendorId:uuid,reason,internalOnlyConfirmed:z.literal(true)}).strict()]);
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_VENDOR_OFFER_INVALID',error:'Check the offer response fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_VENDOR_OFFER_CONFLICT',error:'The offer, response or eligible recipient changed. Reload the assignment.'});
    return reply.code(404).send({code:'HOA_VENDOR_OFFER_NOT_FOUND',error:'This scoped vendor offer is not available.'});
  }
  request.log.error('HOA vendor offer operation failed');
  return reply.code(503).send({code:'HOA_VENDOR_OFFER_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyVendorOfferRoutes(app:FastifyInstance,service=propertyVendorOfferService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/:lane/access',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {lane}=z.object({lane:z.enum(['manager','vendor'])}).strict().parse(request.params);
      return await service.access(actor(request),lane);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/mine',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const level=(request as FastifyRequest & {tenantModuleAccessLevel?:string}).tenantModuleAccessLevel;
      if(level!=='user'&&level!=='manager')throw new PropertyCaseError('HOA_CASE_NOT_FOUND');
      return await service.offers(actor(request));
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/management',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.management(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/management/:jobId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.detail(actor(request),jobPath.parse(request.params).jobId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:jobId/responses/:eventId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {jobId,eventId}=eventPath.parse(request.params);
      const result=await service.respond(actor(request),jobId,eventId,response.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/management/:jobId/reassign/:eventId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {jobId,eventId}=eventPath.parse(request.params);
      const result=await service.reassign(actor(request),jobId,eventId,reassignment.parse(request.body));
      return reply.code(result.created?201:200).send(result.receipt);
    }catch(error){return sendError(reply,request,error);}
  });
}
