import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyCasesSchema} from '../lib/industry/property-cases-db.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyOccupancyAuditService} from '../lib/industry/property-occupancy-audit.js';

const base='/v1/modules/'+slug+'/occupancy-audit';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({unitId:uuid}).strict();
const query=z.object({asOf:z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const parsed=new Date(value+'T00:00:00Z');
 return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
})}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_OCCUPANCY_AUDIT_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_OCCUPANCY_AUDIT_CONFLICT',error:'Refresh and verify access.'});
    return reply.code(404).send({code:'HOA_OCCUPANCY_AUDIT_NOT_FOUND',error:'Active managed unit not found.'});
  }
  request.log.error('HOA preventive maintenance operation failed');
  return reply.code(503).send({code:'HOA_OCCUPANCY_AUDIT_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyOccupancyAuditIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_OCCUPANCY_AUDIT_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyCasesSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyOccupancyAuditService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };

 app.get(base+'/:unitId',read,async(request,reply)=>{
  try{return await service.audit(actor(request),path.parse(request.params).unitId,query.parse(request.query).asOf);}
  catch(error){return sendError(reply,request,error);}
 });
 return 'registered' as const;
}
