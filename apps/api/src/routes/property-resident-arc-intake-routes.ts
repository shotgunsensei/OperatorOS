import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug,isPropertyPortalOnly} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError} from '../lib/industry/property-cases.js';

const base='/v1/modules/'+slug+'/resident-architectural-intake';
const kind='private_hoa_arc_resident_intake_v1';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const version=z.number().int().min(1).max(2147483646);
const title=z.string().trim().min(4).max(120);
const summary=z.string().trim().min(10).max(1500);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const epoch=z.string().regex(/^\d+(?:\.\d{1,6})?$/);
const submitted=z.object({unitId:id,unitVersion:version,title,summary}).strict();
const command=submitted.extend({confirmed:z.literal(true)}).strict();
const stored=submitted.extend({membershipId:id,grantEpoch:epoch,principalEpoch:epoch,moduleGrantKey:digest,digest,convertedBy:id.nullable(),convertedAt:z.string().datetime().nullable()}).strict();
const path=z.object({requestId:id}).strict();
const review=z.object({expectedVersion:z.literal(1),digest,confirmed:z.literal(true)}).strict();
const empty=z.object({}).strict();
type Source=z.output<typeof stored>;
type Row={id:string;created_by_user_id:string;status:string;version:number;data:unknown;created_at:Date};
type Scope={tenant:string;actor:string;portal:boolean;manager:boolean;level:string};
type Binding={unitId:string;unitVersion:number;membershipId:string;grantEpoch:string;principalEpoch:string;moduleGrantKey:string;label:string};
const notFound=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(tenant:string,requestId:string,actor:string,s:Omit<Source,'digest'|'convertedBy'|'convertedAt'>)=>
 createHash('sha256').update(JSON.stringify(['hoa-arc-resident-intake-v1',tenant,requestId,actor,s.unitId,s.unitVersion,s.membershipId,s.grantEpoch,s.principalEpoch,s.moduleGrantKey,s.title,s.summary])).digest('hex');

export function residentArcIntakeEnabled(tenant:string,environment:NodeJS.ProcessEnv=process.env){
 return environment.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED==='1'&&id.safeParse(environment.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID).success&&
  environment.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID===tenant;
}

