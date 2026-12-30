import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {exactRecipient,verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';
import {petClassAttendanceWindow} from '../lib/industry/pet-class-calendar.js';
import {enforcePetGroupClass} from '../lib/industry/pet-group-class.js';

const slug='pet-service-manager';
const grantKind='industry_v1:private_owner_class_grant',requestKind='industry_v1:private_owner_class_request',receiptKind='industry_v1:private_owner_class_receipt';
const attendanceKind='industry_v1:private_owner_class_attendance_release';
const offerKind='industry_v1:private_owner_class_offer_release',offerReceiptKind='industry_v1:private_owner_class_offer_receipt';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const iso=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pair=z.object({householdId:id,householdVersion:version,petId:id,petVersion:version,classId:id,classVersion:version,recipientId:id}).strict();
const pairQuery=pair.extend({householdVersion:wireVersion,petVersion:wireVersion,classVersion:wireVersion}).strict();
const manage=z.discriminatedUnion('action',[
 pair.extend({action:z.literal('grant'),membershipId:id,accessId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('revoke'),grantId:id,recipientId:id,classId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('review'),grantId:id,requestId:id,requestDigest:digest,decision:z.enum(['seat','waitlist']),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('release_offer'),grantId:id,offerDigest:digest,confirmed:z.literal(true)}).strict(),
]);
const owner=z.object({grantId:id,confirmed:z.literal(true)}).strict();
const grantSchema=pair.extend({membershipId:id,accessId:id,sourceDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const requestSchema=z.object({grantId:id,recipientId:id,membershipId:id,sourceDigest:digest,requestDigest:digest,recordedAt:iso}).strict();
const receiptSchema=z.object({grantId:id,requestId:id,requestDigest:digest,decision:z.enum(['seat','waitlist']),nativeId:id,recordedAt:iso}).strict();
const nativeOffer=z.object({classId:id,petId:id,queuePosition:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),offerExpiresAt:iso,enrollmentId:id.optional()}).strict();
const offerGrant=z.object({grantId:id,requestId:id,recipientId:id,nativeId:id,nativeVersion:version,nativeExpiresAt:iso,offerDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const offerResult=z.object({offerId:id,offerDigest:digest,decision:z.enum(['accept','decline']),nativeVersion:version,enrollmentId:id.nullable(),recordedAt:iso}).strict();
const ownerOffer=z.object({grantId:id,offerId:id,offerDigest:digest,decision:z.enum(['accept','decline']),confirmed:z.literal(true)}).strict();
const ownerQueueWithdrawal=z.object({grantId:id,requestId:id,requestDigest:digest,confirmed:z.literal(true)}).strict();
const withdrawalKind='industry_v1:private_owner_class_queue_withdrawal';

const previewSchema=z.object({petName:z.string().trim().min(1).max(160),className:z.string().trim().min(1).max(100),
 date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),timeZone:z.string().min(1).max(100),
 duration:z.number().int().min(5).max(480),startsAtUtc:iso}).strict();
const attendancePair=pair.extend({enrollmentId:id,enrollmentVersion:version}).strict();
const attendanceQuery=attendancePair.extend({householdVersion:wireVersion,petVersion:wireVersion,classVersion:wireVersion,enrollmentVersion:wireVersion}).strict();
const attendanceManage=z.discriminatedUnion('action',[
 attendancePair.extend({action:z.literal('grant'),membershipId:id,accessId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('revoke'),grantId:id,enrollmentId:id,recipientId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
]);
const attendanceRelease=attendancePair.extend({membershipId:id,accessId:id,sourceDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const attendancePreview=previewSchema.extend({outcome:z.enum(['attended','no_show'])}).strict();
type AttendancePair=z.infer<typeof attendancePair>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;type Grant=z.infer<typeof grantSchema>;type Recipient=Awaited<ReturnType<typeof exactRecipient>>;
const grantLife=7*86400000,hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const missing=()=>new Refusal(404,'The exact household class request is unavailable.');
const changed=()=>new Refusal(409,'The selected class, pet, authorization or request changed. Review current evidence.');
const badState=(m:string)=>new Refusal(409,m);
const scope=(tenant:string,kind:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const keys=['householdId','householdVersion','petId','petVersion','classId','classVersion','recipientId'] as const;
const same=(a:Source,b:Source)=>keys.every(k=>a[k]===b[k]);
async function now(tx:Tx){const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
 const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();return ms;}
async function checkEligibility(tx:Tx,tenant:string,actorId:string,input:Source){
 // Native waitlist initial check verifies membership, prerequisites, conflicts,
 // duplicate and queue bounds. Its position calculation is throwaway, no write.
 await enforcePetGroupClass({tx,tenantId:tenant,kind:'class_waitlist',next:{status:'queued',data:{classId:input.classId,petId:input.petId}},
  actorId,badState,notFound:missing});
}
// Preserve the original series digest for existing releases. A canonical
// standalone occurrence has its own distinct digest domain, never a guessed
// time zone or a fallback for a missing/retired series.
async function classSourceEvidence(tx:Tx,tenant:string,session:Item){
 if(session.data.seriesId===undefined)return ['canonical-standalone',null] as const;
 if(typeof session.data.seriesId!=='string')throw changed();
 const [series]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:class_series'),eq(items.id,session.data.seriesId),eq(items.status,'published'))).limit(1).for('share');
 if(!series)throw changed();
 return [series.id,series.version] as const;
}
async function readSource(tx:Tx,tenant:string,input:Source){
 const fetch=async(kind:string,rowId:string,v:number,status:string)=>
  (await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,rowId),eq(items.version,v),eq(items.status,status))).limit(1).for('share'))[0];
 const household=await fetch('household',input.householdId,input.householdVersion,'active'),pet=await fetch('pet_profile',input.petId,input.petVersion,'active'),
  session=await fetch('group_class',input.classId,input.classVersion,'open');
 if(!household||!pet||!session||pet.data.householdId!==household.id)throw missing();
 const evidence=await classSourceEvidence(tx,tenant,session);
 const window=petClassAttendanceWindow(session.data);
 if(!window||window==='legacy'||window.start<=await now(tx))throw changed();
 const preview=previewSchema.safeParse({petName:pet.title,className:session.data.classLabel,date:session.data.date,time:session.data.startTime,
  timeZone:session.data.timeZone,duration:session.data.duration,startsAtUtc:session.data.startsAtUtc});
 if(!preview.success)throw changed();
 return {preview:preview.data,sourceDigest:hash([input.householdId,input.householdVersion,input.petId,input.petVersion,input.classId,input.classVersion,...evidence,preview.data]),startsAt:window.start};
}
function exactGrant(row:Item):Grant{
 const d=grantSchema.safeParse(row.data);
 if(!d.success||row.status!=='active'||row.version!==1||row.createdByUserId===d.data.recipientId||
  Date.parse(d.data.expiresAt)<=Date.parse(d.data.issuedAt)||Date.parse(d.data.expiresAt)-Date.parse(d.data.issuedAt)>grantLife)throw changed();
 return d.data;
}
async function activePair(tx:Tx,tenant:string,input:Source){
 const list=await tx.select().from(items).where(and(scope(tenant,grantKind),eq(items.status,'active'),or(
  sql`${items.data}->>'recipientId'=${input.recipientId}`,sql`${items.data}->>'petId'=${input.petId} and ${items.data}->>'classId'=${input.classId}`))).limit(201);
 if(list.length>200)throw changed();
 const pairs=list.map(row=>({row,g:exactGrant(row)}));
 if(pairs.some(p=>p.g.recipientId===input.recipientId&&p.g.householdId!==input.householdId||
  p.g.petId===input.petId&&p.g.classId===input.classId&&p.g.recipientId!==input.recipientId))throw changed();
 const matches=pairs.filter(p=>p.g.petId===input.petId&&p.g.classId===input.classId&&p.g.recipientId===input.recipientId);
 if(matches.length>1)throw changed();return matches[0]??null;
}
async function currentGrant(tx:Tx,tenant:string,row:Item,who?:Recipient){
 const g=exactGrant(row),recipient=who??await exactRecipient(tx,tenant,g.recipientId);
 if(recipient.userId!==g.recipientId||recipient.membershipId!==g.membershipId||recipient.accessId!==g.accessId||Date.parse(g.expiresAt)<=await now(tx))throw missing();
 const source=await readSource(tx,tenant,g);if(source.sourceDigest!==g.sourceDigest)throw changed();return {g,preview:source.preview};
}
// A completed class report is independently authorized. The earlier
// request grant ends at class start and is never used to expose attendance.
const attendanceKeys=[...keys,'enrollmentId','enrollmentVersion'] as const;
const sameAttendance=(a:AttendancePair,b:AttendancePair)=>attendanceKeys.every(k=>a[k]===b[k]);
async function attendanceSource(tx:Tx,tenant:string,p:AttendancePair){
 const fetch=async(kind:string,rowId:string,v:number,status?:string)=>
  (await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,rowId),eq(items.version,v),status?eq(items.status,status):undefined)).limit(1).for('share'))[0];
 const house=await fetch('household',p.householdId,p.householdVersion,'active'),pet=await fetch('pet_profile',p.petId,p.petVersion,'active'),
  session=await fetch('group_class',p.classId,p.classVersion,'completed'),enrollment=await fetch('class_enrollment',p.enrollmentId,p.enrollmentVersion);
 if(!house||!pet||!session||!enrollment||pet.data.householdId!==house.id||enrollment.data.petId!==pet.id||enrollment.data.classId!==session.id||
  !['attended','no_show'].includes(enrollment.status))throw missing();
 const evidence=await classSourceEvidence(tx,tenant,session);
 const window=petClassAttendanceWindow(session.data);
 if(!window||window==='legacy'||window.end>await now(tx))throw changed();
 const exact=await tx.select({id:items.id}).from(items).where(and(scope(tenant,'industry_v1:class_enrollment'),
  sql`${items.data}->>'petId'=${pet.id} and ${items.data}->>'classId'=${session.id} and ${items.status}<>'cancelled'`)).limit(2);
 if(exact.length!==1||exact[0].id!==enrollment.id)throw changed();
 const preview=attendancePreview.safeParse({petName:pet.title,className:session.data.classLabel,date:session.data.date,time:session.data.startTime,
  timeZone:session.data.timeZone,duration:session.data.duration,startsAtUtc:session.data.startsAtUtc,outcome:enrollment.status});
 if(!preview.success)throw changed();
 return {preview:preview.data,sourceDigest:hash([...attendanceKeys.map(k=>p[k]),...evidence,preview.data])};
}
function exactAttendance(row:Item){
 const parsed=attendanceRelease.safeParse(row.data);
 if(!parsed.success||row.status!=='active'||row.version!==1||row.createdByUserId===parsed.data.recipientId||
  Date.parse(parsed.data.expiresAt)-Date.parse(parsed.data.issuedAt)!==grantLife)throw changed();
 return parsed.data;
}
async function activeAttendance(tx:Tx,tenant:string,p:AttendancePair){
 const list=await tx.select().from(items).where(and(scope(tenant,attendanceKind),eq(items.status,'active'),or(
  sql`${items.data}->>'recipientId'=${p.recipientId}`,sql`${items.data}->>'enrollmentId'=${p.enrollmentId}`))).limit(201);
 if(list.length>200)throw changed();
 const pairs=list.map(row=>({row,g:exactAttendance(row)}));
 if(pairs.some(x=>x.g.recipientId===p.recipientId&&x.g.householdId!==p.householdId||x.g.enrollmentId===p.enrollmentId&&x.g.recipientId!==p.recipientId))throw changed();
 const matches=pairs.filter(x=>x.g.enrollmentId===p.enrollmentId&&x.g.recipientId===p.recipientId);
 if(matches.length>1)throw changed();
 return matches[0]??null;
}
async function currentAttendance(tx:Tx,tenant:string,row:Item,who?:Recipient){
 const g=exactAttendance(row),recipient=who??await exactRecipient(tx,tenant,g.recipientId);
 if(recipient.userId!==g.recipientId||recipient.membershipId!==g.membershipId||recipient.accessId!==g.accessId||Date.parse(g.expiresAt)<=await now(tx))throw missing();
 const source=await attendanceSource(tx,tenant,g);
 if(source.sourceDigest!==g.sourceDigest||(await activeAttendance(tx,tenant,g))?.row.id!==row.id)throw changed();
 return {g,...source};
}
async function attendanceReports(tx:Tx,tenant:string,who:Recipient){
 const rows=await tx.select().from(items).where(and(scope(tenant,attendanceKind),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${who.userId}`)).limit(201);
 if(rows.length>200)throw changed();
 const reports=[];
 for(const row of rows)try{
  const {g,preview}=await currentAttendance(tx,tenant,row,who);
  reports.push({grantId:row.id,issuedAt:g.issuedAt,expiresAt:g.expiresAt,preview});
 }catch(e){if(!(e instanceof Refusal))throw e;}
 return reports;
}
const requestDigest=(grantId:string,g:Grant)=>hash([grantId,g.recipientId,g.membershipId,g.sourceDigest]);
async function requestFor(tx:Tx,tenant:string,row:Item,g:Grant){
 const rows=await tx.select().from(items).where(and(scope(tenant,requestKind),sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
 if(!rows.length)return null;
 const [r]=rows,d=requestSchema.safeParse(r.data);
 if(rows.length!==1||r.status!=='pending'||r.version!==1||r.createdByUserId!==g.recipientId||!d.success||
  d.data.recipientId!==g.recipientId||d.data.membershipId!==g.membershipId||d.data.sourceDigest!==g.sourceDigest||
  d.data.requestDigest!==requestDigest(row.id,g)||d.data.recordedAt<g.issuedAt||d.data.recordedAt>=g.expiresAt)throw changed();
 return {r,d:d.data};
}
async function receiptFor(tx:Tx,tenant:string,grant:Item,g:Grant,req:NonNullable<Awaited<ReturnType<typeof requestFor>>>){
 const rows=await tx.select().from(items).where(and(scope(tenant,receiptKind),sql`${items.data}->>'requestId'=${req.r.id}`)).limit(2);
 if(!rows.length)return null;
 const [row]=rows,d=receiptSchema.safeParse(row.data);
 if(rows.length!==1||row.status!=='recorded'||row.version!==1||!d.success||d.data.grantId!==grant.id||d.data.requestDigest!==req.d.requestDigest||
  d.data.recordedAt<req.d.recordedAt||d.data.recordedAt>=g.expiresAt||row.createdByUserId===g.recipientId)throw changed();
 const kind=d.data.decision==='seat'?'class_enrollment':'class_waitlist';
 const [native]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,d.data.nativeId))).limit(1);
 if(!native||native.createdByUserId!==row.createdByUserId||native.data.petId!==g.petId||native.data.classId!==g.classId)throw changed();
 return {id:row.id,actorId:row.createdByUserId,nativeId:native.id,decision:d.data.decision,currentStage:native.status,recordedAt:d.data.recordedAt};
}
async function requestView(tx:Tx,tenant:string,row:Item,g:Grant,manager=false){
 const req=await requestFor(tx,tenant,row,g);if(!req)return null;
 const result=await receiptFor(tx,tenant,row,g,req);
 const receipt=result?{id:result.id,decision:result.decision,currentStage:result.currentStage,recordedAt:result.recordedAt,...(manager?{nativeId:result.nativeId}:{})}:null;
 return {id:req.r.id,digest:req.d.requestDigest,recordedAt:req.d.recordedAt,state:receipt?'reviewed':'pending',receipt};
}
// A reviewed waitlist request is not permission to claim a seat. Staff must
// separately release the exact native offer to the same authenticated viewer.
async function offerContext(tx:Tx,tenant:string,row:Item,g:Grant){
 const req=await requestFor(tx,tenant,row,g);
 if(!req)return null;
 const reviewed=await receiptFor(tx,tenant,row,g,req);
 if(!reviewed||reviewed.decision!=='waitlist')return null;
 const [native]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:class_waitlist'),eq(items.id,reviewed.nativeId))).limit(1);
 if(!native||native.data.classId!==g.classId||native.data.petId!==g.petId)throw changed();
 const releases=await tx.select().from(items).where(and(scope(tenant,offerKind),sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
 if(releases.length>1)throw changed();
 const release=releases[0],d=release?offerGrant.safeParse(release.data):null;
 if(release&&(!d?.success||release.status!=='active'||release.version!==1||release.createdByUserId===g.recipientId||
  d.data.grantId!==row.id||d.data.requestId!==req.r.id||d.data.recipientId!==g.recipientId||d.data.nativeId!==native.id||
  d.data.issuedAt<g.issuedAt||d.data.expiresAt>g.expiresAt||d.data.expiresAt>d.data.nativeExpiresAt||d.data.issuedAt>=d.data.expiresAt||
  d.data.offerDigest!==hash([row.id,req.r.id,req.d.requestDigest,g.sourceDigest,g.recipientId,g.membershipId,g.accessId,native.id,d.data.nativeVersion,d.data.nativeExpiresAt,d.data.expiresAt])))throw changed();
 return {req,native,release,d:d?.success?d.data:null};
}
async function offerRead(tx:Tx,tenant:string,row:Item,g:Grant,manager:boolean){
 const ctx=await offerContext(tx,tenant,row,g);if(!ctx)return null;
 const {req,native,release,d}=ctx,arrival=await now(tx);
 const parsed=nativeOffer.safeParse(native.data);
 if(release&&d){
  const results=await tx.select().from(items).where(and(scope(tenant,offerReceiptKind),sql`${items.data}->>'offerId'=${release.id}`)).limit(2);
  if(results.length){
   const [receipt]=results,r=offerResult.safeParse(receipt.data);
   if(results.length!==1||receipt.status!=='recorded'||receipt.version!==1||receipt.createdByUserId!==g.recipientId||!r.success||
    r.data.offerId!==release.id||r.data.offerDigest!==d.offerDigest||r.data.nativeVersion!==d.nativeVersion+1||
    r.data.recordedAt<d.issuedAt||r.data.recordedAt>=d.expiresAt||native.version!==r.data.nativeVersion||!parsed.success||
    parsed.data.offerExpiresAt!==d.nativeExpiresAt||native.status!==(r.data.decision==='accept'?'accepted':'withdrawn')||
    (r.data.decision==='accept'?(!r.data.enrollmentId||parsed.data.enrollmentId!==r.data.enrollmentId):r.data.enrollmentId!==null||parsed.data.enrollmentId!==undefined))throw changed();
   let enrollmentStage=null;
   if(r.data.enrollmentId){
    const [seat]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:class_enrollment'),eq(items.id,r.data.enrollmentId))).limit(1);
    if(!seat||seat.createdByUserId!==g.recipientId||seat.data.petId!==g.petId||seat.data.classId!==g.classId||
     !['reserved','attended','no_show','cancelled'].includes(seat.status))throw changed();
    enrollmentStage=seat.status;
   }
   return {state:r.data.decision==='accept'?'accepted' as const:'declined' as const,offerId:release.id,offerDigest:d.offerDigest,
    expiresAt:d.expiresAt,receiptId:receipt.id,recordedAt:r.data.recordedAt,enrollmentStage};
  }
  if(!parsed.success||native.status!=='offered'||native.version!==d.nativeVersion||parsed.data.offerExpiresAt!==d.nativeExpiresAt||
   parsed.data.enrollmentId!==undefined||arrival>=Date.parse(d.expiresAt))return {state:'unavailable' as const,offerId:release.id,offerDigest:d.offerDigest,expiresAt:d.expiresAt};
  return {state:'released' as const,offerId:release.id,offerDigest:d.offerDigest,expiresAt:d.expiresAt};
 }
 if(!manager||native.status!=='offered'||!parsed.success||parsed.data.enrollmentId!==undefined)return null;
 const expiresAt=new Date(Math.min(Date.parse(g.expiresAt),Date.parse(parsed.data.offerExpiresAt))).toISOString();
 if(arrival>=Date.parse(expiresAt))return null;
 const offerDigest=hash([row.id,req.r.id,req.d.requestDigest,g.sourceDigest,g.recipientId,g.membershipId,g.accessId,native.id,native.version,parsed.data.offerExpiresAt,expiresAt]);
 return {state:'available' as const,offerId:null,offerDigest,expiresAt};
}
async function audit(tx:Tx,tenantId:string,userId:string,action:string,entityType:string,entityId:string){
 await tx.insert(activityFeed).values({tenantId,userId,action,entityType,entityId,metadata:{moduleSlug:slug}});
}
function signed(request:FastifyRequest,manager:boolean){
 const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
 const c=r.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  !c.membershipRole||c.tenantId!==process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID||
  (manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
  (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
 return {tenantId:c.tenantId,userId:r.user.id};
}
function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
 if(error instanceof Refusal)return reply.code(error.status).send({error:error.status===404?missing().message:error.message});
 if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact class selection and confirmation.'});
 request.log.error('Pet household class request verification unavailable');return reply.code(503).send({error:'Could not verify the class request. Reload before retrying.'});
}
export function registerPetOwnerClass(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],canManage:(request:unknown)=>boolean,
 lock:(tx:Tx,tenant:string)=>Promise<void>,createNative:(tx:Tx,tenant:string,actor:string,kind:'class_enrollment'|'class_waitlist',data:{petId:string;classId:string})=>Promise<Item>){
 const enabled=process.env.OPERATOROS_PET_OWNER_CLASS_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID).success;
 const offerEnabled=enabled&&process.env.OPERATOROS_PET_OWNER_OFFER_ENABLED==='1';
 const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096},viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
 function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
 async function viewerActor(request:FastifyRequest){const c=await resolveTenantContext(request);if(!c)throw missing();
  (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return signed(request,false);}
 app.get(path+'/admin/availability',manager,async(request,reply)=>{
  try{const c=(request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext;if(!canManage(request)||!c)throw missing();
   let available=false;if(enabled&&c.tenantId===process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID){const a=managerActor(request);
    await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);});available=true;}
   return {tenantId:c.tenantId,enabled:available};}catch(e){return failure(reply,request,e);}
 });
 if(!enabled)return;
 app.get(path+'/attendance/admin',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=attendanceQuery.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const prior=await activeAttendance(tx,a.tenantId,p);
   const info=prior?{id:prior.row.id,version:prior.row.version,expiresAt:prior.g.expiresAt,enrollmentId:prior.g.enrollmentId,recipientId:prior.g.recipientId}:null;
   try{const who=await exactRecipient(tx,a.tenantId,p.recipientId),source=await attendanceSource(tx,a.tenantId,p);
    if(prior){const {g}=await currentAttendance(tx,a.tenantId,prior.row,who);if(!sameAttendance(g,p))throw changed();}
    return {...p,tenantId:a.tenantId,state:prior?'granted':'available',grant:info,recipient:who,...source};
   }catch(e){if(prior&&e instanceof Refusal)return {...p,tenantId:a.tenantId,state:'stale',grant:info};throw e;}
  });}catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/attendance/admin/revocation',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=z.object({grantId:id,enrollmentId:id,recipientId:id,expectedVersion:wireVersion}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
    const [row]=await tx.select().from(items).where(and(scope(a.tenantId,attendanceKind),eq(items.id,p.grantId))).limit(1);
    if(!row||row.status!=='revoked'||row.version!==p.expectedVersion+1||row.data.enrollmentId!==p.enrollmentId||row.data.recipientId!==p.recipientId)throw missing();
    return {tenantId:a.tenantId,grantId:row.id,enrollmentId:p.enrollmentId,recipientId:p.recipientId,version:row.version,state:'revoked'};
   });}catch(e){return failure(reply,request,e);}
 });
 app.post(path+'/attendance/admin',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=attendanceManage.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   if(p.action==='revoke'){
    const [row]=await tx.select().from(items).where(and(scope(a.tenantId,attendanceKind),eq(items.id,p.grantId))).limit(1);
    if(!row||row.data.enrollmentId!==p.enrollmentId||row.data.recipientId!==p.recipientId)throw missing();
    if(row.status==='revoked'&&row.version===p.expectedVersion+1)return {grantId:row.id,state:'revoked'};
    if(row.version!==p.expectedVersion)throw changed();exactAttendance(row);
    await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
    await audit(tx,a.tenantId,a.userId,'pet_owner_class_attendance_revoked',attendanceKind,row.id);
    return {grantId:row.id,state:'revoked'};
   }
   const who=await exactRecipient(tx,a.tenantId,p.recipientId),source=await attendanceSource(tx,a.tenantId,p);
   if(who.membershipId!==p.membershipId||who.accessId!==p.accessId||source.sourceDigest!==p.sourceDigest||a.userId===p.recipientId)throw changed();
   const prior=await activeAttendance(tx,a.tenantId,p);
   if(prior){const {g}=await currentAttendance(tx,a.tenantId,prior.row,who);
    if(!sameAttendance(g,p)||prior.row.createdByUserId!==a.userId)throw changed();
    return {grantId:prior.row.id,state:'granted'};
   }
   const ms=await now(tx),data=attendanceRelease.parse({...Object.fromEntries(attendanceKeys.map(k=>[k,p[k]])),
    membershipId:who.membershipId,accessId:who.accessId,sourceDigest:source.sourceDigest,issuedAt:new Date(ms).toISOString(),expiresAt:new Date(ms+grantLife).toISOString()});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:attendanceKind,title:'Private completed class attendance release',
    status:'active',data,createdByUserId:a.userId}).returning({id:items.id});
   await audit(tx,a.tenantId,a.userId,'pet_owner_class_attendance_granted',attendanceKind,row.id);
   return {grantId:row.id,state:'granted'};
  });}catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/attendance',viewer,async(request,reply)=>{
  try{const a=await viewerActor(request);z.object({}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId);
    return {tenantId:a.tenantId,recipientId:a.userId,reports:await attendanceReports(tx,a.tenantId,who)};
   });}catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=pairQuery.parse(request.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const prior=await activePair(tx,a.tenantId,p);
   const info=prior?{id:prior.row.id,version:prior.row.version,expiresAt:prior.g.expiresAt,classId:prior.g.classId,recipientId:prior.g.recipientId}:null;
   try{const who=await exactRecipient(tx,a.tenantId,p.recipientId),source=await readSource(tx,a.tenantId,p);
    if(prior){const {g}=await currentGrant(tx,a.tenantId,prior.row,who);if(!same(g,p))throw changed();
     return {...p,tenantId:a.tenantId,state:'granted',grant:info,recipient:who,preview:source.preview,sourceDigest:source.sourceDigest,request:await requestView(tx,a.tenantId,prior.row,g,true),...(offerEnabled?{offer:await offerRead(tx,a.tenantId,prior.row,g,true)}:{})};}
    await checkEligibility(tx,a.tenantId,a.userId,p);return {...p,tenantId:a.tenantId,state:'available',grant:null,recipient:who,preview:source.preview,sourceDigest:source.sourceDigest,request:null};
   }catch(e){if(prior&&e instanceof Refusal)return {...p,tenantId:a.tenantId,state:'stale',grant:info};throw e;}
  });}catch(e){return failure(reply,request,e);}
 });
 app.get(path+'/admin/revocation',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=z.object({grantId:id,recipientId:id,classId:id,expectedVersion:wireVersion}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
    const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId))).limit(1);
    if(!row||row.status!=='revoked'||row.version!==p.expectedVersion+1||row.data.classId!==p.classId||row.data.recipientId!==p.recipientId)throw missing();
    return {tenantId:a.tenantId,grantId:row.id,classId:p.classId,recipientId:p.recipientId,version:row.version,state:'revoked'};
   });}catch(e){return failure(reply,request,e);}
 });
 app.post(path+'/admin',manager,async(request,reply)=>{
  try{const a=managerActor(request),p=manage.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   if(p.action==='grant'){
    const who=await exactRecipient(tx,a.tenantId,p.recipientId),source=await readSource(tx,a.tenantId,p);
    if(who.membershipId!==p.membershipId||who.accessId!==p.accessId||source.sourceDigest!==p.sourceDigest||a.userId===p.recipientId)throw changed();
    const prior=await activePair(tx,a.tenantId,p);if(prior){const {g}=await currentGrant(tx,a.tenantId,prior.row,who);
     if(!same(g,p)||prior.row.createdByUserId!==a.userId)throw changed();return {grantId:prior.row.id,state:'granted'};}
    await checkEligibility(tx,a.tenantId,a.userId,p);
    const ms=await now(tx),expires=Math.min(ms+grantLife,source.startsAt);if(expires<=ms)throw changed();
    const data=grantSchema.parse({...Object.fromEntries(keys.map(k=>[k,p[k]])),membershipId:who.membershipId,accessId:who.accessId,
     sourceDigest:source.sourceDigest,issuedAt:new Date(ms).toISOString(),expiresAt:new Date(expires).toISOString()});
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:grantKind,title:'Private class request grant',status:'active',data,createdByUserId:a.userId}).returning({id:items.id});
    await audit(tx,a.tenantId,a.userId,'pet_owner_class_granted',grantKind,row.id);return {grantId:row.id,state:'granted'};
   }
   const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId))).limit(1);if(!row)throw missing();
   if(p.action==='revoke'){
    if(row.data.classId!==p.classId||row.data.recipientId!==p.recipientId)throw missing();
    if(row.status==='revoked'&&row.version===p.expectedVersion+1)return {grantId:row.id,state:'revoked'};
    if(row.version!==p.expectedVersion)throw changed();exactGrant(row);
    await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
    await audit(tx,a.tenantId,a.userId,'pet_owner_class_revoked',grantKind,row.id);return {grantId:row.id,state:'revoked'};
   }
   const {g}=await currentGrant(tx,a.tenantId,row);
   if(p.action==='release_offer'){
    if(!offerEnabled)throw missing();
    const ctx=await offerContext(tx,a.tenantId,row,g),offer=await offerRead(tx,a.tenantId,row,g,true);
    if(!ctx||!offer||offer.offerDigest!==p.offerDigest)throw changed();
    if(offer.state==='released'&&ctx.release?.createdByUserId===a.userId)return {grantId:row.id,offer};
    if(offer.state!=='available'||ctx.release)throw changed();
    const native=nativeOffer.parse(ctx.native.data),ms=await now(tx);
    if(ms>=Date.parse(offer.expiresAt))throw changed();
    const data=offerGrant.parse({grantId:row.id,requestId:ctx.req.r.id,recipientId:g.recipientId,nativeId:ctx.native.id,nativeVersion:ctx.native.version,
     nativeExpiresAt:native.offerExpiresAt,offerDigest:offer.offerDigest,issuedAt:new Date(ms).toISOString(),expiresAt:offer.expiresAt});
    const [release]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:offerKind,status:'active',
     title:'Private exact waitlist offer release',data,createdByUserId:a.userId}).returning({id:items.id});
    await audit(tx,a.tenantId,a.userId,'pet_owner_class_offer_released',offerKind,release.id);
    return {grantId:row.id,offer:await offerRead(tx,a.tenantId,row,g,true)};
   }
   const req=await requestFor(tx,a.tenantId,row,g);
   if(!req||req.r.id!==p.requestId||req.d.requestDigest!==p.requestDigest)throw changed();
   const prior=await receiptFor(tx,a.tenantId,row,g,req);
   if(prior){if(prior.actorId!==a.userId||prior.decision!==p.decision)throw changed();return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g,true)};}
   const kind=p.decision==='seat'?'class_enrollment':'class_waitlist';
   const native=await createNative(tx,a.tenantId,a.userId,kind,{petId:g.petId,classId:g.classId});
   const ms=await now(tx);if(ms>=Date.parse(g.expiresAt))throw missing();
   const data=receiptSchema.parse({grantId:row.id,requestId:req.r.id,requestDigest:req.d.requestDigest,decision:p.decision,nativeId:native.id,recordedAt:new Date(ms).toISOString()});
   const [receipt]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private class request review receipt',data,createdByUserId:a.userId}).returning({id:items.id});
   await audit(tx,a.tenantId,a.userId,'pet_owner_class_reviewed',receiptKind,receipt.id);return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g,true)};
  });}catch(e){return failure(reply,request,e);}
 });
 app.get(path,viewer,async(request,reply)=>{
  try{const a=await viewerActor(request),q=z.object({entry:z.literal('1').optional()}).strict().parse(request.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId);
    const rows=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(201);
    if(rows.length>200)throw changed();const grants=[];
    for(const row of rows)try{const {g,preview}=await currentGrant(tx,a.tenantId,row,who),view=await requestView(tx,a.tenantId,row,g);
     if(!view||view.state==='pending')await checkEligibility(tx,a.tenantId,a.userId,g);
     grants.push({grantId:row.id,expiresAt:g.expiresAt,preview,request:view,...(offerEnabled?{offer:await offerRead(tx,a.tenantId,row,g,false)}:{})});}catch(e){if(!(e instanceof Refusal))throw e;}
    if(q.entry){
     const active=grants.length+(await attendanceReports(tx,a.tenantId,who)).length;if(active>200)throw changed();
     return {tenantId:a.tenantId,recipientId:a.userId,active,attention:grants.filter(g=>!g.request||g.offer?.state==='released').length,pending:grants.filter(g=>g.request?.state==='pending').length};
    }
    return {tenantId:a.tenantId,recipientId:a.userId,grants};
   });
  }catch(e){return failure(reply,request,e);}
 });
 if(offerEnabled)app.post(path+'/offer',viewer,async(request,reply)=>{
  try{const a=await viewerActor(request),p=ownerOffer.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId);
   const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(1);
   if(!row)throw missing();
   const {g}=await currentGrant(tx,a.tenantId,row,who),ctx=await offerContext(tx,a.tenantId,row,g),offer=await offerRead(tx,a.tenantId,row,g,false);
   if(!ctx?.release||!ctx.d||!offer||offer.offerId!==p.offerId||offer.offerDigest!==p.offerDigest)throw missing();
   const decided=p.decision==='accept'?'accepted':'declined';
   if(offer.state==='accepted'||offer.state==='declined'){if(offer.state!==decided)throw changed();return {grantId:row.id,offer};}
   if(offer.state!=='released'||await now(tx)>=Date.parse(offer.expiresAt))throw changed();
   // Native transition + seat allocation use the same lock/transaction as the
   // ordinary manager path. Viewer authority is only this separately released row.
   const native=ctx.native,d=nativeOffer.parse(native.data),status=p.decision==='accept'?'accepted':'withdrawn';
   const next={status,data:{...d} as Record<string,string|number|boolean|null>};
   await enforcePetGroupClass({tx,tenantId:a.tenantId,kind:'class_waitlist',next,current:native,actorId:a.userId,badState,notFound:missing});
   const saved=nativeOffer.parse(next.data),ms=await now(tx);
   if(ms>=Date.parse(offer.expiresAt))throw changed();
   const [updated]=await tx.update(items).set({status,data:saved,version:native.version+1,updatedAt:new Date(ms)})
    .where(and(scope(a.tenantId,'industry_v1:class_waitlist'),eq(items.id,native.id),eq(items.version,native.version),eq(items.status,'offered'))).returning();
   if(!updated)throw changed();
   const data=offerResult.parse({offerId:ctx.release.id,offerDigest:p.offerDigest,decision:p.decision,nativeVersion:updated.version,
    enrollmentId:saved.enrollmentId??null,recordedAt:new Date(ms).toISOString()});
   const [receipt]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:offerReceiptKind,status:'recorded',
    title:'Private waitlist offer response receipt',data,createdByUserId:a.userId}).returning({id:items.id});
   await audit(tx,a.tenantId,a.userId,'pet_owner_class_offer_'+p.decision,offerReceiptKind,receipt.id);
   return {grantId:row.id,offer:await offerRead(tx,a.tenantId,row,g,false)};
  });}catch(e){return failure(reply,request,e);}
 });

 // An exact household may leave its own still-queued native waitlist before
 // any offer exists. A concurrent offer, seat or another household's row is
 // never withdrawn through this action. Keep the manager review and queue
 // history, release no paid credit, and never promote another member here.
 if(offerEnabled)app.post(path+'/withdraw-queue',viewer,async(request,reply)=>{try{
  const a=await viewerActor(request),p=ownerQueueWithdrawal.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId);
   const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(1);
   if(!row)throw missing();const {g}=await currentGrant(tx,a.tenantId,row,who),ctx=await offerContext(tx,a.tenantId,row,g);
   if(!ctx||ctx.req.r.id!==p.requestId||ctx.req.d.requestDigest!==p.requestDigest||ctx.release)throw changed();
   const prior=await tx.select().from(items).where(and(scope(a.tenantId,withdrawalKind),sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
   if(prior.length){const r=prior[0];if(prior.length!==1||r.createdByUserId!==a.userId||r.status!=='recorded'||r.version!==1||r.data.requestId!==p.requestId||r.data.requestDigest!==p.requestDigest||r.data.nativeId!==ctx.native.id||r.data.nativeVersion!==ctx.native.version||ctx.native.status!=='withdrawn')throw changed();return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g)};}
   const native=ctx.native;if(native.status!=='queued'||native.data.offerExpiresAt!==undefined||native.data.enrollmentId!==undefined)throw changed();
   const next={status:'withdrawn',data:{...native.data}};await enforcePetGroupClass({tx,tenantId:a.tenantId,kind:'class_waitlist',next,current:native,actorId:a.userId,badState,notFound:missing});
   const ms=await now(tx);if(ms>=Date.parse(g.expiresAt))throw missing();const [updated]=await tx.update(items).set({status:'withdrawn',data:next.data,version:native.version+1,updatedAt:new Date(ms)}).where(and(scope(a.tenantId,'industry_v1:class_waitlist'),eq(items.id,native.id),eq(items.version,native.version),eq(items.status,'queued'))).returning();if(!updated)throw changed();
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:withdrawalKind,status:'recorded',title:'Private household queue withdrawal receipt',createdByUserId:a.userId,data:{grantId:row.id,requestId:p.requestId,requestDigest:p.requestDigest,nativeId:native.id,nativeVersion:updated.version,recordedAt:new Date(ms).toISOString()}}).returning();
   await audit(tx,a.tenantId,a.userId,'pet_owner_class_queue_withdrawn',withdrawalKind,saved.id);return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g)};
  });}catch(e){return failure(reply,request,e);}});
 app.post(path,viewer,async(request,reply)=>{
  try{const a=await viewerActor(request),p=owner.parse(request.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId);
   const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(1);
   if(!row)throw missing();const {g}=await currentGrant(tx,a.tenantId,row,who);
   const prior=await requestFor(tx,a.tenantId,row,g);if(prior)return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g)};
   await checkEligibility(tx,a.tenantId,a.userId,g);const ms=await now(tx);if(ms>=Date.parse(g.expiresAt))throw missing();
   const data=requestSchema.parse({grantId:row.id,recipientId:g.recipientId,membershipId:g.membershipId,sourceDigest:g.sourceDigest,
    requestDigest:requestDigest(row.id,g),recordedAt:new Date(ms).toISOString()});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:requestKind,title:'Private class enrollment request',status:'pending',data,createdByUserId:a.userId}).returning({id:items.id});
   await audit(tx,a.tenantId,a.userId,'pet_owner_class_requested',requestKind,saved.id);return {grantId:row.id,request:await requestView(tx,a.tenantId,row,g)};
  });}catch(e){return failure(reply,request,e);}
 });
}
