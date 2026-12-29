import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,techdeckEvidence,techdeckTicketComments} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {documentRoles,resolutionDocumentReadable,resolutionDocumentCurrent} from '../lib/techdeck-document-policy.js';
const root='/v1/modules/techdeck',kind='private_techdeck_ticket_runbook_reference_v1';
const id=z.string().uuid(),params=z.object({ticketId:id}).strict();
const input=z.object({ticketVersion:z.number().int().min(1),runbookId:id,runbookVersion:z.number().int().min(1),reviewed:z.literal(true)}).strict();
const record=z.object({ticketId:id,actorId:id,commandId:id,evidenceId:id,input,recordedAt:z.string().datetime()}).strict();
const resolutionKind='private_techdeck_runbook_resolution_v1';
const resolutionInput=z.object({ticketVersion:z.number().int().min(1).max(2147483646),runbookId:id,runbookVersion:z.number().int().min(1),
 referenceEvidenceId:id,observedOutcome:z.string().trim().min(10).max(3000),verification:z.string().trim().min(10).max(3000),reviewed:z.literal(true)}).strict();
const resolutionReceipt=z.object({ticketId:id,actorId:id,commandId:id,referenceEvidenceId:id,resultEvidenceId:id,commentId:id,
 runbookId:id,runbookVersion:z.number().int().min(1),version:z.number().int().min(2),digest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime()}).strict();
