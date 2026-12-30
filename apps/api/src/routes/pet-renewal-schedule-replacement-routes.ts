import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {readPetPackageReconciliation} from '../lib/industry/pet-package-reconciliation.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',kind='private_renewal_schedule_replacement';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s);
const pin=z.object({packageId:id,packageVersion:ver,renewalId:id,renewalVersion:ver,validFrom:day,validThrough:day,reason:z.enum(['customer_schedule_changed','operating_schedule_changed','date_entry_correction'])}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const receiptData=pin.extend({commandId:id,reviewDigest:digest,newRenewalId:id,oldStatus:z.enum(['draft','paused']),newVersion:ver,credits:z.number().int().min(1).max(1000),oldFrom:day,oldThrough:day,recordedAt:z.string().datetime()}).strict();
type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),stable=(r:Row)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const missing=()=>new Refusal(404,'Exact unissued renewal or manager authorization unavailable.');
const changed=(m='Current renewal, source package or ledger evidence changed. Review the new dates again.')=>new Refusal(409,m);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function today(tx:Tx){const r=await tx.execute<{day:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day`);return day.parse(r.rows[0]?.day);}
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const pack=await native(tx,a.tenantId,'visit_package',p.packageId),old=await native(tx,a.tenantId,'package_renewal',p.renewalId),date=await today(tx);
 if(pack.status!=='issued'||pack.version!==p.packageVersion||old.version!==p.renewalVersion||!['draft','paused'].includes(old.status)||old.data.packageId!==pack.id||old.data.successorPackageId!==undefined)throw changed('Only an exact unissued draft or paused renewal can be replaced.');
 const terms=petContract.visit_package.parse(pack.data),prior=petContract.package_renewal.parse(old.data);
 if(terms.petId!==prior.petId||terms.serviceType!==prior.serviceType||terms.validThrough!==prior.previousValidThrough||terms.noShowPolicy!==prior.noShowPolicy||!day.safeParse(terms.validThrough).success)throw changed();
 if(p.validFrom===prior.validFrom&&p.validThrough===prior.validThrough||p.validFrom<=String(terms.validThrough)||p.validFrom<date||p.validThrough<p.validFrom||(Date.parse(p.validThrough)-Date.parse(p.validFrom))/86400000>365)throw changed('Choose changed future dates after the original cycle; maximum 366 dates.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(terms.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 if(pet.status!=='active'||house.status!=='active')throw changed();
 const relevant=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),sql`((${items.itemType}='industry_v1:package_renewal' and ${items.data}->>'packageId'=${pack.id}) or (${items.itemType}='industry_v1:visit_package' and ${items.data}->>'petId'=${String(terms.petId)} and ${items.data}->>'serviceType'=${String(terms.serviceType)}))`)).limit(501).for('share');
 if(relevant.length>500||relevant.some(r=>r.itemType===prefix+'package_renewal'&&r.id!==old.id&&['draft','paused','approved'].includes(r.status))||relevant.some(r=>r.itemType===prefix+'visit_package'&&r.status==='issued'&&(!day.safeParse(r.data.validFrom).success||!day.safeParse(r.data.validThrough).success||String(r.data.validFrom)<=p.validThrough&&String(r.data.validThrough)>=p.validFrom)))throw changed('Another issued or pending cycle conflicts with the corrected dates.');
 const balance=await readPetPackageReconciliation(tx,a.tenantId,pack.id,pack.version,date,date);
 if(balance.state!=='checked'||!balance.complete)throw changed('Exact original balance is unavailable. Reconcile the source before replacing the proposed dates.');
 const next=petContract.package_renewal.parse({packageId:pack.id,successorLabel:prior.successorLabel,credits:prior.credits,validFrom:p.validFrom,validThrough:p.validThrough});
 await guard(tx,a.tenantId,a.userId,{status:'voided',data:prior},old); // Existing native void only; preview is read-only.
 const view={tenantId:a.tenantId,...p,packageLabel:pack.title,petLabel:pet.title,oldStatus:old.status,oldFrom:String(prior.validFrom),oldThrough:String(prior.validThrough),credits:Number(prior.credits),successorLabel:String(prior.successorLabel),remaining:balance.currentUnallocated,reserved:balance.current.reserved,consumed:balance.current.consumed};
 return {view:{...view,reviewDigest:hash(['renewal-schedule-replacement-v1',a.userId,view,stable(pack),stable(old),stable(pet),stable(house),relevant.sort((a,b)=>a.id.localeCompare(b.id)).map(stable),balance])},old,next,prior};
}
async function recover(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r,d]=[rows[0],receiptData.safeParse(rows[0].data)];if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||expected&&(expected.reviewDigest!==d.data.reviewDigest||Object.keys(pin.shape).some(k=>expected[k as keyof Pin]!==d.data[k as keyof Pin])))throw changed();
 const v=d.data,old=await native(tx,a.tenantId,'package_renewal',v.renewalId),next=await native(tx,a.tenantId,'package_renewal',v.newRenewalId);
 if(old.status!=='voided'||old.version!==v.renewalVersion+1||old.data.packageId!==v.packageId||old.data.validFrom!==v.oldFrom||old.data.validThrough!==v.oldThrough||old.data.credits!==v.credits||old.data.successorPackageId!==undefined||
 next.version<v.newVersion||next.data.packageId!==v.packageId||next.data.validFrom!==v.validFrom||next.data.validThrough!==v.validThrough||next.data.credits!==v.credits||next.data.successorLabel!==old.data.successorLabel||next.version===v.newVersion&&next.status!==v.oldStatus)throw changed();
 return {...v,receiptId:r.id,currentReplacementStatus:next.status,currentReplacementVersion:next.version};
}
export function registerPetRenewalScheduleReplacement(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:3000,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact unissued renewal and corrected dates.'}):reply.code(503).send({error:'Renewal schedule replacement unavailable. Recover original receipt first.'});}
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);return (await review(tx,a,p,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await recover(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),c=command.parse(req.body),{commandId,reviewDigest,confirmed,...p}=c;void confirmed;
  return await db.transaction(async tx=>{await authorize(tx,a);const priorReceipt=await recover(tx,a,commandId,c);if(priorReceipt)return {tenantId:a.tenantId,receipt:priorReceipt};
   const exact=await review(tx,a,p,guard);if(exact.view.reviewDigest!==reviewDigest)throw changed();
   const old=exact.old;await guard(tx,a.tenantId,a.userId,{status:'voided',data:exact.prior},old);
   const [voided]=await tx.update(items).set({status:'voided',version:old.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'package_renewal'),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,old.status))).returning();
   if(!voided)throw changed();
   // Only native unissued states. Never execute the approval/issuance guard.
   await guard(tx,a.tenantId,a.userId,{status:'draft',data:exact.next});
   const [draft]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'package_renewal',status:'draft',title:'Corrected renewal schedule',createdByUserId:a.userId,data:exact.next}).returning();
   if(!draft||draft.data.successorPackageId!==undefined||draft.data.credits!==old.data.credits)throw changed();
   await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:old.status,status:'voided',version:voided.version,source:'renewal_schedule_replacement'}},
    {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:draft.itemType,entityId:draft.id,metadata:{moduleSlug:slug,status:'draft',source:'renewal_schedule_replacement'}}]);
   let replacement=draft;
   if(old.status==='paused'){
    await guard(tx,a.tenantId,a.userId,{status:'paused',data:petContract.package_renewal.parse(draft.data)},draft);
    const [paused]=await tx.update(items).set({status:'paused',version:2,updatedAt:new Date()}).where(and(scope(a.tenantId,'package_renewal'),eq(items.id,draft.id),eq(items.status,'draft'),eq(items.version,1))).returning();
    if(!paused)throw changed();replacement=paused;
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:draft.itemType,entityId:draft.id,metadata:{moduleSlug:slug,from:'draft',status:'paused',version:2,source:'renewal_schedule_replacement'}});
   }
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,status:'recorded',title:'Private corrected renewal schedule receipt',createdByUserId:a.userId,data:receiptData.parse({...p,commandId,reviewDigest,newRenewalId:replacement.id,oldStatus:old.status,newVersion:replacement.version,credits:old.data.credits,oldFrom:old.data.validFrom,oldThrough:old.data.validThrough,recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await recover(tx,a,commandId,c)};
  });
 }catch(e){return fail(reply,e);}});
}