function scope(r:FastifyRequest):Scope {
 const a=r as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
 const c=a.tenantContext;
 if(!c||c.suspended||c.viaPlatformRole||!c.membershipRole||!residentArcIntakeEnabled(c.tenantId))throw notFound();
 const portal=a.hoaPortalOnly===true;
 const manager=!portal&&(a.tenantModuleAccessLevel==='manager'||(a.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(c.membershipRole)));
 return {tenant:c.tenantId,actor:a.user.id,portal,manager,level:a.tenantModuleAccessLevel};
}
async function transaction<T>(fn:(db:PoolClient)=>Promise<T>):Promise<T>{
 const db=await databasePool.connect();
 try{await db.query('BEGIN');const out=await fn(db);await db.query('COMMIT');return out;}
 catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
async function currentMembership(db:PoolClient,tenant:string,actor:string){
 const r=await db.query<{membershipId:string;role:string}>(`
 SELECT m.id AS "membershipId",m.role FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id
 WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL AND t.status='active'
 FOR SHARE OF m,u,t`,[tenant,actor]);
 return r.rows.length===1?r.rows[0]:null;
}
async function moduleBinding(db:PoolClient,tenant:string,actor:string,role:string){
 const enabled=await db.query<{id:string;allow:boolean;changed:string}>(`
 SELECT tm.id,tm.allow_all_members AS allow,extract(epoch from tm.updated_at)::text AS changed
 FROM tenant_modules tm JOIN modules mod ON mod.id=tm.module_id
 WHERE tm.tenant_id=$1 AND mod.slug=$2 AND mod.archived_at IS NULL AND mod.status IN ('live','beta','active')
 AND tm.status IN ('enabled','trial','purchased','beta') FOR SHARE OF tm`,[tenant,slug]);
 if(enabled.rows.length!==1)return null;
 const grants=await db.query<{id:string;level:string;changed:string}>(`SELECT a.id,a.access_level AS level,extract(epoch from a.updated_at)::text AS changed
 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
 WHERE a.tenant_id=$1 AND a.user_id=$2 AND mod.slug=$3 AND mod.archived_at IS NULL FOR SHARE OF a`,[tenant,actor,slug]);
 if(grants.rows.length>1||grants.rows.some(g=>!['user','manager','module_user','module_admin'].includes(g.level)))return null;
 if(!grants.rows.length&&!enabled.rows[0].allow&&!['owner','admin'].includes(role))return null;
 return createHash('sha256').update(JSON.stringify([enabled.rows[0],grants.rows[0]??null])).digest('hex');
}
async function manager(db:PoolClient,s:Scope){
 if(!s.manager||s.portal)throw noManager();
 const m=await currentMembership(db,s.tenant,s.actor);
 if(!m||m.role==='viewer'||!(await moduleBinding(db,s.tenant,s.actor,m.role))||await isPropertyPortalOnly(db,s.tenant,s.actor))throw noManager();
 if(!['owner','admin'].includes(m.role)){
  const r=await db.query(`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin') AND mod.slug=$3 AND mod.archived_at IS NULL FOR SHARE OF a`,[s.tenant,s.actor,slug]);
  if(r.rows.length!==1)throw noManager();
 }
}
async function resident(db:PoolClient,tenant:string,actor:string,unitId?:string):Promise<Binding[]>{
 const membership=await currentMembership(db,tenant,actor);
 if(!membership||membership.role!=='member')return [];
 const p=await db.query<{epoch:string}>(`SELECT extract(epoch from limited_at)::text AS epoch FROM hoa_case_portal_principals
 WHERE tenant_id=$1 AND user_id=$2 FOR SHARE`,[tenant,actor]);
 if(p.rows.length!==1)return [];
 const moduleGrantKey=await moduleBinding(db,tenant,actor,membership.role);if(!moduleGrantKey)return [];
 const rows=await db.query<{unitId:string;unitVersion:number;grantEpoch:string;label:string}>(`
 SELECT u.id AS "unitId",u.version AS "unitVersion",extract(epoch from r.changed_at)::text AS "grantEpoch",
 concat_ws(' · ',u.data->>'propertyName',u.data->>'unitCode') AS label
 FROM hoa_case_residents r JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
 WHERE r.tenant_id=$1 AND r.user_id=$2 AND r.active AND u.deleted_at IS NULL AND u.status='active'
 AND u.module_slug=$3 AND u.item_type='industry_v1:unit' AND ($4::varchar IS NULL OR u.id=$4)
 ORDER BY u.id LIMIT 101 FOR SHARE OF r,u`,[tenant,actor,slug,unitId??null]);
 if(rows.rows.length>100)throw conflict();
 return rows.rows.map(row=>({...row,membershipId:membership.membershipId,principalEpoch:p.rows[0].epoch,moduleGrantKey}));
}
const same=(a:Source,b:Binding)=>a.unitId===b.unitId&&a.unitVersion===b.unitVersion&&a.membershipId===b.membershipId&&a.grantEpoch===b.grantEpoch&&a.principalEpoch===b.principalEpoch&&a.moduleGrantKey===b.moduleGrantKey;
function source(row:Row,tenant:string){
 const s=stored.safeParse(row.data);
 if(!s.success||s.data.digest!==hash(tenant,row.id,row.created_by_user_id,s.data)||
  !(row.status==='received'&&row.version===1&&s.data.convertedBy===null&&s.data.convertedAt===null||
    row.status==='forwarded'&&row.version===2&&!!s.data.convertedBy&&!!s.data.convertedAt))throw conflict();
 return s.data;
}
const projection=(r:Row,s:Source,b:Binding,forManager:boolean)=>({id:r.id,version:r.version,status:r.status,unitId:b.unitId,unitVersion:b.unitVersion,
 unitLabel:b.label,title:s.title,summary:s.summary,submittedAt:r.created_at.toISOString(),...(forManager?{digest:s.digest,canForward:r.status==='received'}:{})});
async function find(db:PoolClient,tenant:string,requestId:string,lock=false){
 const r=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
 WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL ${lock?'FOR UPDATE':''}`,[tenant,requestId,slug,kind]);
 if(r.rows.length!==1)throw notFound();
 return r.rows[0];
}
async function exact(db:PoolClient,s:Scope,row:Row,managerView:boolean){
 if(!managerView&&row.created_by_user_id!==s.actor)throw notFound();
 const data=source(row,s.tenant);
 const binding=(await resident(db,s.tenant,row.created_by_user_id,data.unitId))[0];
 if(!binding||!same(data,binding))throw notFound();
 return {data,binding};
}
function fail(r:FastifyRequest,reply:FastifyReply,e:unknown){
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact architectural request fields.'});
 if(e instanceof PropertyCaseError){
  const status=e.code==='HOA_MANAGER_REQUIRED'?403:e.code==='HOA_CASE_CONFLICT'?409:404;
  return reply.code(status).send({error:status===409?'The exact request or unit changed. Refresh and recheck.':'This private request is not available.'});
 }
 r.log.error('HOA resident architectural intake operation failed');
 return reply.code(503).send({error:'Could not confirm the operation. Recheck the exact request.'});
}
export function registerPropertyResidentArcIntake(app:FastifyInstance){
 if(process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED!=='1'||!id.safeParse(process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID).success)return;
 const read={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
  preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/mine',read,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r);if(!s.portal)throw notFound();
   return await transaction(async db=>{
    const units=await resident(db,s.tenant,s.actor);
    const all=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
      WHERE tenant_id=$1 AND created_by_user_id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL ORDER BY created_at DESC,id LIMIT 101`,[s.tenant,s.actor,slug,kind]);
    const requests=[];for(const row of all.rows.slice(0,100)){
      const a=source(row,s.tenant);const b=units.find(u=>same(a,u));if(b)requests.push(projection(row,a,b,false));
    }
    return {tenantId:s.tenant,units:units.map(b=>({id:b.unitId,version:b.unitVersion,label:b.label})),requests,truncated:all.rows.length>100};
   });
  }catch(e){return fail(r,reply,e);}
 });
 app.get(base+'/queue',read,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r);return await transaction(async db=>{
   await manager(db,s);
   const all=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND deleted_at IS NULL ORDER BY (status='received') DESC,created_at DESC,id LIMIT 101`,[s.tenant,slug,kind]);
   const requests=[];for(const row of all.rows.slice(0,100)){
    const a=source(row,s.tenant),b=(await resident(db,s.tenant,row.created_by_user_id,a.unitId))[0];
    if(b&&same(a,b))requests.push(projection(row,a,b,true));
   }
   return {tenantId:s.tenant,requests,truncated:all.rows.length>100};
  });}catch(e){return fail(r,reply,e);}
 });
 app.get(base+'/:requestId',read,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params);
   return await transaction(async db=>{
    if(s.manager)await manager(db,s);else if(!s.portal)throw notFound();
    const row=await find(db,s.tenant,p.requestId);
    const a=await exact(db,s,row,s.manager);
    return projection(row,a.data,a.binding,s.manager);
   });
  }catch(e){return fail(r,reply,e);}
 });
 app.put(base+'/:requestId',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),{requestId}=path.parse(r.params),input=command.parse(r.body);
   if(!s.portal||s.level!=='user'&&s.level!=='manager')throw notFound();
   const result=await transaction(async db=>{
    const b=(await resident(db,s.tenant,s.actor,input.unitId))[0];
    if(!b||b.unitVersion!==input.unitVersion)throw notFound();
    const d={unitId:input.unitId,unitVersion:input.unitVersion,title:input.title,summary:input.summary,membershipId:b.membershipId,grantEpoch:b.grantEpoch,principalEpoch:b.principalEpoch,moduleGrantKey:b.moduleGrantKey};
    const hashed=hash(s.tenant,requestId,s.actor,d);
    const saved=await db.query<Row>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
     VALUES($1,$2,$3,$4,$5,'Private architectural intake','received',$6::jsonb) ON CONFLICT(id) DO NOTHING
     RETURNING id,created_by_user_id,status,version,data,created_at`,[requestId,s.tenant,s.actor,slug,kind,JSON.stringify({...d,digest:hashed,convertedBy:null,convertedAt:null})]);
    const row=saved.rows[0]??await find(db,s.tenant,requestId,true),a=await exact(db,s,row,false);
    if(a.data.digest!==hashed)throw conflict();
    return {status:saved.rowCount===1?201:200,body:projection(row,a.data,a.binding,false)};
   });return reply.code(result.status).send(result.body);
  }catch(e){return fail(r,reply,e);}
 });
 app.put(base+'/:requestId/forward',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),{requestId}=path.parse(r.params),input=review.parse(r.body);
   return await transaction(async db=>{
    await manager(db,s);
    // Lock the authenticated source before taking the receipt row lock; this
    // matches resident submission and prevents revocation races.
    const before=await find(db,s.tenant,requestId),a=await exact(db,s,before,true);
    const row=await find(db,s.tenant,requestId,true),d=source(row,s.tenant);
    if(d.digest!==a.data.digest||d.digest!==input.digest)throw conflict();
    if(row.status==='forwarded'){
     if(d.convertedBy!==s.actor)throw conflict();
     return projection(row,d,a.binding,true);
    }
    if(row.version!==input.expectedVersion)throw conflict();
    const native=await db.query(`INSERT INTO hoa_arc_cases(tenant_id,case_id,unit_id,title,author_id)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,case_id) DO NOTHING RETURNING case_id`,[s.tenant,requestId,d.unitId,d.title,s.actor]);
    if(native.rowCount!==1)throw conflict();
    await db.query(`INSERT INTO hoa_arc_packets(tenant_id,case_id,revision,draft_id,summary,amendment_reason)
      VALUES($1,$2,1,$2,$3,NULL)`,[s.tenant,requestId,d.summary]);
    const converted={...d,convertedBy:s.actor,convertedAt:new Date().toISOString()};
    const saved=await db.query<Row>(`UPDATE module_workflow_items SET status='forwarded',version=2,updated_at=now(),data=$3::jsonb
     WHERE tenant_id=$1 AND id=$2 AND version=1 RETURNING id,created_by_user_id,status,version,data,created_at`,[s.tenant,requestId,JSON.stringify(converted)]);
    if(saved.rowCount!==1)throw conflict();
    return projection(saved.rows[0],converted,a.binding,true);
   });
  }catch(e){return fail(r,reply,e);}
 });
}
