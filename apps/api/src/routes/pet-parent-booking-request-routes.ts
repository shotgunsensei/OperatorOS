import type {FastifyInstance,FastifyReply,FastifyRequest,RouteShorthandOptions} from 'fastify';
import {and,asc,eq,gt,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Guards={
  management:RouteShorthandOptions; actorOnly:RouteShorthandOptions;
  assertManager(request:FastifyRequest):{tenantId:string;userId:string}; assertParent(request:FastifyRequest):string;
  lock(tx:Tx,userId:string):Promise<unknown>; currentGrant(tx:Tx,userId:string):Promise<Row>;
  hidden():Error; changed():Error; respond(request:FastifyRequest,reply:FastifyReply,error:unknown):unknown;
};
const slug='pet-service-manager',release='pet_parent_pilot_booking_release_v1',requestType='pet_parent_pilot_booking_request_v1';
const managerPath='/v1/modules/'+slug+'/pet-parent-pilot/booking-requests';
const parentPath='/v1/pet-parent-pilot/booking-request';
const consent='request_alternate_time_v1';
const empty=z.object({}).strict();
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const version=z.number().int().positive().max(2147483646);
function dateValue(date:string){
  const time=Date.parse(date+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===date?time:NaN;
}
const DateOnly=z.string().refine(value=>Number.isFinite(dateValue(value)));
const windowPick=z.enum(['morning','afternoon','evening','any']);
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const field=(name:string,value:string)=>sql`${items.data}->>${name}=${value}`;
const lockBooking=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
const publicStatus=(s:string)=>s==='pending'?'pending':'reviewed';
function finiteVersion(value:unknown){return version.parse(value);}

export function registerPetParentBookingRequests(app:FastifyInstance,guards:Guards){
  const {management,actorOnly,assertManager,assertParent,lock,currentGrant,hidden,changed,respond}=guards;
  async function booked(tx:Tx,grant:Row,visitId:string,visitVersion:number){
    const {rows}=await tx.execute<{date:string;localTime:string;pet:string;notPast:boolean}>(sql`
      select v.data->>'date' date,v.data->>'startTime' "localTime",p.title pet,
         (v.data->>'date' >= to_char(clock_timestamp() at time zone 'UTC' - interval '1 day','YYYY-MM-DD')) "notPast"
      from module_workflow_items v
      join module_workflow_items p on p.id::text=v.data->>'petId'
        and p.tenant_id=v.tenant_id and p.module_slug=v.module_slug and p.deleted_at is null
        and p.item_type='industry_v1:pet_profile'
      join module_workflow_items h on h.id::text=p.data->>'householdId'
        and h.tenant_id=v.tenant_id and h.module_slug=v.module_slug and h.deleted_at is null
        and h.item_type='industry_v1:household'
      where v.tenant_id=${grant.tenantId} and v.module_slug=${slug} and v.deleted_at is null
        and v.item_type='industry_v1:service_booking' and v.status='booked' and v.id=${visitId}
        and v.version=${visitVersion} and h.id=${String(grant.data.householdId)}
      limit 1`);
    const row=rows[0];
    // Visit dates are recorded as business-local civil dates without a trusted zone.
    // A UTC one-day grace only avoids rejecting today's records across timezones;
    // this is never a booking eligibility or availability decision.
    if(!row?.notPast||!Number.isFinite(dateValue(row.date))||!/^([01]\d|2[0-3]):[0-5]\d$/.test(row.localTime))throw hidden();
    return {date:row.date,localTime:row.localTime,pet:row.pet.replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,160)||'Pet'};
  }
  async function releaseFor(tx:Tx,grant:Row){
    const result=await tx.select().from(items).where(and(scope(grant.tenantId,release),field('grantId',grant.id))).limit(2);
    if(result.length!==1||result[0].data.grantVersion!==grant.version)throw hidden();
    const allowed=result[0];
    const appointment=await booked(tx,grant,String(allowed.data.visitId),finiteVersion(allowed.data.visitVersion));
    return {allowed,appointment};
  }
  async function existingFor(tx:Tx,allowed:Row){
    const existing=await tx.select().from(items).where(and(scope(allowed.tenantId,requestType),field('releaseId',allowed.id))).limit(2);
    if(existing.length>1)throw hidden();
    return existing[0];
  }
  async function audit(tx:Tx,row:Row,userId:string,action:string){
    await tx.insert(activityFeed).values({tenantId:row.tenantId,userId,action,entityType:row.itemType,entityId:row.id,
      metadata:{moduleSlug:slug}});
  }

  app.post(managerPath+'/release',management,async(req,reply)=>{
    try{
      const actor=assertManager(req);empty.parse(req.query);
      const input=z.object({grantId:uuid,grantVersion:version,visitId:uuid,visitVersion:version,confirmExactAppointment:z.literal(true)}).strict().parse(req.body);
      const result=await db.transaction(async tx=>{
        const [candidate]=await tx.select().from(items).where(and(scope(actor.tenantId,'pet_parent_pilot_v1'),eq(items.id,input.grantId))).limit(1);
        if(!candidate||typeof candidate.data.userId!=='string')throw hidden();
        await lock(tx,candidate.data.userId);
        await lockBooking(tx,actor.tenantId);
        const grant=await currentGrant(tx,candidate.data.userId);
        if(grant.id!==input.grantId||grant.tenantId!==actor.tenantId||grant.version!==input.grantVersion)throw hidden();
        await booked(tx,grant,input.visitId,input.visitVersion);
        const [existing]=await tx.select().from(items).where(and(scope(actor.tenantId,release),field('grantId',grant.id))).limit(1);
        if(existing){
          if(existing.data.visitId!==input.visitId||existing.data.visitVersion!==input.visitVersion||existing.data.grantVersion!==grant.version)throw changed();
          return {row:existing,replay:true};
        }
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:release,status:'released',title:'Pilot appointment released',
          createdByUserId:actor.userId,data:{grantId:grant.id,grantVersion:grant.version,visitId:input.visitId,visitVersion:input.visitVersion}}).returning();
        await audit(tx,row,actor.userId,'pet_parent_booking_request_released');
        return {row,replay:false};
      });
      return reply.code(result.replay?200:201).send({state:'released'});
    }catch(error){return respond(req,reply,error);}
  });

  app.get(parentPath,actorOnly,async(req,reply)=>{
    try{
      const actor=assertParent(req);empty.parse(req.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor);
        const grant=await currentGrant(tx,actor);
        await lockBooking(tx,grant.tenantId);
        const {allowed,appointment}=await releaseFor(tx,grant);
        const row=await existingFor(tx,allowed);
        return {appointment,request:row?{state:publicStatus(row.status),preferredDate:row.data.preferredDate,window:row.data.window}:null};
      });
    }catch(error){return respond(req,reply,error);}
  });

  app.post(parentPath,actorOnly,async(req,reply)=>{
    try{
      const actor=assertParent(req);empty.parse(req.query);
      const input=z.object({consent:z.literal(consent),preferredDate:DateOnly,window:windowPick}).strict().parse(req.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor);
        const grant=await currentGrant(tx,actor);
        await lockBooking(tx,grant.tenantId);
        const {allowed,appointment}=await releaseFor(tx,grant);
        const today=new Date().toISOString().slice(0,10);
        if(input.preferredDate<today||Math.abs(dateValue(input.preferredDate)-dateValue(appointment.date))>14*86400000)
          throw new z.ZodError([{code:'custom',path:['preferredDate'],message:'Choose a date near the original visit.'}]);
        const prior=await existingFor(tx,allowed);
        if(prior){
          if(prior.data.preferredDate!==input.preferredDate||prior.data.window!==input.window||prior.createdByUserId!==actor)throw changed();
          return {row:prior,replay:true};
        }
        const [row]=await tx.insert(items).values({tenantId:grant.tenantId,moduleSlug:slug,itemType:requestType,status:'pending',
          createdByUserId:actor,title:'Parent alternate timing request',
          data:{grantId:grant.id,releaseId:allowed.id,visitId:allowed.data.visitId,visitVersion:allowed.data.visitVersion,
            preferredDate:input.preferredDate,window:input.window,consent}}).returning();
        await audit(tx,row,actor,'pet_parent_booking_request_recorded');
        return {row,replay:false};
      });
      return reply.code(result.replay?200:201).send({state:publicStatus(result.row.status)});
    }catch(error){return respond(req,reply,error);}
  });

  app.get(managerPath,management,async(req,reply)=>{
    try{
      const {tenantId}=assertManager(req);
      const {after}=z.object({after:uuid.optional()}).strict().parse(req.query);
      const queue=await db.select({id:items.id,version:items.version,status:items.status,
        visitId:sql<string>`${items.data}->>'visitId'`,visitVersion:sql<number>`(${items.data}->>'visitVersion')::int`,
        preferredDate:sql<string>`${items.data}->>'preferredDate'`,window:sql<string>`${items.data}->>'window'`,
        disposition:sql<string>`${items.data}->>'disposition'`})
        .from(items).where(and(scope(tenantId,requestType),after?gt(items.id,after):undefined)).orderBy(asc(items.id)).limit(101);
      const requests=queue.slice(0,100);
      return {requests,nextCursor:queue.length>100?requests.at(-1)?.id:null};
    }catch(error){return respond(req,reply,error);}
  });

  app.patch(managerPath+'/:id/review',management,async(req,reply)=>{
    try{
      const actor=assertManager(req);empty.parse(req.query);
      const {id}=z.object({id:uuid}).strict().parse(req.params);
      const input=z.object({expectedVersion:version,disposition:z.enum(['follow_up_required','declined'])}).strict().parse(req.body);
      return await db.transaction(async tx=>{
        const [initial]=await tx.select().from(items).where(and(scope(actor.tenantId,requestType),eq(items.id,id))).limit(1);
        if(!initial)throw hidden();
        await lock(tx,initial.createdByUserId);
        await lockBooking(tx,actor.tenantId);
        const grant=await currentGrant(tx,initial.createdByUserId);
        if(grant.tenantId!==actor.tenantId||grant.id!==initial.data.grantId)throw hidden();
        const {allowed}=await releaseFor(tx,grant);
        const row=await existingFor(tx,allowed);
        if(!row||row.id!==id)throw hidden();
        if(row.status==='reviewed'&&row.data.disposition===input.disposition&&row.data.reviewedBy===actor.userId&&input.expectedVersion+1===row.version)
          return {id,state:'reviewed',version:row.version};
        if(row.status!=='pending'||row.version!==input.expectedVersion)throw changed();
        const [saved]=await tx.update(items).set({status:'reviewed',version:row.version+1,updatedAt:new Date(),
          data:{...row.data,disposition:input.disposition,reviewedBy:actor.userId,reviewedAt:new Date().toISOString()}})
          .where(and(scope(actor.tenantId,requestType),eq(items.id,id),eq(items.version,row.version))).returning();
        if(!saved)throw changed();
        await audit(tx,saved,actor.userId,'pet_parent_booking_request_reviewed');
        return {id,state:'reviewed',version:saved.version};
      });
    }catch(error){return respond(req,reply,error);}
  });
}
