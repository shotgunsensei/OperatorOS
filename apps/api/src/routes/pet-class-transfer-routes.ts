import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',kind=prefix+'private_class_transfer_receipt';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({seatId:id,seatVersion:version,sourceClassId:id,sourceClassVersion:version,targetClassId:id,targetClassVersion:version}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const savedSchema=pin.extend({commandId:id,reviewDigest:digest,petId:id,replacementId:id,recordedAt:z.string().datetime(),sourceDate:z.string(),targetDate:z.string(),sourceLabel:z.string(),targetLabel:z.string(),sourceCancelledVersion:version,replacementVersion:z.literal(1),receiptDigest:digest}).strict();
type Pin=z.infer<typeof pin>;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string};
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(tenant:string,type:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
const changed=(message='Current source reservation, destination class, eligibility or queue changed; review again.')=>new Refusal(409,message);
const missing=()=>new Refusal(404,'Exact class transfer or authorization unavailable.');
const stable=(r:Item)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const read=async(tx:Tx,t:string,type:string,rowId:string)=>{const [r]=await tx.select().from(items).where(and(scope(t,prefix+type),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;};
const sameCourse=(x:Item,y:Item)=>x.data.seriesId||y.data.seriesId?Boolean(x.data.seriesId&&x.data.seriesId===y.data.seriesId):
 typeof x.data.classLabel==='string'&&typeof y.data.classLabel==='string'&&x.data.classLabel.trim().toLowerCase()===y.data.classLabel.trim().toLowerCase();
const clock=async(tx:Tx)=>{const result=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);const ms=result.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();return ms;};
type Validate=(tx:Tx,tenant:string,actor:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
async function review(tx:Tx,a:Actor,p:Pin,validate:Validate){
 const source=await read(tx,a.tenantId,'group_class',p.sourceClassId),target=await read(tx,a.tenantId,'group_class',p.targetClassId),seat=await read(tx,a.tenantId,'class_enrollment',p.seatId);
 if(source.id===target.id||source.version!==p.sourceClassVersion||target.version!==p.targetClassVersion||seat.version!==p.seatVersion||seat.version!==1||
  seat.status!=='reserved'||seat.data.classId!==source.id||source.status!=='open'||target.status!=='open'||!sameCourse(source,target)||
  source.data.date===target.data.date)throw changed('Transfer an unused ordinary reservation to a different verified future date of the same class or series.');
 const now=await clock(tx);
 if(!isDefinitelyUpcomingPetClass(source.data,now)||!isDefinitelyUpcomingPetClass(target.data,now))throw changed('Both classes must be definitely upcoming; a near-term unzoned session cannot be verified.');
 let series:Item|null=null;if(typeof source.data.seriesId==='string'){series=await read(tx,a.tenantId,'class_series',source.data.seriesId);if(series.status!=='published')throw changed();}
 const pet=await read(tx,a.tenantId,'pet_profile',String(seat.data.petId)),house=await read(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||house.status!=='active'||!pet.title.trim()||!house.title.trim())throw changed('Exact active pet and household are required.');
 // Only ordinary direct reservations or an already verified transfer replacement
 // are admitted. Standby, owner-request and makeup origins retain their own lifecycle.
 const events=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,seat.id),
  inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(3);
 const event=events[0],origin=event?.metadata?.source;
 if(events.length!==1||event.action!==slug+'_industry_created'||event.entityType!==seat.itemType||event.metadata?.moduleSlug!==slug||event.metadata.status!=='reserved'||
  event.createdAt.getTime()!==seat.createdAt.getTime()||(origin!==undefined&&origin!=='class_transfer'))throw changed('This reservation originated from a different or unverified workflow. Use its original manager review.');
 if(origin==='class_transfer'){
  const previous=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'replacementId'=${seat.id}`)).limit(2);
  const verified=savedSchema.safeParse(previous[0]?.data);
  if(previous.length!==1||previous[0].status!=='recorded'||previous[0].version!==1||!verified.success||
   previous[0].data.targetClassId!==source.id||previous[0].data.petId!==pet.id||event.metadata?.transferId!==previous[0].id)throw changed('Previous transfer receipt not verified.');
  const {receiptDigest,...archived}=verified.data;if(hash(archived)!==receiptDigest)throw changed('Previous transfer receipt not verified.');
 }
 const cohorts=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,[prefix+'class_enrollment',prefix+'class_waitlist']),sql`${items.data}->>'classId' in (${source.id},${target.id})`)).limit(401).for('share');
 if(cohorts.length>400)throw changed('Roster review exceeds the bounded transfer desk.');
 const sourceSeats=cohorts.filter(r=>r.itemType===prefix+'class_enrollment'&&r.data.classId===source.id&&r.status!=='cancelled'),targetSeats=cohorts.filter(r=>r.itemType===prefix+'class_enrollment'&&r.data.classId===target.id&&r.status!=='cancelled');
 if(!sourceSeats.some(r=>r.id===seat.id)||sourceSeats.length>Number(source.data.capacity)||targetSeats.length>Number(target.data.capacity)||
  new Set(sourceSeats.map(r=>r.data.petId)).size!==sourceSeats.length||new Set(targetSeats.map(r=>r.data.petId)).size!==targetSeats.length)throw changed('Current roster integrity could not be verified.');
 const prior=typeof target.data.prerequisiteId==='string'?await read(tx,a.tenantId,'group_class',target.data.prerequisiteId):null;
 const witnesses=prior?await tx.select().from(items).where(and(scope(a.tenantId,prefix+'class_enrollment'),eq(items.status,'attended'),sql`${items.data}->>'classId'=${prior.id} and ${items.data}->>'petId'=${pet.id}`)).limit(2).for('share'):[];
 if(prior&&(prior.status!=='completed'||String(prior.data.date)>=String(target.data.date)||witnesses.length!==1))throw changed('Exact attended prerequisite is required for the destination class.');
 const eligibility=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(target.data.date)),intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id);
 const evidenceLimit=500;const related=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,[prefix+'service_booking',prefix+'class_enrollment',prefix+'eligibility_review']),sql`${items.data}->>'petId'=${pet.id}`)).limit(evidenceLimit+1).for('share');
 if(related.length>evidenceLimit)throw changed('Pet history exceeds bounded transfer review.');
 // Invoke exactly the native cancellation guard and target admission before any
 // mutation. Distinct dates allow review without temporarily freeing a seat.
 await validate(tx,a.tenantId,a.userId,{status:'cancelled',data:{classId:source.id,petId:pet.id}},seat);
 await validate(tx,a.tenantId,a.userId,{status:'reserved',data:{classId:target.id,petId:pet.id}});
 const view={tenantId:a.tenantId,...p,petId:pet.id,petLabel:pet.title,householdLabel:house.title,sourceLabel:String(source.data.classLabel),sourceDate:String(source.data.date),sourceTime:String(source.data.startTime),
  targetLabel:String(target.data.classLabel),targetDate:String(target.data.date),targetTime:String(target.data.startTime),
  sourceReserved:sourceSeats.length,targetReserved:targetSeats.length,targetCapacity:Number(target.data.capacity),prerequisite:prior?String(prior.data.classLabel):null};
 const reviewDigest=hash(['class-transfer-v1',a.userId,view,stable(seat),stable(source),stable(target),series?stable(series):null,stable(pet),stable(house),
  cohorts.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),related.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),
  prior?stable(prior):null,witnesses.map(stable),eligibility,intake]);
 return {source,target,seat,view:{...view,reviewDigest}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Pin&{reviewDigest:string}){
 const all=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!all.length)return null;
 const row=all[0],parsed=savedSchema.safeParse(row.data);
 if(all.length!==1||row.createdByUserId!==a.userId||row.status!=='recorded'||row.version!==1||!parsed.success)throw changed('Exact actor-bound transfer receipt unavailable.');
 const {receiptDigest,...d}=parsed.data;
 if(hash(d)!==receiptDigest||d.commandId!==commandId||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==d[k as keyof typeof d]))throw changed();
 const seat=await read(tx,a.tenantId,'class_enrollment',d.seatId),replacement=await read(tx,a.tenantId,'class_enrollment',d.replacementId);
 if(seat.status!=='cancelled'||seat.version!==d.sourceCancelledVersion||seat.data.classId!==d.sourceClassId||seat.data.petId!==d.petId||
  replacement.version<d.replacementVersion||replacement.data.classId!==d.targetClassId||replacement.data.petId!==d.petId)throw changed();
 return {...d,receiptId:row.id,currentReplacementStatus:replacement.status,currentReplacementVersion:replacement.version};
}
// Both single and cohort commands use the same ordinary native mutation and audit.
async function transfer(tx:Tx,a:Actor,pin:Pin,commandId:string,reviewDigest:string,exact:Awaited<ReturnType<typeof review>>,validate:Validate){
   const [old]=await tx.update(items).set({status:'cancelled',version:exact.seat.version+1,updatedAt:new Date()})
    .where(and(scope(a.tenantId,prefix+'class_enrollment'),eq(items.id,exact.seat.id),eq(items.status,'reserved'),eq(items.version,exact.seat.version))).returning();
   if(!old)throw changed();
   // Re-run the unchanged native admission after cancellation under the same lock.
   // Any unexpected failure rolls the source release back with the target write.
   const data={classId:exact.target.id,petId:exact.view.petId};await validate(tx,a.tenantId,a.userId,{status:'reserved',data});
   const [replacement]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:prefix+'class_enrollment',status:'reserved',title:'Transferred class reservation',data}).returning();
   const timestamp=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
   const body={...pin,commandId,reviewDigest,petId:exact.view.petId,replacementId:replacement.id,recordedAt:timestamp.rows[0].at,sourceDate:exact.view.sourceDate,targetDate:exact.view.targetDate,
    sourceLabel:exact.view.sourceLabel,targetLabel:exact.view.targetLabel,sourceCancelledVersion:old.version,replacementVersion:1 as const};
   // Normalize through schema before hash; persisted JSON key order is not guaranteed.
   const canonical=savedSchema.omit({receiptDigest:true}).parse(body);
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:kind,title:'Private native class transfer receipt',status:'recorded',data:{...canonical,receiptDigest:hash(canonical)}}).returning();
   await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:'reserved',status:'cancelled',version:old.version,source:'class_transfer',transferId:r.id}},
    {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:replacement.itemType,entityId:replacement.id,metadata:{moduleSlug:slug,status:'reserved',source:'class_transfer',transferId:r.id}}]);
   const saved=await receipt(tx,a,commandId,{...pin,reviewDigest});if(!saved)throw changed();return saved;
}
const cohortKind=prefix+'private_class_transfer_cohort';
const cohortPin=pin.omit({seatId:true,seatVersion:true}).extend({seats:z.array(z.object({seatId:id,seatVersion:version}).strict()).min(2).max(8)}).strict();
const cohortCommand=cohortPin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const cohortSaved=z.object({commandId:id,reviewDigest:digest,sourceClassId:id,sourceClassVersion:version,targetClassId:id,targetClassVersion:version,children:z.string().max(4096)}).strict();
const childSchema=z.array(z.object({seatId:id,seatVersion:version,commandId:id,reviewDigest:digest}).strict()).min(2).max(8);
type CohortPin=z.infer<typeof cohortPin>;
const ordered=(p:CohortPin)=>[...p.seats].sort((a,b)=>a.seatId.localeCompare(b.seatId));
async function reviewCohort(tx:Tx,a:Actor,p:CohortPin,validate:Validate){
 const {seats,...classes}=p;if(new Set(seats.map(x=>x.seatId)).size!==seats.length)throw changed('Select distinct reservations.');
 const reviews:Awaited<ReturnType<typeof review>>[]=[];
 for(const seat of ordered(p))reviews.push(await review(tx,a,{...classes,...seat},validate));
 const first=reviews[0].view;
 if(new Set(reviews.map(r=>r.view.petId)).size!==seats.length||first.targetReserved+seats.length>first.targetCapacity)throw changed('The complete selected roster cannot fit in the destination.');
 const views=reviews.map(r=>r.view),reviewDigest=hash(['cohort-transfer-v1',a.userId,views]);
 return {reviews,view:{tenantId:a.tenantId,...classes,seats:ordered(p),reviewDigest,views}};
}
async function cohortReceipt(tx:Tx,a:Actor,commandId:string,expected?:CohortPin&{reviewDigest:string}){
 const all=await tx.select().from(items).where(and(scope(a.tenantId,cohortKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!all.length)return null;const row=all[0],parsed=cohortSaved.safeParse(row.data);
 if(all.length!==1||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!parsed.success||parsed.data.commandId!==commandId)throw changed('Exact actor-bound class cohort receipt unavailable.');
 const {children,...pins}=parsed.data,entries=childSchema.parse(JSON.parse(children));
 if(new Set(entries.map(x=>x.seatId)).size!==entries.length||new Set(entries.map(x=>x.commandId)).size!==entries.length)throw changed();
 if(expected){const {seats,...rest}=expected;if(Object.entries(rest).some(([k,v])=>pins[k as keyof typeof pins]!==v)||JSON.stringify(ordered(expected))!==JSON.stringify(entries.map(({seatId,seatVersion})=>({seatId,seatVersion}))))throw changed();}
 const receipts:NonNullable<Awaited<ReturnType<typeof receipt>>>[]=[];
 for(const e of entries){const child=await receipt(tx,a,e.commandId,{sourceClassId:pins.sourceClassId,sourceClassVersion:pins.sourceClassVersion,targetClassId:pins.targetClassId,targetClassVersion:pins.targetClassVersion,seatId:e.seatId,seatVersion:e.seatVersion,reviewDigest:e.reviewDigest});if(!child)throw changed();receipts.push(child);}
 return {...pins,receiptId:row.id,receipts};
}
export function registerPetClassTransfer(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>,validate:Validate){
 const options={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||
   !r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose the exact source seat, destination and confirmation.'}):reply.code(503).send({error:'Transfer unavailable. Reopen the exact receipt before another write.'});}
 app.post(path+'/cohort/preview',options,async(req,reply)=>{try{const a=actor(req),p=cohortPin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await reviewCohort(tx,a,p,validate)).view;});}catch(e){return fail(reply,e);}});
 app.post(path+'/cohort/commit',options,async(req,reply)=>{try{const a=actor(req),p=cohortCommand.parse(req.body),{commandId,reviewDigest,confirmed,...pins}=p;void confirmed;
 const out=await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
 const prior=await cohortReceipt(tx,a,commandId,{...pins,reviewDigest});if(prior)return {receipt:prior,replayed:true};
 const exact=await reviewCohort(tx,a,pins,validate);if(exact.view.reviewDigest!==reviewDigest)throw changed();
 const entries:z.infer<typeof childSchema>=[];
 for(const r of exact.reviews){
   const {sourceClassId,sourceClassVersion,targetClassId,targetClassVersion,seatId,seatVersion}=r.view,childPin={sourceClassId,sourceClassVersion,targetClassId,targetClassVersion,seatId,seatVersion};
   // Current cancellation and target guards run again against staged native rows.
   await validate(tx,a.tenantId,a.userId,{status:'cancelled',data:{classId:sourceClassId,petId:r.view.petId}},r.seat);
   const childId=randomUUID();await transfer(tx,a,childPin,childId,r.view.reviewDigest,r,validate);
   entries.push({seatId,seatVersion,commandId:childId,reviewDigest:r.view.reviewDigest});
 }
 const {seats,...classes}=pins;void seats;
 await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:cohortKind,status:'recorded',title:'Private native class cohort transfer',createdByUserId:a.userId,data:cohortSaved.parse({...classes,commandId,reviewDigest,children:JSON.stringify(entries)})});
 const saved=await cohortReceipt(tx,a,commandId,{...pins,reviewDigest});if(!saved)throw changed();return {receipt:saved,replayed:false};
 });return reply.code(out.replayed?200:201).send({tenantId:a.tenantId,...out});}catch(e){return fail(reply,e);}});
 app.get(path+'/cohort/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const saved=await cohortReceipt(tx,a,p.commandId);if(!saved)throw changed();return {tenantId:a.tenantId,receipt:saved};});}catch(e){return fail(reply,e);}});
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await review(tx,a,p,validate)).view;});}catch(e){return fail(reply,e);}});
 app.post(path+'/commit',options,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);
  const result=await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const {commandId,reviewDigest,confirmed,...pin}=p;void confirmed;
   const prior=await receipt(tx,a,commandId,{...pin,reviewDigest});if(prior)return {receipt:prior,replayed:true};
   const exact=await review(tx,a,pin,validate);if(exact.view.reviewDigest!==reviewDigest)throw changed();
   return {receipt:await transfer(tx,a,pin,commandId,reviewDigest,exact,validate),replayed:false};
  });return reply.code(result.replayed?200:201).send({tenantId:a.tenantId,...result});
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const r=await receipt(tx,a,p.commandId);if(!r)throw missing();return {tenantId:a.tenantId,receipt:r};});
 }catch(e){return fail(reply,e);}});
}
