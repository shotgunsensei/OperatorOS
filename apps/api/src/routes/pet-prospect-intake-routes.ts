import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',receiptKind='private_prospect_intake_receipt';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const label=z.string().trim().min(1).max(100).refine(x=>!/[\x00-\x1f\x7f]/.test(x));
const pin=z.object({waiverId:id,waiverVersion:ver,householdName:label,existingHousehold:z.object({id,version:ver}).strict().optional(),existingPets:z.array(z.object({id,version:ver}).strict()).min(1).max(5).optional(),pets:z.array(z.object({name:label,species:z.enum(['Dog','Cat','Other'])}).strict()).min(1).max(6),
 service:z.enum(['training','classes','in_home']),contactName:label,contactPhone:z.string().trim().min(7).max(32).regex(/^[+0-9() .-]+$/).refine(s=>s.replace(/[^0-9]/g,'').length>=7),privateNote:z.string().trim().max(500)}).strict();
const command=pin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const petFact=z.object({petId:id,species:z.enum(['Dog','Cat','Other']),existingVersion:ver.optional(),existingName:z.string().min(1).max(160).optional()}).strict().refine(p=>(p.existingVersion!==undefined)===(p.existingName!==undefined));
const receiptData=z.object({waiverId:id,waiverVersion:ver,commandId:id,reviewDigest:digest,requestDigest:digest,householdId:id,intakeId:id,petsJson:z.string().max(2000),
 service:pin.shape.service,recordedAt:z.string().datetime()}).strict();
