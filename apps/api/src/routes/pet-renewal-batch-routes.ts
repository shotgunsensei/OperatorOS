import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import {readPetPackageReconciliation} from '../lib/industry/pet-package-reconciliation.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptType='private_renewal_batch_disposition';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const interval=z.object({from:day,through:day}).strict(),pin=z.object({renewalId:id,renewalVersion:ver,packageId:id,packageVersion:ver,sourceDigest:digest}).strict();
const action=z.enum(['pause','resume','void']),reason=z.enum(['customer_review_pending','operational_capacity_review','renewal_not_requested','terms_need_revision','review_ready']);
const command=interval.extend({commandId:id,action,reason,selected:z.array(pin).min(1).max(12),confirmed:z.literal(true)}).strict();
const entrySchema=pin.extend({oldStatus:z.enum(['draft','paused']),newStatus:z.enum(['draft','paused','voided']),newVersion:ver}).strict();
const receiptSchema=interval.extend({commandId:id,action,reason,entriesJson:z.string().max(7500),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string};type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const changed=(s='Current renewal, source package or balance evidence changed. Reopen the exact review.')=>new Refusal(409,s);
const missing=()=>new Refusal(404,'Exact renewal review or current manager authorization unavailable.');
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const targetStatus=(a:z.infer<typeof action>)=>a==='pause'?'paused':a==='resume'?'draft':'voided';
function range(p:z.infer<typeof interval>){if(p.from>p.through||(Date.parse(p.through)-Date.parse(p.from))/86400000>59)throw new Refusal(400,'Select 1-60 package expiry dates.');}
async function native(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function evidence(tx:Tx,a:Actor,renewal:Row,today:string,guard:Guard){
 if(!['draft','paused'].includes(renewal.status)||renewal.data.successorPackageId!==undefined||!id.safeParse(renewal.data.packageId).success)throw changed();
 const p=await native(tx,a.tenantId,'visit_package',String(renewal.data.packageId));
 let terms:Data,draft:Data;try{terms=petContract.visit_package.parse(p.data);draft=petContract.package_renewal.parse(renewal.data);}catch{throw changed('Invalid original package or draft terms.');}
 if(p.status!=='issued'||!day.safeParse(terms.validFrom).success||!day.safeParse(terms.validThrough).success||
  terms.petId!==draft.petId||terms.serviceType!==draft.serviceType||terms.noShowPolicy!==draft.noShowPolicy||terms.validThrough!==draft.previousValidThrough||
  String(draft.validFrom)<=String(terms.validThrough))throw changed('Renewal no longer matches the original dated package.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(terms.petId));
 if(!id.safeParse(pet.data.householdId).success)throw changed();const house=await native(tx,a.tenantId,'household',String(pet.data.householdId));
 const balance=await readPetPackageReconciliation(tx,a.tenantId,p.id,p.version,today,today);
 const verified=balance.state==='checked'&&balance.complete;
 let resumeEligible=false;
 if(renewal.status==='paused'){
  try{await guard(tx,a.tenantId,a.userId,{status:'draft',data:{...draft}},renewal);resumeEligible=true;}catch(e){if(!(e instanceof Refusal))throw e;}
 }
 const snapshot={resumeEligible,packageId:p.id,packageVersion:p.version,renewalId:renewal.id,renewalVersion:renewal.version,packageExpires:terms.validThrough,petId:pet.id,
  petLabel:pet.title,packageLabel:p.title,service:terms.serviceType,noShowPolicy:terms.noShowPolicy,draftLabel:draft.successorLabel,proposedCredits:draft.credits,
  validFrom:draft.validFrom,validThrough:draft.validThrough,renewalStatus:renewal.status,petStatus:pet.status,householdStatus:house.status,
  verifiedBalance:verified?{issued:balance.issuedCredits,unallocated:balance.currentUnallocated,reserved:balance.current.reserved,consumed:balance.current.consumed,released:balance.current.released}:null};
 // A confirmed pause/void is safe even if source balance evidence is incomplete; it never changes that balance.
 const sourceDigest=hash(['pet-renewal-disposition-v1',a.tenantId,snapshot,renewal.data,p.data,pet.version,house.version,today,balance]);
 return {snapshot:{...snapshot,sourceDigest},renewal,p};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptType),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const [r]=rows,d=receiptSchema.safeParse(r.data);
 if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 const entries=z.array(entrySchema).min(1).max(12).parse(JSON.parse(d.data.entriesJson)),result=d.data;
 if(new Set(entries.map(x=>x.renewalId)).size!==entries.length||entries.some(x=>x.newStatus!==targetStatus(result.action)||x.newVersion!==x.renewalVersion+1||
  (result.action==='pause'&&x.oldStatus!=='draft')||(result.action==='resume'&&x.oldStatus!=='paused'))||expected&&(expected.from!==result.from||expected.through!==result.through||expected.action!==result.action||expected.reason!==result.reason||
  expected.selected.length!==entries.length||expected.selected.some((x,i)=>Object.keys(x).some(k=>x[k as keyof Pin]!==entries[i][k as keyof Pin]))))throw changed();
 const current=[];
 for(const e of entries){const row=await native(tx,a.tenantId,'package_renewal',e.renewalId);if(row.data.packageId!==e.packageId||row.version<e.newVersion||
  row.version===e.newVersion&&row.status!==e.newStatus)throw changed();
  current.push({...e,currentVersion:row.version,currentStatus:row.status});}
 return {receiptId:r.id,commandId,from:result.from,through:result.through,action:result.action,reason:result.reason,recordedAt:result.recordedAt,entries:current};
}
export function registerPetRenewalBatch(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:12000,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 async function authorize(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const c=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);return day.parse(c.rows[0]?.today);}
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact renewal records, action and confirmation.'}):reply.code(503).send({error:'Renewal review unavailable. Reopen original receipt before retrying.'});}
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=interval.parse(req.query);range(p);
  return await db.transaction(async tx=>{const today=await authorize(tx,a);
   const matches=await tx.select().from(items).where(and(scope(a.tenantId,'package_renewal'),sql`${items.status} in ('draft','paused') and ${items.data}->>'previousValidThrough' between ${p.from} and ${p.through}`)).orderBy(sql`${items.data}->>'previousValidThrough'`,items.id).limit(41).for('share');
   if(matches.length>40)throw new Refusal(409,'More than 40 open renewals in that period. Select fewer expiry dates.');
   const entries=[];let excluded=0;
   for(const match of matches){try{entries.push((await evidence(tx,a,match,today,guard)).snapshot);}catch(e){if(e instanceof Refusal||e instanceof z.ZodError)excluded++;else throw e;}}
   return {tenantId:a.tenantId,...p,checkedOn:today,entries,excluded};
  });
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);
  return await db.transaction(async tx=>{await authorize(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});
 }catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);range(p);
  if((p.action==='resume')!==(p.reason==='review_ready'))throw new Refusal(400,'Select the reason matching the review decision.');
  if(new Set(p.selected.map(x=>x.renewalId)).size!==p.selected.length||new Set(p.selected.map(x=>x.packageId)).size!==p.selected.length)throw changed();
  return await db.transaction(async tx=>{const today=await authorize(tx,a),existing=await receipt(tx,a,p.commandId,p);
   if(existing)return {tenantId:a.tenantId,receipt:existing};
   const reviewed=[];
   for(const x of p.selected){
    const renewal=await native(tx,a.tenantId,'package_renewal',x.renewalId);
    const e=await evidence(tx,a,renewal,today,guard),s=e.snapshot;
    if(s.renewalVersion!==x.renewalVersion||s.packageId!==x.packageId||s.packageVersion!==x.packageVersion||s.sourceDigest!==x.sourceDigest||
     String(s.packageExpires)<p.from||String(s.packageExpires)>p.through||p.action==='pause'&&s.renewalStatus!=='draft'||p.action==='resume'&&!s.resumeEligible)throw changed();
    reviewed.push({pin:x,renewal:e.renewal});
   }
   const entries=[];
   for(const x of reviewed){
    const r=x.renewal,newStatus=targetStatus(p.action),data=petContract.package_renewal.parse(r.data);
    await guard(tx,a.tenantId,a.userId,{status:newStatus,data},r);
    // Never enter the approved state; this calls only normal pause/resume/void native authority.
    const [updated]=await tx.update(items).set({status:newStatus,version:r.version+1,updatedAt:new Date()}).where(and(scope(a.tenantId,'package_renewal'),eq(items.id,r.id),eq(items.version,r.version),eq(items.status,r.status))).returning();
    if(!updated)throw changed();
    entries.push(entrySchema.parse({...x.pin,oldStatus:r.status,newStatus,newVersion:updated.version}));
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:r.itemType,entityId:r.id,metadata:{moduleSlug:slug,from:r.status,status:newStatus,version:updated.version,source:'renewal_batch',reason:p.reason}});
   }
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+receiptType,status:'recorded',title:'Private renewal batch disposition',createdByUserId:a.userId,
    data:receiptSchema.parse({from:p.from,through:p.through,commandId:p.commandId,action:p.action,reason:p.reason,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
   return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
  });
 }catch(e){return fail(reply,e);}});
}
