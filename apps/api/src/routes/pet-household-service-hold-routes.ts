import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='private_household_service_hold',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),day=z.string().refine(validCoverageDate);
const selection=z.object({petId:id,petVersion:ver}).strict(),terms=z.object({householdId:id,householdVersion:ver,serviceType:z.enum(['training','walking','in_home']),from:day,through:day,reason:z.enum(['documents_pending','service_requirements','operational_review'])}).strict();
const command=terms.extend({commandId:id,selection:z.array(selection).min(2).max(6),confirmed:z.literal(true)}).strict().refine(p=>p.from<=p.through&&new Set(p.selection.map(x=>x.petId)).size===p.selection.length);
const fact=selection.extend({holdId:id}).strict(),stored=terms.extend({commandId:id,entriesJson:z.string().max(2000),recordedAt:z.string().datetime()}).strict();
const releaseChoice=selection.extend({holdId:id,holdVersion:ver,disposition:z.enum(['documents_reviewed','service_requirements_reviewed','operational_review_complete'])}).strict();
const releaseCommand=terms.pick({householdId:true,householdVersion:true,serviceType:true}).extend({commandId:id,selection:z.array(releaseChoice).min(1).max(6),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(e=>e.petId)).size===p.selection.length&&new Set(p.selection.map(e=>e.holdId)).size===p.selection.length);
const releaseFact=releaseChoice.extend({releasedVersion:ver,from:day,through:day,reason:terms.shape.reason}).strict(),releaseStored=terms.pick({householdId:true,householdVersion:true,serviceType:true}).extend({commandId:id,entriesJson:z.string().max(3000),recordedAt:z.string().datetime()}).strict(),releaseKind='private_household_service_hold_release';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact household service hold or manager authorization unavailable.'),changed=()=>new Refusal(409,'Selected household, pet or service hold changed. No new cohort hold was recorded.');
export function registerPetHouseholdServiceHold(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {t:c.tenantId,a:r.user.id};}
 async function receipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof command>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=stored.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(['householdId','householdVersion','serviceType','from','through','reason'] as const).some(k=>p.data[k]!==expected[k]))throw changed();
  const entries=z.array(fact).min(2).max(6).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(e=>e.petId)).size!==entries.length||new Set(entries.map(e=>e.holdId)).size!==entries.length||expected&&(expected.selection.length!==entries.length||expected.selection.some((e,i)=>e.petId!==entries[i].petId||e.petVersion!==entries[i].petVersion)))throw changed();
  for(const e of entries){const [actual]=await tx.select().from(items).where(and(scope(t,'service_eligibility_hold'),eq(items.id,e.holdId))).limit(1).for('share');if(!actual||actual.createdByUserId!==a||!['active','released'].includes(actual.status)||actual.data.petId!==e.petId||actual.data.serviceType!==p.data.serviceType||actual.data.from!==p.data.from||actual.data.through!==p.data.through||actual.data.reason!==p.data.reason)throw changed();}
  const {entriesJson:_,...body}=p.data;return {id:r.id,...body,entries};
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose 2–6 exact pets, one service and valid hold dates.'}):reply.code(409).send({error:'Exact household service hold unavailable; check the original receipt.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await receipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 async function releaseReceipt(tx:Tx,t:string,a:string,commandId:string,expected?:z.infer<typeof releaseCommand>){
  const rs=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+releaseKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rs.length)return null;const r=rs[0],p=releaseStored.safeParse(r.data);if(rs.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a||!p.success||expected&&(['householdId','householdVersion','serviceType'] as const).some(k=>p.data[k]!==expected[k]))throw changed();
  const entries=z.array(releaseFact).min(1).max(6).parse(JSON.parse(p.data.entriesJson));if(new Set(entries.map(e=>e.petId)).size!==entries.length||new Set(entries.map(e=>e.holdId)).size!==entries.length||entries.some(e=>e.releasedVersion!==e.holdVersion+1)||expected&&(expected.selection.length!==entries.length||expected.selection.some((e,i)=>e.petId!==entries[i].petId||e.petVersion!==entries[i].petVersion||e.holdId!==entries[i].holdId||e.holdVersion!==entries[i].holdVersion||e.disposition!==entries[i].disposition)))throw changed();
  for(const e of entries){const [actual]=await tx.select().from(items).where(and(scope(t,'service_eligibility_hold'),eq(items.id,e.holdId),eq(items.version,e.releasedVersion),eq(items.status,'released'))).limit(1).for('share');if(!actual||actual.data.petId!==e.petId||actual.data.serviceType!==p.data.serviceType||actual.data.from!==e.from||actual.data.through!==e.through||actual.data.reason!==e.reason)throw changed();}
  const {entriesJson:_,...body}=p.data;return {id:r.id,...body,entries};
 }
 app.get(path+'/release/receipt',opts,async(req,reply)=>{try{const {t,a}=actor(req),{commandId}=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,t);await verifyCurrentManager(tx,t,a);return {tenantId:t,receipt:await releaseReceipt(tx,t,a,commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/release',opts,async(req,reply)=>{try{const {t,a}=actor(req),p=releaseCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await releaseReceipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const [house]=await tx.select().from(items).where(and(scope(t,'household'),eq(items.id,p.householdId),eq(items.version,p.householdVersion),eq(items.status,'active'))).limit(1).for('share');if(!house)throw changed();
  const entries:z.infer<typeof releaseFact>[]=[];
  for(const e of p.selection){
   const [pet]=await tx.select().from(items).where(and(scope(t,'pet_profile'),eq(items.id,e.petId),eq(items.version,e.petVersion),eq(items.status,'active'))).limit(1).for('share');
   const [hold]=await tx.select().from(items).where(and(scope(t,'service_eligibility_hold'),eq(items.id,e.holdId),eq(items.version,e.holdVersion),eq(items.status,'active'))).limit(1).for('update');
   if(!pet||pet.data.householdId!==house.id||!hold||hold.data.petId!==pet.id||hold.data.serviceType!==p.serviceType)throw changed();
   const data=petContract.service_eligibility_hold.parse(hold.data),required=data.reason==='documents_pending'?'documents_reviewed':data.reason==='service_requirements'?'service_requirements_reviewed':'operational_review_complete';
   if(e.disposition!==required)throw changed();await guard(tx,t,a,{status:'released',data},hold);
   const [released]=await tx.update(items).set({status:'released',version:hold.version+1,updatedAt:new Date()}).where(and(scope(t,'service_eligibility_hold'),eq(items.id,hold.id),eq(items.version,hold.version),eq(items.status,'active'))).returning();if(!released)throw changed();
   entries.push(releaseFact.parse({...e,releasedVersion:released.version,from:data.from,through:data.through,reason:data.reason}));
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_updated',entityType:hold.itemType,entityId:hold.id,metadata:{moduleSlug:slug,from:'active',status:'released',version:released.version,source:'exact_household_service_hold_release'}});
  }
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+releaseKind,status:'recorded',title:'Private reviewed household service hold release',createdByUserId:a,data:releaseStored.parse({householdId:p.householdId,householdVersion:p.householdVersion,serviceType:p.serviceType,commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await releaseReceipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const {t,a}=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,t);await verifyCurrentManager(tx,t,a);const prior=await receipt(tx,t,a,p.commandId,p);if(prior)return {tenantId:t,receipt:prior};
  const [house]=await tx.select().from(items).where(and(scope(t,'household'),eq(items.id,p.householdId),eq(items.version,p.householdVersion),eq(items.status,'active'))).limit(1).for('share');
  if(!house)throw changed();
  const entries:z.infer<typeof fact>[]=[];
  for(const e of p.selection){const [pet]=await tx.select().from(items).where(and(scope(t,'pet_profile'),eq(items.id,e.petId),eq(items.version,e.petVersion),eq(items.status,'active'))).limit(1).for('share');if(!pet||pet.data.householdId!==house.id)throw changed();
   const data=petContract.service_eligibility_hold.parse({petId:pet.id,serviceType:p.serviceType,from:p.from,through:p.through,reason:p.reason});
   await guard(tx,t,a,{status:'active',data});
   const [hold]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:service_eligibility_hold',status:'active',title:'Service eligibility hold',createdByUserId:a,data}).returning();if(!hold||hold.version!==1)throw changed();entries.push({...e,holdId:hold.id});
   await tx.insert(activityFeed).values({tenantId:t,userId:a,action:slug+'_industry_created',entityType:hold.itemType,entityId:hold.id,metadata:{moduleSlug:slug,status:'active',source:'exact_household_service_hold'}});
  }
  await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',title:'Private household service hold cohort',createdByUserId:a,data:stored.parse({householdId:p.householdId,householdVersion:p.householdVersion,serviceType:p.serviceType,from:p.from,through:p.through,reason:p.reason,commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  return {tenantId:t,receipt:await receipt(tx,t,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
