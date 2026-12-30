import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {petContract} from '../lib/industry/pet.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',receiptKind=prefix+'private_package_freeze_replacement';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const reason=z.enum(['client_pause','operating_pause']);
const pin=z.object({packageId:id,packageVersion:version,freezeId:id,freezeVersion:version,from:date,through:date,reason}).strict();
const decision=pin.extend({reviewDigest:digest,confirmed:z.literal(true)}).strict();
const result=pin.extend({reviewDigest:digest,oldFrom:date,oldThrough:date,oldReason:reason,newFreezeId:id,
 newFreezeVersion:z.literal(2),recordedAt:z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s),
 receiptDigest:digest}).strict();
type Pin=z.infer<typeof pin>;type Item=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;type Actor={tenantId:string;userId:string};
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current?:Item)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,prefix+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact dated package freeze or current manager authorization unavailable.');
const conflict=(m='The exact package, freeze, or booking evidence changed. Review again.')=>new Refusal(409,m);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stable=(r:Item)=>[r.id,r.version,r.status,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const overlaps=(a:string,b:string,c:string,d:string)=>a<=d&&b>=c;
async function native(tx:Tx,t:string,k:string,recordId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,recordId))).limit(1).for('share');if(!r)throw missing();return r;}
async function review(tx:Tx,a:Actor,p:Pin){
 const pack=await native(tx,a.tenantId,'visit_package',p.packageId),freeze=await native(tx,a.tenantId,'package_freeze',p.freezeId);
 const terms=petContract.visit_package.parse(pack.data),old=petContract.package_freeze.parse(freeze.data),
  next=petContract.package_freeze.parse({packageId:p.packageId,from:p.from,through:p.through,reason:p.reason});
 const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 if(!Number.isFinite(clock.rows[0]?.ms))throw conflict();
 // No authoritative zone exists on a package; insist on two UTC dates of
 // headroom, so neither original nor replacement could already have begun.
 const floor=new Date(clock.rows[0].ms+2*86400000).toISOString().slice(0,10);
 if(pack.status!=='issued'||pack.version!==p.packageVersion||!terms.serviceType||!terms.validFrom||!terms.validThrough||
   freeze.status!=='active'||freeze.version!==p.freezeVersion||old.packageId!==pack.id||
   String(old.from)<floor||p.from<floor||String(old.from)<String(terms.validFrom)||String(old.through)>String(terms.validThrough)||
   p.from<String(terms.validFrom)||p.through>String(terms.validThrough)||old.from===p.from&&old.through===p.through&&old.reason===p.reason)
  throw conflict('Only a changed, definitely future freeze inside the original dated package can be replaced.');
 const pet=await native(tx,a.tenantId,'pet_profile',String(terms.petId));
 if(pet.status!=='active')throw conflict();
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
  inArray(items.itemType,[prefix+'service_booking',prefix+'package_freeze']),sql`${items.data}->>'packageId'=${pack.id}`)).limit(1001).for('share');
 if(rows.length>1000)throw conflict('Package evidence exceeds this bounded desk.');
 for(const r of rows){
  if(r.itemType===prefix+'package_freeze'&&r.id!==freeze.id&&r.status==='active'){
   const f=petContract.package_freeze.parse(r.data);
   if(overlaps(String(f.from),String(f.through),p.from,p.through))throw conflict('Another active freeze overlaps the proposed dates.');
  }
  if(r.itemType===prefix+'service_booking'&&['booked','arrived','completed','no_show'].includes(r.status)){
   if(!date.safeParse(r.data.date).success)throw conflict('A package visit has unverified service dates.');
   const d=String(r.data.date);
   if(overlaps(d,d,p.from,p.through)||overlaps(d,d,String(old.from),String(old.through)))
     throw conflict('A reserved, started or used visit conflicts with the current or proposed freeze. Resolve it separately.');
  }
 }
 const view={tenantId:a.tenantId,...p,oldFrom:String(old.from),oldThrough:String(old.through),oldReason:String(old.reason),
  validFrom:String(terms.validFrom),validThrough:String(terms.validThrough)};
 const reviewDigest=hash(['pet-freeze-replacement-v1',a.userId,view,stable(pack),stable(freeze),stable(pet),rows.sort((x,y)=>x.id.localeCompare(y.id)).map(stable)]);
 return {view:{...view,reviewDigest},pack,freeze,next,old};
}
async function receipt(tx:Tx,a:Actor,freezeId:string,expected?:Pin&{reviewDigest:string}){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,'private_package_freeze_replacement'),sql`${items.data}->>'freezeId'=${freezeId}`)).limit(2);
 if(!rows.length)return null;
 const [r]=rows,parsed=result.safeParse(r.data);
 if(rows.length!==1||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||!parsed.success)throw conflict('Exact actor-bound replacement receipt unavailable.');
 const {receiptDigest,...d}=parsed.data;
 if(hash(d)!==receiptDigest||d.freezeId!==freezeId||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==d[k as keyof typeof expected]))throw conflict();
 const old=await native(tx,a.tenantId,'package_freeze',d.freezeId),next=await native(tx,a.tenantId,'package_freeze',d.newFreezeId),pack=await native(tx,a.tenantId,'visit_package',d.packageId);
 if(old.status!=='thawed'||old.version!==d.freezeVersion+1||old.data.packageId!==pack.id||old.data.from!==d.oldFrom||old.data.through!==d.oldThrough||old.data.reason!==d.oldReason||
   pack.version!==d.packageVersion||next.data.packageId!==pack.id||next.data.from!==d.from||next.data.through!==d.through||next.data.reason!==d.reason||
   !(next.status==='active'&&next.version===2||next.status==='thawed'&&next.version===3))throw conflict();
 return {...d,receiptId:r.id,currentReplacementStatus:next.status,currentReplacementVersion:next.version};
}
export function registerPetFreezeReplacement(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const options={preHandler:guards,bodyLimit:3072,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check the exact freeze dates and confirmation.'}):reply.code(409).send({error:'Freeze replacement could not be verified. Recheck before another write.'});}
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=pin.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return (await review(tx,a,p)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),q=z.object({freezeId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return {tenantId:a.tenantId,receipt:await receipt(tx,a,q.freezeId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/commit',options,async(req,reply)=>{try{const a=actor(req),{confirmed:_confirmed,...expected}=decision.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
  const prior=await receipt(tx,a,expected.freezeId,expected);if(prior)return {tenantId:a.tenantId,receipt:prior};
  const {reviewDigest,...p}=expected,reviewed=await review(tx,a,p);
  if(reviewed.view.reviewDigest!==reviewDigest)throw conflict();
  const {freeze,next,old}=reviewed,stamp=new Date();
  await guard(tx,a.tenantId,a.userId,{status:'thawed',data:old},freeze);
  const [closed]=await tx.update(items).set({status:'thawed',version:freeze.version+1,updatedAt:stamp}).where(and(scope(a.tenantId,'package_freeze'),eq(items.id,freeze.id),eq(items.version,freeze.version),eq(items.status,'active'))).returning();
  if(!closed)throw conflict();
  await guard(tx,a.tenantId,a.userId,{status:'draft',data:next});
  const [draft]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:prefix+'package_freeze',status:'draft',
    title:'Visit package freeze replacement',createdByUserId:a.userId,data:next}).returning();
  await guard(tx,a.tenantId,a.userId,{status:'active',data:next},draft);
  const [active]=await tx.update(items).set({status:'active',version:2,updatedAt:stamp}).where(and(scope(a.tenantId,'package_freeze'),eq(items.id,draft.id),eq(items.version,1),eq(items.status,'draft'))).returning();
  if(!active)throw conflict();
  await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:closed.itemType,entityId:closed.id,metadata:{moduleSlug:slug,from:'active',status:'thawed',version:closed.version}},
   {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:draft.itemType,entityId:draft.id,metadata:{moduleSlug:slug,status:'draft'}},
   {tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:active.itemType,entityId:active.id,metadata:{moduleSlug:slug,from:'draft',status:'active',version:2}}]);
  const d={...expected,oldFrom:String(old.from),oldThrough:String(old.through),oldReason:String(old.reason),newFreezeId:active.id,newFreezeVersion:2,recordedAt:stamp.toISOString()};
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private package freeze replacement receipt',createdByUserId:a.userId,data:{...d,receiptDigest:hash(d)}});
  const saved=await receipt(tx,a,p.freezeId,expected);if(!saved)throw conflict();
  return {tenantId:a.tenantId,receipt:saved};
 });}catch(e){return fail(reply,e);}});
}
