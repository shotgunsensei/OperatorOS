import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {isDefinitelyUpcomingPetClass} from '../lib/industry/pet-class-calendar.js';
import {currentPetEligibilityReview} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_class_waitlist_transfer';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),position=z.number().int().positive().safe();
const pin=z.object({entryId:id,entryVersion:version,sourceClassId:id,sourceClassVersion:version,targetClassId:id,targetClassVersion:version}).strict();
const batchPin=pin.omit({entryId:true,entryVersion:true}).extend({entries:z.array(pin.pick({entryId:true,entryVersion:true})).min(2).max(6)}).strict();
const batchLookup=batchPin.extend({reviewDigest:digest}).strict(),batchCommand=batchLookup.extend({confirmed:z.literal(true)}).strict();
const command=pin.extend({reviewDigest:digest,confirmed:z.literal(true)}).strict();
const receiptSchema=pin.extend({reviewDigest:digest,petId:id,newEntryId:id,sourcePosition:position,targetPosition:position,
 sourceDate:z.string(),targetDate:z.string(),sourceLabel:z.string(),targetLabel:z.string(),recordedAt:z.string().datetime(),receiptDigest:digest}).strict();
type Pin=z.infer<typeof pin>;type Item=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stable=(r:Item)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact ordinary waitlist entry or manager authorization unavailable.');
const changed=(m='Waitlist, class or native eligibility evidence changed. Review again.')=>new Refusal(409,m);
async function read(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
const sameCourse=(x:Item,y:Item)=>x.data.seriesId||y.data.seriesId?Boolean(x.data.seriesId&&x.data.seriesId===y.data.seriesId):
 typeof x.data.classLabel==='string'&&typeof y.data.classLabel==='string'&&x.data.classLabel.trim().toLowerCase()===y.data.classLabel.trim().toLowerCase();
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const entry=await read(tx,a.tenantId,'class_waitlist',p.entryId),source=await read(tx,a.tenantId,'group_class',p.sourceClassId),target=await read(tx,a.tenantId,'group_class',p.targetClassId);
 if(entry.status!=='queued'||entry.version!==1||entry.version!==p.entryVersion||entry.data.classId!==source.id||entry.data.offerExpiresAt!==undefined||entry.data.enrollmentId!==undefined||
    !position.safeParse(entry.data.queuePosition).success||source.version!==p.sourceClassVersion||target.version!==p.targetClassVersion||source.id===target.id||
    source.status!=='open'||target.status!=='open'||source.data.date===target.data.date||!sameCourse(source,target))
  throw changed('Move only an ordinary queued entry to a distinct future class of the same course. Offers and reserved seats have separate workflows.');
 const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 const now=clock.rows[0]?.ms;
 if(!Number.isFinite(now)||!isDefinitelyUpcomingPetClass(source.data,now)||!isDefinitelyUpcomingPetClass(target.data,now))throw changed('Both classes must be definitely upcoming.');
 const event=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,entry.id),
  inArray(activityFeed.action,[slug+'_industry_created',slug+'_industry_updated']))).limit(3);
 if(event.length!==1||event[0].action!==slug+'_industry_created'||event[0].entityType!==entry.itemType||event[0].metadata?.moduleSlug!==slug||
   event[0].metadata?.status!=='queued'||event[0].metadata?.source!==undefined||event[0].createdAt.getTime()!==entry.createdAt.getTime())
  throw changed('The original entry does not have ordinary staff-intake provenance. Use its dedicated workflow.');
 const pet=await read(tx,a.tenantId,'pet_profile',String(entry.data.petId)),house=await read(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||house.status!=='active')throw changed('Current pet and household are not active.');
 const series=typeof source.data.seriesId==='string'?await read(tx,a.tenantId,'class_series',source.data.seriesId):null;
 if(series&&series.status!=='published')throw changed();
 const relevant=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,[prefix+'class_waitlist',prefix+'class_enrollment',prefix+'service_booking',prefix+'eligibility_review']),
  sql`(${items.data}->>'classId' in (${source.id},${target.id}) or ${items.data}->>'petId'=${pet.id})`)).limit(501).for('share');
 if(relevant.length>500)throw changed('Class and pet evidence exceeds this bounded review.');
 const targetQueue=relevant.filter(r=>r.itemType===prefix+'class_waitlist'&&r.data.classId===target.id);
 if(targetQueue.some(r=>!position.safeParse(r.data.queuePosition).success)||new Set(targetQueue.map(r=>r.data.queuePosition)).size!==targetQueue.length)
  throw changed('The target queue order is not verified.');
 const prior=typeof target.data.prerequisiteId==='string'?await read(tx,a.tenantId,'group_class',target.data.prerequisiteId):null;
 if(prior&&(prior.status!=='completed'||String(prior.data.date)>=String(target.data.date)||
    relevant.filter(r=>r.itemType===prefix+'class_enrollment'&&r.status==='attended'&&r.data.petId===pet.id&&r.data.classId===prior.id).length!==1))
  throw changed('Exact attended prerequisite not verified for target class.');
 const eligibility=await currentPetEligibilityReview(tx,a.tenantId,pet.id,String(target.data.date)),intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id);
 // The native queue guard checks the actual target eligibility, conflicts,
 // duplicate reservations and queue limits, and assigns its next fair tail.
 const previous=petContract.class_waitlist.parse(entry.data),newData=petContract.class_waitlist.parse({classId:target.id,petId:pet.id});
 await guard(tx,a.tenantId,a.userId,{status:'withdrawn',data:previous},entry);
 await guard(tx,a.tenantId,a.userId,{status:'queued',data:newData});
 const targetPosition=position.parse(newData.queuePosition);
 if(targetPosition!==Math.max(0,...targetQueue.map(r=>Number(r.data.queuePosition)))+1)throw changed('Native target queue tail changed.');
 const view={tenantId:a.tenantId,...p,petId:pet.id,petLabel:pet.title,sourceDate:String(source.data.date),targetDate:String(target.data.date),
   sourceLabel:String(source.data.classLabel),targetLabel:String(target.data.classLabel),sourcePosition:Number(entry.data.queuePosition),targetPosition};
 const reviewDigest=hash(['class-waitlist-transfer-v1',a.userId,view,stable(source),stable(target),stable(entry),stable(pet),stable(house),series?stable(series):null,
   prior?stable(prior):null,relevant.sort((x,y)=>x.id.localeCompare(y.id)).map(stable),eligibility,intake]);
 return {view:{...view,reviewDigest},entry,target,previous};
}
async function receipt(tx:Tx,a:Actor,entryId:string,expected?:Pin&{reviewDigest:string}){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,'private_class_waitlist_transfer'),sql`${items.data}->>'entryId'=${entryId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,parsed=receiptSchema.safeParse(r.data);
 if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!parsed.success)throw changed('Exact actor-bound waitlist transfer receipt unavailable.');
 const {receiptDigest,...d}=parsed.data;if(hash(d)!==receiptDigest||d.entryId!==entryId||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==d[k as keyof typeof expected]))throw changed();
 const old=await read(tx,a.tenantId,'class_waitlist',d.entryId),next=await read(tx,a.tenantId,'class_waitlist',d.newEntryId);
 if(old.status!=='withdrawn'||old.version!==d.entryVersion+1||old.data.classId!==d.sourceClassId||old.data.petId!==d.petId||old.data.queuePosition!==d.sourcePosition||
  next.version<1||next.data.classId!==d.targetClassId||next.data.petId!==d.petId||next.data.queuePosition!==d.targetPosition)throw changed();
 return {...d,receiptId:r.id,currentTargetStatus:next.status,currentTargetVersion:next.version};
}
type BatchPin=z.infer<typeof batchPin>;
function pins(p:BatchPin){const {entries,...classes}=p;if(new Set(entries.map(e=>e.entryId)).size!==entries.length)throw changed('Select distinct ordinary entries.');return entries.map(e=>({...classes,...e}));}
const batchEntryDigest=(reviewDigest:string,entryId:string,p:BatchPin)=>hash(['waitlist-batch-entry-v1',reviewDigest,entryId,p.sourceClassId,p.sourceClassVersion,p.targetClassId,p.targetClassVersion,p.entries.map(e=>[e.entryId,e.entryVersion]).sort((x,y)=>String(x[0]).localeCompare(String(y[0])))]);
async function batchReview(tx:Tx,a:Actor,p:BatchPin,guard:Guard){
 const entries:Awaited<ReturnType<typeof review>>[]=[];for(const exact of pins(p))entries.push(await review(tx,a,exact,guard));
 entries.sort((x,y)=>x.view.sourcePosition-y.view.sourcePosition);
 if(new Set(entries.map(x=>x.view.sourcePosition)).size!==entries.length||new Set(entries.map(x=>x.view.petId)).size!==entries.length||
   entries.some(x=>x.view.targetPosition!==entries[0].view.targetPosition))throw changed('The source or target queue order is not uniquely verified.');
 const tail=entries[0].view.targetPosition;
 const reviewDigest=hash(['waitlist-batch-v1',a.userId,entries.map(x=>x.view.reviewDigest)]);
 return {entries,view:{tenantId:a.tenantId,sourceClassId:p.sourceClassId,sourceClassVersion:p.sourceClassVersion,targetClassId:p.targetClassId,targetClassVersion:p.targetClassVersion,reviewDigest,
  entries:entries.map((x,i)=>({...x.view,targetPosition:position.parse(tail+i),reviewDigest:batchEntryDigest(reviewDigest,x.view.entryId,p)}))}};
}
async function batchReceipts(tx:Tx,a:Actor,p:z.infer<typeof batchLookup>){
 const {reviewDigest,...batch}=p,all=[];
 for(const exact of pins(batch))all.push(await receipt(tx,a,exact.entryId,{...exact,reviewDigest:batchEntryDigest(reviewDigest,exact.entryId,batch)}));
 if(all.every(x=>!x))return null;
 if(all.some(x=>!x))throw changed('The selected entries do not have one exact complete batch of receipts.');
 const rows=all.filter((r):r is NonNullable<typeof r>=>!!r).sort((x,y)=>x.sourcePosition-y.sourcePosition);
 if(rows.some((r,i)=>i>0&&r.targetPosition!==rows[i-1].targetPosition+1))throw changed();
 return rows;
}
async function applyReviewed(tx:Tx,a:Actor,exact:Awaited<ReturnType<typeof review>>,expected:Pin&{reviewDigest:string},targetPosition:number,guard:Guard){
  const {entry,target,previous,view}=exact;
  await guard(tx,a.tenantId,a.userId,{status:'withdrawn',data:previous},entry);
  const [old]=await tx.update(items).set({status:'withdrawn',version:entry.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'class_waitlist'),eq(items.id,entry.id),eq(items.status,'queued'),eq(items.version,entry.version))).returning();
  if(!old)throw changed();
  const newData=petContract.class_waitlist.parse({classId:target.id,petId:view.petId});await guard(tx,a.tenantId,a.userId,{status:'queued',data:newData});
  if(newData.queuePosition!==targetPosition)throw changed();
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'class_waitlist',status:'queued',title:'Transferred waitlist entry',createdByUserId:a.userId,data:newData}).returning();
  const body={...expected,petId:view.petId,newEntryId:saved.id,sourcePosition:view.sourcePosition,targetPosition,sourceDate:view.sourceDate,targetDate:view.targetDate,
   sourceLabel:view.sourceLabel,targetLabel:view.targetLabel,recordedAt:new Date().toISOString()};
  const canonical=receiptSchema.omit({receiptDigest:true}).parse(body);
  const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private native waitlist transfer receipt',createdByUserId:a.userId,data:{...canonical,receiptDigest:hash(canonical)}}).returning();
  await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:'queued',status:'withdrawn',version:old.version,source:'waitlist_transfer',transferId:r.id}},
   {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,status:'queued',source:'waitlist_transfer',transferId:r.id}}]);
  const verified=await receipt(tx,a,expected.entryId,expected);if(!verified)throw changed();return verified;

}
export function registerPetWaitlistTransfer(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:3072,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact source entry, target class and confirmation.'}):reply.code(503).send({error:'Waitlist transfer unavailable. Reopen the exact receipt before another write.'});}
 app.post(path+'/batch/preview',options,async(req,reply)=>{try{const a=actor(req),p=batchPin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await batchReview(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.post(path+'/batch/receipts',options,async(req,reply)=>{try{const a=actor(req),p=batchLookup.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,reviewDigest:p.reviewDigest,receipts:await batchReceipts(tx,a,p)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/batch/commit',options,async(req,reply)=>{try{const a=actor(req),{confirmed:_confirmed,...p}=batchCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const prior=await batchReceipts(tx,a,p);if(prior)return {tenantId:a.tenantId,reviewDigest:p.reviewDigest,receipts:prior};
  const {reviewDigest,...batch}=p,plan=await batchReview(tx,a,batch,guard);if(plan.view.reviewDigest!==reviewDigest)throw changed();
  for(let i=0;i<plan.entries.length;i++){const v=plan.view.entries[i],exact=plan.entries[i];
   const {entryId,entryVersion,sourceClassId,sourceClassVersion,targetClassId,targetClassVersion,reviewDigest:entryDigest}=v;
   await applyReviewed(tx,a,exact,{entryId,entryVersion,sourceClassId,sourceClassVersion,targetClassId,targetClassVersion,reviewDigest:entryDigest},v.targetPosition,guard);}
  const receipts=await batchReceipts(tx,a,p);if(!receipts)throw changed();return {tenantId:a.tenantId,reviewDigest,receipts};
 });}catch(e){return fail(reply,e);}});
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({entryId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.entryId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/commit',options,async(req,reply)=>{try{const a=actor(req),{confirmed:_confirmed,...expected}=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const existing=await receipt(tx,a,expected.entryId,expected);if(existing)return {tenantId:a.tenantId,receipt:existing};
  const {reviewDigest,...p}=expected,exact=await review(tx,a,p,guard);if(exact.view.reviewDigest!==reviewDigest)throw changed();
  return {tenantId:a.tenantId,receipt:await applyReviewed(tx,a,exact,expected,exact.view.targetPosition,guard)};
 });}catch(e){return fail(reply,e);}});
}
