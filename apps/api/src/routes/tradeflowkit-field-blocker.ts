import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,eq,isNull,ne,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,tradeflowkitCustomers,tradeflowkitJobs,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const path='/v1/modules/tradeflowkit/jobs/:id/field-blocker',guards=[requireTenantMember,requireTenantModuleAccess('tradeflowkit'),requireTenantModuleWriteAccess],action='reviewed_field_blocker';
const categories=['site_access','customer_unavailable','unsafe_site','equipment_or_material','other'] as const;
type Category=typeof categories[number];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<2147483647;
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const text=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
type Scope={tenant:string;user:string;job:string};
const ctx=(r:unknown):Scope=>{const a=r as {tenantContext:{tenantId:string};user:{id:string};params:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id,job:a.params.id};};
type Command={requestId:string;jobVersion:number;customerId:string;scheduledStart:string;scheduledEnd:string;category:Category;observation:string;nextAction:string;reviewed:true};
function parse(v:unknown):Command|null{
 const keys=['requestId','jobVersion','customerId','scheduledStart','scheduledEnd','category','observation','nextAction','reviewed'];
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))return null;
 const c=v as Record<string,unknown>;if(!uuid(c.requestId)||!version(c.jobVersion)||!uuid(c.customerId)||!iso(c.scheduledStart)||!iso(c.scheduledEnd)||c.scheduledStart>=c.scheduledEnd||!categories.includes(c.category as Category)||!text(c.observation,10,400)||!text(c.nextAction,5,300)||c.reviewed!==true)return null;
 return {requestId:c.requestId,jobVersion:c.jobVersion,customerId:c.customerId,scheduledStart:c.scheduledStart,scheduledEnd:c.scheduledEnd,category:c.category as Category,observation:c.observation,nextAction:c.nextAction,reviewed:true};
}
const hash=(s:Scope,c:Command)=>createHash('sha256').update(JSON.stringify([s.tenant,s.user,s.job,c])).digest('hex');
type Event=typeof activityFeed.$inferSelect;
function receipt(row:Event,s:Scope){
 const d=row.metadata,c=parse(d?.command);
 if(!c||!uuid(row.id)||row.userId!==s.user||row.tenantId!==s.tenant||row.entityId!==s.job||row.entityType!=='tradeflowkit_job'||row.action!==action||d?.requestId!==c.requestId||d.actorId!==s.user||d.jobId!==s.job||d.priorVersion!==c.jobVersion||d.newVersion!==c.jobVersion+1||d.digest!==hash(s,c)||!iso(d.recordedAt))return null;
 return {receiptId:row.id,requestId:c.requestId,actorId:s.user,jobId:s.job,customerId:c.customerId,priorVersion:c.jobVersion,newVersion:c.jobVersion+1,status:'scheduled',scheduledStart:c.scheduledStart,scheduledEnd:c.scheduledEnd,category:c.category,recordedAt:d.recordedAt,digest:d.digest};
}
export function currentFieldBlocker(row:Event,job:{id:string;customerId:string;assignedToUserId:string|null;version:number;status:string;scheduledStart:Date|null;scheduledEnd:Date|null},tenant:string){
 if(!job.assignedToUserId||job.status!=='scheduled')return null;const r=receipt(row,{tenant,user:job.assignedToUserId,job:job.id});
 return r&&r.newVersion===job.version&&r.customerId===job.customerId&&r.scheduledStart===job.scheduledStart?.toISOString()&&r.scheduledEnd===job.scheduledEnd?.toISOString()?{receiptId:r.receiptId,jobVersion:r.newVersion,category:r.category,recordedAt:r.recordedAt}:null;
}
async function original(tx:Tx,s:Scope,id:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.entityId,s.job),eq(activityFeed.action,action),sql`${activityFeed.metadata}->>'requestId'=${id}`)).limit(2);}
export function registerTradeFlowKitFieldBlocker(app:FastifyInstance){
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=ctx(r),q=r.query as {requestId?:unknown};if(!uuid(s.job)||!q||Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Use exact original field blocker reference.'});const rows=await db.transaction(tx=>original(tx,s,String(q.requestId)));return rows.length===1&&receipt(rows[0],s)||reply.code(404).send({error:'Original blocker not confirmed.'});});
 app.post(path,{preHandler:guards,bodyLimit:4000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=ctx(r),c=parse(r.body);if(!uuid(s.job)||!c)return reply.code(400).send({error:'Review the exact assigned appointment, actual blocker and next internal action.'});
 const conflict={status:409,body:{error:'Original assigned scheduled appointment changed. Refresh before recording a blocker.',code:'FIELD_BLOCKER_CHANGED'}};
 try{const result=await db.transaction(async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${s.tenant}),hashtext(${'tradeflowkit-field-start:'+s.job}))`);
  const prior=await original(tx,s,c.requestId),digest=hash(s,c);if(prior.length){const saved=prior.length===1&&prior[0].metadata?.digest===digest?receipt(prior[0],s):null;return saved?{status:200,body:saved}:conflict;}
  const member=await tx.select({id:users.id}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenant),eq(tenantUsers.userId,s.user),ne(tenantUsers.role,'viewer'),eq(users.platformRole,'user'),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');if(member.length!==1)return conflict;
  const [j]=await tx.select().from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId,s.tenant),eq(tradeflowkitJobs.id,s.job),eq(tradeflowkitJobs.assignedToUserId,s.user),eq(tradeflowkitJobs.status,'scheduled'),isNull(tradeflowkitJobs.deletedAt))).limit(1).for('update');if(!j||j.completedAt||j.version!==c.jobVersion||j.customerId!==c.customerId||j.scheduledStart?.toISOString()!==c.scheduledStart||j.scheduledEnd?.toISOString()!==c.scheduledEnd)return conflict;
  const [customer]=await tx.select({id:tradeflowkitCustomers.id}).from(tradeflowkitCustomers).where(and(eq(tradeflowkitCustomers.tenantId,s.tenant),eq(tradeflowkitCustomers.id,c.customerId),isNull(tradeflowkitCustomers.deletedAt))).limit(1);if(!customer)return conflict;
  const now=new Date(),notes=[j.internalNotes,`Actual appointment blocker (${now.toISOString()}, ${c.category}): ${c.observation}\nNext internal action: ${c.nextAction}`].filter(Boolean).join('\n\n');if(notes.length>10000)return conflict;
  const [saved]=await tx.update(tradeflowkitJobs).set({internalNotes:notes,version:j.version+1,updatedAt:now}).where(and(eq(tradeflowkitJobs.tenantId,s.tenant),eq(tradeflowkitJobs.id,s.job),eq(tradeflowkitJobs.version,j.version),eq(tradeflowkitJobs.status,'scheduled'),eq(tradeflowkitJobs.assignedToUserId,s.user),isNull(tradeflowkitJobs.deletedAt))).returning();if(!saved)throw Error('FIELD_BLOCKER_CHANGED');
  const metadata={requestId:c.requestId,actorId:s.user,jobId:j.id,priorVersion:j.version,newVersion:saved.version,recordedAt:now.toISOString(),digest,command:c};const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,entityType:'tradeflowkit_job',entityId:j.id,action,metadata}).returning();const result=receipt(event,s);if(!result)throw Error('FIELD_BLOCKER_CHANGED');
  return {status:201,body:result};
 });return reply.code(result.status).send(result.body);}catch(e){if(e instanceof Error&&e.message==='FIELD_BLOCKER_CHANGED')return reply.code(conflict.status).send(conflict.body);return reply.code(503).send({error:'Original field blocker not confirmed. Recover exact original before any retry.'});}});
}