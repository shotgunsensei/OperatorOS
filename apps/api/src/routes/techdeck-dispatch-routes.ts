import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
const root='/v1/modules/techdeck',kind='private_techdeck_ticket_dispatch_v1';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const input=z.object({expectedVersion:z.number().int().min(1).max(2147483646),expectedAssigneeId:id.nullable(),assignedToUserId:id.nullable(),
  reason:z.string().trim().min(3).max(240).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),reviewed:z.literal(true)}).strict().refine(v=>v.expectedAssigneeId!==v.assignedToUserId);
const record=z.object({actorId:id,ticketId:id,input,version:z.number().int().min(2).max(2147483647),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
function scope(request:FastifyRequest){const r=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
 return !r.tenantContext.viaPlatformRole&&['owner','admin'].includes(r.tenantContext.membershipRole??'')&&r.tenantContext.status==='active'?
  {tenant:r.tenantContext.tenantId,actor:r.user.id}:null;}
const forbidden=(reply:FastifyReply)=>reply.code(403).send({code:'TICKET_DISPATCH_ADMIN_REQUIRED',error:'Organization administrator access is required for technician dispatch.'});
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'TICKET_DISPATCH_INVALID',error:'Review the exact ticket assignment, technician and internal reason.'});
const changed=(reply:FastifyReply)=>reply.code(409).send({code:'TICKET_DISPATCH_CHANGED',error:'The ticket or dispatch authorization changed. Refresh the exact ticket before reviewing again.'});
const missing=(reply:FastifyReply)=>reply.code(404).send({code:'TICKET_NOT_FOUND',error:'Ticket not found.'});
async function currentAdmin(tx:Tx,s:{tenant:string;actor:string}){
 return (await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
  WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin') FOR SHARE OF m,u`)).rows.length===1;
}
export function registerTechDeckDispatchRoutes(app:FastifyInstance){
 const guard={preHandler:[requireTenantMember,requireTenantModuleAccess('techdeck'),requireTenantModuleWriteAccess,requireTenantAdmin],
  onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 app.get(root+'/dispatch/assignees',guard,async(request,reply)=>{
  const s=scope(request);if(!s)return forbidden(reply);const p=z.object({after:id.optional()}).strict().safeParse(request.query);if(!p.success)return invalid(reply);
  const marker=p.data.after??null;
  const candidates=(await db.execute<{id:string;name:string}>(sql`SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
   WHERE m.tenant_id=${s.tenant} AND m.role IN ('owner','admin','member') AND (${marker}::varchar IS NULL OR u.id>${marker}::varchar) ORDER BY u.id LIMIT 51`)).rows;
  const selected=candidates.slice(0,50),decisions=await Promise.all(selected.map(async member=>({member,access:await resolveTenantModuleAccess(member.id,s.tenant,'techdeck',{requireTenantGrants:true})})));
  return {tenantId:s.tenant,assignees:decisions.filter(x=>x.access.hasAccess&&!x.access.viaPlatformRole&&['user','manager'].includes(x.access.accessLevel)).map(x=>x.member),
   nextCursor:candidates.length>50?selected.at(-1)?.id??null:null};
 });
 app.put(root+'/tickets/:ticketId/dispatch/:commandId',{...guard,bodyLimit:4096},async(request,reply)=>{
  const s=scope(request);if(!s)return forbidden(reply);
  const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data;
  try{
   const result=await db.transaction(async tx=>{
    if(!await currentAdmin(tx,s))return {state:'forbidden' as const};
    const ticket=(await tx.execute<{version:number;assignedToUserId:string|null;status:string;number:number}>(sql`SELECT version,assigned_to_user_id AS "assignedToUserId",status,number
     FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];
    if(!ticket)return {state:'missing' as const};
    const previous=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
     WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(previous){const parsed=record.safeParse(previous.data);
     if(!parsed.success||previous.actorId!==s.actor||previous.status!=='recorded'||previous.version!==1||parsed.data.actorId!==s.actor||parsed.data.ticketId!==ticketId||
      JSON.stringify(parsed.data.input)!==JSON.stringify(command)||parsed.data.version!==command.expectedVersion+1)return {state:'changed' as const};
     return {state:'ok' as const,created:false,receipt:{commandId,...parsed.data}};
    }
    if(ticket.version!==command.expectedVersion||ticket.assignedToUserId!==command.expectedAssigneeId||['resolved','closed'].includes(ticket.status))return {state:'changed' as const};
    if(command.assignedToUserId){
     const member=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
       WHERE m.tenant_id=${s.tenant} AND m.user_id=${command.assignedToUserId} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
     if(!member)return {state:'changed' as const};
     const access=await resolveTenantModuleAccess(command.assignedToUserId,s.tenant,'techdeck',{requireTenantGrants:true});
     if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))return {state:'changed' as const};
    }
    const updated=(await tx.execute<{version:number}>(sql`UPDATE techdeck_tickets SET assigned_to_user_id=${command.assignedToUserId},version=version+1,updated_at=NOW()
      WHERE tenant_id=${s.tenant} AND id=${ticketId} AND version=${ticket.version} AND deleted_at IS NULL RETURNING version`)).rows[0];
    if(updated?.version!==command.expectedVersion+1)throw Error('Dispatch did not persist exact revision');
    const data=record.parse({actorId:s.actor,ticketId,input:command,version:updated.version,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
     VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${kind},'Private reviewed technician dispatch','recorded',${JSON.stringify(data)}::jsonb,1)
     ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Dispatch reference conflict');
    await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'updated',entityType:'techdeck_ticket',entityId:ticketId,metadata:{
     number:ticket.number,changedFields:['assignedToUserId'],dispatchCommandId:commandId,previousAssigneeId:command.expectedAssigneeId,assignedToUserId:command.assignedToUserId,
     previousVersion:command.expectedVersion,version:updated.version,reason:command.reason}});
    return {state:'ok' as const,created:true,receipt:{commandId,...data}};
   });
   if(result.state==='forbidden')return forbidden(reply);if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);
   return reply.code(result.created?201:200).send(result.receipt);
  }catch{request.log.error('Exact TechDeck dispatch could not be confirmed');return reply.code(503).send({code:'TICKET_DISPATCH_RETRY',error:'Could not confirm dispatch. Retry the original reference.'});}
 });
}
