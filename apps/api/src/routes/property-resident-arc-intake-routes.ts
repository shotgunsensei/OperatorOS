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
const stored=submitted.extend({membershipId:id,grantEpoch:epoch,principalEpoch:epoch,moduleGrantKey:digest,digest,convertedBy:id.nullable(),convertedAt:z.string().datetime().nullable(),withdrawnAt:z.string().datetime().optional(),withdrawalDigest:digest.optional(),replacesRequestId:id.optional(),priorWithdrawalDigest:digest.optional()}).strict();
const path=z.object({requestId:id}).strict();
const review=z.object({expectedVersion:z.literal(1),digest,confirmed:z.literal(true)}).strict();
const empty=z.object({}).strict();
type Source=z.output<typeof stored>;
type Row={id:string;created_by_user_id:string;status:string;version:number;data:unknown;created_at:Date};
export type Scope={tenant:string;actor:string;portal:boolean;manager:boolean;level:string};
export type Binding={unitId:string;unitVersion:number;membershipId:string;grantEpoch:string;principalEpoch:string;moduleGrantKey:string;label:string};
const notFound=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(tenant:string,requestId:string,actor:string,s:Omit<Source,'digest'|'convertedBy'|'convertedAt'>)=>
 createHash('sha256').update(JSON.stringify(['hoa-arc-resident-intake-v1',tenant,requestId,actor,s.unitId,s.unitVersion,s.membershipId,s.grantEpoch,s.principalEpoch,s.moduleGrantKey,s.title,s.summary,...(s.replacesRequestId?[s.replacesRequestId,s.priorWithdrawalDigest]:[])])).digest('hex');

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
export async function manager(db:PoolClient,s:Scope){
 if(!s.manager||s.portal)throw noManager();
 const m=await currentMembership(db,s.tenant,s.actor);
 if(!m||m.role==='viewer'||!(await moduleBinding(db,s.tenant,s.actor,m.role))||await isPropertyPortalOnly(db,s.tenant,s.actor))throw noManager();
 if(!['owner','admin'].includes(m.role)){
  const r=await db.query(`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin') AND mod.slug=$3 AND mod.archived_at IS NULL FOR SHARE OF a`,[s.tenant,s.actor,slug]);
  if(r.rows.length!==1)throw noManager();
 }
}
export async function resident(db:PoolClient,tenant:string,actor:string,unitId?:string):Promise<Binding[]>{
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
const withdrawalHash=(tenant:string,rowId:string,actor:string,sourceDigest:string,at:string)=>createHash('sha256').update(JSON.stringify(['hoa-arc-intake-withdrawal-v1',tenant,rowId,actor,sourceDigest,at])).digest('hex');
function source(row:Row,tenant:string){
 const s=stored.safeParse(row.data);
 if(!s.success||Boolean(s.data.replacesRequestId)!==Boolean(s.data.priorWithdrawalDigest)||s.data.replacesRequestId===row.id||s.data.digest!==hash(tenant,row.id,row.created_by_user_id,s.data)||
  !(row.status==='received'&&row.version===1&&s.data.convertedBy===null&&s.data.convertedAt===null&&!s.data.withdrawnAt&&!s.data.withdrawalDigest||
    row.status==='forwarded'&&row.version===2&&!!s.data.convertedBy&&!!s.data.convertedAt&&!s.data.withdrawnAt&&!s.data.withdrawalDigest||
    row.status==='withdrawn'&&row.version===2&&s.data.convertedBy===null&&s.data.convertedAt===null&&!!s.data.withdrawnAt&&
      s.data.withdrawalDigest===withdrawalHash(tenant,row.id,row.created_by_user_id,s.data.digest,s.data.withdrawnAt)))throw conflict();
 return s.data;
}
const projection=(r:Row,s:Source,b:Binding,forManager:boolean)=>({id:r.id,version:r.version,status:r.status,unitId:b.unitId,unitVersion:b.unitVersion,
 unitLabel:b.label,title:s.title,summary:s.summary,submittedAt:r.created_at.toISOString(),...(s.replacesRequestId?{replacesRequestId:s.replacesRequestId}:{}),...(forManager?{digest:s.digest,canForward:r.status==='received'}:{})});
async function find(db:PoolClient,tenant:string,requestId:string,lock=false){
 const r=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
 WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL ${lock?'FOR UPDATE':''}`,[tenant,requestId,slug,kind]);
 if(r.rows.length!==1)throw notFound();
 return r.rows[0];
}
async function verifyPredecessor(db:PoolClient,tenant:string,row:Row,data:Source){
 if(!data.replacesRequestId)return;
 const prior=await find(db,tenant,data.replacesRequestId),p=source(prior,tenant);
 if(prior.status!=='withdrawn'||prior.version!==2||prior.created_by_user_id!==row.created_by_user_id||
   p.withdrawalDigest!==data.priorWithdrawalDigest||p.unitId!==data.unitId||p.unitVersion!==data.unitVersion||
   p.membershipId!==data.membershipId||p.grantEpoch!==data.grantEpoch||p.principalEpoch!==data.principalEpoch||
   p.moduleGrantKey!==data.moduleGrantKey||row.id!==stableId(['hoa-arc-intake-resubmission-v1',tenant,row.created_by_user_id,prior.id]))throw conflict();
}
async function exact(db:PoolClient,s:Scope,row:Row,managerView:boolean){
 if(!managerView&&row.created_by_user_id!==s.actor)throw notFound();
 const data=source(row,s.tenant);
 await verifyPredecessor(db,s.tenant,row,data);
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
      const a=source(row,s.tenant);const b=units.find(u=>same(a,u));if(b){await verifyPredecessor(db,s.tenant,row,a);requests.push(projection(row,a,b,false));}
    }
    return {tenantId:s.tenant,...(dispositionEnabled()?{dispositionEnabled:true}:{}),units:units.map(b=>({id:b.unitId,version:b.unitVersion,label:b.label})),requests,truncated:all.rows.length>100};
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
    if(b&&same(a,b)){await verifyPredecessor(db,s.tenant,row,a);requests.push(projection(row,a,b,true));}
   }
   return {tenantId:s.tenant,...(dispositionEnabled()?{dispositionEnabled:true}:{}),requests,truncated:all.rows.length>100};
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
    if(a.data.digest!==hashed||row.status==='withdrawn')throw conflict();
    return {status:saved.rowCount===1?201:200,body:projection(row,a.data,a.binding,false)};
   });return reply.code(result.status).send(result.body);
  }catch(e){return fail(r,reply,e);}
 });
 app.put(base+'/:requestId/withdraw',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),{requestId}=path.parse(r.params);
   const input=z.object({expectedVersion:z.literal(1),confirmed:z.literal(true)}).strict().parse(r.body);
   if(!s.portal||s.level!=='user'&&s.level!=='manager')throw notFound();
   return await transaction(async db=>{
    // Use the same grant-before-receipt lock order as native forwarding.
    const before=await find(db,s.tenant,requestId),a=await exact(db,s,before,false);
    const row=await find(db,s.tenant,requestId,true),d=source(row,s.tenant);
    if(row.created_by_user_id!==s.actor||d.digest!==a.data.digest)throw conflict();
    if(row.status==='withdrawn')return projection(row,d,a.binding,false);
    if(row.status!=='received'||row.version!==input.expectedVersion)throw conflict();
    const native=await db.query('SELECT 1 FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2',[s.tenant,requestId]);
    if(native.rows.length)throw conflict();
    const withdrawnAt=new Date().toISOString();
    const removed={...d,withdrawnAt,withdrawalDigest:withdrawalHash(s.tenant,row.id,s.actor,d.digest,withdrawnAt)};
    const saved=await db.query<Row>(`UPDATE module_workflow_items SET status='withdrawn',version=2,updated_at=now(),data=$3::jsonb
      WHERE tenant_id=$1 AND id=$2 AND version=1 AND status='received' RETURNING id,created_by_user_id,status,version,data,created_at`,
      [s.tenant,requestId,JSON.stringify(removed)]);
    if(saved.rowCount!==1)throw conflict();
    return projection(saved.rows[0],removed,a.binding,false);
   });
  }catch(e){return fail(r,reply,e);}
 });
 // A successor is a fresh intake, deterministically linked to one exact withdrawn original.
 const replacementId=(s:Scope,original:string)=>stableId(['hoa-arc-intake-resubmission-v1',s.tenant,s.actor,original]);
 async function replacementOriginal(db:PoolClient,s:Scope,requestId:string,lock=false){
  if(!s.portal||s.level!=='user'&&s.level!=='manager')throw notFound();
  const before=await find(db,s.tenant,requestId),a=await exact(db,s,before,false);
  const row=lock?await find(db,s.tenant,requestId,true):before,d=source(row,s.tenant);
  if(row.status!=='withdrawn'||row.version!==2||row.created_by_user_id!==s.actor||d.digest!==a.data.digest||!d.withdrawalDigest)throw conflict();
  return {row,data:d,binding:a.binding};
 }
 async function replacementRead(db:PoolClient,s:Scope,original:Awaited<ReturnType<typeof replacementOriginal>>){
  const row=await find(db,s.tenant,replacementId(s,original.row.id)),a=await exact(db,s,row,false);
  if(a.data.replacesRequestId!==original.row.id||a.data.priorWithdrawalDigest!==original.data.withdrawalDigest||
    !same(a.data,original.binding))throw conflict();
  return projection(row,a.data,a.binding,false);
 }
 app.get(base+'/:requestId/replacement',read,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),{requestId}=path.parse(r.params);
   return await transaction(async db=>replacementRead(db,s,await replacementOriginal(db,s,requestId)));
  }catch(e){return fail(r,reply,e);}
 });
 app.put(base+'/:requestId/resubmit',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),{requestId}=path.parse(r.params);
   const input=z.object({expectedVersion:z.literal(2),title,summary,confirmed:z.literal(true)}).strict().parse(r.body);
   const result=await transaction(async db=>{
    const original=await replacementOriginal(db,s,requestId,true),d=original.data,b=original.binding;
    if(d.title===input.title&&d.summary===input.summary)throw conflict();
    const nextId=replacementId(s,requestId);
    const fresh={unitId:b.unitId,unitVersion:b.unitVersion,title:input.title,summary:input.summary,membershipId:b.membershipId,
      grantEpoch:b.grantEpoch,principalEpoch:b.principalEpoch,moduleGrantKey:b.moduleGrantKey,
      replacesRequestId:requestId,priorWithdrawalDigest:d.withdrawalDigest};
    const hashed=hash(s.tenant,nextId,s.actor,fresh);
    const saved=await db.query<Row>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Private architectural intake','received',$6::jsonb) ON CONFLICT(id) DO NOTHING
      RETURNING id,created_by_user_id,status,version,data,created_at`,
      [nextId,s.tenant,s.actor,slug,kind,JSON.stringify({...fresh,digest:hashed,convertedBy:null,convertedAt:null})]);
    const receipt=await replacementRead(db,s,original);
    if(receipt.title!==input.title||receipt.summary!==input.summary)throw conflict();
    return {status:saved.rowCount===1?201:200,body:receipt};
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
    if(row.status!=='received'||row.version!==input.expectedVersion)throw conflict();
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
 mountDisposition(app,read,write);
}

