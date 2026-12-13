import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { registerChurchSelfAvailabilityRoutes } from './church-volunteer-self-availability-routes.js';
import { churchVolunteerCalendarAttachment } from '../lib/industry/church-volunteer-calendar.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const authority=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const json=(field:'userId'|'volunteerId'|'serviceId'|'requestId')=>sql<string>`${items.data} ->> ${field}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
const uuid=z.string().uuid();
const version=z.number().int().positive().max(2_147_483_646);
const linkSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('link'),userId:uuid,volunteerId:uuid}).strict(),
  z.object({action:z.literal('revoke'),userId:uuid,volunteerId:uuid}).strict(),
]);
const responseSchema=z.object({coverageId:uuid,coverageVersion:version,serviceVersion:version,requestId:uuid,
  response:z.enum(['accept','decline'])}).strict();
class Refusal extends Error { constructor(readonly status:number,message:string){super(message);} }
const notFound=()=>new Refusal(404,'No available volunteer assignment matches this request.');
const badState=(message:string)=>new Refusal(409,message);
function failure(reply:FastifyReply,error:unknown) {
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the required volunteer response fields.'});
  throw error;
}
async function member(tx:Tx,actor:Actor) {
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(
    eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,actor.userId),
  )).limit(1);
  if(!row)throw notFound();
}
async function linkedRoster(tx:Tx,actor:Actor) {
  await member(tx,actor);
  const [row]=await tx.select({volunteerId:json('volunteerId')}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),eq(json('userId'),actor.userId),
  )).limit(1);
  if(!row)return null;
  const [active]=await tx.select({id:items.id}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer'),eq(items.id,row.volunteerId),eq(items.status,'active'),
  )).limit(1);
  return active?.id??null;
}

export async function registerChurchVolunteerSelfRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  await registerChurchSelfAvailabilityRoutes(app);
  const noCache=async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');};
  const sameModule=async (request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
  };
  const home={onRequest:noCache,preHandler:[requireTenantMember,sameModule],bodyLimit:4096};
  const manager={...home,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  app.post(base+'/link',manager,async(request,reply)=>{
    try {
      if(!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can link a roster account.');
      const input=linkSchema.parse(request.body),actor=authority(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const active=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),
          eq(items.status,'active'),or(eq(json('userId'),input.userId),eq(json('volunteerId'),input.volunteerId)))).limit(2);
        const exact=active.find(row=>row.data.userId===input.userId&&row.data.volunteerId===input.volunteerId);
        if(input.action==='revoke') {
          if(!exact)throw notFound();
          await tx.update(items).set({status:'revoked',version:exact.version+1,updatedAt:new Date()}).where(eq(items.id,exact.id));
          await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
            action:'church_volunteer_link_revoked',entityType:exact.itemType,entityId:exact.id,metadata:{moduleSlug:slug}});
          return {linked:false};
        }
        await member(tx,{...actor,userId:input.userId});
        const [roster]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
          eq(items.id,input.volunteerId),eq(items.status,'active'))).limit(1);
        if(!roster)throw notFound();
        if(exact)return {linked:true};
        if(active.length)throw badState('This account or roster entry already has an active link. Revoke that exact link first.');
        const [linked]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,
          moduleSlug:slug,itemType:'industry_v1:volunteer_identity_link',title:'Volunteer account link',status:'active',
          data:{userId:input.userId,volunteerId:input.volunteerId}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'church_volunteer_link_created',entityType:linked.itemType,entityId:linked.id,metadata:{moduleSlug:slug}});
        return {linked:true};
      });
    } catch(error) {return failure(reply,error);}
  });

  app.get(base,home,async(request,reply)=>{
    try {
      const actor=authority(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const volunteer=await linkedRoster(tx,actor);
        if(!volunteer)return {assignments:[]};
        const planned=tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'service'),eq(items.status,'planned')));
        const coverage=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(json('volunteerId'),volunteer),
          inArray(items.status,['assigned','confirmed']),sql`${json('serviceId')} in (select id::text from (${planned}) as planned)`)).limit(201);
        if(coverage.length>200)throw badState('Too many open assignments. Ask a workspace manager to review your schedule.');
        if(!coverage.length)return {assignments:[]};
        const services=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
          inArray(items.id,coverage.map(row=>String(row.data.serviceId)))));
        return {assignments:coverage.flatMap(row=>{
          const service=services.find(candidate=>candidate.id===row.data.serviceId);
          return service?[{coverageId:row.id,coverageVersion:row.version,serviceVersion:service.version,
            role:row.title,service:service.title,date:service.data.date,time:service.data.time,
            location:service.data.location,status:row.status}]:[];
        }).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.time).localeCompare(String(b.time)))};
      });
    } catch(error) {return failure(reply,error);}
  });

  app.get(base+'/calendar/:coverageId',home,async(request,reply)=>{
    try {
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      const file=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const volunteer=await linkedRoster(tx,actor);
        if(!volunteer)throw notFound();
        const [coverage]=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(items.id,coverageId),
          eq(json('volunteerId'),volunteer),eq(items.status,'confirmed'))).limit(1);
        if(!coverage)throw notFound();
        const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
          eq(items.id,String(coverage.data.serviceId)),eq(items.status,'planned'))).limit(1);
        if(!service)throw notFound();
        const [accepted]=await tx.select({at:items.createdAt}).from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),
          eq(items.createdByUserId,actor.userId),eq(items.status,'recorded'),
          sql`(${items.data} ->> 'coverageId') = ${coverage.id}`,
          sql`(${items.data} ->> 'volunteerId') = ${volunteer}`,
          sql`(${items.data} ->> 'response') = 'accept'`,
          sql`(${items.data} ->> 'coverageVersion') = ${String(coverage.version-1)}`,
          sql`(${items.data} ->> 'serviceVersion') = ${String(service.version)}`,
        )).limit(1);
        if(!accepted)throw badState('Only your own acceptance of the current exact service is downloadable. Ask the coordinator to refresh the assignment if it changed.');
        const campusId=service.data.recurringCampusId;
        if(typeof campusId!=='string'||typeof service.data.durationMinutes!=='string')
          throw badState('This service does not have a verified campus time zone and staffing duration for a calendar file.');
        const [campus]=await tx.select({data:items.data}).from(items).where(and(...scope(actor.tenantId,'church_campus'),
          eq(items.id,campusId))).limit(1);
        if(typeof campus?.data.timeZone!=='string')
          throw badState('This service does not have a verified campus time zone and staffing duration for a calendar file.');
        // Verify current availability/qualification exactly as a confirmation, without advancing or writing any record.
        await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:{...coverage,status:'assigned'},
          next:{status:'confirmed',data:coverage.data},badState,notFound});
        try {
          return churchVolunteerCalendarAttachment({tenantId:actor.tenantId,coverageId:coverage.id,
            date:String(service.data.date),time:String(service.data.time),durationMinutes:service.data.durationMinutes,
            timeZone:campus.data.timeZone,serviceVersion:service.version,acceptedAt:accepted.at});
        }catch{throw badState('The service time is not a single verified campus window. No calendar file was created.');}
      });
      return reply.header('Content-Disposition','attachment; filename="church-volunteer-service.ics"')
        .header('X-Content-Type-Options','nosniff').type('text/calendar; charset=utf-8').send(file);
    }catch(error){return failure(reply,error);}
  });

  app.post(base+'/respond',home,async(request,reply)=>{
    try {
      const actor=authority(request),input=responseSchema.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const volunteer=await linkedRoster(tx,actor);
        if(!volunteer)throw notFound();
        const [receipt]=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),
          eq(items.createdByUserId,actor.userId),eq(json('requestId'),input.requestId))).limit(1);
        if(receipt) {
          if(receipt.data.volunteerId!==volunteer||Object.entries(input).some(([key,value])=>receipt.data[key]!==value))
            throw badState('This response reference was already used. Refresh the assignment before responding.');
          return {response:input.response,receiptId:receipt.id};
        }
        const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(items.id,input.coverageId),
          eq(json('volunteerId'),volunteer),inArray(items.status,['assigned','confirmed']))).limit(1);
        if(!row)throw notFound();
        const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
          eq(items.id,String(row.data.serviceId)),eq(items.status,'planned'))).limit(1);
        if(!service)throw notFound();
        if(row.version!==input.coverageVersion||service.version!==input.serviceVersion||input.response==='accept'&&row.status!=='assigned')
          throw badState('This assignment or its service changed. Refresh before responding.');
        const status=input.response==='accept'?'confirmed':'open';
        const data=status==='confirmed'?row.data:{...row.data,assignment:'',volunteerId:''};
        await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:row,next:{status,data},badState,notFound});
        await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
        await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:coverage_receipt',title:row.title,status:'recorded',data:{coverageId:row.id,serviceId:service.id,
            fromStatus:row.status,toStatus:status,previous:String(row.data.assignment??''),replacement:String(data.assignment??''),
            previousVolunteerId:volunteer,replacementVolunteerId:status==='confirmed'?volunteer:null,version:row.version+1,
            source:'volunteer-self-'+input.response}});
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:volunteer_self_receipt',title:'Volunteer response',status:'recorded',data:{...input,volunteerId:volunteer}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_volunteer_responded',
          entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,response:input.response,version:row.version+1}});
        return {response:input.response,receiptId:saved.id};
      });
    } catch(error) {return failure(reply,error);}
  });
}
