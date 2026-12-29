import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {normalizePetClassZone,resolvePetOccurrence} from '../lib/industry/pet-class-calendar.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',receiptKind='industry_v1:private_household_cancellation',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646);
const pin=z.object({visitId:id,version:ver}).strict(),base=z.object({householdId:id,householdVersion:ver,timeZone:z.string().min(1).max(100),visits:z.array(pin).min(2).max(8)}).strict();
const command=base.extend({commandId:id,confirmed:z.literal(true)}).strict();
const entry=pin.extend({petId:id,date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),startTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),cancelledVersion:ver}).strict();
const fact=base.omit({visits:true}).extend({commandId:id,entriesJson:z.string().max(5000),recordedAt:z.string().datetime()}).strict();
type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Actor={tenantId:string;userId:string};type Command=z.infer<typeof command>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact household appointments or manager authorization unavailable.'),changed=(s='The selected household or appointments changed. No cohort cancellation was confirmed.')=>new Refusal(409,s);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const r=rows[0],d=fact.safeParse(r.data);if(rows.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!d.success)throw changed();const v=d.data,entries=z.array(entry).min(2).max(8).parse(JSON.parse(v.entriesJson));
 if(new Set(entries.map(x=>x.visitId)).size!==entries.length||expected&&(expected.householdId!==v.householdId||expected.householdVersion!==v.householdVersion||expected.timeZone!==v.timeZone||expected.visits.length!==entries.length||expected.visits.some((x,i)=>x.visitId!==entries[i].visitId||x.version!==entries[i].version)))throw changed();
 for(const x of entries){const row=await native(tx,a.tenantId,'service_booking',x.visitId);if(row.status!=='cancelled'||row.version!==x.cancelledVersion||x.cancelledVersion!==x.version+1||row.data.petId!==x.petId||row.data.date!==x.date||row.data.startTime!==x.startTime||(row.data.packageId??null)!==null)throw changed();}
 return {id:r.id,commandId,householdId:v.householdId,householdVersion:v.householdVersion,timeZone:v.timeZone,entries,recordedAt:v.recordedAt};
}
export function registerPetHouseholdCancellation(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,validateCancellation:(tx:Tx,t:string,a:string,current:Row)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Confirm exact current household, appointments and calendar.'}):reply.code(409).send({error:'Cohort cancellation unavailable. Check the exact receipt before another write.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await authorize(tx,a);const replay=await receipt(tx,a,p.commandId,p);if(replay)return {tenantId:a.tenantId,receipt:replay};
  if(new Set(p.visits.map(x=>x.visitId)).size!==p.visits.length||normalizePetClassZone(p.timeZone)!==p.timeZone)throw changed();
  const house=await native(tx,a.tenantId,'household',p.householdId);if(house.status!=='active'||house.version!==p.householdVersion)throw changed();
  const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms))throw changed();
  const prepared:{row:Row;entry:z.infer<typeof entry>;utc:number}[]=[];
  for(const x of p.visits){const row=await native(tx,a.tenantId,'service_booking',x.visitId);
   if(row.version!==x.version||row.status!=='booked'||(row.data.packageId??null)!==null||row.data.visitSeriesId!==undefined||row.data.seriesOriginalDate!==undefined||row.data.applyRequestReviewId!==undefined||!id.safeParse(row.data.petId).success||!['training','walking','in_home'].includes(String(row.data.serviceType)))throw changed('Choose ordinary uncredited booked appointments. Series, package and linked request visits need their own workflow.');
   const pet=await native(tx,a.tenantId,'pet_profile',String(row.data.petId));if(pet.status!=='active'||pet.data.householdId!==house.id)throw changed();
   const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.id}<>${row.id} and (${items.data}->>'visitId'=${row.id} or ${items.data}->>'targetVisitId'=${row.id} or ${items.data}->>'bookingId'=${row.id} or ${items.data}->>'sourceVisitId'=${row.id} or ${items.data}->>'replacementVisitId'=${row.id})`)).limit(1);if(linked)throw changed('A linked appointment requires its original individual workflow.');
   const e=entry.parse({...x,petId:pet.id,date:row.data.date,startTime:row.data.startTime,cancelledVersion:row.version+1});
   let utc:number;try{utc=Date.parse(resolvePetOccurrence(e.date,e.startTime,p.timeZone,Number(row.data.duration)).startsAtUtc);}catch{throw changed('Exact future appointment time could not be verified.');}if(!Number.isFinite(utc)||utc<=clock.rows[0].ms)throw changed('Only future appointments may be cancelled as a household cohort.');
   await validateCancellation(tx,a.tenantId,a.userId,row);prepared.push({row,entry:e,utc});
  }
  const current=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(current.rows[0]?.ms)||prepared.some(x=>x.utc<=current.rows[0].ms))throw changed();
  for(const x of prepared){const [updated]=await tx.update(items).set({status:'cancelled',version:x.entry.cancelledVersion,updatedAt:new Date()}).where(and(scope(a.tenantId,'service_booking'),eq(items.id,x.row.id),eq(items.version,x.row.version),eq(items.status,'booked'))).returning();if(!updated)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:x.row.itemType,entityId:x.row.id,metadata:{moduleSlug:slug,from:'booked',status:'cancelled',version:updated.version,source:'household_cancellation'}});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,title:'Private household appointment cancellation',status:'recorded',createdByUserId:a.userId,data:fact.parse({householdId:p.householdId,householdVersion:p.householdVersion,timeZone:p.timeZone,commandId:p.commandId,entriesJson:JSON.stringify(prepared.map(x=>x.entry)),recordedAt:new Date().toISOString()})});
  return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
