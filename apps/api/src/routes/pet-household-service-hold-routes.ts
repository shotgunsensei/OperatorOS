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
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Data=Record<string,string|number|boolean|null>;type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data})=>Promise<void>;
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
