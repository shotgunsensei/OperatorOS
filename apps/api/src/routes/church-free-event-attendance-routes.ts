import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,asc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import {churchRegistrationSeatCount} from '../lib/industry/church-free-event-seats.js';
import {churchEventCloseoutBasis} from '../lib/industry/church-free-event-closeout.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/free-event-attendance';
const receiptKind='church_free_event_attendance',repairKind='church_free_event_attendance_correction',decisionKind='church_free_event_attendance_correction_decision';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_647);
const params=z.object({eventId:id});
const command=z.object({registrationId:id,registrationVersion:version,eventVersion:version,rosterId:id,outcome:z.enum(['attended','no-show']),
  adultVerified:z.literal(true),observedVerified:z.literal(true),requestId:id}).strict();
const outcomes=z.enum(['attended','no-show']);
const batchCommand=z.object({eventVersion:version,batchId:id,observations:z.array(command.omit({eventVersion:true})).min(2).max(12)}).strict()
 .refine(v=>new Set(v.observations.map(x=>x.registrationId)).size===v.observations.length&&new Set(v.observations.map(x=>x.rosterId)).size===v.observations.length&&
  new Set(v.observations.map(x=>x.requestId)).size===v.observations.length,'Select distinct verified adult registrations and request references.');
const proposalInput=z.object({originalId:id,eventVersion:version,expectedEffectiveId:id,proposedOutcome:outcomes,
  reason:z.enum(['entry-error','verified-observation-update']),observedVerified:z.literal(true)}).strict();
