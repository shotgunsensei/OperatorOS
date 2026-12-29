import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,techdeckTicketComments,techdeckTimeEntries,techdeckTickets} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const root='/v1/modules/techdeck',kind='private_techdeck_ticket_work_log_v1';
const recurrenceKind='private_techdeck_ticket_recurrence_v1';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const input=z.object({expectedVersion:z.number().int().min(1).max(2147483646),workedAt:z.string().datetime(),minutes:z.number().int().min(1).max(1440),
 note:z.string().trim().min(3).max(5000),reviewed:z.literal(true)}).strict();
const receipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,timeEntryId:id,minutes:z.number().int().min(1).max(1440),workedAt:z.string().datetime(),expectedVersion:z.number().int(),recordedAt:z.string().datetime(),digest:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
const recurrenceInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),resolvedAt:z.string().datetime(),observedIssue:z.string().trim().min(10).max(3000),nextAction:z.string().trim().min(5).max(2000),reviewed:z.literal(true)}).strict();
const recurrenceReceipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,previousResolvedAt:z.string().datetime(),version:z.number().int().min(2),recordedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
function scope(request:FastifyRequest){const r=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
 return !r.tenantContext.viaPlatformRole&&r.tenantContext.status==='active'?{tenant:r.tenantContext.tenantId,actor:r.user.id}:null;}
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'TICKET_WORK_INVALID',error:'Review the exact ticket, completed work time and internal note.'});
const changed=(reply:FastifyReply)=>reply.code(409).send({code:'TICKET_WORK_CHANGED',error:'The ticket or assignment changed. Refresh before recording completed work.'});
const missing=(reply:FastifyReply)=>reply.code(404).send({code:'TICKET_NOT_FOUND',error:'Ticket not found.'});
export function registerTechDeckWorkRoutes(app:FastifyInstance){
 const guard={preHandler:[requireTenantMember,requireTenantModuleAccess('techdeck'),requireTenantModuleWriteAccess],
  onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 app.put(root+'/tickets/:ticketId/work-log/:commandId',{...guard,bodyLimit:32768},async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);
  const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data,workedAt=new Date(command.workedAt);
  if(!Number.isFinite(workedAt.valueOf())||workedAt.toISOString()!==command.workedAt||workedAt.valueOf()>Date.now())return invalid(reply);
  const digest=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  try{
   const result=await db.transaction(async tx=>{
    const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
    if(!membership)return {state:'missing' as const};
    const ticket=(await tx.execute<{version:number;assignedToUserId:string|null;status:string}>(sql`SELECT version,assigned_to_user_id AS "assignedToUserId",status
     FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];
    if(!ticket)return {state:'missing' as const};
    const previous=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(previous){const parsed=receipt.safeParse(previous.data);
      if(!parsed.success||previous.actorId!==s.actor||previous.status!=='recorded'||previous.version!==1||parsed.data.actorId!==s.actor||
       parsed.data.ticketId!==ticketId||parsed.data.commandId!==commandId||parsed.data.digest!==digest)return {state:'changed' as const};
      return {state:'ok' as const,created:false,data:parsed.data};}
    if(ticket.version!==command.expectedVersion||ticket.assignedToUserId!==s.actor||['closed','resolved'].includes(ticket.status))return {state:'changed' as const};
    const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:command.note}).returning({id:techdeckTicketComments.id});
    const [entry]=await tx.insert(techdeckTimeEntries).values({tenantId:s.tenant,ticketId,userId:s.actor,workedAt,minutes:command.minutes,billable:false}).returning({id:techdeckTimeEntries.id});
    if(!comment||!entry)throw Error('Native work not recorded');
    const data=receipt.parse({ticketId,actorId:s.actor,commandId,commentId:comment.id,timeEntryId:entry.id,minutes:command.minutes,workedAt:command.workedAt,
     expectedVersion:command.expectedVersion,digest,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${kind},'Private completed ticket work log','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Work log reference conflict');
    await tx.insert(activityFeed).values([{tenantId:s.tenant,userId:s.actor,action:'commented',entityType:'ticket',entityId:ticketId,metadata:{commentId:comment.id,workLogCommandId:commandId}},
      {tenantId:s.tenant,userId:s.actor,action:'created',entityType:'time_entry',entityId:entry.id,metadata:{minutes:command.minutes,billable:false,workLogCommandId:commandId}}]);
    return {state:'ok' as const,created:true,data};
   });
   if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);
   return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Exact TechDeck work log could not be confirmed');return reply.code(503).send({code:'TICKET_WORK_RETRY',error:'Could not confirm work log. Retry the original reference.'});}
 });
 app.put(root+'/tickets/:ticketId/recurrence/:commandId',{...guard,bodyLimit:32768},async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);
  const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=recurrenceInput.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data,digest=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  try{
   const result=await db.transaction(async tx=>{
    const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
    if(!membership)return {state:'missing' as const};
    const [t]=await tx.select({version:techdeckTickets.version,status:techdeckTickets.status,assignedToUserId:techdeckTickets.assignedToUserId,
      resolvedAt:techdeckTickets.resolvedAt,number:techdeckTickets.number}).from(techdeckTickets).where(and(eq(techdeckTickets.tenantId,s.tenant),
      eq(techdeckTickets.id,ticketId),isNull(techdeckTickets.deletedAt))).for('update');
    if(!t)return {state:'missing' as const};
    const prior=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${recurrenceKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const parsed=recurrenceReceipt.safeParse(prior.data);
      if(!parsed.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||parsed.data.actorId!==s.actor||parsed.data.ticketId!==ticketId||parsed.data.commandId!==commandId||parsed.data.digest!==digest)return {state:'changed' as const};
      return {state:'ok' as const,created:false,data:parsed.data};}
    if(t.status!=='resolved'||t.version!==command.expectedVersion||t.assignedToUserId!==s.actor||!t.resolvedAt||t.resolvedAt.toISOString()!==command.resolvedAt)return {state:'changed' as const};
    const now=new Date(),updated=(await tx.execute<{version:number}>(sql`UPDATE techdeck_tickets SET status='in_progress',resolved_at=NULL,closed_at=NULL,
      version=version+1,updated_at=${now} WHERE tenant_id=${s.tenant} AND id=${ticketId} AND version=${t.version} AND deleted_at IS NULL RETURNING version`)).rows[0];
    if(updated?.version!==t.version+1)throw Error('Recurrence did not persist');
    const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,
      body:'Observed recurrence: '+command.observedIssue+'\nNext diagnostic action: '+command.nextAction}).returning({id:techdeckTicketComments.id});
    if(!comment)throw Error('Recurrence evidence did not persist');
    const data=recurrenceReceipt.parse({ticketId,actorId:s.actor,commandId,commentId:comment.id,previousResolvedAt:command.resolvedAt,version:updated.version,recordedAt:now.toISOString(),digest});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${recurrenceKind},'Private ticket recurrence','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Recurrence reference conflict');
    await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'status_changed',entityType:'techdeck_ticket',entityId:ticketId,
      metadata:{number:t.number,fromStatus:'resolved',toStatus:'in_progress',previousResolvedAt:command.resolvedAt,recurrenceCommandId:commandId,commentId:comment.id}});
    return {state:'ok' as const,created:true,data};
   });
   if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Exact ticket recurrence could not be confirmed');return reply.code(503).send({code:'TICKET_WORK_RETRY',error:'Retry the original recurrence reference.'});}
 });

}
