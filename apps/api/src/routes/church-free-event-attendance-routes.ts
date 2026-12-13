import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,asc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/free-event-attendance';
const receiptKind='church_free_event_attendance';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_647);
const params=z.object({eventId:id});
const command=z.object({registrationId:id,registrationVersion:version,eventVersion:version,rosterId:id,outcome:z.enum(['attended','no-show']),
  adultVerified:z.literal(true),observedVerified:z.literal(true),requestId:id}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(actor:Actor,kind:string)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const field=(key:'eventId'|'registrationId'|'userId'|'volunteerId'|'requestId')=>sql<string>`${items.data} ->> ${key}`;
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
function project(row:Row) {
  return {id:row.id,registrationId:row.data.registrationId,registrationVersion:row.data.registrationVersion,
    eventVersion:row.data.eventVersion,date:row.data.eventDate,rosterId:row.data.rosterId,outcome:row.data.outcome,recordedAt:row.createdAt};
}
export async function registerChurchFreeEventAttendanceRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown) {if(!hasManagerAccess(request))throw missing();}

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
        const receipts=previous.map(project);
        return {event:{id:existing.id,title:existing.title,date:existing.data.date,status:existing.status,version:existing.version},
          candidates:registrations.flatMap(row=>{
            const person=row.createdByUserId?approved.get(row.createdByUserId):undefined;
            return person?[{registrationId:row.id,registrationVersion:row.version,rosterId:person.id,name:person.title,
              alreadyRecorded:receipts.some(entry=>entry.registrationId===row.id)}]:[];
          }),confirmedCount:registrations.length,receipts};
      });
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/:eventId',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),{eventId}=params.parse(request.params),input=command.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.createdByUserId,actor.userId),
          eq(field('requestId'),input.requestId))).limit(1);
        if(prior) {
          if(prior.data.eventId!==eventId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This attendance request reference was already used.');
          return {receipt:project(prior)};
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
        if(linked?.id!==input.rosterId)throw conflict('The exact verified adult roster link is missing or changed.');
        const [old]=await tx.select({id:items.id}).from(items).where(and(...scope(actor,receiptKind),
          eq(field('eventId'),eventId),eq(field('registrationId'),seat.id))).limit(1);
        if(old)throw conflict('This exact registration already has an immutable attendance receipt.');
        const count=await tx.select({id:items.id}).from(items).where(and(...scope(actor,receiptKind),eq(field('eventId'),eventId))).limit(400);
        if(count.length>=400)throw conflict('The event reached its attendance history limit.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+receiptKind,title:'Internal adult free-event attendance receipt',status:'recorded',
          data:{...input,eventId,eventDate:date}}).returning();
        // No seat, waitlist, event or shared activity write. The outcome is attendance evidence only.
        return reply.code(201).send({receipt:project(saved)});
      });
    }catch(e){return fail(reply,e);}
  });
}
