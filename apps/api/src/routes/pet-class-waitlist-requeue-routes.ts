import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {currentPetEligibilityReview,petServiceHoldEvidence} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_class_waitlist_requeue';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),position=z.number().int().positive().safe(),digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({entryId:id,entryVersion:ver,classId:id,classVersion:ver}).strict(),command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const saved=pin.extend({commandId:id,reviewDigest:digest,petId:id,oldPosition:position,newPosition:position,newEntryId:id,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact deferred waitlist entry or manager authorization unavailable.'),changed=(m='Current deferred queue, class or eligibility changed. Review again.')=>new Refusal(409,m);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),stable=(r:Row)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function plan(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const entry=await native(tx,a.tenantId,'class_waitlist',p.entryId),session=await native(tx,a.tenantId,'group_class',p.classId);
 if(entry.version!==p.entryVersion||entry.status!=='deferred'||entry.data.classId!==session.id||entry.data.enrollmentId!==undefined||!position.safeParse(entry.data.queuePosition).success||![2,3].includes(entry.version)||entry.version===2&&entry.data.offerExpiresAt!==undefined||entry.version===3&&(typeof entry.data.offerExpiresAt!=='string'||!Number.isFinite(Date.parse(entry.data.offerExpiresAt)))||session.status!=='open'||session.version!==p.classVersion)throw changed('Choose an untouched ordinary clearance-deferred entry from the exact open class.');
 const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms)||!isDefinitelyUpcomingPetClass(session.data,clock.rows[0].ms))throw changed('The class must be definitely upcoming.');
 const series=typeof session.data.seriesId==='string'?await native(tx,a.tenantId,'class_series',session.data.seriesId):null;if(series&&series.status!=='published')throw changed();
 const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,entry.id),inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(4);
 const initial=audit.filter(r=>r.action===slug+'_industry_created'),updates=audit.filter(r=>r.action===slug+'_industry_updated');
 if(audit.length!==entry.version||initial.length!==1||initial[0].entityType!==entry.itemType||initial[0].metadata?.moduleSlug!==slug||initial[0].metadata?.status!=='queued'||initial[0].createdAt.getTime()!==entry.createdAt.getTime()||audit.some(x=>x.metadata?.source!==undefined)||updates.some(x=>x.entityType!==entry.itemType||x.metadata?.moduleSlug!==slug)||!updates.some(x=>x.metadata?.version===entry.version&&x.metadata?.status==='deferred'&&x.metadata?.from===(entry.version===2?'queued':'offered'))||entry.version===3&&!updates.some(x=>x.metadata?.version===2&&x.metadata?.from==='queued'&&x.metadata?.status==='offered'))throw changed('The original waitlist history is not an ordinary staff clearance deferral.');
 const [linked]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),sql`${items.id}<>${entry.id} and position(${entry.id} in ${items.data}::text)>0`)).limit(1);
 if(linked)throw changed('A previously linked, owner-authorized or requeued entry requires its original workflow.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(entry.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId));if(pet.status!=='active'||house.status!=='active')throw changed();
 const evidenceLimit=500;
 const relevant=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),sql`(${items.data}->>'classId'=${session.id} or ${items.data}->>'petId'=${pet.id})`)).limit(evidenceLimit+1).for('share');
 if(relevant.length>evidenceLimit)throw changed('Current queue and clearance evidence exceeds this bounded desk.');
 const queue=relevant.filter(r=>r.itemType===prefix+'class_waitlist'&&r.data.classId===session.id);
 if(queue.some(r=>!position.safeParse(r.data.queuePosition).success)||new Set(queue.map(r=>r.data.queuePosition)).size!==queue.length||queue.some(r=>r.data.petId===pet.id&&Number(r.data.queuePosition)>Number(entry.data.queuePosition)))throw changed('The original pet already has a later queue entry or queue positions are unverified.');
 const eligibility=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(session.data.date)),intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id),hold=await petServiceHoldEvidence(tx,a.tenantId,pet.id,String(session.data.date),'training');
 const next=petContract.class_waitlist.parse({classId:session.id,petId:pet.id});await guard(tx,a.tenantId,a.userId,{status:'queued',data:next});
 const newPosition=position.parse(next.queuePosition);if(newPosition!==Math.max(0,...queue.map(r=>Number(r.data.queuePosition)))+1)throw changed();
 const view={tenantId:a.tenantId,...p,petId:pet.id,petLabel:pet.title,classDate:String(session.data.date),classLabel:session.title,oldPosition:Number(entry.data.queuePosition),newPosition};
 const reviewDigest=hash(['pet-ordinary-clearance-requeue-v1',a.userId,view,stable(entry),stable(session),stable(pet),stable(house),series?stable(series):null,audit.map(x=>x.id).sort(),relevant.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),eligibility,intake,hold]);
 return {view:{...view,reviewDigest},next};
}
async function receipt(tx:Tx,a:Actor,entryId:string,expected?:Command){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'entryId'=${entryId}`)).limit(2);
 if(!found.length)return null;const row=found[0],p=saved.safeParse(row.data);if(found.length!==1||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!p.success||expected&&Object.keys(expected).filter(k=>k!=='confirmed').some(k=>expected[k as keyof Command]!==p.data[k as keyof typeof p.data]))throw changed();
 const d=p.data,old=await native(tx,a.tenantId,'class_waitlist',d.entryId),current=await native(tx,a.tenantId,'class_waitlist',d.newEntryId);
 if(old.status!=='deferred'||old.version!==d.entryVersion||old.data.classId!==d.classId||old.data.petId!==d.petId||old.data.queuePosition!==d.oldPosition||current.data.classId!==d.classId||current.data.petId!==d.petId||current.data.queuePosition!==d.newPosition||d.newPosition<=d.oldPosition||current.version<1)throw changed();
 return {...d,receiptId:row.id,currentStatus:current.status,currentVersion:current.version};
}
export function registerPetWaitlistRequeue(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function auth(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact deferred entry and class.'}):reply.code(409).send({error:'Current clearance requeue unavailable. Check the exact receipt.'});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await auth(tx,a);return (await plan(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({entryId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await auth(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.entryId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await auth(tx,a);const old=await receipt(tx,a,p.entryId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const reuse=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptKind),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(1);if(reuse.length)throw changed();
  const exact=pin.parse({entryId:p.entryId,entryVersion:p.entryVersion,classId:p.classId,classVersion:p.classVersion}),review=await plan(tx,a,exact,guard);if(review.view.reviewDigest!==p.reviewDigest)throw changed();
  const [fresh]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'class_waitlist',title:'Waitlist entry after verified clearance',status:'queued',createdByUserId:a.userId,data:review.next}).returning();
  if(!fresh||fresh.data.queuePosition!==review.view.newPosition)throw changed();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:fresh.itemType,entityId:fresh.id,metadata:{moduleSlug:slug,status:'queued',source:'reviewed_clearance_requeue'}});
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,title:'Private ordinary waitlist clearance requeue',status:'recorded',createdByUserId:a.userId,data:saved.parse({...exact,commandId:p.commandId,reviewDigest:p.reviewDigest,petId:review.view.petId,oldPosition:review.view.oldPosition,newPosition:review.view.newPosition,newEntryId:fresh.id,recordedAt:new Date().toISOString()})});
  return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.entryId,p)};
 });}catch(e){return fail(reply,e);}});
}
