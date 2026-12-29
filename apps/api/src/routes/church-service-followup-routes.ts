import {createHash} from 'node:crypto';
import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import {churchArchivedCues,churchScope,getChurchArchive,enforceChurchFollowupCreate} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';

import {activeChurchNewcomerOwner} from '../lib/industry/church-newcomer-intake.js';
import { churchFollowupDue,compareChurchFollowupDue } from '../lib/industry/church-followup-due.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/service-followups';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid();
const keys=z.object({id});
const managerQueueLimit=500;
const mutation=z.object({action:z.enum(['acknowledge','complete']),expectedVersion:z.number().int().positive().max(2_147_483_646)}).strict();
const reassignKind='church_service_staffing_followup_reassignment';
const reassignment=z.object({expectedVersion:z.number().int().positive().max(2_147_483_646),expectedOwnerId:id,
  newOwnerId:id,archiveId:id,closeoutId:id,requestId:id,verifiedAdult:z.literal(true),confirmed:z.literal(true),
  reason:z.enum(['owner-unavailable','owner-left-organization','coverage-handoff'])}).strict();
const operationalTransferKind='church_service_followup_owner_transfer';
const transferOperational=reassignment.omit({closeoutId:true});
const returnKind='church_service_staffing_followup_return';
const returnTask=z.object({expectedVersion:z.number().int().positive().max(2_147_483_646),
  expectedCompletedAt:z.string().datetime(),archiveId:id,closeoutId:id,requestId:id,
  reason:z.enum(['required-step-unverified','wrong-source-reviewed','operational-clarification-needed']),confirmed:z.literal(true)}).strict();
const verifyKind='church_service_staffing_followup_verification';
const verifyTask=z.object({expectedVersion:z.number().int().positive().max(2_147_483_646),
  expectedCompletedAt:z.string().datetime(),archiveId:id,closeoutId:id,requestId:id,
  sourceReviewed:z.literal(true),outcomeVerified:z.literal(true)}).strict();
const operationalReviewKind='church_service_operational_completion_review';
const operationalReviewBase=z.object({expectedVersion:z.number().int().positive().max(2147483646),expectedCompletedAt:z.string().datetime(),
 archiveId:id,ownerId:id,requestId:id,sourceReviewed:z.literal(true)});
