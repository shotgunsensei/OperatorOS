import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {PoolClient} from 'pg';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,type TenantContext} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-group-meeting-intent';
const kind='industry_v1:private_church_group_meeting_intent';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),clock=z.string().datetime();
const choice=z.enum(['attending','not_attending']);
const date=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v);
const time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const windowShape=z.object({date,time}).strict();
const pair=z.object({groupId:id,meetingId:id,memberId:id}).strict();
const response=z.object({id,revision:version,choice,priorId:id.nullable(),recordedAt:clock}).strict();
const stored=pair.extend({recipientId:id,leaderId:id,sourceDigest:digest,window:windowShape,priorId:id.nullable(),releasedAt:clock,expiresAt:clock,
 responses:z.array(response).max(10),revokedAt:clock.nullable(),revokedBy:id.nullable()}).strict();
const release=pair.extend({action:z.literal('release'),grantId:id,sourceDigest:digest,priorId:id.nullable(),confirmed:z.literal(true)}).strict();
const revoke=pair.extend({action:z.literal('revoke'),grantId:id,expectedVersion:version,confirmed:z.literal(true)}).strict();
const answer=z.object({grantId:id,expectedVersion:version,responseId:id,priorResponseId:id.nullable(),choice,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[release,revoke]),empty=z.object({}).strict();
type Pair=z.infer<typeof pair>;type Data=z.infer<typeof stored>;
type Actor={tenant:string;user:string};
type Row={id:string;status:string;version:number;title:string;created_by_user_id:string;data:Record<string,unknown>};
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
class Refusal extends Error{constructor(readonly status:number){super('Exact meeting authorization unavailable');}}
const missing=()=>new Refusal(404),changed=()=>new Refusal(409);
const enabled=(t:string)=>process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_PILOT_TENANT_ID).success&&process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_PILOT_TENANT_ID===t;
function actor(r:FastifyRequest):Actor{
 const a=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
 const c=a.tenantContext;if(!c||c.suspended||c.viaPlatformRole||!['owner','admin','member'].includes(c.membershipRole??'')||!a.authTokenFingerprint||
   !enabled(c.tenantId)||!(a.authSession?.sessionType==='platform'||a.authSession?.sessionType==='module'&&a.authSession.moduleId===slug))throw missing();
 return {tenant:c.tenantId,user:a.user.id};
}
async function tx<T>(s:Actor,fn:(db:PoolClient)=>Promise<T>){const db=await databasePool.connect();try{await db.query('BEGIN');await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['industry-v1:'+s.tenant+':'+slug]);await membership(db,s.tenant,s.user);const result=await fn(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
async function membership(db:PoolClient,t:string,u:string){
 const r=await db.query<{id:string}>("SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' AND t.status='active' FOR SHARE OF m,u,t",[t,u]);
 if(r.rows.length!==1)throw missing();return r.rows[0].id;
}
const fields='id,status,version,title,created_by_user_id,data';
const lane="tenant_id=$1 AND module_slug='church-ops' AND item_type=$2 AND deleted_at IS NULL";
async function rows(db:PoolClient,t:string,k:string,where:string,args:unknown[],limit=2){
 return (await db.query<Row>('SELECT '+fields+' FROM module_workflow_items WHERE '+lane+' AND '+where+' LIMIT '+limit,[t,k,...args])).rows;
}
const one=(r:Row[])=>r.length===1?r[0]:null;
async function group(db:PoolClient,t:string,g:string){return one(await rows(db,t,'industry_v1:church_small_group',"id=$3 AND status='active'",[g]));}
async function leader(db:PoolClient,s:Actor,g:string){const selected=await group(db,s.tenant,g);if(!selected||selected.data.leaderUserId!==s.user)throw missing();return selected;}
function upcoming(w:z.infer<typeof windowShape>){
 // Native group meeting has a recorded civil time but no zone. Stop sharing
 // before the earliest possible UTC occurrence (UTC+14), not an invented zone.
 const cutoff=Date.parse(w.date+'T'+w.time+':00Z')-14*3600000;
 return cutoff>Date.now()?cutoff:null;
}
async function source(db:PoolClient,t:string,p:Pair){
 try{
  const selected=await group(db,t,p.groupId);if(!selected||!id.safeParse(selected.data.leaderUserId).success)return null;
  const leaderId=String(selected.data.leaderUserId),leadEpoch=await membership(db,t,leaderId);
  const meeting=one(await rows(db,t,'industry_v1:church_group_meeting',"id=$3 AND status='planned' AND data->>'groupId'=$4",[p.meetingId,p.groupId]));
  const m=one(await rows(db,t,'industry_v1:church_small_group_member',"id=$3 AND status='assigned' AND data->>'groupId'=$4",[p.memberId,p.groupId]));
  if(!meeting||!m||!id.safeParse(m.data.volunteerId).success||m.created_by_user_id!==leaderId)return null;
  const duplicate=one(await rows(db,t,'industry_v1:church_small_group_member',"status='assigned' AND data->>'groupId'=$3 AND data->>'volunteerId'=$4",[p.groupId,m.data.volunteerId]));
  if(duplicate?.id!==m.id)return null;
  const window=windowShape.safeParse({date:meeting.data.date,time:meeting.data.time});if(!window.success)return null;
  const cutoff=upcoming(window.data);if(!cutoff)return null;
  const approval=one(await rows(db,t,'industry_v1:church_small_group_join',"status='approved' AND data->>'groupId'=$3 AND data->>'approvedMembershipId'=$4",[p.groupId,p.memberId]));
  if(!approval||approval.data.adultAttested!==true||approval.data.approvedRosterId!==m.data.volunteerId||approval.data.decisionActor!==leaderId||!id.safeParse(approval.created_by_user_id).success||approval.created_by_user_id===leaderId)return null;
  const recipientId=approval.created_by_user_id,epoch=await membership(db,t,recipientId);
  const link=one(await rows(db,t,'industry_v1:volunteer_identity_link',"status='active' AND data->>'userId'=$3",[recipientId]));
  const alias=one(await rows(db,t,'industry_v1:volunteer_identity_link',"status='active' AND data->>'volunteerId'=$3",[m.data.volunteerId]));
  if(!link||alias?.id!==link.id||link.data.volunteerId!==m.data.volunteerId||link.data.membershipId!==epoch)return null;
  const roster=one(await rows(db,t,'industry_v1:volunteer',"id=$3 AND status='active'",[m.data.volunteerId]));
  if(!roster)return null;
  return {recipientId,leaderId,rosterName:roster.title,window:window.data,expiresAt:new Date(Math.min(Date.now()+7*86400000,cutoff)).toISOString(),
    sourceDigest:sha(['church-member-meeting-intent-v1',t,leadEpoch,epoch,selected.id,selected.version,selected.data,meeting.id,meeting.version,meeting.data,
      m.id,m.version,m.data,approval.id,approval.version,approval.data,link.id,link.version,link.data,roster.id,roster.version])};
 }catch(e){if(e instanceof Refusal&&e.status===404)return null;throw e;}
}
type Proof=NonNullable<Awaited<ReturnType<typeof source>>>;
function parse(r:Row){
 const d=stored.parse(r.data);
 if(r.version!==1+d.responses.length+Number(!!d.revokedAt)||r.status!==(d.revokedAt?'revoked':'active')||!!d.revokedAt!==!!d.revokedBy||
  Date.parse(d.expiresAt)<=Date.parse(d.releasedAt)||Date.parse(d.expiresAt)-Date.parse(d.releasedAt)>7*86400000||
  d.responses.some((x,i)=>x.revision!==i+1||x.priorId!==(i?d.responses[i-1].id:null))||new Set(d.responses.map(x=>x.id)).size!==d.responses.length)throw changed();
 return d;
}
const active=(r:Row,d:Data)=>r.status==='active'&&Date.parse(d.expiresAt)>Date.now();
const same=(d:Data,p:Proof|null)=>!!p&&d.sourceDigest===p.sourceDigest&&d.recipientId===p.recipientId&&d.leaderId===p.leaderId&&sha(d.window)===sha(p.window);
async function latest(db:PoolClient,t:string,p:Pair){
 const all=(await rows(db,t,kind,"data->>'groupId'=$3 AND data->>'meetingId'=$4 AND data->>'memberId'=$5",[p.groupId,p.meetingId,p.memberId],51)).map(row=>({row,data:parse(row)}));
 if(all.length>50)throw changed();const roots=all.filter(x=>x.data.priorId===null);if(all.length&&roots.length!==1)throw changed();
 let prev=roots[0],n=prev?1:0;while(prev){const next=all.filter(x=>x.data.priorId===prev.row.id);if(next.length>1||n>all.length)throw changed();if(!next.length)break;prev=next[0];n++;}
 if(n!==all.length)throw changed();return prev??null;
}
async function save(db:PoolClient,t:string,r:Row,d:Data,status=r.status){
 const result=await db.query<Row>('UPDATE module_workflow_items SET data=$1,status=$2,version=version+1,updated_at=now() WHERE id=$3 AND tenant_id=$4 AND module_slug=$5 AND item_type=$6 AND deleted_at IS NULL AND version=$7 RETURNING '+fields,[d,status,r.id,t,slug,kind,r.version]);
 if(result.rows.length!==1)throw changed();return result.rows[0];
}
const safe=(r:Row,d:Data)=>({id:r.id,version:r.version,window:d.window,expiresAt:d.expiresAt,purpose:'Adult small group meeting' as const,response:d.responses.at(-1)??null,canRespond:d.responses.length<10});
const fail=(r:FastifyRequest,reply:FastifyReply,e:unknown)=>{
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.status===409?'The exact meeting, authorization or response changed. Recheck.':'This private meeting request is unavailable.'});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact meeting intent fields.'});
 r.log.error('Private Church small group meeting intent operation failed');return reply.code(503).send({error:'Could not verify the exact meeting intent.'});
};
export function registerChurchGroupMeetingIntent(app:FastifyInstance){
 if(process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_ENABLED!=='1'||!id.safeParse(process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_PILOT_TENANT_ID).success)return;
 const opts={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,async(r:FastifyRequest,reply:FastifyReply)=>{try{const s=actor(r);if(!await tenantHasModuleEntitlement(s.tenant,slug))throw missing();}catch(e){return fail(r,reply,e);}}],bodyLimit:4096};
 app.get(base+'/leader/availability',opts,async(r,reply)=>{try{const s=actor(r),{groupId}=z.object({groupId:id}).strict().parse(r.query);return await tx(s,async db=>{await leader(db,s,groupId);return {enabled:true,tenantId:s.tenant,actorId:s.user,groupId};});}catch(e){return fail(r,reply,e);}});
 app.get(base+'/leader',opts,async(r,reply)=>{try{const s=actor(r),p=pair.parse(r.query);return await tx(s,async db=>{
  await leader(db,s,p.groupId);const proof=await source(db,s.tenant,p),old=await latest(db,s.tenant,p);
  const valid=!!old&&active(old.row,old.data)&&same(old.data,proof);
  return {tenantId:s.tenant,actorId:s.user,...p,source:proof?{sourceDigest:proof.sourceDigest,window:proof.window,rosterName:proof.rosterName}:null,priorId:old?.row.id??null,
    canRelease:!!proof&&(!old||!active(old.row,old.data)),grant:old?{id:old.row.id,version:old.row.version,state:old.row.status==='revoked'?'revoked':valid?'current':'stale',
      exactByMe:old.row.created_by_user_id===s.user,revokedByMe:old.data.revokedBy===s.user,response:valid?old.data.responses.at(-1)??null:null}:null};
 });}catch(e){return fail(r,reply,e);}});
 app.post(base+'/leader',opts,async(r,reply)=>{try{const s=actor(r),i=command.parse(r.body);return await tx(s,async db=>{
  await leader(db,s,i.groupId);const p=await source(db,s.tenant,i),old=await latest(db,s.tenant,i);
  if(i.action==='revoke'){
   if(!old||old.row.id!==i.grantId)throw missing();
   if(old.row.status==='revoked'&&old.row.version===i.expectedVersion+1&&old.data.revokedBy===s.user)return {grantId:old.row.id};
   if(old.row.status!=='active'||old.row.version!==i.expectedVersion)throw changed();
   await save(db,s.tenant,old.row,{...old.data,revokedAt:new Date().toISOString(),revokedBy:s.user},'revoked');return {grantId:old.row.id};
  }
  if(!p||p.leaderId!==s.user||i.sourceDigest!==p.sourceDigest)throw changed();
  if(old?.row.id===i.grantId&&active(old.row,old.data)&&same(old.data,p)&&old.data.priorId===i.priorId&&old.row.created_by_user_id===s.user)return {grantId:old.row.id};
  if((old?.row.id??null)!==i.priorId||old&&active(old.row,old.data))throw changed();
  const d:Data={groupId:i.groupId,meetingId:i.meetingId,memberId:i.memberId,recipientId:p.recipientId,leaderId:s.user,sourceDigest:p.sourceDigest,window:p.window,
   priorId:i.priorId,releasedAt:new Date().toISOString(),expiresAt:p.expiresAt,responses:[],revokedAt:null,revokedBy:null};
  await db.query("INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data) VALUES($1,$2,$3,$4,'Private group meeting intent authorization','active',$5,$6)",[i.grantId,s.tenant,slug,kind,s.user,d]);return {grantId:i.grantId};
 });}catch(e){return fail(r,reply,e);}});
 app.get(base+'/mine',opts,async(r,reply)=>{try{const s=actor(r);empty.parse(r.query);return await tx(s,async db=>{
  const list=await rows(db,s.tenant,kind,"status='active' AND data->>'recipientId'=$3",[s.user],41);if(list.length>40)throw changed();const requests=[];
  for(const row of list){const d=parse(row);if(!active(row,d))continue;const proof=await source(db,s.tenant,d),current=await latest(db,s.tenant,d);if(current?.row.id===row.id&&same(current.data,proof))requests.push(safe(current.row,current.data));}
  return {tenantId:s.tenant,recipientId:s.user,requests};
 });}catch(e){return fail(r,reply,e);}});
 app.post(base+'/mine',opts,async(r,reply)=>{try{const s=actor(r),i=answer.parse(r.body);return await tx(s,async db=>{
  const row=one(await rows(db,s.tenant,kind,'id=$3',[i.grantId]));if(!row)throw missing();const d=parse(row);if(d.recipientId!==s.user)throw missing();
  const proof=await source(db,s.tenant,d),current=await latest(db,s.tenant,d);
  if(current?.row.id!==row.id||!active(row,d)||!same(d,proof))throw changed();
  const last=d.responses.at(-1);
  if(last?.id===i.responseId&&last.choice===i.choice&&last.priorId===i.priorResponseId&&i.expectedVersion+1===row.version)return safe(row,d);
  if(row.version!==i.expectedVersion||(last?.id??null)!==i.priorResponseId||d.responses.length>=10||d.responses.some(x=>x.id===i.responseId))throw changed();
  if(last?.choice===i.choice)throw changed();
  const next:Data={...d,responses:[...d.responses,{id:i.responseId,choice:i.choice,priorId:i.priorResponseId,revision:d.responses.length+1,recordedAt:new Date().toISOString()}]};
  return safe(await save(db,s.tenant,row,next),next);
 });}catch(e){return fail(r,reply,e);}});
}
