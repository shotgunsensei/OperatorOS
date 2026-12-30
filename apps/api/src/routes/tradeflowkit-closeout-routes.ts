import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,tradeflowkitCustomers,tradeflowkitJobs,tradeflowkitTasks} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const path='/v1/modules/tradeflowkit/jobs/:id/closeout',guards=[requireTenantMember,requireTenantModuleAccess('tradeflowkit'),requireTenantModuleWriteAccess];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const ctx=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string};params:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id,jobId:c.params.id};};
type Context=ReturnType<typeof ctx>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function snapshot(tx:Tx,c:Context,lock=false){
 const query=tx.select().from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId,c.tenant),eq(tradeflowkitJobs.id,c.jobId),isNull(tradeflowkitJobs.deletedAt))).limit(1);
 const [job]=await(lock?query.for('update'):query);if(!job)return null;
 const taskQuery=tx.select({id:tradeflowkitTasks.id,version:tradeflowkitTasks.version,title:tradeflowkitTasks.title,status:tradeflowkitTasks.status}).from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,c.tenant),eq(tradeflowkitTasks.jobId,c.jobId),isNull(tradeflowkitTasks.deletedAt))).orderBy(asc(tradeflowkitTasks.id)).limit(101);
 const tasks=await(lock?taskQuery.for('update'):taskQuery);
 const basis={jobId:job.id,customerId:job.customerId,version:job.version,title:job.title,status:job.status,tasks:tasks.slice(0,100),complete:tasks.length<=100};
 return {...basis,digest:hash(basis),canClose:basis.complete&&job.status==='in_progress'&&tasks.every(t=>['completed','canceled'].includes(t.status))};
}
async function receipt(tx:Tx,c:Context,commandId:string){
 const rows=await tx.select({id:activityFeed.id,user:activityFeed.userId,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,c.tenant),eq(activityFeed.entityId,c.jobId),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.action,'reviewed_closeout'),sql`${activityFeed.metadata}->>'commandId'=${commandId}`)).limit(2);
 if(rows.length!==1)return null;return rows[0];
}
export function registerTradeFlowKitCloseoutRoutes(app:FastifyInstance){
 // A field worksheet is a single current, bounded native snapshot. It
 // contains no internal notes, prices, contact details, or public links.
 app.get('/v1/modules/tradeflowkit/jobs/:id/field-worksheet',{preHandler:guards},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const c=ctx(r),q=r.query as Record<string,unknown>;
  if(!uuid(c.jobId)||!q||Object.keys(q).length!==1||typeof q.version!=='string'||!/^[1-9]\d{0,9}$/.test(q.version)||Number(q.version)>2147483647)return reply.code(400).send({error:'Choose one exact current job revision.'});
  const version=Number(q.version);
  const result=await db.transaction(async tx=>{
   const [job]=await tx.select({id:tradeflowkitJobs.id,customerId:tradeflowkitJobs.customerId,customerName:tradeflowkitCustomers.name,number:tradeflowkitJobs.number,title:tradeflowkitJobs.title,description:tradeflowkitJobs.description,status:tradeflowkitJobs.status,priority:tradeflowkitJobs.priority,version:tradeflowkitJobs.version,scheduledStart:tradeflowkitJobs.scheduledStart,scheduledEnd:tradeflowkitJobs.scheduledEnd}).from(tradeflowkitJobs).innerJoin(tradeflowkitCustomers,and(eq(tradeflowkitCustomers.tenantId,c.tenant),eq(tradeflowkitCustomers.id,tradeflowkitJobs.customerId),isNull(tradeflowkitCustomers.deletedAt))).where(and(eq(tradeflowkitJobs.tenantId,c.tenant),eq(tradeflowkitJobs.id,c.jobId),isNull(tradeflowkitJobs.deletedAt))).limit(1);
   if(!job)return {status:404,body:{error:'Current job and customer not found.'}};
   if(job.version!==version||!['quoted','scheduled','in_progress'].includes(job.status))return {status:409,body:{error:'The open field job changed. Refresh before downloading a worksheet.'}};
   const tasks=await tx.select({id:tradeflowkitTasks.id,version:tradeflowkitTasks.version,title:tradeflowkitTasks.title,status:tradeflowkitTasks.status,description:tradeflowkitTasks.description,dueAt:tradeflowkitTasks.dueAt}).from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,c.tenant),eq(tradeflowkitTasks.jobId,c.jobId),isNull(tradeflowkitTasks.deletedAt),sql`coalesce(left(${tradeflowkitTasks.sourceId},length('tfk_quote_followup_v1:'))<>'tfk_quote_followup_v1:',true)`)).orderBy(asc(tradeflowkitTasks.sortOrder),asc(tradeflowkitTasks.id)).limit(101);
   if(tasks.length>100)return {status:409,body:{error:'This job exceeds the complete worksheet limit. Use the current native task board instead.'}};
   const capturedAt=new Date().toISOString();
   return {status:200,body:{...job,scheduledStart:job.scheduledStart?.toISOString()??null,scheduledEnd:job.scheduledEnd?.toISOString()??null,tasks:tasks.map(t=>({...t,dueAt:t.dueAt?.toISOString()??null})),capturedAt}};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return reply.code(result.status).send(result.body);
 });
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const c=ctx(r);if(!uuid(c.jobId))return reply.code(404).send({error:'Job not found.'});const commandId=(r.query as {commandId?:unknown})?.commandId;
 if(commandId!==undefined){if(!uuid(commandId))return reply.code(400).send({error:'Invalid original closeout identifier.'});const row=await db.transaction(tx=>receipt(tx,c,commandId));if(!row||row.user!==c.user)return reply.code(404).send({error:'Original closeout was not confirmed.'});return {receiptId:row.id,...row.metadata};}
 const data=await db.transaction(tx=>snapshot(tx,c),{isolationLevel:'repeatable read',accessMode:'read only'});return data??reply.code(404).send({error:'Job not found.'});});
 app.post(path,{preHandler:guards,bodyLimit:3000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const c=ctx(r),p=r.body as {commandId?:unknown;digest?:unknown;reviewed?:unknown;workSummary?:unknown};
 if(!uuid(c.jobId)||!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['commandId','digest','reviewed','workSummary'].includes(k))||!uuid(p.commandId)||typeof p.digest!=='string'||!/^[a-f0-9]{64}$/.test(p.digest)||p.reviewed!==true||(p.workSummary!==undefined&&(typeof p.workSummary!=='string'||p.workSummary.trim()!==p.workSummary||p.workSummary.length<10||p.workSummary.length>400||/[\x00-\x1f\x7f]/.test(p.workSummary))))return reply.code(400).send({error:'Review actual completed field work and the exact current checklist.'});
 const commandId=p.commandId,digest=p.digest,workSummary=typeof p.workSummary==='string'?p.workSummary:undefined,workSummaryDigest=workSummary?createHash('sha256').update(workSummary).digest('hex'):undefined;
 try{const result=await db.transaction(async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${c.tenant}),hashtext(${'tradeflowkit-closeout:'+c.jobId}))`);
  const existing=await receipt(tx,c,commandId);if(existing)return existing.user===c.user&&existing.metadata?.digest===digest&&existing.metadata?.workSummaryDigest===workSummaryDigest?{status:200,body:{receiptId:existing.id,...existing.metadata}}:{status:409,body:{error:'Original closeout reference is already used.'}};
  // Job row lock serializes native task FK insertion while existing task rows are held for review.
  const current=await snapshot(tx,c,true);
  if(!current)return {status:404,body:{error:'Job not found.'}};
  if(current.digest!==digest||!current.canClose)return {status:409,body:{error:'Job or checklist changed, is incomplete, or is no longer in progress. Refresh the exact work review.',code:'CLOSEOUT_REVIEW_CHANGED'}};
  const completedAt=new Date();
  // Preserve existing native notes; factual field handoff is not a financial or acceptance claim.
  let internalNotes:string|undefined;
  if(workSummary){const [originalJob]=await tx.select({notes:tradeflowkitJobs.internalNotes}).from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId,c.tenant),eq(tradeflowkitJobs.id,c.jobId),eq(tradeflowkitJobs.version,current.version))).limit(1);
   if(!originalJob)return {status:409,body:{error:'Job changed; refresh exact work review.',code:'CLOSEOUT_REVIEW_CHANGED'}};
   internalNotes=[originalJob.notes,`Field work handoff (${completedAt.toISOString()}): ${workSummary}`].filter(Boolean).join('\n\n');
   if(internalNotes.length>10000)return {status:409,body:{error:'Existing job notes leave insufficient space for the field handoff. Use the ordinary job notes editor to preserve and organize them before retrying.',code:'CLOSEOUT_REVIEW_CHANGED'}};
  }
  const [saved]=await tx.update(tradeflowkitJobs).set({status:'done',completedAt,...(internalNotes!==undefined?{internalNotes}:{}),version:current.version+1,updatedAt:completedAt}).where(and(eq(tradeflowkitJobs.tenantId,c.tenant),eq(tradeflowkitJobs.id,c.jobId),eq(tradeflowkitJobs.version,current.version),eq(tradeflowkitJobs.status,'in_progress'),isNull(tradeflowkitJobs.deletedAt))).returning();
  if(!saved)return {status:409,body:{error:'Job changed; reload exact work review.',code:'CLOSEOUT_REVIEW_CHANGED'}};
  const metadata={jobId:c.jobId,customerId:current.customerId,priorVersion:current.version,newVersion:saved.version,commandId,digest,completedAt:completedAt.toISOString(),status:'done',...(workSummaryDigest?{workSummaryDigest}:{}),taskBasis:current.tasks.map(t=>({id:t.id,version:t.version,status:t.status}))};
  const [event]=await tx.insert(activityFeed).values({tenantId:c.tenant,userId:c.user,action:'reviewed_closeout',entityType:'tradeflowkit_job',entityId:c.jobId,metadata}).returning({id:activityFeed.id});
  return {status:200,body:{receiptId:event.id,...metadata}};
 });return reply.code(result.status).send(result.body);}catch{r.log.error('TradeFlowKit reviewed closeout could not be confirmed');return reply.code(503).send({error:'Closeout could not be confirmed. Recover the original reference before another write.'});}
 });
}
