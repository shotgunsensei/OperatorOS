import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const kind='private_torqueshed_reminder_completion_v1',id=z.string().uuid();
const revision=z.number().int().min(1).max(2147483646);
const input=z.object({expectedVersion:revision,serviceId:id,serviceVersion:revision,scheduleNext:z.boolean(),reviewed:z.literal(true)}).strict();
const receipt=z.object({commandId:id,vehicleId:id,reminderId:id,actorId:id,input,completedVersion:z.number().int().min(2),nextReminderId:id.nullable(),nextDueAt:z.string().datetime().nullable(),nextDueMileage:z.number().int().min(0).max(10000000).nullable(),recordedAt:z.string().datetime()}).strict();
const missing=(r:FastifyReply)=>r.code(404).send({error:'This owned vehicle or exact maintenance record is unavailable.',code:'TORQUESHED_NOT_FOUND'});
const changed=(r:FastifyReply)=>r.code(409).send({error:'Reminder, service evidence, or next interval changed. Review the current vehicle history.',code:'TORQUESHED_REMINDER_CHANGED'});
export function registerTorqueShedReminderCompletion(app:FastifyInstance){
 const planKind='private_torqueshed_reminder_plan_v1';
 const planInput=z.object({title:z.string().trim().min(2).max(180).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),notes:z.string().trim().max(5000),dueAt:z.string().datetime().nullable(),dueMileage:z.number().int().min(0).max(10000000).nullable(),intervalDays:z.number().int().min(1).max(36500).nullable(),intervalMiles:z.number().int().min(1).max(10000000).nullable(),reviewed:z.literal(true)}).strict().refine(v=>!!v.dueAt||v.dueMileage!==null);
 const planReceipt=z.object({commandId:id,actorId:id,vehicleId:id,reminderId:id,input:planInput,recordedAt:z.string().datetime()}).strict();
 app.put('/v1/modules/torqueshed/vehicles/:vehicleId/reminder-plans/:commandId',{preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],bodyLimit:8192,onRequest:async(_r,reply)=>{reply.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
  const tenant=q.tenantContext.tenantId,actor=q.user.id,p=z.object({vehicleId:id,commandId:id}).strict().safeParse(request.params),b=planInput.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_REMINDER_INVALID',error:'Enter actual reviewed service due criteria.'});
  const {vehicleId,commandId}=p.data,c=b.data;
  try{const result=await db.transaction(async tx=>{
    const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
    const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);if(!vehicle.rows.length)return {state:'missing' as const};
    const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${planKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const v=planReceipt.safeParse(prior.data);if(!v.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||v.data.actorId!==actor||v.data.commandId!==commandId||v.data.vehicleId!==vehicleId||JSON.stringify(v.data.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:v.data};}
    const saved=(await tx.execute<{id:string}>(sql`INSERT INTO torqueshed_service_reminders(tenant_id,vehicle_id,title,notes,due_at,due_mileage,interval_days,interval_miles,status,created_by_user_id,updated_by_user_id)
      VALUES(${tenant},${vehicleId},${c.title},${c.notes||null},${c.dueAt?new Date(c.dueAt):null},${c.dueMileage},${c.intervalDays},${c.intervalMiles},'open',${actor},${actor}) RETURNING id`)).rows[0];if(!saved)throw Error('Reminder plan missing');
    const value=planReceipt.parse({commandId,vehicleId,actorId:actor,reminderId:saved.id,input:c,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${planKind},'Exact service reminder plan','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(marker.rows.length!==1)throw Error('Reminder plan reference conflict');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'created',entityType:'reminder',entityId:saved.id,metadata:{vehicleId,commandId}});return {state:'ok' as const,created:true,value};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}
  catch{request.log.error('Exact maintenance plan could not be confirmed');return reply.code(503).send({code:'TORQUESHED_REMINDER_RETRY',error:'Retry the original plan reference.'});}
 });

 const reviseKind='private_torqueshed_reminder_reschedule_v1';
 const reviseInput=z.object({expectedVersion:revision,dueAt:z.string().datetime().nullable(),dueMileage:z.number().int().min(0).max(10000000).nullable(),reason:z.string().trim().min(3).max(1000),reviewed:z.literal(true)}).strict().refine(v=>!!v.dueAt||v.dueMileage!==null);
 const reviseReceipt=z.object({commandId:id,actorId:id,vehicleId:id,reminderId:id,input:reviseInput,previousDueAt:z.string().datetime().nullable(),previousDueMileage:z.number().nullable(),newVersion:z.number().int().min(2),recordedAt:z.string().datetime()}).strict();
 app.put('/v1/modules/torqueshed/vehicles/:vehicleId/reminders/:reminderId/reschedule/:commandId',{preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],bodyLimit:4096,onRequest:async(_r,reply)=>{reply.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
  const tenant=q.tenantContext.tenantId,actor=q.user.id,p=z.object({vehicleId:id,reminderId:id,commandId:id}).strict().safeParse(request.params),b=reviseInput.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_REMINDER_INVALID',error:'Review actual revised service due criteria and reason.'});
  const {vehicleId,reminderId,commandId}=p.data,c=b.data;
  try{const result=await db.transaction(async tx=>{
    const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
    const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);if(!vehicle.rows.length)return {state:'missing' as const};
    const r=(await tx.execute<{version:number;status:string;dueAt:string|Date|null;dueMileage:number|null}>(sql`SELECT version,status,due_at AS "dueAt",due_mileage AS "dueMileage" FROM torqueshed_service_reminders WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${reminderId} AND archived_at IS NULL FOR UPDATE`)).rows[0];if(!r)return {state:'missing' as const};
    const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${reviseKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const v=reviseReceipt.safeParse(prior.data);if(!v.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||v.data.actorId!==actor||v.data.commandId!==commandId||v.data.vehicleId!==vehicleId||v.data.reminderId!==reminderId||JSON.stringify(v.data.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:v.data};}
    if(!['open','snoozed'].includes(r.status)||r.version!==c.expectedVersion)return {state:'changed' as const};
    const previousDueAt=r.dueAt?new Date(r.dueAt).toISOString():null;
    if(previousDueAt===c.dueAt&&r.dueMileage===c.dueMileage)return {state:'changed' as const};
    const saved=(await tx.execute<{version:number}>(sql`UPDATE torqueshed_service_reminders SET due_at=${c.dueAt?new Date(c.dueAt):null},due_mileage=${c.dueMileage},status='open',version=version+1,updated_by_user_id=${actor},updated_at=NOW() WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${reminderId} AND version=${r.version} AND archived_at IS NULL RETURNING version`)).rows[0];if(saved?.version!==r.version+1)throw Error('Revised reminder missing');
    const value=reviseReceipt.parse({commandId,actorId:actor,vehicleId,reminderId,input:c,previousDueAt,previousDueMileage:r.dueMileage,newVersion:saved.version,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${reviseKind},'Reviewed maintenance schedule correction','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(marker.rows.length!==1)throw Error('Schedule correction reference conflict');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'updated',entityType:'reminder',entityId:reminderId,metadata:{vehicleId,commandId}});return {state:'ok' as const,created:true,value};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}
  catch{request.log.error('Exact maintenance schedule correction could not be confirmed');return reply.code(503).send({code:'TORQUESHED_REMINDER_RETRY',error:'Retry original schedule correction reference.'});}
 });

 const servicePlanKind='private_torqueshed_reminder_service_plan_v1';
 const servicePlanInput=z.object({expectedVersion:revision,targetAt:z.string().datetime(),notes:z.string().trim().max(5000),reviewed:z.literal(true)}).strict();
 const servicePlanReceipt=z.object({commandId:id,vehicleId:id,reminderId:id,actorId:id,input:servicePlanInput,serviceId:id,title:z.string(),dueAt:z.string().datetime().nullable(),dueMileage:z.number().int().nullable(),recordedAt:z.string().datetime()}).strict();
 const servicePlanPath='/v1/modules/torqueshed/vehicles/:vehicleId/reminders/:reminderId/service-plan';
 const servicePlanScope=(tenant:string,vehicle:string,reminder:string)=>sql`tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${servicePlanKind} AND deleted_at IS NULL AND data->>'vehicleId'=${vehicle} AND data->>'reminderId'=${reminder}`;
 app.get(servicePlanPath,{preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],onRequest:async(_r,reply)=>{reply.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);const tenant=q.tenantContext.tenantId,actor=q.user.id,p=z.object({vehicleId:id,reminderId:id}).strict().safeParse(request.params);if(!p.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_REMINDER_INVALID'});const {vehicleId,reminderId}=p.data;
  return db.transaction(async tx=>{
   const r=(await tx.execute<{version:number;status:string}>(sql`SELECT r.version,r.status FROM torqueshed_service_reminders r JOIN torqueshed_vehicles v ON v.tenant_id=r.tenant_id AND v.id=r.vehicle_id AND v.archived_at IS NULL WHERE r.tenant_id=${tenant} AND r.vehicle_id=${vehicleId} AND r.id=${reminderId} AND r.archived_at IS NULL AND v.owner_user_id=${actor}`)).rows[0];if(!r)return missing(reply);
   const plans=(await tx.execute<{id:string;actorId:string;status:string;version:number;data:unknown}>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items WHERE ${servicePlanScope(tenant,vehicleId,reminderId)} LIMIT 2`)).rows;if(plans.length>1)return changed(reply);if(!plans.length)return {vehicleId,reminderId,version:r.version,canPlan:['open','snoozed'].includes(r.status),plan:null,service:null};
   const row=plans[0],record=servicePlanReceipt.safeParse(row.data);if(!record.success||row.id!==record.data.commandId||row.actorId!==record.data.actorId||row.version!==1||row.status!=='recorded'||record.data.vehicleId!==vehicleId||record.data.reminderId!==reminderId)return changed(reply);
   const service=(await tx.execute<{id:string;status:string;version:number;title:string}>(sql`SELECT id,status,version,title FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${record.data.serviceId} AND archived_at IS NULL`)).rows[0]??null;return {vehicleId,reminderId,version:r.version,canPlan:false,plan:record.data,service};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
 });
 app.put(servicePlanPath+'/:commandId',{preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],bodyLimit:8192,onRequest:async(_r,reply)=>{reply.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
  const tenant=q.tenantContext.tenantId,actor=q.user.id,p=z.object({vehicleId:id,reminderId:id,commandId:id}).strict().safeParse(request.params),b=servicePlanInput.safeParse(request.body);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({code:'TORQUESHED_REMINDER_INVALID',error:'Review a target date for planned service.'});const {vehicleId,reminderId,commandId}=p.data,c=b.data;
  try{const result=await db.transaction(async tx=>{
   const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);if(!member.rows.length)return {state:'missing' as const};
   const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);if(!vehicle.rows.length)return {state:'missing' as const};
   const r=(await tx.execute<{version:number;status:string;title:string;dueAt:string|Date|null;dueMileage:number|null}>(sql`SELECT version,status,title,due_at AS "dueAt",due_mileage AS "dueMileage" FROM torqueshed_service_reminders WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${reminderId} AND archived_at IS NULL FOR UPDATE`)).rows[0];if(!r)return {state:'missing' as const};
   const existing=(await tx.execute<{id:string;data:unknown;actorId:string;version:number;status:string}>(sql`SELECT id,data,created_by_user_id AS "actorId",version,status FROM module_workflow_items WHERE ${servicePlanScope(tenant,vehicleId,reminderId)} LIMIT 2`)).rows;
   if(existing.length){const prior=existing[0],v=servicePlanReceipt.safeParse(prior.data);if(existing.length!==1||!v.success||prior.id!==commandId||prior.actorId!==actor||prior.version!==1||prior.status!=='recorded'||v.data.commandId!==commandId||v.data.actorId!==actor||v.data.vehicleId!==vehicleId||v.data.reminderId!==reminderId||JSON.stringify(v.data.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:v.data};}
   if(!['open','snoozed'].includes(r.status)||r.version!==c.expectedVersion||Date.parse(c.targetAt)<Date.now()-86400000)return {state:'changed' as const};
   const service=(await tx.execute<{id:string}>(sql`INSERT INTO torqueshed_service_records(tenant_id,vehicle_id,kind,title,description,occurred_at,currency,status,created_by_user_id,updated_by_user_id) VALUES(${tenant},${vehicleId},'maintenance',${r.title},${c.notes||null},${new Date(c.targetAt)},'USD','planned',${actor},${actor}) RETURNING id`)).rows[0];if(!service)throw Error('Planned service missing');
   const value=servicePlanReceipt.parse({commandId,vehicleId,reminderId,actorId:actor,input:c,serviceId:service.id,title:r.title,dueAt:r.dueAt?new Date(r.dueAt).toISOString():null,dueMileage:r.dueMileage,recordedAt:new Date().toISOString()});const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${tenant},${actor},'torqueshed',${servicePlanKind},'Exact reminder workshop plan','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(saved.rows.length!==1)throw Error('Service plan reference conflict');await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'created',entityType:'service_record',entityId:service.id,metadata:{vehicleId,reminderId,commandId}});return {state:'ok' as const,created:true,value};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}catch{request.log.error('Exact reminder service plan could not be confirmed');return reply.code(503).send({code:'TORQUESHED_REMINDER_RETRY',error:'Retry original service plan reference.'});}
 });
 app.put('/v1/modules/torqueshed/vehicles/:vehicleId/reminders/:reminderId/complete/:commandId',{preHandler:[requireTenantMember,requireTenantModuleAccess('torqueshed'),requireTenantModuleWriteAccess],bodyLimit:2048,
  onRequest:async(_r,reply)=>{reply.header('Cache-Control','private, no-store');}},async(request,reply)=>{
  const q=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};if(q.tenantContext.viaPlatformRole||q.tenantContext.status!=='active')return missing(reply);
  const tenant=q.tenantContext.tenantId,actor=q.user.id,p=z.object({vehicleId:id,reminderId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return reply.code(400).send({error:'Review an exact completed service record and reminder.',code:'TORQUESHED_REMINDER_INVALID'});
  const {vehicleId,reminderId,commandId}=p.data,c=b.data;
  try{const result=await db.transaction(async tx=>{
    const member=await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);
    if(!member.rows.length)return {state:'missing' as const};
    const vehicle=await tx.execute(sql`SELECT id FROM torqueshed_vehicles WHERE tenant_id=${tenant} AND id=${vehicleId} AND owner_user_id=${actor} AND archived_at IS NULL FOR UPDATE`);
    if(!vehicle.rows.length)return {state:'missing' as const};
    const r=(await tx.execute<{version:number;status:string;title:string;notes:string|null;intervalDays:number|null;intervalMiles:number|null}>(sql`SELECT version,status,title,notes,interval_days AS "intervalDays",interval_miles AS "intervalMiles"
      FROM torqueshed_service_reminders WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${reminderId} AND archived_at IS NULL FOR UPDATE`)).rows[0];
    if(!r)return {state:'missing' as const};
    const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const v=receipt.safeParse(prior.data);if(!v.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||v.data.actorId!==actor||v.data.commandId!==commandId||v.data.vehicleId!==vehicleId||v.data.reminderId!==reminderId||JSON.stringify(v.data.input)!==JSON.stringify(c))return {state:'changed' as const};return {state:'ok' as const,created:false,value:v.data};}
    if(!['open','snoozed'].includes(r.status)||r.version!==c.expectedVersion)return {state:'changed' as const};
    const service=(await tx.execute<{version:number;status:string;mileage:number|null;occurredAt:string|Date}>(sql`SELECT version,status,mileage,occurred_at AS "occurredAt"
      FROM torqueshed_service_records WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${c.serviceId} AND archived_at IS NULL FOR SHARE`)).rows[0];
    if(!service)return {state:'missing' as const};
    if(service.status!=='completed'||service.version!==c.serviceVersion||new Date(service.occurredAt).valueOf()>Date.now())return {state:'changed' as const};
    const intended=await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${servicePlanKind} AND status='recorded' AND version=1 AND deleted_at IS NULL AND data->>'vehicleId'=${vehicleId} AND data->>'serviceId'=${c.serviceId} AND data->>'reminderId'<>${reminderId} LIMIT 1`);if(intended.rows.length)return {state:'changed' as const};
    const used=await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='torqueshed' AND item_type=${kind} AND status='recorded' AND version=1 AND deleted_at IS NULL
      AND data->>'vehicleId'=${vehicleId} AND data->'input'->>'serviceId'=${c.serviceId} LIMIT 1`);if(used.rows.length)return {state:'changed' as const};
    let nextDueAt:string|null=null,nextDueMileage:number|null=null,nextReminderId:string|null=null;
    if(c.scheduleNext){if(!r.intervalDays&&!r.intervalMiles||r.intervalMiles!==null&&service.mileage===null)return {state:'changed' as const};
      if(r.intervalDays){const nextDate=new Date(service.occurredAt);nextDate.setDate(nextDate.getDate()+r.intervalDays);nextDueAt=nextDate.toISOString();}
      if(r.intervalMiles)nextDueMileage=service.mileage!+r.intervalMiles;
      if(nextDueMileage!==null&&nextDueMileage>10000000||nextDueAt&&Number(nextDueAt.slice(0,4))>9999)return {state:'changed' as const};
      const next=(await tx.execute<{id:string}>(sql`INSERT INTO torqueshed_service_reminders(tenant_id,vehicle_id,title,notes,due_at,due_mileage,interval_days,interval_miles,status,created_by_user_id,updated_by_user_id)
        VALUES(${tenant},${vehicleId},${r.title},${r.notes},${nextDueAt?new Date(nextDueAt):null},${nextDueMileage},${r.intervalDays},${r.intervalMiles},'open',${actor},${actor}) RETURNING id`)).rows[0];if(!next)throw Error('Next reminder missing');nextReminderId=next.id;}
    const updated=(await tx.execute<{version:number}>(sql`UPDATE torqueshed_service_reminders SET status='completed',version=version+1,updated_by_user_id=${actor},updated_at=NOW()
       WHERE tenant_id=${tenant} AND vehicle_id=${vehicleId} AND id=${reminderId} AND version=${r.version} AND archived_at IS NULL RETURNING version`)).rows[0];
    if(updated?.version!==r.version+1)throw Error('Completion missing');
    const value=receipt.parse({commandId,vehicleId,reminderId,actorId:actor,input:c,completedVersion:updated.version,nextReminderId,nextDueAt,nextDueMileage,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
       VALUES(${commandId},${tenant},${actor},'torqueshed',${kind},'Exact native service reminder completion','recorded',${JSON.stringify(value)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Reminder completion reference conflict');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'status_changed',entityType:'reminder',entityId:reminderId,metadata:{vehicleId,serviceId:c.serviceId,commandId,nextReminderId}});
    return {state:'ok' as const,created:true,value};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.value);}
  catch{request.log.error('Exact maintenance reminder completion could not be confirmed');return reply.code(503).send({code:'TORQUESHED_REMINDER_RETRY',error:'Retry the original completion reference.'});}
 });
}
