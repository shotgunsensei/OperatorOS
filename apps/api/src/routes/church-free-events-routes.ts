import {registerChurchPublicDirectoryRoutes} from './church-public-directory-routes.js';
import {createHash} from 'node:crypto';
import {churchContract} from '../lib/industry/church.js';
import {churchRegistrationSeatCount} from '../lib/industry/church-free-event-seats.js';
import { registerChurchFreeEventReadinessRoutes } from './church-free-event-readiness-routes.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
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
 requestBase.extend({action:z.literal('cancel-cohort'),registrationId:uuid,registrationVersion:z.number().int().positive(),expectedStatus:z.enum(['confirmed','waitlisted']),seatCount:z.number().int().min(1).max(6),confirmed:z.literal(true)}),
 requestBase.extend({action:z.literal('reduce-cohort'),registrationId:uuid,registrationVersion:z.number().int().positive(),expectedStatus:z.enum(['confirmed','waitlisted']),seatCount:z.number().int().min(2).max(6),newSeatCount:z.number().int().min(1).max(5),adultLeadAttested:z.literal(true),confirmed:z.literal(true)}),
 requestBase.extend({action:z.literal('increase-cohort'),registrationId:uuid,registrationVersion:z.number().int().positive(),expectedStatus:z.literal('confirmed'),seatCount:z.number().int().min(1).max(5),newSeatCount:z.number().int().min(2).max(6),adultLeadAttested:z.literal(true),confirmed:z.literal(true)}),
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
const isCohort=(data:Row['data'])=>countSeats(data)>1||data.adultLeadAttested===true;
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
async function promotionPlan(tx:Tx,actor:Actor,selected:Row,maximum=200) {
  if(selected.status!=='open')return [];
  let available=Math.min(maximum,Number(selected.data.capacity)-await reserved(tx,actor,selected.id));
  if(!Number.isSafeInteger(available)||available<=0)return [];
  const allowed=tx.select({id:tenantUsers.userId}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
    .where(and(eq(tenantUsers.tenantId,actor.tenantId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).for('share');
  const queue=await tx.select().from(items).where(and(...registration(actor,selected.id),eq(items.status,'waitlisted'),inArray(items.createdByUserId,allowed))).orderBy(asc(items.createdAt),asc(items.id)).limit(201);
  if(queue.length>200)throw new Refusal(409,'Waitlist requires coordinator review.');
  const next:Row[]=[];
  for(const row of queue){const seats=countSeats(row.data);
   if(isCohort(row.data)){if(!row.createdByUserId)continue;const original=await cohortLink(tx,{tenantId:actor.tenantId,userId:row.createdByUserId});if(!original||row.data.membershipId!==original.membershipId||row.data.identityLinkId!==original.identityLinkId||row.data.adultLeadAttested!==true)continue;}
   // Strict FIFO for eligible parties: do not split a household or allow a later single seat to leapfrog it.
   if(seats>available)break;next.push(row);available-=seats;if(!available)break;
  }
  return next;
}
async function applyPromotion(tx:Tx,actor:Actor,selected:Row,next:Row[]){
  if(!next.length)return 0;
  const saved=await tx.update(items).set({status:'confirmed',version:sql`${items.version}+1`,updatedAt:new Date()})
    .where(and(...registration(actor,selected.id),eq(items.status,'waitlisted'),inArray(items.id,next.map(row=>row.id)))).returning();
  if(saved.length!==next.length)throw new Refusal(409,'The exact queue changed before approval.');
  await tx.insert(activityFeed).values(saved.map(row=>({tenantId:actor.tenantId,userId:actor.userId,action:'church_free_event_waitlist_promoted',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,eventId:row.data.eventId,status:row.status,seatCount:countSeats(row.data)}})));
  return saved.length;
}
async function promote(tx:Tx,actor:Actor,selected:Row,maximum=200){
  return applyPromotion(tx,actor,selected,await promotionPlan(tx,actor,selected,maximum));
}
async function cancelRegistration(tx:Tx,actor:Actor,selected:Row,row:Row) {
  const [closed]=await tx.update(items).set({status:'cancelled',version:row.version+1,updatedAt:new Date()})
    .where(eq(items.id,row.id)).returning();
  await audit(tx,actor,closed,'church_free_event_registration_cancelled');
  await promote(tx,actor,selected);
  return closed;
}

const reductionKind='church_free_event_capacity_reduction';
const reductionDraft=z.object({eventVersion:z.number().int().positive().max(2147483646),expectedCapacity:z.number().int().min(2).max(200),capacity:z.number().int().min(1).max(199),reason:z.enum(['staffing-limit-reduced','seating-plan-revised','operational-limit-reduced'])}).strict();
const reductionConfirm=reductionDraft.extend({requestId:uuid,digest:z.string().regex(/^[a-f0-9]{64}$/),seatLimitVerified:z.literal(true),confirmed:z.literal(true)}).strict();
type ReductionDraft=z.infer<typeof reductionDraft>;
const hashReduction=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const reductionStale=()=>new Refusal(409,'The exact event or registration queue changed. Review the lower limit again. No seats were changed.');
async function reductionReview(tx:Tx,actor:Actor,eventId:string,input:ReductionDraft){
 const selected=await event(tx,actor,eventId);
 if(selected.status!=='open'||selected.version!==input.eventVersion||Number(selected.data.capacity)!==input.expectedCapacity||input.capacity>=input.expectedCapacity)throw reductionStale();
 const rows=await tx.select({id:items.id,version:items.version,status:items.status,data:items.data,createdAt:items.createdAt}).from(items).where(and(...registration(actor,eventId),inArray(items.status,['confirmed','waitlisted']))).orderBy(asc(items.createdAt),asc(items.id)).limit(401);
 if(rows.length>400)throw new Refusal(409,'Too many active reservations to review a lower limit safely.');
 const confirmed=rows.filter(r=>r.status==='confirmed'),waiting=rows.filter(r=>r.status==='waitlisted');
 const reservedSeats=confirmed.reduce((n,r)=>n+countSeats(r.data),0),waitingSeats=waiting.reduce((n,r)=>n+countSeats(r.data),0);
 if(confirmed.length>200||waiting.length>200||reservedSeats>input.expectedCapacity)throw new Refusal(409,'Current registration capacity evidence requires coordinator review.');
 if(input.capacity<reservedSeats)throw new Refusal(409,'The proposed limit is below existing confirmed seats. Review individual reservations first; no participant or household will be displaced automatically.');
 const facts={eventId,eventVersion:selected.version,title:selected.title,date:String(selected.data.date),time:String(selected.data.time),location:String(selected.data.location),oldCapacity:input.expectedCapacity,capacity:input.capacity,reason:input.reason,reservedSeats,confirmedParties:confirmed.length,waitingSeats,waitingParties:waiting.length,oversizeWaitingParties:waiting.filter(r=>countSeats(r.data)>input.capacity).length,remainingSeats:input.capacity-reservedSeats};
 return {selected,facts,digest:hashReduction([actor.tenantId,actor.userId,facts,rows.map(r=>[r.id,r.version,r.status,countSeats(r.data),r.createdAt.toISOString()])])};
}
const reductionStored=z.object({requestId:uuid,actorId:uuid,membershipId:uuid,commandHash:z.string(),digest:z.string(),eventId:uuid,eventVersion:z.number().int(),newVersion:z.number().int(),title:z.string(),date:z.string(),time:z.string(),location:z.string(),oldCapacity:z.number().int(),capacity:z.number().int(),reason:z.string(),reservedSeats:z.number().int(),confirmedParties:z.number().int(),waitingSeats:z.number().int(),waitingParties:z.number().int(),oversizeWaitingParties:z.number().int(),remainingSeats:z.number().int(),recordedAt:z.string().datetime()}).strict();
async function reductionReceipt(tx:Tx,actor:Actor,r:Row){
 const stored=reductionStored.parse(JSON.parse(String(r.data.receipt))),current=await event(tx,actor,stored.eventId);
 return {id:r.id,...stored,currentEventVersion:current.version,currentCapacity:Number(current.data.capacity),currentEventStatus:current.status};
}
async function findReduction(tx:Tx,actor:Actor,eventId:string,req:string){
 const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,reductionKind),eq(field('eventId'),eventId),eq(field('requestId'),req),eq(items.status,'recorded'))).limit(2);
 if(rows.length>1)throw reductionStale();return rows[0];
}
export async function registerChurchFreeEventRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  await registerChurchFreeEventReadinessRoutes(app,hasManagerAccess);
  registerChurchPublicDirectoryRoutes(app,hasManagerAccess);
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
            version:row.version,status:row.status,registrationStatus:mine?.status??null,registrationId:mine?.id??null,...(cohortAvailable||mine&&isCohort(mine.data)?{registrationVersion:mine?.version??null,seatCount:mine?countSeats(mine.data):null,capacity:Number(row.data.capacity),...(mine&&countSeats(mine.data)===1&&isCohort(mine.data)?{household:true}:{})}:{})};
        }).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.time).localeCompare(String(b.time)))};
      });
    } catch(e) {return fail(reply,e);}
  });

  app.post(base+'/request',members,async(request,reply)=>{
    try {
      const actor=auth(request),input=payload.parse(request.body);
      if(input.action==='register-cohort'||input.action==='cancel-cohort'||(input.action==='reduce-cohort'||input.action==='increase-cohort')){const r=request as unknown as {tenantContext:{viaPlatformRole?:boolean;status:string};authTokenFingerprint?:string};if(!r.authTokenFingerprint||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active')throw missing();}
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const membership=await member(tx,actor);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event_receipt'),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        if(prior) {
          if(Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw new Refusal(409,'This request reference was already used.');
          if((input.action==='register-cohort'||input.action==='cancel-cohort'||(input.action==='reduce-cohort'||input.action==='increase-cohort'))&&prior.data.membershipId!==membership)throw missing();
          return {receiptId:prior.id,status:prior.data.status,...(input.action==='register-cohort'||input.action==='cancel-cohort'||(input.action==='reduce-cohort'||input.action==='increase-cohort')?{seatCount:(input.action==='reduce-cohort'||input.action==='increase-cohort')?prior.data.resultSeatCount:prior.data.seatCount}:{})};
        }
        const selected=await event(tx,actor,input.eventId);
        if(selected.version!==input.eventVersion)throw new Refusal(409,'This event changed. Refresh before continuing.');
        const [mine]=await tx.select().from(items).where(and(...registration(actor,selected.id),eq(items.createdByUserId,actor.userId),
          inArray(items.status,['confirmed','waitlisted']))).limit(1);
        let result:Row;
        if(input.action==='cancel'||input.action==='cancel-cohort') {
          if(!mine)throw missing();
          if(input.action==='cancel'&&isCohort(mine.data))throw new Refusal(409,'Review the exact household cancellation and current queue status.');
          if(input.action==='cancel-cohort'&&(mine.id!==input.registrationId||mine.version!==input.registrationVersion||mine.status!==input.expectedStatus||countSeats(mine.data)!==input.seatCount))throw new Refusal(409,'This household or its queue status changed. Review the current status before cancellation.');
          if(input.action==='cancel-cohort'&&(!isCohort(mine.data)||mine.data.membershipId!==membership))throw missing();
          result=await cancelRegistration(tx,actor,selected,mine);
        } else if((input.action==='reduce-cohort'||input.action==='increase-cohort')){
          if(selected.status!=='open')throw new Refusal(409,'Only an open registration may change household seats.');
          const increasing=input.action==='increase-cohort';
          if(!mine||!isCohort(mine.data))throw missing();
          if((increasing?input.newSeatCount<=input.seatCount:input.newSeatCount>=input.seatCount)||mine.id!==input.registrationId||mine.version!==input.registrationVersion||
            mine.status!==input.expectedStatus||countSeats(mine.data)!==input.seatCount)throw new Refusal(409,'This household or its queue status changed. Review the exact current seats.');
          const linked=await cohortLink(tx,actor,membership);
          if(!linked||mine.data.membershipId!==linked.membershipId||mine.data.identityLinkId!==linked.identityLinkId||mine.data.adultLeadAttested!==true)throw missing();
          if(increasing){
            // A confirmed party can expand only into unclaimed capacity. No earlier
            // waiting party can lose its FIFO opportunity, including stale waitlist rows.
            const [waiting]=await tx.select({id:items.id}).from(items).where(and(...registration(actor,selected.id),eq(items.status,'waitlisted'))).limit(1);
            if(waiting||await reserved(tx,actor,selected.id)+input.newSeatCount-input.seatCount>Number(selected.data.capacity))
              throw new Refusal(409,'Extra places are unavailable or another party is waiting. Your original seats are unchanged.');
          }
          const [changed]=await tx.update(items).set({data:{...mine.data,seatCount:input.newSeatCount},version:mine.version+1,updatedAt:new Date()})
            .where(and(...registration(actor,selected.id),eq(items.id,mine.id),eq(items.version,mine.version),eq(items.status,mine.status))).returning();
          if(!changed)throw new Refusal(409,'The exact household changed. No seats changed.');
          // Preserve the original createdAt, household identity and FIFO position.
          // Releasing space or reducing the head party runs the existing whole-party FIFO promotion.
          await audit(tx,actor,changed,increasing?'church_free_event_household_increased':'church_free_event_household_reduced');
          if(!increasing)await promote(tx,actor,selected);
          [result]=await tx.select().from(items).where(and(...registration(actor,selected.id),eq(items.id,mine.id))).limit(1);
          if(!result||countSeats(result.data)!==input.newSeatCount)throw new Refusal(409,'The changed reservation could not be verified.');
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
          data:{...input,status:result.status,registrationId:result.id,...((input.action==='reduce-cohort'||input.action==='increase-cohort')?{resultSeatCount:countSeats(result.data),resultRegistrationVersion:result.version}:{}),...(input.action==='register-cohort'||input.action==='cancel-cohort'||(input.action==='reduce-cohort'||input.action==='increase-cohort')?{membershipId:membership}:{})}}).returning();
        return {receiptId:receipt.id,status:result.status,...(input.action==='register-cohort'||input.action==='cancel-cohort'||(input.action==='reduce-cohort'||input.action==='increase-cohort')?{seatCount:countSeats(result.data)}:{})};
      });
    } catch(e) {return fail(reply,e);}
  });

  app.get(base+'/household-receipt/:requestId',members,async(request,reply)=>{
    try{const actor=auth(request),p=z.object({requestId:uuid}).strict().parse(request.params);return await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);const membership=await member(tx,actor);const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_free_event_receipt'),eq(items.createdByUserId,actor.userId),eq(field('requestId'),p.requestId))).limit(2);
      if(rows.length!==1||rows[0].data.membershipId!==membership||!['register-cohort','cancel-cohort','reduce-cohort','increase-cohort'].includes(String(rows[0].data.action)))throw missing();const d=rows[0].data;
      return {receiptId:rows[0].id,requestId:p.requestId,eventId:d.eventId,eventVersion:d.eventVersion,action:d.action,status:d.status,seatCount:(d.action==='reduce-cohort'||d.action==='increase-cohort')?d.resultSeatCount:d.seatCount,...((d.action==='reduce-cohort'||d.action==='increase-cohort')?{previousSeatCount:d.seatCount,registrationId:d.registrationId,registrationVersion:d.registrationVersion,resultRegistrationVersion:d.resultRegistrationVersion,expectedStatus:d.expectedStatus}:{})};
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

  function reductionManager(request:unknown){managerOnly(request);const r=request as {authTokenFingerprint?:string;tenantContext:{viaPlatformRole?:boolean;status:string;membershipRole?:string}};if(!r.authTokenFingerprint||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();return auth(request);}
  // Create only private native drafts. Each occurrence must separately pass the
  // normal opening/room/readiness workflow; no prior registrations are copied.
  const repeatKind='church_free_event_repeat_drafts';
  const repeatDraft=z.object({sourceVersion:z.number().int().positive(),title:z.string().trim().min(1).max(160),dates:z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(2).max(12),time:z.string(),location:z.string(),capacity:z.string()}).strict();
  const repeatConfirm=repeatDraft.extend({requestId:uuid,digest:z.string().regex(/^[0-9a-f]{64}$/),confirmed:z.literal(true)}).strict();
  type RepeatDraft=z.infer<typeof repeatDraft>;
  async function reviewRepeat(tx:Tx,a:Actor,eventId:string,input:RepeatDraft,membershipId:string){
    const source=await event(tx,a,eventId);
    if(source.status!=='closed'||source.version!==input.sourceVersion||new Set(input.dates).size!==input.dates.length)throw new Refusal(409,'Review a closed source event and distinct dates.');
    let occurrences:ReturnType<typeof churchContract.church_free_event.parse>[];
    try{occurrences=input.dates.map(date=>churchContract.church_free_event.parse({date,time:input.time,location:input.location,capacity:input.capacity}));}
    catch{throw new Refusal(400,'Check event dates, time, location and seat limit.');}
    if(occurrences.some(d=>String(d.date)<=String(source.data.date)))throw new Refusal(409,'Every new date must follow the closed source event.');
    const existing=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,'church_free_event'),
      sql`lower(trim(${items.title}))=lower(${input.title})`,inArray(sql<string>`${items.data}->>'date'`,input.dates),
      sql`${items.data}->>'time'=${String(occurrences[0].time)}`,sql`lower(trim(${items.data}->>'location'))=lower(${String(occurrences[0].location)})`)).limit(1);
    if(existing.length)throw new Refusal(409,'A matching event already exists. No new drafts were created.');
    const facts={sourceId:eventId,sourceVersion:source.version,title:input.title,occurrences};
    return {...facts,digest:hashReduction([a.tenantId,a.userId,membershipId,facts])};
  }
  app.post(base+'/:eventId/coordinator/repeat-drafts/review',managers,async(req,r)=>{try{
    const a=reductionManager(req),{eventId}=params.parse(req.params),input=repeatDraft.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);return reviewRepeat(tx,a,eventId,input,await member(tx,a));});
  }catch(e){return fail(r,e);}});
  app.post(base+'/:eventId/coordinator/repeat-drafts/confirm',managers,async(req,r)=>{try{
    const a=reductionManager(req),{eventId}=params.parse(req.params),input=repeatConfirm.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await member(tx,a),hash=hashReduction(input);
      const previous=await tx.select().from(items).where(and(...scope(a.tenantId,repeatKind),eq(field('requestId'),input.requestId))).limit(2);
      if(previous.length){if(previous.length!==1||previous[0].createdByUserId!==a.userId||previous[0].data.membershipId!==m||previous[0].data.eventId!==eventId||previous[0].data.hash!==hash)throw new Refusal(409,'Exact repeat draft request changed.');return JSON.parse(String(previous[0].data.result));}
      const v=await reviewRepeat(tx,a,eventId,input,m);
      if(v.digest!==input.digest)throw new Refusal(409,'Review current repeat event dates again.');
      const created=await tx.insert(items).values(v.occurrences.map(data=>({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:church_free_event',createdByUserId:a.userId,title:v.title,status:'draft',data}))).returning();
      if(created.length!==v.occurrences.length)throw new Refusal(409,'Could not verify every private draft.');
      const result={sourceId:eventId,sourceVersion:v.sourceVersion,requestId:input.requestId,drafts:created.map(row=>({id:row.id,version:row.version,title:row.title,status:row.status,data:row.data}))};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+repeatKind,createdByUserId:a.userId,title:'Reviewed recurring private event drafts',status:'recorded',data:{eventId,requestId:input.requestId,membershipId:m,hash,result:JSON.stringify(result)}});
      for(const row of created)await audit(tx,a,row,'church_free_event_repeat_draft_created');
      return result;
    });
  }catch(e){return fail(r,e);}});
  app.post(base+'/:eventId/coordinator/reduce-capacity/review',managers,async(req,r)=>{try{const a=reductionManager(req),{eventId}=params.parse(req.params),d=reductionDraft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await member(tx,a);const v=await reductionReview(tx,a,eventId,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(r,e);}});
  app.post(base+'/:eventId/coordinator/reduce-capacity/confirm',managers,async(req,r)=>{try{
    const a=reductionManager(req),{eventId}=params.parse(req.params),p=reductionConfirm.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const membershipId=await member(tx,a),commandHash=hashReduction(p),known=await findReduction(tx,a,eventId,p.requestId);
      if(known){const v=await reductionReceipt(tx,a,known);if(v.actorId!==a.userId||v.membershipId!==membershipId||v.commandHash!==commandHash)throw reductionStale();return {receipt:v};}
      const checked=await reductionReview(tx,a,eventId,{eventVersion:p.eventVersion,expectedCapacity:p.expectedCapacity,capacity:p.capacity,reason:p.reason});if(checked.digest!==p.digest)throw reductionStale();
      const [updated]=await tx.update(items).set({data:{...checked.selected.data,capacity:String(p.capacity)},version:checked.selected.version+1,updatedAt:new Date()}).where(and(...scope(a.tenantId,'church_free_event'),eq(items.id,eventId),eq(items.status,'open'),eq(items.version,p.eventVersion))).returning();
      if(!updated)throw reductionStale();
      // No call to promote, cancelRegistration, attendance or physical readiness completion.
      const v=reductionStored.parse({...checked.facts,requestId:p.requestId,actorId:a.userId,membershipId,commandHash,digest:p.digest,newVersion:updated.version,recordedAt:new Date().toISOString()});
      const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+reductionKind,title:'Reviewed free-event registration limit reduction',status:'recorded',createdByUserId:a.userId,data:{eventId,requestId:p.requestId,receipt:JSON.stringify(v)}}).returning();
      await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_free_event_capacity_reduced',entityType:updated.itemType,entityId:updated.id,metadata:{moduleSlug:slug,oldCapacity:p.expectedCapacity,capacity:p.capacity}});
      return {receipt:await reductionReceipt(tx,a,saved)};
    });
  }catch(e){return fail(r,e);}});
  app.get(base+'/:eventId/coordinator/reduce-capacity/receipt/:requestId',managers,async(req,r)=>{try{const a=reductionManager(req),p=params.extend({requestId:uuid}).parse(req.params);return await db.transaction(async tx=>{await member(tx,a);const found=await findReduction(tx,a,p.eventId,p.requestId);if(!found)throw missing();return {receipt:await reductionReceipt(tx,a,found)};});}catch(e){return fail(r,e);}});
  app.get(base+'/:eventId/coordinator/reduce-capacity/history',managers,async(req,r)=>{try{const a=reductionManager(req),{eventId}=params.parse(req.params);return await db.transaction(async tx=>{await member(tx,a);await event(tx,a,eventId);const rows=await tx.select().from(items).where(and(...scope(a.tenantId,reductionKind),eq(field('eventId'),eventId),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(row=>reductionReceipt(tx,a,row))),truncated:rows.length>20};});}catch(e){return fail(r,e);}});

  // Membership/roster changes can leave eligible FIFO parties waiting even
  // when capacity remains. The existing native promotion policy determines all
  // winners; the manager does not pick identities or override the queue.
  const reconcileKind='church_free_event_queue_reconciliation';
  const reconcileReview=z.object({eventVersion:z.number().int().positive().max(2147483646)}).strict();
  const reconcileConfirm=reconcileReview.extend({requestId:uuid,digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
  async function reviewQueue(tx:Tx,a:Actor,eventId:string,eventVersion:number,membershipId:string){
    const selected=await event(tx,a,eventId),capacity=Number(selected.data.capacity);
    if(selected.status!=='open'||selected.version!==eventVersion||!Number.isInteger(capacity)||capacity<1||capacity>200)throw new Refusal(409,'Review the current open event.');
    const reservedSeats=await reserved(tx,a,eventId);
    if(reservedSeats>capacity)throw new Refusal(409,'Existing confirmed capacity requires separate review.');
    const next=await promotionPlan(tx,a,selected);
    const partySizes=next.map(r=>countSeats(r.data));
    const facts={eventId,eventVersion,capacity,reservedSeats,availableSeats:capacity-reservedSeats,partySizes,promotedSeats:partySizes.reduce((n,s)=>n+s,0)};
    const digest=hashReduction([a.tenantId,a.userId,membershipId,facts,next.map(r=>[r.id,r.version,r.createdByUserId,r.createdAt.toISOString()])]);
    return {selected,next,facts,digest};
  }
  app.post(base+'/:eventId/coordinator/reconcile-queue/review',managers,async(req,reply)=>{try{
    const a=reductionManager(req),{eventId}=params.parse(req.params),input=reconcileReview.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await member(tx,a),v=await reviewQueue(tx,a,eventId,input.eventVersion,m);return {...v.facts,digest:v.digest};});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/:eventId/coordinator/reconcile-queue/confirm',managers,async(req,reply)=>{try{
    const a=reductionManager(req),{eventId}=params.parse(req.params),input=reconcileConfirm.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const m=await member(tx,a),hash=hashReduction(input);
      const prior=await tx.select().from(items).where(and(...scope(a.tenantId,reconcileKind),eq(field('eventId'),eventId),eq(field('requestId'),input.requestId))).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==a.userId||prior[0].data.membershipId!==m||prior[0].data.hash!==hash)throw new Refusal(409,'Exact queue request changed.');return JSON.parse(String(prior[0].data.result));}
      const v=await reviewQueue(tx,a,eventId,input.eventVersion,m);
      if(!v.next.length||v.digest!==input.digest)throw new Refusal(409,'Eligible FIFO queue changed or no party fits; review again.');
      const promotedParties=await applyPromotion(tx,a,v.selected,v.next);
      if(promotedParties!==v.next.length)throw new Refusal(409,'Could not verify the exact promoted queue.');
      const result={requestId:input.requestId,...v.facts,promotedParties};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+reconcileKind,title:'Reviewed native FIFO reconciliation',status:'recorded',createdByUserId:a.userId,data:{eventId,requestId:input.requestId,membershipId:m,hash,result:JSON.stringify(result)}});
      return result;
    });
  }catch(e){return fail(reply,e);}});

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
