import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const id=z.string().uuid(),kind='private_torqueshed_build_service_cost_v1',revision=z.number().int().min(1).max(2147483646);
const amount=z.number().int().min(0).max(2147483647).nullable();
const snapshot=z.object({id,version:revision,title:z.string(),occurredAt:z.string().datetime(),laborCostMinor:amount,partsCostMinor:amount,otherCostMinor:amount}).strict();
const input=z.object({expectedBuildVersion:revision,serviceId:id,serviceVersion:revision,reason:z.string().trim().min(3).max(1000),reviewed:z.literal(true)}).strict();
const receipt=z.object({commandId:id,actorId:id,vehicleId:id,buildId:id,input,service:snapshot,previousCommandId:id.nullable(),recordedAt:z.string().datetime()}).strict();
type Snapshot=z.infer<typeof snapshot>;type Receipt=z.infer<typeof receipt>;
type Context=FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const path='/v1/modules/torqueshed/builds/:buildId/service-cost-evidence';
const missing=(r:FastifyReply)=>r.code(404).send({code:'TORQUESHED_NOT_FOUND',error:'Owned vehicle or build unavailable.'});
const changed=(r:FastifyReply)=>r.code(409).send({code:'TORQUESHED_BUILD_COST_CHANGED',error:'Build or source service changed, is unavailable or already assigned to another build.'});
const serviceFields=sql`id,version,title,occurred_at AS "occurredAt",labor_cost_minor AS "laborCostMinor",parts_cost_minor AS "partsCostMinor",other_cost_minor AS "otherCostMinor"`;
function parseService(row:Record<string,unknown>):Snapshot{return snapshot.parse({...row,occurredAt:new Date(row.occurredAt as string|Date).toISOString()});}
async function owned(tx:Tx,tenant:string,actor:string,buildId:string,write:boolean){
 const hint=(await tx.execute<{vehicleId:string}>(sql`SELECT vehicle_id AS "vehicleId" FROM torqueshed_builds WHERE tenant_id=${tenant} AND id=${buildId} AND owner_user_id=${actor} AND archived_at IS NULL`)).rows[0];
 if(!hint?.vehicleId)return null;
 const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${hint.vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`);if(!vehicle.rows.length)return null;
 return (await tx.execute<{vehicleId:string;version:number;status:string;currency:string;budgetMinor:number|null}>(sql`SELECT vehicle_id AS "vehicleId",version,status,currency,budget_minor AS "budgetMinor" FROM torqueshed_builds WHERE tenant_id=${tenant} AND id=${buildId} AND vehicle_id=${hint.vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`)).rows[0]??null;
}
async function links(tx:Tx,tenant:string,actor:string,vehicleId:string){
 const rows=(await tx.execute<{id:string;data:unknown;actorId:string;status:string;version:number}>(sql`SELECT id,data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${kind} AND deleted_at IS NULL AND data->>'vehicleId'=${vehicleId} LIMIT 501`)).rows;
 if(rows.length>500)throw Error('Too many evidence revisions');
 const all:Receipt[]=rows.map(row=>{const r=receipt.parse(row.data);if(row.id!==r.commandId||row.actorId!==actor||r.actorId!==actor||r.vehicleId!==vehicleId||row.status!=='recorded'||row.version!==1||r.service.id!==r.input.serviceId||r.service.version!==r.input.serviceVersion)throw Error('Invalid evidence');return r;});
 const latest=new Map<string,Receipt>();
 for(const r of all.sort((a,b)=>a.service.version-b.service.version)){
  const previous=latest.get(r.service.id);if(previous&&(previous.buildId!==r.buildId||previous.service.version>=r.service.version||r.previousCommandId!==previous.commandId)||!previous&&r.previousCommandId!==null)throw Error('Overlapping evidence');latest.set(r.service.id,r);
 }
 return {all,latest};
}
export function registerTorqueShedBuildCost(app:FastifyInstance){
 const read=[requireTenantMember,requireTenantModuleAccess('torqueshed')];
 app.get(path,{preHandler:read,onRequest:async(_q,r)=>{r.header('Cache-Control','private, no-store');}},async(request,reply)=>{
 const q=request as Context,p=z.object({buildId:id}).strict().safeParse(request.params);if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active'||!p.success||!z.object({}).strict().safeParse(request.query).success)return missing(reply);
 const tenant=q.tenantContext.tenantId,actor=q.user.id,buildId=p.data.buildId;
 try{const value=await db.transaction(async tx=>{
   const build=await owned(tx,tenant,actor,buildId,false);if(!build)return null;
   const {latest}=await links(tx,tenant,actor,build.vehicleId),attached=[...latest.values()].filter(r=>r.buildId===buildId),entries=[];
   for(const r of attached){const row=(await tx.execute<Record<string,unknown>>(sql`SELECT ${serviceFields} FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${build.vehicleId} AND id=${r.service.id} AND status='completed' AND currency='USD' AND archived_at IS NULL FOR SHARE`)).rows[0];const current=row?parseService(row):null;const fresh=current!==null&&JSON.stringify(current)===JSON.stringify(r.service);entries.push({receipt:r,state:fresh?'current':'changed',current});}
   const candidates=(await tx.execute<Record<string,unknown>>(sql`SELECT ${serviceFields} FROM torqueshed_service_records s WHERE tenant_id=${tenant} AND vehicle_id=${build.vehicleId} AND status='completed' AND currency='USD' AND archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=s.tenant_id AND m.module_slug='torqueshed' AND m.item_type=${kind} AND m.deleted_at IS NULL AND m.data->>'vehicleId'=${build.vehicleId} AND m.data->'service'->>'id'=s.id) ORDER BY occurred_at DESC,id LIMIT 51`)).rows;
   return {buildId,vehicleId:build.vehicleId,buildVersion:build.version,budgetMinor:build.currency==='USD'?build.budgetMinor:null,entries,candidates:candidates.slice(0,50).map(parseService),truncated:candidates.length>50};
 });if(!value)return missing(reply);return value;}catch{request.log.error('Build cost source unavailable');return reply.code(503).send({code:'TORQUESHED_BUILD_COST_RETRY',error:'Review original service evidence again.'});}
 });
 app.put(path+'/:commandId',{preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:2048,onRequest:async(_q,r)=>{r.header('Cache-Control','private, no-store');}},async(request,reply)=>{
 const q=request as Context,p=z.object({buildId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
 if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_BUILD_COST_INVALID',error:'Review exact completed service evidence and project reason.'});
 const tenant=q.tenantContext.tenantId,actor=q.user.id,{buildId,commandId}=p.data,c=b.data;
 try{const result=await db.transaction(async tx=>{
 const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
 const build=await owned(tx,tenant,actor,buildId,true);if(!build)return {state:'missing' as const};
 const {all,latest}=await links(tx,tenant,actor,build.vehicleId),existing=all.find(r=>r.commandId===commandId);
 if(existing){if(existing.buildId!==buildId||JSON.stringify(existing.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:existing};}
 const prior=latest.get(c.serviceId);if(build.version!==c.expectedBuildVersion||build.currency!=='USD'||build.status==='canceled'||prior&&(prior.buildId!==buildId||prior.service.version>=c.serviceVersion)||!prior&&[...latest.values()].filter(r=>r.buildId===buildId).length>=50||all.length>=500)return {state:'changed' as const};
 const row=(await tx.execute<Record<string,unknown>>(sql`SELECT ${serviceFields} FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${build.vehicleId} AND id=${c.serviceId} AND status='completed' AND currency='USD' AND archived_at IS NULL FOR SHARE`)).rows[0];if(!row)return {state:'missing' as const};
 const service=parseService(row);if(service.version!==c.serviceVersion)return {state:'changed' as const};
 const value=receipt.parse({commandId,actorId:actor,vehicleId:build.vehicleId,buildId,input:c,service,previousCommandId:prior?.commandId??null,recordedAt:new Date().toISOString()});
 const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${kind},'Owner reviewed build service cost evidence','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(saved.rows.length!==1)throw Error('Evidence reference conflict');
 await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'created',entityType:'build',entityId:buildId,metadata:{commandId}});return {state:'ok' as const,created:true,value};
 });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}catch{request.log.error('Build cost evidence unconfirmed');return reply.code(503).send({code:'TORQUESHED_BUILD_COST_RETRY',error:'Retry original build cost evidence reference.'});}
 });
}
