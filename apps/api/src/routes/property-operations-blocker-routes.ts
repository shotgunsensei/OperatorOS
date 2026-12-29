import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyCasesSchema} from '../lib/industry/property-cases-db.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyOperationsBlockerService,verifyPropertyOperationsBlockerSchema,propertyBlockerKinds} from '../lib/industry/property-operations-blockers.js';

const base='/v1/modules/'+slug+'/operations-blockers';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({unitId:uuid,workId:uuid}).strict();
const event=path.extend({eventId:uuid});
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const proposed=z.object({expectedVersion:z.number().int().positive(),sourceDigest:hash,kind:z.enum(propertyBlockerKinds),
 exactWorkBlockerConfirmed:z.literal(true)}).strict();
const cleared=z.object({receiptHash:hash,independentEvidenceConfirmed:z.literal(true)}).strict();
const empty=z.object({}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_OPERATIONS_BLOCKERS_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_OPERATIONS_BLOCKERS_CONFLICT',error:'The order or exact blocker changed. Refresh the selected work order.'});
    return reply.code(404).send({code:'HOA_OPERATIONS_BLOCKERS_NOT_FOUND',error:'Exact same-unit work order or blocker not found.'});
  }
  request.log.error('HOA operational blocker request failed');
  return reply.code(503).send({code:'HOA_OPERATIONS_BLOCKERS_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyOperationsBlockerIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_OPERATIONS_BLOCKERS_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyCasesSchema(databasePool);await verifyPropertyOperationsBlockerSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyOperationsBlockerService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };




 const writes={...read,bodyLimit:2048,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 const cohortPin=path.extend({workVersion:z.number().int().positive()}).strict(),cohort=z.object({items:z.array(cohortPin).min(2).max(8)}).strict();
 const cohortCommit=z.object({items:z.array(cohortPin.extend({eventId:uuid,receiptHash:hash,independentEvidenceConfirmed:z.literal(true)}).strict()).min(2).max(8)}).strict();
 app.post(base+'/clearance-cohort/preview',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);return await service.reviewClearanceCohort(actor(request),cohort.parse(request.body).items);}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/clearance-cohort',{...writes,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);return await service.clearCohort(actor(request),cohortCommit.parse(request.body).items.map(({independentEvidenceConfirmed:_confirmed,...p})=>p));}catch(error){return sendError(reply,request,error);}});
 app.post(base+'/clearance-cohort/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);return await service.clearCohort(actor(request),cohortCommit.parse(request.body).items.map(({independentEvidenceConfirmed:_confirmed,...p})=>p),true);}catch(error){return sendError(reply,request,error);}});
 const filing=z.object({items:z.array(cohortPin.extend({eventId:uuid,sourceDigest:hash,kind:z.enum(propertyBlockerKinds),exactWorkBlockerConfirmed:z.literal(true)}).strict()).min(2).max(8)}).strict();
 const filingPath=z.object({batchId:uuid}).strict();
 app.post(base+'/filing-cohort/preview',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);return await service.reviewFilingCohort(actor(request),cohort.parse(request.body).items);}catch(error){return sendError(reply,request,error);}});
 app.put(base+'/filing-cohort/:batchId',{...writes,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=filingPath.parse(request.params),p=filing.parse(request.body),{created,...result}=await service.fileCohort(actor(request),batchId,p.items.map(({exactWorkBlockerConfirmed:_confirmed,...e})=>e));return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
 app.post(base+'/filing-cohort/:batchId/recover',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);const {batchId}=filingPath.parse(request.params),p=filing.parse(request.body),{created,...result}=await service.fileCohort(actor(request),batchId,p.items.map(({exactWorkBlockerConfirmed:_confirmed,...e})=>e),true);return result;}catch(error){return sendError(reply,request,error);}});
 const root=base+'/:unitId/orders/:workId';
 app.get(root,read,async(request,reply)=>{
  try{empty.parse(request.query);const keys=path.parse(request.params);return await service.read(actor(request),keys.unitId,keys.workId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(root+'/events/:eventId',writes,async(request,reply)=>{
  try{
   empty.parse(request.query);const k=event.parse(request.params),body=proposed.parse(request.body);
   const result=await service.file(actor(request),k.unitId,k.workId,k.eventId,body.expectedVersion,body.sourceDigest,body.kind);
   return reply.code(result.created?201:200).send(result.blocker);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(root+'/events/:eventId/clear',writes,async(request,reply)=>{
  try{
   empty.parse(request.query);const k=event.parse(request.params);
   return await service.clear(actor(request),k.unitId,k.workId,k.eventId,cleared.parse(request.body).receiptHash);
  }catch(error){return sendError(reply,request,error);}
 });
 return 'registered' as const;
}