const operationalReview=z.discriminatedUnion('decision',[
 operationalReviewBase.extend({decision:z.literal('verify'),outcomeVerified:z.literal(true)}).strict(),
 operationalReviewBase.extend({decision:z.literal('return'),reason:z.enum(['required-step-unverified','wrong-source-reviewed','operational-clarification-needed'])}).strict()
]);
const dueKind='church_service_followup_due_revision';
const civilDate=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>churchFollowupDue(value,null,Date.now()).dueDate===value);
const reviseDue=z.object({expectedVersion:z.number().int().positive().max(2147483646),expectedOwnerId:id,
  archiveId:id,expectedDue:civilDate,newDue:civilDate,requestId:id,
  reason:z.enum(['resource-unavailable','service-priority-changed','agreed-work-window','incorrect-recorded-date']),confirmed:z.literal(true)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No archived service or task is available to this account.');
const stale=()=>new Refusal(409,'This task changed. Refresh before taking another action.');
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required task action fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  if(!row)throw missing();
}
const scope=(actor:Actor)=>[...churchScope(actor.tenantId,'church_service_followup'),
  sql`(${items.data} ->> 'ownerUserId') = ${actor.userId}`];
function task(row:typeof items.$inferSelect) {
  return {id:row.id,title:row.title,status:row.status,version:row.version,team:row.data.team,due:row.data.due,task:row.data.task,
    acknowledgedAt:row.data.acknowledgedAt||null,completedAt:row.data.completedAt||null,
    ...(row.data.followupOwnerTransferId?{ownerTransfer:{receiptId:row.data.followupOwnerTransferId,
      previousStage:row.data.followupPriorOwnerStage,reason:row.data.followupOwnerTransferReason}}:{}),
    ...(row.data.followupDueRevisionId?{dueRevision:{receiptId:row.data.followupDueRevisionId,previousDue:row.data.followupPreviousDue,
      reason:row.data.followupDueReason}}:{}),
    ...((row.data.staffingVerificationReceiptId||row.data.operationalVerificationReceiptId)?{verifiedReceiptId:row.data.staffingVerificationReceiptId||row.data.operationalVerificationReceiptId}:{}),
    ...((row.data.staffingReturnReceiptId||row.data.operationalReturnReceiptId)?{returned:{receiptId:row.data.staffingReturnReceiptId||row.data.operationalReturnReceiptId,reason:row.data.staffingReturnReason||row.data.operationalReturnReason,
      priorCompletedAt:row.data.staffingPriorCompletedAt||row.data.operationalPriorCompletedAt}}:{})};
}
function projection(row:NonNullable<Awaited<ReturnType<typeof getChurchArchive>>>) {
  return {id:row.id,title:row.title,serviceVersion:row.data.serviceVersion,date:row.data.date,time:row.data.time,
    closedAt:row.data.closedAt,cueArchiveTruncated:row.data.cueArchiveTruncated===true,cues:churchArchivedCues(row.data)};
}
export async function registerChurchServiceFollowupRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  registerChurchFollowupBatch(app,hasManagerAccess);
  const access=async(request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization follow-ups are unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:4096};
  const managers={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};

  app.get(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...scope(actor))).orderBy(desc(items.createdAt),desc(items.id)).limit(200);
        return {tasks:rows.map(task)};
      });
    } catch(e){return fail(reply,e);}
  });

  app.get(base+'/:id/archive',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{id}=keys.parse(request.params);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const [row]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        const archive=await getChurchArchive(tx,actor.tenantId,String(row.data.serviceId));
        if(!archive)throw missing();
        return {archive:projection(archive)};
      });
    } catch(e){return fail(reply,e);}
  });

  app.post(base+'/manager/:id/owner-lookup',managers,async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean;membershipRole?:string}}).tenantContext;
      if(!context||context.viaPlatformRole||!['owner','admin','member'].includes(context.membershipRole??'')||!hasManagerAccess(request))throw missing();
      const actor=auth(request),{id:serviceId}=keys.parse(request.params);
      const {email}=z.object({email:z.string().trim().max(254).email().transform(v=>v.toLowerCase())}).strict().parse(request.body);
      return await db.transaction(async tx=>{
        await member(tx,actor);const archive=await getChurchArchive(tx,actor.tenantId,serviceId);if(!archive)throw missing();
        const owner=await activeChurchNewcomerOwner(tx,actor.tenantId,{email});
        if(!owner)throw new Refusal(404,'No exact active organization account was found.');
        return {tenantId:actor.tenantId,serviceId,archiveId:archive.id,id:owner.id,name:owner.name.includes('@')?'Verified organization member':owner.name};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/manager/queue',managers,async(request,reply)=>{
    try{
      if(!hasManagerAccess(request))throw missing();
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const now=Date.now();
        const rows=await tx.select().from(items).where(and(...churchScope(actor.tenantId,'church_service_followup'),
          inArray(items.status,['assigned','acknowledged']))).limit(managerQueueLimit+1);
        if(rows.length>managerQueueLimit)throw new Refusal(409,'Too many open handoffs to calculate a complete priority queue. Review existing service tasks.');
        if(!rows.length)return {tasks:[],nextDueId:null};
        const serviceIds=[...new Set(rows.map(row=>String(row.data.serviceId)))];
        const ownerIds=[...new Set(rows.map(row=>String(row.data.ownerUserId)))];
        const services=await tx.select({id:items.id,data:items.data,status:items.status}).from(items).where(and(
          ...churchScope(actor.tenantId,'service'),inArray(items.id,serviceIds),
        ));
        const anchors=await tx.select({id:items.id,title:items.title,data:items.data}).from(items).where(and(
          ...churchScope(actor.tenantId,'church_service_archive'),eq(items.status,'recorded'),
          inArray(sql<string>`${items.data} ->> 'serviceId'`,serviceIds),
        ));
        const campusIds=[...new Set(services.flatMap(row=>typeof row.data.recurringCampusId==='string'?[row.data.recurringCampusId]:[]))];
        const campuses=campusIds.length?await tx.select({id:items.id,timeZone:sql<string>`${items.data} ->> 'timeZone'`}).from(items)
          .where(and(...churchScope(actor.tenantId,'church_campus'),inArray(items.id,campusIds))):[];
        const members=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
          inArray(tenantUsers.userId,ownerIds),inArray(tenantUsers.role,['owner','admin','member'])));
        const memberSet=new Set(members.map(row=>row.id));
        const tasks=rows.map(row=>{
          const serviceId=String(row.data.serviceId),ownerUserId=String(row.data.ownerUserId);
          const service=services.find(entry=>entry.id===serviceId);
          const originals=anchors.filter(entry=>entry.data.serviceId===serviceId);
          const anchor=originals.length===1?originals[0]:null;
          // Recurring campus provenance and its IANA clock are immutable in the regular write paths.
          const clock=anchor&&service?.status==='completed'?campuses.find(entry=>entry.id===service.data.recurringCampusId)?.timeZone:null;
          return {id:row.id,version:row.version,title:row.title,team:row.data.team,task:row.data.task,status:row.status,
            ownerUserId,ownerCurrentMember:memberSet.has(ownerUserId),assignedAt:row.data.staffingReassignedAt||row.data.followupOwnerTransferredAt||row.createdAt,
            reassignment:anchor&&anchor.id===row.data.staffingArchiveId&&typeof row.data.staffingCloseoutId==='string'&&
              row.data.adultStaffOwnerVerified===true&&!row.data.staffingReturnReceiptId?{archiveId:anchor.id,closeoutId:row.data.staffingCloseoutId}:null,
            operationalTransfer:anchor&&!row.data.staffingCloseoutId&&!row.data.staffingArchiveId&&!row.data.staffingReturnReceiptId?
              {archiveId:anchor.id}:null,
            lastReassignmentReceiptId:row.data.staffingReassignmentReceiptId||row.data.followupOwnerTransferId||null,
            ...(row.data.followupOwnerTransferId?{ownerTransfer:{receiptId:row.data.followupOwnerTransferId,
      previousStage:row.data.followupPriorOwnerStage,reason:row.data.followupOwnerTransferReason}}:{}),
    ...(row.data.followupDueRevisionId?{lastDueRevision:{receiptId:row.data.followupDueRevisionId,
              previousDue:row.data.followupPreviousDue,reason:row.data.followupDueReason}}:{}),
            acknowledgedAt:row.data.acknowledgedAt||null,due:churchFollowupDue(row.data.due,clock,now),
            source:anchor?{serviceId,archiveId:anchor.id,title:anchor.title,serviceVersion:anchor.data.serviceVersion,
              date:anchor.data.date,time:anchor.data.time,closedAt:anchor.data.closedAt}:null};
        }).sort(compareChurchFollowupDue);
        const nextDue=tasks.find(row=>row.due.state==='due-today'||row.due.state==='upcoming');
        return {tasks,nextDueId:nextDue?.id??null};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/manager/:id/archive',managers,async(request,reply)=>{
    try{
      if(!hasManagerAccess(request))throw missing();
      const actor=auth(request),{id}=keys.parse(request.params);
      return await db.transaction(async tx=>{
        const archive=await getChurchArchive(tx,actor.tenantId,id);
        if(!archive)throw missing();
        return {archive:projection(archive)};
      });
    } catch(e){return fail(reply,e);}
  });

  app.post(base+'/manager/task/:id/reassign',managers,async(request,reply)=>{
    try{
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
        throw missing();
      const who=auth(request),{id}=keys.parse(request.params),input=reassignment.parse(request.body);
      if(input.newOwnerId===input.expectedOwnerId||input.newOwnerId===who.userId)
        throw new Refusal(409,'Select a different owner from the current owner and reviewing manager.');
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await member(tx,who);
        const [existing]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,id))).limit(1);
        if(!existing||existing.data.adultStaffOwnerVerified!==true||existing.data.staffingCloseoutId!==input.closeoutId||
          existing.data.staffingArchiveId!==input.archiveId)throw missing();
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,reassignKind),
          sql`${items.data}->>'taskId' = ${id}`,sql`${items.data}->>'requestId' = ${input.requestId}`)).limit(1);
        if(prior){
          if(prior.createdByUserId===who.userId&&Object.entries(input).every(([field,value])=>prior.data[field]===value))
            return {reassignmentReceiptId:prior.id};
          throw stale();
        }
        if(!['assigned','acknowledged'].includes(existing.status)||existing.version!==input.expectedVersion||
          existing.data.ownerUserId!==input.expectedOwnerId||existing.data.completedAt||existing.data.staffingReturnReceiptId||
          (existing.status==='acknowledged'&&typeof existing.data.acknowledgedAt!=='string'))throw stale();
        const [closeout]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_staffing_closeout'),
          eq(items.id,input.closeoutId),eq(items.status,'sealed'))).limit(1);
        const archive=await getChurchArchive(tx,who.tenantId,String(existing.data.serviceId));
        if(!closeout||closeout.data.serviceId!==existing.data.serviceId||closeout.data.snapshotDigest!==existing.data.staffingCloseoutDigest||
          closeout.data.serviceVersion!==existing.data.staffingServiceVersion||!archive||archive.id!==input.archiveId||
          archive.data.serviceVersion!==existing.data.staffingServiceVersion)throw stale();
        const targets=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
          .where(and(eq(tenantUsers.tenantId,who.tenantId),eq(tenantUsers.userId,input.newOwnerId),eq(users.status,'active'),isNull(users.deletedAt),
            inArray(tenantUsers.role,['owner','admin','member']))).limit(2).for('share');
        if(targets.length!==1)throw missing();
        const now=new Date();
        const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+reassignKind,title:'Reviewed staffing handoff reassignment',status:'recorded',
          data:{...input,taskId:id,serviceId:existing.data.serviceId,roleId:existing.data.staffingRoleId,roleVersion:existing.data.staffingRoleVersion,
            priorStage:existing.status,priorAcknowledgedAt:existing.data.acknowledgedAt||null,
            priorAssignedAt:existing.data.staffingReassignedAt||existing.createdAt.toISOString(),recordedAt:now.toISOString(),
            resultingVersion:existing.version+1}}).returning({id:items.id});
        const [saved]=await tx.update(items).set({status:'assigned',version:existing.version+1,updatedAt:now,data:{...existing.data,
          ownerUserId:input.newOwnerId,acknowledgedAt:'',staffingReassignedAt:now.toISOString(),staffingReassignmentReceiptId:receipt.id,
        }}).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,id),eq(items.version,existing.version))).returning({id:items.id});
        if(!saved)throw stale();
        return {reassignmentReceiptId:receipt.id};
      });
    }catch(e){return fail(reply,e);}
  });

  // Explicit transfer for ordinary archived operational handoffs. Existing
  // sealed staffing tasks must continue to use their stricter exact-source path.
  app.post(base+'/manager/task/:id/reassign-operational',managers,async(request,reply)=>{
    try{
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
        throw missing();
      const who=auth(request),{id:taskId}=keys.parse(request.params),input=transferOperational.parse(request.body);
      if(input.newOwnerId===input.expectedOwnerId||input.newOwnerId===who.userId)
        throw new Refusal(409,'Select a different owner from the current owner and reviewing manager.');
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await member(tx,who);
        const [existing]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,taskId))).limit(1);
        if(!existing||existing.data.staffingCloseoutId||existing.data.staffingArchiveId||existing.data.staffingReturnReceiptId||
          existing.data.staffingVerificationReceiptId||existing.data.adultStaffOwnerVerified===true)throw missing();
        const projection=(row:typeof items.$inferSelect)=>({id:row.id,taskId:row.data.taskId,requestId:row.data.requestId,
          archiveId:row.data.archiveId,oldOwnerId:row.data.expectedOwnerId,newOwnerId:row.data.newOwnerId,
          previousStage:row.data.previousStage,resultVersion:row.data.resultVersion,reason:row.data.reason});
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,operationalTransferKind),
          eq(items.createdByUserId,who.userId),sql`${items.data}->>'requestId' = ${input.requestId}`)).limit(1);
        if(prior){
          if(prior.data.taskId!==taskId||!Object.entries(input).every(([key,value])=>prior.data[key]===value))throw stale();
          return {receipt:projection(prior)};
        }
        if(!['assigned','acknowledged'].includes(existing.status)||existing.version!==input.expectedVersion||
          existing.data.ownerUserId!==input.expectedOwnerId||existing.data.completedAt||
          (existing.status==='acknowledged'&&typeof existing.data.acknowledgedAt!=='string')||
          (existing.status==='assigned'&&existing.data.acknowledgedAt))throw stale();
        const serviceId=String(existing.data.serviceId),
          archive=await getChurchArchive(tx,who.tenantId,serviceId);
        if(!archive||archive.id!==input.archiveId||archive.status!=='recorded')throw stale();
        const target=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
          eq(tenantUsers.tenantId,who.tenantId),eq(tenantUsers.userId,input.newOwnerId),eq(users.status,'active'),isNull(users.deletedAt),
          inArray(tenantUsers.role,['owner','admin','member']))).limit(2).for('share');
        if(target.length!==1)throw missing();
        const now=new Date();
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+operationalTransferKind,title:'Reviewed operational handoff transfer',status:'recorded',
          data:{...input,taskId,serviceId,serviceVersion:archive.data.serviceVersion,previousStage:existing.status,
            previousAcknowledgedAt:existing.data.acknowledgedAt||null,previousDue:existing.data.due,
            previousTransferId:existing.data.followupOwnerTransferId||null,resultVersion:existing.version+1}}).returning();
        const [updated]=await tx.update(items).set({status:'assigned',version:existing.version+1,updatedAt:now,data:{...existing.data,
          ownerUserId:input.newOwnerId,acknowledgedAt:'',followupOwnerTransferId:saved.id,followupPriorOwnerStage:existing.status,
          followupOwnerTransferReason:input.reason,followupOwnerTransferredAt:now.toISOString()}}).where(and(
            ...churchScope(who.tenantId,'church_service_followup'),eq(items.id,taskId),eq(items.version,existing.version))).returning({id:items.id});
        if(!updated)throw stale();
        return {receipt:projection(saved)};
      });
    }catch(e){return fail(reply,e);}
  });

  // A manager can explicitly revise the calendar deadline, not silently
  // edit the archived service, replace an owner or mark their work done.
  app.post(base+'/manager/task/:id/revise-due',managers,async(request,reply)=>{
    try{
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
        throw missing();
      const who=auth(request),{id:taskId}=keys.parse(request.params),input=reviseDue.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await member(tx,who);
        const [existing]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,taskId))).limit(1);
        if(!existing)throw missing();
        if(existing.data.ownerUserId!==input.expectedOwnerId||input.expectedOwnerId===who.userId)
          throw new Refusal(409,'The exact task owner changed, or a different manager must review this deadline.');
        await member(tx,{tenantId:who.tenantId,userId:input.expectedOwnerId});
        const projection=(row:typeof items.$inferSelect)=>({id:row.id,taskId:row.data.taskId,requestId:row.data.requestId,
          archiveId:row.data.archiveId,previousDue:row.data.expectedDue,newDue:row.data.newDue,reason:row.data.reason,
          resultVersion:row.data.resultVersion});
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,dueKind),eq(items.createdByUserId,who.userId),
          sql`${items.data}->>'requestId' = ${input.requestId}`)).limit(1);
        if(prior){
          if(prior.data.taskId!==taskId||!Object.entries(input).every(([key,value])=>prior.data[key]===value))throw stale();
          return {receipt:projection(prior)};
        }
        if(!['assigned','acknowledged'].includes(existing.status)||existing.version!==input.expectedVersion||
          existing.data.due!==input.expectedDue||existing.data.completedAt||input.expectedDue===input.newDue)throw stale();
        const serviceId=String(existing.data.serviceId);
        const archive=await getChurchArchive(tx,who.tenantId,serviceId);
        const [service]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'service'),eq(items.id,serviceId),eq(items.status,'completed'))).limit(1);
        if(!archive||archive.id!==input.archiveId||!service||typeof service.data.recurringCampusId!=='string')throw stale();
        if(existing.data.staffingCloseoutId){
          const [closeout]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_staffing_closeout'),
            eq(items.id,String(existing.data.staffingCloseoutId)),eq(items.status,'sealed'))).limit(1);
          if(existing.data.staffingArchiveId!==archive.id||!closeout||closeout.data.serviceId!==serviceId||
            closeout.data.snapshotDigest!==existing.data.staffingCloseoutDigest||archive.data.serviceVersion!==existing.data.staffingServiceVersion)throw stale();
        }
        const [campus]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_campus'),eq(items.id,service.data.recurringCampusId))).limit(1);
        const due=churchFollowupDue(input.newDue,campus?.data.timeZone,Date.now());
        if(!due.localToday||due.state==='overdue'||input.newDue<String(archive.data.date))
          throw new Refusal(409,'Choose a date on or after today in the verified service campus clock.');
        const now=new Date();
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+dueKind,title:'Reviewed after-service deadline revision',status:'recorded',
          data:{...input,taskId,serviceId,serviceVersion:archive.data.serviceVersion,timeZone:due.timeZone,
            priorDueRevisionId:existing.data.followupDueRevisionId||null,priorStatus:existing.status,
            priorAcknowledgedAt:existing.data.acknowledgedAt||null,resultVersion:existing.version+1}}).returning();
        const [updated]=await tx.update(items).set({version:existing.version+1,updatedAt:now,data:{...existing.data,due:input.newDue,
          followupDueRevisionId:saved.id,followupPreviousDue:input.expectedDue,followupDueReason:input.reason}}).where(and(
            ...churchScope(who.tenantId,'church_service_followup'),eq(items.id,taskId),eq(items.version,existing.version))).returning({id:items.id});
        if(!updated)throw stale();
        return {receipt:projection(saved)};
      });
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/manager/task/:id/verify',managers,async(request,reply)=>{
    try{
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
        throw missing();
      const who=auth(request),{id}=keys.parse(request.params),input=verifyTask.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await member(tx,who);
        const [existing]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,id))).limit(1);
        if(!existing||existing.data.staffingCloseoutId!==input.closeoutId||existing.data.staffingArchiveId!==input.archiveId)throw missing();
        const owner=existing.data.ownerUserId;
        if(typeof owner!=='string'||owner===who.userId)
          throw new Refusal(409,'A different authorized manager must verify this completion.');
        const receiptFor=(row:typeof items.$inferSelect)=>({id:row.id,completionVersion:row.data.expectedVersion,
          taskId:row.data.taskId,completedAt:row.data.expectedCompletedAt,archiveId:row.data.archiveId,
          closeoutId:row.data.closeoutId,requestId:row.data.requestId,recordedAt:row.createdAt.toISOString()});
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,verifyKind),
          sql`(${items.data} ->> 'taskId')=${id}`,eq(items.status,'recorded'))).limit(1);
        if(prior){
          if(prior.createdByUserId===who.userId&&existing.data.staffingVerificationReceiptId===prior.id&&
             Object.entries(input).every(([key,value])=>prior.data[key]===value))
            return {created:false,receipt:receiptFor(prior)};
          throw stale();
        }
        if(existing.status!=='completed'||existing.version!==input.expectedVersion||
          existing.data.completedAt!==input.expectedCompletedAt||!existing.data.acknowledgedAt||existing.data.staffingVerificationReceiptId)throw stale();
        const [closeout]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_staffing_closeout'),
          eq(items.id,input.closeoutId),eq(items.status,'sealed'))).limit(1);
        const archive=await getChurchArchive(tx,who.tenantId,String(existing.data.serviceId));
        if(!closeout||closeout.data.serviceId!==existing.data.serviceId||closeout.data.snapshotDigest!==existing.data.staffingCloseoutDigest||
          closeout.data.serviceVersion!==existing.data.staffingServiceVersion||!archive||archive.id!==input.archiveId||
          archive.data.serviceVersion!==existing.data.staffingServiceVersion)throw stale();
        const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:slug,
          itemType:'industry_v1:'+verifyKind,title:'Private independent staffing follow-up verification',status:'recorded',
          data:{...input,taskId:id,serviceVersion:archive.data.serviceVersion,sourceDigest:existing.data.staffingCloseoutDigest,
            originalAcknowledgedAt:existing.data.acknowledgedAt}}).returning();
        const [updated]=await tx.update(items).set({version:existing.version+1,updatedAt:new Date(),
          data:{...existing.data,staffingVerificationReceiptId:receipt.id}}).where(and(...churchScope(who.tenantId,'church_service_followup'),
          eq(items.id,id),eq(items.version,existing.version),eq(items.status,'completed'))).returning({id:items.id});
        if(!updated)throw stale();
        return {created:true,receipt:receiptFor(receipt)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/manager/task/:id/return',managers,async(request,reply)=>{
    try{
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
        throw missing();
      const who=auth(request),{id}=keys.parse(request.params),input=returnTask.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await member(tx,who);
        const [existing]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,id))).limit(1);
        if(!existing||!existing.data.staffingCloseoutId||existing.data.staffingCloseoutId!==input.closeoutId||
          existing.data.staffingArchiveId!==input.archiveId)throw missing();
        const owner=existing.data.ownerUserId;
        if(typeof owner!=='string'||owner===who.userId)throw new Refusal(409,'A different authorized manager must review this completion.');
        await member(tx,{tenantId:who.tenantId,userId:owner});
        if(existing.data.staffingVerificationReceiptId)throw new Refusal(409,'This exact staffing completion was already independently verified.');
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,returnKind),
          sql`(${items.data} ->> 'taskId')=${id}`)).limit(1);
        if(prior){
          if(prior.createdByUserId===who.userId&&Object.entries(input).every(([field,value])=>prior.data[field]===value)&&
            existing.data.staffingReturnReceiptId===prior.id)
            return {task:task(existing),returnReceiptId:prior.id};
          throw new Refusal(409,'This staffing follow-up already used its one reviewed return.');
        }
        if(existing.status!=='completed'||existing.version!==input.expectedVersion||existing.data.completedAt!==input.expectedCompletedAt||
          typeof existing.data.acknowledgedAt!=='string'||!existing.data.acknowledgedAt||existing.data.staffingReturnReceiptId)throw stale();
        const [closeout]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_staffing_closeout'),
          eq(items.id,input.closeoutId),eq(items.status,'sealed'))).limit(1);
        const archive=await getChurchArchive(tx,who.tenantId,String(existing.data.serviceId));
        if(!closeout||closeout.data.serviceId!==existing.data.serviceId||closeout.data.snapshotDigest!==existing.data.staffingCloseoutDigest||
          closeout.data.serviceVersion!==existing.data.staffingServiceVersion||!archive||archive.id!==input.archiveId||
          archive.data.serviceVersion!==existing.data.staffingServiceVersion)
          throw new Refusal(409,'The sealed source or its original service archive could not be verified.');
        const now=new Date();
        const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:slug,
          itemType:'industry_v1:'+returnKind,title:'Reviewed staffing handoff return',status:'recorded',
          data:{...input,taskId:id,serviceId:existing.data.serviceId,serviceVersion:archive.data.serviceVersion,
            roleId:existing.data.staffingRoleId,roleVersion:existing.data.staffingRoleVersion,ownerUserId:owner,
            originalAcknowledgedAt:existing.data.acknowledgedAt,originalCompletedAt:existing.data.completedAt,
            originalVersion:existing.version,returnedVersion:existing.version+1}}).returning({id:items.id});
        const [saved]=await tx.update(items).set({status:'assigned',version:existing.version+1,updatedAt:now,
          data:{...existing.data,acknowledgedAt:'',completedAt:'',staffingReturnReceiptId:receipt.id,
            staffingReturnReason:input.reason,staffingPriorCompletedAt:input.expectedCompletedAt},
        }).where(and(...churchScope(who.tenantId,'church_service_followup'),eq(items.id,id),eq(items.version,existing.version),eq(items.status,'completed'))).returning();
        if(!saved)throw stale();
        return reply.code(201).send({task:task(saved),returnReceiptId:receipt.id});
      });
    }catch(e){return fail(reply,e);}
  });

  // Operational after-action work has its own independent sign-off, separate
  // from sealed staffing closeouts. Never convert an owner report into proof.
  const operationalScope=(actor:Actor)=>[...churchScope(actor.tenantId,operationalReviewKind),eq(items.status,'recorded'),eq(items.createdByUserId,actor.userId)];
  function operationalActor(request:unknown){
    const r=request as {tenantContext?:{status?:string;membershipRole?:string;viaPlatformRole?:boolean};authTokenFingerprint?:string};
    if(!r.tenantContext||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!r.authTokenFingerprint||
      !['owner','admin','member'].includes(r.tenantContext.membershipRole??'')||!hasManagerAccess(request))throw missing();
    return auth(request);
  }
  const operationalReceipt=(row:typeof items.$inferSelect)=>({id:row.id,taskId:row.data.taskId,requestId:row.data.requestId,archiveId:row.data.archiveId,
    completionVersion:row.data.expectedVersion,completedAt:row.data.expectedCompletedAt,resultVersion:row.data.resultVersion,
    ownerId:row.data.ownerId,decision:row.data.decision,reason:row.data.reason??null,recordedAt:row.createdAt.toISOString()});
  app.get(base+'/manager/task/:id/operational-review',managers,async(request,reply)=>{
    try{const actor=operationalActor(request),{id}=keys.parse(request.params),{requestId}=z.object({requestId:z.string().uuid()}).strict().parse(request.query);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...operationalScope(actor),sql`${items.data}->>'taskId'=${id}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
        if(rows.length!==1)throw missing();return {receipt:operationalReceipt(rows[0])};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/manager/task/:id/operational-review',managers,async(request,reply)=>{
    try{const actor=operationalActor(request),{id}=keys.parse(request.params),input=operationalReview.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const prior=await tx.select().from(items).where(and(...operationalScope(actor),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
        if(prior.length){if(prior.length!==1||prior[0].data.taskId!==id||Object.entries(input).some(([k,v])=>prior[0].data[k]!==v))throw stale();
          return {created:false,receipt:operationalReceipt(prior[0])};}
        const [row]=await tx.select().from(items).where(and(...churchScope(actor.tenantId,'church_service_followup'),eq(items.id,id))).limit(1);
        if(!row||row.data.staffingCloseoutId||row.data.staffingArchiveId)throw missing();
        if(row.data.ownerUserId!==input.ownerId||input.ownerId===actor.userId||row.status!=='completed'||row.version!==input.expectedVersion||
          row.data.completedAt!==input.expectedCompletedAt||!row.data.acknowledgedAt||row.data.operationalVerificationReceiptId||
          input.decision==='return'&&row.data.operationalReturnReceiptId)throw stale();
        if(input.decision==='return')await member(tx,{tenantId:actor.tenantId,userId:input.ownerId});
        const archive=await getChurchArchive(tx,actor.tenantId,String(row.data.serviceId));
        if(!archive||archive.id!==input.archiveId)throw stale();
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+operationalReviewKind,status:'recorded',title:'Private operational after-action completion review',
          data:{taskId:id,...input,serviceId:row.data.serviceId,serviceVersion:archive.data.serviceVersion,originalAcknowledgedAt:row.data.acknowledgedAt,resultVersion:row.version+1}}).returning();
        const data=input.decision==='verify'?{...row.data,operationalVerificationReceiptId:receipt.id}:
          {...row.data,acknowledgedAt:'',completedAt:'',operationalReturnReceiptId:receipt.id,operationalReturnReason:input.reason,operationalPriorCompletedAt:input.expectedCompletedAt};
        const [saved]=await tx.update(items).set({status:input.decision==='verify'?'completed':'assigned',version:row.version+1,data,updatedAt:new Date()})
          .where(and(...churchScope(actor.tenantId,'church_service_followup'),eq(items.id,id),eq(items.version,row.version),eq(items.status,'completed'))).returning();
        if(!saved)throw stale();
        return {created:true,receipt:operationalReceipt(receipt)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/action',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{id}=keys.parse(request.params),input=mutation.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [row]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        const status=input.action==='acknowledge'?'acknowledged':'completed',from=input.action==='acknowledge'?'assigned':'acknowledged';
        if(row.status===status&&row.version===input.expectedVersion+1)return {task:task(row)};
        if(row.version!==input.expectedVersion||row.status!==from)throw stale();
        const now=new Date();
        const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:now,data:{...row.data,
          [input.action==='acknowledge'?'acknowledgedAt':'completedAt']:now.toISOString(),
        }}).where(and(...scope(actor),eq(items.id,id))).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_followup_'+status,
          entityType:saved.itemType,entityId:id,metadata:{moduleSlug:slug,status,version:saved.version}});
        return {task:task(saved)};
      });
    } catch(e){return fail(reply,e);}
  });
}


const batchKind='church_service_followup_batch_v1';
const batchDigest=z.string().regex(/^[a-f0-9]{64}$/);
const batchLine=z.object({title:z.string().trim().min(2).max(160),team:z.string().trim().min(1).max(90),due:civilDate,
 task:z.string().trim().min(2).max(450),ownerEmail:z.string().trim().max(254).email().transform(v=>v.toLowerCase())}).strict();
const batchDraft=z.object({archiveId:id,lines:z.array(batchLine).min(2).max(8)}).strict();
const batchCommand=batchDraft.extend({requestId:id,digest:batchDigest,confirmed:z.literal(true)}).strict();
const batchRow=z.object({id,title:z.string(),team:z.string(),due:civilDate,ownerId:id,ownerName:z.string(),version:z.literal(1)}).strict();
const batchReceipt=z.object({tenantId:id,serviceId:id,archiveId:id,requestId:id,actorId:id,membershipId:id,digest:batchDigest,
 commandHash:batchDigest,rows:z.array(batchRow).min(2).max(8)}).strict();
const hashBatch=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const batchDuplicate=()=>new Refusal(409,'A selected after-action task is already recorded or repeated in this batch. Nothing was added.');
async function batchMembership(tx:Tx,a:Actor){
 const [m]=await tx.select({id:tenantUsers.id}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1).for('share');
 if(!m||!await activeChurchNewcomerOwner(tx,a.tenantId,{id:a.userId}))throw missing();return m.id;
}
async function batchBasis(tx:Tx,a:Actor,serviceId:string,d:z.infer<typeof batchDraft>){
 const archive=await getChurchArchive(tx,a.tenantId,serviceId);
 const [service]=await tx.select({status:items.status}).from(items).where(and(...churchScope(a.tenantId,'service'),eq(items.id,serviceId))).limit(1);
 if(!archive||archive.id!==d.archiveId||service?.status!=='completed')throw stale();
 const limit=1000;
 const existing=await tx.select({title:items.title,data:items.data}).from(items).where(and(...churchScope(a.tenantId,'church_service_followup'),sql`${items.data}->>'serviceId'=${serviceId}`)).limit(limit+1);
 if(existing.length>limit)throw new Refusal(409,'Too many existing tasks to review this service safely.');
 const fingerprint=(title:string,data:Record<string,unknown>)=>hashBatch([title.trim().toLowerCase(),String(data.team).trim().toLowerCase(),data.ownerUserId,data.due,String(data.task).trim()]);
 const seen=new Set(existing.map(x=>fingerprint(x.title,x.data))),rows=[];
 for(const l of d.lines){
  const owner=await activeChurchNewcomerOwner(tx,a.tenantId,{email:l.ownerEmail});
  if(!owner)throw new Refusal(409,'One selected owner is not a current active organization account.');
  const data=churchContract.church_service_followup.parse({serviceId,ownerUserId:owner.id,team:l.team,due:l.due,task:l.task});
  churchContract.church_service_followup.validateState({status:'assigned',data},undefined);
  const key=fingerprint(l.title,data);if(seen.has(key))throw batchDuplicate();seen.add(key);
  rows.push({title:l.title,ownerId:owner.id,ownerName:owner.name.includes('@')?'Verified organization member':owner.name,team:l.team,due:l.due,task:l.task,data});
 }
 const view=rows.map(({data:_,...r})=>r);
 return {archive,rows,view,digest:hashBatch([a.tenantId,a.userId,serviceId,archive.id,archive.data.serviceVersion,view])};
}
async function batchSaved(tx:Tx,a:Actor,serviceId:string,requestId:string,mid:string){
 const rows=await tx.select().from(items).where(and(...churchScope(a.tenantId,batchKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(rows.length>1)throw stale();const r=rows[0];if(!r)return null;
 if(r.createdByUserId!==a.userId||r.status!=='recorded'||typeof r.data.payload!=='string')throw missing();
 const parsed=batchReceipt.safeParse(JSON.parse(r.data.payload));if(!parsed.success||hashBatch(parsed.data)!==r.data.sha256)throw stale();
 const x=parsed.data;if(x.tenantId!==a.tenantId||x.actorId!==a.userId||x.membershipId!==mid||x.serviceId!==serviceId||x.requestId!==requestId)throw missing();
 const {actorId:_,membershipId:__,...view}=x;return view;
}
function registerChurchFollowupBatch(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:16384};
 const path=base+'/manager/:id/batch';
 function manager(r:unknown){const c=(r as {tenantContext?:{viaPlatformRole?:boolean;membershipRole?:string}}).tenantContext;
  if(!c||c.viaPlatformRole||!['owner','admin','member'].includes(c.membershipRole??'')||!hasManagerAccess(r))throw missing();return auth(r);}
 app.post(path+'/review',opts,async(r,reply)=>{try{const a=manager(r),{id:serviceId}=keys.parse(r.params),d=batchDraft.parse(r.body);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await batchMembership(tx,a);const v=await batchBasis(tx,a,serviceId,d);
    return {tenantId:a.tenantId,serviceId,archiveId:v.archive.id,digest:v.digest,rows:v.view};});
 }catch(e){return fail(reply,e);}});
 app.post(path+'/confirm',opts,async(r,reply)=>{try{const a=manager(r),{id:serviceId}=keys.parse(r.params),c=batchCommand.parse(r.body);
  const out=await db.transaction(async tx=>{await lock(tx,a.tenantId);const mid=await batchMembership(tx,a),prior=await batchSaved(tx,a,serviceId,c.requestId,mid),commandHash=hashBatch(c);
   if(prior){if(prior.commandHash!==commandHash)throw stale();return prior;}
   const v=await batchBasis(tx,a,serviceId,c);if(v.digest!==c.digest)throw stale();const rows:z.infer<typeof batchRow>[]=[];
   for(const x of v.rows){
    await enforceChurchFollowupCreate({tx,tenantId:a.tenantId,slug,kind:'church_service_followup',next:{status:'assigned',data:x.data},badState:m=>new Refusal(409,m),notFound:missing});
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:church_service_followup',title:x.title,status:'assigned',data:x.data,createdByUserId:a.userId}).returning({id:items.id,version:items.version});
    if(!row||row.version!==1)throw stale();rows.push({id:row.id,title:x.title,team:x.team,due:x.due,ownerId:x.ownerId,ownerName:x.ownerName,version:1});
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:'industry_v1:church_service_followup',entityId:row.id,metadata:{moduleSlug:slug,status:'assigned',requestId:c.requestId}});
   }
   const fact=batchReceipt.parse({tenantId:a.tenantId,serviceId,archiveId:c.archiveId,requestId:c.requestId,actorId:a.userId,membershipId:mid,digest:c.digest,commandHash,rows});
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,title:'Native after-action batch receipt',status:'recorded',createdByUserId:a.userId,
    data:{serviceId,requestId:c.requestId,payload:JSON.stringify(fact),sha256:hashBatch(fact)}});
   const saved=await batchSaved(tx,a,serviceId,c.requestId,mid);if(!saved)throw stale();return saved;
  });return out;
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt/:requestId',opts,async(r,reply)=>{try{const a=manager(r),p=keys.extend({requestId:id}).parse(r.params);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);const mid=await batchMembership(tx,a);const v=await batchSaved(tx,a,p.id,p.requestId,mid);if(!v)throw missing();return v;});
 }catch(e){return fail(reply,e);}});
}
