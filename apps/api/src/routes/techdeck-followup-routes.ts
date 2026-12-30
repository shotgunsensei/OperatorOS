import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {and,eq,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,techdeckTicketComments} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
const root='/v1/modules/techdeck',kind='private_techdeck_waiting_followup_v1';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const iso=z.string().datetime().refine(v=>new Date(v).toISOString()===v);
const input=z.object({expectedVersion:z.number().int().min(1).max(2147483646),expectedStatus:z.enum(['open','in_progress','waiting_on_client']),
 dueAt:iso,reason:z.string().trim().min(3).max(500),reviewed:z.literal(true)}).strict();
const record=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,version:z.number().int().min(2),input,recordedAt:iso}).strict();
const resumeInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),planCommandId:id,observedResponse:z.string().trim().min(10).max(1000),nextAction:z.string().trim().min(5).max(500),reviewed:z.literal(true)}).strict();
const resumeReceipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,planCommandId:id,version:z.number().int().min(2),digest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:iso}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function originalResume(tx:Tx,tenant:string,actor:string,ticket:string,command:string){const rows=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'techdeck_ticket'),eq(activityFeed.entityId,ticket),eq(activityFeed.action,'waiting_followup_resumed'),sql`${activityFeed.metadata}->>'commandId'=${command}`)).limit(2);if(!rows.length)return {found:false as const};const row=rows[0],p=resumeReceipt.safeParse(row.metadata);if(rows.length!==1||row.userId!==actor||!p.success||p.data.actorId!==actor||p.data.ticketId!==ticket||p.data.commandId!==command)return {found:true as const,data:null};return {found:true as const,data:p.data};}
function scope(r:FastifyRequest){const request=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};return !request.tenantContext.viaPlatformRole&&request.tenantContext.status==='active'?{tenant:request.tenantContext.tenantId,actor:request.user.id}:null;}
const missing=(r:FastifyReply)=>r.code(404).send({code:'TICKET_NOT_FOUND',error:'Ticket not found.'});
const invalid=(r:FastifyReply)=>r.code(400).send({code:'TICKET_FOLLOWUP_INVALID',error:'Review the exact assigned ticket, next action and future follow-up time.'});
const changed=(r:FastifyReply)=>r.code(409).send({code:'TICKET_FOLLOWUP_CHANGED',error:'The current ticket, ownership or follow-up changed. Review again.'});
export function registerTechDeckFollowupRoutes(app:FastifyInstance){
 const guard={preHandler:[requireTenantMember,requireTenantModuleAccess('techdeck'),requireTenantModuleWriteAccess],
  onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 app.get(root+'/followups',guard,async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);if(!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const rows=(await db.execute<{data:unknown;number:number;title:string;currentVersion:number}>(sql`SELECT w.data,t.number,t.title,t.version AS "currentVersion"
    FROM module_workflow_items w JOIN techdeck_tickets t ON t.tenant_id=w.tenant_id AND t.id=w.data->>'ticketId'
    JOIN tenant_users m ON m.tenant_id=t.tenant_id AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE w.tenant_id=${s.tenant} AND w.module_slug='techdeck' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
      AND t.assigned_to_user_id=${s.actor} AND t.status='waiting_on_client' AND t.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM module_workflow_items newer WHERE newer.tenant_id=w.tenant_id AND newer.module_slug=w.module_slug AND newer.item_type=w.item_type
        AND newer.status='recorded' AND newer.deleted_at IS NULL AND newer.data->>'ticketId'=t.id
        AND (newer.data->>'version')::int>(w.data->>'version')::int)
    ORDER BY w.data->'input'->>'dueAt',t.id LIMIT 101`)).rows;
  const entries=rows.slice(0,100).map(row=>{const r=record.parse(row.data);return {...r,number:row.number,title:row.title,needsReview:r.version!==row.currentVersion};});
  return {tenantId:s.tenant,actorId:s.actor,entries,more:rows.length>100};
 });
 app.put(root+'/tickets/:ticketId/followup/:commandId',{...guard,bodyLimit:4096},async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);
  const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=input.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data;
  try{
   const result=await db.transaction(async tx=>{
    if(!(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows.length)return {state:'missing' as const};
    const t=(await tx.execute<{version:number;assignedToUserId:string|null;status:string;number:number}>(sql`SELECT version,assigned_to_user_id AS "assignedToUserId",status,number
     FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];
    if(!t)return {state:'missing' as const};
    const prior=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const r=record.safeParse(prior.data);
     if(!r.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||r.data.actorId!==s.actor||r.data.ticketId!==ticketId||r.data.commandId!==commandId||
       JSON.stringify(r.data.input)!==JSON.stringify(command))return {state:'changed' as const};
     return {state:'ok' as const,created:false,data:r.data};}
    if(t.version!==command.expectedVersion||t.assignedToUserId!==s.actor||t.status!==command.expectedStatus||Date.parse(command.dueAt)<=Date.now())return {state:'changed' as const};
    const updated=(await tx.execute<{version:number}>(sql`UPDATE techdeck_tickets SET status='waiting_on_client',resolved_at=NULL,closed_at=NULL,version=version+1,updated_at=NOW()
     WHERE tenant_id=${s.tenant} AND id=${ticketId} AND version=${t.version} AND deleted_at IS NULL RETURNING version`)).rows[0];
    if(updated?.version!==t.version+1)throw Error('Follow-up did not persist');
    const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Internal follow-up due '+command.dueAt+': '+command.reason}).returning({id:techdeckTicketComments.id});
    if(!comment)throw Error('Follow-up note unavailable');
    const data=record.parse({ticketId,actorId:s.actor,commandId,commentId:comment.id,version:updated.version,input:command,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${kind},'Private ticket follow-up plan','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Follow-up reference conflict');
    await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'status_changed',entityType:'techdeck_ticket',entityId:ticketId,
     metadata:{number:t.number,fromStatus:t.status,toStatus:'waiting_on_client',followupCommandId:commandId,commentId:comment.id}});
    return {state:'ok' as const,created:true,data};
   });
   if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);
   return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Exact TechDeck follow-up could not be confirmed');return reply.code(503).send({code:'TICKET_FOLLOWUP_RETRY',error:'Could not confirm follow-up. Retry the original reference.'});}
 });
 const resumePath=root+'/tickets/:ticketId/followup-resume/:commandId';
 app.get(resumePath,guard,async(request,reply)=>{const s=scope(request),p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params);if(!s||!p.success||!z.object({}).strict().safeParse(request.query).success)return missing(reply);const result=await db.transaction(tx=>originalResume(tx,s.tenant,s.actor,p.data.ticketId,p.data.commandId));return result.found&&result.data?result.data:missing(reply);});
 app.put(resumePath,{...guard,bodyLimit:7000},async(request,reply)=>{const s=scope(request),p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=resumeInput.safeParse(request.body);if(!s)return missing(reply);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const {ticketId,commandId}=p.data,c=b.data,digest=createHash('sha256').update(JSON.stringify(c)).digest('hex');
  try{const result=await db.transaction(async tx=>{
   if(!(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows.length)return {state:'missing' as const};
   const t=(await tx.execute<{version:number;assignedToUserId:string|null;status:string;number:number}>(sql`SELECT version,assigned_to_user_id AS "assignedToUserId",status,number FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];if(!t)return {state:'missing' as const};
   const prior=await originalResume(tx,s.tenant,s.actor,ticketId,commandId);if(prior.found)return prior.data?.digest===digest?{state:'ok' as const,created:false,data:prior.data}:{state:'changed' as const};
   if(t.status!=='waiting_on_client'||t.version!==c.expectedVersion||t.assignedToUserId!==s.actor)return {state:'changed' as const};
   const plans=(await tx.execute<{actorId:string;data:unknown;version:number}>(sql`SELECT created_by_user_id AS "actorId",data,version FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${kind} AND status='recorded' AND deleted_at IS NULL AND data->>'ticketId'=${ticketId} AND (data->>'version')::int=${t.version} LIMIT 2`)).rows;
   const plan=record.safeParse(plans[0]?.data);if(plans.length!==1||plans[0].version!==1||plans[0].actorId!==s.actor||!plan.success||plan.data.actorId!==s.actor||plan.data.commandId!==c.planCommandId||plan.data.ticketId!==ticketId||plan.data.version!==t.version)return {state:'changed' as const};
   const now=new Date(),updated=(await tx.execute<{version:number}>(sql`UPDATE techdeck_tickets SET status='in_progress',resolved_at=NULL,closed_at=NULL,version=version+1,updated_at=${now} WHERE tenant_id=${s.tenant} AND id=${ticketId} AND version=${t.version} AND deleted_at IS NULL RETURNING version`)).rows[0];if(updated?.version!==t.version+1)throw Error('Waiting follow-up resume not persisted');
   const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Waiting follow-up resolved: '+c.observedResponse+'\nNext internal action: '+c.nextAction}).returning({id:techdeckTicketComments.id});if(!comment)throw Error('Resume note unavailable');
   const data=resumeReceipt.parse({ticketId,actorId:s.actor,commandId,commentId:comment.id,planCommandId:c.planCommandId,version:updated.version,digest,recordedAt:now.toISOString()});
   await tx.insert(activityFeed).values([{tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:'waiting_followup_resumed',metadata:data},{tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:'status_changed',metadata:{number:t.number,fromStatus:t.status,toStatus:'in_progress',commentId:comment.id,followupResumeCommandId:commandId}}]);return {state:'ok' as const,created:true,data};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.data);}catch{request.log.error('Exact TechDeck follow-up resume not confirmed');return reply.code(503).send({code:'TICKET_FOLLOWUP_RETRY',error:'Check original resume reference.'});}
 });

}
