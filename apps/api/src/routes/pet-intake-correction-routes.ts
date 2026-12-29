import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_intake_contact_correction';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const pins=z.object({intakeId:id,intakeVersion:version,waiverId:id,waiverVersion:version,commandId:id}).strict();
const petPins=z.array(z.object({id,version}).strict()).min(1).max(12);
const command=pins.extend({contactName:z.string().trim().min(1).max(100),contactPhone:z.string().trim().min(7).max(32),
 privateNote:z.string().trim().max(500),pets:petPins.optional(),confirmed:z.literal(true)}).strict();
const savedSchema=pins.extend({newIntakeId:id,recordedAt:z.string().datetime(),petCount:z.number().int().min(1).max(12),cohortJson:z.string().max(2000).optional()}).strict();
type Command=z.infer<typeof command>;type Item=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact pending intake or current manager authorization unavailable.');
const conflict=(m='The exact intake, waiver or command changed. Reopen the current record.')=>new Refusal(409,m);
async function read(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
const identityFields=['householdId','waiverId','service'] as const;
const ordered=(pets:z.infer<typeof petPins>)=>[...pets].sort((a,b)=>a.id.localeCompare(b.id));
function corrected(source:Item,input:Command){try{return petContract.household_intake.parse({
 householdId:source.data.householdId,waiverId:source.data.waiverId,petIds:input.pets?JSON.stringify(input.pets.map(x=>x.id).sort()):source.data.petIds,service:source.data.service,
 contactName:input.contactName,contactPhone:input.contactPhone,privateNote:input.privateNote});}
 catch{throw new Refusal(400,'Check the fresh intake contact details.');}}
async function receipt(tx:Tx,a:Actor,intakeId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,'private_intake_contact_correction'),sql`${items.data}->>'intakeId'=${intakeId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=savedSchema.safeParse(r.data);
 if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!d.success||d.data.intakeId!==intakeId)throw conflict('Exact actor-bound contact correction receipt unavailable.');
 const v=d.data,cohort=v.cohortJson?petPins.parse(JSON.parse(v.cohortJson)):undefined,old=await read(tx,a.tenantId,'household_intake',intakeId),next=await read(tx,a.tenantId,'household_intake',v.newIntakeId);
 if(old.status!=='voided'||old.version!==v.intakeVersion+1||old.data.waiverId!==v.waiverId||identityFields.some(k=>old.data[k]!==next.data[k])||
  !['pending','acknowledged','voided'].includes(next.status)||JSON.parse(String(next.data.petIds)).length!==v.petCount||
  (cohort?new Set(cohort.map(x=>x.id)).size!==cohort.length||JSON.stringify(cohort.map(x=>x.id).sort())!==next.data.petIds||old.data.petIds===next.data.petIds||!z.array(id).parse(JSON.parse(String(old.data.petIds))).every(petId=>cohort.some(x=>x.id===petId)):old.data.petIds!==next.data.petIds))throw conflict();
 if(expected){
  const data=corrected(old,expected);
  if((expected.pets?JSON.stringify(ordered(expected.pets)):undefined)!==v.cohortJson)throw conflict();
  if(!Object.keys(pins.shape).every(k=>v[k as keyof typeof v]===expected[k as keyof Command])||
    ['contactName','contactPhone','privateNote'].some(k=>next.data[k]!==data[k]))throw conflict();
 }
 const {cohortJson,...publicFacts}=v;void cohortJson;return {...publicFacts,...(cohort?{selectedPets:cohort,previousPetCount:JSON.parse(String(old.data.petIds)).length}:{}),receiptId:r.id,currentReplacementStatus:next.status,currentReplacementVersion:next.version};
}
export function registerPetIntakeCorrection(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:3072,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact intake, fresh contact details and confirmation.'}):reply.code(503).send({error:'Intake correction unavailable. Reopen the receipt before another write.'});}
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({intakeId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.intakeId)};});}catch(e){return fail(reply,e);}});
 app.post(path,options,async(req,reply)=>{try{const a=actor(req),input=command.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const prior=await receipt(tx,a,input.intakeId,input);if(prior)return {tenantId:a.tenantId,receipt:prior};
  const source=await read(tx,a.tenantId,'household_intake',input.intakeId),waiver=await read(tx,a.tenantId,'waiver_edition',input.waiverId);
  if(source.status!=='pending'||source.version!==input.intakeVersion||source.data.waiverId!==waiver.id||waiver.status!=='published'||waiver.version!==input.waiverVersion||
   ['acknowledger','ackSource','ackReference','ackActorId','ackAt'].some(k=>source.data[k]!==undefined))throw conflict('Only the exact current pending intake without acknowledgement can be corrected here.');
  const oldData=petContract.household_intake.parse(source.data),next=corrected(source,input);
  if(input.pets){
   if(source.data.supersedesIntakeId!==undefined||source.data.supersedesIntakeVersion!==undefined||new Set(input.pets.map(x=>x.id)).size!==input.pets.length||next.petIds===oldData.petIds)throw conflict('Choose a genuinely changed exact cohort for an original pending intake.');
   const retained=z.array(id).min(1).max(12).parse(JSON.parse(String(oldData.petIds)));
   if(retained.some(petId=>!input.pets!.some(x=>x.id===petId)))throw conflict('Existing pending pets must be retained so their clearance requirement cannot disappear.');
   const home=await read(tx,a.tenantId,'household',String(source.data.householdId));if(home.status!=='active')throw conflict();
   for(const x of ordered(input.pets)){const pet=await read(tx,a.tenantId,'pet_profile',x.id);if(pet.status!=='active'||pet.version!==x.version||pet.data.householdId!==home.id)throw conflict('Selected pet is no longer current and active in this household.');}
   const existing=await tx.select().from(items).where(and(scope(a.tenantId,'household_intake'),sql`${items.data}->>'householdId'=${home.id} and ${items.data}->>'service'=${String(source.data.service)} and ${items.data}->>'waiverId'=${waiver.id}`)).limit(201).for('share');
   if(existing.length>200)throw conflict('Current intake history exceeds this bounded correction desk.');
   const selected=new Set(input.pets.map(x=>x.id));
   for(const row of existing){if(row.id===source.id||row.status==='voided')continue;const evidence=z.array(id).min(1).max(12).safeParse(JSON.parse(String(row.data.petIds)));if(!evidence.success||evidence.data.some(x=>selected.has(x)))throw conflict('Another active intake already covers a selected pet. Review that intake separately.');}
  }
  if(!input.pets&&['contactName','contactPhone','privateNote'].every(k=>next[k]===oldData[k]))throw conflict('Enter changed contact details or a corrected private note.');
  await guard(tx,a.tenantId,a.userId,{status:'voided',data:oldData},source);
  const [old]=await tx.update(items).set({status:'voided',version:source.version+1,updatedAt:new Date()})
    .where(and(scope(a.tenantId,'household_intake'),eq(items.id,source.id),eq(items.status,'pending'),eq(items.version,source.version))).returning();
  if(!old)throw conflict();
  // Native current-edition, exact household/pet cohort and duplication guard
  // executes before creating the replacement. If any check fails, old stays pending.
  await guard(tx,a.tenantId,a.userId,{status:'pending',data:next});
  const [created]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'household_intake',status:'pending',title:input.pets?'Corrected household pet cohort':'Corrected household intake',
   createdByUserId:a.userId,data:next}).returning();
  const canonical=savedSchema.parse({intakeId:input.intakeId,intakeVersion:input.intakeVersion,waiverId:input.waiverId,waiverVersion:input.waiverVersion,
   commandId:input.commandId,newIntakeId:created.id,recordedAt:new Date().toISOString(),petCount:JSON.parse(String(next.petIds)).length,...(input.pets?{cohortJson:JSON.stringify(ordered(input.pets))}:{})});
  const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private intake correction receipt',createdByUserId:a.userId,data:canonical}).returning();
  await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:old.itemType,entityId:old.id,metadata:{moduleSlug:slug,from:'pending',status:'voided',version:old.version,source:'intake_correction',receiptId:r.id}},
   {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:created.itemType,entityId:created.id,metadata:{moduleSlug:slug,status:'pending',source:'intake_correction',receiptId:r.id}}]);
  const saved=await receipt(tx,a,input.intakeId,input);if(!saved)throw conflict();return {tenantId:a.tenantId,receipt:saved};
 });}catch(e){return fail(reply,e);}});
}
