import {createHash} from 'node:crypto';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {tenantHasModuleEntitlement,resolveTenantModuleAccess} from '../tenant-entitlements.js';
const slug='pet-service-manager';
const granted='industry_v1:private_owner_timing_grant',requested='industry_v1:private_owner_timing_request',
  verified='industry_v1:private_owner_timing_verification',withdrawn='industry_v1:private_owner_timing_withdrawal',corrected='industry_v1:private_owner_timing_correction',declined='industry_v1:private_owner_timing_decline',staffKind='industry_v1:staff_request_intake';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const iso=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const window=z.enum(['morning','afternoon','evening','any']);
const pair=z.object({householdId:id,householdVersion:version,petId:id,petVersion:version,visitId:id,visitVersion:version,recipientId:id}).strict();
const query=pair.extend({householdVersion:wireVersion,petVersion:wireVersion,visitVersion:wireVersion}).strict();
const declineReason=z.enum(['requested_window_unavailable','original_visit_needed','contact_office_for_options']);
const manageCommand=z.discriminatedUnion('action',[
  pair.extend({action:z.literal('grant'),membershipId:id,accessId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),grantId:id,recipientId:id,visitId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('verify'),grantId:id,requestId:id,requestDigest:digest,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('decline'),grantId:id,requestId:id,requestDigest:digest,reason:declineReason,confirmed:z.literal(true)}).strict(),
]);
const ownerCommand=z.object({grantId:id,preferredDate:date,preferredWindow:window,confirmed:z.literal(true)}).strict();
const withdrawCommand=z.object({grantId:id,requestId:id,requestDigest:digest,confirmed:z.literal(true)}).strict();
const correctCommand=withdrawCommand.extend({preferredDate:date,preferredWindow:window}).strict();
const correctionSchema=z.object({grantId:id,requestId:id,priorDigest:digest,priorDate:date,priorWindow:window,correctedDigest:digest,recordedAt:iso}).strict();
const grantSchema=pair.extend({membershipId:id,accessId:id,sourceDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const requestSchema=z.object({grantId:id,recipientId:id,membershipId:id,sourceDigest:digest,
  preferredDate:date,preferredWindow:window,requestDigest:digest,recordedAt:iso}).strict();
const withdrawalSchema=z.object({grantId:id,requestId:id,requestDigest:digest,recordedAt:iso}).strict();
const verificationSchema=z.object({grantId:id,requestId:id,requestDigest:digest,staffIntakeId:id,recordedAt:iso}).strict();
const previewSchema=z.object({petName:z.string().trim().min(1).max(160),bookingDate:date,bookingTime:time}).strict();
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day=86_400_000,grantLife=7*day;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;
type Grant=z.infer<typeof grantSchema>;
type RequestData=z.infer<typeof requestSchema>;
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
type Preview=z.infer<typeof previewSchema>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact household timing request is unavailable.');
const conflict=()=>new Refusal(409,'The selected booking, authorization or timing request changed. Recheck before continuing.');
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));

