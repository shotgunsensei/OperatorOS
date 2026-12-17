import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,asc,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { churchCivilClock } from '@operatoros/sdk/church-campus-civil';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/adult-service-door';
const deskKind='church_adult_service_door',presenceKind='church_adult_service_presence',receiptKind='church_adult_service_door_receipt';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const params=z.object({serviceId:id});
const trace={requestId:id};
const command=z.discriminatedUnion('action',[
  z.object({...trace,action:z.literal('open'),serviceVersion:version,capacity:z.number().int().min(1).max(300)}).strict(),
  z.object({...trace,action:z.literal('admit'),deskId:id,deskVersion:version,rosterId:id,accountId:id,
    adultPresentVerified:z.literal(true)}).strict(),
  z.object({...trace,action:z.literal('depart'),deskId:id,deskVersion:version,presenceId:id,presenceVersion:version}).strict(),
  z.object({...trace,action:z.literal('close'),deskId:id,deskVersion:version}).strict(),
]);
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(actor:Actor,kind:string)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const field=(key:'serviceId'|'deskId'|'rosterId'|'accountId'|'userId'|'volunteerId'|'requestId')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching staffed service or adult check-in record was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact service, adult roster, operational capacity and verified action fields.'});
  throw e;
}
async function source(tx:Tx,actor:Actor,serviceId:string) {
  const [row]=await tx.select().from(items).where(and(...scope(actor,'service'),eq(items.id,serviceId))).limit(1);
  if(!row)throw missing();
  return row;
}
async function confirmServiceDate(tx:Tx,actor:Actor,service:Row) {
  const date=String(service.data.date),now=Date.now();
  if(service.data.recurringCampusId) {
    const [campus]=await tx.select().from(items).where(and(...scope(actor,'church_campus'),
      eq(items.id,String(service.data.recurringCampusId)))).limit(1);
    if(typeof campus?.data.timeZone!=='string')throw conflict('The service campus clock could not be verified.');
    if(churchCivilClock(now,campus.data.timeZone).date!==date)
      throw conflict('Adults can enter only on the scheduled local campus date.');
  } else if(date<new Date(now-86_400_000).toISOString().slice(0,10)||date>new Date(now+86_400_000).toISOString().slice(0,10)){
    throw conflict('This service is not near its scheduled date. Do not backdate or pre-record an attendance entry.');
  }
}
async function linkedAdults(tx:Tx,actor:Actor,accountId?:string) {
  const links=await tx.select({accountId:field('userId'),rosterId:field('volunteerId')}).from(items).where(and(
    ...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),accountId?eq(field('userId'),accountId):undefined,
  )).limit(1001);
  if(links.length>1000)throw conflict('The linked roster is too large for this desk. Review the organization roster first.');
  if(!links.length)return [];
  const valid=await tx.select({id:tenantUsers.userId}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),
      inArray(tenantUsers.userId,links.map(row=>row.accountId)),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).for('share');
  if(!valid.length)return [];
  const roster=await tx.select({id:items.id,name:items.title}).from(items).where(and(...scope(actor,'volunteer'),
    eq(items.status,'active'),inArray(items.id,links.map(row=>row.rosterId))));
  return links.flatMap(link=>{
    const entry=roster.find(person=>person.id===link.rosterId);
    return entry&&valid.some(row=>row.id===link.accountId)?[{...link,name:entry.name}]:[];
  }).sort((a,b)=>a.name.localeCompare(b.name)||a.rosterId.localeCompare(b.rosterId));
}
function occupancy(tx:Tx,actor:Actor,deskId:string){
  return tx.select().from(items).where(and(...scope(actor,presenceKind),eq(field('deskId'),deskId),eq(items.status,'inside')))
    .orderBy(asc(items.createdAt),asc(items.id)).limit(301);
}
function projectDesk(row:Row) {
  return {id:row.id,status:row.status,version:row.version,capacity:row.data.capacity,capturedServiceVersion:row.data.serviceVersion};
}
function projectReceipt(row:Row) {
  return {id:row.id,action:row.data.action,resultVersion:row.data.resultVersion,rosterId:row.data.resultRosterId??null,
    presenceId:row.data.resultPresenceId??null,at:row.createdAt};
}

/** Manager-operated adult door workflow on planned Church services, separate from volunteer-role
 * attendance and free-event reservations. Not a public kiosk, seat inventory, or age verification. */
export async function registerChurchAdultServiceDoorRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown){if(!hasManagerAccess(request))throw missing();}
  app.get(base+'/:serviceId',opts,async(request,reply)=>{
    try {
      manager(request);
      const actor=auth(request),{serviceId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const service=await source(tx,actor,serviceId);
        const [openDesk]=await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId),eq(items.status,'open'))).limit(1);
        const [latest]=openDesk?[]:await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId)))
          .orderBy(desc(items.createdAt),desc(items.id)).limit(1);
        const desk=openDesk??latest;
        const linked=openDesk?await linkedAdults(tx,actor):[];
        const inside=openDesk?await occupancy(tx,actor,openDesk.id):[];
        if(inside.length>300)throw conflict('The operational occupancy record requires a manager review.');
        const receipts=desk?await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('deskId'),desk.id)))
          .orderBy(desc(sql`(${items.data} ->> 'resultVersion')::integer`),desc(items.id)).limit(100):[];
        return {service:{id:service.id,date:service.data.date,time:service.data.time,version:service.version,status:service.status},
          desk:desk?projectDesk(desk):null,linked,inside:inside.map(row=>({id:row.id,version:row.version,rosterId:row.data.rosterId,
            title:linked.find(entry=>entry.rosterId===row.data.rosterId)?.name??'Previously verified adult entry'})),
          receipts:receipts.map(projectReceipt)};
      });
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/:serviceId',opts,async(request,reply)=>{
    try {
      manager(request);
      const actor=auth(request),{serviceId}=params.parse(request.params),input=command.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.createdByUserId,actor.userId),
          eq(field('requestId'),input.requestId))).limit(1);
        if(prior){
          if(prior.data.serviceId!==serviceId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This desk action reference was already used.');
          return {created:false,receipt:projectReceipt(prior)};
        }
        const service=await source(tx,actor,serviceId);
        const [live]=await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId),eq(items.status,'open'))).limit(1);
        let desk:Row,presence:Row|undefined;
        if(input.action==='open') {
          if(live)throw conflict('A staffed adult door is already open for this service.');
          if(service.status!=='planned'||service.version!==input.serviceVersion)
            throw conflict('Only the exact saved planned service can open an adult door.');
          [desk]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:'+deskKind,title:'Private staffed adult service door',status:'open',
            data:{serviceId,serviceVersion:service.version,capacity:input.capacity}}).returning();
        } else {
          if(!live||live.id!==input.deskId)throw missing();
          if(live.version!==input.deskVersion)throw conflict('The staffed door changed. Reload the current occupancy before trying again.');
          const room=await occupancy(tx,actor,live.id);
          if(room.length>300)throw conflict('The operational occupancy record requires a manager review.');
          if(input.action==='admit'){
            if(service.status!=='planned'||service.version!==live.data.serviceVersion)
              throw conflict('The service changed. Do not admit anyone to this old door session.');
            await confirmServiceDate(tx,actor,service);
            const [linked]=await linkedAdults(tx,actor,input.accountId);
            if(linked?.rosterId!==input.rosterId)throw missing();
            if(room.some(row=>row.data.accountId===input.accountId||row.data.rosterId===input.rosterId))
              throw conflict('This exact adult already has an open check-in.');
            if(room.length>=Number(live.data.capacity))throw conflict('The staffed operational capacity is full.');
            [presence]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
              itemType:'industry_v1:'+presenceKind,title:'Private staffed adult presence',status:'inside',
              data:{deskId:live.id,accountId:input.accountId,rosterId:input.rosterId}}).returning();
          } else if(input.action==='depart'){
            const exact=room.find(row=>row.id===input.presenceId&&row.version===input.presenceVersion);
            if(!exact)throw conflict('This exact adult presence changed. Reload before recording departure.');
            [presence]=await tx.update(items).set({status:'departed',version:exact.version+1,updatedAt:new Date()})
              .where(eq(items.id,exact.id)).returning();
          } else if(room.length)throw conflict('Record departures before closing this staffed door.');
          [desk]=await tx.update(items).set({status:input.action==='close'?'closed':'open',version:live.version+1,updatedAt:new Date()})
            .where(eq(items.id,live.id)).returning();
        }
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+receiptKind,title:'Private adult door action receipt',status:'recorded',
          data:{...input,serviceId,deskId:desk.id,resultVersion:desk.version,resultRosterId:presence?.data.rosterId??null,
            resultPresenceId:presence?.id??null}}).returning();
        return {created:true,receipt:projectReceipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
}
