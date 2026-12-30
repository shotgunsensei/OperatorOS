import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',kind='private_staff_timing_amendment';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(x=>Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x),window=z.enum(['morning','afternoon','evening','any']),source=z.enum(['in_person_verified','existing_verified_request']);
const key=z.object({requestId:id,requestVersion:ver,visitId:id,visitVersion:ver,petId:id,petVersion:ver,householdId:id,householdVersion:ver}).strict();
const command=key.extend({commandId:id,preferredDate:day,preferredWindow:window,source,confirmed:z.literal(true)}).strict();
const saved=command.omit({confirmed:true}).extend({replacementId:id,originalPreferredDate:day,originalPreferredWindow:window,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact staff timing request or manager authorization unavailable.');
const changed=(message='Exact staff request, booking or reviewed preference changed. Refresh before continuing.')=>new Refusal(409,message);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function receipt(tx:Tx,a:Actor,requestId:string,expected?:z.infer<typeof command>){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=saved.safeParse(r.data);
 if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!d.success||d.data.requestId!==requestId||expected&&Object.entries(expected).some(([k,v])=>k!=='confirmed'&&d.data[k as keyof typeof d.data]!==v))throw changed();
 const x=d.data,old=await native(tx,a.tenantId,'staff_request_intake',requestId),next=await native(tx,a.tenantId,'staff_request_intake',x.replacementId);
 const matches=(row:Item)=>row.data.visitId===x.visitId&&row.data.visitVersion===x.visitVersion&&row.data.householdId===x.householdId&&row.data.petId===x.petId&&row.data.requestType==='alternate_time';
 if(!matches(old)||!matches(next)||old.status!=='declined'||old.version!==x.requestVersion+1||old.data.reviewReason!=='not_proceeding'||old.data.reviewedBy!==a.userId||old.data.preferredDate!==x.originalPreferredDate||old.data.preferredWindow!==x.originalPreferredWindow||next.createdByUserId!==a.userId||next.data.recordedBy!==a.userId||next.data.preferredDate!==x.preferredDate||next.data.preferredWindow!==x.preferredWindow||next.data.source!==x.source||!['pending','declined','follow_up_reviewed','closed_stale'].includes(next.status))throw changed();
 return {...x,receiptId:r.id,currentReplacementStatus:next.status,currentReplacementVersion:next.version};
}
export function registerPetStaffTimingAmendment(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:3072,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}},c=r.tenantContext;if(!canManage(req)||!c||c.viaPlatformRole||c.status!=='active'||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact staff timing request and changed verified preference.'}):reply.code(409).send({error:'Exact amendment unavailable. Reopen before another write.'});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({requestId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.requestId)};});}catch(e){return fail(reply,e);}});
 app.post(path,options,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const prior=await receipt(tx,a,p.requestId,p);if(prior)return {tenantId:a.tenantId,receipt:prior};
  const old=await native(tx,a.tenantId,'staff_request_intake',p.requestId),visit=await native(tx,a.tenantId,'service_booking',p.visitId),pet=await native(tx,a.tenantId,'pet_profile',p.petId),house=await native(tx,a.tenantId,'household',p.householdId);
  const d=petContract.staff_request_intake.parse(old.data);
  if(old.status!=='pending'||old.version!==p.requestVersion||old.version!==1||d.requestType!=='alternate_time'||d.recordedBy!==old.createdByUserId||d.visitId!==visit.id||d.visitVersion!==visit.version||visit.version!==p.visitVersion||visit.status!=='booked'||visit.data.petId!==pet.id||d.petId!==pet.id||pet.version!==p.petVersion||pet.status!=='active'||pet.data.householdId!==house.id||d.householdId!==house.id||house.version!==p.householdVersion||house.status!=='active'||d.originalDate!==visit.data.date||d.originalTime!==visit.data.startTime||Object.keys(d).some(k=>k.startsWith('timing')||k.startsWith('review'))||d.preferredDate===p.preferredDate&&d.preferredWindow===p.preferredWindow)throw changed('Only an unchanged ordinary pending alternate-time request with a genuinely changed preference can be amended.');
  // A direct ordinary staff intake is eligible, never one produced by an owner
  // grant or already linked to a slot review, applied move, or previous amendment.
  const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,old.id),sql`${activityFeed.action} in (${slug+'_industry_created'},${slug+'_industry_updated'})`)).limit(2);
  if(audit.length!==1||audit[0].action!==slug+'_industry_created'||audit[0].entityType!==old.itemType||audit[0].metadata?.moduleSlug!==slug||audit[0].metadata.status!=='pending'||audit[0].metadata.source!==undefined||audit[0].createdAt.getTime()!==old.createdAt.getTime())throw changed('This request has another or unverified source workflow.');
  const refs=await tx.execute<{id:string}>(sql`select id::text from module_workflow_items where tenant_id=${a.tenantId} and module_slug=${slug} and id<>${old.id} and data::text like ${'%'+old.id+'%'} limit 1 for share`);
  if(refs.rows.length)throw changed('This request already has review, owner or other linked evidence. Use its original review workflow.');
  const oldData=petContract.staff_request_intake.parse({...d,reviewReason:'not_proceeding'});
  await guard(tx,a.tenantId,a.userId,{status:'declined',data:oldData},old);
  const [closed]=await tx.update(items).set({status:'declined',data:oldData,version:old.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'staff_request_intake'),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,'pending'))).returning();if(!closed)throw changed();
  const replacementData=petContract.staff_request_intake.parse({householdId:house.id,petId:pet.id,visitId:visit.id,visitVersion:visit.version,requestType:'alternate_time',source:p.source,staffVerified:true,preferredDate:p.preferredDate,preferredWindow:p.preferredWindow});
  await guard(tx,a.tenantId,a.userId,{status:'pending',data:replacementData});
  const [replacement]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'staff_request_intake',status:'pending',title:'Corrected staff timing request',createdByUserId:a.userId,data:replacementData}).returning();
  const {confirmed,...pin}=p;void confirmed;
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,status:'recorded',title:'Private staff timing preference amendment',createdByUserId:a.userId,data:saved.parse({...pin,replacementId:replacement.id,originalPreferredDate:d.preferredDate,originalPreferredWindow:d.preferredWindow,recordedAt:new Date().toISOString()})});
  await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:'pending',status:'declined',version:closed.version,source:'staff_timing_amendment'}},{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:replacement.itemType,entityId:replacement.id,metadata:{moduleSlug:slug,status:'pending',source:'staff_timing_amendment'}}]);
  const exact=await receipt(tx,a,p.requestId,p);if(!exact)throw changed();return {tenantId:a.tenantId,receipt:exact};
 });}catch(e){return fail(reply,e);}});
}
