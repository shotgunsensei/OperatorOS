import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {verifyPropertyBoardFollowthroughSchema} from '../lib/industry/property-board-followthrough.js';
import {verifyPropertyCasesSchema} from '../lib/industry/property-cases-db.js';
import {isPropertyBoardCloseBundleMounted,markPropertyBoardCloseBundleMounted} from '../lib/industry/property-board-close-bundle-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyBoardMinutesService,verifyPropertyBoardMinutesSchema} from '../lib/industry/property-board-minutes.js';

const base='/v1/modules/'+slug+'/board-close-bundle';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const path=z.object({meetingId:uuid,revision:z.coerce.number().int().min(1).max(9999)}).strict();
const query=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_BOARD_CLOSE_BUNDLE_INVALID',error:'Check the work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_BOARD_CLOSE_BUNDLE_CONFLICT',error:'The signed version or follow-through evidence could not be verified.'});
    return reply.code(404).send({code:'HOA_BOARD_CLOSE_BUNDLE_NOT_FOUND',error:'Signed meeting version not found.'});
  }
  request.log.error('HOA board close bundle read failed');
  return reply.code(503).send({code:'HOA_BOARD_CLOSE_BUNDLE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export async function mountPropertyBoardCloseBundleIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_BOARD_CLOSE_BUNDLE_ENABLED!=='1')return 'disabled' as const;
  if(isPropertyBoardCloseBundleMounted(app))return 'registered' as const;
  try{await verifyPropertyCasesSchema(databasePool);await verifyPropertyBoardMinutesSchema(databasePool);await verifyPropertyBoardFollowthroughSchema(databasePool);}catch{return 'schema_unavailable' as const;}
  const service=propertyBoardMinutesService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };



 app.get(base+'/:meetingId/revisions/:revision',read,async(request,reply)=>{
  try{
   const keys=path.parse(request.params);
   return await service.closeBundle(actor(request),keys.meetingId,keys.revision,query.parse(request.query).digest);
  }catch(error){return sendError(reply,request,error);}
 });
 markPropertyBoardCloseBundleMounted(app);
 return 'registered' as const;
}
