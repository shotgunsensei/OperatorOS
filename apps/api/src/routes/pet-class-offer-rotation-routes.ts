import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',kind='private_class_offer_rotation';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),position=z.number().int().positive().safe();
const instant=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pin=z.object({classId:id,classVersion:ver}).strict(),command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const expiredPin=z.object({entryId:id,version:ver,position,deadline:instant}).strict(),offerPin=z.object({entryId:id,version:ver,position}).strict();
const receiptData=pin.extend({commandId:id,reviewDigest:digest,expiredJson:z.string().max(5000),offeredJson:z.string().max(1000),recordedAt:instant}).strict();
type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),stable=(r:Row)=>[r.id,r.status,r.version,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact class offer or current manager authorization unavailable.');
const changed=(s='Waitlist, eligibility or class capacity changed. Review the next offer again.')=>new Refusal(409,s);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function stamp(tx:Tx){const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(r.rows[0]?.ms))throw changed();return r.rows[0].ms;}
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const session=await native(tx,a.tenantId,'group_class',p.classId),now=await stamp(tx);
 if(session.version!==p.classVersion||session.status!=='open'||!isDefinitelyUpcomingPetClass(session.data,now+15*60*1000))throw changed('Choose a definitely upcoming open class with a full offer window.');
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  sql`${items.itemType} in ('industry_v1:class_waitlist','industry_v1:class_enrollment') and ${items.data}->>'classId'=${session.id}`)).limit(501).for('share');
 if(rows.length>500)throw changed('Class queue exceeds this bounded desk.');
 const queue=rows.filter(r=>r.itemType===prefix+'class_waitlist');
 if(queue.some(r=>!position.safeParse(r.data.queuePosition).success||r.status==='offered'&&!instant.safeParse(r.data.offerExpiresAt).success)||new Set(queue.map(r=>r.data.queuePosition)).size!==queue.length)throw changed('Exact queue positions or offer deadlines are unverified.');
 const expired=queue.filter(r=>r.status==='offered'&&Date.parse(String(r.data.offerExpiresAt))<=now).sort((a,b)=>Number(a.data.queuePosition)-Number(b.data.queuePosition));
 if(!expired.length||expired.length>12||queue.some(r=>r.status==='offered'&&Date.parse(String(r.data.offerExpiresAt))>now))throw changed('This class must have one or more elapsed offers and no current live offer.');
 const first=queue.filter(r=>r.status==='queued').sort((a,b)=>Number(a.data.queuePosition)-Number(b.data.queuePosition))[0];
 if(!first)throw changed('No next queued pet. Record individual expiry instead.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(first.data.petId)),home=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||home.status!=='active'||first.data.enrollmentId!==undefined)throw changed('Next queued pet or household is not active.');
 const preliminary=petContract.class_waitlist.parse(first.data);
 await guard(tx,a.tenantId,a.userId,{status:'offered',data:preliminary},first); // Native FIFO, eligibility, conflict and capacity, no writes.
 const expiredViews=[];
 for(const r of expired){const pet=await native(tx,a.tenantId,'pet_profile',String(r.data.petId));const data=petContract.class_waitlist.parse(r.data);await guard(tx,a.tenantId,a.userId,{status:'expired',data},r);
  if(hash(Object.entries(data).sort())!==hash(Object.entries(r.data).sort()))throw changed();expiredViews.push({...expiredPin.parse({entryId:r.id,version:r.version,position:r.data.queuePosition,deadline:r.data.offerExpiresAt}),petLabel:pet.title});}
 const eligibility=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(session.data.date)),intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id);
 const matching=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  sql`(${items.data}->>'petId'=${pet.id} or ${items.id}::text=${String(session.data.prerequisiteId??'')} or ${items.id}::text=${String(session.data.seriesId??'')})`)).limit(501).for('share');
 if(matching.length>500)throw changed('Next pet evidence exceeds this bounded desk.');
 const view={tenantId:a.tenantId,...p,classLabel:session.title,classDate:String(session.data.date),expired:expiredViews,next:{...offerPin.parse({entryId:first.id,version:first.version,position:first.data.queuePosition}),petLabel:pet.title},offerMinutes:15};
 return {view:{...view,reviewDigest:hash(['pet-expired-offer-rotation-v1',a.userId,view,stable(session),stable(pet),stable(home),rows.sort((a,b)=>a.id.localeCompare(b.id)).map(stable),matching.sort((a,b)=>a.id.localeCompare(b.id)).map(stable),eligibility,intake])},expired,first};
}
async function recover(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptData.safeParse(r.data);
 if(rows.length!==1||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||!d.success||expected&&(d.data.classId!==expected.classId||d.data.classVersion!==expected.classVersion||d.data.reviewDigest!==expected.reviewDigest))throw changed();
 const expired=z.array(expiredPin).min(1).max(12).parse(JSON.parse(d.data.expiredJson)),offered=offerPin.extend({deadline:instant}).parse(JSON.parse(d.data.offeredJson));
 if(new Set(expired.map(x=>x.entryId)).size!==expired.length||expired.some(x=>x.entryId===offered.entryId||x.deadline>d.data.recordedAt))throw changed();
 for(const x of expired){const row=await native(tx,a.tenantId,'class_waitlist',x.entryId);if(row.status!=='expired'||row.version!==x.version+1||row.data.classId!==d.data.classId||row.data.offerExpiresAt!==x.deadline||row.data.queuePosition!==x.position)throw changed();}
 const next=await native(tx,a.tenantId,'class_waitlist',offered.entryId);
 if(next.version<offered.version+1||next.data.classId!==d.data.classId||next.data.queuePosition!==offered.position||next.version===offered.version+1&&(next.status!=='offered'||next.data.offerExpiresAt!==offered.deadline))throw changed();
 return {receiptId:r.id,commandId,classId:d.data.classId,classVersion:d.data.classVersion,reviewDigest:d.data.reviewDigest,recordedAt:d.data.recordedAt,expired,offered:{...offered,currentStatus:next.status,currentVersion:next.version}};
}
export function registerPetOfferRotation(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:2500,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact open class and confirmation.'}):reply.code(503).send({error:'Offer rotation unavailable. Recover original receipt first.'});}
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await recover(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);
  const old=await recover(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};const exact=await review(tx,a,{classId:p.classId,classVersion:p.classVersion},guard);if(exact.view.reviewDigest!==p.reviewDigest)throw changed();
  async function move(row:Row,status:'expired'|'offered'){
   const data=petContract.class_waitlist.parse(row.data);await guard(tx,a.tenantId,a.userId,{status,data},row);
   const [saved]=await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'class_waitlist'),eq(items.id,row.id),eq(items.status,row.status),eq(items.version,row.version))).returning();
   if(!saved)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,from:row.status,status,version:saved.version,source:'offer_rotation'}});return saved;
  }
  for(const row of exact.expired)await move(row,'expired');
  const offered=await move(exact.first,'offered'),deadline=instant.parse(offered.data.offerExpiresAt);
  const record=receiptData.parse({classId:p.classId,classVersion:p.classVersion,commandId:p.commandId,reviewDigest:p.reviewDigest,expiredJson:JSON.stringify(exact.view.expired.map(x=>expiredPin.parse({entryId:x.entryId,version:x.version,position:x.position,deadline:x.deadline}))),
   offeredJson:JSON.stringify({entryId:offered.id,version:exact.first.version,position:offered.data.queuePosition,deadline}),recordedAt:new Date(await stamp(tx)).toISOString()});
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,status:'recorded',title:'Private class offer rotation receipt',createdByUserId:a.userId,data:record});
  return {tenantId:a.tenantId,receipt:await recover(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
