import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_training_goal_successor',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646);
const pin=z.object({goalId:id,goalVersion:ver}).strict(),terms=z.object({goalLabel:z.string().trim().min(2).max(100),targetPercent:z.number().int().min(1).max(100),minimumTrials:z.number().int().min(1).max(100)}).strict();
const cmd=pin.extend({commandId:id,terms,confirmed:z.literal(true)}).strict();
const fact=pin.merge(terms).extend({commandId:id,petId:id,successorId:id,retiredVersion:ver,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Actor={tenantId:string;userId:string};
const missing=()=>new Refusal(404,'Exact training goal or manager authorization unavailable.'),changed=(s='Exact goal or successor evidence changed. No new goal has been confirmed.')=>new Refusal(409,s);
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
export function registerPetGoalSuccessor(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest):Actor{const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function receipt(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof cmd>){
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
  if(!rows.length)return null;const r=rows[0],d=fact.safeParse(r.data);
  if(rows.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a.userId||!d.success)throw changed();const v=d.data;
  if(expected&&(v.goalId!==expected.goalId||v.goalVersion!==expected.goalVersion||Object.entries(expected.terms).some(([k,x])=>v[k as keyof typeof v]!==x)))throw changed();
  const old=await native(tx,a.tenantId,'training_goal',v.goalId),next=await native(tx,a.tenantId,'training_goal',v.successorId);
  if(old.status!=='retired'||old.version!==v.retiredVersion||v.retiredVersion!==v.goalVersion+1||old.data.petId!==v.petId||next.data.petId!==v.petId||next.data.goalLabel!==v.goalLabel||next.data.targetPercent!==v.targetPercent||next.data.minimumTrials!==v.minimumTrials||next.id===old.id)throw changed();
  return {id:r.id,...v,currentStatus:next.status,currentVersion:next.version};
 }
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Confirm exact source goal and new target settings.'}):reply.code(409).send({error:'Goal succession unavailable. Recover the original receipt before another write.'});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=cmd.parse(req.body);return await db.transaction(async tx=>{
  await authorize(tx,a);const replay=await receipt(tx,a,p.commandId,p);if(replay)return {tenantId:a.tenantId,receipt:replay};
  const old=await native(tx,a.tenantId,'training_goal',p.goalId);if(old.status!=='working'||old.version!==p.goalVersion||!id.safeParse(old.data.petId).success)throw changed();
  const pet=await native(tx,a.tenantId,'pet_profile',String(old.data.petId)),house=await native(tx,a.tenantId,'household',String(pet.data.householdId));if(pet.status!=='active'||house.status!=='active')throw changed();
  const [busy]=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,'service_booking'),eq(items.status,'arrived'),sql`${items.data}->>'petId'=${pet.id}`)).limit(1);if(busy)throw changed('Complete the currently checked-in visit before revising its training goals.');
  const prior=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'goalId'=${old.id}`)).limit(1);if(prior.length)throw changed();
  const data=petContract.training_goal.parse({petId:pet.id,...p.terms}),oldData=petContract.training_goal.parse(old.data);
  if(Object.entries(old.data).some(([k,v])=>oldData[k]!==v)||Object.keys(oldData).length!==Object.keys(old.data).length||Object.entries(p.terms).every(([k,v])=>old.data[k]===v))throw changed('Choose genuinely revised goal settings while retaining the original measurement history.');
  const [duplicate]=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,'training_goal'),eq(items.status,'working'),sql`${items.id}<>${old.id} and ${items.data}->>'petId'=${pet.id} and lower(${items.data}->>'goalLabel')=lower(${p.terms.goalLabel})`)).limit(1);if(duplicate)throw changed('An existing working goal has this name. Review it before replacing the source.');
  petContract.training_goal.validateState({status:'retired',data:oldData},old);
  const [retired]=await tx.update(items).set({status:'retired',version:old.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'training_goal'),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,'working'))).returning();if(!retired)throw changed();
  const [successor]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:training_goal',title:p.terms.goalLabel,status:'working',data,createdByUserId:a.userId}).returning();
  const evidence=fact.parse({goalId:old.id,goalVersion:old.version,...p.terms,commandId:p.commandId,petId:pet.id,successorId:successor.id,retiredVersion:retired.version,recordedAt:new Date().toISOString()});
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private native goal succession',status:'recorded',createdByUserId:a.userId,data:evidence});
  await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:'working',status:'retired',version:retired.version,source:'training_goal_successor'}},{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:successor.itemType,entityId:successor.id,metadata:{moduleSlug:slug,status:'working',version:successor.version,source:'training_goal_successor'}}]);
  return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
}
