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
 const proposals:PetImportPlanRow[]=[],byRef=new Map<string,PetImportPlanRow>(),selected=new Map<string,string>(),newNames=new Set<string>();
 const record=(r:PetImportSource,action:PetImportPlanRow['action'],reason:string,n?:Item)=>{
  const q:PetImportPlanRow={...r,action,reason,recordId:n?.id??null,recordVersion:n?.version??null};
  proposals.push(q);byRef.set(r.ref,q);return q;
 };
 for(const r of source.rows){
  const prior=bound.get(r.ref),parent=r.kind==='pet'?byRef.get(r.householdRef):null,parentId=parent?.recordId??null;
  if(r.kind==='pet'&&(!parent||parent.action==='blocked')){record(r,'blocked','Review the exact household row first.');continue;}
  if(prior&&(prior.data.kind!==r.kind||prior.data.sourceFingerprint!==fingerprint(r)||r.nativeId&&r.nativeId!==prior.data.nativeId)){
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
  proposals.map(r=>{const b=bound.get(r.ref);return b?[b.row.id,b.row.version,b.data]:null;})]);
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
 lock:(tx:Tx,tenant:string)=>Promise<void>){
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
