import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyHistoricalVendorRefService} from '../lib/industry/property-vendor-historical-ref.js';

const base='/v1/modules/'+slug+'/vendor-historical-refs';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const entryPath=z.object({evidenceId:uuid}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const proposal=z.object({reviewId:uuid,sourceDigest:digest,referenceCode:z.string().trim().min(4).max(100).regex(/^[A-Za-z][A-Za-z0-9_. -]+$/),
  amountCents:z.number().int().min(1).max(100000000),occurredOn:dateOnly(),evidenceOnlyConfirmed:z.literal(true)}).strict();
const verification=z.object({digest,note:z.string().trim().min(8).max(300),evidenceOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_HISTORICAL_VENDOR_REF_INVALID',error:'Check the historical reference fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_HISTORICAL_VENDOR_REF_CONFLICT',error:'The source, amount, date or independent reviewer did not qualify.'});
    return reply.code(404).send({code:'HOA_HISTORICAL_VENDOR_REF_NOT_FOUND',error:'Historical reference not found.'});
  }
  request.log.error('HOA historical vendor reference operation failed');
  return reply.code(503).send({code:'HOA_HISTORICAL_VENDOR_REF_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyHistoricalVendorRefRoutes(app:FastifyInstance,service=propertyHistoricalVendorRefService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/access',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.access(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.overview(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:evidenceId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),entryPath.parse(request.params).evidenceId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:evidenceId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {evidenceId}=entryPath.parse(request.params);
      const result=await service.propose(actor(request),evidenceId,proposal.parse(request.body));
      return reply.code(result.created?201:200).send(result.reference);
    }catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:evidenceId/fund-allocation',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.readAllocation(actor(request),entryPath.parse(request.params).evidenceId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:evidenceId/fund-allocation',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(0).max(1000),sourceSeal:digest,
      operatingCents:z.number().int().min(0).max(100000000),reserveCents:z.number().int().min(0).max(100000000),
      reason:z.string().trim().min(8).max(300),planningOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.saveAllocation(actor(request),entryPath.parse(request.params).evidenceId,input);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:evidenceId/fund-allocation/review',write,async(request,reply)=>{
    try{empty.parse(request.query);const input=z.object({expectedVersion:z.number().int().min(1).max(1000),digest,
      planningOnlyConfirmed:z.literal(true)}).strict().parse(request.body);
      return await service.reviewAllocation(actor(request),entryPath.parse(request.params).evidenceId,input);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:evidenceId/verify',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {evidenceId}=entryPath.parse(request.params),body=verification.parse(request.body);
      return await service.verify(actor(request),evidenceId,body.digest,body.note);
    }catch(error){return sendError(reply,request,error);}
  });
}
