import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {readPetClassReadiness} from '../lib/industry/pet-class-readiness.js';
import {currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_class_readiness_release';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const reasons=z.array(z.enum(['eligibility_not_clear','prior_attendance_missing'])).min(1).max(2).refine(a=>new Set(a).size===a.length);
const pin=z.object({classId:id,classVersion:version,reservationId:id,reservationVersion:version}).strict();
const command=pin.extend({reviewDigest:digest,confirmed:z.literal(true)}).strict();
const receiptSchema=pin.extend({reviewDigest:digest,petId:id,petLabel:z.string().min(1).max(160),classLabel:z.string(),classDate:z.string(),
 reasonsJson:z.string().max(100),recordedAt:z.string().datetime(),receiptDigest:digest}).strict();
type Pin=z.infer<typeof pin>;type Item=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stable=(r:Item)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact ordinary class reservation or manager authorization unavailable.');
const changed=(m='The exact class, reservation or current readiness evidence changed. Recheck before releasing.')=>new Refusal(409,m);
async function read(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const session=await read(tx,a.tenantId,'group_class',p.classId),seat=await read(tx,a.tenantId,'class_enrollment',p.reservationId);
 const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 if(!Number.isFinite(clock.rows[0]?.ms)||!isDefinitelyUpcomingPetClass(session.data,clock.rows[0].ms)||session.status!=='open'||session.version!==p.classVersion||
   seat.status!=='reserved'||seat.version!==1||seat.version!==p.reservationVersion||seat.data.classId!==session.id)
  throw changed('Only an unused ordinary reservation in a definitely upcoming class can be released here.');
 const events=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,seat.id),
  inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(3);
 if(events.length!==1||events[0].action!==slug+'_industry_created'||events[0].entityType!==seat.itemType||events[0].metadata?.moduleSlug!==slug||
   events[0].metadata?.status!=='reserved'||events[0].metadata?.source!==undefined||events[0].createdAt.getTime()!==seat.createdAt.getTime())
  throw changed('This reservation has a separate or unverified origin. Use the original manager workflow.');
 const pet=await read(tx,a.tenantId,'pet_profile',String(seat.data.petId)),house=await read(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||house.status!=='active')throw changed('Exact active pet and household are required.');
 const checked=await readPetClassReadiness(tx,a.tenantId,session.id,session.version);
 const entry=checked.state==='checked'?checked.entries.find(r=>r.reservationId===seat.id&&r.reservationVersion===seat.version):null;
 const proof=reasons.safeParse(entry?.reasons);
 if(entry?.verdict!=='blocked'||!proof.success)throw changed('No fully verified current readiness block; do not release through this workflow.');
 const eligibility=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(session.data.date)),intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id);
 const prior=typeof session.data.prerequisiteId==='string'?await read(tx,a.tenantId,'group_class',session.data.prerequisiteId):null;
 const witnesses=prior?await tx.select().from(items).where(and(scope(a.tenantId,'class_enrollment'),sql`${items.data}->>'classId'=${prior.id} and ${items.data}->>'petId'=${pet.id}`)).limit(21).for('share'):[];
 if(witnesses.length>20)throw changed('Prerequisite history exceeds the bounded review.');
 const data=petContract.class_enrollment.parse(seat.data);
 await guard(tx,a.tenantId,a.userId,{status:'cancelled',data},seat);
 const view={tenantId:a.tenantId,...p,petId:pet.id,petLabel:entry.pet,classLabel:String(session.data.classLabel),classDate:String(session.data.date),reasons:proof.data};
 const reviewDigest=hash(['class-readiness-release-v1',a.userId,view,stable(session),stable(seat),stable(pet),stable(house),eligibility,intake,
   prior?stable(prior):null,witnesses.sort((x,y)=>x.id.localeCompare(y.id)).map(stable)]);
 return {view:{...view,reviewDigest},seat,data};
}
async function receipt(tx:Tx,a:Actor,reservationId:string,expected?:Pin&{reviewDigest:string}){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,'private_class_readiness_release'),sql`${items.data}->>'reservationId'=${reservationId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptSchema.safeParse(r.data);
 if(rows.length!==1||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||!d.success)throw changed('Exact actor-bound readiness release receipt unavailable.');
 const {receiptDigest,...v}=d.data;
 if(hash(v)!==receiptDigest||v.reservationId!==reservationId||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==v[k as keyof typeof v]))throw changed();
 const seat=await read(tx,a.tenantId,'class_enrollment',reservationId);
 if(seat.status!=='cancelled'||seat.version!==v.reservationVersion+1||seat.data.classId!==v.classId||seat.data.petId!==v.petId)throw changed();
 const {reasonsJson,...fields}=v;let parsed:unknown;try{parsed=JSON.parse(reasonsJson);}catch{throw changed();}
 return {...fields,reasons:reasons.parse(parsed),receiptId:r.id,releasedVersion:seat.version};
}
export function registerPetClassReadinessRelease(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check the exact reservation and confirmation.'}):reply.code(503).send({error:'Readiness release unavailable. Reopen the exact receipt before another write.'});}
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({reservationId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.reservationId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/commit',options,async(req,reply)=>{try{const a=actor(req),{confirmed:_confirmed,...expected}=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const old=await receipt(tx,a,expected.reservationId,expected);if(old)return {tenantId:a.tenantId,receipt:old};
  const {reviewDigest,...p}=expected,exact=await review(tx,a,p,guard);if(exact.view.reviewDigest!==reviewDigest)throw changed();
  await guard(tx,a.tenantId,a.userId,{status:'cancelled',data:exact.data},exact.seat);
  const [released]=await tx.update(items).set({status:'cancelled',version:exact.seat.version+1,updatedAt:new Date()})
   .where(and(scope(a.tenantId,'class_enrollment'),eq(items.id,exact.seat.id),eq(items.status,'reserved'),eq(items.version,exact.seat.version))).returning();
  if(!released)throw changed();
  const {view}=exact;const canonical=receiptSchema.omit({receiptDigest:true}).parse({...expected,petId:view.petId,petLabel:view.petLabel,classLabel:view.classLabel,classDate:view.classDate,reasonsJson:JSON.stringify(view.reasons),recordedAt:new Date().toISOString()});
  const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private readiness release receipt',createdByUserId:a.userId,data:{...canonical,receiptDigest:hash(canonical)}}).returning();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:released.itemType,entityId:released.id,
   metadata:{moduleSlug:slug,from:'reserved',status:'cancelled',version:released.version,source:'readiness_release',receiptId:r.id}});
  const saved=await receipt(tx,a,p.reservationId,expected);if(!saved)throw changed();return {tenantId:a.tenantId,receipt:saved};
 });}catch(e){return fail(reply,e);}});
}
