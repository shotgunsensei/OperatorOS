import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {appointmentProof,validPetDeskDate} from '../lib/industry/pet-eligibility-desk.js';
import {petEligibleOnDate,currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptType='private_readiness_visit_release';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),day=z.string().refine(validPetDeskDate);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const period=z.object({from:day,through:day}).strict(),pin=z.object({visitId:id,visitVersion:ver,proof:digest,reviewDigest:digest}).strict();
const reason=z.enum(['hold_unresolved','documents_expired']);
const command=period.extend({commandId:id,selected:z.array(pin).min(1).max(12),confirmed:z.literal(true)}).strict();
const fact=pin.extend({date:day,time,reason,dataDigest:digest,cancelledVersion:ver}).strict();
const receiptSchema=period.extend({commandId:id,entriesJson:z.string().max(10000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Actor={tenantId:string;userId:string};type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,visit:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stable=(r:Row)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact ordinary blocked visit or current manager authorization unavailable.');
const changed=(s='Exact booked visit or current safety evidence changed. Reopen the safety release review.')=>new Refusal(409,s);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
function range(p:z.infer<typeof period>){if(p.from>p.through||(Date.parse(p.through)-Date.parse(p.from))/86400000>29)throw new Refusal(400,'Select 1-30 service dates.');}
async function clock(tx:Tx){const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(r.rows[0]?.ms))throw changed();return r.rows[0].ms;}
async function evidence(tx:Tx,a:Actor,r:Row,now:number){
 // Deliberately limit this safety action to untouched, standalone, uncredited native bookings with no linked workflow.
 if(r.status!=='booked'||r.version!==1||(r.data.packageId??null)!==null||r.data.visitSeriesId!==undefined||r.data.seriesOriginalDate!==undefined||
  r.data.applyRequestReviewId!==undefined||r.data.applyRequestReviewVersion!==undefined||!day.safeParse(r.data.date).success||!time.safeParse(r.data.startTime).success||
  !id.safeParse(r.data.petId).success||!isDefinitelyUpcomingPetClass(r.data,now))throw changed('Use the original workflow for near-term, changed, recurring or package-linked visits.');
 const events=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,r.id),inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(2);
 if(events.length!==1||events[0].action!==slug+'_industry_created'||events[0].entityType!==r.itemType||events[0].metadata?.moduleSlug!==slug||
  events[0].metadata?.status!=='booked'||events[0].metadata?.source!==undefined||events[0].createdAt.getTime()!==r.createdAt.getTime())throw changed('This booking has a separate or unverified creation history.');
 const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.id}<>${r.id} and ${items.itemType}<>${prefix+'eligibility_desk_receipt'} and
  (${items.data}->>'visitId'=${r.id} or ${items.data}->>'targetVisitId'=${r.id} or ${items.data}->>'bookingId'=${r.id} or ${items.data}->>'replacementVisitId'=${r.id} or ${items.data}->>'sourceVisitId'=${r.id})`)).limit(1);
 if(linked)throw changed('This booking has a linked workflow; review and resolve that workflow separately.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(r.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||house.status!=='active')throw changed('Current active pet and household are required.');
 const e=await appointmentProof(tx,a.tenantId,r),review=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(r.data.date));
 if(!e||!review||!['on_hold','expired_on_visit'].includes(e.code)||await petEligibleOnDate(tx,a.tenantId,pet.id,String(r.data.date),r.data.serviceType)||
  !day.safeParse(review.data.effectiveFrom).success||String(review.data.effectiveFrom)>String(r.data.date)||
  (e.code==='on_hold'?(review.data.decision!=='hold'||review.data.validThrough!==null):
    (review.data.decision!=='cleared'||!day.safeParse(review.data.validThrough).success||String(review.data.validThrough)>=String(r.data.date))))throw changed('No verified explicit unresolved hold or expired clearance for this date.');
 const why=e.code==='on_hold'?'hold_unresolved':'documents_expired';
 const dataDigest=hash(Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b)));
 const reviewDigest=hash(['pet-readiness-visit-release-v1',a.tenantId,a.userId,stable(r),stable(pet),stable(house),e.proof,e.reviewed,review,events[0].id,why]);
 return {visitId:r.id,visitVersion:r.version,pet:pet.title,date:e.date,time:e.localTime,reason:why,proof:e.proof,reviewDigest,dataDigest};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptType),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptSchema.safeParse(r.data);
 if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 const entries=z.array(fact).min(1).max(12).parse(JSON.parse(d.data.entriesJson));
 if(new Set(entries.map(x=>x.visitId)).size!==entries.length||entries.some(x=>x.cancelledVersion!==x.visitVersion+1||x.date<d.data.from||x.date>d.data.through)||
  expected&&(expected.from!==d.data.from||expected.through!==d.data.through||expected.selected.length!==entries.length||expected.selected.some((x,i)=>Object.keys(x).some(k=>x[k as keyof typeof x]!==entries[i][k as keyof typeof x]))))throw changed();
 for(const e of entries){const v=await native(tx,a.tenantId,'service_booking',e.visitId);if(v.status!=='cancelled'||v.version!==e.cancelledVersion||
  hash(Object.entries(v.data).sort(([a],[b])=>a.localeCompare(b)))!==e.dataDigest)throw changed();}
 return {receiptId:r.id,commandId,from:d.data.from,through:d.data.through,recordedAt:d.data.recordedAt,entries};
}
export function registerPetReadinessVisitRelease(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:12000,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return clock(tx);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact safety-blocked native visits and confirm.'}):reply.code(503).send({error:'Safety release review unavailable. Reopen exact receipt before retrying.'});}
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=period.parse(req.query);range(p);
  return await db.transaction(async tx=>{const now=await authorize(tx,a),matches=await tx.select().from(items).where(and(scope(a.tenantId,'service_booking'),eq(items.status,'booked'),
   sql`${items.data}->>'date' between ${p.from} and ${p.through}`)).orderBy(sql`${items.data}->>'date'`,sql`${items.data}->>'startTime'`,items.id).limit(81).for('share');
   if(matches.length>80)throw new Refusal(409,'More than 80 booked visits in this period; select fewer dates.');
   const entries=[];let otherReview=0;
   for(const r of matches){const e=await appointmentProof(tx,a.tenantId,r);if(!e||!['on_hold','expired_on_visit'].includes(e.code))continue;
    try{const {dataDigest:_private,...v}=await evidence(tx,a,r,now);void _private;entries.push(v);}
    catch(e){if(e instanceof Refusal||e instanceof z.ZodError)otherReview++;else throw e;}}
   return {tenantId:a.tenantId,...p,entries,otherReview,checked:matches.length};
  });
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);
  return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});
 }catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);range(p);if(new Set(p.selected.map(x=>x.visitId)).size!==p.selected.length)throw changed();
  return await db.transaction(async tx=>{const now=await authorize(tx,a),existing=await receipt(tx,a,p.commandId,p);if(existing)return {tenantId:a.tenantId,receipt:existing};
   const checked=[];
   for(const x of p.selected){const v=await native(tx,a.tenantId,'service_booking',x.visitId),e=await evidence(tx,a,v,now);
    if(v.version!==x.visitVersion||e.proof!==x.proof||e.reviewDigest!==x.reviewDigest||e.date<p.from||e.date>p.through)throw changed();
    await guard(tx,a.tenantId,a.userId,v);checked.push({v,e,pin:x});}
   const entries=[];
   for(const x of checked){const [updated]=await tx.update(items).set({status:'cancelled',version:x.v.version+1,updatedAt:new Date()})
     .where(and(scope(a.tenantId,'service_booking'),eq(items.id,x.v.id),eq(items.status,'booked'),eq(items.version,x.v.version))).returning();
    if(!updated)throw changed();entries.push(fact.parse({...x.pin,date:x.e.date,time:x.e.time,reason:x.e.reason,dataDigest:x.e.dataDigest,cancelledVersion:updated.version}));
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:x.v.itemType,entityId:x.v.id,metadata:{moduleSlug:slug,from:'booked',status:'cancelled',version:updated.version,source:'readiness_visit_release',reason:x.e.reason}});
   }
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+receiptType,status:'recorded',title:'Private exact safety visit release',createdByUserId:a.userId,
    data:receiptSchema.parse({commandId:p.commandId,from:p.from,through:p.through,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
  });
 }catch(e){return fail(reply,e);}});
}