const reviewInput=z.object({expectedVersion:version,eventVersion:version,decision:z.enum(['approve','decline']),reviewed:z.literal(true)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(actor:Actor,kind:string)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const field=(key:'eventId'|'registrationId'|'userId'|'volunteerId'|'requestId'|'originalId'|'proposalId')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching manager event or eligible registration was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact attendance fields and both adult and observed-outcome attestations.'});
  throw e;
}
async function event(tx:Tx,actor:Actor,eventId:string) {
  const [row]=await tx.select().from(items).where(and(...scope(actor,'church_free_event'),eq(items.id,eventId),
    inArray(items.status,['open','closed']))).limit(1);
  if(!row)throw missing();
  return row;
}
async function rosterMap(tx:Tx,actor:Actor,userIds:string[]) {
  if(!userIds.length)return new Map<string,{id:string;title:string}>();
  const confirmed=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    inArray(tenantUsers.userId,userIds),inArray(tenantUsers.role,['owner','admin','member'])));
  if(!confirmed.length)return new Map<string,{id:string;title:string}>();
  const links=await tx.select({accountId:field('userId'),rosterId:field('volunteerId')}).from(items).where(and(
    ...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),inArray(field('userId'),confirmed.map(row=>row.id)),
  ));
  if(!links.length)return new Map<string,{id:string;title:string}>();
  const volunteers=await tx.select({id:items.id,title:items.title}).from(items).where(and(...scope(actor,'volunteer'),
    eq(items.status,'active'),inArray(items.id,links.map(row=>row.rosterId))));
  const result=new Map<string,{id:string;title:string}>();
  for(const linked of links){
    const match=volunteers.find(volunteer=>volunteer.id===linked.rosterId);
    if(match)result.set(linked.accountId,match);
  }
  return result;
}
async function cohortObservationAllowed(tx:Tx,actor:Actor,seat:Row,rosterId:string){
 if(churchRegistrationSeatCount(seat.data)===1)return true;
 if(!seat.createdByUserId||seat.data.adultLeadAttested!==true||typeof seat.data.membershipId!=='string'||typeof seat.data.identityLinkId!=='string')return false;
 const [membership]=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,seat.createdByUserId),eq(tenantUsers.id,seat.data.membershipId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1);
 if(!membership)return false;
 const links=await tx.select().from(items).where(and(...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),eq(field('userId'),seat.createdByUserId))).limit(2);
 const aliases=await tx.select({id:items.id}).from(items).where(and(...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),eq(field('volunteerId'),rosterId))).limit(2);
 return links.length===1&&aliases.length===1&&aliases[0].id===links[0].id&&links[0].id===seat.data.identityLinkId&&links[0].data.membershipId===membership.id&&links[0].data.volunteerId===rosterId;
}
function project(row:Row) {
  return {id:row.id,registrationId:row.data.registrationId,registrationVersion:row.data.registrationVersion,
    eventVersion:row.data.eventVersion,date:row.data.eventDate,rosterId:row.data.rosterId,outcome:row.data.outcome,recordedAt:row.createdAt};
}
async function corrections(tx:Tx,actor:Actor,eventId:string){
  const records=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
    isNull(items.deletedAt),inArray(items.itemType,['industry_v1:'+repairKind,'industry_v1:'+decisionKind]),
    eq(field('eventId'),eventId))).orderBy(asc(items.createdAt),asc(items.id)).limit(401);
  if(records.length>400)throw conflict('Attendance correction history exceeds the reviewed event limit.');
  return {
    proposals:records.filter(row=>row.itemType==='industry_v1:'+repairKind),
    decisions:records.filter(row=>row.itemType==='industry_v1:'+decisionKind),
  };
}
type History=Awaited<ReturnType<typeof corrections>>;
function effective(original:Row,history:History){
  const applied=history.decisions.filter(row=>row.status==='approved'&&row.data.originalId===original.id).sort(
    (a,b)=>Number(a.data.revision)-Number(b.data.revision));
  let id=original.id,outcome=original.data.outcome,revision=0;
  for(const d of applied){
    if(d.data.expectedEffectiveId!==id||d.data.revision!==revision+1||
      (d.data.outcome!=='attended'&&d.data.outcome!=='no-show'))throw conflict('The retained correction chain requires review.');
    id=d.id;outcome=d.data.outcome;revision++;
  }
  return {id,outcome,revision};
}
function correctionView(original:Row,history:History,actor:Actor){
  const current=effective(original,history);
  return {effective:current,corrections:history.proposals.filter(row=>row.data.originalId===original.id).map(row=>{
    const decision=history.decisions.find(d=>d.data.proposalId===row.id);
    return {id:row.id,version:row.version,proposedOutcome:row.data.proposedOutcome,reason:row.data.reason,
      status:decision?.status??(row.data.expectedEffectiveId===current.id?'proposed':'stale'),
      ownProposal:row.createdByUserId===actor.userId,decisionReceiptId:decision?.id??null};
  })};
}
async function originalObservation(tx:Tx,actor:Actor,eventId:string,originalId:string,eventVersion:number){
  const selected=await event(tx,actor,eventId);
  if(selected.status!=='closed'||selected.version!==eventVersion||String(selected.data.date)>new Date().toISOString().slice(0,10))
    throw conflict('Select the exact closed, already occurred event.');
  const [original]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.id,originalId),eq(field('eventId'),eventId),
    eq(items.status,'recorded'))).limit(1);
  if(!original)throw missing();
  if(original.data.eventVersion!==eventVersion||original.data.eventDate!==selected.data.date)
    throw conflict('The original observation belongs to a different event version.');
  const [seat]=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),
    eq(items.id,String(original.data.registrationId)),eq(field('eventId'),eventId),eq(items.status,'confirmed'))).limit(1);
  if(!seat?.createdByUserId||seat.version!==original.data.registrationVersion||
    (await rosterMap(tx,actor,[seat.createdByUserId])).get(seat.createdByUserId)?.id!==original.data.rosterId||!await cohortObservationAllowed(tx,actor,seat,String(original.data.rosterId)))
    throw conflict('The exact confirmed adult roster link or registration changed.');
  return original;
}

