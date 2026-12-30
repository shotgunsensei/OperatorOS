import {readPetPackageReconciliation} from '../lib/industry/pet-package-reconciliation.js';
import {parsePetCreditReview,exactDate,type CreditReview,type CreditReviewReceipt,type CreditRow,type ReversalRow} from '../../../../packages/sdk/src/pet-credit-review.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import type {TenantContext} from '../lib/tenant-auth.js';
import {petContract} from '../lib/industry/pet.js';
import {parsePetNativeImport,petImportReference,PET_NATIVE_IMPORT_MAX_BYTES,type PetImportSource,type PetImportPlanRow,type PetImportPreview,type PetImportReceiptRow,type PetImportReceipt} from '../../../../packages/sdk/src/pet-native-migration.js';

const slug='pet-service-manager',bindingKind='industry_v1:private_pet_import_binding',receiptKind='industry_v1:private_pet_import_receipt';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),ref=z.string().regex(petImportReference),count=z.number().int().min(0).max(100),version=z.number().int().positive().max(2147483646);
const creditReviewKind='industry_v1:private_pet_credit_review';
const openingKind='industry_v1:private_pet_opening_credit_issue';
const openingRow=z.object({sourceRef:ref,householdRef:ref,petRef:ref,service:z.enum(['training','walking','in_home']),validFrom:z.string().refine(exactDate),validThrough:z.string().refine(exactDate),units:z.number().int().min(1).max(1000),noShowPolicy:z.enum(['release','consume'])}).strict();
const openingInput=z.object({importRequestId:id,asOf:z.string().refine(exactDate),expectedCredits:z.number().int().min(1).max(12000),rows:z.array(openingRow).min(1).max(12)}).strict();
const openingCommand=openingInput.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();

const correctionKind='industry_v1:private_pet_import_correction';
const reversalKind='industry_v1:private_pet_import_reversal';
const reversalBase=z.object({importRequestId:id,action:z.enum(['withdraw','restore'])}).strict();
const reversalCommand=reversalBase.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const reversalFact=z.object({nativeId:id,bindingId:id,kind:z.enum(['household','pet']),fromVersion:version,toVersion:version}).strict();
const reversalData=reversalBase.extend({commandId:id,reviewDigest:digest,importReceiptId:id,entriesJson:z.string().max(20000),entriesDigest:digest,recordedAt:z.string().datetime(),priorId:id.nullable()}).strict();
const safeName=z.string().trim().min(1).max(100).refine(s=>!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)&&!/^[=+@-]/.test(s));
const species=z.enum(['','Dog','Cat','Other']);
const correctionInput=z.object({importRequestId:id,nativeId:id,correctedName:safeName,correctedSpecies:species,reason:z.enum(['source_name_error','source_species_error','source_name_and_species_error'])}).strict();
const correctionCommand=correctionInput.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const correctionSchema=correctionInput.extend({commandId:id,reviewDigest:digest,namespace:ref,ref,kind:z.enum(['household','pet']),householdRef:z.string().max(64),
 bindingId:id,receiptId:id,originalVersion:version,newVersion:version,oldName:safeName,oldSpecies:species,oldFingerprint:digest,newFingerprint:digest,recordedAt:z.string().datetime()}).strict();
type Data=Record<string,string|number|boolean|null>;
type CorrectionGuard=(tx:Tx,t:string,a:string,kind:'household'|'pet_profile',next:{status:string;data:Data},current:Item)=>Promise<void>;

