import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyVendorCloseoutService} from '../lib/industry/property-vendor-closeout.js';

const base='/v1/modules/'+slug+'/vendor-closeout-reviews';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const reviewPath=z.object({reviewId:uuid}).strict();
const empty=z.object({}).strict();
const quote=z.object({jobId:uuid,quoteReference:z.string().trim().min(2).max(100),quoteCents:z.number().int().min(1).max(100000000),assignmentPin:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const invoice=z.object({invoiceReference:z.string().trim().min(2).max(100),invoiceCents:z.number().int().min(0).max(100000000),
  varianceReason:z.string().trim().min(5).max(300).nullable()}).strict();
const confirm=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),internalOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_VENDOR_CLOSEOUT_INVALID',error:'Check the vendor closeout fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_VENDOR_CLOSEOUT_CONFLICT',error:'Evidence changed, is incomplete, or does not qualify for review.'});
    return reply.code(404).send({code:'HOA_VENDOR_CLOSEOUT_NOT_FOUND',error:'Review or matching vendor assignment not found.'});
  }
  request.log.error('HOA vendor closeout operation failed');
  return reply.code(503).send({code:'HOA_VENDOR_CLOSEOUT_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyVendorCloseoutRoutes(app:FastifyInstance,service=propertyVendorCloseoutService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:12288,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.list(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/work-options',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:reviewId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),reviewPath.parse(request.params).reviewId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/confirm-batch',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const body=z.object({entries:z.array(z.object({id:uuid,digest:confirm.shape.digest}).strict()).min(2).max(20),internalOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.reviewBatch(actor(request),body.entries);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:reviewId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {reviewId}=reviewPath.parse(request.params);
      const result=await service.quote(actor(request),{id:reviewId,...quote.parse(request.body)});
      return reply.code(result.created?201:200).send(result.review);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:reviewId/invoice',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      return await service.invoice(actor(request),reviewPath.parse(request.params).reviewId,invoice.parse(request.body));
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:reviewId/confirm',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      return await service.review(actor(request),reviewPath.parse(request.params).reviewId,confirm.parse(request.body).digest);
    }catch(error){return sendError(reply,request,error);}
  });
}
