import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems,techdeckTicketComments,techdeckTimeEntries,techdeckTickets} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin,type TenantContext} from '../lib/tenant-auth.js';
const root='/v1/modules/techdeck',kind='private_techdeck_ticket_work_log_v1';
const recurrenceKind='private_techdeck_ticket_recurrence_v1';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const input=z.object({expectedVersion:z.number().int().min(1).max(2147483646),workedAt:z.string().datetime(),minutes:z.number().int().min(1).max(1440),
 note:z.string().trim().min(3).max(5000),reviewed:z.literal(true)}).strict();
const receipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,timeEntryId:id,minutes:z.number().int().min(1).max(1440),workedAt:z.string().datetime(),expectedVersion:z.number().int(),recordedAt:z.string().datetime(),digest:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
const recurrenceInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),resolvedAt:z.string().datetime(),observedIssue:z.string().trim().min(10).max(3000),nextAction:z.string().trim().min(5).max(2000),reviewed:z.literal(true)}).strict();
const recurrenceReceipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,previousResolvedAt:z.string().datetime(),version:z.number().int().min(2),recordedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const priority=z.enum(['low','medium','high','critical']);
const priorityInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),expectedPriority:priority,priority,impact:z.string().trim().min(10).max(1000),nextAction:z.string().trim().min(5).max(500),reviewed:z.literal(true)}).strict().refine(v=>v.expectedPriority!==v.priority);
const priorityReceipt=z.object({ticketId:id,actorId:id,commandId:id,commentId:id,version:z.number().int().min(2),priorPriority:priority,priority,digest:z.string().regex(/^[0-9a-f]{64}$/),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function priorityOriginal(tx:Tx,s:{tenant:string;actor:string},ticketId:string,commandId:string){const rows=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'techdeck_ticket'),eq(activityFeed.entityId,ticketId),eq(activityFeed.action,'reviewed_priority_change'),sql`${activityFeed.metadata}->>'commandId'=${commandId}`)).limit(2);if(!rows.length)return {found:false as const};const parsed=priorityReceipt.safeParse(rows[0].metadata);return {found:true as const,data:rows.length===1&&rows[0].userId===s.actor&&parsed.success&&parsed.data.ticketId===ticketId&&parsed.data.actorId===s.actor&&parsed.data.commandId===commandId?parsed.data:null};}
function scope(request:FastifyRequest){const r=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
 return !r.tenantContext.viaPlatformRole&&r.tenantContext.status==='active'?{tenant:r.tenantContext.tenantId,actor:r.user.id}:null;}
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'TICKET_WORK_INVALID',error:'Review the exact ticket, completed work time and internal note.'});
const changed=(reply:FastifyReply)=>reply.code(409).send({code:'TICKET_WORK_CHANGED',error:'The ticket or assignment changed. Refresh before recording completed work.'});
const missing=(reply:FastifyReply)=>reply.code(404).send({code:'TICKET_NOT_FOUND',error:'Ticket not found.'});
async function workEvidence(tx:Tx,s:{tenant:string;actor:string},ticketId:string,version:number,lock:boolean){
   const memberships=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')`)).rows;if(memberships.length!==1)return {state:'missing' as const};
   const query=tx.select().from(techdeckTickets).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),isNull(techdeckTickets.deletedAt))).limit(1);const [ticket]=await(lock?query.for('update'):query);
   if(!ticket||(!(memberships[0].role==='owner'||memberships[0].role==='admin')&&ticket.assignedToUserId!==s.actor))return {state:'missing' as const};if(ticket.version!==version)return {state:'changed' as const};
   const markerQuery=tx.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,s.tenant),eq(moduleWorkflowItems.moduleSlug,'techdeck'),eq(moduleWorkflowItems.itemType,kind),isNull(moduleWorkflowItems.deletedAt),sql`${moduleWorkflowItems.data}->>'ticketId'=${ticketId}`)).orderBy(asc(moduleWorkflowItems.createdAt),asc(moduleWorkflowItems.id)).limit(51);const markers=await(lock?markerQuery.for('share'):markerQuery);
   if(markers.length>50)return {state:'changed' as const};const lines=[],comments=new Set<string>(),timeEntries=new Set<string>();
   for(const marker of markers){const parsed=receipt.safeParse(marker.data);if(!parsed.success||marker.status!=='recorded'||marker.version!==1)return {state:'changed' as const};const r=parsed.data;
    if(r.ticketId!==ticketId||r.commandId!==marker.id||r.actorId!==marker.createdByUserId||r.expectedVersion<1||r.expectedVersion>ticket.version||comments.has(r.commentId)||timeEntries.has(r.timeEntryId))return {state:'changed' as const};
    const noteQuery=tx.select().from(techdeckTicketComments).where(and(eq(techdeckTicketComments.tenantId,s.tenant),eq(techdeckTicketComments.ticketId,ticketId),eq(techdeckTicketComments.id,r.commentId),isNull(techdeckTicketComments.deletedAt))).limit(1);const [note]=await(lock?noteQuery.for('share'):noteQuery);
    const timeQuery=tx.select().from(techdeckTimeEntries).where(and(eq(techdeckTimeEntries.tenantId,s.tenant),eq(techdeckTimeEntries.ticketId,ticketId),eq(techdeckTimeEntries.id,r.timeEntryId),isNull(techdeckTimeEntries.deletedAt))).limit(1);const [time]=await(lock?timeQuery.for('share'):timeQuery);
    if(!note||!time||note.version!==1||time.version!==1||note.authorUserId!==r.actorId||time.userId!==r.actorId||time.minutes!==r.minutes||time.billable!==false||time.workedAt.toISOString()!==r.workedAt)return {state:'changed' as const};
    const original=input.safeParse({expectedVersion:r.expectedVersion,workedAt:r.workedAt,minutes:r.minutes,note:note.body,reviewed:true});if(!original.success||original.data.note!==note.body||createHash('sha256').update(JSON.stringify(original.data)).digest('hex')!==r.digest)return {state:'changed' as const};
    const audits=await tx.select({action:activityFeed.action,entityId:activityFeed.entityId,entityType:activityFeed.entityType,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.userId,r.actorId),sql`${activityFeed.metadata}->>'workLogCommandId'=${r.commandId}`)).limit(3);
    if(audits.length!==2||audits.filter(a=>a.action==='commented'&&a.entityType==='ticket'&&a.entityId===ticketId&&a.metadata?.commentId===r.commentId).length!==1||audits.filter(a=>a.action==='created'&&a.entityType==='time_entry'&&a.entityId===r.timeEntryId&&a.metadata?.minutes===r.minutes&&a.metadata?.billable===false).length!==1)return {state:'changed' as const};
    comments.add(r.commentId);timeEntries.add(r.timeEntryId);lines.push({receiptId:r.commandId,commentId:r.commentId,timeEntryId:r.timeEntryId,workedAt:r.workedAt,minutes:r.minutes,note:note.body,recordedAt:r.recordedAt});
   }
   const auditCommands=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'ticket'),eq(activityFeed.entityId,ticketId),eq(activityFeed.action,'commented'),sql`${activityFeed.metadata}->>'workLogCommandId' IS NOT NULL`)).limit(51);
   if(auditCommands.length!==lines.length||!lines.every(l=>auditCommands.filter(a=>a.metadata?.workLogCommandId===l.receiptId).length===1))return {state:'changed' as const};
   const body={ticketId,version,status:ticket.status,number:ticket.number,title:ticket.title,assignedToUserId:ticket.assignedToUserId,resolvedAt:ticket.resolvedAt?.toISOString()??null,closedAt:ticket.closedAt?.toISOString()??null,lines,nonBillableMinutes:lines.reduce((n,l)=>n+l.minutes,0)};
   return {state:'ok' as const,ticket,body:{...body,digest:createHash('sha256').update(JSON.stringify([s.tenant,body])).digest('hex')}};
}
export function registerTechDeckWorkRoutes(app:FastifyInstance){
 const guard={preHandler:[requireTenantMember,requireTenantModuleAccess('techdeck'),requireTenantModuleWriteAccess],
  onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 // Native completion handoff for the current assigned technician or existing
 // organization administrator. Every included actual work log must still match
 // its original private marker, comment, non-billable time entry and both audits.
 app.get(root+'/tickets/:ticketId/work-evidence',guard,async(request,reply)=>{
  const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id}).strict().safeParse(request.params),q=z.object({version:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(v=>v<=2147483647)}).strict().safeParse(request.query);if(!p.success||!q.success)return invalid(reply);
  const ticketId=p.data.ticketId,version=q.data.version;
  const result=await db.transaction(async tx=>{
   return workEvidence(tx,s,ticketId,version,false);
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  if(result.state==='missing')return missing(reply);if(result.state==='changed')return reply.code(409).send({error:'Exact ticket revision or original native work evidence is incomplete or changed. Use the complete ticket history before closure.'});return result.body;
 });
 const resolutionAction='reviewed_native_work_resolution';
 const resolveInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),digest:z.string().regex(/^[a-f0-9]{64}$/),outcome:z.string().trim().min(10).max(1000).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),verification:z.string().trim().min(10).max(1000).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),reviewed:z.literal(true)}).strict();
 const resolveReceipt=z.object({ticketId:id,commandId:id,actorId:id,commentId:id,priorVersion:z.number().int(),newVersion:z.number().int(),status:z.literal('resolved'),resolvedAt:z.string().datetime(),workEvidenceDigest:z.string().regex(/^[a-f0-9]{64}$/),commandDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
 async function originalResolution(tx:Tx,s:{tenant:string;actor:string},ticketId:string,commandId:string,lock=false){
  const rows=await tx.select({id:activityFeed.id,user:activityFeed.userId,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'techdeck_ticket'),eq(activityFeed.entityId,ticketId),eq(activityFeed.action,resolutionAction),sql`${activityFeed.metadata}->>'commandId'=${commandId}`)).limit(2);
  if(!rows.length)return {found:false as const};const p=resolveReceipt.safeParse(rows[0].metadata);if(rows.length!==1||rows[0].user!==s.actor||!p.success||p.data.ticketId!==ticketId||p.data.actorId!==s.actor||p.data.commandId!==commandId||p.data.newVersion!==p.data.priorVersion+1)return {found:true as const,body:null};
  const noteQuery=tx.select().from(techdeckTicketComments).where(and(eq(techdeckTicketComments.tenantId,s.tenant),eq(techdeckTicketComments.id,p.data.commentId),eq(techdeckTicketComments.ticketId,ticketId),isNull(techdeckTicketComments.deletedAt))).limit(1);const [note]=await(lock?noteQuery.for('share'):noteQuery);
  if(!note||note.authorUserId!==s.actor||note.version!==1)return {found:true as const,body:null};
  // Recover only the immutable original comment which binds the exact reviewed command.
  const match=note.body.match(/^Reviewed work resolution\nActual outcome: ([^\n]+)\nVerification: ([^\n]+)$/);if(!match)return {found:true as const,body:null};const c=resolveInput.safeParse({expectedVersion:p.data.priorVersion,digest:p.data.workEvidenceDigest,outcome:match[1],verification:match[2],reviewed:true});
  if(!c.success||createHash('sha256').update(JSON.stringify(c.data)).digest('hex')!==p.data.commandDigest)return {found:true as const,body:null};return {found:true as const,body:{receiptId:rows[0].id,...p.data},outcome:c.data.outcome,verification:c.data.verification};
 }
 app.get(root+'/tickets/:ticketId/reviewed-resolution/:commandId',guard,async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params);if(!p.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const result=await db.transaction(tx=>originalResolution(tx,s,p.data.ticketId,p.data.commandId),{isolationLevel:'repeatable read',accessMode:'read only'});return result.found&&result.body?result.body:missing(reply);});
 app.put(root+'/tickets/:ticketId/reviewed-resolution/:commandId',{...guard,bodyLimit:5000},async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=resolveInput.safeParse(request.body);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const {ticketId,commandId}=p.data,c=b.data,commandDigest=createHash('sha256').update(JSON.stringify(c)).digest('hex');
  try{const result=await db.transaction(async tx=>{
   const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows;if(membership.length!==1)return {state:'missing' as const};
   const [locked]=await tx.select({id:techdeckTickets.id}).from(techdeckTickets).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),isNull(techdeckTickets.deletedAt))).for('update');if(!locked)return {state:'missing' as const};
   const prior=await originalResolution(tx,s,ticketId,commandId);if(prior.found)return prior.body&&prior.body.commandDigest===commandDigest?{state:'ok' as const,body:prior.body,replay:true}:{state:'changed' as const};
   const current=await workEvidence(tx,s,ticketId,c.expectedVersion,true);if(current.state!=='ok')return current;if(current.body.status!=='in_progress'||current.body.digest!==c.digest||current.body.lines.length===0)return {state:'changed' as const};
   const now=new Date(),[saved]=await tx.update(techdeckTickets).set({status:'resolved',respondedAt:current.ticket.respondedAt??now,resolvedAt:now,closedAt:null,version:c.expectedVersion+1,updatedAt:now}).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),eq(techdeckTickets.version,c.expectedVersion),eq(techdeckTickets.status,'in_progress'),isNull(techdeckTickets.deletedAt))).returning();if(!saved)return {state:'changed' as const};
   const [note]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Reviewed work resolution\nActual outcome: '+c.outcome+'\nVerification: '+c.verification}).returning({id:techdeckTicketComments.id});
   const metadata=resolveReceipt.parse({ticketId,commandId,actorId:s.actor,commentId:note.id,priorVersion:c.expectedVersion,newVersion:saved.version,status:'resolved',resolvedAt:now.toISOString(),workEvidenceDigest:c.digest,commandDigest});const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:resolutionAction,metadata}).returning({id:activityFeed.id});return {state:'ok' as const,body:{receiptId:event.id,...metadata},replay:false};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return reply.code(409).send({code:'TICKET_WORK_CHANGED',error:'Ticket or exact native work evidence changed. Refresh and review before recording actual resolution.'});return reply.code(result.replay?200:201).send(result.body);}catch{request.log.error('Reviewed native TechDeck resolution could not be confirmed');return reply.code(503).send({error:'Original work resolution could not be confirmed. Recover original request.'});}
 });
 // The existing tenant administrator can make an independent, evidenced closure
 // decision on a resolution created by another operator. Legacy status actions
 // remain compatible; they do not fabricate this reviewed closure evidence.
 const reviewAction='independent_native_resolution_review';
 const adminGuard={...guard,preHandler:[...guard.preHandler,requireTenantAdmin]};
 const reviewInput=z.object({expectedVersion:z.number().int().min(1).max(2147483646),sourceReceiptId:id,reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['close','return_to_work']),reason:z.string().trim().min(10).max(1000).refine(v=>!/[\x00-\x1f\x7f]/.test(v)),reviewed:z.literal(true)}).strict();
 const reviewReceipt=z.object({ticketId:id,commandId:id,actorId:id,commentId:id,priorVersion:z.number().int(),newVersion:z.number().int(),sourceReceiptId:id,priorResolvedAt:z.string().datetime(),status:z.enum(['closed','in_progress']),reviewDigest:z.string().regex(/^[a-f0-9]{64}$/),commandDigest:z.string().regex(/^[a-f0-9]{64}$/),recordedAt:z.string().datetime()}).strict();
 async function admin(tx:Tx,s:{tenant:string;actor:string},lock:boolean){const q=sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin') ${lock?sql`FOR SHARE OF m,u`:sql``}`;return (await tx.execute(q)).rows.length===1;}
 async function closureBasis(tx:Tx,s:{tenant:string;actor:string},ticketId:string,version:number,lock:boolean){
  if(!await admin(tx,s,lock))return {state:'missing' as const};
  const current=await workEvidence(tx,s,ticketId,version,lock);if(current.state!=='ok')return current;
  const {body,ticket}=current;if(body.status!=='resolved'||!body.resolvedAt||body.closedAt||!body.lines.length)return {state:'changed' as const};
  const rows=await tx.select({id:activityFeed.id,user:activityFeed.userId,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'techdeck_ticket'),eq(activityFeed.entityId,ticketId),eq(activityFeed.action,resolutionAction),sql`${activityFeed.metadata}->>'newVersion'=${String(version)}`)).limit(2);
  if(rows.length!==1||!rows[0].user)return {state:'changed' as const};const receipt=resolveReceipt.safeParse(rows[0].metadata);if(!receipt.success||receipt.data.resolvedAt!==body.resolvedAt)return {state:'changed' as const};
  const native=await originalResolution(tx,{tenant:s.tenant,actor:rows[0].user},ticketId,receipt.data.commandId,lock);if(!native.found||!native.body||native.body.receiptId!==rows[0].id)return {state:'changed' as const};
  // Reconstruct the exact preceding in-progress evidence, not a new or
  // approximate review of merely similar completed work.
  const {digest:_,...basis}=body,prior={...basis,version:version-1,status:'in_progress',resolvedAt:null,closedAt:null};if(createHash('sha256').update(JSON.stringify([s.tenant,prior])).digest('hex')!==native.body.workEvidenceDigest)return {state:'changed' as const};
  const projected={ticketId,version,number:ticket.number,title:ticket.title,resolvedAt:body.resolvedAt,sourceReceiptId:native.body.receiptId,outcome:native.outcome,verification:native.verification,workCount:body.lines.length,nonBillableMinutes:body.nonBillableMinutes};
  return {state:'ok' as const,ticket,view:{...projected,reviewDigest:createHash('sha256').update(JSON.stringify([s.tenant,projected,native.body.workEvidenceDigest,native.body.commandDigest])).digest('hex'),canReview:rows[0].user!==s.actor}};
 }
 async function originalReview(tx:Tx,s:{tenant:string;actor:string},ticketId:string,commandId:string){
  const rows=await tx.select({id:activityFeed.id,user:activityFeed.userId,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'techdeck_ticket'),eq(activityFeed.entityId,ticketId),eq(activityFeed.action,reviewAction),sql`${activityFeed.metadata}->>'commandId'=${commandId}`)).limit(2);
  if(!rows.length)return {found:false as const};const p=reviewReceipt.safeParse(rows[0].metadata);if(rows.length!==1||rows[0].user!==s.actor||!p.success||p.data.ticketId!==ticketId||p.data.actorId!==s.actor||p.data.commandId!==commandId||p.data.newVersion!==p.data.priorVersion+1)return {found:true as const,body:null};
  const [note]=await tx.select().from(techdeckTicketComments).where(and(eq(techdeckTicketComments.tenantId,s.tenant),eq(techdeckTicketComments.id,p.data.commentId),eq(techdeckTicketComments.ticketId,ticketId),isNull(techdeckTicketComments.deletedAt))).limit(1);if(!note||note.authorUserId!==s.actor||note.version!==1)return {found:true as const,body:null};
  const m=note.body.match(/^Independent reviewed resolution\nDecision: (close|return_to_work)\nReason: ([^\n]+)$/);if(!m||p.data.status!==(m[1]==='close'?'closed':'in_progress'))return {found:true as const,body:null};const c=reviewInput.safeParse({expectedVersion:p.data.priorVersion,sourceReceiptId:p.data.sourceReceiptId,reviewDigest:p.data.reviewDigest,decision:m[1],reason:m[2],reviewed:true});
  if(!c.success||createHash('sha256').update(JSON.stringify(c.data)).digest('hex')!==p.data.commandDigest)return {found:true as const,body:null};return {found:true as const,body:{receiptId:rows[0].id,...p.data}};
 }
 app.get(root+'/tickets/:ticketId/resolution-review',adminGuard,async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id}).strict().safeParse(request.params),q=z.object({version:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(v=>v<=2147483647)}).strict().safeParse(request.query);if(!p.success||!q.success)return invalid(reply);const result=await db.transaction(tx=>closureBasis(tx,s,p.data.ticketId,q.data.version,false),{isolationLevel:'repeatable read',accessMode:'read only'});if(result.state==='missing')return missing(reply);if(result.state==='changed')return reply.code(409).send({error:'Exact reviewed resolution unavailable. Review the full original ticket instead.'});return result.view;});
 app.get(root+'/tickets/:ticketId/resolution-review/:commandId',adminGuard,async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params);if(!p.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const result=await db.transaction(async tx=>await admin(tx,s,false)?originalReview(tx,s,p.data.ticketId,p.data.commandId):null,{isolationLevel:'repeatable read',accessMode:'read only'});return result?.found&&result.body?result.body:missing(reply);});
 app.put(root+'/tickets/:ticketId/resolution-review/:commandId',{...adminGuard,bodyLimit:4000},async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=reviewInput.safeParse(request.body);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const {ticketId,commandId}=p.data,c=b.data,commandDigest=createHash('sha256').update(JSON.stringify(c)).digest('hex');
  try{const result=await db.transaction(async tx=>{if(!await admin(tx,s,true))return {state:'missing' as const};const [locked]=await tx.select({id:techdeckTickets.id}).from(techdeckTickets).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),isNull(techdeckTickets.deletedAt))).for('update');if(!locked)return {state:'missing' as const};
   const prior=await originalReview(tx,s,ticketId,commandId);if(prior.found)return prior.body&&prior.body.commandDigest===commandDigest?{state:'ok' as const,body:prior.body,replay:true}:{state:'changed' as const};
   const current=await closureBasis(tx,s,ticketId,c.expectedVersion,true);if(current.state!=='ok')return current;if(!current.view.canReview||current.view.sourceReceiptId!==c.sourceReceiptId||current.view.reviewDigest!==c.reviewDigest)return {state:'changed' as const};
   const status=c.decision==='close'?'closed':'in_progress',now=new Date(),[saved]=await tx.update(techdeckTickets).set({status,resolvedAt:status==='closed'?current.ticket.resolvedAt:null,closedAt:status==='closed'?now:null,version:c.expectedVersion+1,updatedAt:now}).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),eq(techdeckTickets.version,c.expectedVersion),eq(techdeckTickets.status,'resolved'),isNull(techdeckTickets.deletedAt))).returning();if(!saved)return {state:'changed' as const};
   const [note]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Independent reviewed resolution\nDecision: '+c.decision+'\nReason: '+c.reason}).returning({id:techdeckTicketComments.id});const metadata=reviewReceipt.parse({ticketId,commandId,actorId:s.actor,commentId:note.id,priorVersion:c.expectedVersion,newVersion:saved.version,status,sourceReceiptId:c.sourceReceiptId,priorResolvedAt:current.view.resolvedAt,reviewDigest:c.reviewDigest,commandDigest,recordedAt:now.toISOString()});const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:reviewAction,metadata}).returning({id:activityFeed.id});return {state:'ok' as const,body:{receiptId:event.id,...metadata},replay:false};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return reply.code(409).send({code:'TICKET_WORK_CHANGED',error:'Exact reviewed resolution changed or an independent administrator is required. Refresh the ticket before deciding.'});return reply.code(result.replay?200:201).send(result.body);}catch{request.log.error('Independent TechDeck closure review could not be confirmed');return reply.code(503).send({error:'Original review decision could not be confirmed. Recover original request.'});}
 });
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

 const priorityPath=root+'/tickets/:ticketId/priority-review/:commandId';
 app.get(priorityPath,guard,async(request,reply)=>{const s=scope(request),p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params);if(!s||!p.success||!z.object({}).strict().safeParse(request.query).success)return missing(reply);const result=await db.transaction(tx=>priorityOriginal(tx,s,p.data.ticketId,p.data.commandId));return result.found&&result.data?result.data:missing(reply);});
 app.put(priorityPath,{...guard,bodyLimit:7000},async(request,reply)=>{const s=scope(request);if(!s)return missing(reply);const p=z.object({ticketId:id,commandId:id}).strict().safeParse(request.params),b=priorityInput.safeParse(request.body);if(!p.success||!b.success||!z.object({}).strict().safeParse(request.query).success)return invalid(reply);const {ticketId,commandId}=p.data,c=b.data,digest=createHash('sha256').update(JSON.stringify(c)).digest('hex');
  try{const result=await db.transaction(async tx=>{
   if(!(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows.length)return {state:'missing' as const};
   const [t]=await tx.select().from(techdeckTickets).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),isNull(techdeckTickets.deletedAt))).for('update');if(!t)return {state:'missing' as const};
   const prior=await priorityOriginal(tx,s,ticketId,commandId);if(prior.found)return prior.data?.digest===digest?{state:'ok' as const,created:false,data:prior.data}:{state:'changed' as const};
   if(t.assignedToUserId!==s.actor||!['open','in_progress','waiting_on_client'].includes(t.status)||t.version!==c.expectedVersion||t.priority!==c.expectedPriority)return {state:'changed' as const};
   const now=new Date(),[updated]=await tx.update(techdeckTickets).set({priority:c.priority,version:t.version+1,updatedAt:now}).where(and(eq(techdeckTickets.tenantId,s.tenant),eq(techdeckTickets.id,ticketId),eq(techdeckTickets.version,t.version),eq(techdeckTickets.assignedToUserId,s.actor),isNull(techdeckTickets.deletedAt))).returning();if(!updated)throw Error('Priority review not recorded');
   const [comment]=await tx.insert(techdeckTicketComments).values({tenantId:s.tenant,ticketId,authorUserId:s.actor,body:'Observed business impact: '+c.impact+'\nReviewed priority '+c.expectedPriority+' to '+c.priority+'; next internal action: '+c.nextAction}).returning({id:techdeckTicketComments.id});if(!comment)throw Error('Priority evidence not recorded');
   const data=priorityReceipt.parse({ticketId,actorId:s.actor,commandId,commentId:comment.id,version:updated.version,priorPriority:c.expectedPriority,priority:c.priority,digest,recordedAt:now.toISOString()});await tx.insert(activityFeed).values([{tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:'reviewed_priority_change',metadata:data},{tenantId:s.tenant,userId:s.actor,entityType:'techdeck_ticket',entityId:ticketId,action:'updated',metadata:{number:t.number,changedFields:['priority'],priorityReviewCommandId:commandId,commentId:comment.id}}]);return {state:'ok' as const,created:true,data};
  });if(result.state==='missing')return missing(reply);if(result.state==='changed')return reply.code(409).send({code:'PRIORITY_REVIEW_CHANGED',error:'The current ticket assignment, state or priority changed. Review again.'});return reply.code(result.created?201:200).send(result.data);}catch{request.log.error('Exact priority review not confirmed');return reply.code(503).send({error:'Original priority review not confirmed. Recover original reference.'});}
 });

}
