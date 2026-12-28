import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {exactRecipient,verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';

const slug='pet-service-manager';
const grantKind='industry_v1:private_owner_new_visit_grant',requestKind='industry_v1:private_owner_new_visit_request',
 reviewKind='industry_v1:private_owner_new_visit_draft_review',bookingKind='industry_v1:private_owner_new_visit_booking_receipt',
 closureKind='industry_v1:private_owner_new_visit_closure_receipt',correctionKind='industry_v1:private_owner_new_visit_correction';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const iso=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const service=z.enum(['training','walking','in_home']);
const pair=z.object({householdId:id,householdVersion:version,petId:id,petVersion:version,recipientId:id}).strict();
const pairQuery=pair.extend({householdVersion:wireVersion,petVersion:wireVersion}).strict();
const preference=z.object({serviceType:service,preferredDate:date,preferredTime:time}).strict();
const ownerCommand=preference.extend({grantId:id,confirmed:z.literal(true)}).strict();
const correctCommand=preference.extend({grantId:id,requestId:id,requestDigest:digest,commandId:id,confirmed:z.literal(true)}).strict();
const correctionSchema=z.object({grantId:id,requestId:id,commandId:id,previousDigest:digest,previousServiceType:service,previousDate:date,previousTime:time,previousRecordedAt:iso,newDigest:digest,recordedAt:iso}).strict();
const declineReason=z.enum(['schedule_unavailable','service_unavailable','unable_to_accommodate']);
const closePin=z.object({grantId:id,requestId:id,requestDigest:digest,reviewId:id.nullable(),confirmed:z.literal(true)}).strict();
const managerCommand=z.discriminatedUnion('action',[
 pair.extend({action:z.literal('grant'),membershipId:id,accessId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('revoke'),grantId:id,petId:id,recipientId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('review'),grantId:id,requestId:id,requestDigest:digest,confirmed:z.literal(true)}).strict(),
 closePin.extend({action:z.literal('decline'),reason:declineReason}).strict()
]);
const grantSchema=pair.extend({membershipId:id,accessId:id,sourceDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const requestSchema=preference.extend({grantId:id,recipientId:id,membershipId:id,sourceDigest:digest,requestDigest:digest,recordedAt:iso}).strict();
const reviewSchema=z.object({grantId:id,requestId:id,requestDigest:digest,recordedAt:iso}).strict();
const closureSchema=closePin.omit({confirmed:true}).extend({state:z.enum(['declined','withdrawn']),reason:z.union([declineReason,z.literal('owner_withdrew')]),recordedAt:iso}).strict();
const declineProof=z.object({grantId:id,requestId:id,requestDigest:digest,reviewId:z.union([id,z.literal('')]).transform(v=>v||null),reason:declineReason}).strict();
const draftQuery=z.object({grantId:id,requestId:id,requestDigest:digest,reviewId:id}).strict();
const bookingProof=draftQuery.extend({commandDigest:digest}).strict();
const bookingCommand=draftQuery.extend({commandNonce:id,confirmed:z.literal(true),title:z.string().trim().min(2).max(160),data:z.object({petId:id, serviceType:service,packageId:z.null().optional(),date,startTime:time,duration:z.number().int().min(5).max(480),staff:z.string().min(1).max(100),location:z.string().min(1).max(140),instruction:z.string().max(600),followUp:z.literal(''),workerQualificationId:id.optional(),roomId:id.optional()}).strict()}).strict();
const bookingReceipt=draftQuery.extend({visitId:id,commandDigest:digest,duration:z.number().int().min(5).max(480),recordedAt:iso}).strict();
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day=86_400_000,grantLife=7*day;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;type Grant=z.infer<typeof grantSchema>;type RequestData=z.infer<typeof requestSchema>;
type Recipient=Awaited<ReturnType<typeof exactRecipient>>;
const missing=()=>new Refusal(404,'The exact household new visit request is unavailable.');
const conflict=()=>new Refusal(409,'The selected pet, authorization or request changed. Recheck before continuing.');
const scope=(tenant:string,kind:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const pairKeys=['householdId','householdVersion','petId','petVersion','recipientId'] as const;
const samePair=(a:Source,b:Source)=>pairKeys.every(k=>a[k]===b[k]);
function signed(request:FastifyRequest,manager:boolean){
 const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
  authSession?:{sessionType:string;moduleId?:string}};
 const c=r.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   !c.membershipRole||c.tenantId!==process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID||
   (manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
   (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
 return {tenantId:c.tenantId,userId:r.user.id};
}
function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
 if(error instanceof Refusal)return reply.code(error.status).send({error:error.status===404?missing().message:error.message});
 if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact new visit request and confirmation.'});
 request.log.error('Pet household new visit request verification unavailable');
 return reply.code(503).send({error:'Could not verify the new visit request. Reload before retrying.'});
}
async function now(tx:Tx){
 const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw conflict();return ms;
}
async function readSource(tx:Tx,tenant:string,input:Source){
 const fetch=async(kind:string,rowId:string,exactVersion:number)=>
  (await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,rowId),
    eq(items.version,exactVersion),eq(items.status,'active'))).limit(1).for('share'))[0];
 const household=await fetch('household',input.householdId,input.householdVersion),pet=await fetch('pet_profile',input.petId,input.petVersion);
 if(!household||!pet||pet.data.householdId!==household.id)throw missing();
 const preview=z.object({petName:z.string().trim().min(1).max(160)}).strict().safeParse({petName:pet.title});
 if(!preview.success)throw missing();
 return {preview:preview.data,sourceDigest:hash([input.householdId,input.householdVersion,input.petId,input.petVersion,preview.data])};
}
function exactGrant(row:Item):Grant{
 const d=grantSchema.safeParse(row.data);
 if(!d.success||row.status!=='active'||row.version!==1||row.deletedAt||
   Date.parse(d.data.expiresAt)-Date.parse(d.data.issuedAt)!==grantLife||row.createdByUserId===d.data.recipientId)throw conflict();
 return d.data;
}
async function matchingActive(tx:Tx,tenant:string,input:Source){
 const rows=await tx.select().from(items).where(and(scope(tenant,grantKind),eq(items.status,'active'),
   or(sql`${items.data}->>'recipientId'=${input.recipientId}`,sql`${items.data}->>'petId'=${input.petId}`))).limit(201);
 if(rows.length>200)throw conflict();
 const parsed=rows.map(row=>({row,g:exactGrant(row)}));
 if(parsed.some(x=>x.g.recipientId===input.recipientId&&x.g.householdId!==input.householdId||
   x.g.petId===input.petId&&x.g.recipientId!==input.recipientId))throw conflict();
 const found=parsed.filter(x=>x.g.petId===input.petId&&x.g.recipientId===input.recipientId);
 if(found.length>1)throw conflict();return found[0]??null;
}
async function currentGrant(tx:Tx,tenant:string,row:Item,recipient?:Recipient){
 const g=exactGrant(row),who=recipient??await exactRecipient(tx,tenant,g.recipientId);
 if(who.userId!==g.recipientId||who.membershipId!==g.membershipId||who.accessId!==g.accessId||await now(tx)>=Date.parse(g.expiresAt))throw missing();
 if((await matchingActive(tx,tenant,g))?.row.id!==row.id)throw conflict();
 const source=await readSource(tx,tenant,g);if(source.sourceDigest!==g.sourceDigest)throw conflict();
 return {g,who,...source};
}
const requestDigest=(grantId:string,g:Grant,p:z.infer<typeof preference>)=>
 hash([grantId,g.recipientId,g.membershipId,g.sourceDigest,p.serviceType,p.preferredDate,p.preferredTime]);
async function getRequest(tx:Tx,tenant:string,row:Item,g:Grant){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,requestKind),
   sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
 if(!found.length)return null;
 const [r]=found,d=requestSchema.safeParse(r.data);
 if(found.length!==1||r.deletedAt||!['pending','declined','withdrawn'].includes(r.status)||r.createdByUserId!==g.recipientId||!d.success||
   d.data.grantId!==row.id||d.data.recipientId!==g.recipientId||d.data.membershipId!==g.membershipId||d.data.sourceDigest!==g.sourceDigest||
   d.data.requestDigest!==requestDigest(row.id,g,d.data)||d.data.recordedAt<g.issuedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
 const changes=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,correctionKind),sql`${items.data}->>'requestId'=${r.id}`)).limit(2);
 const amendment=changes[0],c=amendment?correctionSchema.safeParse(amendment.data):null;
 if(changes.length>1||r.version!==(r.status==='pending'?1:2)+(amendment?1:0))throw conflict();
 if(amendment&&(!c?.success||amendment.deletedAt||amendment.status!=='recorded'||amendment.version!==1||amendment.createdByUserId!==g.recipientId||
   c.data.grantId!==row.id||c.data.requestId!==r.id||c.data.newDigest!==d.data.requestDigest||c.data.previousDigest===c.data.newDigest||
   c.data.previousDigest!==requestDigest(row.id,g,{serviceType:c.data.previousServiceType,preferredDate:c.data.previousDate,preferredTime:c.data.previousTime})||
   c.data.previousRecordedAt<g.issuedAt||c.data.previousRecordedAt>c.data.recordedAt||c.data.recordedAt!==d.data.recordedAt))throw conflict();
 return {row:r,data:d.data,correction:amendment&&c?.success?{row:amendment,data:c.data}:null};
}
async function getReview(tx:Tx,tenant:string,grantId:string,req:{row:Item;data:RequestData},g:Grant){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,reviewKind),
   sql`${items.data}->>'requestId'=${req.row.id}`)).limit(2);
 if(!found.length)return null;
 const [r]=found,d=reviewSchema.safeParse(r.data);
 if(found.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId===g.recipientId||!d.success||
   d.data.grantId!==grantId||d.data.requestId!==req.row.id||d.data.requestDigest!==req.data.requestDigest||
   d.data.recordedAt<req.data.recordedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
 return {id:r.id,recordedAt:d.data.recordedAt};
}
async function linkedBooking(tx:Tx,tenant:string,g:Grant,row:Item,req:{row:Item;data:RequestData},review:{id:string;recordedAt:string}){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,bookingKind),
   sql`${items.data}->>'requestId'=${req.row.id}`)).limit(2);
 if(!found.length)return null;
 const [receipt]=found,d=bookingReceipt.safeParse(receipt.data);
 if(found.length!==1||receipt.deletedAt||receipt.status!=='recorded'||receipt.version!==1||receipt.createdByUserId===g.recipientId||!d.success||
   d.data.grantId!==row.id||d.data.requestId!==req.row.id||d.data.requestDigest!==req.data.requestDigest||d.data.reviewId!==review.id||
   d.data.recordedAt<review.recordedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
 const [visit]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:service_booking'),eq(items.id,d.data.visitId))).limit(1).for('share');
 const exact=!!visit&&visit.data.petId===g.petId&&visit.data.serviceType===req.data.serviceType&&visit.data.date===req.data.preferredDate&&
   visit.data.startTime===req.data.preferredTime&&visit.data.duration===d.data.duration;
 const state=exact&&visit.status==='booked'?'booked_as_requested':exact&&visit.status==='cancelled'?'cancelled':'booking_changed';
 return {receipt,d:d.data,view:{id:receipt.id,recordedAt:d.data.recordedAt,duration:d.data.duration,state}};
}
async function assertUnbooked(tx:Tx,tenant:string,row:Item,g:Grant,req:{row:Item;data:RequestData},review:{id:string;recordedAt:string}|null){
 if(review){if(await linkedBooking(tx,tenant,g,row,req,review))throw conflict();return;}
 // Even a malformed/orphan booking receipt must not be treated as proof
 // that it is safe to close an unbooked request.
 const found=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,bookingKind),
  sql`${items.data}->>'requestId'=${req.row.id}`)).limit(1);
 if(found.length)throw conflict();
}
// This exact request row is a rollback interlock: old readers refuse
// any non-pending status or version other than 1. Its original request
// data stays unchanged and a separate actor-bound receipt preserves why.
async function getClosure(tx:Tx,tenant:string,row:Item,g:Grant,req:{row:Item;data:RequestData},review:{id:string;recordedAt:string}|null){
 const found=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,closureKind),
  sql`${items.data}->>'requestId'=${req.row.id}`)).limit(2);
 if(!found.length){if(req.row.status!=='pending')throw conflict();return null;}
 const [receipt]=found,d=closureSchema.safeParse(receipt.data);
 if(found.length!==1||receipt.deletedAt||receipt.status!=='recorded'||receipt.version!==1||!d.success||
  d.data.state!==req.row.status||d.data.grantId!==row.id||d.data.requestId!==req.row.id||d.data.requestDigest!==req.data.requestDigest||
  d.data.reviewId!==(review?.id??null)||d.data.recordedAt<(review?.recordedAt??req.data.recordedAt)||d.data.recordedAt>=g.expiresAt||
  (d.data.state==='withdrawn'?(receipt.createdByUserId!==g.recipientId||d.data.reason!=='owner_withdrew'):
   (receipt.createdByUserId===g.recipientId||d.data.reason==='owner_withdrew')))throw conflict();
 await assertUnbooked(tx,tenant,row,g,req,review);
 return {receipt,d:d.data,view:{id:receipt.id,reason:d.data.reason,recordedAt:d.data.recordedAt,reviewId:d.data.reviewId}};
}
async function exactReviewed(tx:Tx,tenant:string,input:z.infer<typeof draftQuery>){
 const [row]=await tx.select().from(items).where(and(scope(tenant,grantKind),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
 if(!row)throw missing();
 const {g}=await currentGrant(tx,tenant,row);
 const req=await getRequest(tx,tenant,row,g);
 if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
 const review=await getReview(tx,tenant,row.id,req,g);if(!review||review.id!==input.reviewId||await getClosure(tx,tenant,row,g,req,review))throw conflict();
 return {row,g,req,review};
}
async function requestView(tx:Tx,tenant:string,row:Item,g:Grant){
 const req=await getRequest(tx,tenant,row,g);if(!req)return null;
 const review=await getReview(tx,tenant,row.id,req,g),closure=await getClosure(tx,tenant,row,g,req,review);
 return {id:req.row.id,digest:req.data.requestDigest,serviceType:req.data.serviceType,preferredDate:req.data.preferredDate,preferredTime:req.data.preferredTime,
  recordedAt:req.data.recordedAt,state:closure?closure.d.state:review?'reviewed_for_draft':'pending',review,
  booking:!closure&&review?(await linkedBooking(tx,tenant,g,row,req,review))?.view??null:null,...(closure?{closure:closure.view}:{}),
  ...(req.correction?{correction:{id:req.correction.row.id,commandId:req.correction.data.commandId,previousDigest:req.correction.data.previousDigest,previousServiceType:req.correction.data.previousServiceType,previousDate:req.correction.data.previousDate,previousTime:req.correction.data.previousTime,recordedAt:req.correction.data.recordedAt}}:{})};
}
async function closeRequest(tx:Tx,tenant:string,actor:string,input:z.infer<typeof closePin>,state:'declined'|'withdrawn',reason:z.infer<typeof closureSchema>['reason']){
 const [row]=await tx.select().from(items).where(and(scope(tenant,grantKind),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
 if(!row||state==='withdrawn'&&row.data.recipientId!==actor)throw missing();
 const {g}=await currentGrant(tx,tenant,row);
 if(state==='withdrawn'?g.recipientId!==actor:g.recipientId===actor)throw missing();
 const req=await getRequest(tx,tenant,row,g);
 if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
 const review=await getReview(tx,tenant,row.id,req,g);
 if(input.reviewId!==(review?.id??null))throw conflict();
 const existing=await getClosure(tx,tenant,row,g,req,review);
 if(existing){
  if(existing.receipt.createdByUserId!==actor||existing.d.state!==state||existing.d.reason!==reason)throw conflict();
  return {grantId:row.id,request:await requestView(tx,tenant,row,g)};
 }
 await assertUnbooked(tx,tenant,row,g,req,review);
 const ms=await now(tx);if(ms>=Date.parse(g.expiresAt))throw conflict();
 const recordedAt=new Date(ms).toISOString();
 const updated=await tx.update(items).set({status:state,version:req.row.version+1,updatedAt:new Date(ms)})
  .where(and(eq(items.id,req.row.id),scope(tenant,requestKind),eq(items.status,'pending'),eq(items.version,req.row.version))).returning({id:items.id});
 if(updated.length!==1)throw conflict();
 await tx.insert(items).values({tenantId:tenant,moduleSlug:slug,itemType:closureKind,title:'Private new visit closure receipt',
  status:'recorded',createdByUserId:actor,data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,
   reviewId:review?.id??null,state,reason,recordedAt}});
 return {grantId:row.id,request:await requestView(tx,tenant,row,g)};
}
const grantInfo=(row:Item,g:Grant)=>({id:row.id,version:row.version,expiresAt:g.expiresAt});
function dateWithinWindow(d:string,ms:number){
 // A civil-date preference is not a UTC appointment; include the prior UTC
 // date for organizations west of UTC and bound the future preference.
 const base=Date.parse(new Date(ms).toISOString().slice(0,10)+'T00:00:00Z');
 const offset=Date.parse(d+'T00:00:00Z')-base;return offset>=-day&&offset<=60*day;
}
export function registerPetNewVisitRequest(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],
 canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>,
 bookNative:(tx:Tx,tenantId:string,actorId:string,title:string,data:z.infer<typeof bookingCommand>['data'])=>Promise<Item>){
 const enabled=process.env.OPERATOROS_PET_NEW_VISIT_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID).success;
 const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096};
 const viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
 function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
 async function viewerActor(request:FastifyRequest){
  const c=await resolveTenantContext(request);if(!c)throw missing();
  (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return signed(request,false);
 }
 app.get(path+'/admin/availability',manager,async(request,reply)=>{
  try{
   const c=(request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext;
   if(!canManage(request)||!c)throw missing();
   let available=false;
   if(enabled&&c.tenantId===process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID){
    try{const actor=managerActor(request);await db.transaction(async tx=>{await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);});available=true;}
    catch(e){if(!(e instanceof Refusal))throw e;}
   }
   return {tenantId:c.tenantId,enabled:available};
  }catch(e){return failure(reply,request,e);}
 });
 if(!enabled)return;
 app.get(path+'/admin',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=pairQuery.parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const prior=await matchingActive(tx,actor.tenantId,input),info=prior?grantInfo(prior.row,prior.g):null;
    let who:Recipient,source:Awaited<ReturnType<typeof readSource>>;
    try{who=await exactRecipient(tx,actor.tenantId,input.recipientId);source=await readSource(tx,actor.tenantId,input);}
    catch(e){if(prior&&e instanceof Refusal)return {...input,tenantId:actor.tenantId,state:'stale',grant:info};throw e;}
    if(prior&&(!samePair(prior.g,input)||prior.g.membershipId!==who.membershipId||prior.g.accessId!==who.accessId||
       prior.g.sourceDigest!==source.sourceDigest||await now(tx)>=Date.parse(prior.g.expiresAt)))
      return {...input,tenantId:actor.tenantId,state:'stale',grant:info};
    return {...input,tenantId:actor.tenantId,state:prior?'granted':'available',grant:info,recipient:who,...source,
     request:prior?await requestView(tx,actor.tenantId,prior.row,prior.g):null};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin/queue',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request);z.object({}).strict().parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const rows=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.status,'active'))).limit(201);
    if(rows.length>200)throw conflict();
    const requests=[];
    for(const row of rows){
     try{
      const {g,preview}=await currentGrant(tx,actor.tenantId,row);
      const req=await requestView(tx,actor.tenantId,row,g);
      if(req)requests.push({householdId:g.householdId,householdVersion:g.householdVersion,petId:g.petId,petVersion:g.petVersion,recipientId:g.recipientId,
       grantId:row.id,preview,request:req});
     }catch(e){if(!(e instanceof Refusal))throw e;}
    }
    return {tenantId:actor.tenantId,requests};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin/closure-receipt',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=declineProof.parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
    if(!row)throw missing();const {g}=await currentGrant(tx,actor.tenantId,row);
    const req=await getRequest(tx,actor.tenantId,row,g);
    if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
    const review=await getReview(tx,actor.tenantId,row.id,req,g);
    if(input.reviewId!==(review?.id??null))throw conflict();
    const closure=await getClosure(tx,actor.tenantId,row,g,req,review);
    if(closure&&(closure.receipt.createdByUserId!==actor.userId||closure.d.state!=='declined'||closure.d.reason!==input.reason))throw conflict();
    return {tenantId:actor.tenantId,...input,closure:closure?.view??null};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin/draft',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=draftQuery.parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const {row,g,req,review}=await exactReviewed(tx,actor.tenantId,input);
    if(!dateWithinWindow(req.data.preferredDate,await now(tx))||await linkedBooking(tx,actor.tenantId,g,row,req,review))throw conflict();
    return {tenantId:actor.tenantId,grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,reviewId:review.id,
     householdId:g.householdId,householdVersion:g.householdVersion,petId:g.petId,petVersion:g.petVersion,
     serviceType:req.data.serviceType,preferredDate:req.data.preferredDate,preferredTime:req.data.preferredTime,state:'reviewed_for_draft'};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin/book-receipt',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=bookingProof.parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const {row,g,req,review}=await exactReviewed(tx,actor.tenantId,input);
    const existing=await linkedBooking(tx,actor.tenantId,g,row,req,review);
    if(existing&&(existing.receipt.createdByUserId!==actor.userId||existing.d.commandDigest!==input.commandDigest))throw conflict();
    return {tenantId:actor.tenantId,...input,booking:existing?.view??null};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.post(path+'/admin/book',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=bookingCommand.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    const {row,g,req,review}=await exactReviewed(tx,actor.tenantId,input);
    if(input.data.petId!==g.petId||input.data.serviceType!==req.data.serviceType||input.data.date!==req.data.preferredDate||
       input.data.startTime!==req.data.preferredTime)throw conflict();
    const commandDigest=hash([input.commandNonce,input.title,Object.entries(input.data).sort(([a],[b])=>a<b?-1:a>b?1:0)]);
    const existing=await linkedBooking(tx,actor.tenantId,g,row,req,review);
    if(existing){
     if(existing.receipt.createdByUserId!==actor.userId||existing.d.commandDigest!==commandDigest)throw conflict();
     return {booking:existing.view};
    }
    const ms=await now(tx);
    if(ms>=Date.parse(g.expiresAt)||!dateWithinWindow(req.data.preferredDate,ms))throw conflict();
    // All ordinary booking validation and activity insertion run inside this
    // same transaction and lock. No package allocation, payment or message.
    const visit=await bookNative(tx,actor.tenantId,actor.userId,input.title,input.data);
    const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:bookingKind,
     title:'Private new visit booking receipt',status:'recorded',createdByUserId:actor.userId,
     data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,reviewId:review.id,visitId:visit.id,
       commandDigest,duration:input.data.duration,recordedAt:new Date(ms).toISOString()}}).returning({id:items.id});
    return {booking:{id:receipt.id,recordedAt:new Date(ms).toISOString(),duration:input.data.duration,state:'booked_as_requested'}};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.post(path+'/admin',manager,async(request,reply)=>{
  try{
   const actor=managerActor(request),input=managerCommand.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
    if(input.action==='revoke'){
     const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.id,input.grantId))).limit(1);
     if(!row||row.data.petId!==input.petId||row.data.recipientId!==input.recipientId)throw missing();
     if(row.status==='revoked'&&row.version===input.expectedVersion+1)return {grantId:row.id,version:row.version,state:'revoked'};
     if(row.version!==input.expectedVersion)throw conflict();exactGrant(row);
     await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
     return {grantId:row.id,version:row.version+1,state:'revoked'};
    }
    if(input.action==='decline')return closeRequest(tx,actor.tenantId,actor.userId,input,'declined',input.reason);
    if(input.action==='review'){
     const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
     if(!row)throw missing();const {g}=await currentGrant(tx,actor.tenantId,row);
     const req=await getRequest(tx,actor.tenantId,row,g);if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
     const prior=await getReview(tx,actor.tenantId,row.id,req,g);
     if(await getClosure(tx,actor.tenantId,row,g,req,prior))throw conflict();
     if(prior)return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'reviewed_for_draft',review:prior};
     const ms=await now(tx);
     if(!dateWithinWindow(req.data.preferredDate,ms)||ms>=Date.parse(g.expiresAt))throw conflict();
     const recordedAt=new Date(ms).toISOString();
     const [r]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:reviewKind,
      title:'Private new visit draft review',status:'recorded',createdByUserId:actor.userId,
      data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,recordedAt}}).returning({id:items.id});
     return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'reviewed_for_draft',review:{id:r.id,recordedAt}};
    }
    if(actor.userId===input.recipientId)throw missing();
    const who=await exactRecipient(tx,actor.tenantId,input.recipientId),source=await readSource(tx,actor.tenantId,input);
    if(input.membershipId!==who.membershipId||input.accessId!==who.accessId||input.sourceDigest!==source.sourceDigest)throw conflict();
    const prior=await matchingActive(tx,actor.tenantId,input);
    if(prior){if(!samePair(prior.g,input))throw conflict();await currentGrant(tx,actor.tenantId,prior.row,who);
     return {grantId:prior.row.id,version:1,state:'granted',expiresAt:prior.g.expiresAt};}
    const ms=await now(tx),issuedAt=new Date(ms).toISOString(),expiresAt=new Date(ms+grantLife).toISOString();
    const {action:_action,confirmed:_confirmed,...fields}=input;
    const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:grantKind,
     title:'Private new visit request grant',status:'active',createdByUserId:actor.userId,data:{...fields,issuedAt,expiresAt}}).returning({id:items.id});
    return {grantId:row.id,version:1,state:'granted',expiresAt};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.get(path,viewer,async(request,reply)=>{
  try{
   const actor=await viewerActor(request),query=z.object({entry:z.literal('1').optional()}).strict().parse(request.query);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
    const rows=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.status,'active'),
     sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(201);
    if(rows.length>200||new Set(rows.map(r=>exactGrant(r).householdId)).size>1||new Set(rows.map(r=>exactGrant(r).petId)).size!==rows.length)throw conflict();
    const grants=[];
    for(const row of rows){try{const {g,preview}=await currentGrant(tx,actor.tenantId,row,who);
     grants.push({grantId:row.id,expiresAt:g.expiresAt,preview,request:await requestView(tx,actor.tenantId,row,g)});
    }catch(e){if(!(e instanceof Refusal))throw e;}}
    if(query.entry==='1')return {tenantId:actor.tenantId,recipientId:actor.userId,active:grants.length,
     attention:grants.filter(g=>!g.request).length,pending:grants.filter(g=>g.request?.state==='pending').length};
    return {tenantId:actor.tenantId,recipientId:actor.userId,grants};
   });
  }catch(e){return failure(reply,request,e);}
 });

 app.post(path+'/correct',viewer,async(request,reply)=>{
  try{const actor=await viewerActor(request),input=correctCommand.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
    const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.id,input.grantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
    if(!row)throw missing();const {g}=await currentGrant(tx,actor.tenantId,row,who),req=await getRequest(tx,actor.tenantId,row,g);
    if(!req||req.row.id!==input.requestId)throw conflict();
    const nextDigest=requestDigest(row.id,g,input);
    if(req.correction){const c=req.correction.data;if(c.commandId!==input.commandId||c.previousDigest!==input.requestDigest||c.newDigest!==nextDigest)throw conflict();
     return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};}
    if(req.row.status!=='pending'||req.row.version!==1||req.data.requestDigest!==input.requestDigest||nextDigest===input.requestDigest)throw conflict();
    const review=await getReview(tx,actor.tenantId,row.id,req,g);if(review||await getClosure(tx,actor.tenantId,row,g,req,review))throw conflict();
    await assertUnbooked(tx,actor.tenantId,row,g,req,review);
    const ms=await now(tx);if(ms>=Date.parse(g.expiresAt)||!dateWithinWindow(input.preferredDate,ms))throw conflict();
    const recordedAt=new Date(ms).toISOString(),data=requestSchema.parse({...req.data,serviceType:input.serviceType,preferredDate:input.preferredDate,preferredTime:input.preferredTime,requestDigest:nextDigest,recordedAt});
    const [saved]=await tx.update(items).set({data,version:2,updatedAt:new Date(ms)}).where(and(scope(actor.tenantId,requestKind),eq(items.id,req.row.id),eq(items.status,'pending'),eq(items.version,1))).returning();
    if(!saved)throw conflict();
    await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:correctionKind,title:'Private new visit preference correction',status:'recorded',createdByUserId:actor.userId,
     data:correctionSchema.parse({grantId:row.id,requestId:req.row.id,commandId:input.commandId,previousDigest:req.data.requestDigest,previousServiceType:req.data.serviceType,
      previousDate:req.data.preferredDate,previousTime:req.data.preferredTime,previousRecordedAt:req.data.recordedAt,newDigest:nextDigest,recordedAt})});
    return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.post(path+'/withdraw',viewer,async(request,reply)=>{
  try{
   const actor=await viewerActor(request),input=closePin.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);await exactRecipient(tx,actor.tenantId,actor.userId);
    return closeRequest(tx,actor.tenantId,actor.userId,input,'withdrawn','owner_withdrew');
   });
  }catch(e){return failure(reply,request,e);}
 });
 app.post(path,viewer,async(request,reply)=>{
  try{
   const actor=await viewerActor(request),input=ownerCommand.parse(request.body);
   return await db.transaction(async tx=>{
    await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
    const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,grantKind),eq(items.id,input.grantId),eq(items.status,'active'),
     sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
    if(!row)throw missing();const {g}=await currentGrant(tx,actor.tenantId,row,who);
    const expected=requestDigest(row.id,g,input),prior=await getRequest(tx,actor.tenantId,row,g);
    if(prior){if(prior.data.requestDigest!==expected)throw conflict();return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};}
    const ms=await now(tx);if(ms>=Date.parse(g.expiresAt)||!dateWithinWindow(input.preferredDate,ms))throw conflict();
    await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:requestKind,title:'Private new visit request',status:'pending',createdByUserId:actor.userId,
     data:{grantId:row.id,recipientId:g.recipientId,membershipId:g.membershipId,sourceDigest:g.sourceDigest,serviceType:input.serviceType,
      preferredDate:input.preferredDate,preferredTime:input.preferredTime,requestDigest:expected,recordedAt:new Date(ms).toISOString()}});
    return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
   });
  }catch(e){return failure(reply,request,e);}
 });
}
