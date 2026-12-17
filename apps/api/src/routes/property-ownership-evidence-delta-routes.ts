import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyCasesSchema} from '../lib/industry/property-cases-db.js';
import {isPropertyOwnershipEvidenceDeltaMounted,markPropertyOwnershipEvidenceDeltaMounted} from '../lib/industry/property-ownership-evidence-delta-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyOwnershipService,verifyPropertyOwnershipSchema} from '../lib/industry/property-ownership.js';

const base='/v1/modules/'+slug+'/ownership-evidence-delta';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({unitId:uuid}).strict();
const day=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const parsed=new Date(value+'T00:00:00Z');
 return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
});
const query=z.object({from:day,through:day}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_OWNERSHIP_EVIDENCE_DELTA_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_OWNERSHIP_EVIDENCE_DELTA_CONFLICT',error:'Choose two different past dates within a year and narrow the window if it contains too many changes.'});
    return reply.code(404).send({code:'HOA_OWNERSHIP_EVIDENCE_DELTA_NOT_FOUND',error:'Active managed unit not found.'});
  }
  request.log.error('HOA ownership evidence delta read failed');
  return reply.code(503).send({code:'HOA_OWNERSHIP_EVIDENCE_DELTA_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyOwnershipEvidenceDeltaIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_OWNERSHIP_EVIDENCE_DELTA_ENABLED!=='1')return 'disabled' as const;
  if(isPropertyOwnershipEvidenceDeltaMounted(app))return 'registered' as const;
  try{await verifyPropertyCasesSchema(databasePool);await verifyPropertyOwnershipSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyOwnershipService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };


 app.get(base+'/:unitId',read,async(request,reply)=>{
  try{const scope=path.parse(request.params),dates=query.parse(request.query);return await service.evidenceDelta(actor(request),scope.unitId,dates.from,dates.through);}
  catch(error){return sendError(reply,request,error);}
 });
 markPropertyOwnershipEvidenceDeltaMounted(app);
 return 'registered' as const;
}