/** An explicitly released status-only disposition. Native review reasons and
 * identities stay in the native author/reviewer boundary. The original intake
 * grant is rechecked for every view and mutation. */
const releaseKind='private_hoa_arc_resident_disposition_v1';
const correctionKind='private_hoa_arc_resident_correction_v1';
const outcome=z.enum(['recommended','not_recommended','more_information']);
const dispositionEnabled=()=>process.env.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED==='1';
const nativeRevision=z.number().int().min(1).max(9999);
const releasedData=z.object({requestId:id,sourceDigest:digest,revision:nativeRevision,decisionHash:digest,outcome,
 releasedBy:id,issuedAt:z.string().datetime(),withdrawnBy:id.nullable(),withdrawnAt:z.string().datetime().nullable()}).strict();
const correctionData=z.object({requestId:id,sourceDigest:digest,releaseId:id,revision:nativeRevision,decisionHash:digest,
 summary,reason:z.string().trim().min(8).max(300),digest,forwardedBy:id.nullable(),forwardedAt:z.string().datetime().nullable()}).strict();
type Release=z.output<typeof releasedData>;
type Correction=z.output<typeof correctionData>;
type NativeCase={case_id:string;unit_id:string;title:string;author_id:string};
type NativePacket={revision:number;draft_id:string;summary:string;amendment_reason:string|null;reviewer_id:string|null;
 assigned_by:string|null;recused_at:Date|null;decided_at:Date|null;outcome:string|null;decision_reason:string|null;decision_hash:string|null};
