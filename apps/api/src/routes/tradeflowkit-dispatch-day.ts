import type {FastifyInstance} from 'fastify';
import {and,asc,desc,eq,inArray,isNull,lt,gt,or,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {activityFeed,tradeflowkitJobs,tradeflowkitCustomers,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../lib/tenant-auth.js';
import {currentFieldBlocker} from './tradeflowkit-field-blocker.js';
const path='/v1/modules/tradeflowkit/dispatch-day',statuses=['quoted','scheduled','in_progress'];
const iso=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function registerTradeFlowKitDispatchDay(app:FastifyInstance){
 app.get(path,{preHandler:[requireTenantMember,requireTenantModuleAccess('tradeflowkit')]},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const q=r.query as Record<string,unknown>,tenant=(r as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
  if(!q||Object.keys(q).length!==2||!iso(q.from)||!iso(q.through)||Date.parse(q.through)-Date.parse(q.from)<20*3600000||Date.parse(q.through)-Date.parse(q.from)>28*3600000)return reply.code(400).send({error:'Choose one local workday interval.'});
  const from=q.from,through=q.through;
  const result=await db.transaction(async tx=>{
   const active=and(eq(tradeflowkitJobs.tenantId,tenant),isNull(tradeflowkitJobs.deletedAt),inArray(tradeflowkitJobs.status,statuses));
   const query=()=>tx.select({id:tradeflowkitJobs.id,customerId:tradeflowkitJobs.customerId,customerName:tradeflowkitCustomers.name,number:tradeflowkitJobs.number,title:tradeflowkitJobs.title,status:tradeflowkitJobs.status,priority:tradeflowkitJobs.priority,version:tradeflowkitJobs.version,assignedToUserId:tradeflowkitJobs.assignedToUserId,assigneeName:users.name,scheduledStart:tradeflowkitJobs.scheduledStart,scheduledEnd:tradeflowkitJobs.scheduledEnd}).from(tradeflowkitJobs).innerJoin(tradeflowkitCustomers,and(eq(tradeflowkitCustomers.tenantId,tenant),eq(tradeflowkitCustomers.id,tradeflowkitJobs.customerId),isNull(tradeflowkitCustomers.deletedAt))).leftJoin(tenantUsers,and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,tradeflowkitJobs.assignedToUserId))).leftJoin(users,and(eq(users.id,tenantUsers.userId),eq(users.status,'active'),isNull(users.deletedAt)));
   // Include carry-in and open-ended appointments; malformed ranges beginning today are also disclosed.
   const scheduled=await query().where(and(active,lt(tradeflowkitJobs.scheduledStart,new Date(through)),or(gt(tradeflowkitJobs.scheduledEnd,new Date(from)),isNull(tradeflowkitJobs.scheduledEnd),sql`${tradeflowkitJobs.scheduledStart} >= ${new Date(from)}`))).orderBy(asc(tradeflowkitJobs.scheduledStart),asc(tradeflowkitJobs.id)).limit(101);
   const unscheduled=await query().where(and(active,isNull(tradeflowkitJobs.scheduledStart))).orderBy(desc(tradeflowkitJobs.updatedAt),asc(tradeflowkitJobs.id)).limit(51);
   const scheduledRows=scheduled.slice(0,100),ids=scheduledRows.filter(j=>j.status==="scheduled").map(j=>j.id);
   const blockers=ids.length?await tx.select({event:activityFeed}).from(activityFeed).innerJoin(tradeflowkitJobs,and(eq(tradeflowkitJobs.tenantId,tenant),eq(tradeflowkitJobs.id,activityFeed.entityId),sql`${activityFeed.metadata}->>'newVersion'=${tradeflowkitJobs.version}::text`)).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,"tradeflowkit_job"),eq(activityFeed.action,"reviewed_field_blocker"),inArray(activityFeed.entityId,ids))).limit(201):[];
   const withBlockers=scheduledRows.map(j=>{const rows=blockers.filter(b=>b.event.entityId===j.id);return {...j,currentFieldBlocker:rows.length===1&&blockers.length<=200?currentFieldBlocker(rows[0].event,j,tenant):null};});
   return {from,through,scheduled:withBlockers,unscheduled:unscheduled.slice(0,50),scheduledTruncated:scheduled.length>100,unscheduledTruncated:unscheduled.length>50};
  },{isolationLevel:'repeatable read',accessMode:'read only'});return result;
 });
}
