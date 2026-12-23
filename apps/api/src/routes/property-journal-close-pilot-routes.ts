import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug,isPropertyPortalOnly} from '../lib/industry/property-case-fence.js';
import {requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyJournalClosePilot} from '../lib/industry/property-journal-close-pilot.js';

const path='/v1/modules/hoa-property-management/industry-operations/journal-close-preview/:fund/:period';
const scope=z.object({fund:z.enum(['operating','reserve']),period:z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/)}).strict();
const recoveryScope=scope.extend({requestId:z.string().uuid().transform(s=>s.toLowerCase())}).strict();
const request=z.object({requestId:z.string().uuid().transform(s=>s.toLowerCase()),command:z.unknown(),confirmed:z.literal(true)}).strict();
type Request=FastifyRequest & {tenantContext?:TenantContext;tenantModuleAccessLevel?:string;
 authSession?:{sessionType:string;tenantId?:string;moduleId?:string};user?:{id:string;status:string;deletedAt?:Date|null}};
type Pilot={tenantId:string;preparerId:string;reviewerId:string;pool:Pool};
const unavailable=(reply:FastifyReply)=>reply.code(404).send({error:'Exact journal preview is unavailable or changed.'});
const unresolved=(reply:FastifyReply)=>reply.code(503).send({error:'Journal result could not be confirmed. Read the period and retry the exact original command.'});

/** Explicit isolated pilot only. Not registered in the production router. */
export function registerPropertyJournalClosePilotRoutes(app:FastifyInstance,pilot?:Pilot){
 if(!pilot)return;
 const {tenantId,preparerId,reviewerId}=z.object({tenantId:z.string().uuid(),preparerId:z.string().uuid(),reviewerId:z.string().uuid()})
  .refine(ids=>ids.preparerId!==ids.reviewerId).parse(pilot);
 const service=propertyJournalClosePilot(pilot.pool,async(db,actor,role,membershipId)=>{
  if(actor.tenantId!==tenantId||actor.actorId!==(role==='preparer'?preparerId:reviewerId))return false;
  const auth=await db.query<{role:string}>(`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.id::text=$3 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u`,[actor.tenantId,actor.actorId,membershipId]);
  if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.actorId))return false;
  if(['owner','admin'].includes(auth.rows[0].role))return true;
  const grant=await db.query(`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
      AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL FOR SHARE OF a`,[actor.tenantId,actor.actorId]);
  return grant.rows.length>0;
 });
 const actor=(req:FastifyRequest)=>{
  const {tenantContext:ctx,authSession:session,tenantModuleAccessLevel:level,user}=req as Request;
  if(!ctx||ctx.tenantId!==tenantId||ctx.status!=='active'||ctx.viaPlatformRole||!ctx.membershipRole||
    ctx.membershipRole==='viewer'||!['manager','module_admin'].includes(level??'')&&!['owner','admin'].includes(ctx.membershipRole)||
    !user||user.status!=='active'||user.deletedAt||![preparerId,reviewerId].includes(user.id)||
    session?.sessionType!=='module'||session.tenantId!==tenantId||session.moduleId!==propertyModuleSlug)return null;
  return {tenantId,actorId:user.id};
 };
 const options={bodyLimit:16_384,onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 const access=requireTenantModuleAccess(propertyModuleSlug);
 app.get(path,{...options,preHandler:[access]},async(req,reply)=>{
  const who=actor(req),selection=scope.safeParse(req.params);if(!who||!selection.success)return unavailable(reply);
  try{const result=await service.read(who,{...selection.data,tenantId:who.tenantId});return result??unavailable(reply);}
  catch{return unresolved(reply);}
 });
 app.get(path+'/requests/:requestId',{...options,preHandler:[access]},async(req,reply)=>{
  const who=actor(req),selection=recoveryScope.safeParse(req.params);if(!who||!selection.success)return unavailable(reply);
  try{const {requestId,...selected}=selection.data;const result=await service.readRequest(who,{...selected,tenantId:who.tenantId},requestId);return result??unavailable(reply);}
  catch{return unresolved(reply);}
 });
 app.post(path,{...options,preHandler:[access,requireTenantModuleWriteAccess]},async(req,reply)=>{
  const who=actor(req),selection=scope.safeParse(req.params);if(!who||!selection.success)return unavailable(reply);
  const payload=request.safeParse(req.body);if(!payload.success)return reply.code(400).send({error:'Confirm the exact immutable command.'});
  try{const result=await service.execute(who,{...selection.data,tenantId:who.tenantId},payload.data.requestId,payload.data.command);
   return result??unavailable(reply);}
  catch{return unresolved(reply);}
 });
}