const creditInput=z.object({importRequestId:id,asOf:z.string().refine(exactDate),csv:z.string().max(PET_NATIVE_IMPORT_MAX_BYTES),expectedCredits:z.number().int().min(0).max(100000)}).strict();
const creditCommand=creditInput.extend({requestId:id,sourceDigest:digest,previewDigest:digest,confirmed:z.literal(true)}).strict();
const input=z.object({namespace:ref,csv:z.string().min(1).max(PET_NATIVE_IMPORT_MAX_BYTES),expectedHouseholds:count,expectedPets:count}).strict();
const command=input.extend({requestId:id,previewDigest:digest,sourceDigest:digest,confirmed:z.literal(true)}).strict();
const bindingSchema=z.object({namespace:ref,ref,kind:z.enum(['household','pet']),nativeId:id,householdId:id.nullable(),sourceFingerprint:digest}).strict();
const receiptRow=z.object({ref,kind:z.enum(['household','pet']),nativeId:id,householdId:id.nullable(),version,bindingId:id,created:z.boolean(),newBinding:z.boolean()}).strict();
const receiptSchema=z.object({requestId:id,namespace:ref,sourceDigest:digest,previewDigest:digest,recordedAt:z.string().datetime(),households:count,pets:count,
 repeated:count,created:count,linked:count,existing:count,rowsJson:z.string().min(2).max(65536),rowsDigest:digest}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};type Input=z.infer<typeof input>;type Binding=z.infer<typeof bindingSchema>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(tenant:string,type:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
const nativeKind=(kind:PetImportSource['kind'])=>kind==='household'?'household':'pet_profile';
const typeName=(kind:PetImportSource['kind'])=>'industry_v1:'+nativeKind(kind);
const fingerprint=(r:PetImportSource)=>hash(['pet-intake-ref-v1',r.kind,r.ref,r.householdRef,r.name,r.species]);
const collisionName=(s:string)=>s.normalize('NFC').trim().toLowerCase();
const changed=(message='Current source or native intake changed. Review the exact batch again.')=>new Refusal(409,message);
const missing=()=>new Refusal(404,'The exact import receipt or authorization is unavailable.');
function normalize(p:Input){
 try{
  const parsed=parsePetNativeImport(p.csv);
  if(parsed.households!==p.expectedHouseholds||parsed.pets!==p.expectedPets)throw changed('Independent household or pet totals do not match the deduplicated source. No rows changed.');
  const sourceDigest=hash(['pet-intake-source-v1',p.namespace,p.expectedHouseholds,p.expectedPets,parsed]);
  return {...parsed,sourceDigest};
 }catch(error){if(error instanceof Refusal)throw error;throw new Refusal(400,error instanceof Error?error.message:'Invalid bounded native intake CSV.');}
}
async function plan(tx:Tx,a:Actor,p:Input,source:ReturnType<typeof normalize>){
 const native=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,['industry_v1:household','industry_v1:pet_profile']))).limit(5001).for('share');
 const entries=await tx.select().from(items).where(and(scope(a.tenantId,bindingKind),sql`${items.data}->>'namespace'=${p.namespace}`)).limit(5001).for('share');
 if(native.length>5000||entries.length>5000)throw changed('This native roster or source namespace exceeds the bounded import desk. Use individual intake.');
 const byId=new Map(native.map(r=>[r.id,r])),bound=new Map<string,{row:Item;data:Binding}>(),reverse=new Map<string,string>();
 for(const row of entries){
  const data=bindingSchema.safeParse(row.data);
  if(!data.success||row.status!=='recorded'||row.version!==1||data.data.namespace!==p.namespace||bound.has(data.data.ref)||reverse.has(data.data.nativeId))
   throw changed('Stored source bindings are ambiguous. Review the original receipts before another import.');
  bound.set(data.data.ref,{row,data:data.data});reverse.set(data.data.nativeId,data.data.ref);
 }
 const corrections=await tx.select().from(items).where(and(scope(a.tenantId,correctionKind),sql`${items.data}->>'namespace'=${p.namespace}`)).limit(5001).for('share');
 if(corrections.length>5000)throw changed('Source correction history exceeds bounded review.');
 const corrected=new Map<string,z.infer<typeof correctionSchema>>();
 for(const r of corrections){
  const c=correctionSchema.safeParse(r.data);if(!c.success||r.status!=='recorded'||r.version!==1||corrected.has(c.data.ref))throw changed('Stored source correction history is ambiguous.');
  const d=c.data,b=bound.get(d.ref),target=byId.get(d.nativeId);
  if(!b||b.row.id!==d.bindingId||b.data.nativeId!==d.nativeId||b.data.kind!==d.kind||b.data.sourceFingerprint!==d.oldFingerprint||
    d.newVersion!==d.originalVersion+1||!target||target.version<d.newVersion||d.newFingerprint!==fingerprint({line:0,kind:d.kind,ref:d.ref,householdRef:d.householdRef,name:d.correctedName,species:d.correctedSpecies,nativeId:null}))throw changed('Stored source correction evidence changed.');
  corrected.set(d.ref,d);
 }
 const proposals:PetImportPlanRow[]=[],byRef=new Map<string,PetImportPlanRow>(),selected=new Map<string,string>(),newNames=new Set<string>();
 const record=(r:PetImportSource,action:PetImportPlanRow['action'],reason:string,n?:Item)=>{
  const q:PetImportPlanRow={...r,action,reason,recordId:n?.id??null,recordVersion:n?.version??null};
  proposals.push(q);byRef.set(r.ref,q);return q;
 };
 for(const r of source.rows){
  const prior=bound.get(r.ref),parent=r.kind==='pet'?byRef.get(r.householdRef):null,parentId=parent?.recordId??null;
  if(r.kind==='pet'&&(!parent||parent.action==='blocked')){record(r,'blocked','Review the exact household row first.');continue;}
  if(prior&&(prior.data.kind!==r.kind||(corrected.get(r.ref)?.newFingerprint??prior.data.sourceFingerprint)!==fingerprint(r)||r.nativeId&&r.nativeId!==prior.data.nativeId)){
   record(r,'blocked','This source reference already has different archived terms; do not overwrite it.');continue;
  }
  const existingId=prior?.data.nativeId??r.nativeId;
  if(existingId){
   const row=byId.get(existingId);
   if(!row||row.itemType!==typeName(r.kind)||row.status!=='active'||row.title!==r.name||
    !version.safeParse(row.version).success||r.kind==='pet'&&(row.data.species!==r.species||!parentId||row.data.householdId!==parentId)||
    (prior&&prior.data.householdId!==parentId)||reverse.has(existingId)&&reverse.get(existingId)!==r.ref||selected.has(existingId)){
    record(r,'blocked','Exact native record, identity, species or household relationship cannot be reconciled.');continue;
   }
   selected.set(row.id,r.ref);record(r,prior?'existing':'link',prior?'Previously bound exact record; no change.':'Explicit existing UUID verified; save source mapping only.',row);continue;
  }
  // Names are a conservative collision fence, never a match or an authority.
  const normalized=collisionName(r.name),nameKey=JSON.stringify([r.kind,r.householdRef,normalized]);
  const collision=native.some(row=>row.itemType===typeName(r.kind)&&collisionName(row.title)===normalized&&
   (r.kind==='household'||parentId!==null&&row.data.householdId===parentId));
  if(collision||newNames.has(nameKey)){record(r,'blocked','Possible duplicate display name. Review separately and supply the exact existing native UUID if appropriate.');continue;}
  newNames.add(nameKey);record(r,'create','Create one new native record and retain its source binding.');
 }
 const counts={created:0,linked:0,existing:0,blocked:0};
 for(const row of proposals)counts[row.action==='create'?'created':row.action==='link'?'linked':row.action]++;
 const previewDigest=hash(['pet-intake-plan-v1',a.tenantId,a.userId,source.sourceDigest,proposals,
  proposals.map(r=>{const b=bound.get(r.ref);return b?[b.row.id,b.row.version,b.data,corrected.get(r.ref)??null]:null;})]);
 const view:PetImportPreview={tenantId:a.tenantId,namespace:p.namespace,sourceDigest:source.sourceDigest,previewDigest,
  rows:proposals,repeated:source.repeated,households:source.households,pets:source.pets,...counts,canCommit:counts.blocked===0&&counts.created+counts.linked>0};
 return {view,bound};
}
async function savedReceipt(tx:Tx,a:Actor,requestId:string,expected?:{sourceDigest:string;previewDigest:string}){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(!rows.length)return null;
 const [row]=rows,r=receiptSchema.safeParse(row.data);
 if(rows.length!==1||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!r.success||
  r.data.requestId!==requestId||expected&&(expected.sourceDigest!==r.data.sourceDigest||expected.previewDigest!==r.data.previewDigest))throw changed('This import reference cannot be reopened for the exact reviewed batch.');
 const d=r.data;
 let parsed:PetImportReceiptRow[];
 try{parsed=z.array(receiptRow).min(1).max(100).parse(JSON.parse(d.rowsJson));}catch{throw changed();}
 if(hash(parsed)!==d.rowsDigest||new Set(parsed.map(r=>r.ref)).size!==parsed.length||new Set(parsed.map(r=>r.nativeId)).size!==parsed.length||
  parsed.filter(r=>r.kind==='household').length!==d.households||parsed.filter(r=>r.kind==='pet').length!==d.pets||
  parsed.filter(r=>r.created).length!==d.created||parsed.filter(r=>r.newBinding&&!r.created).length!==d.linked||parsed.filter(r=>!r.newBinding).length!==d.existing||
  parsed.some(r=>r.created&&!r.newBinding||r.kind==='household'&&r.householdId!==null||r.kind==='pet'&&!parsed.some(h=>h.kind==='household'&&h.nativeId===r.householdId)))throw changed();
 const bindings=await tx.select().from(items).where(and(scope(a.tenantId,bindingKind),inArray(items.id,parsed.map(r=>r.bindingId)))).limit(101);
 if(bindings.length!==parsed.length)throw changed();
 for(const rec of parsed){
  const row=bindings.find(b=>b.id===rec.bindingId),b=bindingSchema.safeParse(row?.data);
  if(!row||row.status!=='recorded'||row.version!==1||!b.success||b.data.namespace!==d.namespace||b.data.ref!==rec.ref||
   b.data.nativeId!==rec.nativeId||b.data.kind!==rec.kind||b.data.householdId!==rec.householdId||(rec.newBinding&&row.createdByUserId!==a.userId))throw changed();
 }
 const {rowsJson:_json,rowsDigest:_digest,...rest}=d;void _json;void _digest;
 const receipt:PetImportReceipt={...rest,receiptId:row.id,rows:parsed};return receipt;
}
async function executeImport(tx:Tx,a:Actor,p:z.infer<typeof command>,source:ReturnType<typeof normalize>){
 const prior=await savedReceipt(tx,a,p.requestId,p);
 if(prior)return {tenantId:a.tenantId,receipt:prior,replayed:true};
 const {view,bound}=await plan(tx,a,p,source);
 if(view.previewDigest!==p.previewDigest||view.sourceDigest!==p.sourceDigest||!view.canCommit)throw changed('The exact reviewed batch is stale, blocked or already bound. Preview again; no records changed.');
 const done=new Map<string,PetImportReceiptRow>(),rows:PetImportReceiptRow[]=[];
 let created=0,linked=0,existing=0;
 for(const r of view.rows){
  const householdId=r.kind==='pet'?done.get(r.householdRef)?.nativeId??null:null;
  if(r.kind==='pet'&&!householdId)throw changed();
  let nativeId=r.recordId,recordVersion=r.recordVersion;
  if(r.action==='create'){
   const kind=nativeKind(r.kind),contract=petContract[kind];
   const data=contract.parse(r.kind==='household'?{handoff:''}:{householdId,species:r.species,handling:''});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:typeName(r.kind),
    title:r.name,status:contract.initial,data}).returning({id:items.id,version:items.version});
   if(!saved)throw changed();nativeId=saved.id;recordVersion=saved.version;created++;
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:typeName(r.kind),
    entityId:nativeId,metadata:{moduleSlug:slug,status:'active',source:'reviewed_native_import'}});
  }else if(r.action==='link')linked++;
  else if(r.action==='existing')existing++;
  else throw changed();
  if(!nativeId||!recordVersion)throw changed();
  const priorBinding=bound.get(r.ref),newBinding=r.action!=='existing';
  let bindingId=priorBinding?.row.id??null;
  if(newBinding){
   const data=bindingSchema.parse({namespace:p.namespace,ref:r.ref,kind:r.kind,nativeId,householdId,sourceFingerprint:fingerprint(r)});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:bindingKind,
    title:'Private source binding',status:'recorded',data}).returning({id:items.id});bindingId=saved?.id??null;
  }
  if(!bindingId)throw changed();
  const receipt=receiptRow.parse({ref:r.ref,kind:r.kind,nativeId,householdId,version:recordVersion,bindingId,created:r.action==='create',newBinding});
  done.set(r.ref,receipt);rows.push(receipt);
 }
 if(created!==view.created||linked!==view.linked||existing!==view.existing)throw changed();
 const clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
 const data=receiptSchema.parse({requestId:p.requestId,namespace:p.namespace,sourceDigest:view.sourceDigest,previewDigest:view.previewDigest,
  recordedAt:clock.rows[0]?.at,households:view.households,pets:view.pets,repeated:view.repeated,created,linked,existing,rowsJson:JSON.stringify(rows),rowsDigest:hash(rows)});
 const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:receiptKind,
  title:'Reviewed household and pet intake receipt',status:'recorded',data}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_native_import_recorded',entityType:receiptKind,
  entityId:saved.id,metadata:{moduleSlug:slug,created,linked,existing,requestId:p.requestId}});
 const receipt=await savedReceipt(tx,a,p.requestId,p);if(!receipt)throw changed();
 return {tenantId:a.tenantId,receipt,replayed:false};
}
export function registerPetNativeImport(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,
 lock:(tx:Tx,tenant:string)=>Promise<void>,guardCorrection:CorrectionGuard){
 const options={preHandler:guards,bodyLimit:393216,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;
  if(!canManage(request)||!c||c.viaPlatformRole||c.status!=='active'||!c.membershipRole||!['owner','admin','member'].includes(c.membershipRole)||
   !r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw new Refusal(403,'A current signed Pet manager is required.');
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the bounded source, exact reference, totals and confirmation.'});
  return reply.code(503).send({error:'Could not verify the exact intake. Reopen its receipt before retrying.'});
 }

 async function reversalState(tx:Tx,a:Actor,importRequestId:string){
  const original=await savedReceipt(tx,a,importRequestId);if(!original)throw missing();
  if(!original.rows.length||original.rows.length>100||original.rows.some(r=>!r.created||!r.newBinding||r.version!==1))throw changed('Only an entirely newly created, unused import cohort can be withdrawn. Linked or already bound records stay unchanged.');
  const all=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug))).limit(5001).for('share');if(all.length>5000)throw changed('Native records exceed bounded dependency review.');
  const events=all.filter(x=>x.itemType===reversalKind&&x.data.importRequestId===importRequestId);
  if(events.length>2||new Set(events.map(x=>x.data.action)).size!==events.length||new Set(events.map(x=>x.data.commandId)).size!==events.length)throw changed();
  const parsed=events.map(row=>{const d=reversalData.safeParse(row.data);if(row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!d.success||d.data.importReceiptId!==original.receiptId)throw changed();const facts=z.array(reversalFact).min(1).max(100).parse(JSON.parse(d.data.entriesJson));if(hash(facts)!==d.data.entriesDigest||facts.length!==original.rows.length||facts.some((f,i)=>f.nativeId!==original.rows[i].nativeId||f.bindingId!==original.rows[i].bindingId||f.kind!==original.rows[i].kind||f.fromVersion!==(d.data.action==='withdraw'?1:2)||f.toVersion!==f.fromVersion+1))throw changed();return {row,d:d.data,facts};});
  const withdrawal=parsed.find(x=>x.d.action==='withdraw'),restoration=parsed.find(x=>x.d.action==='restore');
  if(withdrawal&&withdrawal.d.priorId!==null||restoration&&(!withdrawal||restoration.d.priorId!==withdrawal.row.id||restoration.d.recordedAt<withdrawal.d.recordedAt))throw changed();
  return {original,all,withdrawal,restoration};
 }
 async function reversalPlan(tx:Tx,a:Actor,p:z.infer<typeof reversalBase>){
  const {original,all,withdrawal,restoration}=await reversalState(tx,a,p.importRequestId);
  if(p.action==='withdraw'&&withdrawal||p.action==='restore'&&(!withdrawal||restoration))throw changed('This exact import is not at the requested reversal stage. Reopen the original recorded command.');
  const byId=new Map(all.map(r=>[r.id,r])),rows:Item[]=[],allowed=new Set([original.receiptId,...original.rows.flatMap(r=>[r.nativeId,r.bindingId]),...(withdrawal?[withdrawal.row.id]:[])]);
  const refs=[original.receiptId,original.requestId,...original.rows.flatMap(r=>[r.nativeId,r.bindingId])];
  if(all.some(x=>!allowed.has(x.id)&&refs.some(v=>JSON.stringify(x.data).toLowerCase().includes(v.toLowerCase()))))throw changed('Later or linked appointment, clearance, payment, grant, correction or other operational evidence exists. This cohort cannot be withdrawn or restored here.');
  for(const r of original.rows){
   const current=byId.get(r.nativeId),b=byId.get(r.bindingId),binding=bindingSchema.safeParse(b?.data),expectedVersion=p.action==='withdraw'?1:2;
   if(!current||current.itemType!==typeName(r.kind)||current.createdByUserId!==a.userId||current.status!=='active'||current.version!==expectedVersion||p.action==='withdraw'&&current.deletedAt||p.action==='restore'&&(!current.deletedAt||current.deletedAt.toISOString()!==withdrawal!.d.recordedAt)||!b||b.deletedAt||b.createdByUserId!==a.userId||!binding.success)throw changed('A native row or its source binding changed after the original import.');
   const name=safeName.parse(current.title),sp=species.parse(r.kind==='pet'?current.data.species:''),houseRef=r.kind==='pet'?original.rows.find(h=>h.kind==='household'&&h.nativeId===r.householdId)?.ref??'':'';
   if(r.kind==='pet'&&(!houseRef||current.data.householdId!==r.householdId||current.data.handling!=='')||r.kind==='household'&&current.data.handoff!==''||binding.data.sourceFingerprint!==fingerprint({line:0,kind:r.kind,ref:r.ref,householdRef:houseRef,name,species:sp,nativeId:null}))throw changed('The original empty intake source identity or private operational fields changed.');
   const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,a.tenantId),eq(activityFeed.entityId,r.nativeId))).limit(4);
   if(audit.length!==expectedVersion||audit.filter(e=>e.action===slug+'_industry_created'&&e.userId===a.userId&&e.metadata?.source==='reviewed_native_import').length!==1||p.action==='restore'&&audit.filter(e=>e.action===slug+'_industry_updated'&&e.userId===a.userId&&e.metadata?.source==='reviewed_import_withdrawal'&&e.metadata?.version===2).length!==1)throw changed('Later native audit evidence exists.');
   if(p.action==='restore'&&all.some(x=>!x.deletedAt&&!allowed.has(x.id)&&x.itemType===typeName(r.kind)&&collisionName(x.title)===collisionName(current.title)&&(r.kind==='household'||x.data.householdId===r.householdId)))throw changed('A current native display-name collision must be reviewed before restoring.');
   rows.push(current);
  }
  const entries=original.rows.map(r=>({nativeId:r.nativeId,bindingId:r.bindingId,kind:r.kind,fromVersion:p.action==='withdraw'?1:2,toVersion:p.action==='withdraw'?2:3}));
  const reviewDigest=hash(['pet-unused-import-reversal-v1',a.tenantId,a.userId,p.importRequestId,p.action,original.receiptId,withdrawal?.row.id??null,entries,rows.map(r=>[r.id,r.version,r.status,r.title,r.data,r.deletedAt])]);
  return {rows,entries,priorId:withdrawal?.row.id??null,view:{tenantId:a.tenantId,...p,importReceiptId:original.receiptId,reviewDigest,entries,households:original.households,pets:original.pets}};
 }
 async function reversalReceipt(tx:Tx,a:Actor,commandId:string){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,reversalKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
  if(!found.length)return null;const r=found[0],d=reversalData.safeParse(r.data);if(found.length!==1||!d.success||r.deletedAt||r.createdByUserId!==a.userId)throw changed();
  const s=await reversalState(tx,a,d.data.importRequestId),event=d.data.action==='withdraw'?s.withdrawal:s.restoration;if(!event||event.row.id!==r.id)throw changed();
  const byId=new Map(s.all.map(x=>[x.id,x]));
  for(const f of event.facts){const row=byId.get(f.nativeId);if(!row||row.version<f.toVersion||row.version===f.toVersion&&(row.status!=='active'||(d.data.action==='withdraw'?row.deletedAt?.toISOString()!==d.data.recordedAt:!!row.deletedAt)))throw changed();}
  return {id:r.id,importRequestId:d.data.importRequestId,importReceiptId:d.data.importReceiptId,action:d.data.action,commandId,reviewDigest:d.data.reviewDigest,recordedAt:d.data.recordedAt,entries:event.facts};
 }
 app.get(path+'/reversal/state',options,async(req,reply)=>{try{const a=actor(req),p=z.object({importRequestId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const s=await reversalState(tx,a,p.importRequestId);return {tenantId:a.tenantId,importRequestId:p.importRequestId,importReceiptId:s.original.receiptId,state:s.restoration?'restored':s.withdrawal?'withdrawn':'original'};});}catch(e){return fail(reply,e);}});
 app.post(path+'/reversal/preview',options,async(req,reply)=>{try{const a=actor(req),p=reversalBase.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await reversalPlan(tx,a,p)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/reversal/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await reversalReceipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/reversal',options,async(req,reply)=>{try{const a=actor(req),p=reversalCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const old=await reversalReceipt(tx,a,p.commandId);if(old){if(old.action!==p.action||old.importRequestId!==p.importRequestId||old.reviewDigest!==p.reviewDigest)throw changed();return {tenantId:a.tenantId,receipt:old};}
  const e=await reversalPlan(tx,a,p);if(e.view.reviewDigest!==p.reviewDigest)throw changed();
  const clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`),at=z.string().datetime().parse(clock.rows[0]?.at);
  // Withdraw children before parents; restore parents before children. No hard delete or binding removal.
  const ordered=[...e.rows].sort((x,y)=>p.action==='withdraw'?Number(x.itemType.endsWith('household'))-Number(y.itemType.endsWith('household')):Number(y.itemType.endsWith('household'))-Number(x.itemType.endsWith('household')));
  for(const row of ordered){const [saved]=await tx.update(items).set({deletedAt:p.action==='withdraw'?new Date(at):null,version:row.version+1,updatedAt:new Date(at)}).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'active'),p.action==='withdraw'?isNull(items.deletedAt):eq(items.deletedAt,row.deletedAt!))).returning();if(!saved)throw changed();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,status:'active',version:saved.version,source:p.action==='withdraw'?'reviewed_import_withdrawal':'reviewed_import_restoration'}});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:reversalKind,status:'recorded',title:'Private reviewed unused intake reversal',createdByUserId:a.userId,data:reversalData.parse({importRequestId:p.importRequestId,action:p.action,commandId:p.commandId,reviewDigest:p.reviewDigest,importReceiptId:e.view.importReceiptId,entriesJson:JSON.stringify(e.entries),entriesDigest:hash(e.entries),recordedAt:at,priorId:p.action==='restore'?e.priorId:null})});
  return {tenantId:a.tenantId,receipt:await reversalReceipt(tx,a,p.commandId)};
 });}catch(e){return fail(reply,e);}});
 async function correctionPlan(tx:Tx,a:Actor,p:z.infer<typeof correctionInput>){
  const original=await savedReceipt(tx,a,p.importRequestId);if(!original)throw missing();
  const r=original.rows.find(x=>x.nativeId===p.nativeId);if(!r||!r.created||!r.newBinding||r.version!==1)throw changed('Only a native record newly created by this original import can be corrected here.');
  const all=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug))).limit(5001).for('share');
  if(all.length>5000)throw changed('Native records exceed bounded dependency review; use individual authorized correction.');
  const byId=new Map(all.map(x=>[x.id,x])),current=byId.get(r.nativeId),binding=byId.get(r.bindingId),b=bindingSchema.safeParse(binding?.data);
  if(!current||current.deletedAt||current.itemType!==typeName(r.kind)||current.status!=='active'||current.version!==r.version||current.createdByUserId!==a.userId||
   !binding||binding.deletedAt||binding.createdByUserId!==a.userId||!b.success||b.data.nativeId!==r.nativeId||b.data.ref!==r.ref||b.data.namespace!==original.namespace||b.data.kind!==r.kind||
   all.some(x=>x.itemType===correctionKind&&x.data.bindingId===r.bindingId))throw changed('The original native row, source binding or correction history changed.');
  const oldName=safeName.parse(current.title),oldSpecies=species.parse(r.kind==='household'?'':current.data.species),householdRef=r.kind==='pet'?original.rows.find(x=>x.kind==='household'&&x.nativeId===r.householdId)?.ref??'':'';
  if(r.kind==='pet'&&(!householdRef||current.data.householdId!==r.householdId||p.correctedSpecies==='')||r.kind==='household'&&p.correctedSpecies!=='')throw changed('Keep the exact original household relationship and a valid species.');
  const oldFingerprint=fingerprint({line:0,kind:r.kind,ref:r.ref,householdRef,name:oldName,species:oldSpecies,nativeId:null});
  if(oldFingerprint!==b.data.sourceFingerprint)throw changed('Current native identity no longer matches the original bound source.');
  const nameChanged=p.correctedName!==oldName,speciesChanged=p.correctedSpecies!==oldSpecies;
  if(!nameChanged&&!speciesChanged||p.reason!==(nameChanged&&speciesChanged?'source_name_and_species_error':nameChanged?'source_name_error':'source_species_error'))throw changed('Choose actual changed display name/species and matching correction reason.');
  // Only the original empty intake cohort is excepted from dependency scanning. Any later use, receipt, credit, appointment, grant, or separate binding blocks correction.
  const cohort=r.kind==='household'?original.rows.filter(x=>x.kind==='pet'&&x.householdId===r.nativeId):[];
  if(cohort.some(x=>!x.created||!x.newBinding||!byId.get(x.nativeId)||byId.get(x.nativeId)!.deletedAt||byId.get(x.nativeId)!.status!=='active'||
   byId.get(x.nativeId)!.version!==x.version||byId.get(x.nativeId)!.data.householdId!==r.nativeId))throw changed('Household contains a changed or separately linked pet; review separately.');
  const protectedIds=[r.nativeId,...cohort.map(x=>x.nativeId)],allowed=new Set([original.receiptId,r.nativeId,r.bindingId,...cohort.flatMap(x=>[x.nativeId,x.bindingId])]);
  const deps=all.filter(x=>!allowed.has(x.id)&&protectedIds.some(v=>JSON.stringify(x.data).toLowerCase().includes(v.toLowerCase())));
  if(deps.length)throw changed('The record has subsequent or linked evidence. Do not correct source identity through this unused-import workflow.');
  const duplicates=all.some(x=>x.id!==current.id&&x.itemType===typeName(r.kind)&&!x.deletedAt&&collisionName(x.title)===collisionName(p.correctedName)&&
   (r.kind==='household'||x.data.householdId===r.householdId));
  if(duplicates)throw changed('The corrected display name may collide with another native record. Review actual identity separately.');
  const currentData=r.kind==='household'?petContract.household.parse(current.data):petContract.pet_profile.parse(current.data);
  const nextData=r.kind==='household'?currentData:petContract.pet_profile.parse({...currentData,species:p.correctedSpecies});
  const newFingerprint=fingerprint({line:0,kind:r.kind,ref:r.ref,householdRef,name:p.correctedName,species:p.correctedSpecies,nativeId:null});
  const view={tenantId:a.tenantId,...p,namespace:original.namespace,ref:r.ref,kind:r.kind,householdRef,bindingId:r.bindingId,receiptId:original.receiptId,
   originalVersion:r.version,newVersion:r.version+1,oldName,oldSpecies,oldFingerprint,newFingerprint,retainedPets:cohort.length};
  const reviewDigest=hash(['pet-import-source-correction-v1',a.userId,view,current,binding,cohort.map(x=>byId.get(x.nativeId)),Object.entries(nextData)]);
  return {view:{...view,reviewDigest},current,nextData};
 }
 async function correctionReceipt(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof correctionCommand>){
  const rows=await tx.select().from(items).where(and(scope(a.tenantId,correctionKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
  if(!rows.length)return null;const [r]=rows,c=correctionSchema.safeParse(r.data);
  if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId||!c.success||expected&&Object.keys(expected).filter(k=>k!=='confirmed').some(k=>expected[k as keyof typeof expected]!==c.data[k as keyof typeof c.data]))throw changed();
  const d=c.data,original=await savedReceipt(tx,a,d.importRequestId);
  if(!original||original.receiptId!==d.receiptId||!original.rows.some(x=>x.nativeId===d.nativeId&&x.created&&x.bindingId===d.bindingId))throw changed();
  const [n]=await tx.select().from(items).where(and(scope(a.tenantId,typeName(d.kind)),eq(items.id,d.nativeId))).limit(1);
  if(!n||n.version<d.newVersion||n.version===d.newVersion&&(n.title!==d.correctedName||(d.kind==='pet'&&n.data.species!==d.correctedSpecies)))throw changed();
  return {correctionReceiptId:r.id,...d,currentVersion:n.version,currentName:n.title,currentSpecies:d.kind==='pet'?n.data.species:''};
 }
 app.post(path+'/correction/preview',options,async(req,reply)=>{try{const a=actor(req),p=correctionInput.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await correctionPlan(tx,a,p)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/correction/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await correctionReceipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/correction',options,async(req,reply)=>{try{const a=actor(req),p=correctionCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const old=await correctionReceipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const {commandId,reviewDigest,confirmed,...source}=p;void confirmed;
  const e=await correctionPlan(tx,a,source);if(e.view.reviewDigest!==reviewDigest)throw changed();
  await guardCorrection(tx,a.tenantId,a.userId,nativeKind(e.view.kind),{status:'active',data:e.nextData},e.current);
  const [updated]=await tx.update(items).set({title:p.correctedName,data:e.nextData,version:e.current.version+1,updatedAt:new Date()})
   .where(and(scope(a.tenantId,typeName(e.view.kind)),eq(items.id,e.current.id),eq(items.version,e.current.version),eq(items.status,'active'))).returning();
  if(!updated)throw changed();
  const {tenantId:_tenant,retainedPets:_pets,...review}=e.view;void _tenant;void _pets;
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:correctionKind,status:'recorded',title:'Private corrected native intake source identity',createdByUserId:a.userId,
   data:correctionSchema.parse({...review,commandId,recordedAt:new Date().toISOString()})});
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:updated.itemType,entityId:updated.id,metadata:{moduleSlug:slug,from:'active',status:'active',version:updated.version,source:'reviewed_import_correction',reason:p.reason}});
  return {tenantId:a.tenantId,receipt:await correctionReceipt(tx,a,commandId,p)};
 });}catch(e){return fail(reply,e);}});
 async function creditPlan(tx:Tx,a:Actor,p:z.infer<typeof creditInput>):Promise<CreditReview>{
  const original=await savedReceipt(tx,a,p.importRequestId);if(!original)throw missing();
  const clock=await tx.execute<{day:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day`);
  if(p.asOf!==clock.rows[0]?.day)throw changed('Use the current UTC reconciliation date; historical opening balances require a separate period review.');
  let parsed:ReturnType<typeof parsePetCreditReview>;
  try{parsed=parsePetCreditReview(p.csv);}catch(e){throw new Refusal(400,e instanceof Error?e.message:'Invalid credit source.');}
  if(parsed.total!==p.expectedCredits)throw changed('Independent source credit total differs; correct the source before reviewing.');
  // Include tombstones and private bindings/receipts, not just visible active roster.
  // Bound this full native scope and refuse incomplete dependency conclusions.
  const all=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug))).limit(5001).for('share');
  if(all.length>5000)throw changed('Roster exceeds bounded dependency review. Review individual native records instead.');
  const byId=new Map(all.map(row=>[row.id,row]));
  const binding=new Map<string,Binding>();
  for(const row of all.filter(row=>row.itemType===bindingKind&&!row.deletedAt&&row.data.namespace===original.namespace)){
   const b=bindingSchema.safeParse(row.data);
   if(!b.success||row.status!=='recorded'||row.version!==1||binding.has(b.data.ref))throw changed('Source bindings require separate review.');
   binding.set(b.data.ref,b.data);
  }
  const rows:CreditRow[]=[];
  for(const row of parsed.rows){
   const h=binding.get(row.householdRef),pet=binding.get(row.petRef);
   const household=h?byId.get(h.nativeId):undefined,animal=pet?byId.get(pet.nativeId):undefined,pack=byId.get(row.packageId);
   const valid=household&&animal&&pack&&h?.kind==='household'&&pet?.kind==='pet'&&pet.householdId===household.id&&
    !household.deletedAt&&!animal.deletedAt&&!pack.deletedAt&&household.itemType===typeName('household')&&animal.itemType===typeName('pet')&&
    household.status==='active'&&animal.status==='active'&&animal.data.householdId===household.id&&
    pack.itemType==='industry_v1:visit_package'&&pack.status==='issued'&&pack.data.petId===animal.id&&pack.data.serviceType===row.service&&
    pack.data.validFrom===row.validFrom&&pack.data.validThrough===row.validThrough&&row.validFrom<=p.asOf&&row.validThrough>=p.asOf;
   const result:CreditRow={...row,householdId:valid?household!.id:null,petId:valid?animal!.id:null,packageVersion:valid?pack!.version:null,
    nativeUnits:null,delta:null,state:'unverified',reason:'No exact active mapped household, pet and dated native package with matching service terms.'};
   if(valid){
    const proof=await readPetPackageReconciliation(tx,a.tenantId,pack!.id,pack!.version,p.asOf,p.asOf);
    if(proof.state==='checked'&&proof.complete&&proof.currentUnallocated!==null){
     result.nativeUnits=proof.currentUnallocated;result.delta=row.units-proof.currentUnallocated;result.state=result.delta===0?'matched':'discrepancy';
     result.reason=result.delta===0?'Exact current unallocated credit units match.':'Source minus current native unallocated units; investigate before any separate authorized correction.';
    }else result.reason='Native booking/credit audit chain incomplete; do not infer a balance.';
   }
   rows.push(result);
  }
  // Conservative identifier scan includes scalar values, serialized ID arrays and
  // historical receipts. References may be transitive through dependent objects.
  // No native deletion authority is implied, even with no visible dependencies.
  const reversal:ReversalRow[]=original.rows.map(r=>{
   const n=byId.get(r.nativeId);
   const deps=all.filter(x=>x.id!==r.nativeId&&x.id!==original.receiptId&&x.id!==r.bindingId&&
    JSON.stringify(x.data).toLowerCase().includes(r.nativeId.toLowerCase())).sort((a,b)=>a.id.localeCompare(b.id));
   if(deps.length>30)throw changed('An imported record has more than 30 retained dependencies; review individually.');
   return {ref:r.ref,nativeId:r.nativeId,kind:r.kind,created:r.created,originalVersion:r.version,currentVersion:n&&!n.deletedAt?n.version:null,
    state:!r.created?'retain_existing':!n||n.deletedAt?'missing':deps.length?'review_dependencies':'manual_review',
    dependencies:deps.map(d=>({id:d.id,kind:d.itemType,status:d.deletedAt?'deleted':d.status,version:d.version}))};
  });
  const sourceDigest=hash(['pet-credit-review-source-v1',original.receiptId,original.sourceDigest,p]);
  const verifiedRows=rows.filter(r=>r.nativeUnits!==null).length;
  const base={tenantId:a.tenantId,namespace:original.namespace,importRequestId:p.importRequestId,asOf:p.asOf,sourceDigest,sourceTotal:parsed.total,
   nativeTotal:verifiedRows===rows.length?rows.reduce((n,r)=>n+(r.nativeUnits??0),0):null,verifiedRows,repeated:parsed.repeated,rows,reversal};
  // Pin exact current native versions and full relevant dependency versions;
  // do not expose unrelated private content in the receipt.
  const linked=all.filter(n=>rows.some(r=>[r.householdId,r.petId,r.packageId].includes(n.id)||n.data.packageId===r.packageId)||
   reversal.some(r=>r.nativeId===n.id||r.dependencies.some(d=>d.id===n.id))||
   n.itemType===bindingKind&&n.data.namespace===original.namespace).sort((x,y)=>x.id.localeCompare(y.id));
  const previewDigest=hash(['pet-credit-review-v1',a.userId,base,linked.map(x=>[x.id,x.version,x.status,x.deletedAt,x.data])]);
  return {...base,previewDigest};
 }
 async function creditReceipt(tx:Tx,a:Actor,requestId:string,expected?:{sourceDigest:string;previewDigest:string}):Promise<CreditReviewReceipt|null>{
  const found=await tx.select().from(items).where(and(scope(a.tenantId,creditReviewKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
  if(!found.length)return null;
  const [row]=found,body=row.data;
  if(found.length!==1||row.createdByUserId!==a.userId||row.version!==1||row.status!=='recorded'||typeof body.reviewJson!=='string'||
   typeof body.recordedAt!=='string'||body.requestId!==requestId)throw changed('The exact actor-bound review cannot be reopened.');
  const view=JSON.parse(body.reviewJson) as CreditReview;
  if(hash(view)!==body.reviewDigest||view.tenantId!==a.tenantId||expected&&(view.sourceDigest!==expected.sourceDigest||view.previewDigest!==expected.previewDigest))throw changed();
  return {...view,requestId,receiptId:row.id,recordedAt:body.recordedAt};
 }

 // Migrate only independently reconciled, positive outstanding SERVICE units.
 // There are no amount, payment, adjustment, refund, or card fields. Existing
 // packages (even undated or historical) require the normal reconciliation
 // desk, not an automatic replacement or balance override.
 async function openingPlan(tx:Tx,a:Actor,p:z.infer<typeof openingInput>){
  const original=await savedReceipt(tx,a,p.importRequestId);if(!original)throw missing();
  const clock=await tx.execute<{day:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day`);
  if(clock.rows[0]?.day!==p.asOf||p.rows.reduce((n,r)=>n+r.units,0)!==p.expectedCredits||
    new Set(p.rows.map(r=>r.sourceRef)).size!==p.rows.length||new Set(p.rows.map(r=>r.petRef+':'+r.service)).size!==p.rows.length)throw changed('Use current UTC date, independent deduplicated totals and unique source references and pet/service pairs.');
  const rows=[];
  for(const r of p.rows){
   if(r.validFrom!==p.asOf||r.validThrough<r.validFrom||(Date.parse(r.validThrough)-Date.parse(r.validFrom))/86400000>365)throw changed('Opening service units must start on the reconciliation date with an explicit bounded expiry.');
   const h=original.rows.find(x=>x.kind==='household'&&x.ref===r.householdRef),pet=original.rows.find(x=>x.kind==='pet'&&x.ref===r.petRef);
   if(!h||!pet||pet.householdId!==h.nativeId)throw changed('Use an exact previously mapped household and pet association.');
   const [home]=await tx.select().from(items).where(and(scope(a.tenantId,'industry_v1:household'),eq(items.id,h.nativeId),eq(items.status,'active'))).limit(1).for('share');
   const [animal]=await tx.select().from(items).where(and(scope(a.tenantId,'industry_v1:pet_profile'),eq(items.id,pet.nativeId),eq(items.status,'active'))).limit(1).for('share');
   if(!home||!animal||animal.data.householdId!==home.id)throw changed();
   const prior=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),
     eq(items.itemType,'industry_v1:visit_package'),sql`${items.data}->>'petId'=${animal.id} AND (${items.data}->>'serviceType' IS NULL OR ${items.data}->>'serviceType'=${r.service})`)).limit(1);
   const bound=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,openingKind),
     sql`${items.data}->>'namespace'=${original.namespace} AND (${items.data}->>'refsJson')::jsonb ? ${r.sourceRef}`)).limit(1);
   if(prior.length||bound.length)throw changed('Already-issued, ambiguous or previously migrated opening service units cannot be issued again.');
   const data=petContract.visit_package.parse({petId:animal.id,credits:r.units,noShowPolicy:r.noShowPolicy,serviceType:r.service,validFrom:r.validFrom,validThrough:r.validThrough});
   rows.push({...r,householdId:home.id,householdVersion:home.version,petId:animal.id,petVersion:animal.version,petLabel:animal.title,data});
  }
  const reviewDigest=hash(['pet-opening-issue-v1',a.tenantId,a.userId,original.receiptId,original.namespace,p,rows]);
  return {namespace:original.namespace,rows,reviewDigest};
 }
 async function openingReceipt(tx:Tx,a:Actor,commandId:string){
  const rows=await tx.select().from(items).where(and(scope(a.tenantId,openingKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
  if(!rows.length)return null;const row=rows[0];if(rows.length!==1||row.createdByUserId!==a.userId||row.status!=='recorded'||row.version!==1||typeof row.data.resultJson!=='string'||hash(row.data.resultJson)!==row.data.resultDigest)throw changed();
  return {id:row.id,reviewDigest:row.data.reviewDigest,sourceHash:row.data.sourceHash,total:row.data.total,issued:JSON.parse(row.data.resultJson)};
 }
 app.post(path+'/opening/preview',options,async(req,reply)=>{try{const a=actor(req),p=openingInput.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const v=await openingPlan(tx,a,p);return {tenantId:a.tenantId,reviewDigest:v.reviewDigest,total:p.expectedCredits,rows:v.rows.map(({data,...r})=>r)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/opening/issue',options,async(req,reply)=>{try{const a=actor(req),{commandId,reviewDigest,confirmed:_,...p}=openingCommand.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const sourceHash=hash(p),prior=await openingReceipt(tx,a,commandId);if(prior){if(prior.reviewDigest!==reviewDigest||prior.sourceHash!==sourceHash)throw changed();return {tenantId:a.tenantId,receipt:prior};}
  const v=await openingPlan(tx,a,p);if(v.reviewDigest!==reviewDigest)throw changed();const issued=[];
  for(const r of v.rows){
   const [pack]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:visit_package',status:'issued',title:'Migrated opening service units · '+r.sourceRef,createdByUserId:a.userId,data:r.data}).returning();
   if(!pack)throw changed();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:pack.itemType,entityId:pack.id,createdAt:pack.createdAt,metadata:{moduleSlug:slug,status:'issued',source:'explicit_opening_service_unit_migration'}});
   issued.push({sourceRef:r.sourceRef,packageId:pack.id,petId:r.petId,service:r.service,units:r.units,validFrom:r.validFrom,validThrough:r.validThrough});
  }
  const resultJson=JSON.stringify(issued);await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:openingKind,status:'recorded',title:'Reconciled imported service credit issue',createdByUserId:a.userId,data:{namespace:v.namespace,commandId,reviewDigest,sourceHash,total:p.expectedCredits,refsJson:JSON.stringify(p.rows.map(r=>r.sourceRef)),resultJson,resultDigest:hash(resultJson)}});
  return {tenantId:a.tenantId,receipt:await openingReceipt(tx,a,commandId)};
 });}catch(e){return fail(reply,e);}});
 app.get(path+'/opening/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await openingReceipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/credits/preview',options,async(request,reply)=>{
  try{const a=actor(request),p=creditInput.parse(request.body);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return creditPlan(tx,a,p);});
  }catch(e){return fail(reply,e);}
 });
 app.post(path+'/credits/record',options,async(request,reply)=>{
  try{const a=actor(request),p=creditCommand.parse(request.body);
   const result=await db.transaction(async tx=>{
    await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
    const {requestId,sourceDigest,previewDigest,confirmed,...source}=p;void confirmed;
    const original=await savedReceipt(tx,a,source.importRequestId);if(!original||hash(['pet-credit-review-source-v1',original.receiptId,original.sourceDigest,source])!==sourceDigest)throw changed();
    const prior=await creditReceipt(tx,a,p.requestId,p);if(prior)return {receipt:prior,replayed:true};
    const view=await creditPlan(tx,a,source);
    if(view.sourceDigest!==sourceDigest||view.previewDigest!==previewDigest)throw changed('Current source, balances or imported record dependencies changed; preview again.');
    const clock=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:creditReviewKind,
     title:'Opening credit and intake correction review (no posting)',status:'recorded',data:{requestId,recordedAt:clock.rows[0]?.at??'',reviewJson:JSON.stringify(view),reviewDigest:hash(view)}}).returning({id:items.id});
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_credit_migration_review_recorded',entityType:creditReviewKind,entityId:row.id,metadata:{moduleSlug:slug,requestId,reviewOnly:true}});
    const receipt=await creditReceipt(tx,a,requestId,p);if(!receipt)throw changed();return {receipt,replayed:false};
   });
   return reply.code(result.replayed?200:201).send({tenantId:a.tenantId,...result});
  }catch(e){return fail(reply,e);}
 });
 app.get(path+'/credits/receipt',options,async(request,reply)=>{
  try{const a=actor(request),p=z.object({requestId:id}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
    const receipt=await creditReceipt(tx,a,p.requestId);if(!receipt)throw missing();return {tenantId:a.tenantId,receipt};});
  }catch(e){return fail(reply,e);}
 });
 app.post(path+'/preview',options,async(request,reply)=>{
  try{const a=actor(request),p=input.parse(request.body),source=normalize(p);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await plan(tx,a,p,source)).view;});
  }catch(e){return fail(reply,e);}
 });
 app.post(path+'/commit',options,async(request,reply)=>{
  try{const a=actor(request),p=command.parse(request.body),source=normalize(p);
   if(p.sourceDigest!==source.sourceDigest)throw changed();
   const result=await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return executeImport(tx,a,p,source);});
   return reply.code(result.replayed?200:201).send(result);
  }catch(e){return fail(reply,e);}
 });
 app.get(path+'/receipt',options,async(request,reply)=>{
  try{const a=actor(request),p=z.object({requestId:id}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
    const receipt=await savedReceipt(tx,a,p.requestId);if(!receipt)throw missing();return {tenantId:a.tenantId,receipt};});
  }catch(e){return fail(reply,e);}
 });
}
