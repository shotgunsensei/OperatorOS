import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed} from '../schema.js';
import {torqueStoredTimestamp} from '../lib/torqueshed-foundation.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const id=z.string().uuid(),kind='private_torqueshed_workshop_schedule_v1';
const base={expectedVersion:z.number().int().min(1).max(2147483646),reason:z.string().trim().min(3).max(1000),reviewed:z.literal(true)};
const input=z.discriminatedUnion('action',[z.object({...base,action:z.literal('reschedule'),targetAt:z.string().datetime()}).strict(),z.object({...base,action:z.literal('cancel')}).strict()]);
const receipt=z.object({commandId:id,actorId:id,vehicleId:id,serviceId:id,input,originalTargetAt:z.string().datetime(),targetAt:z.string().datetime(),status:z.enum(['planned','canceled']),version:z.number().int().min(2),recordedAt:z.string().datetime()}).strict();
const missing=(r:FastifyReply)=>r.code(404).send({code:'TORQUESHED_NOT_FOUND',error:'Exact owned workshop record unavailable.'});
const conflict=(r:FastifyReply)=>r.code(409).send({code:'TORQUESHED_SCHEDULE_CHANGED',error:'Workshop plan changed or contains actual work evidence. Review current records.'});
type Context=FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
export function registerTorqueShedServiceSchedule(app:FastifyInstance){
 app.put('/v1/modules/torqueshed/vehicles/:vehicleId/service-records/:serviceId/schedule/:commandId',{
 preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],bodyLimit:4096,onRequest:async(_q,r)=>{r.header('Cache-Control','private, no-store');}},async(request,reply)=>{
 const q=request as Context,p=z.object({vehicleId:id,serviceId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
 if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
 if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_SCHEDULE_INVALID',error:'Review the exact schedule change and actual reason.'});
 const {vehicleId,serviceId,commandId}=p.data,c=b.data,tenant=q.tenantContext.tenantId,actor=q.user.id;
 try{const result=await db.transaction(async tx=>{
 const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
 const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);if(!vehicle.rows.length)return {state:'missing' as const};
 const row=(await tx.execute<{version:number;status:string;targetAt:Date|string;empty:boolean}>(sql`SELECT version,status,occurred_at AS "targetAt",(mileage IS NULL AND labor_minutes IS NULL AND labor_cost_minor IS NULL AND parts_cost_minor IS NULL AND other_cost_minor IS NULL) AS empty FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${serviceId} AND archived_at IS NULL FOR UPDATE`)).rows[0];if(!row)return {state:'missing' as const};
 const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
 if(prior){const r=receipt.safeParse(prior.data);if(!r.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||r.data.actorId!==actor||r.data.vehicleId!==vehicleId||r.data.serviceId!==serviceId||r.data.commandId!==commandId||JSON.stringify(r.data.input)!==JSON.stringify(c))return {state:'conflict' as const};return {state:'ok' as const,created:false,value:r.data};}
 if(row.version!==c.expectedVersion||row.status!=='planned'||!row.empty||(await tx.execute(sql`SELECT 1 FROM torqueshed_service_parts WHERE tenant_id=${tenant} AND service_record_id=${serviceId} AND archived_at IS NULL LIMIT 1`)).rows.length)return {state:'conflict' as const};
 const originalTargetAt=torqueStoredTimestamp(row.targetAt),targetAt=c.action==='reschedule'?c.targetAt:originalTargetAt,status=c.action==='cancel'?'canceled':'planned';
 if(c.action==='reschedule'&&(Date.parse(targetAt)<Date.now()-86400000||Date.parse(targetAt)===Date.parse(originalTargetAt)))return {state:'conflict' as const};
 const saved=(await tx.execute<{version:number}>(sql`UPDATE torqueshed_service_records SET occurred_at=${new Date(targetAt)},status=${status},version=version+1,updated_by_user_id=${actor},updated_at=NOW() WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${serviceId} AND version=${c.expectedVersion} AND archived_at IS NULL RETURNING version`)).rows[0];if(saved?.version!==c.expectedVersion+1)throw Error('Schedule update missing');
 const value=receipt.parse({commandId,actorId:actor,vehicleId,serviceId,input:c,originalTargetAt,targetAt,status,version:saved.version,recordedAt:new Date().toISOString()});
 const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${kind},'Owner reviewed workshop schedule','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(marker.rows.length!==1)throw Error('Schedule reference conflict');
 await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'status_changed',entityType:'service_record',entityId:serviceId,metadata:{vehicleId,commandId,action:c.action}});return {state:'ok' as const,created:true,value};
 });if(result.state==='missing')return missing(reply);if(result.state==='conflict')return conflict(reply);return reply.code(result.created?201:200).send(result.value);}catch{request.log.error('Exact workshop schedule update could not be confirmed');return reply.code(503).send({code:'TORQUESHED_SCHEDULE_RETRY',error:'Retry original schedule reference.'});}
 });
}