async function now(tx:Tx){
  const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
  const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw conflict();return ms;
}
async function exactRecipient(tx:Tx,tenantId:string,userId:string):Promise<Recipient>{
  // The customer gets no ordinary Pet module rights. The specific saved
  // viewer membership and explicit deny row must both remain unchanged.
  const result=await tx.execute<Recipient>(sql`
    SELECT u.id AS "userId", m.id AS "membershipId", a.id AS "accessId", u.name, u.email
    FROM tenant_users m JOIN users u ON u.id=m.user_id
    JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
    JOIN modules mod ON mod.id=a.module_id
    JOIN tenants t ON t.id=m.tenant_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role='viewer'
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
      AND mod.status IN ('live','active','beta') AND t.status='active'
    FOR SHARE OF m,u,a,mod,t
  `);
  if(result.rows.length!==1)throw missing();
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(decision.hasAccess||decision.reason!=='explicit_deny'||decision.viaPlatformRole||
    !await tenantHasModuleEntitlement(tenantId,slug))throw missing();
  return result.rows[0];
}
async function verifyCurrentManager(tx:Tx,tenantId:string,userId:string){
  const current=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role IN ('owner','admin','member')
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
  if(current.rows.length!==1)throw missing();
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenantId} AND a.user_id=${userId} AND mod.slug=${slug} FOR SHARE OF a`);
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(!decision.hasAccess||decision.viaPlatformRole||!(decision.accessLevel==='manager'||
    decision.accessLevel==='user'&&['owner','admin'].includes(current.rows[0].role)))throw missing();
}

async function readSource(tx:Tx,tenantId:string,input:Source){
  const fetch=async(kind:string,rowId:string,exactVersion:number,status:string)=>
    (await tx.select().from(items).where(and(scope(tenantId,'industry_v1:'+kind),eq(items.id,rowId),
      eq(items.version,exactVersion),eq(items.status,status))).limit(1).for('share'))[0];
  const household=await fetch('household',input.householdId,input.householdVersion,'active');
  const pet=await fetch('pet_profile',input.petId,input.petVersion,'active');
  const visit=await fetch('service_booking',input.visitId,input.visitVersion,'booked');
  if(!household||!pet||!visit||pet.data.householdId!==household.id||visit.data.petId!==pet.id)throw missing();
  const preview=previewSchema.safeParse({petName:pet.title,bookingDate:visit.data.date,bookingTime:visit.data.startTime});
  if(!preview.success)throw missing();
  // Only this exact booking/date/time and pet name is proposed for release.
  // Not even a report grant can convey this distinct authority.
  const sourceDigest=hash([input.householdId,input.householdVersion,input.petId,input.petVersion,input.visitId,input.visitVersion,preview.data]);
  return {preview:preview.data,sourceDigest};
}
const samePair=(a:Source,b:Source)=>a.householdId===b.householdId&&a.householdVersion===b.householdVersion&&
  a.petId===b.petId&&a.petVersion===b.petVersion&&a.visitId===b.visitId&&a.visitVersion===b.visitVersion&&a.recipientId===b.recipientId;
function exactGrant(row:Item):Grant{
  const d=grantSchema.safeParse(row.data);
  if(!d.success||row.status!=='active'||row.version!==1||row.deletedAt||
    Date.parse(d.data.expiresAt)-Date.parse(d.data.issuedAt)!==grantLife||row.createdByUserId===d.data.recipientId)throw conflict();
  return d.data;
}
async function matchingActive(tx:Tx,tenantId:string,input:Source){
  const list=await tx.select().from(items).where(and(scope(tenantId,granted),eq(items.status,'active'),
    or(sql`${items.data}->>'recipientId'=${input.recipientId}`,sql`${items.data}->>'visitId'=${input.visitId}`))).limit(201);
  if(list.length>200)throw conflict();
  const parsed=list.map(row=>({row,data:exactGrant(row)}));
  if(parsed.some(x=>x.data.recipientId===input.recipientId&&x.data.householdId!==input.householdId||
    x.data.visitId===input.visitId&&x.data.recipientId!==input.recipientId))throw conflict();
  const matches=parsed.filter(x=>x.data.visitId===input.visitId&&x.data.recipientId===input.recipientId);
  if(matches.length>1)throw conflict();return matches[0]??null;
}
async function boundGrant(tx:Tx,tenantId:string,row:Item,recipient?:Recipient){
  const g=exactGrant(row);
  const who=recipient??await exactRecipient(tx,tenantId,g.recipientId);
  if(who.userId!==g.recipientId||who.membershipId!==g.membershipId||who.accessId!==g.accessId||
    await now(tx)>=Date.parse(g.expiresAt))throw missing();
  const match=await matchingActive(tx,tenantId,g);
  if(match?.row.id!==row.id)throw conflict();
  return {g,who};
}
async function currentGrant(tx:Tx,tenantId:string,row:Item,recipient?:Recipient){
  const {g,who}=await boundGrant(tx,tenantId,row,recipient);
  const source=await readSource(tx,tenantId,g);
  if(source.sourceDigest!==g.sourceDigest)throw conflict();
  return {g,who,...source};
}
const requestDigest=(grantId:string,g:Grant,preferredDate:string,preferredWindow:string)=>
  hash([grantId,g.recipientId,g.membershipId,g.sourceDigest,preferredDate,preferredWindow]);
async function getRequest(tx:Tx,tenantId:string,row:Item,g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,requested),
    sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
  if(!found.length)return null;
  const [r]=found,d=requestSchema.safeParse(r.data);
  if(found.length!==1||r.deletedAt||!(r.status==='pending'&&[1,2].includes(r.version)||['withdrawn','declined'].includes(r.status)&&[2,3].includes(r.version))||r.createdByUserId!==g.recipientId||!d.success||
    d.data.recipientId!==g.recipientId||d.data.grantId!==row.id||d.data.membershipId!==g.membershipId||d.data.sourceDigest!==g.sourceDigest||
    d.data.requestDigest!==requestDigest(row.id,g,d.data.preferredDate,d.data.preferredWindow)||
    d.data.recordedAt<g.issuedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
  const witnesses=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,corrected),
    sql`${items.data}->>'requestId'=${r.id}`)).limit(2);
  const correctedVersion=r.version===(r.status==='pending'?2:3);
  if(witnesses.length!==(correctedVersion?1:0))throw conflict();
  let correction:null|{id:string;priorDigest:string;priorDate:string;priorWindow:z.infer<typeof window>;recordedAt:string}=null;
  if(correctedVersion){
    const [w]=witnesses,v=correctionSchema.safeParse(w.data);
    if(!v.success||w.deletedAt||w.status!=='recorded'||w.version!==1||w.createdByUserId!==g.recipientId||
      v.data.grantId!==row.id||v.data.requestId!==r.id||v.data.priorDigest!==requestDigest(row.id,g,v.data.priorDate,v.data.priorWindow)||
      v.data.correctedDigest!==d.data.requestDigest||v.data.correctedDigest===v.data.priorDigest||v.data.recordedAt<d.data.recordedAt||v.data.recordedAt>=g.expiresAt)throw conflict();
    correction={id:w.id,priorDigest:v.data.priorDigest,priorDate:v.data.priorDate,priorWindow:v.data.priorWindow,recordedAt:v.data.recordedAt};
  }
  return {row:r,data:d.data,correction};
}
async function getWithdrawal(tx:Tx,tenantId:string,grantId:string,request:{row:Item;data:RequestData;correction?:{recordedAt:string}|null},g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,withdrawn),
    sql`${items.data}->>'requestId'=${request.row.id}`)).limit(2);
  if(!found.length){if(request.row.status==='withdrawn')throw conflict();return null;}
  const [r]=found,d=withdrawalSchema.safeParse(r.data);
  if(found.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||request.row.status!=='withdrawn'||
    r.createdByUserId!==g.recipientId||!d.success||d.data.grantId!==grantId||d.data.requestId!==request.row.id||
    d.data.requestDigest!==request.data.requestDigest||d.data.recordedAt<(request.correction?.recordedAt??request.data.recordedAt)||d.data.recordedAt>=g.expiresAt)throw conflict();
  return {id:r.id,recordedAt:d.data.recordedAt};
}
async function getDecline(tx:Tx,tenantId:string,grantId:string,request:{row:Item;data:RequestData;correction?:{recordedAt:string}|null},g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,declined),sql`${items.data}->>'requestId'=${request.row.id}`)).limit(2);
  if(!found.length){if(request.row.status==='declined')throw conflict();return null;}
  const [r]=found,d=withdrawalSchema.extend({reason:declineReason}).strict().safeParse(r.data);
  if(found.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||request.row.status!=='declined'||r.createdByUserId===g.recipientId||!id.safeParse(r.createdByUserId).success||!d.success||
    d.data.grantId!==grantId||d.data.requestId!==request.row.id||d.data.requestDigest!==request.data.requestDigest||d.data.recordedAt<(request.correction?.recordedAt??request.data.recordedAt)||d.data.recordedAt>=g.expiresAt)throw conflict();
  return {id:r.id,reason:d.data.reason,recordedAt:d.data.recordedAt};
}
async function getVerification(tx:Tx,tenantId:string,grantId:string,request:{row:Item;data:RequestData;correction?:{recordedAt:string}|null},g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,verified),
    sql`${items.data}->>'requestId'=${request.row.id}`)).limit(2);
  if(!found.length)return null;
  const [v]=found,d=verificationSchema.safeParse(v.data);
  if(found.length!==1||request.row.status!=='pending'||v.deletedAt||v.status!=='recorded'||v.version!==1||v.createdByUserId===g.recipientId||!d.success||
    d.data.grantId!==grantId||d.data.requestId!==request.row.id||d.data.requestDigest!==request.data.requestDigest||
    d.data.recordedAt<(request.correction?.recordedAt??request.data.recordedAt)||d.data.recordedAt>=g.expiresAt)throw conflict();
  const [staff]=await tx.select().from(items).where(and(scope(tenantId,staffKind),eq(items.id,d.data.staffIntakeId))).limit(1);
  if(!staff||staff.createdByUserId!==v.createdByUserId||staff.data.recordedBy!==v.createdByUserId||
    staff.data.householdId!==g.householdId||staff.data.petId!==g.petId||staff.data.visitId!==g.visitId||staff.data.visitVersion!==g.visitVersion||
    staff.data.requestType!=='alternate_time'||staff.data.source!=='existing_verified_request'||staff.data.staffVerified!==true||
    staff.data.preferredDate!==request.data.preferredDate||staff.data.preferredWindow!==request.data.preferredWindow||
    !['pending','follow_up_reviewed','declined','closed_stale'].includes(staff.status))throw conflict();
  return {id:v.id,staffIntakeId:staff.id,recordedAt:d.data.recordedAt};
}
async function requestView(tx:Tx,tenantId:string,row:Item,g:Grant,forManager=false){
  const req=await getRequest(tx,tenantId,row,g);if(!req)return null;
  const closure=await getWithdrawal(tx,tenantId,row.id,req,g),decline=await getDecline(tx,tenantId,row.id,req,g),review=await getVerification(tx,tenantId,row.id,req,g);
  return {id:req.row.id,digest:req.data.requestDigest,preferredDate:req.data.preferredDate,preferredWindow:req.data.preferredWindow,
    recordedAt:req.data.recordedAt,...(req.correction?{correction:{id:req.correction.id,priorDate:req.correction.priorDate,priorWindow:req.correction.priorWindow,recordedAt:req.correction.recordedAt}}:{}),state:closure?'withdrawn':decline?'declined':review?'verified_for_staff':'pending',...(closure?{withdrawal:closure}:{}),...(decline?{decline}:{}),verification:review?
      {id:review.id,recordedAt:review.recordedAt,...(forManager?{staffIntakeId:review.staffIntakeId}:{})}:null};
}

export {slug,granted,requested,verified,withdrawn,corrected,declined,staffKind,id,version,query,manageCommand,ownerCommand,withdrawCommand,correctCommand,date,time,iso,digest,hash,day,grantLife,Refusal,missing,conflict,scope,
 now,exactRecipient,verifyCurrentManager,readSource,samePair,exactGrant,matchingActive,boundGrant,currentGrant,requestDigest,getRequest,getWithdrawal,getDecline,getVerification,requestView};
export type {Tx,Item,Source,Grant,RequestData,Recipient,Preview};
