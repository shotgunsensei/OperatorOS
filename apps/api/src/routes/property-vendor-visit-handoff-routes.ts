import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyVendorVisitHandoffService} from '../lib/industry/property-vendor-visit-handoff.js';

const base='/v1/modules/'+slug+'/vendor-visit-handoff';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({jobId:uuid}).strict();
const empty=z.object({}).strict();
const hold=z.object({offerHash:z.string().regex(/^[a-f0-9]{64}$/),internalHoldConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_VENDOR_VISIT_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_VENDOR_VISIT_CONFLICT',error:'Refresh and check the accepted offer.'});
    return reply.code(404).send({code:'HOA_VENDOR_VISIT_NOT_FOUND',error:'Vendor assignment not found.'});
  }
  request.log.error('HOA preventive maintenance operation failed');
  return reply.code(503).send({code:'HOA_VENDOR_VISIT_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyVendorVisitHandoffRoutes(app:FastifyInstance,enabled=false,service=propertyVendorVisitHandoffService(databasePool),options:{selectedOnly?:boolean}={}){
  if(!enabled)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};


 if(!options.selectedOnly)app.get(base,read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.queue(actor(request));}catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:jobId',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.selected(actor(request),path.parse(request.params).jobId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/:jobId/hold',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const result=await service.hold(actor(request),path.parse(request.params).jobId,hold.parse(request.body).offerHash);
   return reply.code(result.created?201:200).send(result.hold);
  }catch(error){return sendError(reply,request,error);}
 });
}
