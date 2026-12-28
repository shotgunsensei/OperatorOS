import {churchRegistrationSeatCount} from '../lib/industry/church-free-event-seats.js';
import { registerChurchFreeEventReadinessRoutes } from './church-free-event-readiness-routes.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers, users } from '../schema.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/free-events';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const uuid=z.string().uuid();
const requestBase=z.object({eventId:uuid,eventVersion:z.number().int().positive().max(2_147_483_647),requestId:uuid}).strict();
const payload=z.discriminatedUnion('action',[
 requestBase.extend({action:z.literal('register')}),requestBase.extend({action:z.literal('cancel')}),
 requestBase.extend({action:z.literal('register-cohort'),seatCount:z.number().int().min(2).max(6),adultLeadAttested:z.literal(true),confirmed:z.literal(true)}),
 requestBase.extend({action:z.literal('cancel-cohort'),registrationId:uuid,registrationVersion:z.number().int().positive(),expectedStatus:z.enum(['confirmed','waitlisted']),seatCount:z.number().int().min(2).max(6),confirmed:z.literal(true)}),
]);
const params=z.object({eventId:uuid}).strict();
const capacityChangeKind='church_free_event_capacity_increase';
const increase=z.object({eventVersion:z.number().int().positive().max(2_147_483_646),
  expectedCapacity:z.number().int().min(1).max(200),capacity:z.number().int().min(2).max(200),
  requestId:uuid,seatLimitVerified:z.literal(true),confirmed:z.literal(true),
  reason:z.enum(['more-staffed-seats','seating-plan-reviewed','operational-limit-raised'])}).strict();
const remove=z.object({registrationId:uuid,eventVersion:z.number().int().positive().max(2_147_483_647),
  registrationVersion:z.number().int().positive().max(2_147_483_646),expectedStatus:z.enum(['waitlisted','confirmed']),confirmed:z.literal(true)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const field=(key:'eventId'|'requestId')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error { constructor(readonly status:number,message:string){super(message);} }
const missing=()=>new Refusal(404,'No matching organization event or registration was found.');
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required event registration fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  const [row]=await tx.select({membershipId:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
  if(!row)throw missing();return row.membershipId;
}
async function cohortLink(tx:Tx,actor:Actor,membershipId?:string){
 const membership=membershipId??await member(tx,actor);
 const links=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),sql`${items.data}->>'userId'=${actor.userId}`)).limit(2);
 if(links.length!==1||links[0].data.membershipId!==membership||!uuid.safeParse(links[0].data.volunteerId).success)return null;
 const link=links[0],rosterId=String(link.data.volunteerId);
 const aliases=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),sql`${items.data}->>'volunteerId'=${rosterId}`)).limit(2);
 if(aliases.length!==1||aliases[0].id!==link.id)return null;
 const [roster]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer'),eq(items.id,rosterId),eq(items.status,'active'))).limit(1);
 return roster?{membershipId:membership,identityLinkId:link.id}:null;
}
const countSeats=(data:Row['data'])=>{try{return churchRegistrationSeatCount(data);}catch{throw new Refusal(409,'Recorded seat count requires coordinator review.');}};
async function event(tx:Tx,actor:Actor,eventId:string) {
  const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event'),eq(items.id,eventId))).limit(1);
  if(!row||row.status==='draft')throw missing();
  return row;
}
const registration=(actor:Actor,eventId:string)=>[...scope(actor.tenantId,'church_free_registration'),eq(field('eventId'),eventId)];
async function reserved(tx:Tx,actor:Actor,eventId:string) {
  const rows=await tx.select({data:items.data}).from(items).where(and(...registration(actor,eventId),eq(items.status,'confirmed'))).limit(201);
  const count=rows.reduce((n,row)=>n+countSeats(row.data),0);
  if(rows.length>200||count>200)throw new Refusal(409,'Recorded confirmed capacity requires coordinator review.');return count;
}
async function audit(tx:Tx,actor:Actor,row:Row,action:string) {
  await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action,entityType:row.itemType,entityId:row.id,
    metadata:{moduleSlug:slug,eventId:row.data.eventId,status:row.status}});
}
/** Called only with the Church advisory lock. Former members never receive promotions. Existing seats
 * of former members remain reserved until cancelled by a coordinator, never implicitly overbooked. */
