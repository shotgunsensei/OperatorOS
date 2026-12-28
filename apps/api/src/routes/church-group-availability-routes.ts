import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-group-availability';
const grantKind='private_church_group_availability_grant_v1',intentKind='private_church_group_availability_intent_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
const id=z.string().uuid(),v=z.number().int().positive().max(2_147_483_646),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/),time=z.string().regex(/^\d{2}:\d{2}$/);
const source=z.object({groupId:id,groupVersion:v,meetingId:id,meetingVersion:v,approvalId:id,approvalVersion:v,memberId:id,memberVersion:v}).strict();
const choice=z.enum(['plan-to-attend','cannot-attend']);
const issue=source.extend({requestId:id,deadline:z.string().datetime(),confirmed:z.literal(true)}).strict();
const revoke=z.object({grantId:id,grantVersion:v,requestId:id,confirmed:z.literal(true)}).strict();
const respond=z.object({grantId:id,grantVersion:v,requestId:id,intent:choice,confirmed:z.literal(true)}).strict();
const storedGrant=issue.extend({leaderId:id,leaderMembershipId:id,memberUserId:id,memberMembershipId:id,identityId:id,identityVersion:v,recordedDate:date,recordedTime:time,
 revokeRequestId:id.optional(),revokerMembershipId:id.optional(),revokedAt:z.string().datetime().optional()}).strict();