type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;type Actor={tenantId:string;userId:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Data=Record<string,string|number|boolean|null>;
type Guard=(tx:Tx,t:string,a:string,k:'household'|'pet_profile'|'household_intake',next:{status:string;data:Data})=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),normal=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const missing=()=>new Refusal(404,'Exact intake or current manager authorization unavailable.');
const changed=(m='Current intake or published waiver evidence changed. Review the prospect again.')=>new Refusal(409,m);
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function review(tx:Tx,a:Actor,p:Pin){
 const selected=p.existingPets??[];
 if(selected.length&&!p.existingHousehold||selected.length+p.pets.length>6||new Set(selected.map(x=>x.id)).size!==selected.length)throw changed('Choose up to six unique new and existing pets from one exact active household.');
 if(new Set(p.pets.map(x=>normal(x.name))).size!==p.pets.length)throw changed('Use distinct pet names or labels in this household. Do not merge identities.');
 const waiver=await native(tx,a.tenantId,'waiver_edition',p.waiverId),editions=await tx.select().from(items).where(and(scope(a.tenantId,'waiver_edition'),eq(items.status,'published'))).orderBy(sql`(${items.data}->>'revision')::int desc`).limit(2).for('share');
 if(waiver.status!=='published'||waiver.version!==p.waiverVersion||editions[0]?.id!==waiver.id||editions[1]?.data.revision===waiver.data.revision||typeof waiver.data.terms!=='string'||!Number.isSafeInteger(waiver.data.revision))throw changed('Select the exact current published waiver.');
 const home=p.existingHousehold?await native(tx,a.tenantId,'household',p.existingHousehold.id):null;
 let existingPetFacts:{id:string;version:number;title:string;status:string}[]=[];
 const selectedPets:{id:string;version:number;name:string;species:'Dog'|'Cat'|'Other'}[]=[];
 if(home){
  if(home.status!=='active'||home.version!==p.existingHousehold!.version||home.title!==p.householdName)throw changed('The selected existing household changed. Reopen its current intake.');
  const rows=await tx.select({id:items.id,version:items.version,title:items.title,status:items.status}).from(items).where(and(scope(a.tenantId,'pet_profile'),sql`${items.data}->>'householdId'=${home.id}`)).orderBy(items.id).limit(101).for('share');
  if(rows.length>100||rows.some(r=>p.pets.some(x=>normal(r.title)===normal(x.name))))throw changed('A matching pet name already exists in this household or the cohort is too large. Open existing pet records instead.');
  existingPetFacts=rows;
  for(const x of selected){const row=rows.find(r=>r.id===x.id);if(!row||row.version!==x.version||row.status!=='active')throw changed('An existing selected pet changed or does not belong to the active household.');
   const pet=await native(tx,a.tenantId,'pet_profile',x.id),species=z.enum(['Dog','Cat','Other']).parse(pet.data.species);
   if(pet.status!=='active'||pet.version!==x.version||pet.data.householdId!==home.id)throw changed('Exact existing pet is unavailable.');
   selectedPets.push({id:pet.id,version:pet.version,name:pet.title,species});
  }
 }else{
  const homes=await tx.select({title:items.title,id:items.id}).from(items).where(scope(a.tenantId,'household')).limit(5001).for('share');
  if(homes.length>5000)throw changed('Household directory exceeds this bounded new-client desk. Use normal intake.');
  if(homes.some(h=>normal(h.title)===normal(p.householdName)))throw changed('A matching household name already exists. Open the existing household intake instead.');
 }
 // Existing private contacts may be repeated only within the exact selected household, never across different households.
 const contact=await tx.select({id:items.id}).from(items).where(and(scope(a.tenantId,'household_intake'),sql`regexp_replace(${items.data}->>'contactPhone','[^0-9]','','g')=${p.contactPhone.replace(/[^0-9]/g,'')}`,...(home?[sql`(${items.data}->>'householdId') is distinct from ${home.id}`]:[]))).limit(1);
 if(contact.length)throw changed('This contact number was previously recorded for another household. Review existing household intake instead.');
 const view={tenantId:a.tenantId,waiverId:waiver.id,waiverVersion:waiver.version,waiverRevision:waiver.data.revision,waiverTerms:waiver.data.terms,householdName:p.householdName,...(home?{existingHousehold:{id:home.id,version:home.version}}:{}),...(selectedPets.length?{existingPets:selectedPets}:{}),pets:p.pets,service:p.service,state:'pending'};
 return {...view,reviewDigest:hash(['prospect-intake-v2',a.tenantId,a.userId,p,view,existingPetFacts])};
}
async function recover(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptData.safeParse(r.data);
 if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 if(expected){const {commandId:c,reviewDigest,confirmed,...p}=expected;void confirmed;
  if(c!==commandId||reviewDigest!==d.data.reviewDigest||hash(['prospect-request-v1',commandId,p])!==d.data.requestDigest)throw changed();}
 const v=d.data,pets=z.array(petFact).min(1).max(6).parse(JSON.parse(v.petsJson));
 if(new Set(pets.map(x=>x.petId)).size!==pets.length||!pets.some(x=>x.existingVersion===undefined))throw changed();
 if(expected){const chosen=expected.existingPets??[],existing=pets.filter(x=>x.existingVersion!==undefined);if(existing.length!==chosen.length||pets.length!==expected.pets.length+chosen.length||existing.some((x,i)=>x.petId!==chosen[i].id||x.existingVersion!==chosen[i].version))throw changed();}
 const home=await native(tx,a.tenantId,'household',v.householdId),intake=await native(tx,a.tenantId,'household_intake',v.intakeId);
 if(intake.data.householdId!==home.id||intake.data.waiverId!==v.waiverId||intake.data.service!==v.service||intake.data.petIds!==JSON.stringify(pets.map(x=>x.petId).sort())||!['pending','acknowledged','voided'].includes(intake.status))throw changed();
 const current=[];for(const p of pets){const pet=await native(tx,a.tenantId,'pet_profile',p.petId);if(pet.data.householdId!==home.id||pet.version<(p.existingVersion??1)||pet.version===(p.existingVersion??1)&&(pet.data.species!==p.species||p.existingName!==undefined&&pet.title!==p.existingName))throw changed();current.push({petId:pet.id,currentName:pet.title,currentSpecies:pet.data.species,currentVersion:pet.version,...(p.existingVersion!==undefined?{existingVersion:p.existingVersion}:{})});}
 return {receiptId:r.id,commandId,reviewDigest:v.reviewDigest,waiverId:v.waiverId,waiverVersion:v.waiverVersion,householdId:home.id,householdName:home.title,intakeId:intake.id,currentIntakeStatus:intake.status,currentIntakeVersion:intake.version,service:v.service,pets:current,recordedAt:v.recordedAt};
}
export function registerPetProspectIntake(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:8000,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact current waiver, new household, pet identities and contact.'}):reply.code(503).send({error:'Prospect intake unavailable. Recover the original receipt before another write.'});}
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await authorize(tx,a);return review(tx,a,p);});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await recover(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),c=command.parse(req.body),{commandId,reviewDigest,confirmed,...p}=c;void confirmed;
  return await db.transaction(async tx=>{await authorize(tx,a);const previous=await recover(tx,a,commandId,c);if(previous)return {tenantId:a.tenantId,receipt:previous};
   const v=await review(tx,a,p);if(v.reviewDigest!==reviewDigest)throw changed();
   async function create(kind:'household'|'pet_profile'|'household_intake',title:string,status:string,data:Data,rowId:string){
    await guard(tx,a.tenantId,a.userId,kind,{status,data});const [saved]=await tx.insert(items).values({id:rowId,tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+kind,status,title,data,createdByUserId:a.userId}).returning();if(!saved)throw changed();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,status,source:'prospect_intake'}});return saved;
   }
   const home=p.existingHousehold?await native(tx,a.tenantId,'household',p.existingHousehold.id):await create('household',p.householdName,'active',petContract.household.parse({handoff:''}),randomUUID()),facts:z.infer<typeof petFact>[]=[];
   for(const x of p.pets){const pet=await create('pet_profile',x.name,'active',petContract.pet_profile.parse({householdId:home.id,species:x.species,handling:''}),randomUUID());facts.push({petId:pet.id,species:x.species});}
   for(const x of v.existingPets??[])facts.push(petFact.parse({petId:x.id,species:x.species,existingVersion:x.version,existingName:x.name}));
   const intake=await create('household_intake',p.existingHousehold?'Additional pets pending intake':'New household pending intake','pending',petContract.household_intake.parse({householdId:home.id,waiverId:p.waiverId,petIds:JSON.stringify(facts.map(x=>x.petId)),service:p.service,contactName:p.contactName,contactPhone:p.contactPhone,privateNote:p.privateNote}),randomUUID());
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+receiptKind,status:'recorded',title:'Private prospect intake receipt',createdByUserId:a.userId,data:receiptData.parse({waiverId:p.waiverId,waiverVersion:p.waiverVersion,commandId,reviewDigest,requestDigest:hash(['prospect-request-v1',commandId,p]),householdId:home.id,intakeId:intake.id,petsJson:JSON.stringify(facts),service:p.service,recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await recover(tx,a,commandId,c)};
  });
 }catch(e){return fail(reply,e);}});
}
