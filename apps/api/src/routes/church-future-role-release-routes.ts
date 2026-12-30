import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,eq,inArray,asc,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';
import {enforceChurchScheduling} from '../lib/industry/church-scheduling-integrity.js';
import {churchVolunteerWindow} from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/future-role-release',kind='church_future_role_release_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2147483646);
const reviewInput=z.object({volunteerId:uuid,volunteerVersion:version}).strict();
const command=reviewInput.extend({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,
 selected:z.array(uuid).min(1).max(12).refine(v=>new Set(v).size===v.length),
 reason:z.enum(['adult-unavailable','assignment-ended','staffing-change']),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No exact future staffing review is available.');
const stale=()=>new Refusal(409,'The volunteer, service, role or pending handoff changed. Refresh the review.');
const find=async(tx:Tx,t:string,k:string,id:string)=>(await tx.select().from(items).where(and(...churchScope(t,k),eq(items.id,id))).limit(1))[0];
async function review(tx:Tx,a:Actor,input:z.infer<typeof reviewInput>){
 const volunteer=await find(tx,a.tenantId,'volunteer',input.volunteerId);
 if(!volunteer||!['active','inactive'].includes(volunteer.status))throw missing();
 if(volunteer.version!==input.volunteerVersion)throw stale();
 const slots=await tx.select().from(items).where(and(...churchScope(a.tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
  sql`${items.data}->>'volunteerId'=${volunteer.id}`)).orderBy(asc(items.id)).limit(201);
 if(slots.length>200)throw new Refusal(409,'More than 200 existing assignments require coordinator review.');
 const entries=[];
 for(const slot of slots){
  const service=await find(tx,a.tenantId,'service',String(slot.data.serviceId));
  if(!service||service.status!=='planned')continue;
  const campus=typeof service.data.recurringCampusId==='string'?await find(tx,a.tenantId,'church_campus',service.data.recurringCampusId):null;
  const window=campus?.status==='active'&&typeof campus.data.timeZone==='string'?churchVolunteerWindow(service.data,campus.data.timeZone):null;
  if(window?.knownZone&&window.instant<=Date.now())continue;
  let reason:string|null=null;
  if(!campus||!window?.knownZone||!window.duration||!service.data.recurringSeriesId||!service.data.recurringVersionId)
   reason='Materialized service and verified future campus clock required.';
  const [arrival]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'volunteer_attendance'),
   eq(items.status,'checked_in'),sql`${items.data}->>'coverageId'=${slot.id}`,sql`${items.data}->>'coverageVersion'=${String(slot.version)}`)).limit(1);
  const [offer]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'volunteer_substitution_offer'),
   inArray(items.status,['offered','available']),sql`${items.data}->>'coverageId'=${slot.id}`,sql`${items.data}->>'coverageVersion'=${String(slot.version)}`)).limit(1);
  const [request]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'volunteer_substitution_request'),
   eq(items.status,'requested'),sql`${items.data}->>'coverageId'=${slot.id}`,sql`${items.data}->>'coverageVersion'=${String(slot.version)}`)).limit(1);
  if(arrival)reason='A recorded arrival requires individual coordinator review.';
  if(offer||request)reason='Resolve the active substitution request or offer first.';
  const facts={coverageId:slot.id,coverageVersion:slot.version,status:slot.status,title:slot.title,serviceId:service.id,serviceVersion:service.version,
    service:service.title,date:String(service.data.date),time:String(service.data.time),campus:campus?.title??null,campusVersion:campus?.version??null,
    eligible:!reason,reason};
  entries.push({slot,service,facts});
 }
 const facts={volunteerId:volunteer.id,volunteerVersion:volunteer.version,name:volunteer.title,entries:entries.map(e=>e.facts)};
 return {facts,digest:sha([a.tenantId,a.userId,facts]),entries};
}
export function registerChurchFutureRoleReleaseRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const opts={onRequest:async(_r:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
  preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 function actor(request:unknown):Actor{
  const r=request as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean};user:{id:string};authTokenFingerprint?:string};
  if(!hasManagerAccess(request)||r.tenantContext.viaPlatformRole||!r.authTokenFingerprint||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
  return {tenantId:r.tenantContext.tenantId,userId:r.user.id};
 }
 async function tx<T>(a:Actor,fn:(t:Tx)=>Promise<T>){return db.transaction(async t=>{
  await t.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+a.tenantId+':'+slug},0))`);
  const member=await t.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
   eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),
   eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
  if(member.length!==1)throw missing();return fn(t);
 });}
 function fail(reply:FastifyReply,e:unknown){if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact roster release fields.'});throw e;}
 app.post(base+'/review',opts,async(r,reply)=>{try{const a=actor(r),input=reviewInput.parse(r.body);return await tx(a,async t=>{const v=await review(t,a,input);return {...v.facts,digest:v.digest};});}catch(e){return fail(reply,e);}});
 app.post(base+'/confirm',opts,async(r,reply)=>{try{const a=actor(r),input=command.parse(r.body),fingerprint=sha({...input,selected:[...input.selected].sort()});
  return await tx(a,async t=>{
   const [prior]=await t.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.createdByUserId,a.userId),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(1);
   if(prior){if(prior.data.fingerprint!==fingerprint)throw stale();return {receiptId:prior.id,requestId:input.requestId,digest:input.digest,entries:JSON.parse(String(prior.data.entries))};}
   const v=await review(t,a,{volunteerId:input.volunteerId,volunteerVersion:input.volunteerVersion});
   if(v.digest!==input.digest)throw stale();
   const selected=v.entries.filter(e=>input.selected.includes(e.slot.id));
   if(selected.length!==input.selected.length||selected.some(e=>!e.facts.eligible))throw stale();
   const entries=[];
   for(const {slot,service,facts} of selected){
    const next={status:'open',data:churchContract.coverage.parse({...slot.data,volunteerId:'',assignment:''})};
    churchContract.coverage.validateState(next,slot);
    await enforceChurchScheduling({tx:t,tenantId:a.tenantId,slug,kind:'coverage',current:slot,next,badState:stale,notFound:stale});
    const [saved]=await t.update(items).set({status:'open',data:next.data,version:slot.version+1,updatedAt:new Date()}).where(and(
     ...churchScope(a.tenantId,'coverage'),eq(items.id,slot.id),eq(items.version,slot.version))).returning({version:items.version});
    if(!saved)throw stale();
    const [receipt]=await t.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',
     title:slot.title,status:'recorded',data:{coverageId:slot.id,serviceId:service.id,fromStatus:slot.status,toStatus:'open',
       previous:String(slot.data.assignment??''),replacement:'',previousVolunteerId:input.volunteerId,replacementVolunteerId:null,version:saved.version,
       source:'reviewed-future-role-release',reason:input.reason}}).returning({id:items.id});
    entries.push({coverageId:slot.id,coverageVersion:slot.version,resultVersion:saved.version,serviceId:service.id,receiptId:receipt.id,title:facts.title});
   }
   const [saved]=await t.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+kind,
    title:'Reviewed future service role releases',status:'recorded',data:{requestId:input.requestId,fingerprint,digest:input.digest,
     volunteerId:input.volunteerId,reason:input.reason,entries:JSON.stringify(entries)}}).returning({id:items.id});
   return {receiptId:saved.id,requestId:input.requestId,digest:input.digest,entries};
  });}catch(e){return fail(reply,e);}});
}
