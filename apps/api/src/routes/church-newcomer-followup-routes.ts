import type { FastifyInstance,FastifyReply } from 'fastify';
import {createHash} from 'node:crypto';
import { and,asc,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { activeChurchNewcomerOwner,newcomerScope,enforceChurchNewcomerIntake,intakeTitle } from '../lib/industry/church-newcomer-intake.js';

import {churchContract} from '../lib/industry/church.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/newcomer-followups';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid();
const keys=z.object({id});
const mutation=z.object({action:z.enum(['acknowledge','complete']),expectedVersion:z.number().int().positive().max(2_147_483_646)}).strict();
const reassign=z.object({expectedVersion:z.number().int().positive().max(2_147_483_646),expectedOwnerUserId:id,nextOwnerUserId:id,
  requestId:id,reason:z.enum(['owner-unavailable','staffing-change']),confirmed:z.literal(true)}).strict();
const validDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;});
const dueChange=z.object({expectedVersion:z.number().int().positive().max(2147483646),expectedOwnerUserId:id,expectedDue:validDay,due:validDay,
 requestId:id,reason:z.enum(['staffing-capacity','internal-dependency','planning-correction']),confirmed:z.literal(true)}).strict();
const blockerKind='industry_v1:church_newcomer_operational_blocker';
const blockerReason=z.enum(['internal-material-unavailable','staff-coordination-needed','internal-record-clarification']);
const resolveReason=z.enum(['internal-material-ready','staff-coordination-complete','internal-record-clarified']);
const openBlocker=z.object({expectedVersion:z.number().int().positive().max(2147483646),requestId:id,reason:blockerReason,confirmed:z.literal(true)}).strict();
const clearBlocker=openBlocker.omit({reason:true}).extend({blockerId:id,ownerId:id,reason:resolveReason}).strict();
const optoutKind='industry_v1:church_newcomer_optout_receipt';
const optoutCommand=z.object({requestId:id,expectedVersion:z.number().int().positive().max(2_147_483_646),explicitRequestConfirmed:z.literal(true)}).strict();
const optoutRead=z.object({requestId:id.optional()}).strict();
const optoutEvidence=z.object({intakeId:id,requestId:id,fromVersion:z.number().int().positive().max(2_147_483_646),
 resultVersion:z.number().int().positive(),actorRole:z.enum(['assigned-owner','coordinator']),recordedAt:z.string().refine(value=>Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No newcomer follow-up is available to this account.');
const stale=()=>new Refusal(409,'This intake or follow-up changed. Refresh before taking another action.');
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required internal follow-up action fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  if(!await activeChurchNewcomerOwner(tx,actor.tenantId,{id:actor.userId}))throw missing();
}
const scope=(actor:Actor)=>[...newcomerScope(actor.tenantId),
  sql`(${items.data} ->> 'ownerUserId') = ${actor.userId}`];
function blockerView(row:typeof items.$inferSelect){
  const d=row.data;
  if(!d.internalBlockerId)return {};
  return {blocker:{id:d.internalBlockerId,reason:d.internalBlockerReason,state:d.internalBlockerState,
    resolutionId:d.internalBlockerResolutionId||null,resolutionReason:d.internalBlockerResolutionReason||null}};
}
function task(row:typeof items.$inferSelect) {
  return {id:row.id,reference:row.data.reference,alias:row.data.contact==='opted-out'?null:row.data.alias,status:row.status,version:row.version,visitDate:row.data.visitDate,due:row.data.due,contact:row.data.contact,
    acknowledgedAt:row.data.acknowledgedAt||null,completedAt:row.data.completedAt||null,
    blockerEligible:!row.data.alias&&row.status==='acknowledged',...blockerView(row)};
}
export async function registerChurchNewcomerFollowupRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const access=async(request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization newcomer follow-ups are unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:4096};

  app.post(base+'/owner-lookup',{...opts,bodyLimit:1024,
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext;
      if(!context||context.viaPlatformRole||!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must verify the internal owner.');
      const {email}=z.object({email:z.string().trim().max(254).email().transform(value=>value.toLowerCase())}).strict().parse(request.body);
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const found=await activeChurchNewcomerOwner(tx,actor.tenantId,{email});
        if(!found)throw new Refusal(404,'No exact active internal account was found for this organization.');
        return {id:found.id,name:found.name.includes('@')?'Verified organization member':found.name};
      });
    }catch(e){return fail(reply,e);}
  });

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

  app.post(base+'/:id/reassign',{...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext;
      if(!context||context.viaPlatformRole||!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must review an internal reassignment.');
      const actor=auth(request),{id}=keys.parse(request.params),input=reassign.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const namespace=[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
          eq(items.itemType,'industry_v1:church_newcomer_reassignment'),isNull(items.deletedAt)];
        const [prior]=await tx.select().from(items).where(and(...namespace,eq(items.createdByUserId,actor.userId),
          sql`(${items.data} ->> 'requestId') = ${input.requestId}`)).limit(1);
        const receipt=(row:typeof items.$inferSelect)=>({id:row.id,fromVersion:row.data.expectedVersion,resultVersion:row.data.resultVersion,
          recordedAt:row.createdAt.toISOString()});
        if(prior){
          if(prior.data.intakeId!==id||Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw stale();
          return {created:false,receipt:receipt(prior)};
        }
        const [row]=await tx.select().from(items).where(and(...newcomerScope(actor.tenantId),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        if(row.version!==input.expectedVersion||row.data.ownerUserId!==input.expectedOwnerUserId)throw stale();
        if(row.status!=='assigned'||row.data.alias||row.data.acknowledgedAt||row.data.completedAt)
          throw new Refusal(409,'Only an unopened intake with no alias can be reassigned here.');
        if(input.expectedOwnerUserId===input.nextOwnerUserId)
          throw new Refusal(409,'Choose a different verified internal account.');
        if(!await activeChurchNewcomerOwner(tx,actor.tenantId,{id:input.nextOwnerUserId}))throw missing();
        const [next]=await tx.update(items).set({version:row.version+1,updatedAt:new Date(),data:{...row.data,ownerUserId:input.nextOwnerUserId}})
          .where(and(...newcomerScope(actor.tenantId),eq(items.id,id),eq(items.version,row.version),eq(items.status,'assigned'))).returning();
        if(!next)throw stale();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_newcomer_reassignment',title:'Private internal owner transfer',status:'recorded',
          data:{intakeId:id,...input,resultVersion:next.version}}).returning();
        return {created:true,receipt:receipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });

  // The coordinator workload is contact-free. Existing private alias-bearing
  // records may be counted/reviewed, but cannot use the new handoff.
  const coordinatorOpts={...opts,preHandler:[requireTenantMember,access,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  function coordinator(request:unknown){
    const r=request as {tenantContext?:{viaPlatformRole?:boolean;membershipRole?:string;status?:string};authTokenFingerprint?:string};
    if(!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!r.authTokenFingerprint||
      !['owner','admin','member'].includes(r.tenantContext.membershipRole??'')||!hasManagerAccess(request))
      throw new Refusal(403,'A Church Ops coordinator must review this workload.');
    return auth(request);
  }
  // Batch anonymous adult intake from the same service/date. No alias,
  // companion data, consent inference or outreach is accepted.
  const intakeBatchKind='industry_v1:church_newcomer_intake_batch';
  const intakePlan=z.object({ownerUserId:id,visitDate:validDay,due:validDay,references:z.array(z.string().trim().toUpperCase().regex(/^VC-[A-Z0-9]{6,20}$/)).min(2).max(12),adultReferencesReviewed:z.literal(true)}).strict()
    .refine(p=>p.due>=p.visitDate&&new Set(p.references).size===p.references.length);
  const intakeConfirm=z.object({plan:intakePlan,digest:z.string().regex(/^[0-9a-f]{64}$/),requestId:id,confirmed:z.literal(true)}).strict();
  const intakeHash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  async function pinnedMember(tx:Tx,a:Actor,userId:string){
    const rows=await tx.select({membershipId:tenantUsers.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
      eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(rows.length!==1)throw missing();return rows[0];
  }
  async function reviewIntakes(tx:Tx,a:Actor,p:z.infer<typeof intakePlan>,memberId:string){
    const owner=await pinnedMember(tx,a,p.ownerUserId),entries=[];
    for(const reference of p.references){
      const data=churchContract.church_newcomer_intake.parse({reference,alias:'',visitDate:p.visitDate,due:p.due,ownerUserId:p.ownerUserId,contact:'not-recorded'});
      await enforceChurchNewcomerIntake({tx,tenantId:a.tenantId,slug,kind:'church_newcomer_intake',title:intakeTitle,next:{status:'assigned',data},badState:()=>stale(),notFound:missing});
      entries.push(data);
    }
    const facts={ownerUserId:p.ownerUserId,ownerName:owner.name.includes('@')?'Verified internal staff member':owner.name,visitDate:p.visitDate,due:p.due,references:p.references};
    return {entries,facts,digest:intakeHash([a.tenantId,a.userId,memberId,owner.membershipId,p,facts])};
  }
  app.post(base+'/coordinator/intake-batch/review',coordinatorOpts,async(req,reply)=>{try{
    const a=coordinator(req),p=intakePlan.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await pinnedMember(tx,a,a.userId);const checked=await reviewIntakes(tx,a,p,m.membershipId);return {facts:checked.facts,digest:checked.digest};});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/coordinator/intake-batch/confirm',coordinatorOpts,async(req,reply)=>{try{
    const a=coordinator(req),p=intakeConfirm.parse(req.body);return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const m=await pinnedMember(tx,a,a.userId),hash=intakeHash(p);
      const owner=await pinnedMember(tx,a,p.plan.ownerUserId);
      const prior=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,intakeBatchKind),isNull(items.deletedAt),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==a.userId||prior[0].data.membershipId!==m.membershipId||prior[0].data.ownerMembershipId!==owner.membershipId||prior[0].data.hash!==hash)throw stale();return JSON.parse(String(prior[0].data.result));}
      const checked=await reviewIntakes(tx,a,p.plan,m.membershipId);if(checked.digest!==p.digest)throw stale();
      const inserted=await tx.insert(items).values(checked.entries.map(data=>({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:church_newcomer_intake',title:intakeTitle,status:'assigned',createdByUserId:a.userId,data}))).returning({id:items.id,version:items.version,data:items.data});
      if(inserted.length!==p.plan.references.length)throw stale();
      const result={requestId:p.requestId,ownerUserId:p.plan.ownerUserId,visitDate:p.plan.visitDate,due:p.plan.due,intakes:inserted.map(row=>({id:row.id,version:row.version,reference:row.data.reference}))};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:intakeBatchKind,title:'Reviewed private adult intake batch',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,membershipId:m.membershipId,ownerMembershipId:owner.membershipId,hash,result:JSON.stringify(result)}});
      // No activity-feed entry with newcomer references, no outbound notification.
      return result;
    });
  }catch(e){return fail(reply,e);}});
  const handoffKind='industry_v1:church_newcomer_acknowledged_handoff';
  const handoffNamespace=(actor:Actor)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,handoffKind),
    eq(items.status,'recorded'),isNull(items.deletedAt)];
  const handoffReceipt=(row:typeof items.$inferSelect)=>({id:row.id,intakeId:row.data.intakeId,requestId:row.data.requestId,
    fromVersion:row.data.expectedVersion,resultVersion:row.data.resultVersion,previousOwner:row.data.expectedOwnerUserId,
    nextOwner:row.data.nextOwnerUserId,previousAcknowledgedAt:row.data.previousAcknowledgedAt,due:row.data.due,
    contact:row.data.contact,reason:row.data.reason,recordedAt:row.createdAt.toISOString()});
  app.get(base+'/coordinator/workload',coordinatorOpts,async(request,reply)=>{
    try{
      const actor=coordinator(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...newcomerScope(actor.tenantId),inArray(items.status,['assigned','acknowledged'])))
          .orderBy(asc(sql`${items.data}->>'due'`),asc(items.id)).limit(201);
        const owners=new Map<string,Awaited<ReturnType<typeof activeChurchNewcomerOwner>>>();
        const tasks=[];
        for(const row of rows.slice(0,200)){
          const ownerId=String(row.data.ownerUserId);
          if(!owners.has(ownerId))owners.set(ownerId,await activeChurchNewcomerOwner(tx,actor.tenantId,{id:ownerId}));
          const owner=owners.get(ownerId);
          tasks.push({id:row.id,reference:row.data.reference,version:row.version,status:row.status,due:row.data.due,
            contact:row.data.contact,ownerId,ownerAvailable:!!owner,ownerName:owner?(owner.name.includes('@')?'Verified organization member':owner.name):'Unavailable internal account',
            rescheduleEligible:!!owner&&!row.data.alias&&!row.data.completedAt&&validDay.safeParse(row.data.due).success,
            handoffEligible:row.status==='acknowledged'&&row.data.internalBlockerState!=='open'&&!row.data.alias&&typeof row.data.acknowledgedAt==='string'&&!row.data.completedAt,...blockerView(row)});
        }
        return {tasks,asOf:new Date().toISOString().slice(0,10),truncated:rows.length>200};
      });
    }catch(e){return fail(reply,e);}
  });
  const dueKind='industry_v1:church_newcomer_due_change',dueScope=(actor:Actor)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,dueKind),eq(items.status,'recorded'),isNull(items.deletedAt),eq(items.createdByUserId,actor.userId)];
  const dueReceipt=(row:typeof items.$inferSelect)=>({id:row.id,intakeId:row.data.intakeId,requestId:row.data.requestId,fromVersion:row.data.expectedVersion,
    resultVersion:row.data.resultVersion,ownerId:row.data.expectedOwnerUserId,previousDue:row.data.expectedDue,due:row.data.due,
    reason:row.data.reason,recordedAt:row.createdAt.toISOString()});
  app.get(base+'/coordinator/:id/due-date',coordinatorOpts,async(request,reply)=>{
    try{const actor=coordinator(request),{id}=keys.parse(request.params),{requestId}=z.object({requestId:z.string().uuid()}).strict().parse(request.query);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...dueScope(actor),sql`${items.data}->>'intakeId'=${id}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
        if(rows.length!==1)throw missing();return {receipt:dueReceipt(rows[0])};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/coordinator/:id/due-date',coordinatorOpts,async(request,reply)=>{
    try{const actor=coordinator(request),{id}=keys.parse(request.params),input=dueChange.parse(request.body);
      const result=await db.transaction(async tx=>{await lock(tx,actor.tenantId);await member(tx,actor);
        const prior=await tx.select().from(items).where(and(...dueScope(actor),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
        if(prior.length){if(prior.length!==1||prior[0].data.intakeId!==id||Object.entries(input).some(([key,value])=>prior[0].data[key]!==value))throw stale();
          return {created:false,receipt:dueReceipt(prior[0])};}
        const [row]=await tx.select().from(items).where(and(...newcomerScope(actor.tenantId),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        if(row.version!==input.expectedVersion||row.data.ownerUserId!==input.expectedOwnerUserId||row.data.due!==input.expectedDue||
          !['assigned','acknowledged'].includes(row.status)||row.data.alias||row.data.completedAt||!validDay.safeParse(row.data.visitDate).success||
          !await activeChurchNewcomerOwner(tx,actor.tenantId,{id:input.expectedOwnerUserId}))throw stale();
        const now=new Date(),today=now.toISOString().slice(0,10),latest=new Date(now.getTime()+90*86400000).toISOString().slice(0,10);
        if(input.due===input.expectedDue||input.due<today||input.due>latest||input.due<String(row.data.visitDate))
          throw new Refusal(409,'Choose a different internal due date from today through the next 90 days, not before the recorded visit.');
        const [saved]=await tx.update(items).set({data:{...row.data,due:input.due},version:row.version+1,updatedAt:now})
          .where(and(...newcomerScope(actor.tenantId),eq(items.id,id),eq(items.version,row.version),eq(items.status,row.status))).returning();
        if(!saved)throw stale();
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:dueKind,status:'recorded',
          title:'Internal newcomer due date revision',data:{intakeId:id,...input,resultVersion:saved.version}}).returning();
        return {created:true,receipt:dueReceipt(receipt)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/coordinator/:id/acknowledged-handoff',coordinatorOpts,async(request,reply)=>{
    try{
      const actor=coordinator(request),{id}=keys.parse(request.params);
      const {requestId}=z.object({requestId:z.string().uuid()}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...handoffNamespace(actor),eq(items.createdByUserId,actor.userId),
          sql`${items.data}->>'intakeId'=${id}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
        if(rows.length!==1)throw missing();
        return {receipt:handoffReceipt(rows[0])};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/coordinator/:id/acknowledged-handoff',coordinatorOpts,async(request,reply)=>{
    try{
      const actor=coordinator(request),{id}=keys.parse(request.params),input=reassign.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const previous=await tx.select().from(items).where(and(...handoffNamespace(actor),eq(items.createdByUserId,actor.userId),
          sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
        if(previous.length){
          if(previous.length!==1||previous[0].data.intakeId!==id||Object.entries(input).some(([key,value])=>previous[0].data[key]!==value))throw stale();
          return {created:false,receipt:handoffReceipt(previous[0])};
        }
        const [row]=await tx.select().from(items).where(and(...newcomerScope(actor.tenantId),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        if(row.version!==input.expectedVersion||row.data.ownerUserId!==input.expectedOwnerUserId)throw stale();
        if(row.status!=='acknowledged'||row.data.internalBlockerState==='open'||row.data.alias||typeof row.data.acknowledgedAt!=='string'||
          !Number.isFinite(Date.parse(row.data.acknowledgedAt))||row.data.completedAt)
          throw new Refusal(409,'Only an acknowledged alias-free unfinished task can be transferred here.');
        if(input.nextOwnerUserId===input.expectedOwnerUserId)throw new Refusal(409,'Choose a different verified internal account.');
        if(!await activeChurchNewcomerOwner(tx,actor.tenantId,{id:input.nextOwnerUserId}))throw missing();
        const data:typeof row.data={...row.data,ownerUserId:input.nextOwnerUserId};
        delete data.acknowledgedAt;
        const [next]=await tx.update(items).set({status:'assigned',version:row.version+1,updatedAt:new Date(),data})
          .where(and(...newcomerScope(actor.tenantId),eq(items.id,id),eq(items.version,row.version),eq(items.status,'acknowledged'))).returning();
        if(!next)throw stale();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
          itemType:handoffKind,status:'recorded',title:'Acknowledged internal follow-up handoff',
          data:{intakeId:id,...input,resultVersion:next.version,previousAcknowledgedAt:row.data.acknowledgedAt,due:row.data.due,contact:row.data.contact}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_newcomer_acknowledged_handoff',
          entityType:handoffKind,entityId:saved.id,metadata:{moduleSlug:slug,resultVersion:next.version}});
        return {created:true,receipt:handoffReceipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });

  // An exact assigned owner can only record an explicit request to suppress
  // contact; the existing coordinator permission supports the same one-way
  // action. No contact, alias or narrative is accepted in the command/receipt.
  for(const manager of [false,true]){
    const path=base+(manager?'/coordinator':'')+'/:id/opt-out';
    const options=manager?{...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]}:opts;
    async function verify(tx:Tx,request:unknown,actor:Actor,id:string){
      const r=request as {tenantContext?:{viaPlatformRole?:boolean;membershipRole?:string;status?:string};authTokenFingerprint?:string};
      if(!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!r.authTokenFingerprint||
        !['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
      if(manager&&!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must verify the exact opt-out.');
      await member(tx,actor);
      const [row]=await tx.select().from(items).where(and(...(manager?newcomerScope(actor.tenantId):scope(actor)),eq(items.id,id))).limit(1);
      if(!row)throw missing();
      return row;
    }
    const receiptScope=(actor:Actor,id:string)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,optoutKind),
      eq(items.status,'recorded'),isNull(items.deletedAt),sql`(${items.data}->>'intakeId')=${id}`];
    function result(row:typeof items.$inferSelect,record:typeof items.$inferSelect){
      const parsed=optoutEvidence.safeParse(record.data);
      if(!parsed.success||parsed.data.intakeId!==row.id||parsed.data.resultVersion!==parsed.data.fromVersion+1||
        row.version<parsed.data.resultVersion||row.data.contact!=='opted-out')throw stale();
      return {receipt:{id:record.id,...parsed.data},currentVersion:row.version,...(!manager?{task:task(row)}:{})};
    }
    app.get(path,options,async(request,reply)=>{
      try{
        const actor=auth(request),{id}=keys.parse(request.params),query=optoutRead.parse(request.query);
        return await db.transaction(async tx=>{
          await lock(tx,actor.tenantId);const row=await verify(tx,request,actor,id);
          const namespace=receiptScope(actor,id);
          if(query.requestId)namespace.push(sql`(${items.data}->>'requestId')=${query.requestId}`);
          if(!manager||query.requestId)namespace.push(eq(items.createdByUserId,actor.userId));
          const records=await tx.select().from(items).where(and(...namespace)).limit(2);
          if(records.length!==1)throw missing();
          return result(row,records[0]);
        });
      }catch(e){return fail(reply,e);}
    });
    app.post(path,options,async(request,reply)=>{
      try{
        const actor=auth(request),{id}=keys.parse(request.params),command=optoutCommand.parse(request.body);
        const saved=await db.transaction(async tx=>{
          await lock(tx,actor.tenantId);const row=await verify(tx,request,actor,id);
          const receipts=await tx.select().from(items).where(and(...receiptScope(actor,id))).limit(2);
          if(receipts.length>1)throw stale();
          if(receipts.length===1){
            const prior=receipts[0],parsed=optoutEvidence.safeParse(prior.data);
            if(!parsed.success||prior.createdByUserId!==actor.userId||parsed.data.actorRole!==(manager?'coordinator':'assigned-owner')||
              parsed.data.requestId!==command.requestId||parsed.data.fromVersion!==command.expectedVersion)throw stale();
            return {created:false,body:result(row,prior)};
          }
          if(row.version!==command.expectedVersion||row.data.contact!=='not-recorded'||!['assigned','acknowledged','completed'].includes(row.status))throw stale();
          const time=new Date(),nextData={...row.data,contact:'opted-out'};
          const [next]=await tx.update(items).set({version:row.version+1,updatedAt:time,data:nextData}).where(and(...newcomerScope(actor.tenantId),eq(items.id,id),eq(items.version,row.version))).returning();
          if(!next)throw stale();
          const data=optoutEvidence.parse({intakeId:id,requestId:command.requestId,fromVersion:row.version,resultVersion:next.version,
            actorRole:manager?'coordinator':'assigned-owner',recordedAt:time.toISOString()});
          const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:optoutKind,status:'recorded',
            createdByUserId:actor.userId,title:'Private internal opt-out receipt',data}).returning();
          await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_newcomer_opt_out_recorded',
            entityType:optoutKind,entityId:receipt.id,metadata:{moduleSlug:slug,resultVersion:next.version}});
          return {created:true,body:result(next,receipt)};
        });
        return reply.code(saved.created?201:200).send(saved.body);
      }catch(e){return fail(reply,e);}
    });
  }

  // Acknowledged anonymous internal work can be blocked until a different
  // coordinator verifies an operational dependency. No person/contact data.
  for(const manager of [false,true]){
    const path=manager?base+'/coordinator/:id/resolve-blocker':base+'/:id/blocker';
    app.post(path,manager?coordinatorOpts:opts,async(request,reply)=>{
      try{
        const actor=manager?coordinator(request):auth(request),{id:taskId}=keys.parse(request.params);
        const input=manager?clearBlocker.parse(request.body):openBlocker.parse(request.body);
        const context=request as {tenantContext?:{viaPlatformRole?:boolean;status?:string;membershipRole?:string};authTokenFingerprint?:string};
        if(!context.authTokenFingerprint||context.tenantContext?.viaPlatformRole||context.tenantContext?.status!=='active'||
          !['owner','admin','member'].includes(context.tenantContext?.membershipRole??''))throw missing();
        return await db.transaction(async tx=>{
          await lock(tx,actor.tenantId);await member(tx,actor);
          const [row]=await tx.select().from(items).where(and(...(manager?newcomerScope(actor.tenantId):scope(actor)),eq(items.id,taskId))).limit(1);
          if(!row||row.data.alias)throw missing();
          if(manager&&row.data.ownerUserId===actor.userId)throw new Refusal(409,'A different coordinator must clear this work blocker.');
          const namespace=[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,blockerKind),isNull(items.deletedAt)];
          const original=(record:typeof items.$inferSelect)=>({id:record.id,taskId:record.data.taskId,requestId:record.data.requestId,
            action:record.data.action,reason:record.data.reason,resultVersion:record.data.resultVersion,blockerId:record.data.blockerId});
          const [prior]=await tx.select().from(items).where(and(...namespace,eq(items.createdByUserId,actor.userId),
            sql`${items.data}->>'requestId'=${input.requestId}`)).limit(1);
          if(prior){
            if(prior.data.taskId!==taskId||prior.data.action!==(manager?'resolve':'open')||
              !Object.entries(input).every(([key,value])=>prior.data[key]===value))throw stale();
            return {receipt:original(prior),...(!manager?{task:task(row)}:{})};
          }
          if(row.version!==input.expectedVersion||row.status!=='acknowledged'||!row.data.acknowledgedAt||row.data.completedAt)throw stale();
          if(manager){
            if(!('blockerId' in input)||row.data.ownerUserId!==input.ownerId||row.data.internalBlockerState!=='open'||row.data.internalBlockerId!==input.blockerId)throw stale();
            const [source]=await tx.select().from(items).where(and(...namespace,eq(items.id,input.blockerId),eq(items.status,'recorded'))).limit(1);
            if(!source||source.data.taskId!==taskId||source.data.action!=='open'||source.data.ownerId!==input.ownerId||
              source.data.reason!==row.data.internalBlockerReason||Number(source.data.resultVersion)>row.version)throw stale();
            const correspond={ 'internal-material-unavailable':'internal-material-ready','staff-coordination-needed':'staff-coordination-complete',
              'internal-record-clarification':'internal-record-clarified'} as const;
            if(correspond[source.data.reason as keyof typeof correspond]!==input.reason)throw stale();
          }else if(row.data.internalBlockerState==='open')throw stale();
          const now=new Date();
          const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
            itemType:blockerKind,title:'Anonymous internal work dependency',status:'recorded',
            data:{...input,taskId,action:manager?'resolve':'open',ownerId:row.data.ownerUserId,resultVersion:row.version+1,
              previousBlockerId:row.data.internalBlockerId||null}}).returning();
          const data=manager?{...row.data,internalBlockerState:'resolved',internalBlockerResolutionId:saved.id,internalBlockerResolutionReason:input.reason}:
            {...row.data,internalBlockerState:'open',internalBlockerId:saved.id,internalBlockerReason:input.reason,
              internalBlockerResolutionId:null,internalBlockerResolutionReason:null};
          const [updated]=await tx.update(items).set({data,version:row.version+1,updatedAt:now}).where(and(...newcomerScope(actor.tenantId),
            eq(items.id,taskId),eq(items.version,row.version))).returning();
          if(!updated)throw stale();
          return {receipt:original(saved),...(!manager?{task:task(updated)}:{})};
        });
      }catch(e){return fail(reply,e);}
    });
  }

  app.post(base+'/:id/action',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{id}=keys.parse(request.params),input=mutation.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [row]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        const status=input.action==='acknowledge'?'acknowledged':'completed',from=input.action==='acknowledge'?'assigned':'acknowledged';
        if(row.status===status&&row.version===input.expectedVersion+1)return {task:task(row)};
        if(row.version!==input.expectedVersion||row.status!==from||input.action==='complete'&&row.data.internalBlockerState==='open')throw stale();
        const now=new Date();
        const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:now,data:{...row.data,
          [input.action==='acknowledge'?'acknowledgedAt':'completedAt']:now.toISOString(),
        }}).where(and(...scope(actor),eq(items.id,id))).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_newcomer_followup_'+status,
          entityType:saved.itemType,entityId:id,metadata:{moduleSlug:slug,status,version:saved.version}});
        return {task:task(saved)};
      });
    } catch(e){return fail(reply,e);}
  });
}