type Decision={revision:number;hash:string;outcome:z.output<typeof outcome>};
type ReviewContext={scope:Scope;original:Row;originalData:Source;native:NativeCase;latest:NativePacket};
const nativeFields='revision,draft_id,summary,amendment_reason,reviewer_id,assigned_by,recused_at,decided_at,outcome,decision_reason,decision_hash';
const sha=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function stableId(values:unknown[]){
 const h=sha(values);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
const releaseId=(c:ReviewContext,revision:number)=>stableId(['hoa-arc-resident-disposition-v1',c.scope.tenant,c.native.case_id,revision]);
const correctionId=(c:ReviewContext,release:string)=>stableId(['hoa-arc-resident-correction-v1',c.scope.tenant,c.native.case_id,release]);
function verifiedDecision(c:NativeCase,p:NativePacket):Decision|null{
 if(!p.decided_at)return null;
 const state=outcome.safeParse(p.outcome);
 if(!state.success||!p.reviewer_id||p.reviewer_id===c.author_id||!p.assigned_by||p.recused_at||!p.decision_reason||!p.decision_hash)throw conflict();
 // The same stored digest and decision hash algorithm as native propertyArcService.
 const packetHash=sha([c.case_id,c.unit_id,c.title,p.revision,p.draft_id,p.summary,p.amendment_reason,p.reviewer_id]);
 if(sha([packetHash,state.data,p.decision_reason])!==p.decision_hash)throw conflict();
 return {revision:p.revision,hash:p.decision_hash,outcome:state.data};
}
async function nativePacket(db:PoolClient,s:Scope,requestId:string,revision?:number){
 const result=await db.query<NativePacket>(`SELECT ${nativeFields} FROM hoa_arc_packets
 WHERE tenant_id=$1 AND case_id=$2 AND ($3::integer IS NULL OR revision=$3)
 ORDER BY revision DESC LIMIT 1`,[s.tenant,requestId,revision??null]);
 if(!result.rows[0])throw notFound();
 return result.rows[0];
}
async function reviewContext(db:PoolClient,s:Scope,requestId:string,write=false):Promise<ReviewContext>{
 if(!dispositionEnabled())throw notFound();
 if(s.manager)await manager(db,s);else if(!s.portal)throw notFound();
 const original=await find(db,s.tenant,requestId);
 if(!s.manager&&original.created_by_user_id!==s.actor)throw notFound();
 const originalData=source(original,s.tenant);
 if(original.status!=='forwarded'||!originalData.convertedBy)throw notFound();
 // Only the same native author may release or forward; unrelated managers
 // have no way to read the decision or private correction through this route.
 if(s.manager&&originalData.convertedBy!==s.actor)throw notFound();
 // Match the native case-before-unit lock order of revisions and decisions.
 const found=await db.query<NativeCase>(`SELECT case_id,unit_id,title,author_id FROM hoa_arc_cases
 WHERE tenant_id=$1 AND case_id=$2 ${write?'FOR UPDATE':'FOR SHARE'}`,[s.tenant,requestId]);
 const native=found.rows[0];
 if(!native||native.unit_id!==originalData.unitId||native.title!==originalData.title||native.author_id!==originalData.convertedBy)throw notFound();
 await exact(db,s,original,s.manager);
 const first=await nativePacket(db,s,requestId,1);
 if(first.draft_id!==requestId||first.summary!==originalData.summary||first.amendment_reason!==null)throw conflict();
 const latest=await nativePacket(db,s,requestId);
 return {scope:s,original,originalData,native,latest};
}
async function privateRow(db:PoolClient,s:Scope,kind:string,rowId:string){
 const result=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
 WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL`,[s.tenant,rowId,slug,kind]);
 return result.rows[0]??null;
}
async function validateRelease(db:PoolClient,c:ReviewContext,row:Row){
 const parsed=releasedData.safeParse(row.data);if(!parsed.success)throw conflict();
 const r=parsed.data;
 if(r.requestId!==c.original.id||r.sourceDigest!==c.originalData.digest||row.id!==releaseId(c,r.revision)||r.releasedBy!==c.native.author_id||
  row.created_by_user_id!==c.native.author_id||
  !(row.status==='active'&&row.version===1&&r.withdrawnBy===null&&r.withdrawnAt===null||
    row.status==='withdrawn'&&row.version===2&&r.withdrawnBy===c.native.author_id&&r.withdrawnAt!==null&&Date.parse(r.withdrawnAt)>=Date.parse(r.issuedAt)))throw conflict();
 const p=await nativePacket(db,c.scope,c.original.id,r.revision);
 const d=verifiedDecision(c.native,p);
 if(!d||d.hash!==r.decisionHash||d.outcome!==r.outcome)throw conflict();
 return {row,data:r};
}
async function currentRelease(db:PoolClient,c:ReviewContext){
 const row=await privateRow(db,c.scope,releaseKind,releaseId(c,c.latest.revision));
 return row?validateRelease(db,c,row):null;
}
const correctionHash=(c:ReviewContext,record:Omit<Correction,'digest'|'forwardedBy'|'forwardedAt'>)=>
 sha(['hoa-arc-correction-v1',c.scope.tenant,c.original.created_by_user_id,record.requestId,record.sourceDigest,record.releaseId,record.revision,record.decisionHash,record.summary,record.reason]);
async function validateCorrection(db:PoolClient,c:ReviewContext,row:Row){
 const parsed=correctionData.safeParse(row.data);if(!parsed.success)throw conflict();
 const d=parsed.data;
 if(d.requestId!==c.original.id||d.sourceDigest!==c.originalData.digest||row.id!==correctionId(c,d.releaseId)||
  row.created_by_user_id!==c.original.created_by_user_id||d.digest!==correctionHash(c,d)||
  !(row.status==='received'&&row.version===1&&d.forwardedBy===null&&d.forwardedAt===null||
    row.status==='forwarded'&&row.version===2&&d.forwardedBy===c.native.author_id&&d.forwardedAt!==null))throw conflict();
 const releaseRow=await privateRow(db,c.scope,releaseKind,d.releaseId);if(!releaseRow)throw conflict();
 const release=await validateRelease(db,c,releaseRow);
 if(release.data.revision!==d.revision||release.data.decisionHash!==d.decisionHash||release.data.outcome==='recommended')throw conflict();
 const preceding=await nativePacket(db,c.scope,c.original.id,d.revision);
 if(preceding.summary===d.summary)throw conflict();
 if(row.status==='forwarded'){
  const successor=await nativePacket(db,c.scope,c.original.id,d.revision+1);
  if(successor.draft_id!==row.id||successor.summary!==d.summary||successor.amendment_reason!==d.reason)throw conflict();
 }
 const current=row.status==='received'&&release.row.status==='active'&&c.latest.revision===d.revision;
 return {row,data:d,current};
}
async function corrections(db:PoolClient,c:ReviewContext){
 const result=await db.query<Row>(`SELECT id,created_by_user_id,status,version,data,created_at FROM module_workflow_items
 WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND deleted_at IS NULL AND data->>'requestId'=$4
 ORDER BY created_at DESC,id LIMIT 51`,[c.scope.tenant,slug,correctionKind,c.original.id]);
 if(result.rows.length>50)throw conflict();
 const values=[];for(const row of result.rows)values.push(await validateCorrection(db,c,row));
 return values;
}
async function reviewState(db:PoolClient,c:ReviewContext){
 const current=verifiedDecision(c.native,c.latest);
 const release=await currentRelease(db,c);
 const entries=await corrections(db,c);
 const base={requestId:c.original.id,manager:c.scope.manager,
  corrections:entries.map(({row,data,current:actionable})=>({id:row.id,version:row.version,previousRevision:data.revision,
    status:row.status==='forwarded'?'forwarded':actionable?'received':'withheld',summary:data.summary,reason:data.reason,
    ...(c.scope.manager?{digest:data.digest,canForward:actionable,releaseId:data.releaseId}:{})}))};
 if(c.scope.manager)return {...base,decision:current?{revision:current.revision,decisionHash:current.hash,outcome:current.outcome}:null,
  release:release?{id:release.row.id,revision:release.data.revision,version:release.row.version,state:release.row.status}:null,
  canRelease:!!current&&current.revision<=9999&&!release,canWithdraw:release?.row.status==='active'};
 const active=release?.row.status==='active'&&current;
 return {...base,release:active&&release?{id:release.row.id,revision:release.data.revision,version:1,outcome:release.data.outcome}:null,
  canCorrect:!!(active&&release&&release.data.outcome!=='recommended'&&release.data.revision<9999&&!entries.some(e=>e.data.releaseId===release.row.id))};
}
const releaseCommand=z.object({revision:nativeRevision,decisionHash:digest,confirmed:z.literal(true)}).strict();
const withdrawCommand=releaseCommand.extend({releaseId:id,expectedVersion:z.literal(1)}).strict();
const correctionCommand=z.object({releaseId:id,revision:nativeRevision,summary,reason:z.string().trim().min(8).max(300),confirmed:z.literal(true)}).strict();
const correctionForward=z.object({releaseId:id,correctionId:id,expectedVersion:z.literal(1),digest,confirmed:z.literal(true)}).strict();
function mountDisposition(app:FastifyInstance,read:{onRequest:(_r:FastifyRequest,reply:FastifyReply)=>Promise<void>;preHandler:any[]},
 write:typeof read&{bodyLimit:number}){
 if(!dispositionEnabled())return;
 const route=base+'/:requestId/disposition';
 app.get(route,read,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params);
   return await transaction(async db=>reviewState(db,await reviewContext(db,s,p.requestId)));
  }catch(e){return fail(r,reply,e);}
 });
 app.put(route+'/release',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params),input=releaseCommand.parse(r.body);
   if(!s.manager)throw noManager();
   return await transaction(async db=>{
    const c=await reviewContext(db,s,p.requestId,true),d=verifiedDecision(c.native,c.latest);
    if(!d||d.revision!==input.revision||d.hash!==input.decisionHash)throw conflict();
    const prior=await currentRelease(db,c);
    if(prior){if(prior.row.status!=='active')throw conflict();return reviewState(db,c);}
    const key=releaseId(c,d.revision);
    const data:Release={requestId:c.original.id,sourceDigest:c.originalData.digest,revision:d.revision,decisionHash:d.hash,outcome:d.outcome,
     releasedBy:s.actor,issuedAt:new Date().toISOString(),withdrawnBy:null,withdrawnAt:null};
    const saved=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
     VALUES($1,$2,$3,$4,$5,'Private architecture disposition','active',$6::jsonb) ON CONFLICT(id) DO NOTHING`,[key,s.tenant,s.actor,slug,releaseKind,JSON.stringify(data)]);
    if(saved.rowCount!==1)throw conflict();
    return reviewState(db,c);
   });
  }catch(e){return fail(r,reply,e);}
 });
 app.put(route+'/withdraw',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params),input=withdrawCommand.parse(r.body);
   if(!s.manager)throw noManager();
   return await transaction(async db=>{
    const c=await reviewContext(db,s,p.requestId,true),d=verifiedDecision(c.native,c.latest),prior=await currentRelease(db,c);
    if(!d||d.revision!==input.revision||d.hash!==input.decisionHash||!prior||prior.row.id!==input.releaseId)throw conflict();
    if(prior.row.status==='withdrawn')return reviewState(db,c);
    if(prior.row.version!==input.expectedVersion)throw conflict();
    const data={...prior.data,withdrawnBy:s.actor,withdrawnAt:new Date().toISOString()};
    const saved=await db.query(`UPDATE module_workflow_items SET status='withdrawn',version=2,data=$3::jsonb,updated_at=now()
     WHERE tenant_id=$1 AND id=$2 AND version=1 AND item_type=$4`,[s.tenant,prior.row.id,JSON.stringify(data),releaseKind]);
    if(saved.rowCount!==1)throw conflict();
    return reviewState(db,c);
   });
  }catch(e){return fail(r,reply,e);}
 });
 app.put(route+'/correct',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params),input=correctionCommand.parse(r.body);
   if(!s.portal||s.manager||!['user','manager'].includes(s.level))throw notFound();
   return await transaction(async db=>{
    const c=await reviewContext(db,s,p.requestId,true),d=verifiedDecision(c.native,c.latest),release=await currentRelease(db,c);
    if(!d||!release||release.row.status!=='active'||release.row.id!==input.releaseId||d.revision!==input.revision||
     d.revision>=9999||d.outcome==='recommended'||c.latest.summary===input.summary)throw conflict();
    const key=correctionId(c,release.row.id);
    const data={requestId:c.original.id,sourceDigest:c.originalData.digest,releaseId:release.row.id,revision:d.revision,decisionHash:d.hash,
     summary:input.summary,reason:input.reason};
    const h=correctionHash(c,data);
    const prior=await privateRow(db,s,correctionKind,key);
    if(prior){const checked=await validateCorrection(db,c,prior);if(checked.data.digest!==h)throw conflict();return reviewState(db,c);}
    const saved=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
     VALUES($1,$2,$3,$4,$5,'Private architectural correction','received',$6::jsonb) ON CONFLICT(id) DO NOTHING`,[key,s.tenant,s.actor,slug,correctionKind,
     JSON.stringify({...data,digest:h,forwardedBy:null,forwardedAt:null})]);
    if(saved.rowCount!==1)throw conflict();
    return reviewState(db,c);
   });
  }catch(e){return fail(r,reply,e);}
 });
 app.put(route+'/forward-correction',write,async(r,reply)=>{
  try{empty.parse(r.query);const s=scope(r),p=path.parse(r.params),input=correctionForward.parse(r.body);
   if(!s.manager)throw noManager();
   return await transaction(async db=>{
    const c=await reviewContext(db,s,p.requestId,true),row=await privateRow(db,s,correctionKind,input.correctionId);
    if(!row)throw notFound();
    const correction=await validateCorrection(db,c,row),d=correction.data;
    if(d.digest!==input.digest||d.releaseId!==input.releaseId)throw conflict();
    if(row.status==='forwarded')return reviewState(db,c);
    if(!correction.current||row.version!==input.expectedVersion||d.revision>=9999)throw conflict();
    const decision=verifiedDecision(c.native,c.latest);
    if(!decision||decision.hash!==d.decisionHash||decision.revision!==d.revision||decision.outcome==='recommended'||d.summary===c.latest.summary)throw conflict();
    // This is the native successor draft contract: same case/author/unit,
    // contiguous revision, explicit amendment, no inherited reviewer or outcome.
    const next=await db.query<NativePacket>(`INSERT INTO hoa_arc_packets(tenant_id,case_id,revision,draft_id,summary,amendment_reason)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING ${nativeFields}`,[s.tenant,c.original.id,d.revision+1,row.id,d.summary,d.reason]);
    const saved=await db.query(`UPDATE module_workflow_items SET status='forwarded',version=2,data=$3::jsonb,updated_at=now()
     WHERE tenant_id=$1 AND id=$2 AND version=1 AND item_type=$4`,[s.tenant,row.id,JSON.stringify({...d,forwardedBy:s.actor,forwardedAt:new Date().toISOString()}),correctionKind]);
    if(saved.rowCount!==1||!next.rows[0])throw conflict();
    return reviewState(db,{...c,latest:next.rows[0]});
   });
  }catch(e){return fail(r,reply,e);}
 });
}
