import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,eq,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchContract } from '../lib/industry/church.js';
import { enforceChurchResourceReservation } from '../lib/industry/church-resource-reservations.js';
import { churchResourceWindow } from '@operatoros/sdk/church-resource-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/resource-reschedule',receiptKind='church_resource_reschedule_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const draft=z.object({reservationId:uuid,reservationVersion:version,
  date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),setupStart:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  reason:z.enum(['service-time-changed','avoid-conflict','operational-change'])}).strict();
const execute=draft.extend({confirmed:z.literal(true),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Data=(typeof items.$inferSelect)['data'];
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No verified booking is available to this account.');
const invalid=(message:string)=>new Refusal(409,message);
const stale=()=>invalid('The booking or campus schedule changed. Check the exact new time again.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
async function record(tx:Tx,tenantId:string,kind:string,id:string) {
  const [row]=await tx.select().from(items).where(and(...churchScope(tenantId,kind),eq(items.id,id))).limit(1);
  return row;
}
const windowView=(data:Data)=>({setupDate:String(data.date),setupStart:String(data.setupStart),
  useDate:String(data.useDate||data.date),useStart:String(data.useStart),
  useEndDate:String(data.useEndDate||data.date),useEnd:String(data.useEnd),
  resetDate:String(data.resetDate||data.date),resetEnd:String(data.resetEnd)});

function relocate(data:Data,input:z.infer<typeof draft>,zone:string) {
  const original=churchResourceWindow(data,zone);
  // UTC is just the arithmetic grid for civil clock labels here; only the campus IANA resolver
  // below determines the actual instants. Exact offsets through every phase then have to agree.
  const civil=(date:string,time:string)=>{
    const text=date+'T'+time,stamp=Date.parse(text+':00.000Z');
    if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,16)!==text)throw invalid('Enter a real date and setup time.');
    return stamp;
  };
  const win=windowView(data),oldSetup=civil(win.setupDate,win.setupStart),newSetup=civil(input.date,input.setupStart);
  if(oldSetup===newSetup)throw invalid('Choose a different setup date or time.');
  const shift=(date:string,time:string)=>{
    const shifted=new Date(newSetup+civil(date,time)-oldSetup).toISOString();
    return [shifted.slice(0,10),shifted.slice(11,16)] as const;
  };
  const [useDate,useStart]=shift(win.useDate,win.useStart),[useEndDate,useEnd]=shift(win.useEndDate,win.useEnd);
  const [resetDate,resetEnd]=shift(win.resetDate,win.resetEnd);
  const candidate=churchContract.resource_reservation.parse({...data,date:input.date,setupStart:input.setupStart,
    useDate,useStart,useEndDate,useEnd,resetDate,resetEnd});
  const target=churchResourceWindow(candidate,zone);
  if([target.useStart-target.setup,target.useEnd-target.setup,target.reset-target.setup]
    .some((span,index)=>span!==[original.useStart-original.setup,original.useEnd-original.setup,original.reset-original.setup][index]))
    throw invalid('This clock change would alter an approved setup, use or reset duration. Choose a different time.');
  return {original,candidate,target};
}
async function review(tx:Tx,actor:Actor,input:z.infer<typeof draft>) {
  const {tenantId}=actor,source=await record(tx,tenantId,'resource_reservation',input.reservationId);
  if(!source)throw missing();
  if(source.status!=='approved'||source.version!==input.reservationVersion)throw stale();
  const resource=await record(tx,tenantId,'church_resource',String(source.data.resourceId));
  const zone=resource?.data.campusTimeZone;
  if(!resource||resource.status!=='active'||typeof zone!=='string'||typeof resource.data.campusId!=='string')
    throw invalid('Only active campus-clock resources can be moved with this tool.');
  const campus=await record(tx,tenantId,'church_campus',resource.data.campusId);
  if(!campus||campus.status!=='active'||campus.data.timeZone!==zone)throw stale();
  let candidate:Data,oldAt:number,newAt:number;
  try{
    const moved=relocate(churchContract.resource_reservation.parse(source.data),input,zone);
    candidate=moved.candidate;oldAt=moved.original.setup;newAt=moved.target.setup;
    churchContract.resource_reservation.validateState({status:'requested',data:candidate},undefined);
    churchContract.resource_reservation.validateState({status:'approved',data:candidate},{status:'requested',data:candidate});
    churchContract.resource_reservation.validateState({status:'cancelled',data:source.data},source);
  }catch(error){if(error instanceof Refusal)throw error;throw invalid('The proposed setup, use or reset window is not a verified campus time. Check the date, daylight saving and times.');}
  const confirmBefore=new Date(Math.min(oldAt,newAt)).toISOString();
  if(Date.now()>=Math.min(oldAt,newAt))throw invalid('Both the old and new setup must still be in the future.');
  await enforceChurchResourceReservation({tx,tenantId,slug,kind:'resource_reservation',current:source,next:{status:'approved',data:candidate},
    canManage:true,badState:invalid,notFound:missing,managerRequired:missing});
  const facts={reservationId:source.id,reservationVersion:source.version,
    originalApprovedAt:source.updatedAt.toISOString(),campusId:campus.id,campusVersion:campus.version,resourceId:resource.id,
    resourceVersion:resource.version,resource:resource.title,campus:campus.title,zone,reason:input.reason,
    old:windowView(source.data),proposed:windowView(candidate),confirmBefore};
  const digest=createHash('sha256').update(JSON.stringify([tenantId,actor.userId,facts])).digest('hex');
  return {source,candidate,facts,digest};
}
function view(row:{id:string;data:Data}){
  return {id:row.id,originalId:row.data.originalId,originalVersion:row.data.originalVersion,
    replacementId:row.data.replacementId,digest:row.data.digest,recordedAt:row.data.recordedAt,
    review:JSON.parse(String(row.data.review)) as unknown};
}
async function receipt(tx:Tx,tenantId:string,originalId:string) {
  const rows=await tx.select({id:items.id,data:items.data}).from(items).where(and(...churchScope(tenantId,receiptKind),
    eq(items.status,'recorded'),sql`${items.data}->>'originalId' = ${originalId}`)).limit(2);
  if(rows.length>1)throw stale();
  return rows[0];
}
export async function registerChurchResourceRescheduleRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown):Actor {
    const {tenantContext,user}=request as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null};user:{id:string}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,error:unknown){
    if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
    if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact approved booking and proposed setup.'});
    return reply.code(503).send({error:'Booking move not confirmed. Check the recorded receipt before retrying.'});
  }
  app.post(base+'/review',opts,async(request,reply)=>{
    try{
      const actor=manager(request),input=draft.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const {facts,digest}=await review(tx,actor,input);
        return {review:{...facts,digest}};
      });
    }catch(error){return fail(reply,error);}
  });
  app.post(base+'/confirm',opts,async(request,reply)=>{
    try{
      const actor=manager(request),input=execute.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const prior=await receipt(tx,actor.tenantId,input.reservationId);
        if(prior){
          if(prior.data.digest===input.digest&&prior.data.actorId===actor.userId&&prior.data.originalVersion===input.reservationVersion&&
            prior.data.requestDate===input.date&&prior.data.requestSetup===input.setupStart&&prior.data.reason===input.reason)
            return {receipt:view(prior)};
          throw stale();
        }
        const checked=await review(tx,actor,input),at=new Date();
        if(input.digest!==checked.digest||at.toISOString()>=checked.facts.confirmBefore)throw stale();
        const [next]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:'industry_v1:resource_reservation',
          title:checked.source.title,createdByUserId:checked.source.createdByUserId,status:'approved',
          data:checked.candidate,createdAt:at,updatedAt:at}).returning({id:items.id});
        const [released]=await tx.update(items).set({status:'cancelled',updatedAt:at,version:input.reservationVersion+1}).where(and(
          ...churchScope(actor.tenantId,'resource_reservation'),eq(items.id,checked.source.id),eq(items.version,input.reservationVersion),
          eq(items.status,'approved'),
        )).returning({id:items.id});
        if(!released)throw stale();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,
          title:'Same-resource booking move recorded',createdByUserId:actor.userId,status:'recorded',
          data:{originalId:checked.source.id,originalVersion:input.reservationVersion,replacementId:next.id,digest:input.digest,
            recordedAt:at.toISOString(),actorId:actor.userId,requestDate:input.date,requestSetup:input.setupStart,reason:input.reason,
            review:JSON.stringify(checked.facts)},
        }).returning({id:items.id,data:items.data});
        return {receipt:view(saved)};
      });
    }catch(error){return fail(reply,error);}
  });
  app.get(base+'/receipt/:id',opts,async(request,reply)=>{
    try{
      const actor=manager(request),{id}=z.object({id:uuid}).strict().parse(request.params);
      return await db.transaction(async tx=>{
        const saved=await receipt(tx,actor.tenantId,id);
        if(!saved)throw missing();
        return {receipt:view(saved)};
      });
    }catch(error){return fail(reply,error);}
  });
}
