import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { and,desc,eq,isNull,inArray,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { authenticate } from '../lib/auth.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,resolveTenantContext,type TenantContext } from '../lib/tenant-auth.js';
import { resolveTenantModuleAccess,tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';

const slug='church-ops',kind='industry_v1:private_adult_volunteer_interest';
const base='/v1/modules/'+slug+'/industry-operations/volunteer-interest';
const edition='adult-volunteer-interest-v1',duration=30*86400000;
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646);
const interest=z.enum(['service-setup','hospitality','music-support','administration','general']);
const stamp=z.string().refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);
const submit=z.object({requestId:id,interest,consentEdition:z.literal(edition),adultAttested:z.literal(true),consentConfirmed:z.literal(true)}).strict();
const evidence=z.object({linkId:id,linkVersion:version,rosterId:id,rosterVersion:version}).strict();
const decision=z.discriminatedUnion('action',[
 z.object({action:z.literal('accept'),requestId:id,expectedVersion:version,evidence,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('decline'),requestId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
]);
const withdrawal=z.object({requestId:id,expectedVersion:version,confirmed:z.literal(true)}).strict();
const stored=submit.extend({membershipId:id,submittedAt:stamp,expiresAt:stamp,
 decisionAction:z.enum(['accept','decline']).optional(),decisionActor:id.optional(),decisionAt:stamp.optional(),
 linkId:id.optional(),linkVersion:version.optional(),rosterId:id.optional(),rosterVersion:version.optional(),withdrawnAt:stamp.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Evidence=z.infer<typeof evidence>;
type Stored=z.infer<typeof stored>;
type Actor={tenantId:string;userId:string};
type Member={id:string;role:string};
type Request=FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
const configuredTenant=process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID;
const enabled=process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED==='1'&&id.safeParse(configuredTenant).success;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No current adult volunteer interest is available for this account.');
const changed=()=>new Refusal(409,'The request, consent or exact roster identity changed. Review current information.');
function fail(reply:FastifyReply,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the adult interest request and consent fields.'});
 throw e;
}
function actor(request:FastifyRequest,manager=false,requirePilot=true):Actor{
 const r=request as Request,c=r.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!['owner','admin','member'].includes(c.membershipRole)||
 !r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
 (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug))||
 (requirePilot&&(!enabled||c.tenantId!==configuredTenant)))throw missing();
 return {tenantId:c.tenantId,userId:r.user.id};
}
const scope=(t:string,k=kind)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const field=(key:string)=>sql<string>`${items.data}->>${key}`;
async function lock(tx:Tx,t:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);}
async function clock(tx:Tx){
 const result=await tx.execute<{ms:string}>(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`);
 const at=Number(result.rows[0]?.ms);if(!Number.isSafeInteger(at))throw Error('Invalid clock');return at;
}
async function member(tx:Tx,t:string,u:string):Promise<Member|null>{
 const rows=await tx.execute<Member>(sql`SELECT m.id,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id
 WHERE m.tenant_id=${t} AND m.user_id=${u} AND m.role IN ('owner','admin','member') AND t.status='active'
 AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u,t`);
 return rows.rows.length===1?rows.rows[0]:null;
}
async function exactMember(tx:Tx,a:Actor){
 const current=await member(tx,a.tenantId,a.userId);
 if(!current||!await tenantHasModuleEntitlement(a.tenantId,slug))throw missing();return current;
}
async function exactManager(tx:Tx,a:Actor){
 const current=await exactMember(tx,a);
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
 WHERE a.tenant_id=${a.tenantId} AND a.user_id=${a.userId} AND m.slug=${slug} FOR SHARE OF a`);
 const d=await resolveTenantModuleAccess(a.userId,a.tenantId,slug);
 if(!d.hasAccess||d.viaPlatformRole||!(d.accessLevel==='manager'||d.accessLevel==='user'&&['owner','admin'].includes(current.role)))throw missing();
}
async function exactLink(tx:Tx,t:string,u:string,membershipId:string){
 const rows=await tx.select().from(items).where(and(scope(t,'industry_v1:volunteer_identity_link'),eq(items.status,'active'),eq(field('userId'),u))).limit(2).for('share');
 if(rows.length!==1)return null;
 const link=rows[0],rosterId=link.data.volunteerId;
 if(link.data.membershipId!==membershipId||typeof rosterId!=='string'||!id.safeParse(rosterId).success)return null;
 const aliases=await tx.select({id:items.id}).from(items).where(and(scope(t,'industry_v1:volunteer_identity_link'),eq(items.status,'active'),eq(field('volunteerId'),rosterId))).limit(2).for('share');
 if(aliases.length!==1||aliases[0].id!==link.id)return null;
 const roster=await tx.select().from(items).where(and(scope(t,'industry_v1:volunteer'),eq(items.id,rosterId),eq(items.status,'active'))).limit(2).for('share');
 if(roster.length!==1||!version.safeParse(roster[0].version).success||!version.safeParse(link.version).success)return null;
 return {linkId:link.id,linkVersion:link.version,rosterId,rosterVersion:roster[0].version,rosterName:roster[0].title};
}
const same=(a:Partial<Evidence>,b:Partial<Evidence>)=>a.linkId===b.linkId&&a.linkVersion===b.linkVersion&&a.rosterId===b.rosterId&&a.rosterVersion===b.rosterVersion;
function parse(row:Row):Stored{
 const result=stored.safeParse(row.data);if(!result.success||row.deletedAt||!row.createdByUserId)throw changed();
 const d=result.data;
 const fields=[d.linkId,d.linkVersion,d.rosterId,d.rosterVersion];
 if(Date.parse(d.expiresAt)-Date.parse(d.submittedAt)!==duration||
  (d.decisionAction?(!d.decisionActor||!d.decisionAt||d.decisionAt<d.submittedAt||d.decisionAt>=d.expiresAt||d.decisionActor===row.createdByUserId||
   (d.decisionAction==='accept'?!fields.every(x=>x!==undefined):fields.some(x=>x!==undefined))):
   !!d.decisionActor||!!d.decisionAt||fields.some(x=>x!==undefined))||
  d.withdrawnAt&&(d.withdrawnAt<d.submittedAt||d.withdrawnAt<(d.decisionAt??d.submittedAt))||
  row.status!==(d.withdrawnAt?'withdrawn':d.decisionAction?(d.decisionAction==='accept'?'accepted':'declined'):'pending')||
  row.version!==1+(d.decisionAction?1:0)+(d.withdrawnAt?1:0))throw changed();
 return d;
}
async function ownRows(tx:Tx,a:Actor,m:Member){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId),eq(items.createdByUserId,a.userId),eq(field('membershipId'),m.id))).orderBy(desc(items.createdAt),desc(items.id)).limit(51);
 if(rows.length>50)throw changed();return rows;
}
async function projection(tx:Tx,t:string,row:Row,data:Stored,at:number){
 const current=await member(tx,t,row.createdByUserId!);
 if(!current||current.id!==data.membershipId)throw missing();
 const live=Date.parse(data.expiresAt)>at&&!data.withdrawnAt;
 const linked=live&&row.status==='accepted'?await exactLink(tx,t,row.createdByUserId!,current.id):null;
 return {id:row.id,requestId:data.requestId,version:row.version,interest:data.interest,
  state:data.withdrawnAt?'withdrawn':!live?'expired':row.status==='accepted'&&(!linked||data.decisionAction!=='accept'||!same(linked,data))?'review-required':row.status,
  submittedAt:data.submittedAt,expiresAt:data.expiresAt,canWithdraw:live,consentEdition:edition};
}
async function managerProjection(tx:Tx,a:Actor,row:Row,at:number){
 const d=parse(row);if(row.createdByUserId===a.userId||d.withdrawnAt||Date.parse(d.expiresAt)<=at)return null;
 const m=await member(tx,a.tenantId,row.createdByUserId!);if(!m||m.id!==d.membershipId)return null;
 const linked=await exactLink(tx,a.tenantId,row.createdByUserId!,m.id);
 const p=await projection(tx,a.tenantId,row,d,at);
 return {...p,accountId:row.createdByUserId,linked:linked?{linkId:linked.linkId,linkVersion:linked.linkVersion,rosterId:linked.rosterId,rosterVersion:linked.rosterVersion,rosterName:linked.rosterName}:null,canAccept:p.state==='pending'&&!!linked,decidedByMe:d.decisionActor===a.userId};
}
// The private row retains the exact submitting account, consent edition,
// decision actor/time and withdrawal time. Do not emit a shared activity event
// that could disclose a person's religious/volunteer association to a general feed.
export function registerChurchVolunteerInterestRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const cache=async(_:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const self={onRequest:cache,preHandler:[authenticate],bodyLimit:4096};
 const admin={onRequest:cache,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 async function selfActor(r:FastifyRequest){
  const tenant=await resolveTenantContext(r);if(!tenant)throw missing();
  (r as Request).tenantContext=tenant;return actor(r);
 }
 function managerActor(r:FastifyRequest,requirePilot=true){
  if(!hasManagerAccess(r))throw missing();return actor(r,true,requirePilot);
 }
 app.get(base+'/availability',self,async(r,reply)=>{
  try{
   z.object({}).strict().parse(r.query);
   const tenant=await resolveTenantContext(r);if(!tenant)throw missing();
   (r as Request).tenantContext=tenant;const a=actor(r,false,false);
   if(!enabled||a.tenantId!==configuredTenant)return {tenantId:a.tenantId,accountId:a.userId,enabled:false};
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await exactMember(tx,a);return {tenantId:a.tenantId,accountId:a.userId,enabled:true};});
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/admin/availability',admin,async(r,reply)=>{
  try{z.object({}).strict().parse(r.query);const a=managerActor(r,false);
   if(!enabled||a.tenantId!==configuredTenant)return {tenantId:a.tenantId,accountId:a.userId,enabled:false};
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await exactManager(tx,a);return {tenantId:a.tenantId,accountId:a.userId,enabled:true};});
  }catch(e){return fail(reply,e);}
 });

 // Separate scheduling-purpose consent. Interest alone cannot authorize scheduling.
 const scheduleKind='industry_v1:private_adult_schedule_consent';
 const scheduleEdition='adult-role-scheduling-consent-v1';
 const scheduleTenant=process.env.OPERATOROS_CHURCH_SCHEDULING_CONSENT_PILOT_TENANT_ID;
 const scheduleEnabled=process.env.OPERATOROS_CHURCH_SCHEDULING_CONSENT_PILOT_ENABLED==='1'&&id.safeParse(scheduleTenant).success;
 const scheduleSubmit=z.object({requestId:id,qualificationId:id,qualificationVersion:version,adultConfirmed:z.literal(true),
  consentEdition:z.literal(scheduleEdition),consentConfirmed:z.literal(true)}).strict();
 const scheduleRevoke=z.object({requestId:id,consentId:id,consentVersion:version,confirmed:z.literal(true)}).strict();
 const scheduleStored=scheduleSubmit.extend({membershipId:id,linkId:id,linkVersion:version,rosterId:id,rosterVersion:version,
  code:z.string().min(1).max(100),issuedAt:stamp,expiresAt:stamp,revokeRequestId:id.optional(),revokedAt:stamp.optional()}).strict();
 const scheduleActor=async(r:FastifyRequest)=>{const ctx=await resolveTenantContext(r);if(!ctx)throw missing();(r as Request).tenantContext=ctx;
  const a=actor(r,false,false);if(!scheduleEnabled||a.tenantId!==scheduleTenant)throw missing();return a;};
 const qualify=async(tx:Tx,t:string,rosterId:string)=>tx.select().from(items).where(and(scope(t,'industry_v1:volunteer_qualification'),
  eq(items.status,'verified'),eq(field('volunteerId'),rosterId))).limit(101);
 const readConsent=async(tx:Tx,a:Actor,m:Member,linked:NonNullable<Awaited<ReturnType<typeof exactLink>>>,at:number)=>{
  const proofs=await qualify(tx,a.tenantId,linked.rosterId);if(proofs.length>100)throw changed();
  const today=new Date(at).toISOString().slice(0,10);
  const eligible=proofs.filter(p=>typeof p.data.code==='string'&&typeof p.data.from==='string'&&typeof p.data.through==='string'&&p.data.from<=today&&p.data.through>=today);
  const rows=await tx.select().from(items).where(and(scope(a.tenantId,scheduleKind),eq(items.createdByUserId,a.userId),eq(field('membershipId'),m.id))).orderBy(desc(items.createdAt),desc(items.id)).limit(101);
  if(rows.length>100)throw changed();
  const consents=rows.map(r=>{const d=scheduleStored.parse(r.data);if(r.status!==(d.revokedAt?'revoked':'active')||r.version!==(d.revokedAt?2:1))throw changed();
   return {id:r.id,version:r.version,requestId:d.requestId,qualificationId:d.qualificationId,qualificationVersion:d.qualificationVersion,code:d.code,expiresAt:d.expiresAt,
    revokeRequestId:d.revokeRequestId??null,status:d.revokedAt?'revoked':Date.parse(d.expiresAt)<=at?'expired':
     !same(d,linked)||!eligible.some(p=>p.id===d.qualificationId&&p.version===d.qualificationVersion)?'review-required':'active'};});
  return {tenantId:a.tenantId,accountId:a.userId,proofs:eligible.map(p=>({id:p.id,version:p.version,code:p.data.code,through:p.data.through})),consents};
 };
 app.get(base+'/scheduling-consent',self,async(r,reply)=>{try{
  const a=await scheduleActor(r);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await exactMember(tx,a),linked=await exactLink(tx,a.tenantId,a.userId,m.id);
   if(!linked)throw missing();return readConsent(tx,a,m,linked,await clock(tx));});
 }catch(e){return fail(reply,e);}});
 app.post(base+'/scheduling-consent',self,async(r,reply)=>{try{
  const a=await scheduleActor(r),cmd=scheduleSubmit.parse(r.body);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await exactMember(tx,a),linked=await exactLink(tx,a.tenantId,a.userId,m.id);
   if(!linked)throw missing();const at=await clock(tx),v=await readConsent(tx,a,m,linked,at),proof=v.proofs.find(p=>p.id===cmd.qualificationId&&p.version===cmd.qualificationVersion);
   const old=v.consents.filter(c=>c.requestId===cmd.requestId);if(old.length>1||old[0]&&(old[0].qualificationId!==cmd.qualificationId||old[0].qualificationVersion!==cmd.qualificationVersion))throw changed();
   if(old[0])return {...v,receipt:old[0]};if(!proof||typeof proof.code!=='string'||!proof.code||typeof proof.through!=='string'||v.consents.length>=100||v.consents.some(c=>c.code===proof.code&&c.status==='active'))throw changed();
   const cutoff=Math.min(at+30*86400000,Date.parse(proof.through+'T00:00:00Z')+86400000);
   if(!Number.isFinite(cutoff)||cutoff<=at)throw changed();
   const {rosterName:_,...pins}=linked;
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:scheduleKind,title:'Private adult role scheduling consent',status:'active',createdByUserId:a.userId,
    data:{...cmd,...pins,membershipId:m.id,code:proof.code,issuedAt:new Date(at).toISOString(),expiresAt:new Date(cutoff).toISOString()}}).returning();
   const latest=await readConsent(tx,a,m,linked,at);return {...latest,receipt:latest.consents.find(c=>c.requestId===cmd.requestId)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/scheduling-consent/revoke',self,async(r,reply)=>{try{
  const a=await scheduleActor(r),cmd=scheduleRevoke.parse(r.body);
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);const m=await exactMember(tx,a),linked=await exactLink(tx,a.tenantId,a.userId,m.id);
   if(!linked)throw missing();const at=await clock(tx);
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,scheduleKind),eq(items.id,cmd.consentId),eq(items.createdByUserId,a.userId),eq(field('membershipId'),m.id))).limit(2);
   if(rows.length!==1)throw missing();const row=rows[0],d=scheduleStored.parse(row.data);
   if(row.status==='revoked'){if(d.revokeRequestId!==cmd.requestId||row.version!==cmd.consentVersion+1)throw changed();}
   else {if(row.version!==cmd.consentVersion||row.status!=='active'||d.revokedAt)throw changed();
    const [saved]=await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date(at),data:{...d,revokedAt:new Date(at).toISOString(),revokeRequestId:cmd.requestId}}).where(and(eq(items.id,row.id),eq(items.version,row.version))).returning();if(!saved)throw changed();}
   const latest=await readConsent(tx,a,m,linked,at);return {...latest,receipt:latest.consents.find(c=>c.id===cmd.consentId)};
  });
 }catch(e){return fail(reply,e);}});
 if(!enabled)return;
 app.get(base,self,async(r,reply)=>{
  try{
   z.object({}).strict().parse(r.query);const a=await selfActor(r);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const m=await exactMember(tx,a),at=await clock(tx),rows=await ownRows(tx,a,m);
    const requests=await Promise.all(rows.map(row=>projection(tx,a.tenantId,row,parse(row),at)));
    return {tenantId:a.tenantId,accountId:a.userId,consentEdition:edition,requests,canSubmit:!requests.some(row=>['pending','accepted','review-required'].includes(row.state))};
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base,self,async(r,reply)=>{
  try{
   z.object({}).strict().parse(r.query);const a=await selfActor(r),input=submit.parse(r.body);
   const result=await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const m=await exactMember(tx,a),at=await clock(tx),rows=await ownRows(tx,a,m);
    const history=rows.map(row=>({row,d:parse(row)})),sameRequest=history.filter(x=>x.d.requestId===input.requestId);
    if(sameRequest.length>1)throw changed();
    if(sameRequest.length===1){
     const old=sameRequest[0];if(old.d.interest!==input.interest)throw changed();
     return {created:false,request:await projection(tx,a.tenantId,old.row,old.d,at)};
    }
    if(history.length>=50||history.some(x=>!x.d.withdrawnAt&&Date.parse(x.d.expiresAt)>at&&['pending','accepted'].includes(x.row.status)))throw changed();
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private adult volunteer interest',
     status:'pending',createdByUserId:a.userId,data:{...input,membershipId:m.id,submittedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning();
    return {created:true,request:await projection(tx,a.tenantId,row,parse(row),at)};
   });
   return reply.code(result.created?201:200).send({tenantId:a.tenantId,accountId:a.userId,request:result.request});
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/withdraw',self,async(r,reply)=>{
  try{
   z.object({}).strict().parse(r.query);const a=await selfActor(r),input=withdrawal.parse(r.body);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const m=await exactMember(tx,a),at=await clock(tx);
    const [row]=await tx.select().from(items).where(and(scope(a.tenantId),eq(items.id,input.requestId),eq(items.createdByUserId,a.userId),eq(field('membershipId'),m.id))).limit(1);
    if(!row)throw missing();const d=parse(row);
    if(row.status==='withdrawn'&&row.version===input.expectedVersion+1)return {tenantId:a.tenantId,accountId:a.userId,request:await projection(tx,a.tenantId,row,d,at)};
    if(d.withdrawnAt||row.version!==input.expectedVersion||Date.parse(d.expiresAt)<=at)throw changed();
    const [saved]=await tx.update(items).set({status:'withdrawn',version:row.version+1,updatedAt:new Date(at),data:{...d,withdrawnAt:new Date(at).toISOString()}}).where(eq(items.id,row.id)).returning();
    return {tenantId:a.tenantId,accountId:a.userId,request:await projection(tx,a.tenantId,saved,parse(saved),at)};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/admin',admin,async(r,reply)=>{
  try{
   const q=z.object({requestId:id.optional()}).strict().parse(r.query),a=managerActor(r);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);await exactManager(tx,a);const at=await clock(tx);
    const rows=await tx.select().from(items).where(and(scope(a.tenantId),inArray(items.status,['pending','accepted','declined']),
     sql`${items.data}->>'expiresAt' > ${new Date(at).toISOString()}`,q.requestId?eq(items.id,q.requestId):undefined)).orderBy(desc(items.createdAt),desc(items.id)).limit(201);
    if(rows.length>200)throw changed();
    const requests=(await Promise.all(rows.map(row=>managerProjection(tx,a,row,at)))).filter(x=>x!==null);
    if(q.requestId&&requests.length!==1)throw missing();
    return {tenantId:a.tenantId,accountId:a.userId,requests};
   });
  }catch(e){return fail(reply,e);}
 });
 app.post(base+'/admin',admin,async(r,reply)=>{
  try{
   z.object({}).strict().parse(r.query);const a=managerActor(r),input=decision.parse(r.body);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);await exactManager(tx,a);const at=await clock(tx);
    const [row]=await tx.select().from(items).where(and(scope(a.tenantId),eq(items.id,input.requestId))).limit(1);
    if(!row)throw missing();const d=parse(row),review=await managerProjection(tx,a,row,at);
    if(!review)throw missing();
    if(input.action==='accept'&&(!review.linked||!same(review.linked,input.evidence)))throw changed();
    if(row.version===input.expectedVersion+1&&d.decisionActor===a.userId&&d.decisionAction===input.action&&
       (input.action==='decline'||same(d,input.evidence)))return {tenantId:a.tenantId,accountId:a.userId,request:review};
    if(row.version!==input.expectedVersion||row.status!=='pending'||input.action==='accept'&&!review.canAccept)throw changed();
    const recorded={decisionAction:input.action,decisionActor:a.userId,decisionAt:new Date(at).toISOString(),...(input.action==='accept'?input.evidence:{})};
    const [saved]=await tx.update(items).set({status:input.action==='accept'?'accepted':'declined',version:row.version+1,updatedAt:new Date(at),data:{...d,...recorded}}).where(eq(items.id,row.id)).returning();
    return {tenantId:a.tenantId,accountId:a.userId,request:await managerProjection(tx,a,saved,at)};
   });
  }catch(e){return fail(reply,e);}
 });
}
