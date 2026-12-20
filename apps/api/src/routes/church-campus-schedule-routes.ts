import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,eq,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchCivilClock,churchCivilWeekday,countChurchCivilInstants } from '../lib/industry/church-campus-civil.js';
import { activeSeriesVersion,campusField,campusScope,campusSeries,materializedOccurrence,type CampusTx } from '../lib/industry/church-campus-schedule.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/campus-schedule';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
});
const review=z.object({seriesId:z.string().uuid(),date}).strict();
const confirm=review.extend({digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Actor={tenantId:string;userId:string};
type Selection=z.infer<typeof review>;
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No active campus series matches this request.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required series date and review reference.'});
  throw e;
}
const lock=(tx:CampusTx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
async function proposal(tx:CampusTx,actor:Actor,input:Selection) {
  const {series,campus}=await campusSeries(tx,actor.tenantId,input.seriesId,missing);
  const timeZone=String(campus.data.timeZone),today=churchCivilClock(Date.now(),timeZone).date;
  if(input.date<today)throw conflict('The date is already past in this campus time zone.');
  const version=await activeSeriesVersion(tx,actor.tenantId,series.id,input.date);
  if(!version||Number(version.data.weeklyDay)!==churchCivilWeekday(input.date))
    throw conflict('The effective series version does not schedule this date.');
  if(await materializedOccurrence(tx,actor.tenantId,series.id,input.date))
    throw conflict('This exact series date already has a saved service. No duplicate was created.');
  const [exception]=await tx.select().from(items).where(and(...campusScope(actor.tenantId,'church_series_exception'),
    eq(items.status,'recorded'),eq(campusField('seriesId'),series.id),eq(campusField('date'),input.date))).limit(1);
  if(exception?.data.mode==='skip')throw conflict('A one-date exception skips this occurrence.');
  const time=String(exception?.data.time||version.data.time),location=String(exception?.data.location||version.data.location);
  const instants=countChurchCivilInstants(input.date,time,timeZone);
  if(instants!==1)throw conflict(instants===0?'That local time does not exist on this campus date. Use a one-date time override.':
    'That local time occurs twice on this campus date. Use a one-date time override.');
  const result={campusId:campus.id,campus:campus.title,timeZone,seriesId:series.id,versionId:version.id,versionEffectiveFrom:version.data.effectiveFrom,
    exceptionId:exception?.id??null,date:input.date,time,location,durationMinutes:String(version.data.durationMinutes??''),title:String(version.data.serviceName)};
  return {...result,digest:createHash('sha256').update(JSON.stringify([result,series.version,campus.version,version.version,exception?.version??null])).digest('hex')};
}
export async function registerChurchCampusScheduleRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown) {
    if(!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must review campus service planning.');
  }
  app.post(base+'/preview',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),input=review.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        return {review:await proposal(tx,actor,input)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/materialize',opts,async(request,reply)=>{
    try{
      manager(request);
      const actor=auth(request),input=confirm.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const resolved=await proposal(tx,actor,input);
        if(resolved.digest!==input.digest)throw conflict('The series or one-date exception changed. Review this date again.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:service',title:resolved.title,status:'planned',data:{date:resolved.date,time:resolved.time,
            location:resolved.location,handoff:'',...(resolved.durationMinutes?{durationMinutes:resolved.durationMinutes}:{}),recurringCampusId:resolved.campusId,recurringSeriesId:resolved.seriesId,
            recurringVersionId:resolved.versionId,recurringDate:resolved.date}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_campus_service_materialized',
          entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,seriesId:resolved.seriesId,versionId:resolved.versionId}});
        return {serviceId:saved.id,date:resolved.date,time:resolved.time,campusId:resolved.campusId,seriesId:resolved.seriesId,
          versionId:resolved.versionId,exceptionId:resolved.exceptionId,digest:resolved.digest};
      });
    }catch(e){return fail(reply,e);}
  });
}
