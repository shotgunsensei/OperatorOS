import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyReceivableReviewMounted} from '../lib/industry/property-receivable-review-integration.js';
import {isPropertyPeriodEvidenceMounted,markPropertyPeriodEvidenceMounted} from '../lib/industry/property-period-evidence-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {verifyPropertyReceivableReviewSchema} from '../lib/industry/property-receivable-review.js';
import {verifyPropertyHistoricalVendorRefSchema} from '../lib/industry/property-vendor-historical-ref.js';
import {propertyPeriodEvidenceService,verifyPropertyPeriodEvidenceSchema} from '../lib/industry/property-period-evidence.js';

const base='/v1/modules/'+slug+'/period-evidence-packets';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({unitId:uuid,packetId:uuid}).strict();
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const selection=z.object({unitId:uuid,assessmentId:uuid}).strict();
const month=z.string().regex(/^20\d\d-(?:0[1-9]|1[0-2])$/);
const empty=z.object({}).strict();
const frozen=z.object({month,assessmentId:uuid,
 vendorEvidenceId:uuid,assessmentSeal:digest,vendorSeal:digest,limitedEvidenceConfirmed:z.literal(true)}).strict();
const review=z.object({proposalHash:digest,independentScopeConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_PERIOD_EVIDENCE_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_PERIOD_EVIDENCE_CONFLICT',error:'Check both exact source receipts and completed month, or retry the same record.'});
    return reply.code(404).send({code:'HOA_PERIOD_EVIDENCE_NOT_FOUND',error:'Exact packet or eligible same-unit evidence not found.'});
  }
  request.log.error('HOA internal period evidence operation failed');
  return reply.code(503).send({code:'HOA_PERIOD_EVIDENCE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyPeriodEvidenceIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_PERIOD_EVIDENCE_ENABLED!=='1'||
    environment.OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED!=='1'||environment.OPERATOROS_HOA_VENDOR_REFERENCE_ENABLED!=='1'||
    !isPropertyReceivableReviewMounted(app))return 'disabled' as const;
  if(isPropertyPeriodEvidenceMounted(app))return 'registered' as const;
  try{await verifyPropertyReceivableReviewSchema(databasePool);await verifyPropertyHistoricalVendorRefSchema(databasePool);
    await verifyPropertyPeriodEvidenceSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyPeriodEvidenceService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};





 app.get(base+'/source-choices/:unitId/:assessmentId',read,async(request,reply)=>{
  try{
   const keys=selection.parse(request.params),query=z.object({month}).strict().parse(request.query);
   return await service.choices(actor(request),keys.unitId,keys.assessmentId,query.month);
  }catch(error){return sendError(reply,request,error);}
 });
 const exact=base+'/:unitId/:packetId';
 app.get(exact,read,async(request,reply)=>{
  try{empty.parse(request.query);const keys=path.parse(request.params);return await service.read(actor(request),keys.unitId,keys.packetId);}
  catch(error){return sendError(reply,request,error);}
 });
 app.put(exact,write,async(request,reply)=>{
  try{
   empty.parse(request.query); const keys=path.parse(request.params);const b=frozen.parse(request.body);
   const result=await service.propose(actor(request),keys.unitId,keys.packetId,b.month,b.assessmentId,b.vendorEvidenceId,b.assessmentSeal,b.vendorSeal);
   return reply.code(result.created?201:200).send(result.packet);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(exact+'/review',write,async(request,reply)=>{
  try{
   empty.parse(request.query);const keys=path.parse(request.params);
   return await service.approve(actor(request),keys.unitId,keys.packetId,review.parse(request.body).proposalHash);
  }catch(error){return sendError(reply,request,error);}
 });
 markPropertyPeriodEvidenceMounted(app);
 return 'registered' as const;
}
