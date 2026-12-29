import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {currentPetEligibilityReview,enforcePetEligibility} from '../lib/industry/pet-eligibility.js';
import {petIntakeClearanceEvidence} from '../lib/industry/pet-intake.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',kind='private_proactive_eligibility_renewal',cohortKind='private_household_eligibility_renewal';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s);
const source=z.enum(['in_person_reviewed','written_record_reviewed']);
const pin=z.object({petId:id,petVersion:ver,validThrough:day,source}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const receiptData=pin.extend({commandId:id,reviewDigest:digest,priorReviewId:id,priorReviewVersion:ver,previousExpiry:day,effectiveFrom:day,newReviewId:id,recordedAt:z.string().datetime()}).strict();
const cohortPin=z.object({householdId:id,householdVersion:ver,entries:z.array(pin).min(2).max(6)}).strict();
const cohortEntry=pin.extend({reviewDigest:digest}).strict();
const cohortCommand=cohortPin.extend({entries:z.array(cohortEntry).min(2).max(6),commandId:id,confirmed:z.literal(true)}).strict();
const cohortFact=cohortEntry.extend({priorReviewId:id,priorReviewVersion:ver,previousExpiry:day,effectiveFrom:day,newReviewId:id}).strict();
const cohortStored=z.object({householdId:id,householdVersion:ver,commandId:id,entriesJson:z.string().max(7500),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Actor={tenantId:string;userId:string};type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),stable=(r:Row)=>[r.id,r.status,r.version,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact active pet or manager authorization unavailable.');
const changed=(m='Current eligibility, intake or expiry evidence changed. Review renewal again.')=>new Refusal(409,m);
const plus=(d:string,n:number)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function today(tx:Tx){const r=await tx.execute<{day:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day`);return day.parse(r.rows[0]?.day);}
async function review(tx:Tx,a:Actor,p:Pin){
 const date=await today(tx),pet=await native(tx,a.tenantId,'pet_profile',p.petId),home=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||home.status!=='active'||pet.version!==p.petVersion)throw changed();
 const prior=await currentPetEligibilityReview(tx,a.tenantId,pet.id,date);
 if(!prior||prior.data.decision!=='cleared'||!day.safeParse(prior.data.effectiveFrom).success||String(prior.data.effectiveFrom)>date||!day.safeParse(prior.data.validThrough).success)throw changed('Only a dated existing clearance is renewable here. Holds or missing decisions require independent review.');
 const expiry=String(prior.data.validThrough);
 if(expiry<String(prior.data.effectiveFrom)||expiry>plus(date,30))throw changed('The existing clearance is not due within 30 days.');
 const effectiveFrom=expiry>=date?plus(expiry,1):date;
 if(p.validThrough<effectiveFrom||p.validThrough<=expiry||p.validThrough>plus(effectiveFrom,365))throw changed('Renewal must extend the existing expiry, begin no earlier than today, and cover no more than 366 dates.');
 const evidenceLimit=500;const history=await tx.select().from(items).where(and(scope(a.tenantId,'eligibility_review'),sql`${items.data}->>'petId'=${pet.id}`)).limit(evidenceLimit+1).for('share');
 if(history.length>evidenceLimit||history.some(r=>!day.safeParse(r.data.effectiveFrom).success)||history.some(r=>r.id!==prior.id&&String(r.data.effectiveFrom)>=date&&String(r.data.effectiveFrom)<=p.validThrough))throw changed('A current or upcoming independent eligibility decision conflicts. Resolve that decision separately; no hold is cleared.');
 const intake=await petIntakeClearanceEvidence(tx,a.tenantId,pet.id);
 if(!intake.cleared)throw changed('Current intake or waiver acknowledgement is missing. Renew that separately.');
 const row=history.find(r=>r.id===prior.id);if(!row||row.version!==prior.version||row.status!=='recorded')throw changed();
 const data=petContract.eligibility_review.parse({petId:pet.id,decision:'cleared',effectiveFrom,validThrough:p.validThrough,reviewNote:'Proactive renewal after manager reviewed existing eligibility evidence.'});
 const next={status:'recorded',data};petContract.eligibility_review.validateState(next);
 await enforcePetEligibility({tx,tenantId:a.tenantId,kind:'eligibility_review',next,badState:m=>changed(m)});
 const view={tenantId:a.tenantId,...p,petLabel:pet.title,priorReviewId:prior.id,priorReviewVersion:prior.version,previousExpiry:expiry,effectiveFrom,reviewDate:date};
 return {view:{...view,reviewDigest:hash(['proactive-eligibility-v1',a.userId,view,stable(pet),stable(home),history.sort((a,b)=>a.id.localeCompare(b.id)).map(stable),intake])},data};
}
async function recover(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptData.safeParse(r.data);if(rows.length!==1||!d.success||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||expected&&Object.keys(pin.shape).some(k=>d.data[k as keyof Pin]!==expected[k as keyof Pin])||expected&&d.data.reviewDigest!==expected.reviewDigest)throw changed();
 const v=d.data,old=await native(tx,a.tenantId,'eligibility_review',v.priorReviewId),next=await native(tx,a.tenantId,'eligibility_review',v.newReviewId);
 if(old.version!==v.priorReviewVersion||old.data.petId!==v.petId||old.data.validThrough!==v.previousExpiry||old.data.decision!=='cleared'||next.status!=='recorded'||next.version!==1||next.data.petId!==v.petId||next.data.decision!=='cleared'||next.data.effectiveFrom!==v.effectiveFrom||next.data.validThrough!==v.validThrough||next.createdByUserId!==a.userId)throw changed();
 const current=await currentPetEligibilityReview(tx,a.tenantId,v.petId,v.effectiveFrom),intake=await petIntakeClearanceEvidence(tx,a.tenantId,v.petId);
 return {...v,receiptId:r.id,currentState:current?.id===next.id&&intake.cleared?'renewal_current':'current_evidence_changed'};
}
type CohortPin=z.infer<typeof cohortPin>;type CohortCommand=z.infer<typeof cohortCommand>;
async function householdReview(tx:Tx,a:Actor,p:CohortPin){
 const home=await native(tx,a.tenantId,'household',p.householdId);if(home.status!=='active'||home.version!==p.householdVersion||new Set(p.entries.map(e=>e.petId)).size!==p.entries.length)throw changed();
 const entries:Awaited<ReturnType<typeof review>>[]=[];for(const e of p.entries){const pet=await native(tx,a.tenantId,'pet_profile',e.petId);if(pet.data.householdId!==home.id||pet.version!==e.petVersion||pet.status!=='active')throw changed();entries.push(await review(tx,a,e));}return entries;
}
async function cohortReceipt(tx:Tx,a:Actor,commandId:string,expected?:CohortCommand){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,prefix+cohortKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);if(!rows.length)return null;const r=rows[0],d=cohortStored.safeParse(r.data);if(rows.length!==1||r.deletedAt||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||!d.success)throw changed();const v=d.data,entries=z.array(cohortFact).min(2).max(6).parse(JSON.parse(v.entriesJson));
 if(new Set(entries.map(e=>e.petId)).size!==entries.length||new Set(entries.map(e=>e.newReviewId)).size!==entries.length||expected&&(expected.householdId!==v.householdId||expected.householdVersion!==v.householdVersion||expected.entries.length!==entries.length||expected.entries.some((e,i)=>Object.entries(e).some(([k,x])=>entries[i][k as keyof typeof e]!==x))))throw changed();
 const current:(z.infer<typeof cohortFact>&{currentState:string})[]=[];for(const e of entries){const prior=await native(tx,a.tenantId,'eligibility_review',e.priorReviewId),next=await native(tx,a.tenantId,'eligibility_review',e.newReviewId),pet=await native(tx,a.tenantId,'pet_profile',e.petId);if(prior.version!==e.priorReviewVersion||prior.data.petId!==e.petId||prior.data.decision!=='cleared'||prior.data.validThrough!==e.previousExpiry||next.status!=='recorded'||next.version!==1||next.createdByUserId!==a.userId||next.data.petId!==e.petId||next.data.decision!=='cleared'||next.data.effectiveFrom!==e.effectiveFrom||next.data.validThrough!==e.validThrough||pet.data.householdId!==v.householdId)throw changed();const latest=await currentPetEligibilityReview(tx,a.tenantId,e.petId,e.effectiveFrom),intake=await petIntakeClearanceEvidence(tx,a.tenantId,e.petId);current.push({...e,currentState:latest?.id===next.id&&intake.cleared?'renewal_current':'current_evidence_changed'});}
 return {id:r.id,commandId,householdId:v.householdId,householdVersion:v.householdVersion,entries:current,recordedAt:v.recordedAt};
}
export function registerPetProactiveRenewal(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2500,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact pet, expiry and reviewed source.'}):reply.code(503).send({error:'Eligibility renewal unavailable. Recover original receipt first.'});}
 app.post(path+'/cohort-preview',opts,async(req,reply)=>{try{const a=actor(req),p=cohortPin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);const reviewed=await householdReview(tx,a,p);return {tenantId:a.tenantId,householdId:p.householdId,householdVersion:p.householdVersion,entries:reviewed.map(e=>e.view)};});}catch(e){return fail(reply,e);}});
 app.get(path+'/cohort-receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await cohortReceipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/cohort',opts,async(req,reply)=>{try{const a=actor(req),p=cohortCommand.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);const old=await cohortReceipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const reviewed=await householdReview(tx,a,{householdId:p.householdId,householdVersion:p.householdVersion,entries:p.entries.map(({reviewDigest:_,...e})=>e)});if(reviewed.some((e,i)=>e.view.reviewDigest!==p.entries[i].reviewDigest))throw changed();
  const entries:z.infer<typeof cohortFact>[]=[];for(const [i,e] of reviewed.entries()){const [next]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'eligibility_review',status:'recorded',title:'Proactive dated household eligibility renewal',createdByUserId:a.userId,data:e.data}).returning();if(!next)throw changed();entries.push(cohortFact.parse({...p.entries[i],priorReviewId:e.view.priorReviewId,priorReviewVersion:e.view.priorReviewVersion,previousExpiry:e.view.previousExpiry,effectiveFrom:e.view.effectiveFrom,newReviewId:next.id}));await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,status:'recorded',source:'proactive_household_eligibility_renewal'}});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+cohortKind,title:'Private household eligibility renewal cohort',status:'recorded',createdByUserId:a.userId,data:cohortStored.parse({householdId:p.householdId,householdVersion:p.householdVersion,commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});return {tenantId:a.tenantId,receipt:await cohortReceipt(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);return (await review(tx,a,p)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await recover(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),c=command.parse(req.body),{commandId,reviewDigest,confirmed,...p}=c;void confirmed;
  return await db.transaction(async tx=>{await authorize(tx,a);const old=await recover(tx,a,commandId,c);if(old)return {tenantId:a.tenantId,receipt:old};
   const exact=await review(tx,a,p);if(exact.view.reviewDigest!==reviewDigest)throw changed();
   const [next]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'eligibility_review',status:'recorded',title:'Proactive dated eligibility renewal',createdByUserId:a.userId,data:exact.data}).returning();
   if(!next)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:next.itemType,entityId:next.id,metadata:{moduleSlug:slug,status:'recorded',source:'proactive_eligibility_renewal'}});
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,status:'recorded',title:'Private proactive eligibility renewal receipt',createdByUserId:a.userId,data:receiptData.parse({...p,commandId,reviewDigest,priorReviewId:exact.view.priorReviewId,priorReviewVersion:exact.view.priorReviewVersion,previousExpiry:exact.view.previousExpiry,effectiveFrom:exact.view.effectiveFrom,newReviewId:next.id,recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await recover(tx,a,commandId,c)};
  });
 }catch(e){return fail(reply,e);}});
}
