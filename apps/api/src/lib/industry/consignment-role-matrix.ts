import type {FastifyInstance} from 'fastify';
import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../tenant-auth.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
const slug='consignment',path='/v1/modules/consignment/industry-operations/role-matrix';
type Level='none'|'viewer'|'user'|'manager';
function matrix(role:string,level:Level,viaPlatformRole=false){
 const write=level!=='none'&&level!=='viewer'&&(role!=='viewer'||viaPlatformRole),manager=write&&(level==='manager'||level==='user'&&['owner','admin'].includes(role));
 return {generalModule:level!=='none',counterWrites:write,managerDesk:manager,independentManagerReview:manager,privatePortalRequiresSeparateRelease:true,bookkeeperOnlyGrantAvailable:false,creditTenderAvailable:false};
}
/** Inspect the actual central entitlement; do not mint roles or broaden the
 * read-only statement pilot into general access. Other identities require an
 * exact current tenant membership and existing manager authority. */
export function registerConsignmentRoleMatrix(app:FastifyInstance,manage:(r:unknown)=>boolean){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug)],managerGuards=[...guards,requireTenantModuleWriteAccess];
 app.get(path,{preHandler:guards},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const req=r as unknown as {tenantContext:TenantContext;tenantModuleAccessLevel:Level};
  const c=req.tenantContext,l=req.tenantModuleAccessLevel;
  if(!['viewer','user','manager'].includes(l)||!c)return reply.code(403).send({error:'Current access is unavailable.'});
  return {tenantId:c.tenantId,membershipRole:c.membershipRole,effectiveRole:c.role,level:l,viaPlatformRole:c.viaPlatformRole,capabilities:matrix(c.role,l,c.viaPlatformRole)};
 });
 app.post(path+'/lookup',{preHandler:managerGuards,bodyLimit:1024},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Existing manager access required.'});
  const req=r as unknown as {tenantContext:TenantContext;user:{id:string}},t=req.tenantContext.tenantId,body=r.body as Record<string,unknown>;
  if(!body||Object.keys(body).length!==1||typeof body.email!=='string'||body.email.trim()!==body.email||body.email.length>320||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))return reply.code(400).send({error:'Enter one known member email.'});
  if(req.tenantContext.viaPlatformRole)return reply.code(403).send({error:'Use a current tenant manager membership.'});
  try{const result=await db.execute<{id:string;role:string}>(sql`SELECT u.id,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.tenant_id=${t} AND lower(u.email)=lower(${body.email}) AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' AND t.status='active' LIMIT 2`);if(result.rows.length!==1)return reply.code(404).send({error:'Exact active membership unavailable.'});
   const member=result.rows[0],actual=await resolveTenantModuleAccess(member.id,t,slug),current=await resolveTenantModuleAccess(req.user.id,t,slug);
   if(!current.hasAccess||current.viaPlatformRole||!(current.accessLevel==='manager'||current.accessLevel==='user'&&['owner','admin'].includes(req.tenantContext.membershipRole??''))||actual.viaPlatformRole)return reply.code(404).send({error:'Exact active membership unavailable.'});
   const level:Level=actual.hasAccess&&['viewer','user','manager'].includes(actual.accessLevel)?actual.accessLevel as Level:'none';
   return {tenantId:t,userId:member.id,membershipRole:member.role,level,reason:actual.reason,capabilities:matrix(member.role,level)};
  }catch{return reply.code(503).send({error:'Current membership and entitlement could not be resolved.'});}
 });
}
