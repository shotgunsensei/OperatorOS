import type {FastifyInstance,FastifyReply} from 'fastify';
import {createHash} from 'node:crypto';
import {and,asc,desc,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';
import {enforceChurchQualificationWrite} from '../lib/industry/church-volunteer-qualification.js';
import {churchVolunteerWindow} from '@operatoros/sdk/church-volunteer-window';
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/qualification-renewal',kind='church_qualification_renewal_receipt';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v),digest=z.string().regex(/^[a-f0-9]{64}$/);
const queueInput=z.object({days:z.union([z.literal(30),z.literal(60),z.literal(90)]),volunteerId:id.nullable()}).strict();
const draft=z.object({priorId:id,priorVersion:version,volunteerId:id,volunteerVersion:version,from:day,through:day,proofRef:z.string().regex(/^QF-[A-Z0-9]{6,25}$/)}).strict();
const batchKind='church_qualification_renewal_batch';
const batchDraft=z.object({drafts:z.array(draft).min(2).max(6).refine(v=>new Set(v.map(x=>x.priorId)).size===v.length&&new Set(v.map(x=>x.proofRef)).size===v.length)}).strict();
const batchChoice=z.object({priorId:id,reviewDigest:digest,requestId:id,reviewedAdult:z.literal(true),confirmed:z.literal(true)}).strict();
const batchConfirm=batchDraft.extend({requestId:id,batchDigest:digest,choices:z.array(batchChoice).min(2).max(6).refine(v=>new Set(v.map(x=>x.priorId)).size===v.length&&new Set(v.map(x=>x.requestId)).size===v.length)}).strict();
const confirm=draft.extend({requestId:id,digest,reviewedAdult:z.literal(true),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Actor={tenantId:string;userId:string};type Draft=z.infer<typeof draft>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No authorized adult role qualification renewal is available.');
const invalid=(message:string)=>new Refusal(409,message),stale=()=>invalid('Roster, proof or upcoming duty evidence changed. Review the exact renewal again.');
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const lock=(tx:Tx,t:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
async function row(tx:Tx,t:string,k:string,key:string){return (await tx.select().from(items).where(and(...churchScope(t,k),eq(items.id,key))).limit(1))[0];}
const utcToday=()=>new Date().toISOString().slice(0,10);
const addDays=(d:string,n:number)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validProof=(r:Row)=>r.status==='verified'&&r.data.adultAttestation==='verified'&&day.safeParse(r.data.from).success&&day.safeParse(r.data.through).success&&String(r.data.from)<=String(r.data.through);
const proofKey=(r:Row)=>String(r.data.volunteerId)+'|'+String(r.data.code);
async function readProofs(tx:Tx,t:string,volunteerId:string|null,code?:string){
 const rows=await tx.select().from(items).where(and(...churchScope(t,'volunteer_qualification'),eq(items.status,'verified'),volunteerId?sql`${items.data}->>'volunteerId'=${volunteerId}`:undefined,code?sql`${items.data}->>'code'=${code}`:undefined)).orderBy(desc(sql`${items.data}->>'through'`),asc(items.id)).limit(1001);
 if(rows.length>1000)throw invalid('Too many proof records to review safely. Select one adult roster entry.');
 if(rows.some(r=>!validProof(r)))throw invalid('A stored adult proof has invalid evidence. Review it in the existing qualification history.');
 return rows;
}
async function queue(tx:Tx,t:string,input:z.infer<typeof queueInput>){
 const today=utcToday(),through=addDays(today,input.days);
 const people=await tx.select().from(items).where(and(...churchScope(t,'volunteer'),eq(items.status,'active'),input.volunteerId?eq(items.id,input.volunteerId):undefined)).limit(1001);
 if(people.length>1000)throw invalid('Too many active adults to review safely. Select one adult roster entry.');
 const roster=new Map(people.map(p=>[p.id,p]));const proofs=await readProofs(tx,t,input.volunteerId),groups=new Map<string,Row[]>();
 for(const p of proofs){if(!roster.has(String(p.data.volunteerId)))continue;const key=proofKey(p);groups.set(key,[...(groups.get(key)??[]),p]);}
 const due=[];for(const records of groups.values()){
  const latest=records[0],person=roster.get(String(latest.data.volunteerId))!,end=String(latest.data.through);
  if(end>through)continue;
  due.push({priorId:latest.id,priorVersion:latest.version,volunteerId:person.id,volunteerVersion:person.version,name:person.title,code:String(latest.data.code),from:String(latest.data.from),through:end,status:end<today?'expired':'due',ambiguous:records.filter(r=>r.data.through===latest.data.through).length>1});
 }
 return {today,through,days:input.days,volunteerId:input.volunteerId,entries:due.sort((a,b)=>a.through.localeCompare(b.through)||a.name.localeCompare(b.name)||a.code.localeCompare(b.code))};
}
async function review(tx:Tx,a:Actor,d:Draft){
 const t=a.tenantId,prior=await row(tx,t,'volunteer_qualification',d.priorId),person=await row(tx,t,'volunteer',d.volunteerId);
 if(!prior||!person||prior.data.volunteerId!==person.id)throw missing();
 if(!validProof(prior)||prior.version!==d.priorVersion||person.version!==d.volunteerVersion||person.status!=='active')throw stale();
 const code=String(prior.data.code),proofs=await readProofs(tx,t,person.id,code),latest=proofs[0];
 if(latest?.id!==prior.id||proofs.filter(p=>p.data.through===prior.data.through).length!==1)throw invalid('The selected proof is not the unique latest verified reference. Review current proof history.');
 if(d.through<=String(prior.data.through)||d.through<utcToday()||d.from<String(prior.data.from)||d.proofRef===prior.data.proofRef)throw invalid('Use a distinct newly reviewed reference and dates extending the latest proof. Prior history stays unchanged.');
 let data;try{data=churchContract.volunteer_qualification.parse({volunteerId:person.id,code,from:d.from,through:d.through,proofRef:d.proofRef,adultAttestation:'verified'});churchContract.volunteer_qualification.validateState({status:'verified',data},undefined);}catch{throw invalid('Choose valid operational proof dates, one through 366 inclusive days.');}
 await enforceChurchQualificationWrite({tx,tenantId:t,slug,kind:'volunteer_qualification',next:{status:'verified',data},canManage:true,badState:invalid,notFound:missing,managerRequired:missing});
 const slots=await tx.select().from(items).where(and(...churchScope(t,'coverage'),inArray(items.status,['assigned','confirmed']),sql`${items.data}->>'volunteerId'=${person.id}`,sql`${items.data}->>'qualificationCode'=${code}`)).orderBy(asc(items.id)).limit(501);
 if(slots.length>500)throw invalid('Too many assigned role records for a complete renewal review.');
 const impacted=[];
 for(const slot of slots){const service=await row(tx,t,'service',String(slot.data.serviceId));if(!service||service.status!=='planned'||String(service.data.date)<addDays(utcToday(),-1))continue;
  const campus=service.data.recurringCampusId?await row(tx,t,'church_campus',String(service.data.recurringCampusId)):null;
  const window=campus?.status==='active'&&typeof campus.data.timeZone==='string'?churchVolunteerWindow(service.data,campus.data.timeZone):null;
  if(window&&window.instant<=Date.now())continue;
  const valid=!!window?.knownZone&&!!window.duration;
  const before=valid&&proofs.some(p=>String(p.data.from)<=window!.from&&String(p.data.through)>=window!.through);
  const after=valid&&(before||d.from<=window!.from&&d.through>=window!.through);
  impacted.push({serviceId:service.id,serviceVersion:service.version,coverageId:slot.id,coverageVersion:slot.version,role:slot.title,service:service.title,campus:campus?.title??'Campus clock unavailable',campusVersion:campus?.version??null,date:String(service.data.date),from:window?.from??null,through:window?.through??null,status:slot.status,state:!valid?'window-unverified':before?'already-covered':after?'covered-by-renewal':'still-uncovered'});
  if(impacted.length>100)throw invalid('Too many upcoming service roles for a complete renewal impact review.');
 }
 const facts={priorId:prior.id,priorVersion:prior.version,volunteerId:person.id,volunteerVersion:person.version,name:person.title,code,oldFrom:String(prior.data.from),oldThrough:String(prior.data.through),from:d.from,through:d.through,proofRef:d.proofRef,gap:d.from>addDays(String(prior.data.through),1)?{from:addDays(String(prior.data.through),1),through:addDays(d.from,-1)}:null,impacted};
 return {facts,data,digest:hash([a.tenantId,a.userId,facts,proofs.map(p=>[p.id,p.version,p.data.from,p.data.through])])};
}
const impactShape=z.object({serviceId:id,serviceVersion:version,coverageId:id,coverageVersion:version,role:z.string(),service:z.string(),campus:z.string(),campusVersion:version.nullable(),date:z.string(),from:day.nullable(),through:day.nullable(),status:z.string(),state:z.enum(['window-unverified','already-covered','covered-by-renewal','still-uncovered'])}).strict();
const stored=z.object({requestId:id,actorId:id,digest,commandHash:digest,priorId:id,priorVersion:version,volunteerId:id,volunteerVersion:version,newProofId:id,newProofVersion:version,name:z.string(),code:z.string(),oldFrom:day,oldThrough:day,from:day,through:day,gap:z.object({from:day,through:day}).strict().nullable(),impacted:z.array(impactShape).max(100),recordedAt:z.string().datetime()}).strict();
async function receipt(tx:Tx,t:string,r:Row){
 const v=stored.parse(JSON.parse(String(r.data.receipt))),p=await row(tx,t,'volunteer_qualification',v.newProofId);
 return {id:r.id,...v,currentStatus:p&&p.data.volunteerId===v.volunteerId&&p.data.code===v.code&&p.data.from===v.from&&p.data.through===v.through?p.status:'unavailable'};
}
async function find(tx:Tx,t:string,requestId:string){const rows=await tx.select().from(items).where(and(...churchScope(t,kind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
async function recordRenewal(tx:Tx,a:Actor,p:z.infer<typeof confirm>,checked:Awaited<ReturnType<typeof review>>,commandHash:string){
  const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:volunteer_qualification',title:'Verified operational role qualification renewal',status:'verified',createdByUserId:a.userId,data:checked.data}).returning();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church_qualification_renewed',entityType:saved.itemType,entityId:saved.id,metadata:{moduleSlug:slug,priorId:p.priorId}});
  const f=checked.facts,v=stored.parse({requestId:p.requestId,actorId:a.userId,digest:p.digest,commandHash,priorId:p.priorId,priorVersion:p.priorVersion,volunteerId:p.volunteerId,volunteerVersion:p.volunteerVersion,newProofId:saved.id,newProofVersion:saved.version,name:f.name,code:f.code,oldFrom:f.oldFrom,oldThrough:f.oldThrough,from:f.from,through:f.through,gap:f.gap,impacted:f.impacted,recordedAt:new Date().toISOString()});
  const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+kind,title:'Reviewed operational qualification renewal',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,receipt:JSON.stringify(v)}}).returning();
  return receipt(tx,a.tenantId,r);
}

type BatchDraft=z.infer<typeof batchDraft>;
const batchStored=z.object({requestId:id,actorId:id,batchDigest:digest,commandDigest:digest,entries:z.array(z.object({priorId:id,reviewDigest:digest,requestId:id}).strict()).min(2).max(6)}).strict();
async function batchReview(tx:Tx,a:Actor,d:BatchDraft){
 const drafts=[...d.drafts].sort((x,y)=>x.priorId.localeCompare(y.priorId)),rows=[];
 for(const entry of drafts)rows.push(await review(tx,a,entry));
 return {rows,drafts,batchDigest:hash([a.tenantId,a.userId,rows.map((v,i)=>[drafts[i],v.digest])])};
}
async function findBatch(tx:Tx,t:string,requestId:string){const rows=await tx.select().from(items).where(and(...churchScope(t,batchKind),eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length>1)throw stale();return rows[0];}
async function batchReceipt(tx:Tx,a:Actor,row:Row){
 const batch=batchStored.parse(JSON.parse(String(row.data.batch)));
 if(batch.actorId!==a.userId)throw missing();
 const entries=[];
 for(const entry of batch.entries){const stored=await find(tx,a.tenantId,entry.requestId);if(!stored)throw stale();
  const result=await receipt(tx,a.tenantId,stored);
  if(result.actorId!==a.userId||result.priorId!==entry.priorId||result.digest!==entry.reviewDigest)throw stale();
  entries.push(result);
 }
 return {id:row.id,requestId:batch.requestId,batchDigest:batch.batchDigest,entries};
}
export function registerChurchQualificationRenewalRoutes(app:FastifyInstance,hasManagerAccess:(r:unknown)=>boolean){
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 function manager(req:unknown):Actor{const {tenantContext,user,authTokenFingerprint}=req as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null;status:string};user:{id:string};authTokenFingerprint?:string};if(!authTokenFingerprint||!hasManagerAccess(req)||tenantContext.viaPlatformRole||tenantContext.status!=='active'||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();return {tenantId:tenantContext.tenantId,userId:user.id};}
 function fail(r:FastifyReply,e:unknown){if(e instanceof Refusal)return r.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return r.code(400).send({error:'Check the exact proof, roster revision, renewal dates and reference.'});return r.code(503).send({error:'Qualification renewal unconfirmed. Reopen the original receipt before retrying.'});}
 app.post(base+'/queue',opts,async(req,r)=>{try{const a=manager(req),d=queueInput.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);return {queue:await queue(tx,a.tenantId,d)};});}catch(e){return fail(r,e);}});
 app.post(base+'/review',opts,async(req,r)=>{try{const a=manager(req),d=draft.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const v=await review(tx,a,d);return {review:{...v.facts,digest:v.digest}};});}catch(e){return fail(r,e);}});
 app.post(base+'/confirm',opts,async(req,r)=>{try{const a=manager(req),p=confirm.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);
  const d=draft.parse({priorId:p.priorId,priorVersion:p.priorVersion,volunteerId:p.volunteerId,volunteerVersion:p.volunteerVersion,from:p.from,through:p.through,proofRef:p.proofRef}),commandHash=hash(d),previous=await find(tx,a.tenantId,p.requestId);
  if(previous){const v=await receipt(tx,a.tenantId,previous);if(v.actorId!==a.userId||v.digest!==p.digest||v.commandHash!==commandHash)throw stale();return {receipt:v};}
  if(await findBatch(tx,a.tenantId,p.requestId))throw stale();
  const checked=await review(tx,a,d);if(checked.digest!==p.digest)throw stale();
  return {receipt:await recordRenewal(tx,a,p,checked,commandHash)};

 });}catch(e){return fail(r,e);}});

 app.post(base+'/batch/review',{...opts,bodyLimit:16384},async(req,r)=>{try{
  const a=manager(req),d=batchDraft.parse(req.body);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);const v=await batchReview(tx,a,d);return {batchDigest:v.batchDigest,reviews:v.rows.map(row=>({...row.facts,digest:row.digest}))};});
 }catch(e){return fail(r,e);}});
 app.post(base+'/batch/confirm',{...opts,bodyLimit:16384},async(req,r)=>{try{
  const a=manager(req),p=batchConfirm.parse(req.body);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);
   const choices=[...p.choices].sort((x,y)=>x.priorId.localeCompare(y.priorId)),drafts=[...p.drafts].sort((x,y)=>x.priorId.localeCompare(y.priorId));
   if(choices.length!==drafts.length||choices.some((c,i)=>c.priorId!==drafts[i].priorId||c.requestId===p.requestId))throw stale();
   const commandDigest=hash({drafts,choices,batchDigest:p.batchDigest}),prior=await findBatch(tx,a.tenantId,p.requestId);
   if(prior){const d=batchStored.parse(JSON.parse(String(prior.data.batch)));if(d.actorId!==a.userId||d.commandDigest!==commandDigest)throw stale();return {batch:await batchReceipt(tx,a,prior)};}
   if(await find(tx,a.tenantId,p.requestId))throw stale();
   for(const c of choices)if(await find(tx,a.tenantId,c.requestId)||await findBatch(tx,a.tenantId,c.requestId))throw stale();
   const v=await batchReview(tx,a,{drafts});if(v.batchDigest!==p.batchDigest||v.rows.some((review,i)=>review.digest!==choices[i].reviewDigest))throw stale();
   // All drafts are reviewed under the same advisory lock, then written in one transaction.
   // A conflicting reference/native proof validation rolls the whole cohort back.
   for(let i=0;i<v.rows.length;i++){
    const checked=v.rows[i],d=drafts[i],c=choices[i];
    await recordRenewal(tx,a,{...d,requestId:c.requestId,digest:c.reviewDigest,reviewedAdult:true,confirmed:true},checked,hash(d));
   }
   const batch=batchStored.parse({requestId:p.requestId,actorId:a.userId,batchDigest:p.batchDigest,commandDigest,
    entries:choices.map(c=>({priorId:c.priorId,reviewDigest:c.reviewDigest,requestId:c.requestId}))});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,
    title:'Reviewed adult qualification renewal batch',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,batch:JSON.stringify(batch)}}).returning();
   return {batch:await batchReceipt(tx,a,saved)};
  });
 }catch(e){return fail(r,e);}});
 app.get(base+'/batch/receipt/:requestId',opts,async(req,r)=>{try{const a=manager(req),{requestId}=z.object({requestId:id}).parse(req.params);
  return await db.transaction(async tx=>{const found=await findBatch(tx,a.tenantId,requestId);if(!found)throw missing();return {batch:await batchReceipt(tx,a,found)};});
 }catch(e){return fail(r,e);}});
 app.get(base+'/receipt/:requestId',opts,async(req,r)=>{try{const a=manager(req),p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{const found=await find(tx,a.tenantId,p.requestId);if(!found)throw missing();return {receipt:await receipt(tx,a.tenantId,found)};});}catch(e){return fail(r,e);}});
 app.get(base+'/history',opts,async(req,r)=>{try{const a=manager(req);return await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(21);return {receipts:await Promise.all(rows.slice(0,20).map(r=>receipt(tx,a.tenantId,r))),truncated:rows.length>20};});}catch(e){return fail(r,e);}});
}