async function promote(tx:Tx,actor:Actor,selected:Row,maximum=200) {
  if(selected.status!=='open')return 0;
  let available=Math.min(maximum,Number(selected.data.capacity)-await reserved(tx,actor,selected.id));
  if(!Number.isSafeInteger(available)||available<=0)return 0;
  const allowed=tx.select({id:tenantUsers.userId}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
    .where(and(eq(tenantUsers.tenantId,actor.tenantId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).for('share');
  const queue=await tx.select().from(items).where(and(...registration(actor,selected.id),eq(items.status,'waitlisted'),inArray(items.createdByUserId,allowed))).orderBy(asc(items.createdAt),asc(items.id)).limit(201);
  if(queue.length>200)throw new Refusal(409,'Waitlist requires coordinator review.');
  const next:Row[]=[];
  for(const row of queue){const seats=countSeats(row.data);
   if(seats>1){if(!row.createdByUserId)continue;const original=await cohortLink(tx,{tenantId:actor.tenantId,userId:row.createdByUserId});if(!original||row.data.membershipId!==original.membershipId||row.data.identityLinkId!==original.identityLinkId||row.data.adultLeadAttested!==true)continue;}
   // Strict FIFO for eligible parties: do not split a household or allow a later single seat to leapfrog it.
   if(seats>available)break;next.push(row);available-=seats;if(!available)break;
  }
  if(!next.length)return 0;
  const saved=await tx.update(items).set({status:'confirmed',version:sql`${items.version}+1`,updatedAt:new Date()})
    .where(and(...registration(actor,selected.id),eq(items.status,'waitlisted'),inArray(items.id,next.map(row=>row.id)))).returning();
  if(saved.length!==next.length)throw new Refusal(409,'The exact queue changed before approval.');
  await tx.insert(activityFeed).values(saved.map(row=>({tenantId:actor.tenantId,userId:actor.userId,action:'church_free_event_waitlist_promoted',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,eventId:row.data.eventId,status:row.status,seatCount:countSeats(row.data)}})));
  return saved.length;
}
async function cancelRegistration(tx:Tx,actor:Actor,selected:Row,row:Row) {
  const [closed]=await tx.update(items).set({status:'cancelled',version:row.version+1,updatedAt:new Date()})
    .where(eq(items.id,row.id)).returning();
  await audit(tx,actor,closed,'church_free_event_registration_cancelled');
  await promote(tx,actor,selected);
  return closed;
}

export async function registerChurchFreeEventRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  await registerChurchFreeEventReadinessRoutes(app,hasManagerAccess);
  const noStore=async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');};
  const platformSession=async (request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
  };
  const tenantEnabled=async(request:unknown,reply:FastifyReply)=>{
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization event registration is unavailable.'});
  };
  const members={onRequest:noStore,preHandler:[requireTenantMember,platformSession,tenantEnabled],bodyLimit:4096};
  const managers={...members,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  const managerOnly=(request:unknown)=>{
    if(!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager is required.');
  };

  app.get(base,members,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const membership=await member(tx,actor);const cohortAvailable=!!await cohortLink(tx,actor,membership);
        const active=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_registration'),
          eq(items.createdByUserId,actor.userId),inArray(items.status,['confirmed','waitlisted']))).limit(201);
        if(active.length>200)throw new Refusal(409,'Too many active registrations. Ask a coordinator to review your registrations.');
        const activeIds=active.map(row=>String(row.data.eventId));
        const open=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event'),eq(items.status,'open'))).limit(201);
        if(open.length>200)throw new Refusal(409,'Too many open events. Ask a coordinator to close completed registrations.');
        const closed=activeIds.length?await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event'),
          eq(items.status,'closed'),inArray(items.id,activeIds))):[];
        return {cohortAvailable,events:[...open,...closed].map(row=>{const mine=active.find(item=>item.data.eventId===row.id);
          return {id:row.id,title:row.title,date:row.data.date,time:row.data.time,location:row.data.location,
            version:row.version,status:row.status,registrationStatus:mine?.status??null,registrationId:mine?.id??null,...(cohortAvailable||mine&&countSeats(mine.data)>1?{registrationVersion:mine?.version??null,seatCount:mine?countSeats(mine.data):null,capacity:Number(row.data.capacity)}:{})};
        }).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.time).localeCompare(String(b.time)))};
      });
    } catch(e) {return fail(reply,e);}
  });

  app.post(base+'/request',members,async(request,reply)=>{
    try {
      const actor=auth(request),input=payload.parse(request.body);
      if(input.action==='register-cohort'||input.action==='cancel-cohort'){const r=request as unknown as {tenantContext:{viaPlatformRole?:boolean;status:string};authTokenFingerprint?:string};if(!r.authTokenFingerprint||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active')throw missing();}
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const membership=await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event_receipt'),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        if(prior) {
          if(Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw new Refusal(409,'This request reference was already used.');
          if((input.action==='register-cohort'||input.action==='cancel-cohort')&&prior.data.membershipId!==membership)throw missing();
          return {receiptId:prior.id,status:prior.data.status,...(input.action==='register-cohort'||input.action==='cancel-cohort'?{seatCount:prior.data.seatCount}:{})};
        }
        const selected=await event(tx,actor,input.eventId);
        if(selected.version!==input.eventVersion)throw new Refusal(409,'This event changed. Refresh before continuing.');
        const [mine]=await tx.select().from(items).where(and(...registration(actor,selected.id),eq(items.createdByUserId,actor.userId),
          inArray(items.status,['confirmed','waitlisted']))).limit(1);
        let result:Row;
        if(input.action==='cancel'||input.action==='cancel-cohort') {
          if(!mine)throw missing();
          if(input.action==='cancel'&&countSeats(mine.data)>1)throw new Refusal(409,'Review the exact household cancellation and current queue status.');
          if(input.action==='cancel-cohort'&&(mine.id!==input.registrationId||mine.version!==input.registrationVersion||mine.status!==input.expectedStatus||countSeats(mine.data)!==input.seatCount))throw new Refusal(409,'This household or its queue status changed. Review the current status before cancellation.');
          if(input.action==='cancel-cohort'&&mine.data.membershipId!==membership)throw missing();
          result=await cancelRegistration(tx,actor,selected,mine);
        } else {
          if(selected.status!=='open')throw new Refusal(409,'Registration is closed.');
          if(mine)throw new Refusal(409,'You already have an active registration. Refresh to see its status.');
          const [waiting]=await tx.select({total:sql<number>`count(*)::int`}).from(items).where(and(...registration(actor,selected.id),
            eq(items.status,'waitlisted')));
          if((waiting?.total??0)>=200)throw new Refusal(409,'The waitlist has reached its 200-account limit.');
          const seats=input.action==='register-cohort'?input.seatCount:1;
          let cohort:Awaited<ReturnType<typeof cohortLink>>=null;
          if(input.action==='register-cohort'){
           cohort=await cohortLink(tx,actor,membership);if(!cohort)throw missing();
           if(seats>Number(selected.data.capacity))throw new Refusal(409,'The household size exceeds this event capacity.');
          }
          const status=!!waiting?.total||await reserved(tx,actor,selected.id)+seats>Number(selected.data.capacity)?'waitlisted':'confirmed';
          [result]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:church_free_registration',title:'Free event registration',status,data:{eventId:selected.id,...(cohort?{seatCount:seats,adultLeadAttested:true,...cohort}:{})}}).returning();
          if(status==='waitlisted')await promote(tx,actor,selected);
          const [updated]=await tx.select().from(items).where(eq(items.id,result.id)).limit(1);
          result=updated;
          await audit(tx,actor,result,'church_free_event_registration_created');
        }
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_free_event_receipt',title:'Free event request receipt',status:'recorded',
          data:{...input,status:result.status,registrationId:result.id,...(input.action==='register-cohort'||input.action==='cancel-cohort'?{membershipId:membership}:{})}}).returning();
        return {receiptId:receipt.id,status:result.status,...(input.action==='register-cohort'||input.action==='cancel-cohort'?{seatCount:countSeats(result.data)}:{})};
      });
    } catch(e) {return fail(reply,e);}
  });

  app.get(base+'/household-receipt/:requestId',members,async(request,reply)=>{
    try{const actor=auth(request),p=z.object({requestId:uuid}).strict().parse(request.params);return await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);const membership=await member(tx,actor);const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event_receipt'),eq(items.createdByUserId,actor.userId),eq(field('requestId'),p.requestId))).limit(2);
      if(rows.length!==1||rows[0].data.membershipId!==membership||!['register-cohort','cancel-cohort'].includes(String(rows[0].data.action)))throw missing();const d=rows[0].data;
      return {receiptId:rows[0].id,requestId:p.requestId,eventId:d.eventId,eventVersion:d.eventVersion,action:d.action,status:d.status,seatCount:d.seatCount};
    });}catch(e){return fail(reply,e);}
  });

  app.get(base+'/:eventId/coordinator',managers,async(request,reply)=>{
    try {
      managerOnly(request);
      const actor=auth(request),{eventId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const selected=await event(tx,actor,eventId);
        const rows=await tx.select({id:items.id,version:items.version,status:items.status,userId:items.createdByUserId,data:items.data}).from(items)
          .where(and(...registration(actor,eventId),inArray(items.status,['confirmed','waitlisted']))).orderBy(asc(items.createdAt),asc(items.id)).limit(401);
        if(rows.length>400)throw new Refusal(409,'This queue exceeds the coordinator view limit.');
        return {eventId,eventVersion:selected.version,registrations:rows.map(({data,...row})=>({...row,...(countSeats(data)>1?{seatCount:countSeats(data)}:{})}))};
      });
    } catch(e) {return fail(reply,e);}
  });

  app.post(base+'/:eventId/coordinator/increase-capacity',managers,async(request,reply)=>{
    try {
      managerOnly(request);
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
      const actor=auth(request),{eventId}=params.parse(request.params),input=increase.parse(request.body);
      if(input.capacity<=input.expectedCapacity)throw new Refusal(409,'This command can only increase the recorded registration limit.');
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const selected=await event(tx,actor,eventId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,capacityChangeKind),eq(field('eventId'),eventId),
          eq(field('requestId'),input.requestId))).limit(1);
        const result=(row:Row)=>({receiptId:row.id,capacity:row.data.capacity,newVersion:row.data.newVersion,promotedCount:row.data.promotedCount});
        if(prior){
          if(prior.createdByUserId===actor.userId&&Object.entries(input).every(([key,val])=>prior.data[key]===val))return result(prior);
          throw new Refusal(409,'This capacity request already has a different receipt.');
        }
        if(selected.status!=='open'||selected.version!==input.eventVersion||String(selected.data.capacity)!==String(input.expectedCapacity))
          throw new Refusal(409,'Open registration or its capacity changed. Load the event and review again.');
        const confirmed=await reserved(tx,actor,eventId);
        if(confirmed>input.expectedCapacity)throw new Refusal(409,'The existing registration count needs separate review. No seat changed.');
        const [changed]=await tx.update(items).set({version:selected.version+1,updatedAt:new Date(),
          data:{...selected.data,capacity:String(input.capacity)}}).where(and(
            ...scope(actor.tenantId,'church_free_event'),eq(items.id,eventId),eq(items.status,'open'),eq(items.version,selected.version),
          )).returning();
        if(!changed)throw new Refusal(409,'The exact event changed. No seat changed.');
        const promotedCount=await promote(tx,actor,changed,input.capacity-confirmed);
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+capacityChangeKind,title:'Reviewed free-event registration limit increase',status:'recorded',
          data:{...input,eventId,oldCapacity:input.expectedCapacity,newVersion:changed.version,promotedCount,originalConfirmedCount:confirmed},
        }).returning();
        return result(receipt);
      });
    } catch(e) {return fail(reply,e);}
  });

  app.post(base+'/:eventId/coordinator/remove',managers,async(request,reply)=>{
    try {
      managerOnly(request);
      const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
      if(tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
      const actor=auth(request),{eventId}=params.parse(request.params),input=remove.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const selected=await event(tx,actor,eventId);
        const [row]=await tx.select().from(items).where(and(...registration(actor,eventId),eq(items.id,input.registrationId),
          inArray(items.status,['confirmed','waitlisted']))).limit(1);
        if(!row)throw missing();
        if(selected.version!==input.eventVersion||row.version!==input.registrationVersion||row.status!==input.expectedStatus)
          throw new Refusal(409,'This registration or event changed. Reload the queue and review its current seat status.');
        const closed=await cancelRegistration(tx,actor,selected,row);
        return {registrationId:closed.id,status:closed.status};
      });
    } catch(e) {return fail(reply,e);}
  });
}
