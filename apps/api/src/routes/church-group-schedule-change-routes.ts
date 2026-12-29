import type {FastifyInstance,FastifyReply} from 'fastify';
import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,inArray,isNull,ne,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-group-schedule-changes';
const kind='church_group_schedule_change',receiptKind='church_group_schedule_change_receipt';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const clock=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const source=z.object({groupId:id,groupVersion:version,meetingId:id,meetingVersion:version}).strict();
const cancellationReason=z.enum(['leader-unavailable','venue-unavailable','schedule-withdrawn']);
const proposal=source.extend({requestId:id,date:day,time:clock,cancelReason:cancellationReason.optional(),confirmed:z.literal(true)}).strict();
const decision=z.object({changeId:id,changeVersion:version,requestId:id,action:z.enum(['approve','reject','withdraw']),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No exact assigned group schedule is available.');
const stale=()=>new Refusal(409,'The group, meeting or schedule proposal changed. Load its current record.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
const field=(key:string)=>sql<string>`${items.data}->>${key}`;
async function membership(tx:Tx,actor:Actor,userId=actor.userId){
 const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
  .where(and(eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,userId),eq(users.status,'active'),isNull(users.deletedAt),
    inArray(tenantUsers.role,['owner','admin','member']))).limit(2).for('share');
 if(rows.length!==1)throw missing();return rows[0].id;
}
async function find(tx:Tx,actor:Actor,type:string,key:string){
 const [row]=await tx.select().from(items).where(and(...churchScope(actor.tenantId,type),eq(items.id,key))).limit(1);
 return row;
}
function safelyFuture(date:unknown,time:unknown){
 // Use the earliest possible UTC occurrence, as the existing member intent does.
 // The recorded group clock has no known time zone.
 return day.safeParse(date).success&&clock.safeParse(time).success&&Date.parse(String(date)+'T'+String(time)+':00Z')-14*3600000>Date.now();
}
async function exact(tx:Tx,actor:Actor,groupId:string,meetingId:string){
 const group=await find(tx,actor,'church_small_group',groupId),meeting=await find(tx,actor,'church_group_meeting',meetingId);
 if(!group||!meeting||group.status!=='active'||meeting.data.groupId!==group.id)throw missing();
 return {group,meeting};
}
async function canChange(tx:Tx,actor:Actor,m:Row){
 if(m.status!=='planned'||!safelyFuture(m.data.date,m.data.time))return false;
 const rows=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,'church_group_attendance'),eq(field('meetingId'),m.id))).limit(1);
 return rows.length===0;
}
async function verifyDate(tx:Tx,actor:Actor,meeting:Row,date:string,time:string){
 if(!await canChange(tx,actor,meeting)||!safelyFuture(date,time))
   throw new Refusal(409,'Only future planned meetings without attendance can change here; both recorded starts must be in the future even at the earliest possible UTC occurrence.');
 if(meeting.data.date===date&&meeting.data.time===time)throw new Refusal(409,'Choose a changed recorded date or start time.');
 const rows=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,'church_group_meeting'),ne(items.id,meeting.id),ne(items.status,'cancelled'),
   eq(field('groupId'),String(meeting.data.groupId)),eq(field('date'),date),eq(field('time'),time))).limit(1);
 if(rows.length)throw new Refusal(409,'This group already has a meeting at that exact recorded date and time.');
}
function summary(row:Row){
 return {id:row.id,version:row.version,status:row.status,groupId:row.data.groupId,groupVersion:row.data.groupVersion,
  meetingId:row.data.meetingId,meetingVersion:row.data.meetingVersion,oldDate:row.data.oldDate,oldTime:row.data.oldTime,
  date:row.data.date,time:row.data.time,requestId:row.data.requestId,...(row.data.cancelReason?{cancelReason:row.data.cancelReason}:{})};
}
function receipt(row:Row){
 return {id:row.id,changeId:row.data.changeId,fromVersion:row.data.changeVersion,resultVersion:row.data.resultVersion,
  meetingId:row.data.meetingId,originalMeetingVersion:row.data.originalMeetingVersion,resultMeetingVersion:row.data.resultMeetingVersion,
  oldDate:row.data.oldDate,oldTime:row.data.oldTime,date:row.data.date,time:row.data.time,action:row.data.action,requestId:row.data.requestId,
  recordedAt:row.createdAt.toISOString(),...(row.data.cancelReason?{cancelReason:row.data.cancelReason,resultMeetingStatus:row.data.resultMeetingStatus}:{})};
}
export function registerChurchGroupScheduleChangeRoutes(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean){
 const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember],bodyLimit:4096};
 const managerOpts={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
 async function auth(request:unknown,manager=false){
  const r=request as {tenantContext?:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string;status?:string};user:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  if(!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!r.authTokenFingerprint||
    !['owner','admin','member'].includes(r.tenantContext.membershipRole??'')||(manager&&!hasManagerAccess(request))||
    (r.authSession?.sessionType==='module'&&r.authSession.moduleId!==slug)||!await tenantHasModuleEntitlement(r.tenantContext.tenantId,slug))throw missing();
  return {tenantId:r.tenantContext.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,error:unknown){
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact group meeting dates and action.'});
  return reply.code(503).send({error:'The exact schedule change could not be verified.'});
 }
 app.get(base+'/leader/:groupId/:meetingId',opts,async(request,reply)=>{
  try{
   const actor=await auth(request),input=z.object({groupId:id,meetingId:id}).strict().parse(request.params);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const membershipId=await membership(tx,actor),{group,meeting}=await exact(tx,actor,input.groupId,input.meetingId);
    if(group.data.leaderUserId!==actor.userId)throw missing();
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.createdByUserId,actor.userId),
      eq(field('leaderMembershipId'),membershipId),eq(field('groupId'),group.id),eq(field('meetingId'),meeting.id)))
      .orderBy(desc(items.createdAt),desc(items.id)).limit(51);
    if(rows.length>50)throw new Refusal(409,'Meeting change history exceeds this review limit.');
    return {basis:{groupId:group.id,groupVersion:group.version,meetingId:meeting.id,meetingVersion:meeting.version},
      date:meeting.data.date,time:meeting.data.time,canRequest:await canChange(tx,actor,meeting),requests:rows.map(summary)};
   });
  }catch(e){return fail(reply,e);}
 });
 async function saveProposal(tx:Tx,actor:Actor,memberId:string,input:z.infer<typeof proposal>,batch?:{id:string;digest:string}){
    const {group,meeting}=await exact(tx,actor,input.groupId,input.meetingId);
    if(group.data.leaderUserId!==actor.userId)throw missing();
    const known=await tx.select().from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.createdByUserId,actor.userId),
      eq(field('requestId'),input.requestId))).limit(2);
    if(known.length){
      if(known.length!==1||known[0].data.leaderMembershipId!==memberId||Object.entries(input).some(([key,value])=>known[0].data[key]!==value))throw stale();
      if(batch && (known[0].data.batchId!==batch.id||known[0].data.batchDigest!==batch.digest))throw stale();
      return summary(known[0]);
    }
    if(group.version!==input.groupVersion||meeting.version!==input.meetingVersion)throw stale();
    if(input.cancelReason){
      if(!await canChange(tx,actor,meeting)||input.date!==meeting.data.date||input.time!==meeting.data.time)throw stale();
    }else await verifyDate(tx,actor,meeting,input.date,input.time);
    const pending=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.status,'pending'),
      eq(field('meetingId'),meeting.id),eq(field('meetingVersion'),String(meeting.version)))).limit(1);
    if(pending.length)throw new Refusal(409,'This exact meeting already has a proposed change.');
    const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
      itemType:'industry_v1:'+kind,title:'Private group schedule proposal',status:'pending',
      data:{...input,leaderMembershipId:memberId,oldDate:meeting.data.date,oldTime:meeting.data.time,...(batch?{batchId:batch.id,batchDigest:batch.digest}:{})}}).returning();
    return summary(row);
 }
 app.post(base+'/leader/request',opts,async(request,reply)=>{
  try{
   const actor=await auth(request),input=proposal.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor);
    return {change:await saveProposal(tx,actor,memberId,input)};
   });
  }catch(e){return fail(reply,e);}
 });
 const batchCancellation=z.object({groupId:id,groupVersion:version,batchId:id,entries:z.array(z.object({
   meetingId:id,meetingVersion:version,date:day,time:clock,requestId:id,cancelReason:cancellationReason,confirmed:z.literal(true)
 }).strict()).min(2).max(12)}).strict().refine(v=>new Set(v.entries.map(x=>x.meetingId)).size===v.entries.length&&new Set(v.entries.map(x=>x.requestId)).size===v.entries.length);
 app.get(base+'/leader/cancellation-candidates/:groupId',opts,async(request,reply)=>{
  try{
   const actor=await auth(request),{groupId}=z.object({groupId:id}).strict().parse(request.params);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await membership(tx,actor);
    const group=await find(tx,actor,'church_small_group',groupId);
    if(!group||group.status!=='active'||group.data.leaderUserId!==actor.userId)throw missing();
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,'church_group_meeting'),
      eq(field('groupId'),group.id),eq(items.status,'planned'),sql`${field('date')} >= ${new Date().toISOString().slice(0,10)}`))
      .orderBy(field('date'),field('time'),items.id).limit(101);
    if(rows.length>100)throw new Refusal(409,'Too many planned meetings for cancellation review.');
    const candidates=[];
    for(const meeting of rows){
      if(!await canChange(tx,actor,meeting))continue;
      const pending=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.status,'pending'),
        eq(field('meetingId'),meeting.id),eq(field('meetingVersion'),String(meeting.version)))).limit(1);
      if(!pending.length)candidates.push({meetingId:meeting.id,meetingVersion:meeting.version,title:meeting.title,date:meeting.data.date,time:meeting.data.time});
    }
    return {groupId:group.id,groupVersion:group.version,candidates};
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/leader/cancellation-batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try{
   const actor=await auth(request),input=batchCancellation.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor);
    const group=await find(tx,actor,'church_small_group',input.groupId);
    if(!group||group.status!=='active'||group.data.leaderUserId!==actor.userId)throw missing();
    const entries=[...input.entries].sort((a,b)=>a.meetingId.localeCompare(b.meetingId));
    const digest=createHash('sha256').update(JSON.stringify({groupId:input.groupId,groupVersion:input.groupVersion,entries})).digest('hex');
    const batch={id:input.batchId,digest};
    const known=await tx.select().from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.createdByUserId,actor.userId),eq(field('batchId'),input.batchId))).limit(13);
    if(known.length&&(known.length!==entries.length||known.some(r=>r.data.batchDigest!==digest||r.data.leaderMembershipId!==memberId)))throw stale();
    if(!known.length&&group.version!==input.groupVersion)throw stale();
    const changes=[];
    for(const entry of entries)changes.push(await saveProposal(tx,actor,memberId,{groupId:input.groupId,groupVersion:input.groupVersion,...entry},batch));
    return {groupId:input.groupId,groupVersion:input.groupVersion,batchId:input.batchId,changes};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/manager',managerOpts,async(request,reply)=>{
  try{
   const actor=await auth(request,true);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await membership(tx,actor);
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,kind),eq(items.status,'pending'))).orderBy(desc(items.createdAt)).limit(101);
    if(rows.length>100)throw new Refusal(409,'Too many unresolved schedule proposals for this desk.');
    const changes=[];
    for(const row of rows){
     const group=await find(tx,actor,'church_small_group',String(row.data.groupId)),meeting=await find(tx,actor,'church_group_meeting',String(row.data.meetingId));
     if(!group||!meeting||meeting.data.groupId!==group.id)continue;
     changes.push({...summary(row),group:group.title,meeting:meeting.title,canApprove:row.createdByUserId!==actor.userId&&
       group.status==='active'&&group.version===row.data.groupVersion&&group.data.leaderUserId===row.createdByUserId&&meeting.version===row.data.meetingVersion&&await canChange(tx,actor,meeting)});
    }
    return {changes};
   });
  }catch(e){return fail(reply,e);}
 });
 async function saveDecision(tx:Tx,actor:Actor,actorMembership:string,input:z.infer<typeof decision>,manager:boolean,batch?:{id:string;digest:string}){
  const row=await find(tx,actor,kind,input.changeId);
     if(!row)throw missing();
     if(batch&&!cancellationReason.safeParse(row.data.cancelReason).success)throw stale();
     if(!manager){
      const {group}=await exact(tx,actor,String(row.data.groupId),String(row.data.meetingId));
      if(group.data.leaderUserId!==actor.userId||row.createdByUserId!==actor.userId||row.data.leaderMembershipId!==actorMembership)throw missing();
     }else if(row.createdByUserId===actor.userId)throw missing();
     const known=await tx.select().from(items).where(and(...churchScope(actor.tenantId,receiptKind),eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(2);
     if(known.length){
      if(known.length!==1||Object.entries(input).some(([key,value])=>known[0].data[key]!==value)||known[0].data.actorMembershipId!==actorMembership||(batch&&(known[0].data.approvalBatchId!==batch.id||known[0].data.approvalBatchDigest!==batch.digest)))throw stale();
      return {receipt:receipt(known[0])};
     }
     if(row.status!=='pending'||row.version!==input.changeVersion)throw stale();
     let resultMeetingVersion=null,resultMeetingStatus:string|null=null;
     if(input.action==='approve'){
      const {group,meeting}=await exact(tx,actor,String(row.data.groupId),String(row.data.meetingId));
      if(group.version!==row.data.groupVersion||group.data.leaderUserId!==row.createdByUserId||meeting.version!==row.data.meetingVersion||
        meeting.data.date!==row.data.oldDate||meeting.data.time!==row.data.oldTime||!row.createdByUserId||
        await membership(tx,actor,row.createdByUserId)!==row.data.leaderMembershipId)throw stale();
      const cancelling=cancellationReason.safeParse(row.data.cancelReason);
      if(row.data.cancelReason&&!cancelling.success)throw stale();
      if(cancelling.success){if(!await canChange(tx,actor,meeting)||row.data.date!==meeting.data.date||row.data.time!==meeting.data.time)throw stale();}
      else await verifyDate(tx,actor,meeting,String(row.data.date),String(row.data.time));
      const data=churchContract.church_group_meeting.parse({...meeting.data,date:row.data.date,time:row.data.time});
      const [saved]=await tx.update(items).set({data,...(cancelling.success?{status:'cancelled'}:{}),version:meeting.version+1,updatedAt:new Date()}).where(and(...churchScope(actor.tenantId,'church_group_meeting'),
        eq(items.id,meeting.id),eq(items.version,meeting.version),eq(items.status,'planned'))).returning({version:items.version});
      if(!saved)throw stale();resultMeetingVersion=saved.version;resultMeetingStatus=cancelling.success?'cancelled':'planned';
     }
     const status=input.action==='approve'?'approved':input.action==='reject'?'rejected':'withdrawn';
     const [next]=await tx.update(items).set({status,version:row.version+1,updatedAt:new Date()}).where(and(...churchScope(actor.tenantId,kind),
       eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'pending'))).returning({version:items.version});
     if(!next)throw stale();
     const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,itemType:'industry_v1:'+receiptKind,
       title:'Private group schedule decision',status:'recorded',data:{...input,actorMembershipId:actorMembership,...(batch?{approvalBatchId:batch.id,approvalBatchDigest:batch.digest}:{}),resultVersion:next.version,meetingId:row.data.meetingId,
       originalMeetingVersion:row.data.meetingVersion,resultMeetingVersion,oldDate:row.data.oldDate,oldTime:row.data.oldTime,date:row.data.date,time:row.data.time,...(row.data.cancelReason?{cancelReason:row.data.cancelReason,resultMeetingStatus}:{})}}).returning();
     return {receipt:receipt(saved)};
 }
 for(const manager of [false,true]){
  const path=base+(manager?'/manager/decision':'/leader/decision');
  app.post(path,manager?managerOpts:opts,async(request,reply)=>{
   try{
    const actor=await auth(request,manager),input=decision.parse(request.body);
    if(manager&&input.action==='withdraw'||!manager&&input.action!=='withdraw')throw missing();
    return await db.transaction(async tx=>{
     await lock(tx,actor.tenantId);const actorMembership=await membership(tx,actor);
     return await saveDecision(tx,actor,actorMembership,input,manager);
    });
   }catch(e){return fail(reply,e);}
  });
 }
 // The approving coordinator must independently review each exact cancellation.
 // All native decisions occur under the existing group lock, or none do.
 const approvalBatch=z.object({batchId:id,entries:z.array(decision.extend({action:z.literal('approve')})).min(2).max(12)}).strict()
  .refine(v=>new Set(v.entries.map(x=>x.changeId)).size===v.entries.length&&new Set(v.entries.map(x=>x.requestId)).size===v.entries.length);
 app.post(base+'/manager/approval-batch',{...managerOpts,bodyLimit:16384},async(request,reply)=>{
  try{const actor=await auth(request,true),input=approvalBatch.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const actorMembership=await membership(tx,actor);
    const entries=[...input.entries].sort((a,b)=>a.changeId.localeCompare(b.changeId));
    const digest=createHash('sha256').update(JSON.stringify(entries)).digest('hex'),batch={id:input.batchId,digest};
    const known=await tx.select().from(items).where(and(...churchScope(actor.tenantId,receiptKind),eq(items.createdByUserId,actor.userId),eq(field('approvalBatchId'),input.batchId))).limit(13);
    if(known.length&&(known.length!==entries.length||known.some(r=>r.data.approvalBatchDigest!==digest||r.data.actorMembershipId!==actorMembership)))throw stale();
    const receipts:ReturnType<typeof receipt>[]=[];
    for(const entry of entries)receipts.push((await saveDecision(tx,actor,actorMembership,entry,true,batch)).receipt);
    return {batchId:input.batchId,receipts};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/manager/receipt/:requestId',managerOpts,async(request,reply)=>{
  try{
   const actor=await auth(request,true),{requestId}=z.object({requestId:id}).strict().parse(request.params);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor);
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,receiptKind),eq(items.createdByUserId,actor.userId),
      eq(field('requestId'),requestId),eq(field('actorMembershipId'),memberId))).limit(2);
    if(rows.length!==1)throw missing();return {receipt:receipt(rows[0])};
   });
  }catch(e){return fail(reply,e);}
 });
 // Assigned leaders may propose a new dated adult meeting; the existing manager
 // gate, not the leader, creates the native planned record.
 const creationKind='church_group_meeting_proposal';
 const creation=z.object({groupId:id,groupVersion:version,requestId:id,date:day,time:clock,confirmed:z.literal(true)}).strict();
 const choice=z.object({proposalId:id,proposalVersion:version,requestId:id,action:z.enum(['approve','reject','withdraw']),confirmed:z.literal(true)}).strict();
 const creationView=(row:Row)=>({id:row.id,version:row.version,status:row.status,groupId:row.data.groupId,
   groupVersion:row.data.groupVersion,date:row.data.date,time:row.data.time,requestId:row.data.requestId,
   meetingId:row.data.meetingId??null,decisionRequestId:row.data.decisionRequestId??null,action:row.data.action??null});
 async function currentGroup(tx:Tx,actor:Actor,groupId:string){
   const group=await find(tx,actor,'church_small_group',groupId);
   if(!group||group.status!=='active')throw missing();return group;
 }
 async function newDate(tx:Tx,actor:Actor,groupId:string,date:string,time:string){
   if(!safelyFuture(date,time))throw new Refusal(409,'Choose a future recorded local date and time, even at the earliest possible UTC occurrence.');
   const rows=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,'church_group_meeting'),ne(items.status,'cancelled'),
     eq(field('groupId'),groupId),eq(field('date'),date),eq(field('time'),time))).limit(1);
   if(rows.length)throw new Refusal(409,'This group already has a meeting at that exact recorded date and time.');
 }
 app.get(base+'/new-meeting/leader/:groupId',opts,async(request,reply)=>{
  try {
   const actor=await auth(request),{groupId}=z.object({groupId:id}).strict().parse(request.params);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor),group=await currentGroup(tx,actor,groupId);
    if(group.data.leaderUserId!==actor.userId)throw missing();
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,creationKind),
      eq(items.createdByUserId,actor.userId),eq(field('leaderMembershipId'),memberId),eq(field('groupId'),group.id)))
      .orderBy(desc(items.createdAt),desc(items.id)).limit(101);
    if(rows.length>100)throw new Refusal(409,'Meeting proposal history exceeds this review limit.');
    return {groupId:group.id,groupVersion:group.version,proposals:rows.map(creationView)};
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/new-meeting/leader/request',opts,async(request,reply)=>{
  try {
   const actor=await auth(request),input=creation.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor),group=await currentGroup(tx,actor,input.groupId);
    if(group.data.leaderUserId!==actor.userId)throw missing();
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,creationKind),
      eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(2);
    if(rows.length){
      if(rows.length!==1||rows[0].data.leaderMembershipId!==memberId||Object.entries(input).some(([key,v])=>rows[0].data[key]!==v))throw stale();
      return {proposal:creationView(rows[0])};
    }
    if(group.version!==input.groupVersion)throw stale();
    await newDate(tx,actor,group.id,input.date,input.time);
    const pending=await tx.select({id:items.id,data:items.data}).from(items).where(and(...churchScope(actor.tenantId,creationKind),
       eq(items.status,'pending'),eq(field('groupId'),group.id))).limit(51);
    if(pending.length>=50||pending.some(row=>row.data.date===input.date&&row.data.time===input.time))throw new Refusal(409,'A matching date is pending or this group reached its open proposal limit.');
    const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
      itemType:'industry_v1:'+creationKind,title:'Private new group meeting proposal',status:'pending',data:{...input,leaderMembershipId:memberId}}).returning();
    return {proposal:creationView(saved)};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/new-meeting/manager',managerOpts,async(request,reply)=>{
  try {
   const actor=await auth(request,true);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await membership(tx,actor);
    const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,creationKind),eq(items.status,'pending')))
      .orderBy(desc(items.createdAt),desc(items.id)).limit(101);
    if(rows.length>100)throw new Refusal(409,'Too many pending new meeting proposals.');
    const proposals=[];
    for(const row of rows){
      const group=await find(tx,actor,'church_small_group',String(row.data.groupId));
      let canApprove=false;
      if(group?.status==='active'&&group.version===row.data.groupVersion&&group.data.leaderUserId===row.createdByUserId&&row.createdByUserId!==actor.userId){
        try{canApprove=!!row.createdByUserId&&await membership(tx,actor,row.createdByUserId)===row.data.leaderMembershipId;
          if(canApprove)await newDate(tx,actor,group.id,String(row.data.date),String(row.data.time));}
        catch(error){if(!(error instanceof Refusal))throw error;canApprove=false;}
      }
      proposals.push({...creationView(row),group:group?.title??'Unavailable group',canApprove,canReview:row.createdByUserId!==actor.userId});
    }
    return {proposals};
   });
  }catch(e){return fail(reply,e);}
 });
 for(const manager of [false,true])app.post(base+'/new-meeting/'+(manager?'manager':'leader')+'/decision',manager?managerOpts:opts,async(request,reply)=>{
  try{
   const actor=await auth(request,manager),input=choice.parse(request.body);
   if(manager&&input.action==='withdraw'||!manager&&input.action!=='withdraw')throw missing();
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const memberId=await membership(tx,actor),row=await find(tx,actor,creationKind,input.proposalId);
    if(!row)throw missing();
    if(manager?row.createdByUserId===actor.userId:
      row.createdByUserId!==actor.userId||row.data.leaderMembershipId!==memberId||
      (await currentGroup(tx,actor,String(row.data.groupId))).data.leaderUserId!==actor.userId)throw missing();
    if(row.data.decisionRequestId===input.requestId&&row.data.decisionMembershipId===memberId&&row.data.decisionActor===actor.userId&&
      row.data.action===input.action&&row.version===input.proposalVersion+1)return {proposal:creationView(row)};
    const used=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,creationKind),
      eq(field('decisionRequestId'),input.requestId),eq(field('decisionActor'),actor.userId))).limit(1);
    if(used.length||row.status!=='pending'||row.version!==input.proposalVersion)throw stale();
    let meetingId:string|null=null;
    if(input.action==='approve'){
      const group=await currentGroup(tx,actor,String(row.data.groupId));
      if(group.version!==row.data.groupVersion||group.data.leaderUserId!==row.createdByUserId||!row.createdByUserId||
        await membership(tx,actor,row.createdByUserId)!==row.data.leaderMembershipId)throw stale();
      const data=churchContract.church_group_meeting.parse({groupId:group.id,date:row.data.date,time:row.data.time});
      await newDate(tx,actor,group.id,String(row.data.date),String(row.data.time));
      const [meeting]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
        itemType:'industry_v1:church_group_meeting',title:'Group meeting - '+String(row.data.date),status:'planned',data}).returning({id:items.id});
      meetingId=meeting.id;
    }
    const status=input.action==='approve'?'approved':input.action==='reject'?'rejected':'withdrawn';
    const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:new Date(),data:{...row.data,meetingId,
      decisionRequestId:input.requestId,decisionActor:actor.userId,decisionMembershipId:memberId,action:input.action}})
      .where(and(...churchScope(actor.tenantId,creationKind),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'pending'))).returning();
    if(!saved)throw stale();return {proposal:creationView(saved)};
   });
  }catch(e){return fail(reply,e);}
 });

 // A manager plans recurring native meetings; every selected occurrence is independent.
 const seriesKind='church_group_meeting_series_receipt';
 const series=z.object({groupId:id,groupVersion:version,title:z.string().trim().min(1).max(160),
   startDate:day,time:clock,count:z.number().int().min(2).max(12),interval:z.number().int().min(1).max(4)}).strict();
 const seriesCommand=series.extend({requestId:id,dates:z.array(day).min(2).max(12),confirmed:z.literal(true)}).strict();
 const seriesDates=(input:z.infer<typeof series>)=>Array.from({length:input.count},(_,i)=>
   new Date(Date.parse(input.startDate+'T00:00:00Z')+i*input.interval*7*86400000).toISOString().slice(0,10));
 async function seriesView(tx:Tx,actor:Actor,input:z.infer<typeof series>){
   const group=await currentGroup(tx,actor,input.groupId);
   if(group.version!==input.groupVersion)throw stale();
   const proposalLimit=500;
   const pending=await tx.select({data:items.data}).from(items).where(and(...churchScope(actor.tenantId,creationKind),
     eq(items.status,'pending'),eq(field('groupId'),group.id))).limit(proposalLimit+1);
   if(pending.length>proposalLimit)throw new Refusal(409,'Pending proposals exceed the schedule review limit.');
   const occurrences=[];
   for(const date of seriesDates(input)){
     let issue:string|null=null;
     if(!safelyFuture(date,input.time))issue='Not safely in the future';
     else try{await newDate(tx,actor,group.id,date,input.time);}catch(e){if(!(e instanceof Refusal))throw e;issue=e.message;}
     if(!issue&&pending.some(row=>row.data.date===date&&row.data.time===input.time))issue='A leader proposal is awaiting review';
     occurrences.push({date,time:input.time,issue});
   }
   return {groupId:group.id,groupVersion:group.version,occurrences};
 }
 // An assigned leader can request several dates in a single native operation.
 // Individual proposals retain the existing independent coordinator approval.
 const leaderSeries=series.omit({title:true}).strict();
 const leaderSeriesCommand=leaderSeries.extend({requestId:id,dates:z.array(day).min(2).max(12),confirmed:z.literal(true)}).strict();
 const leaderSeriesKind='church_group_leader_series_receipt';
 async function leaderSeriesAuthority(tx:Tx,actor:Actor,groupId:string){
   const memberId=await membership(tx,actor),group=await currentGroup(tx,actor,groupId);
   if(group.data.leaderUserId!==actor.userId)throw missing();
   return memberId;
 }
 app.post(base+'/new-meeting/leader/series/review',opts,async(request,reply)=>{
   try{const actor=await auth(request),input=leaderSeries.parse(request.body);return await db.transaction(async tx=>{
     await lock(tx,actor.tenantId);await leaderSeriesAuthority(tx,actor,input.groupId);
     return seriesView(tx,actor,{...input,title:'Group meeting'});
   });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/new-meeting/leader/series/confirm',opts,async(request,reply)=>{
   try{const actor=await auth(request),input=leaderSeriesCommand.parse(request.body);return await db.transaction(async tx=>{
     await lock(tx,actor.tenantId);const memberId=await leaderSeriesAuthority(tx,actor,input.groupId);
     const {requestId,dates,confirmed,...plan}=input;
     if(!confirmed||new Set(dates).size!==dates.length)throw stale();
     const basis=JSON.stringify({...plan,dates:[...dates].sort()});
     const prior=await tx.select().from(items).where(and(...churchScope(actor.tenantId,leaderSeriesKind),
       eq(items.createdByUserId,actor.userId),eq(field('requestId'),requestId))).limit(2);
     if(prior.length){
       if(prior.length!==1||prior[0].data.membershipId!==memberId||prior[0].data.groupId!==input.groupId||prior[0].data.basis!==basis)throw stale();
       const original=z.array(z.object({id,requestId:id,date:day,time:clock}).strict()).min(2).max(12).safeParse(JSON.parse(String(prior[0].data.proposalsJson)));
       if(!original.success||JSON.stringify(original.data.map(p=>p.date))!==JSON.stringify([...dates].sort())||original.data.some(p=>p.time!==input.time))throw stale();
       return {requestId,groupId:input.groupId,proposals:original.data};
     }
     const review=await seriesView(tx,actor,{...plan,title:'Group meeting'});
     if(dates.some(date=>!review.occurrences.some(o=>o.date===date&&!o.issue)))throw new Refusal(409,'A selected date is no longer available. Review the dates again.');
     const pending=await tx.select({id:items.id}).from(items).where(and(...churchScope(actor.tenantId,creationKind),
       eq(items.status,'pending'),eq(field('groupId'),input.groupId))).limit(51);
     if(pending.length+dates.length>50)throw new Refusal(409,'This group reached its open proposal limit.');
     const proposals=[];
     for(const date of [...dates].sort()){
       const childRequestId=randomUUID();
       const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
         itemType:'industry_v1:'+creationKind,title:'Private new group meeting proposal',status:'pending',
         data:{groupId:input.groupId,groupVersion:input.groupVersion,date,time:input.time,requestId:childRequestId,confirmed:true,leaderMembershipId:memberId}}).returning({id:items.id});
       proposals.push({id:saved.id,requestId:childRequestId,date,time:input.time});
     }
     await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,itemType:'industry_v1:'+leaderSeriesKind,
       title:'Private leader meeting series request',status:'recorded',data:{requestId,membershipId:memberId,groupId:input.groupId,basis,proposalsJson:JSON.stringify(proposals)}});
     return {requestId,groupId:input.groupId,proposals};
   });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/manager/series/review',managerOpts,async(request,reply)=>{
   try{const actor=await auth(request,true),input=series.parse(request.body);return await db.transaction(async tx=>{
     await lock(tx,actor.tenantId);await membership(tx,actor);return seriesView(tx,actor,input);
   });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/manager/series/confirm',managerOpts,async(request,reply)=>{
   try{const actor=await auth(request,true),input=seriesCommand.parse(request.body);return await db.transaction(async tx=>{
     await lock(tx,actor.tenantId);const memberId=await membership(tx,actor);
     const {requestId,dates,confirmed,...plan}=input;
     if(!confirmed||new Set(dates).size!==dates.length)throw stale();
     const basis=JSON.stringify({...plan,dates:[...dates].sort()});
     const known=await tx.select().from(items).where(and(...churchScope(actor.tenantId,seriesKind),eq(items.createdByUserId,actor.userId),eq(field('requestId'),requestId))).limit(2);
     if(known.length){if(known.length!==1||known[0].data.membershipId!==memberId||known[0].data.basis!==basis||known[0].data.groupId!==input.groupId)throw stale();
       let stored:unknown=known[0].data.meetings;
       try{if(typeof known[0].data.meetingsJson==='string')stored=JSON.parse(known[0].data.meetingsJson);}catch{throw stale();}
       const parsed=z.array(z.object({id,version,date:day,time:clock}).strict()).min(2).max(12).safeParse(stored);
       if(!parsed.success||new Set(parsed.data.map(m=>m.id)).size!==parsed.data.length||
         JSON.stringify(parsed.data.map(m=>m.date))!==JSON.stringify([...dates].sort())||parsed.data.some(m=>m.time!==input.time))throw stale();
       return {requestId,groupId:input.groupId,meetings:parsed.data};}
     const review=await seriesView(tx,actor,plan);
     if(dates.some(date=>!review.occurrences.some(o=>o.date===date&&!o.issue)))throw new Refusal(409,'A selected meeting occurrence is no longer available. Review the dates again.');
     const meetings=[];
     for(const date of [...dates].sort()){
       const data=churchContract.church_group_meeting.parse({groupId:input.groupId,date,time:input.time});
       const [meeting]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
         itemType:'industry_v1:church_group_meeting',title:input.title,status:'planned',data}).returning({id:items.id,version:items.version});
       meetings.push({...meeting,date,time:input.time});
     }
     await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
       itemType:'industry_v1:'+seriesKind,title:'Private group meeting series',status:'recorded',data:{requestId,membershipId:memberId,basis,meetingsJson:JSON.stringify(meetings),groupId:input.groupId}});
     return {requestId,groupId:input.groupId,meetings};
   });}catch(e){return fail(reply,e);}
 });

}
