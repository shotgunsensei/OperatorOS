import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,desc,eq,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchContract } from '../lib/industry/church.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { enforceChurchOutageAgainstReservation } from '../lib/industry/church-resource-unavailability.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';
import { churchCivilInstants } from '@operatoros/sdk/church-campus-civil';
import { churchResourceWindow } from '@operatoros/sdk/church-resource-window';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/free-events-readiness';
const kind='church_free_event_operational_release',reserveKind='church_free_event_opening_reserve_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const params=z.object({eventId:uuid});
const review=z.object({eventVersion:version,roomReservationId:uuid,roomReservationVersion:version,
  serviceId:uuid,serviceVersion:version,coverageId:uuid,coverageVersion:version,
  durationMinutes:z.number().int().min(15).max(480),verifiedSeatLimit:z.number().int().min(1).max(200),
  deskPlan:z.enum(['primary-ready','alternate-desk-verified']),adultLeadVerified:z.literal(true),seatLimitVerified:z.literal(true),
}).strict();
const release=review.extend({expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
const reserve=z.object({releaseId:uuid,coverageVersion:version,candidateId:uuid,candidateVersion:version,
  reportedUnavailable:z.literal(true),adultReserveVerified:z.literal(true)}).strict();
const reserveConfirm=reserve.extend({expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
type Reserve=z.infer<typeof reserve>;
type Plan=z.infer<typeof review>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No internal event readiness is available.');
const blocked=(message:string)=>new Refusal(409,message);
const stale=()=>blocked('The event or exact planning evidence changed. Review it again.');
const eventField=sql<string>`${items.data} ->> 'eventId'`;
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function get(tx:Tx,tenantId:string,kind:string,id:string){
  const [row]=await tx.select().from(items).where(and(...churchScope(tenantId,kind),eq(items.id,id))).limit(1);
  return row;
}
async function check(tx:Tx,who:Actor,eventId:string,input:Plan,now=Date.now(),reserveVolunteer?:Row){
  const tenant=who.tenantId;
  const event=await get(tx,tenant,'church_free_event',eventId);
  if(!event)throw missing();
  if(!['open','closed'].includes(event.status)||event.version!==input.eventVersion)throw stale();
  const seats=Number(event.data.capacity);
  if(!Number.isInteger(seats)||seats<1||seats>input.verifiedSeatLimit)
    throw blocked('The recorded seat limit is lower than the event’s configured seat count. No exception can waive this.');
  const room=await get(tx,tenant,'resource_reservation',input.roomReservationId);
  if(!room)throw missing();
  if(room.status!=='approved'||room.version!==input.roomReservationVersion)throw blocked('Select the exact currently approved room reservation.');
  const asset=await get(tx,tenant,'church_resource',String(room.data.resourceId));
  if(!asset)throw missing();
  const campusId=asset.data.campusId,zone=asset.data.campusTimeZone;
  if(asset.status!=='active'||asset.data.category!=='room'||typeof zone!=='string'||typeof campusId!=='string')
    throw blocked('Readiness requires an active room pinned to a verified campus clock.');
  if(asset.data.location!==event.data.location)throw blocked('The event location does not match the approved room location.');
  const campus=await get(tx,tenant,'church_campus',campusId);
  if(!campus||campus.status!=='active'||campus.data.timeZone!==zone)throw stale();
  const [start,...ambiguous]=churchCivilInstants(String(event.data.date),String(event.data.time),zone);
  if(!Number.isFinite(start)||ambiguous.length)throw blocked('The event time must be unambiguous on the campus clock.');
  const finish=start+input.durationMinutes*60_000;
  if(now>=finish)throw blocked('This event window is already over.');
  let booking;
  try{booking=churchResourceWindow(room.data,zone);}
  catch{throw blocked('The full room booking window could not be verified.');}
  if(booking.useStart>start||booking.useEnd<finish)throw blocked('The approved room use window does not cover the whole event.');
  await enforceChurchOutageAgainstReservation({tx,tenantId:tenant,resourceId:asset.id,booking,badState:blocked});
  const service=await get(tx,tenant,'service',input.serviceId),coverage=await get(tx,tenant,'coverage',input.coverageId);
  if(!service||!coverage)throw missing();
  if(service.status!=='planned'||service.version!==input.serviceVersion||service.data.recurringCampusId!==campus.id||
    coverage.data.serviceId!==service.id||coverage.status!=='confirmed'||coverage.version!==input.coverageVersion)
    throw blocked('Select an exact confirmed opening duty on the linked planned service at this campus.');
  const window=churchVolunteerWindow(service.data,zone);
  if(!window?.duration||window.instant>start||window.instant+window.duration<finish)
    throw blocked('The confirmed opening duty’s service window does not cover the whole event.');
  // Check the existing admission invariants without any write, event join or assignment change.
  if(reserveVolunteer&&(!coverage.data.qualificationCode||!coverage.data.volunteerId||coverage.data.volunteerId===reserveVolunteer.id))
    throw blocked('This exact reserve requires a different active adult and an explicit opening-duty qualification.');
  const replacementData=reserveVolunteer?{...coverage.data,volunteerId:reserveVolunteer.id,assignment:reserveVolunteer.title}:null;
  await enforceChurchScheduling({tx,tenantId:tenant,slug,kind:'coverage',
    next:replacementData?{status:'assigned',data:replacementData}:coverage,badState:blocked,notFound:missing});

  const checks={
    eventId:event.id,eventTitle:event.title,eventVersion:event.version,campus:campus.title,campusId:campus.id,campusVersion:campus.version,
    timeZone:zone,eventStartsAt:new Date(start).toISOString(),eventEndsAt:new Date(finish).toISOString(),seats,
    limit:input.verifiedSeatLimit,room:asset.title,roomId:asset.id,roomVersion:asset.version,reservationId:room.id,reservationVersion:room.version,
    serviceId:service.id,serviceVersion:service.version,coverageId:coverage.id,coverageVersion:coverage.version,openingDuty:coverage.title,
    deskPlan:input.deskPlan,
  };
  return {checks,stateDigest:hash([tenant,input,checks]),coverage,replacementData};
}
function recorded(row:Row){
  const facts=String(row.data.facts),plan=String(row.data.plan);
  if(hash([facts,plan])!==row.data.archiveDigest)throw blocked('The internal readiness record needs review.');
  return {id:row.id,recordedAt:row.createdAt,checks:JSON.parse(facts),plan:review.parse(JSON.parse(plan)),stateDigest:row.data.stateDigest};
}
async function latestRelease(tx:Tx,tenantId:string,eventId:string){
  const [row]=await tx.select().from(items).where(and(...churchScope(tenantId,kind),eq(eventField,eventId),eq(items.status,'recorded')))
    .orderBy(desc(sql`(${items.data} ->> 'revision')::int`)).limit(1);
  return row;
}
async function exactReserve(tx:Tx,who:Actor,eventId:string,input:Reserve){
  const latest=await latestRelease(tx,who.tenantId,eventId);
  if(!latest&&!await get(tx,who.tenantId,'church_free_event',eventId))throw missing();
  if(!latest||latest.id!==input.releaseId)throw stale();
  const original=recorded(latest);
  if(original.plan.coverageVersion!==input.coverageVersion)throw stale();
  const candidate=await get(tx,who.tenantId,'volunteer',input.candidateId);
  if(!candidate)throw missing();
  if(candidate.status!=='active'||candidate.version!==input.candidateVersion)
    throw blocked('The exact adult reserve roster entry changed.');
  const at=Date.now(),result=await check(tx,who,eventId,original.plan,at,candidate);
  if(!result.replacementData||result.stateDigest!==original.stateDigest)throw stale();
  try{churchContract.coverage.validateState({status:'assigned',data:result.replacementData},result.coverage);}
  catch{throw blocked('This confirmed duty cannot be reassigned from its current native state.');}
  if(at>=Date.parse(result.checks.eventStartsAt))throw blocked('Use staffed day-of procedures once the event has started.');
  // This never changes or disregards a recorded arrival. The exact current
  // confirmed role remains immutable to replacement once checked in.
  const [arrived]=await tx.select({id:items.id}).from(items).where(and(...churchScope(who.tenantId,'volunteer_attendance'),
    eq(items.status,'checked_in'),sql`(${items.data} ->> 'coverageId')=${result.coverage.id}`,
    sql`(${items.data} ->> 'coverageVersion')=${String(result.coverage.version)}`)).limit(1);
  if(arrived)throw blocked('A staffed arrival already exists for this exact duty. No reserve replacement was made.');
  const facts={eventId,releaseId:latest.id,coverageId:result.coverage.id,coverageVersion:result.coverage.version,
    eventStartsAt:result.checks.eventStartsAt,eventEndsAt:result.checks.eventEndsAt,timeZone:result.checks.timeZone,
    openingDuty:result.coverage.title,candidateId:candidate.id,candidateVersion:candidate.version,candidateLabel:candidate.title,
    qualificationCode:String(result.coverage.data.qualificationCode),resultState:'assigned-awaiting-confirmation'};
  return {facts,digest:hash([who.tenantId,who.userId,original.stateDigest,input,facts]),
    original:result.coverage,replacementData:result.replacementData};
}
function reserveReceipt(row:Row){
  return {id:row.id,openingDuty:row.data.openingDuty,resultState:'assigned-awaiting-confirmation',
    releaseId:row.data.releaseId,previousCoverageVersion:row.data.previousCoverageVersion,newCoverageVersion:row.data.newCoverageVersion,
    coverageReceiptId:row.data.coverageReceiptId,recordedAt:row.createdAt};
}

export async function registerChurchFreeEventReadinessRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096,
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  function actor(request:unknown):Actor{
    const {tenantContext,user}=request as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean};user:{id:string}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,e:unknown){
    if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
    if(e instanceof z.ZodError)return reply.code(400).send({error:'Select the exact event, room, opening duty and readiness checks.'});
    return reply.code(503).send({error:'The internal readiness result could not be verified; check the latest recorded receipt.'});
  }
  app.post(base+'/:eventId/review',opts,async(request,reply)=>{
    try{
      const who=actor(request),{eventId}=params.parse(request.params),input=review.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const verified=await check(tx,who,eventId,input);
        return {review:{checks:verified.checks,digest:hash([who.userId,verified.stateDigest])}};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/release',opts,async(request,reply)=>{
    try{
      const who=actor(request),{eventId}=params.parse(request.params);
      const {expectedDigest,confirmed,...input}=release.parse(request.body);
      if(!confirmed)throw stale();
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const verified=await check(tx,who,eventId,input);
        if(hash([who.userId,verified.stateDigest])!==expectedDigest)throw stale();
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,kind),eq(eventField,eventId),
          eq(items.status,'recorded'))).orderBy(desc(sql`(${items.data} ->> 'revision')::int`)).limit(1);
        if(prior?.data.stateDigest===verified.stateDigest)return {receipt:recorded(prior)};
        const history=await tx.select({id:items.id}).from(items).where(and(...churchScope(who.tenantId,kind),eq(eventField,eventId))).limit(26);
        if(history.length>=25)throw blocked('This event reached the internal readiness history limit.');
        const facts=JSON.stringify(verified.checks),plan=JSON.stringify(input);
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+kind,title:'Internal free-event operations release',status:'recorded',
          data:{eventId,plan,facts,stateDigest:verified.stateDigest,archiveDigest:hash([facts,plan]),revision:history.length+1},
        }).returning();
        return reply.code(201).send({receipt:recorded(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/:eventId/latest',opts,async(request,reply)=>{
    try{
      const who=actor(request),{eventId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        if(!await get(tx,who.tenantId,'church_free_event',eventId))throw missing();
        const [latest]=await tx.select().from(items).where(and(...churchScope(who.tenantId,kind),eq(eventField,eventId),eq(items.status,'recorded')))
          .orderBy(desc(sql`(${items.data} ->> 'revision')::int`)).limit(1);
        if(!latest)return {receipt:null,current:false};
        const prior=recorded(latest);
        const [reserve]=await tx.select().from(items).where(and(...churchScope(who.tenantId,reserveKind),eq(eventField,eventId),
          sql`(${items.data} ->> 'releaseId')=${latest.id}`)).limit(1);
        const replacementReceipt=reserve?reserveReceipt(reserve):null;
        try{
          const result=await check(tx,who,eventId,prior.plan);
          return {receipt:prior,current:result.stateDigest===prior.stateDigest,replacementReceipt};
        }catch(e){
          if(!(e instanceof Refusal))throw e;
          return {receipt:prior,current:false,reason:e.message,replacementReceipt};
        }
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/reserve/review',opts,async(request,reply)=>{
    try{
      const who=actor(request),{eventId}=params.parse(request.params),input=reserve.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const next=await exactReserve(tx,who,eventId,input);
        return {review:{...next.facts,digest:next.digest}};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/reserve/confirm',opts,async(request,reply)=>{
    try{
      const who=actor(request),{eventId}=params.parse(request.params),{expectedDigest,confirmed,...input}=reserveConfirm.parse(request.body);
      if(!confirmed)throw stale();
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,reserveKind),eq(eventField,eventId),
          sql`(${items.data} ->> 'releaseId')=${input.releaseId}`)).limit(1);
        if(prior){
          if(prior.createdByUserId===who.userId&&prior.data.requestDigest===hash(input)&&prior.data.expectedDigest===expectedDigest)
            return {receipt:reserveReceipt(prior)};
          throw blocked('The exact release already has a different reserve replacement. Review the current duty.');
        }
        const next=await exactReserve(tx,who,eventId,input);
        if(next.digest!==expectedDigest||Date.now()>=Date.parse(next.facts.eventStartsAt))throw stale();
        const [saved]=await tx.update(items).set({status:'assigned',data:next.replacementData,
          version:next.original.version+1,updatedAt:new Date()}).where(and(...churchScope(who.tenantId,'coverage'),
          eq(items.id,next.original.id),eq(items.status,'confirmed'),eq(items.version,next.original.version))
        ).returning({id:items.id,version:items.version});
        if(!saved)throw stale();
        const [coverageReceipt]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:slug,
          itemType:'industry_v1:coverage_receipt',title:next.original.title,status:'recorded',
          data:{coverageId:saved.id,serviceId:next.original.data.serviceId,fromStatus:'confirmed',toStatus:'assigned',
            previous:String(next.original.data.assignment??''),replacement:String(next.replacementData.assignment),
            previousVolunteerId:next.original.data.volunteerId,replacementVolunteerId:input.candidateId,version:saved.version}}).returning({id:items.id});
        const [receipt]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:slug,
          itemType:'industry_v1:'+reserveKind,title:'Internal opening duty reserve assigned',status:'recorded',
          data:{eventId,releaseId:input.releaseId,coverageId:saved.id,openingDuty:next.facts.openingDuty,previousCoverageVersion:next.original.version,
            newCoverageVersion:saved.version,coverageReceiptId:coverageReceipt.id,expectedDigest,requestDigest:hash(input),
            evidence:JSON.stringify(next.facts)}}).returning();
        return reply.code(201).send({receipt:reserveReceipt(receipt)});
      });
    }catch(e){return fail(reply,e);}
  });
}
