import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const id=z.string().uuid(),kind='private_torqueshed_diagnostic_service_plan_v1';
const input=z.object({expectedVersion:z.number().int().min(1).max(2147483646),title:z.string().trim().min(2).max(180).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),targetAt:z.string().datetime(),notes:z.string().trim().max(5000),reviewed:z.literal(true)}).strict();
const receipt=z.object({commandId:id,vehicleId:id,diagnosticId:id,actorId:id,input,serviceId:id,recordedAt:z.string().datetime()}).strict();
const missing=(r:FastifyReply)=>r.code(404).send({code:'TORQUESHED_NOT_FOUND',error:'Exact owned diagnostic or vehicle unavailable.'});
const changed=(r:FastifyReply)=>r.code(409).send({code:'TORQUESHED_DIAGNOSTIC_PLAN_CHANGED',error:'Diagnostic or existing workshop plan changed. Review current records.'});
const path='/v1/modules/torqueshed/vehicles/:vehicleId/diagnostics/:diagnosticId/service-plan';
type Context=FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
export function registerTorqueShedDiagnosticServicePlan(app:FastifyInstance){
 const guards=[requireTenantMember,requireTenantModuleAccess('torqueshed')];
 async function readScope(q:Context,v:string,d:string){return (await db.execute<{version:number;status:string}>(sql`SELECT d.version,d.status FROM torqueshed_diagnostic_sessions d JOIN torqueshed_vehicles v ON v.tenant_id=d.tenant_id AND v.id=d.vehicle_id WHERE d.tenant_id=${q.tenantContext.tenantId} AND d.id=${d} AND d.vehicle_id=${v} AND d.owner_user_id=${q.user.id} AND v.owner_user_id=${q.user.id} AND d.archived_at IS NULL AND v.archived_at IS NULL`)).rows[0];}
 const scope=(tenant:string,v:string,d:string)=>sql`tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${kind} AND deleted_at IS NULL AND data->>'vehicleId'=${v} AND data->>'diagnosticId'=${d}`;
 app.get(path,{preHandler:guards,onRequest:async(_q,r)=>{r.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as Context,p=z.object({vehicleId:id,diagnosticId:id}).strict().safeParse(request.params);
  if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active'||!p.success||!z.object({}).strict().safeParse(request.query).success)return missing(reply);
  const {vehicleId,diagnosticId}=p.data,tenant=q.tenantContext.tenantId,actor=q.user.id;
  const d=await readScope(q,vehicleId,diagnosticId);if(!d)return missing(reply);
  const rows=(await db.execute<{id:string;data:unknown;actorId:string;version:number;status:string}>(sql`SELECT id,data,created_by_user_id AS "actorId",version,status FROM module_workflow_items WHERE ${scope(tenant,vehicleId,diagnosticId)} LIMIT 2`)).rows;
  let plan:z.infer<typeof receipt>|null=null,service:{id:string;title:string;status:string;version:number}|null=null;
  if(rows.length){const row=rows[0],r=receipt.safeParse(row.data);if(rows.length!==1||!r.success||row.id!==r.data.commandId||row.actorId!==actor||row.version!==1||row.status!=='recorded'||r.data.actorId!==actor||r.data.vehicleId!==vehicleId||r.data.diagnosticId!==diagnosticId)return changed(reply);plan=r.data;service=(await db.execute<{id:string;title:string;status:string;version:number}>(sql`SELECT id,title,status,version FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${plan.serviceId} AND archived_at IS NULL`)).rows[0]??null;}
  return {vehicleId,diagnosticId,version:d.version,canPlan:!plan&&!['resolved','archived'].includes(d.status),plan,service};
 });
 app.put(path+'/:commandId',{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:8192,onRequest:async(_q,r)=>{r.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as Context,p=z.object({vehicleId:id,diagnosticId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
  if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_DIAGNOSTIC_PLAN_INVALID',error:'Review exact intended workshop work and target date.'});
  const {vehicleId,diagnosticId,commandId}=p.data,c=b.data,tenant=q.tenantContext.tenantId,actor=q.user.id;
  try{const result=await db.transaction(async tx=>{
   const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
   const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);if(!vehicle.rows.length)return {state:'missing' as const};
   const d=(await tx.execute<{version:number;status:string}>(sql`SELECT version,status FROM torqueshed_diagnostic_sessions WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${diagnosticId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`)).rows[0];if(!d)return {state:'missing' as const};
   const rows=(await tx.execute<{id:string;data:unknown;actorId:string;status:string;version:number}>(sql`SELECT id,data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE ${scope(tenant,vehicleId,diagnosticId)} LIMIT 2`)).rows;
   if(rows.length){const row=rows[0],r=receipt.safeParse(row.data);if(rows.length!==1||!r.success||row.id!==commandId||row.actorId!==actor||row.status!=='recorded'||row.version!==1||r.data.commandId!==commandId||r.data.actorId!==actor||r.data.vehicleId!==vehicleId||r.data.diagnosticId!==diagnosticId||JSON.stringify(r.data.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:r.data};}
   if(d.version!==c.expectedVersion||['resolved','archived'].includes(d.status)||Date.parse(c.targetAt)<Date.now()-86400000)return {state:'changed' as const};
   const service=(await tx.execute<{id:string}>(sql`INSERT INTO torqueshed_service_records(tenant_id,vehicle_id,kind,title,description,occurred_at,currency,status,created_by_user_id,updated_by_user_id) VALUES(${tenant},${vehicleId},'repair',${c.title},${c.notes||null},${new Date(c.targetAt)},'USD','planned',${actor},${actor}) RETURNING id`)).rows[0];if(!service)throw Error('Missing plan');
   const value=receipt.parse({commandId,vehicleId,diagnosticId,actorId:actor,input:c,serviceId:service.id,recordedAt:new Date().toISOString()});
   const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${kind},'Exact diagnostic workshop plan','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(marker.rows.length!==1)throw Error('Plan conflict');
   await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'created',entityType:'service_record',entityId:service.id,metadata:{vehicleId,commandId}});return {state:'ok' as const,created:true,value};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}catch{request.log.error('Exact diagnostic workshop plan could not be confirmed');return reply.code(503).send({code:'TORQUESHED_DIAGNOSTIC_PLAN_RETRY',error:'Retry original workshop plan reference.'});}
 });
}
