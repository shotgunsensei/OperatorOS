import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {evidenceKind,evidenceId,evidenceUpload,propertyPrivateEvidence,verifyPropertyPrivateEvidenceSchema} from '../lib/industry/property-private-evidence.js';
const base='/v1/modules/'+slug+'/private-evidence';
const source=z.object({kind:evidenceKind,id:evidenceId}).strict();
const file=source.extend({fileId:evidenceId});
const empty=z.object({}).strict();
function actor(request:FastifyRequest):PropertyActor{
 const a=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
 if(a.tenantContext.viaPlatformRole||a.tenantContext.status!=='active')throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
 return {tenantId:a.tenantContext.tenantId,userId:a.user.id,manager:!a.hoaPortalOnly&&(a.tenantModuleAccessLevel==='manager'||a.tenantModuleAccessLevel==='module_admin'||a.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(a.tenantContext.membershipRole??''))};
}
function error(reply:FastifyReply,request:FastifyRequest,cause:unknown){
 if(cause instanceof z.ZodError)return reply.code(400).send({error:'Check the exact evidence fields.'});
 if(cause instanceof PropertyCaseError)return reply.code(cause.code==='HOA_CASE_CONFLICT'?409:cause.code==='HOA_MANAGER_REQUIRED'?403:404).send({error:'Evidence unavailable, authorization changed, or the exact file could not be confirmed.'});
 request.log.error('Private HOA evidence operation failed');
 return reply.code(503).send({error:'Evidence could not be confirmed. Refresh the exact request; do not upload again until checked.'});
}
export function registerPropertyPrivateEvidenceRoutes(app:FastifyInstance,service=propertyPrivateEvidence(databasePool)){
 const read={onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');},
  preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:3000000,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/access',read,async(r,reply)=>{try{empty.parse(r.query);return await service.access(actor(r));}catch(e){return error(reply,r,e);}});
 app.get(base+'/:kind/:id',read,async(r,reply)=>{try{empty.parse(r.query);const p=source.parse(r.params);return await service.list(actor(r),p.kind,p.id);}catch(e){return error(reply,r,e);}});
 app.post(base+'/:kind/:id',write,async(r,reply)=>{try{empty.parse(r.query);const p=source.parse(r.params);return await service.upload(actor(r),p.kind,p.id,evidenceUpload.parse(r.body));}catch(e){return error(reply,r,e);}});
 app.get(base+'/:kind/:id/:fileId',read,async(r,reply)=>{try{empty.parse(r.query);const p=file.parse(r.params),result=await service.download(actor(r),p.kind,p.id,p.fileId);
  return reply.type(result.mime).header('Content-Disposition','attachment; filename="hoa-evidence.'+(result.mime==='application/pdf'?'pdf':result.mime==='image/png'?'png':'jpg')+'"').header('Content-Security-Policy',"default-src 'none'; sandbox").send(result.content);
 }catch(e){return error(reply,r,e);}});
 app.post(base+'/:kind/:id/:fileId/revoke',write,async(r,reply)=>{try{empty.parse(r.query);z.object({confirmed:z.literal(true)}).strict().parse(r.body);const p=file.parse(r.params);return await service.revoke(actor(r),p.kind,p.id,p.fileId);}catch(e){return error(reply,r,e);}});
}
export async function mountPropertyPrivateEvidenceIfEnabled(app:FastifyInstance){
 if(process.env.OPERATOROS_HOA_PRIVATE_EVIDENCE_ENABLED!=='1')return false;
 await verifyPropertyPrivateEvidenceSchema(databasePool);
 registerPropertyPrivateEvidenceRoutes(app);return true;
}