const storedIntent=respond.extend({memberMembershipId:id,groupId:id,meetingId:id,memberId:id,approvalId:id,recordedAt:z.string().datetime()}).strict();
type Grant=z.infer<typeof storedGrant>;
type Actor={tenantId:string;userId:string;membershipId:string};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No current authorized availability release was found.');
const stale=()=>new Refusal(409,'The exact group, membership, meeting or release changed. Reload before acting.');
function fail(reply:FastifyReply,e:unknown){if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact availability action.'});return reply.code(503).send({error:'The exact availability evidence could not be verified.'});}
const f=(key:string)=>sql<string>`(${items.data}->>${key})`;
const scope=(t:string,k:string)=>[eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt)];
const native=(t:string,k:string)=>scope(t,'industry_v1:'+k);
const lock=(tx:Tx,t:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
async function currentMember(tx:Tx,t:string,userId:string){
 const [m]=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,t),
  eq(tenantUsers.userId,userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
 if(!m)throw missing();return m.id;
}
async function actor(tx:Tx,req:unknown):Promise<Actor>{
 const r=req as {tenantContext?:{tenantId:string;status:string;viaPlatformRole:boolean};user?:{id:string};authTokenFingerprint?:string};
 if(!r.tenantContext||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!r.user?.id||!r.authTokenFingerprint)throw missing();
 const a={tenantId:r.tenantContext.tenantId,userId:r.user.id};await lock(tx,a.tenantId);
 return {...a,membershipId:await currentMember(tx,a.tenantId,a.userId)};
}
async function meeting(tx:Tx,t:string,groupId:string,meetingId:string){
 const [g]=await tx.select().from(items).where(and(...native(t,'church_small_group'),eq(items.id,groupId),eq(items.status,'active'))).limit(1);
 const [m]=await tx.select().from(items).where(and(...native(t,'church_group_meeting'),eq(items.id,meetingId),eq(f('groupId'),groupId),eq(items.status,'planned'))).limit(1);
 if(!g||!m)throw missing();const d=date.parse(m.data.date),tm=time.parse(m.data.time);
 return {g,m,recordedDate:d,recordedTime:tm};
}
async function eligible(tx:Tx,t:string,g:string,approvalId:string){
 const [a]=await tx.select().from(items).where(and(...native(t,'church_small_group_join'),eq(items.id,approvalId),eq(f('groupId'),g),eq(items.status,'approved'))).limit(1);
 if(!a||a.data.adultAttested!==true||!a.createdByUserId)throw missing();
 const membershipId=await currentMember(tx,t,a.createdByUserId);
 const links=await tx.select().from(items).where(and(...native(t,'volunteer_identity_link'),eq(items.status,'active'),eq(f('userId'),a.createdByUserId))).limit(2);
 if(links.length!==1||links[0].data.volunteerId!==a.data.approvedRosterId)throw missing();
 const [person]=await tx.select().from(items).where(and(...native(t,'volunteer'),eq(items.id,id.parse(a.data.approvedRosterId)),eq(items.status,'active'))).limit(1);
 const [member]=await tx.select().from(items).where(and(...native(t,'church_small_group_member'),eq(items.id,id.parse(a.data.approvedMembershipId)),eq(f('groupId'),g),
   eq(f('volunteerId'),id.parse(a.data.approvedRosterId)),eq(items.status,'assigned'))).limit(1);
 if(!person||!member)throw missing();
 return {a,member,name:person.title,memberUserId:a.createdByUserId,memberMembershipId:membershipId,identityId:links[0].id,identityVersion:links[0].version};
}
async function clock(tx:Tx){const r=await tx.execute<{now:string}>(sql`select clock_timestamp()::text as now`);return Date.parse(r.rows[0].now);}
function deadlineLimit(d:string,tm:string){return Date.parse(d+'T'+tm+':00Z')-14*3600000;}
async function currentGrant(tx:Tx,t:string,row:Row){
 if(row.status!=='active')throw missing();const d=storedGrant.parse(row.data);
 const m=await meeting(tx,t,d.groupId,d.meetingId),e=await eligible(tx,t,d.groupId,d.approvalId);
 if(m.g.version!==d.groupVersion||m.m.version!==d.meetingVersion||m.g.data.leaderUserId!==d.leaderId||
  m.recordedDate!==d.recordedDate||m.recordedTime!==d.recordedTime||await currentMember(tx,t,d.leaderId)!==d.leaderMembershipId||
  e.a.version!==d.approvalVersion||e.member.id!==d.memberId||e.member.version!==d.memberVersion||e.memberUserId!==d.memberUserId||
  e.memberMembershipId!==d.memberMembershipId||e.identityId!==d.identityId||e.identityVersion!==d.identityVersion)throw missing();
 const expiry=Date.parse(d.deadline);if(expiry<=await clock(tx)||expiry>deadlineLimit(d.recordedDate,d.recordedTime))throw missing();
 return {d,m,e};
}
const grantReceipt=(row:Row,d:Grant)=>({id:row.id,version:row.version,status:row.status,groupId:d.groupId,groupVersion:d.groupVersion,meetingId:d.meetingId,
 meetingVersion:d.meetingVersion,approvalId:d.approvalId,approvalVersion:d.approvalVersion,memberId:d.memberId,memberVersion:d.memberVersion,
 requestId:d.requestId,deadline:d.deadline,...(d.revokeRequestId?{revokeRequestId:d.revokeRequestId,revokedAt:d.revokedAt}:{})});
async function existingIntent(tx:Tx,t:string,grantId:string){
 const rows=await tx.select().from(items).where(and(...scope(t,intentKind),eq(f('grantId'),grantId),eq(items.status,'recorded'))).limit(2);
 if(rows.length>1)throw stale();return rows[0]??null;
}
function intentReceipt(row:Row,grant:Row,d:Grant){
 const p=storedIntent.parse(row.data);
 if(row.createdByUserId!==d.memberUserId||p.grantId!==grant.id||p.grantVersion!==grant.version||p.memberMembershipId!==d.memberMembershipId||
   p.groupId!==d.groupId||p.meetingId!==d.meetingId||p.memberId!==d.memberId||p.approvalId!==d.approvalId)throw stale();
 return {id:row.id,grantId:p.grantId,grantVersion:p.grantVersion,requestId:p.requestId,intent:p.intent,recordedAt:p.recordedAt};
}
export function registerChurchGroupAvailability(app:FastifyInstance,environment=process.env){
 if(environment.OPERATOROS_CHURCH_GROUP_AVAILABILITY_PILOT_ENABLED!=='1')return;
 const gate=async(req:unknown,reply:FastifyReply)=>{
  const r=req as {authSession?:{sessionType:string;moduleId?:string};tenantContext:{tenantId:string}};
  if(r.authSession?.sessionType==='module'&&r.authSession.moduleId!==slug)return reply.code(403).send({error:'This session is bound to a different module.'});
  if(!await tenantHasModuleEntitlement(r.tenantContext.tenantId,slug))return reply.code(404).send({error:'Availability pilot unavailable.'});
 };
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,gate],bodyLimit:4096};
 // The exact small-group pages are intentionally outside AuthProvider. Bind
 // UI visibility and every action to a currently authorized signed actor.
 app.get(base+'/access',opts,async(req,reply)=>{
  try{const p=z.discriminatedUnion('role',[z.object({role:z.literal('leader'),groupId:id,meetingId:id}).strict(),z.object({role:z.literal('member'),groupId:id,approvalId:id}).strict()]).parse(req.query);
   return await db.transaction(async tx=>{const a=await actor(tx,req);
    if(p.role==='leader'){const m=await meeting(tx,a.tenantId,p.groupId,p.meetingId);if(m.g.data.leaderUserId!==a.userId)throw missing();}
    else{const e=await eligible(tx,a.tenantId,p.groupId,p.approvalId);if(e.memberUserId!==a.userId||e.memberMembershipId!==a.membershipId)throw missing();}
    return {tenantId:a.tenantId,actorId:a.userId,membershipId:a.membershipId,...p};
   });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/leader/:groupId/:meetingId',opts,async(req,reply)=>{
  try{const p=z.object({groupId:id,meetingId:id}).parse(req.params);return await db.transaction(async tx=>{
   const a=await actor(tx,req),m=await meeting(tx,a.tenantId,p.groupId,p.meetingId);if(m.g.data.leaderUserId!==a.userId)throw missing();
   const approvals=await tx.select({id:items.id}).from(items).where(and(...native(a.tenantId,'church_small_group_join'),eq(f('groupId'),p.groupId),eq(items.status,'approved'))).orderBy(asc(items.id)).limit(401);
   if(approvals.length>400)throw stale();
   const rows=[];
   for(const approval of approvals){
    let e;try{e=await eligible(tx,a.tenantId,p.groupId,approval.id);}catch(err){if(err instanceof Refusal&&err.status===404)continue;throw err;}
    const grants=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(f('meetingId'),p.meetingId),eq(f('approvalId'),approval.id),eq(items.status,'active'))).limit(2);
    if(grants.length>1)throw stale();
    const g=grants[0];let release=null;
    if(g){const d=storedGrant.parse(g.data);let current=false;
     try{await currentGrant(tx,a.tenantId,g);current=true;}catch(err){if(!(err instanceof Refusal&&err.status===404))throw err;}
     const intent=current?await existingIntent(tx,a.tenantId,g.id):null;
     release={id:g.id,version:g.version,deadline:d.deadline,current,canRevoke:d.leaderId===a.userId,
       intent:intent?intentReceipt(intent,g,d):null};
    }
    rows.push({approvalId:e.a.id,approvalVersion:e.a.version,memberId:e.member.id,memberVersion:e.member.version,name:e.name,release});
   }
   return {tenantId:a.tenantId,actorId:a.userId,groupId:p.groupId,groupVersion:m.g.version,meetingId:p.meetingId,meetingVersion:m.m.version,recordedDate:m.recordedDate,
     recordedTime:m.recordedTime,deadlineLimit:new Date(deadlineLimit(m.recordedDate,m.recordedTime)).toISOString(),members:rows};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/leader-receipt/:requestId',opts,async(req,reply)=>{
  try{const p=z.object({requestId:id}).parse(req.params);return await db.transaction(async tx=>{
   const a=await actor(tx,req),rows=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.createdByUserId,a.userId),
     sql`(${f('requestId')}=${p.requestId} or ${f('revokeRequestId')}=${p.requestId})`)).limit(2);
   if(rows.length!==1)throw missing();const row=rows[0],d=storedGrant.parse(row.data);
   const [g]=await tx.select().from(items).where(and(...native(a.tenantId,'church_small_group'),eq(items.id,d.groupId),eq(items.status,'active'))).limit(1);
   if(!g||g.data.leaderUserId!==a.userId)throw missing();
   if(d.requestId===p.requestId){if(d.leaderMembershipId!==a.membershipId)throw missing();await currentGrant(tx,a.tenantId,row);}
   else if(d.revokeRequestId!==p.requestId||d.revokerMembershipId!==a.membershipId||row.status!=='revoked')throw missing();
   return {actorId:a.userId,receipt:grantReceipt(row,d)};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/release',opts,async(req,reply)=>{
  try{const p=issue.parse(req.body);const result=await db.transaction(async tx=>{
   const a=await actor(tx,req),m=await meeting(tx,a.tenantId,p.groupId,p.meetingId);if(m.g.data.leaderUserId!==a.userId)throw missing();
   const e=await eligible(tx,a.tenantId,p.groupId,p.approvalId);
   if(m.g.version!==p.groupVersion||m.m.version!==p.meetingVersion||e.a.version!==p.approvalVersion||e.member.id!==p.memberId||e.member.version!==p.memberVersion||e.memberUserId===a.userId)throw stale();
   const [prior]=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.createdByUserId,a.userId),eq(f('requestId'),p.requestId))).limit(1);
   if(prior){const {d}=await currentGrant(tx,a.tenantId,prior);if(Object.entries(p).some(([k,val])=>d[k as keyof Grant]!==val))throw stale();return {actorId:a.userId,created:false,receipt:grantReceipt(prior,d)};}
   const now=await clock(tx),expiry=Date.parse(p.deadline);if(expiry<=now||expiry>now+7*86400000||expiry>deadlineLimit(m.recordedDate,m.recordedTime))throw stale();
   const [active]=await tx.select({id:items.id}).from(items).where(and(...scope(a.tenantId,grantKind),eq(f('meetingId'),p.meetingId),
     eq(f('approvalId'),p.approvalId),eq(items.status,'active'))).limit(1);if(active)throw stale();
   const d=storedGrant.parse({...p,leaderId:a.userId,leaderMembershipId:a.membershipId,memberUserId:e.memberUserId,memberMembershipId:e.memberMembershipId,
     identityId:e.identityId,identityVersion:e.identityVersion,recordedDate:m.recordedDate,recordedTime:m.recordedTime});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:grantKind,title:'Private planned meeting availability release',status:'active',data:d,createdByUserId:a.userId}).returning();
   return {actorId:a.userId,created:true,receipt:grantReceipt(row,d)};
  });return reply.code(result.created?201:200).send({actorId:result.actorId,receipt:result.receipt});}catch(e){return fail(reply,e);}
 });
 app.post(base+'/revoke',opts,async(req,reply)=>{
  try{const p=revoke.parse(req.body);return await db.transaction(async tx=>{
   const a=await actor(tx,req);const [row]=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.id,p.grantId))).limit(1);
   if(!row)throw missing();const d=storedGrant.parse(row.data);
   const [g]=await tx.select().from(items).where(and(...native(a.tenantId,'church_small_group'),eq(items.id,d.groupId),eq(items.status,'active'))).limit(1);
   if(!g||g.data.leaderUserId!==a.userId||d.leaderId!==a.userId)throw missing();
   if(row.status==='revoked'&&row.version===p.grantVersion+1&&d.revokeRequestId===p.requestId&&d.revokerMembershipId===a.membershipId)return {actorId:a.userId,receipt:grantReceipt(row,d)};
   if(row.status!=='active'||row.version!==p.grantVersion)throw stale();
   const next=storedGrant.parse({...d,revokeRequestId:p.requestId,revokerMembershipId:a.membershipId,revokedAt:new Date().toISOString()});
   const [saved]=await tx.update(items).set({status:'revoked',data:next,version:row.version+1,updatedAt:new Date()}).where(and(...scope(a.tenantId,grantKind),eq(items.id,row.id),eq(items.version,row.version))).returning();
   return {actorId:a.userId,receipt:grantReceipt(saved,next)};
  });}catch(e){return fail(reply,e);}
 });
 app.get(base+'/member/:approvalId',opts,async(req,reply)=>{
  try{const p=z.object({approvalId:id}).parse(req.params);return await db.transaction(async tx=>{
   const a=await actor(tx,req);
   const rows=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(f('approvalId'),p.approvalId),
    eq(f('memberUserId'),a.userId),eq(items.status,'active'))).orderBy(asc(f('recordedDate')),asc(f('recordedTime'))).limit(101);
   if(rows.length>100)throw stale();const meetings=[];
   let groupTitle:string|undefined,groupId:string|undefined;
   for(const row of rows){try{
    const {d,m}=await currentGrant(tx,a.tenantId,row);if(d.memberMembershipId!==a.membershipId)continue;
    groupTitle=m.g.title;groupId=d.groupId;
    const intent=await existingIntent(tx,a.tenantId,row.id);
    meetings.push({grantId:row.id,grantVersion:row.version,meetingId:d.meetingId,recordedDate:d.recordedDate,recordedTime:d.recordedTime,
      deadline:d.deadline,intent:intent?intentReceipt(intent,row,d):null});
   }catch(err){if(!(err instanceof Refusal&&err.status===404))throw err;}}
   if(!meetings.length)throw missing();
   return {tenantId:a.tenantId,actorId:a.userId,approvalId:p.approvalId,groupId,groupTitle,activeMembership:true,meetings};
  });}catch(e){return fail(reply,e);}
 });
 app.post(base+'/intent',opts,async(req,reply)=>{
  try{const p=respond.parse(req.body);const result=await db.transaction(async tx=>{
   const a=await actor(tx,req),[row]=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.id,p.grantId))).limit(1);
   if(!row)throw missing();const {d}=await currentGrant(tx,a.tenantId,row);
   if(d.memberUserId!==a.userId||d.memberMembershipId!==a.membershipId)throw missing();
   if(row.version!==p.grantVersion)throw stale();
   const old=await existingIntent(tx,a.tenantId,row.id);
   if(old){const prior=storedIntent.parse(old.data);if(Object.entries(p).some(([k,val])=>prior[k as keyof typeof prior]!==val))throw stale();
    return {actorId:a.userId,created:false,receipt:intentReceipt(old,row,d)};}
   const data=storedIntent.parse({...p,memberMembershipId:a.membershipId,groupId:d.groupId,meetingId:d.meetingId,memberId:d.memberId,approvalId:d.approvalId,recordedAt:new Date().toISOString()});
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:intentKind,title:'Private meeting availability intent',status:'recorded',data,createdByUserId:a.userId}).returning();
   return {actorId:a.userId,created:true,receipt:intentReceipt(saved,row,d)};
  });return reply.code(result.created?201:200).send({actorId:result.actorId,receipt:result.receipt});}catch(e){return fail(reply,e);}
 });
}