const closeoutKind='church_free_event_attendance_closeout';
const sealInput=z.object({eventVersion:version,digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:id,confirmed:z.literal(true)}).strict();
const closeoutCounts=z.object({confirmed:z.number().int().min(0).max(200),attended:z.number().int().min(0).max(200),
  noShow:z.number().int().min(0).max(200),unobserved:z.number().int().min(0).max(200),
  historicalUnmatched:z.number().int().min(0).max(400),pendingReviews:z.number().int().min(0).max(400)}).strict();
async function closeoutBasis(tx:Tx,actor:Actor,eventId:string){
  const selected=await event(tx,actor,eventId),date=String(selected.data.date);
  if(selected.status!=='closed'||date>new Date().toISOString().slice(0,10))throw conflict('Review attendance only after the event date has arrived and registration is closed.');
  const seats=await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(...scope(actor,'church_free_registration'),
    eq(field('eventId'),eventId),eq(items.status,'confirmed'))).limit(201);
  const rows=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId),eq(items.status,'recorded'))).limit(401);
  if(seats.length>200||rows.length>400)throw conflict('The complete attendance evidence cannot be reviewed within the event limits.');
  const history=await corrections(tx,actor,eventId);
  const observations=rows.map(row=>{
    const view=correctionView(row,history,actor);
    const expected=z.object({registrationId:id,registrationVersion:version,eventVersion:version,eventDate:z.string()}).safeParse(row.data);
    const outcome=outcomes.safeParse(view.effective.outcome);
    if(!expected.success||!outcome.success)throw conflict('Stored attendance evidence requires coordinator review.');
    return {id:row.id,registrationId:expected.data.registrationId,registrationVersion:expected.data.registrationVersion,
      eventVersion:expected.data.eventVersion,date:expected.data.eventDate,effectiveId:view.effective.id,outcome:outcome.data,
      revision:view.effective.revision,openReviews:view.corrections.filter(c=>c.status==='proposed').length};
  });
  const exact={id:selected.id,version:selected.version,date};
  try{return {event:exact,...churchEventCloseoutBasis(exact,seats.map(({data,...seat})=>({...seat,seatCount:churchRegistrationSeatCount(data)})),observations)};}
  catch{throw conflict('Exact attendance evidence is duplicated or incomplete. Review it before sealing.');}
}
function closeoutReceipt(row:Row,digest?:string){
  try{
    const counts=closeoutCounts.parse(JSON.parse(String(row.data.counts)));
    if(counts.attended+counts.noShow+counts.unobserved!==counts.confirmed||counts.pendingReviews!==0)throw new Error();
    return {id:row.id,eventVersion:row.data.eventVersion,recordedAt:row.createdAt.toISOString(),counts,
      ...(digest===undefined?{}:{current:row.data.digest===digest})};
  }catch{throw conflict('Stored after-action evidence could not be verified.');}
}

export async function registerChurchFreeEventAttendanceRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown) {
    const {tenantContext}=request as {tenantContext:{viaPlatformRole?:boolean;membershipRole?:string|null}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
  }


  // Anonymous physical companion-seat evidence is distinct from named adult
  // lead attendance and its immutable closeout. No companion identifiers,
  // individual attendance, pickup, condition, or contact data is collected.
  const cohortKind='church_free_event_companion_count';
  const cohortPin=z.object({originalId:id,leadEffectiveId:id,eventVersion:version,registrationId:id,registrationVersion:version,
    observedCompanions:z.number().int().min(0).max(5),observedVerified:z.literal(true),requestId:id}).strict();
  const countCommand=z.discriminatedUnion('action',[
    cohortPin.extend({action:z.literal('record')}).strict(),
    cohortPin.extend({action:z.literal('correct'),previousId:id,reason:z.enum(['entry-error','verified-recount'])}).strict(),
  ]);
  async function countActor(tx:Tx,request:unknown,actor:Actor){
    const r=request as {tenantContext?:{status?:string;viaPlatformRole?:boolean};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    if(!r.tenantContext||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!r.authTokenFingerprint||
      (r.authSession?.sessionType==='module'&&r.authSession.moduleId!==slug))throw missing();
    const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
      eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(rows.length!==1)throw missing();return rows[0].id;
  }
  const countProject=(r:Row)=>({id:r.id,originalId:r.data.originalId,leadEffectiveId:r.data.leadEffectiveId,eventVersion:r.data.eventVersion,
    registrationId:r.data.registrationId,registrationVersion:r.data.registrationVersion,seatCount:r.data.seatCount,observedCompanions:r.data.observedCompanions,
    previousId:r.data.previousId??null,revision:r.data.revision,requestId:r.data.requestId,action:r.data.action,reason:r.data.reason??null,recordedAt:r.createdAt.toISOString()});
  async function currentCountBasis(tx:Tx,actor:Actor,eventId:string,originalId:string,eventVersion:number,history:History){
    const original=await originalObservation(tx,actor,eventId,originalId,eventVersion),lead=effective(original,history);
    if(lead.outcome!=='attended')throw conflict('Only a currently attended verified adult lead can have companion-seat observations.');
    const [seat]=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),eq(items.id,String(original.data.registrationId)),
      eq(field('eventId'),eventId),eq(items.status,'confirmed'))).limit(1);
    if(!seat||seat.version!==original.data.registrationVersion)throw conflict('The exact confirmed party changed.');
    const seatCount=churchRegistrationSeatCount(seat.data);
    if(seatCount<=1)throw conflict('This registration has no reserved companion seats.');
    return {original,lead,seat,seatCount};
  }
  function countChain(rows:Row[],basis:Awaited<ReturnType<typeof currentCountBasis>>){
    const selected=rows.filter(row=>row.data.originalId===basis.original.id&&row.data.leadEffectiveId===basis.lead.id&&
      row.data.eventVersion===basis.original.data.eventVersion&&row.data.registrationVersion===basis.seat.version&&row.data.registrationId===basis.seat.id)
      .sort((a,b)=>Number(a.data.revision)-Number(b.data.revision));
    let prior:Row|undefined;
    for(const r of selected){
      if(r.data.revision!==(prior?Number(prior.data.revision)+1:1)||(r.data.previousId??null)!==(prior?.id??null)||
        r.data.seatCount!==basis.seatCount||!Number.isInteger(r.data.observedCompanions)||Number(r.data.observedCompanions)<0||
        Number(r.data.observedCompanions)>=basis.seatCount)throw conflict('Anonymous seat evidence requires exact chain review.');
      prior=r;
    }
    return {prior,selected};
  }
  async function countRows(tx:Tx,actor:Actor,eventId:string){
    const rows=await tx.select().from(items).where(and(...scope(actor,cohortKind),eq(field('eventId'),eventId),eq(items.status,'recorded'))).limit(401);
    if(rows.length>400)throw conflict('This event reached the companion observation history limit.');
    return rows;
  }
  app.get(base+'/:eventId/cohort-counts',opts,async(request,reply)=>{
    try{
      manager(request);const actor=auth(request),{eventId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await countActor(tx,request,actor);
        const selected=await event(tx,actor,eventId),history=await corrections(tx,actor,eventId),rows=await countRows(tx,actor,eventId);
        const registrations=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),eq(field('eventId'),eventId),eq(items.status,'confirmed'))).limit(201);
        if(registrations.length>200)throw conflict('Too many confirmed party registrations.');
        const reserved=registrations.reduce((sum,seat)=>sum+Math.max(0,churchRegistrationSeatCount(seat.data)-1),0);
        const originals=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId),eq(items.status,'recorded'))).limit(401);
        if(originals.length>400)throw conflict('Too many adult lead observations.');
        const eligible=[],used=new Set<string>(),seen=new Set<string>();
        let occupied=0;
        for(const original of originals){
          if(!registrations.some(r=>r.id===original.data.registrationId&&churchRegistrationSeatCount(r.data)>1))continue;
          let basis:Awaited<ReturnType<typeof currentCountBasis>>;
          try{basis=await currentCountBasis(tx,actor,eventId,original.id,selected.version,history);}catch(e){if(e instanceof Refusal)continue;throw e;}
          if(seen.has(basis.seat.id))throw conflict('Duplicated adult lead evidence requires review.');
          seen.add(basis.seat.id);
          const {prior,selected:chain}=countChain(rows,basis);
          for(const row of chain)used.add(row.id);
          occupied+=prior?Number(prior.data.observedCompanions):0;
          eligible.push({originalId:original.id,leadEffectiveId:basis.lead.id,eventVersion:selected.version,registrationId:basis.seat.id,registrationVersion:basis.seat.version,
            seatCount:basis.seatCount,current:prior?countProject(prior):null,canCorrect:!!prior&&prior.createdByUserId!==actor.userId});
        }
        if(occupied>reserved)throw conflict('Current anonymous counts exceed reserved companion seats.');
        return {eventId,eventVersion:selected.version,reserved,observedOccupied:occupied,unobserved:reserved-occupied,eligible,
          history:rows.map(row=>({...countProject(row),historical:!used.has(row.id)}))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/cohort-counts',opts,async(request,reply)=>{
    try{
      manager(request);const actor=auth(request),{eventId}=params.parse(request.params),input=countCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const actorMembershipId=await countActor(tx,request,actor),rows=await countRows(tx,actor,eventId);
        const replay=rows.filter(row=>row.createdByUserId===actor.userId&&row.data.requestId===input.requestId);
        if(replay.length){
          if(replay.length!==1||replay[0].data.actorMembershipId!==actorMembershipId||
            Object.entries(input).some(([key,value])=>replay[0].data[key]!==value))throw conflict('The exact anonymous observation reference changed.');
          return {receipt:countProject(replay[0])};
        }
        const basis=await currentCountBasis(tx,actor,eventId,input.originalId,input.eventVersion,await corrections(tx,actor,eventId));
        if(basis.lead.id!==input.leadEffectiveId||basis.seat.id!==input.registrationId||basis.seat.version!==input.registrationVersion||
          input.observedCompanions>=basis.seatCount)throw conflict('Current adult lead, reserved companion seats or count changed.');
        const {prior}=countChain(rows,basis);
        if(input.action==='record'&&prior)throw conflict('This exact lead already has a companion count.');
        if(input.action==='correct'&&(!prior||prior.id!==input.previousId||prior.createdByUserId===actor.userId||
          prior.data.observedCompanions===input.observedCompanions))throw conflict('A different authorized manager must review the exact current count and record a changed observed count.');
        if(rows.length>=400)throw conflict('This event reached the anonymous observation history limit.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,itemType:'industry_v1:'+cohortKind,
          title:'Anonymous companion occupied-seat observation',status:'recorded',
          data:{...input,eventId,actorMembershipId,seatCount:basis.seatCount,revision:prior?Number(prior.data.revision)+1:1,previousId:prior?.id??null}}).returning();
        return {receipt:countProject(saved)};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/:eventId',opts,async(request,reply)=>{
    try {
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const existing=await event(tx,actor,eventId);
        const registrations=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),
          eq(field('eventId'),eventId),eq(items.status,'confirmed'))).orderBy(asc(items.createdAt),asc(items.id)).limit(201);
        if(registrations.length>200)throw conflict('Too many confirmed seats to review safely.');
        const approved=await rosterMap(tx,actor,registrations.flatMap(row=>row.createdByUserId?[row.createdByUserId]:[]));
        const previous=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId)))
          .orderBy(asc(items.createdAt),asc(items.id)).limit(401);
        if(previous.length>400)throw conflict('Too many previous receipts to display safely.');
        const history=await corrections(tx,actor,eventId);
        const receipts=previous.map(project);
        const correctionLedger=previous.map(row=>({originalId:row.id,...correctionView(row,history,actor)}));
        return {event:{id:existing.id,title:existing.title,date:existing.data.date,status:existing.status,version:existing.version},
          candidates:(await Promise.all(registrations.map(async row=>{
            const person=row.createdByUserId?approved.get(row.createdByUserId):undefined;
            return person&&await cohortObservationAllowed(tx,actor,row,person.id)?[{registrationId:row.id,registrationVersion:row.version,rosterId:person.id,name:person.title,
              alreadyRecorded:receipts.some(entry=>entry.registrationId===row.id),...(churchRegistrationSeatCount(row.data)>1?{seatCount:churchRegistrationSeatCount(row.data)}:{})}]:[];
          }))).flat(),confirmedCount:registrations.reduce((sum,row)=>sum+churchRegistrationSeatCount(row.data),0),receipts,correctionLedger};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/:eventId/closeout',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const basis=await closeoutBasis(tx,actor,eventId);
        const prior=await tx.select().from(items).where(and(...scope(actor,closeoutKind),eq(field('eventId'),eventId),eq(items.status,'recorded')))
          .orderBy(sql`${items.createdAt} desc`,sql`${items.id} desc`).limit(20);
        return {basis,history:prior.map(row=>closeoutReceipt(row,basis.digest))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/closeout',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params),input=sealInput.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,closeoutKind),eq(items.createdByUserId,actor.userId),
          eq(field('requestId'),input.requestId),eq(items.status,'recorded'))).limit(1);
        if(prior){
          if(prior.data.eventId!==eventId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This after-action review reference was already used.');
          return {created:false,receipt:closeoutReceipt(prior)};
        }
        const current=await closeoutBasis(tx,actor,eventId);
        if(current.event.version!==input.eventVersion||current.digest!==input.digest)
          throw conflict('The event attendance changed. Reload the exact after-action counts.');
        if(current.counts.pendingReviews)throw conflict('Resolve the pending reviews for currently matched attendance before sealing.');
        const existing=await tx.select().from(items).where(and(...scope(actor,closeoutKind),eq(field('eventId'),eventId),eq(items.status,'recorded'))).limit(21);
        if(existing.some(row=>row.data.digest===input.digest))throw conflict('These exact counts already have a sealed receipt. Reload the review.');
        if(existing.length>=20)throw conflict('This event reached its after-action receipt limit.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+closeoutKind,title:'Private free-event attendance counts',status:'recorded',
          data:{...input,eventId,counts:JSON.stringify(current.counts)}}).returning();
        return {created:true,receipt:closeoutReceipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });

  // Staff can review several actual adult outcomes after the event, each
  // independently observed, without inferring attendance from reserved seats.
  // Preserve individual native receipts so existing correction and closeout
  // continue to operate on the original exact record.
  app.post(base+'/:eventId/batch',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params),input=batchCommand.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const actorMembershipId=await countActor(tx,request,actor);
        const batchRows=await tx.select().from(items).where(and(...scope(actor,receiptKind),
          sql`${items.data}->>'batchId'=${input.batchId}`)).limit(13);
        const commands=input.observations.map(row=>({...row,eventVersion:input.eventVersion}));
        if(batchRows.length){
          if(batchRows.length!==commands.length||batchRows.some(row=>row.createdByUserId!==actor.userId||row.data.actorMembershipId!==actorMembershipId||
            row.data.eventId!==eventId||row.status!=='recorded'))throw conflict('This attendance batch reference already belongs to a different review.');
          const ordered=commands.map(command=>{
            const matches=batchRows.filter(row=>row.data.requestId===command.requestId);
            if(matches.length!==1||Object.entries(command).some(([key,value])=>matches[0].data[key]!==value))
              throw conflict('This attendance batch already has a different result.');
            return project(matches[0]);
          });
          return {created:false,receipts:ordered};
        }
        const previous=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId))).limit(401);
        if(previous.length+commands.length>400)throw conflict('The event reached its attendance history limit.');
        const priorReferences=await tx.select({id:items.id}).from(items).where(and(...scope(actor,receiptKind),
          eq(items.createdByUserId,actor.userId),inArray(field('requestId'),commands.map(row=>row.requestId)))).limit(1);
        if(priorReferences.length)throw conflict('An individual attendance request reference was already used.');
        const selected=await event(tx,actor,eventId),date=String(selected.data.date);
        if(selected.status!=='closed'||selected.version!==input.eventVersion||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>new Date().toISOString().slice(0,10))
          throw conflict('Select the exact closed, already occurred event.');
        const seats=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),eq(field('eventId'),eventId),
          eq(items.status,'confirmed'),inArray(items.id,commands.map(row=>row.registrationId)))).limit(13).for('share');
        if(seats.length!==commands.length)throw missing();
        for(const observed of commands){
          const seat=seats.find(row=>row.id===observed.registrationId);
          if(!seat?.createdByUserId||seat.version!==observed.registrationVersion||previous.some(row=>row.data.registrationId===observed.registrationId))
            throw conflict('A selected registration changed or has an immutable attendance receipt.');
          // This batch cannot infer a verified link from a name or a legacy
          // ambiguous account. All current adult-link incarnations are exact.
          const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
            eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,seat.createdByUserId),inArray(tenantUsers.role,['owner','admin','member']),
            eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
          const links=await tx.select().from(items).where(and(...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),
            eq(field('userId'),seat.createdByUserId))).limit(2).for('share');
          const aliases=await tx.select({id:items.id}).from(items).where(and(...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),
            eq(field('volunteerId'),observed.rosterId))).limit(2).for('share');
          const adults=await tx.select({id:items.id}).from(items).where(and(...scope(actor,'volunteer'),eq(items.id,observed.rosterId),eq(items.status,'active'))).limit(1).for('share');
          if(members.length!==1||links.length!==1||aliases.length!==1||aliases[0].id!==links[0].id||links[0].data.membershipId!==members[0].id||
            links[0].data.volunteerId!==observed.rosterId||adults.length!==1||!await cohortObservationAllowed(tx,actor,seat,observed.rosterId))
            throw conflict('A selected exact verified adult roster link is missing or changed.');
        }
        const saved=await tx.insert(items).values(commands.map(observed=>({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
          itemType:'industry_v1:'+receiptKind,title:'Internal adult free-event attendance receipt',status:'recorded',
          data:{...observed,eventId,eventDate:date,batchId:input.batchId,actorMembershipId}}))).returning();
        const ordered=commands.map(observed=>{const row=saved.find(r=>r.data.requestId===observed.requestId);if(!row)throw conflict('Exact attendance receipt unavailable.');return project(row);});
        return {created:true,receipts:ordered};
      });
      return reply.code(result.created?201:200).send({batchId:input.batchId,receipts:result.receipts});
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params),input=command.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.createdByUserId,actor.userId),
          eq(field('requestId'),input.requestId))).limit(1);
        if(prior) {
          if(prior.data.batchId||prior.data.eventId!==eventId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This attendance request reference was already used.');
          return {created:false,receipt:project(prior)};
        }
        const existing=await event(tx,actor,eventId);
        if(existing.status!=='closed')throw conflict('Close registration before recording adult attendance outcomes.');
        if(existing.version!==input.eventVersion)throw conflict('The event changed. Reload its current attendance roster.');
        const date=String(existing.data.date);
        if(date>new Date().toISOString().slice(0,10))throw conflict('Do not record attendance for a future event.');
        const [seat]=await tx.select().from(items).where(and(...scope(actor,'church_free_registration'),
          eq(items.id,input.registrationId),eq(field('eventId'),eventId),eq(items.status,'confirmed'))).limit(1);
        if(!seat?.createdByUserId)throw missing();
        if(seat.version!==input.registrationVersion)throw conflict('The confirmed registration changed. Reload the attendance roster.');
        const linked=(await rosterMap(tx,actor,[seat.createdByUserId])).get(seat.createdByUserId);
        if(linked?.id!==input.rosterId||!await cohortObservationAllowed(tx,actor,seat,input.rosterId))throw conflict('The exact verified adult roster link is missing or changed.');
        const [old]=await tx.select({id:items.id}).from(items).where(and(...scope(actor,receiptKind),
          eq(field('eventId'),eventId),eq(field('registrationId'),seat.id))).limit(1);
        if(old)throw conflict('This exact registration already has an immutable attendance receipt.');
        const count=await tx.select({id:items.id}).from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId))).limit(400);
        if(count.length>=400)throw conflict('The event reached its attendance history limit.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+receiptKind,title:'Internal adult free-event attendance receipt',status:'recorded',
          data:{...input,eventId,eventDate:date}}).returning();
        // No seat, waitlist, event or shared activity write. The outcome is attendance evidence only.
        return {created:true,receipt:project(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/corrections',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params),input=proposalInput.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const original=await originalObservation(tx,actor,eventId,input.originalId,input.eventVersion);
        const history=await corrections(tx,actor,eventId),current=effective(original,history);
        if(history.proposals.length+history.decisions.length>=398)throw conflict('The event reached the correction history limit.');
        if(current.id!==input.expectedEffectiveId||current.outcome===input.proposedOutcome)
          throw conflict('The effective attendance changed. Review the original and current receipt again.');
        const same=history.proposals.find(row=>row.createdByUserId===actor.userId&&row.data.originalId===original.id&&
          row.data.expectedEffectiveId===current.id&&row.data.proposedOutcome===input.proposedOutcome&&row.data.reason===input.reason&&
          !history.decisions.some(d=>d.data.proposalId===row.id));
        if(same)return {proposalId:same.id,status:'proposed'};
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+repairKind,title:'Adult attendance correction proposal',status:'proposed',
          data:{...input,eventId,previousOutcome:current.outcome,previousRevision:current.revision}}).returning({id:items.id});
        return reply.code(201).send({proposalId:saved.id,status:'proposed'});
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:eventId/corrections/:proposalId/review',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId,proposalId}=params.extend({proposalId:id}).parse(request.params),input=reviewInput.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const history=await corrections(tx,actor,eventId),proposal=history.proposals.find(row=>row.id===proposalId);
        if(!proposal)throw missing();
        if(proposal.createdByUserId===actor.userId)throw conflict('A different authorized manager must review this correction.');
        if(proposal.version!==input.expectedVersion||proposal.data.eventVersion!==input.eventVersion||
          history.decisions.some(row=>row.data.proposalId===proposal.id))throw conflict('That exact correction was already reviewed or changed.');
        if(history.proposals.length+history.decisions.length>=400)throw conflict('The event reached the correction history limit.');
        const original=await originalObservation(tx,actor,eventId,String(proposal.data.originalId),input.eventVersion);
        const current=effective(original,history);
        if(current.id!==proposal.data.expectedEffectiveId||current.revision!==proposal.data.previousRevision||
          current.outcome!==proposal.data.previousOutcome)throw conflict('A newer attendance correction took effect. Review the current outcome first.');
        const status=input.decision==='approve'?'approved':'declined';
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+decisionKind,title:'Adult attendance correction decision',status,
          data:{eventId,eventVersion:input.eventVersion,originalId:original.id,proposalId:proposal.id,proposalVersion:proposal.version,
            expectedEffectiveId:current.id,revision:current.revision+1,outcome:proposal.data.proposedOutcome,reason:proposal.data.reason}}).returning({id:items.id});
        return {decisionReceiptId:saved.id,status};
      });
    }catch(e){return fail(reply,e);}
  });
}
