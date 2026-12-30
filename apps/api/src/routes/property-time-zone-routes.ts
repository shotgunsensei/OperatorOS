import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyTimeZoneService,validatePropertyTimeZone} from '../lib/industry/property-time-zone.js';

const base='/v1/modules/'+slug+'/managed-unit-time-zones';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({unitId:uuid}).strict();
const eventPath=path.extend({eventId:uuid});
const empty=z.object({}).strict();
const declaration=z.object({zone:z.string().trim().max(80).refine(value=>validatePropertyTimeZone(value)!==null),
 expectedPreviousHash:z.string().regex(/^[a-f0-9]{64}$/).nullable(),locationZoneConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_TIME_ZONE_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_TIME_ZONE_CONFLICT',error:'Refresh and check the current zone version.'});
    return reply.code(404).send({code:'HOA_TIME_ZONE_NOT_FOUND',error:'Active managed unit not found.'});
  }
  request.log.error('HOA managed unit time zone operation failed');
  return reply.code(503).send({code:'HOA_TIME_ZONE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyTimeZoneRoutes(app:FastifyInstance,enabled=false,service=propertyTimeZoneService(databasePool)){
  if(!enabled)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};



 app.get(base+'/access',read,async(request,reply)=>{
   try{
    empty.parse(request.query);
    if(!actor(request).manager)return reply.code(403).send({code:'HOA_MANAGER_REQUIRED',error:'Manager access is required.'});
    return {enabled:true};
   }catch(error){return sendError(reply,request,error);}
 });
 const initialBatch=z.object({zone:declaration.shape.zone,entries:z.array(z.object({unitId:uuid,unitVersion:z.number().int().positive(),eventId:uuid}).strict()).min(2).max(50),eachLocationZoneConfirmed:z.literal(true)}).strict();
 const batchPath=z.object({batchId:uuid}).strict();
 app.get(base+'/undeclared-options',read,async(request,reply)=>{try{empty.parse(request.query);return await service.undeclaredOptions(actor(request));}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/initial-batches/:batchId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=batchPath.parse(request.params),p=initialBatch.parse(request.body),{created,...result}=await service.initialBatch(actor(request),batchId,p);return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(base+'/initial-batches/:batchId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=batchPath.parse(request.params),p=initialBatch.parse(request.body),{created,...result}=await service.initialBatch(actor(request),batchId,p,true);return result;}catch(error){return sendError(reply,request,error);}});
 app.get(base+'/:unitId',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.read(actor(request),path.parse(request.params).unitId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(base+'/:unitId/declarations/:eventId',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const {unitId,eventId}=eventPath.parse(request.params);
   const {zone,expectedPreviousHash}=declaration.parse(request.body);
   const result=await service.record(actor(request),unitId,eventId,zone,expectedPreviousHash);
   return reply.code(result.created?201:200).send(result.receipt);
  }catch(error){return sendError(reply,request,error);}
 });
}