const attemptKind='private_techdeck_runbook_attempt_v1';
const attemptInput=resolutionInput.extend({outcome:z.enum(['unresolved','partial','blocked']),nextStep:z.string().trim().min(10).max(1000)}).strict();
const attemptReceipt=z.object({ticketId:id,actorId:id,commandId:id,referenceEvidenceId:id,resultEvidenceId:id,commentId:id,runbookId:id,runbookVersion:z.number().int().min(1),ticketVersion:z.number().int().min(1),ticketStatus:z.string().min(1),outcome:z.enum(['unresolved','partial','blocked']),digest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
function scope(r:FastifyRequest){const q=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};return !q.tenantContext.viaPlatformRole&&q.tenantContext.status==='active'?{tenant:q.tenantContext.tenantId,actor:q.user.id,role:q.tenantContext.role}:null;}
function docGate(s:NonNullable<ReturnType<typeof scope>>){return sql`d.tenant_id=${s.tenant} AND d.page_type='runbook' AND d.archived_at IS NULL
  AND d.minimum_role IN (${sql.join(documentRoles(s.role).map(x=>sql`${x}`),sql`,`)}) AND ${resolutionDocumentReadable({tenantId:s.tenant,actorUserId:s.actor,role:s.role},sql`d.id`)}`;}
const approved=sql`d.status IN ('approved','published') AND EXISTS(SELECT 1 FROM techdeck_document_revisions r
  WHERE r.tenant_id=d.tenant_id AND r.document_id=d.id AND r.version=d.version AND r.status=d.status AND r.minimum_role=d.minimum_role)`;
const missing=(r:FastifyReply)=>r.code(404).send({error:'The exact ticket or authorized runbook is unavailable.',code:'TICKET_RUNBOOK_NOT_FOUND'});
const invalid=(r:FastifyReply)=>r.code(400).send({error:'Review exact ticket and runbook revision.',code:'TICKET_RUNBOOK_INVALID'});
const changed=(r:FastifyReply)=>r.code(409).send({error:'The ticket, runbook revision or approval changed. Review again.',code:'TICKET_RUNBOOK_CHANGED'});
export function registerTechDeckTicketRunbooks(app:FastifyInstance){
 const guard={preHandler:[requireTenantMember,requireTenantModuleAccess('techdeck'),requireTenantModuleWriteAccess],
  onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 app.get(root+'/tickets/:ticketId/runbook-references',guard,async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);const p=params.safeParse(request.params),q=z.object({after:id.optional()}).strict().safeParse(request.query);if(!p.success||!q.success)return invalid(reply);
  const {ticketId}=p.data,after=q.data.after??null;
  const result=await db.transaction(async tx=>{
   const t=(await tx.execute<{version:number}>(sql`SELECT version FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL`)).rows[0];
   if(!t)return null;
   const candidates=(await tx.execute<{id:string;title:string;version:number;status:string}>(sql`SELECT d.id,d.title,d.version,d.status FROM techdeck_documents d
    WHERE ${docGate(s)} AND ${approved} AND ${resolutionDocumentCurrent(s.tenant,sql`d.id`)}
     AND (${after}::varchar IS NULL OR d.id>${after}::varchar) ORDER BY d.id LIMIT 51`)).rows;
   const linked=(await tx.execute<{data:unknown;title:string;currentVersion:number;currentStatus:string;current:boolean}>(sql`SELECT w.data,d.title,d.version AS "currentVersion",d.status AS "currentStatus",
    (${approved} AND ${resolutionDocumentCurrent(s.tenant,sql`d.id`)}) AS current
    FROM module_workflow_items w JOIN techdeck_evidence e ON e.id=w.data->>'evidenceId' AND e.tenant_id=w.tenant_id AND e.ticket_id=${ticketId} AND e.archived_at IS NULL
    JOIN techdeck_documents d ON d.tenant_id=e.tenant_id AND d.id=e.document_id AND d.id=w.data->'input'->>'runbookId'
    WHERE w.tenant_id=${s.tenant} AND w.module_slug='techdeck' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
     AND w.data->>'ticketId'=${ticketId} AND ${docGate(s)} ORDER BY w.created_at DESC LIMIT 101`)).rows;
   return {tenantId:s.tenant,ticketId,ticketVersion:t.version,candidates:candidates.slice(0,50),nextCursor:candidates.length>50?candidates[49].id:null,
    references:linked.slice(0,100).map(v=>{const r=record.parse(v.data);return {evidenceId:r.evidenceId,runbookId:r.input.runbookId,version:r.input.runbookVersion,title:v.title,recordedAt:r.recordedAt,current:v.current&&v.currentVersion===r.input.runbookVersion};}),moreReferences:linked.length>100};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??missing(reply);
 });
 app.put(root+'/tickets/:ticketId/runbook-references/:commandId',{...guard,bodyLimit:2048},async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);const p=params.extend({commandId:id}).safeParse(request.params),b=input.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data;
  try{
   const result=await db.transaction(async tx=>{
    const ticket=(await tx.execute<{version:number;status:string;assignedToUserId:string|null}>(sql`SELECT version,status,assigned_to_user_id AS "assignedToUserId" FROM techdeck_tickets
      WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];
    if(!ticket)return {state:'missing' as const};
    const doc=(await tx.execute<{id:string;version:number}>(sql`SELECT d.id,d.version FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${command.runbookId} FOR SHARE OF d`)).rows[0];
    if(!doc)return {state:'missing' as const};
    const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
     WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${kind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const r=record.safeParse(prior.data);
     if(!r.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||r.data.actorId!==s.actor||r.data.ticketId!==ticketId||r.data.commandId!==commandId||
      JSON.stringify(r.data.input)!==JSON.stringify(command))return {state:'changed' as const};
     return {state:'ok' as const,created:false,data:r.data};}
    if(ticket.version!==command.ticketVersion||ticket.assignedToUserId!==s.actor||['closed','resolved'].includes(ticket.status)||doc.version!==command.runbookVersion)return {state:'changed' as const};
    if(!(await tx.execute(sql`SELECT 1 FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${doc.id} AND ${approved} AND ${resolutionDocumentCurrent(s.tenant,sql`d.id`)}`)).rows.length)return {state:'changed' as const};
    const exists=await tx.execute(sql`SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=${s.tenant} AND w.module_slug='techdeck' AND w.item_type=${kind}
      AND w.data->>'ticketId'=${ticketId} AND w.data->'input'->>'runbookId'=${doc.id} AND w.data->'input'->>'runbookVersion'=${String(doc.version)} AND w.deleted_at IS NULL`);
    if(exists.rows.length)return {state:'changed' as const};
    const [evidence]=await tx.insert(techdeckEvidence).values({tenantId:s.tenant,ticketId,documentId:doc.id,title:'Reviewed runbook reference',evidenceType:'document',
      summary:'Documentation reference only. No execution or resolution is asserted.',sourceReference:'techdeck-runbook:'+doc.id+':version:'+doc.version,createdByUserId:s.actor,tags:['ticket-runbook-reference']}).returning({id:techdeckEvidence.id});
    if(!evidence)throw Error('Reference did not persist');
    const data=record.parse({ticketId,actorId:s.actor,commandId,evidenceId:evidence.id,input:command,recordedAt:new Date().toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
     VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${kind},'Private ticket runbook reference','recorded',${JSON.stringify(data)}::jsonb,1)
     ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Reference conflict');
    await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'created',entityType:'evidence',entityId:evidence.id,metadata:{ticketId,runbookReferenceCommand:commandId}});
    return {state:'ok' as const,created:true,data};
   });
   if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);
   return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Ticket runbook reference could not be confirmed');return reply.code(503).send({code:'TICKET_RUNBOOK_RETRY',error:'Retry the original reference.'});}
 });
 async function recoverAttempt(tx:Tx,s:NonNullable<ReturnType<typeof scope>>,ticketId:string,commandId:string){
  const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${attemptKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(!prior)return {exists:false,data:null};
  const parsed=attemptReceipt.safeParse(prior.data);
  if(!parsed.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||parsed.data.actorId!==s.actor||parsed.data.ticketId!==ticketId||parsed.data.commandId!==commandId)return {exists:true,data:null};
  const r=parsed.data;
  const evidence=(await tx.execute(sql`SELECT e.id FROM techdeck_evidence e JOIN techdeck_documents d ON d.tenant_id=e.tenant_id AND d.id=e.document_id JOIN techdeck_tickets t ON t.tenant_id=e.tenant_id AND t.id=e.ticket_id AND t.deleted_at IS NULL JOIN techdeck_ticket_comments c ON c.tenant_id=e.tenant_id AND c.ticket_id=e.ticket_id AND c.id=${r.commentId} AND c.author_user_id=${s.actor} AND c.version=1 AND c.deleted_at IS NULL
   WHERE ${docGate(s)} AND d.id=${r.runbookId} AND e.id=${r.resultEvidenceId} AND e.ticket_id=${ticketId} AND e.created_by_user_id=${s.actor} AND e.version=1 AND e.archived_at IS NULL AND e.source_reference=${'techdeck-runbook:'+r.runbookId+':version:'+r.runbookVersion}`)).rows[0];
  return {exists:true,data:evidence?r:null};
 }
 app.get(root+'/tickets/:ticketId/runbook-attempt/:commandId',guard,async(request,reply)=>{
  const s=scope(request),p=params.extend({commandId:id}).safeParse(request.params);if(!s)return missing(reply);if(!p.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const result=await db.transaction(tx=>recoverAttempt(tx,s,p.data.ticketId,p.data.commandId),{isolationLevel:'repeatable read',accessMode:'read only'});return result.data??missing(reply);
 });
 app.put(root+'/tickets/:ticketId/runbook-attempt/:commandId',{...guard,bodyLimit:19000},async(request,reply)=>{
  const s=scope(request),p=params.extend({commandId:id}).safeParse(request.params),b=attemptInput.safeParse(request.body);if(!s)return missing(reply);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data,digest=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  try{const result=await db.transaction(async tx=>{
   const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];if(!membership)return {state:'missing' as const};
   const t=(await tx.execute<{version:number;status:string;assignedToUserId:string|null}>(sql`SELECT version,status,assigned_to_user_id AS "assignedToUserId" FROM techdeck_tickets WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];if(!t)return {state:'missing' as const};
   const prior=await recoverAttempt(tx,s,ticketId,commandId);if(prior.exists)return prior.data?.digest===digest?{state:'ok' as const,created:false,data:prior.data}:{state:'changed' as const};
   const doc=(await tx.execute<{id:string;version:number}>(sql`SELECT d.id,d.version FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${command.runbookId} FOR SHARE OF d`)).rows[0];if(!doc)return {state:'missing' as const};
   if(t.version!==command.ticketVersion||t.assignedToUserId!==s.actor||['closed','resolved'].includes(t.status)||doc.version!==command.runbookVersion)return {state:'changed' as const};
   if(!(await tx.execute(sql`SELECT 1 FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${doc.id} AND ${approved} AND ${resolutionDocumentCurrent(s.tenant,sql`d.id`)}`)).rows.length)return {state:'changed' as const};
   const links=(await tx.execute<{data:unknown}>(sql`SELECT w.data FROM module_workflow_items w JOIN techdeck_evidence e ON e.tenant_id=w.tenant_id AND e.id=w.data->>'evidenceId' WHERE w.tenant_id=${s.tenant} AND w.module_slug='techdeck' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL AND w.data->>'ticketId'=${ticketId} AND e.id=${command.referenceEvidenceId} AND e.ticket_id=${ticketId} AND e.document_id=${doc.id} AND e.version=1 AND e.archived_at IS NULL AND e.source_reference=${'techdeck-runbook:'+doc.id+':version:'+doc.version} LIMIT 2`)).rows;
   const link=record.safeParse(links[0]?.data);if(links.length!==1||!link.success||link.data.input.runbookVersion!==doc.version||link.data.input.runbookId!==doc.id||link.data.ticketId!==ticketId||link.data.evidenceId!==command.referenceEvidenceId)return {state:'changed' as const};
   const observed=new Date();const [note]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Runbook diagnostic attempt ('+command.outcome+'): '+command.observedOutcome+'\nVerification performed: '+command.verification+'\nNext internal step: '+command.nextStep+'\nTicket remains open; no execution or client contact was inferred.'}).returning({id:techdeckTicketComments.id});
   const [evidence]=await tx.insert(techdeckEvidence).values({tenantId:s.tenant,ticketId,documentId:doc.id,title:'Technician-observed unresolved runbook attempt',evidenceType:'test_result',summary:'Technician-recorded diagnostic outcome ('+command.outcome+'); next step in internal ticket note. No script execution, resolution or client contact asserted.',sourceReference:'techdeck-runbook:'+doc.id+':version:'+doc.version,observedAt:observed,createdByUserId:s.actor,tags:['runbook-attempt']}).returning({id:techdeckEvidence.id});
   if(!note||!evidence)throw Error('Attempt evidence not persisted');
   const data=attemptReceipt.parse({ticketId,actorId:s.actor,commandId,referenceEvidenceId:command.referenceEvidenceId,resultEvidenceId:evidence.id,commentId:note.id,runbookId:doc.id,runbookVersion:doc.version,ticketVersion:t.version,ticketStatus:t.status,outcome:command.outcome,digest,recordedAt:observed.toISOString()});
   const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version) VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${attemptKind},'Private technician runbook attempt','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);if(marker.rows.length!==1)throw Error('Attempt reference conflict');
   await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'created',entityType:'evidence',entityId:evidence.id,metadata:{ticketId,runbookAttemptCommand:commandId,commentId:note.id}});return {state:'ok' as const,created:true,data};
  });
  if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Ticket runbook attempt could not be confirmed');return reply.code(503).send({code:'TICKET_RUNBOOK_RETRY',error:'Recover the original diagnostic attempt reference.'});}
 });
 app.put(root+'/tickets/:ticketId/runbook-resolution/:commandId',{...guard,bodyLimit:32768},async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);
  const p=params.extend({commandId:id}).safeParse(request.params),b=resolutionInput.safeParse(request.body);
  if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);
  const {ticketId,commandId}=p.data,command=b.data,digest=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  try{
   const result=await db.transaction(async tx=>{
    const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
     WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
    if(!membership)return {state:'missing' as const};
    const t=(await tx.execute<{version:number;status:string;assignedToUserId:string|null;number:number}>(sql`SELECT version,status,assigned_to_user_id AS "assignedToUserId",number FROM techdeck_tickets
      WHERE tenant_id=${s.tenant} AND id=${ticketId} AND deleted_at IS NULL FOR UPDATE`)).rows[0];
    if(!t)return {state:'missing' as const};
    const doc=(await tx.execute<{id:string;version:number}>(sql`SELECT d.id,d.version FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${command.runbookId} FOR SHARE OF d`)).rows[0];
    if(!doc)return {state:'missing' as const};
    const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='techdeck' AND item_type=${resolutionKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
    if(prior){const old=resolutionReceipt.safeParse(prior.data);
      if(!old.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||old.data.actorId!==s.actor||old.data.ticketId!==ticketId||old.data.commandId!==commandId||old.data.digest!==digest)return {state:'changed' as const};
      return {state:'ok' as const,created:false,data:old.data};}
    if(t.version!==command.ticketVersion||t.assignedToUserId!==s.actor||['closed','resolved'].includes(t.status)||doc.version!==command.runbookVersion)return {state:'changed' as const};
    if(!(await tx.execute(sql`SELECT 1 FROM techdeck_documents d WHERE ${docGate(s)} AND d.id=${doc.id} AND ${approved} AND ${resolutionDocumentCurrent(s.tenant,sql`d.id`)}`)).rows.length)return {state:'changed' as const};
    const links=(await tx.execute<{data:unknown}>(sql`SELECT w.data FROM module_workflow_items w JOIN techdeck_evidence e ON e.tenant_id=w.tenant_id AND e.id=w.data->>'evidenceId'
      WHERE w.tenant_id=${s.tenant} AND w.module_slug='techdeck' AND w.item_type=${kind} AND w.status='recorded' AND w.version=1 AND w.deleted_at IS NULL
       AND w.data->>'ticketId'=${ticketId} AND e.id=${command.referenceEvidenceId} AND e.ticket_id=${ticketId} AND e.document_id=${doc.id}
       AND e.version=1 AND e.archived_at IS NULL AND e.source_reference=${'techdeck-runbook:'+doc.id+':version:'+doc.version} LIMIT 2`)).rows;
    const link=record.safeParse(links[0]?.data);
    if(links.length!==1||!link.success||link.data.input.runbookVersion!==doc.version||link.data.input.runbookId!==doc.id||link.data.ticketId!==ticketId||
      link.data.evidenceId!==command.referenceEvidenceId)return {state:'changed' as const};
    const now=new Date(),updated=(await tx.execute<{version:number}>(sql`UPDATE techdeck_tickets SET status='resolved',resolved_at=${now},closed_at=NULL,
      version=version+1,updated_at=${now} WHERE tenant_id=${s.tenant} AND id=${ticketId} AND version=${t.version} AND deleted_at IS NULL RETURNING version`)).rows[0];
    if(updated?.version!==t.version+1)throw Error('Resolution did not persist');
    const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,
      body:'Technician-observed outcome: '+command.observedOutcome+'\nVerification performed: '+command.verification}).returning({id:techdeckTicketComments.id});
    const [evidence]=await tx.insert(techdeckEvidence).values({tenantId:s.tenant,ticketId,documentId:doc.id,title:'Technician-verified resolution outcome',evidenceType:'test_result',
      summary:'Technician-submitted verification; no script execution or service contact inferred.',sourceReference:'techdeck-runbook:'+doc.id+':version:'+doc.version,
      observedAt:now,createdByUserId:s.actor,tags:['runbook-resolution']}).returning({id:techdeckEvidence.id});
    if(!comment||!evidence)throw Error('Resolution evidence did not persist');
    const data=resolutionReceipt.parse({ticketId,actorId:s.actor,commandId,referenceEvidenceId:command.referenceEvidenceId,resultEvidenceId:evidence.id,commentId:comment.id,
      runbookId:doc.id,runbookVersion:doc.version,version:updated.version,digest,recordedAt:now.toISOString()});
    const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenant},${s.actor},'techdeck',${resolutionKind},'Private technician-verified resolution','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(marker.rows.length!==1)throw Error('Resolution reference conflict');
    await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:'status_changed',entityType:'techdeck_ticket',entityId:ticketId,metadata:{
      number:t.number,fromStatus:t.status,toStatus:'resolved',resolutionCommandId:commandId,resultEvidenceId:evidence.id,commentId:comment.id}});
    return {state:'ok' as const,created:true,data};
   });
   if(result.state==='missing')return missing(reply);if(result.state==='changed')return changed(reply);return reply.code(result.created?201:200).send(result.data);
  }catch{request.log.error('Ticket verified resolution could not be confirmed');return reply.code(503).send({code:'TICKET_RUNBOOK_RETRY',error:'Retry the original resolution reference.'});}
 });

}
