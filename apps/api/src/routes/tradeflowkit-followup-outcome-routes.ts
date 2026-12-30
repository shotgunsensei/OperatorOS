import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {activityFeed,tradeflowkitQuotes,tradeflowkitTasks,tradeflowkitJobs} from '../schema.js';
import {db} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const path='/v1/modules/tradeflowkit/tasks/:id/quote-followup-outcome',guards=[requireTenantMember,requireTenantModuleAccess('tradeflowkit'),requireTenantModuleWriteAccess];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const due=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const terminal=['accepted','declined','expired','void'];
const open=['todo','in_progress','blocked'];
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string};params:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id,taskId:a.params.id};};type Scope=ReturnType<typeof actor>;
type Command={requestId:string;digest:string;action:'reschedule'|'complete';dueOn:string|null;observation:string;reviewed:true};
function parse(v:unknown):Command|null{const keys=['requestId','digest','action','dueOn','observation','reviewed'];if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))return null;const c=v as Record<string,unknown>;if(!uuid(c.requestId)||typeof c.digest!=='string'||!/^[a-f0-9]{64}$/.test(c.digest)||!['reschedule','complete'].includes(String(c.action))||(c.action==='reschedule'?!due(c.dueOn):c.dueOn!==null)||typeof c.observation!=='string'||c.observation.trim()!==c.observation||c.observation.length<10||c.observation.length>160||/[\x00-\x1f\x7f]/.test(c.observation)||c.reviewed!==true)return null;return Object.fromEntries(keys.map(k=>[k,c[k]])) as Command;}
async function snapshot(tx:Tx,s:Scope,lock=false){
 const taskQuery=tx.select().from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,s.tenant),eq(tradeflowkitTasks.id,s.taskId),isNull(tradeflowkitTasks.deletedAt))).limit(1);
 const [task]=await(lock?taskQuery.for('update'):taskQuery);if(!task||task.assignedToUserId!==s.user)return null;
 const source=String(task.sourceId??'').match(/^tfk_quote_followup_v1:([a-f0-9-]{36}):([1-9]\d*)$/);if(!source||!uuid(source[1]))return null;
 const events=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'tradeflowkit_quote'),eq(activityFeed.entityId,source[1]),eq(activityFeed.action,'internal_followup_created'),sql`${activityFeed.metadata}->>'taskId'=${task.id}`)).limit(2);
 if(events.length!==1)return null;
 let original:Record<string,unknown>;try{original=JSON.parse(String(events[0].metadata?.command));if(!original||original.jobId!==task.jobId||original.version!==Number(source[2])||events[0].metadata?.digest!==hash([s.tenant,events[0].userId,source[1],original]))return null;}catch{return null;}
 const quoteQuery=tx.select().from(tradeflowkitQuotes).where(and(eq(tradeflowkitQuotes.tenantId,s.tenant),eq(tradeflowkitQuotes.id,source[1]),isNull(tradeflowkitQuotes.deletedAt))).limit(1);
 const [quote]=await(lock?quoteQuery.for('update'):quoteQuery);if(!quote||quote.jobId!==task.jobId||quote.customerId!==original.customerId||quote.version<Number(source[2]))return null;
 const jobQuery=tx.select().from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId,s.tenant),eq(tradeflowkitJobs.id,task.jobId),eq(tradeflowkitJobs.customerId,quote.customerId),isNull(tradeflowkitJobs.deletedAt))).limit(1);
 const [job]=await(lock?jobQuery.for('update'):jobQuery);if(!job)return null;
 const unmet=await tx.execute(sql`SELECT 1 FROM tradeflowkit_task_dependencies d JOIN tradeflowkit_tasks t ON t.tenant_id=d.tenant_id AND t.id=d.depends_on_task_id WHERE d.tenant_id=${s.tenant} AND d.task_id=${task.id} AND t.deleted_at IS NULL AND t.status<>'completed' LIMIT 1`);
 const basis={taskId:task.id,taskVersion:task.version,taskStatus:task.status,taskDueOn:task.dueAt?.toISOString().slice(0,10)??null,quoteId:quote.id,quoteNumber:quote.number,quoteVersion:quote.version,quoteStatus:quote.status,totalCents:quote.totalCents,jobId:job.id,jobVersion:job.version,jobStatus:job.status,customerId:quote.customerId,dependenciesReady:!unmet.rows.length};
 return {...basis,digest:hash([s.tenant,s.user,basis]),canReschedule:open.includes(task.status)&&quote.status==='sent'&&['lead','quoted','scheduled','in_progress'].includes(job.status),canComplete:open.includes(task.status)&&terminal.includes(quote.status)&&basis.dependenciesReady};
}
async function originalReceipt(tx:Tx,s:Scope,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityId,s.taskId),eq(activityFeed.entityType,'tradeflowkit_task'),eq(activityFeed.action,'quote_followup_reviewed'),sql`${activityFeed.metadata}->>'requestId'=${requestId}`)).limit(2);}
function receipt(row:typeof activityFeed.$inferSelect,s:Scope){return row.userId===s.user&&row.tenantId===s.tenant&&row.entityId===s.taskId&&row.metadata?.taskId===s.taskId?{receiptId:row.id,...row.metadata}:null;}
export function registerTradeFlowKitFollowupOutcomeRoutes(app:FastifyInstance){
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=actor(r),q=r.query as {requestId?:unknown};if(!uuid(s.taskId))return reply.code(404).send({error:'Exact internal quote follow-up not found.'});
 if(q?.requestId!==undefined){if(Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use original outcome reference.'});const ref=q.requestId,rows=await db.transaction(tx=>originalReceipt(tx,s,ref)),saved=rows.length===1?receipt(rows[0],s):null;return saved??reply.code(404).send({error:'Original outcome not confirmed.'});}
 const basis=await db.transaction(tx=>snapshot(tx,s),{isolationLevel:'repeatable read',accessMode:'read only'});return basis??reply.code(404).send({error:'No assigned native quote follow-up available.'});});
 app.post(path,{preHandler:guards,bodyLimit:1500},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=actor(r),c=parse(r.body);if(!uuid(s.taskId)||!c)return reply.code(400).send({error:'Review the exact task and current quote before recording outcome.'});
 try{const result=await db.transaction(async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${s.tenant}),hashtext(${'tradeflowkit-quote-followup-outcome:'+s.taskId}))`);
  const prior=await originalReceipt(tx,s,c.requestId);if(prior.length){const saved=prior.length===1&&prior[0].metadata?.commandDigest===hash([s.tenant,s.user,s.taskId,c])?receipt(prior[0],s):null;return saved?{status:200,body:saved}:{status:409,body:{error:'Original outcome reference already used.'}};}
  const b=await snapshot(tx,s,true);if(!b)return {status:404,body:{error:'No assigned native quote follow-up available.'}};
  const today=new Date().toISOString().slice(0,10),latest=new Date(Date.parse(today)+365*86400000).toISOString().slice(0,10);
  if(b.digest!==c.digest||(c.action==='complete'?!b.canComplete:!b.canReschedule||!c.dueOn||c.dueOn<today||c.dueOn>latest||c.dueOn===b.taskDueOn))return {status:409,body:{error:'Task, quote, dependency or due-date review changed. Refresh original records.',code:'FOLLOWUP_REVIEW_CHANGED'}};
  const now=new Date(),status=c.action==='complete'?'completed':b.taskStatus;
  const [updated]=await tx.update(tradeflowkitTasks).set({status,version:b.taskVersion+1,updatedAt:now,...(c.action==='complete'?{completedAt:now}:{dueAt:new Date(c.dueOn!+'T00:00:00.000Z')})}).where(and(eq(tradeflowkitTasks.id,s.taskId),eq(tradeflowkitTasks.tenantId,s.tenant),eq(tradeflowkitTasks.version,b.taskVersion),eq(tradeflowkitTasks.assignedToUserId,s.user),isNull(tradeflowkitTasks.deletedAt))).returning();if(!updated)return {status:409,body:{error:'Original task changed.',code:'FOLLOWUP_REVIEW_CHANGED'}};
  const metadata={taskId:s.taskId,requestId:c.requestId,commandDigest:hash([s.tenant,s.user,s.taskId,c]),quoteId:b.quoteId,quoteVersion:b.quoteVersion,quoteStatus:b.quoteStatus,priorVersion:b.taskVersion,newVersion:updated.version,status,dueOn:updated.dueAt?.toISOString().slice(0,10)??null,action:c.action,observation:c.observation};
  const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,entityType:'tradeflowkit_task',entityId:s.taskId,action:'quote_followup_reviewed',metadata}).returning();return {status:201,body:{receiptId:event.id,...metadata}};
 });return reply.code(result.status).send(result.body);}catch{r.log.error('Quote follow-up outcome could not be confirmed');return reply.code(503).send({error:'Original outcome could not be confirmed. Recover original before another change.'});}});
}
