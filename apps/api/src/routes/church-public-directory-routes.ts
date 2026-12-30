import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {and,eq,isNull,sql,inArray,desc} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';

const slug='church-ops',kind='industry_v1:private_church_directory_review',base='/v1/modules/'+slug+'/industry-operations/public-directory';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),sourceKind=z.enum(['church_free_event','church_small_group']);
const text=z.string().trim().min(3).max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N} &',.!()-]*$/u);
const propose=z.object({action:z.literal('propose'),sourceId:id,sourceKind,sourceVersion:version,requestId:id,publicTitle:text,publicConfirmed:z.literal(true)}).strict();
const review=z.object({action:z.literal('approve'),listingId:id,listingVersion:version,requestId:id,publicConfirmed:z.literal(true)}).strict();
const revoke=z.object({action:z.literal('withdraw'),listingId:id,listingVersion:version,requestId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[propose,review,revoke]);
const stored=propose.omit({action:true}).extend({proposerMembership:id,expiresAt:z.string().datetime(),approvalRequest:id.optional(),approvalActor:id.optional(),approvalMembership:id.optional(),withdrawRequest:id.optional(),withdrawActor:id.optional(),withdrawMembership:id.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=z.infer<typeof stored>;
type Actor={tenantId:string;userId:string;membershipId:string};
const configured=()=>process.env.OPERATOROS_CHURCH_PUBLIC_DIRECTORY_PILOT_TENANT_ID??'';
const reviewEnabled=()=>process.env.OPERATOROS_CHURCH_PUBLIC_DIRECTORY_REVIEW_ENABLED==='1'&&id.safeParse(configured()).success;
const liveEnabled=()=>reviewEnabled()&&process.env.OPERATOROS_CHURCH_PUBLIC_DIRECTORY_PUBLISH_ENABLED==='1';
const scope=(t:string,k=kind)=>[eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt)];
const field=(key:string)=>sql<string>`${items.data}->>${key}`;
const lock=(tx:Tx,t:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
class Refusal extends Error{constructor(readonly code:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No current directory listing is available.');
const changed=()=>new Refusal(409,'The listing, approval or exact source changed. Reload before continuing.');
function fail(reply:FastifyReply,e:unknown){if(e instanceof Refusal)return reply.code(e.code).send({error:e.message});if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact listing and public-safe title.'});throw e;}
async function member(tx:Tx,t:string,u:string){const r=await tx.execute<{id:string;role:string}>(sql`SELECT m.id,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id WHERE m.tenant_id=${t} AND m.user_id=${u} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' AND t.status='active' FOR SHARE OF m,u,t`);return r.rows.length===1?r.rows[0]:null;}
async function manager(tx:Tx,t:string,u:string){const m=await member(tx,t,u);if(!m)return null;
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${t} AND a.user_id=${u} AND m.slug=${slug} FOR SHARE OF a`);
 const d=await resolveTenantModuleAccess(u,t,slug);return d.hasAccess&&!d.viaPlatformRole&&(d.accessLevel==='manager'||d.accessLevel==='user'&&['owner','admin'].includes(m.role))?m:null;}
async function source(tx:Tx,t:string,d:Pick<Data,'sourceKind'|'sourceId'|'sourceVersion'>){const rows=await tx.select().from(items).where(and(...scope(t,'industry_v1:'+d.sourceKind),eq(items.id,d.sourceId),eq(items.version,d.sourceVersion))).limit(2).for('share');
 if(rows.length!==1)return null;const row=rows[0];if(d.sourceKind==='church_small_group')return row.status==='active'&&row.data.joinRequests==='on'?row:null;
 if(row.status!=='open'||typeof row.data.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.data.date)||row.data.date<new Date(Date.now()-86400000).toISOString().slice(0,10))return null;return row;}
async function publicEntry(tx:Tx,t:string,row:Row,now:number){const d=stored.parse(row.data);
 if(row.status!=='approved'||row.version!==2||d.withdrawActor||!d.approvalActor||!d.approvalMembership||!d.approvalRequest||d.approvalActor===row.createdByUserId||Date.parse(d.expiresAt)<=now||!row.createdByUserId)return null;
 const creator=await manager(tx,t,row.createdByUserId),approver=await manager(tx,t,d.approvalActor);
 if(creator?.id!==d.proposerMembership||approver?.id!==d.approvalMembership)return null;const src=await source(tx,t,d);if(!src)return null;
 return {id:row.id,title:d.publicTitle,category:d.sourceKind==='church_free_event'?'free-event':'small-group',...(d.sourceKind==='church_free_event'?{date:src.data.date}:{})};}
function projection(row:Row,eligible:boolean){const d=stored.parse(row.data);return {id:row.id,version:row.version,sourceId:d.sourceId,sourceKind:d.sourceKind,sourceVersion:d.sourceVersion,publicTitle:d.publicTitle,expiresAt:d.expiresAt,
 status:row.status,requestId:d.requestId,approvalRequest:d.approvalRequest??null,withdrawRequest:d.withdrawRequest??null,publicAvailable:eligible&&liveEnabled()};}

export function registerChurchPublicDirectoryRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const cache=async(_:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').header('X-Robots-Tag','noindex, nofollow').header('Referrer-Policy','no-referrer');};
 const opts={onRequest:cache,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 async function actor(tx:Tx,r:FastifyRequest):Promise<Actor>{const q=r as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=q.tenantContext;if(!hasManagerAccess(r)||!reviewEnabled()||!c||c.tenantId!==configured()||c.status!=='active'||c.viaPlatformRole||!q.user?.id||!q.authTokenFingerprint||
   (q.authSession?.sessionType!=='platform'&&(q.authSession?.sessionType!=='module'||q.authSession.moduleId!==slug))||!await tenantHasModuleEntitlement(c.tenantId,slug))throw missing();
  const m=await manager(tx,c.tenantId,q.user.id);if(!m)throw missing();return {tenantId:c.tenantId,userId:q.user.id,membershipId:m.id};}
 app.get(base+'/review',opts,async(r,reply)=>{try{const q=z.object({sourceId:id,sourceKind}).strict().parse(r.query);
  return await db.transaction(async tx=>{await lock(tx,configured());const a=await actor(tx,r);
   const rows=await tx.select().from(items).where(and(...scope(a.tenantId),eq(field('sourceId'),q.sourceId),eq(field('sourceKind'),q.sourceKind))).orderBy(desc(items.createdAt),desc(items.id)).limit(51);
   if(rows.length>50)throw changed();return {tenantId:a.tenantId,sourceId:q.sourceId,publishEnabled:liveEnabled(),listings:await Promise.all(rows.map(async row=>({...projection(row,!!await publicEntry(tx,a.tenantId,row,Date.now())),canApprove:row.status==='pending'&&row.createdByUserId!==a.userId&&Date.parse(stored.parse(row.data).expiresAt)>Date.now()})))};});
 }catch(e){return fail(reply,e);}});
 app.post(base+'/review',opts,async(r,reply)=>{try{const cmd=command.parse(r.body);
  return await db.transaction(async tx=>{await lock(tx,configured());const a=await actor(tx,r);
   const previous=await tx.select().from(items).where(and(...scope(a.tenantId),sql`(${field('requestId')}=${cmd.requestId} OR ${field('approvalRequest')}=${cmd.requestId} OR ${field('withdrawRequest')}=${cmd.requestId})`)).limit(2);
   if(previous.length>1)throw changed();if(previous[0]){const row=previous[0],d=stored.parse(row.data);
    if(cmd.action==='propose'?(row.createdByUserId!==a.userId||d.proposerMembership!==a.membershipId||d.sourceId!==cmd.sourceId||d.sourceKind!==cmd.sourceKind||d.sourceVersion!==cmd.sourceVersion||d.publicTitle!==cmd.publicTitle):
     row.id!==cmd.listingId||(cmd.action==='approve'?d.approvalActor!==a.userId||d.approvalMembership!==a.membershipId||d.approvalRequest!==cmd.requestId||cmd.listingVersion!==1:d.withdrawActor!==a.userId||d.withdrawMembership!==a.membershipId||d.withdrawRequest!==cmd.requestId||row.version!==cmd.listingVersion+1))throw changed();
    return {listing:projection(row,!!await publicEntry(tx,a.tenantId,row,Date.now()))};}
   if(cmd.action==='propose'){if(!await source(tx,a.tenantId,cmd))throw changed();const rows=await tx.select().from(items).where(and(...scope(a.tenantId),eq(field('sourceId'),cmd.sourceId),eq(field('sourceKind'),cmd.sourceKind),inArray(items.status,['pending','approved']),sql`${field('expiresAt')}>${new Date().toISOString()}`)).limit(1);if(rows.length)throw changed();
    const {action:_,...data}=cmd;const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,createdByUserId:a.userId,title:'Public church listing review',status:'pending',
     data:{...data,proposerMembership:a.membershipId,expiresAt:new Date(Date.now()+7*86400000).toISOString()}}).returning();return {listing:projection(saved,false)};}
   const [row]=await tx.select().from(items).where(and(...scope(a.tenantId),eq(items.id,cmd.listingId),eq(items.version,cmd.listingVersion))).limit(1).for('update');if(!row)throw changed();const d=stored.parse(row.data);
   if(cmd.action==='approve'){if(row.status!=='pending'||row.version!==1||row.createdByUserId===a.userId||!row.createdByUserId||Date.parse(d.expiresAt)<=Date.now()||!await source(tx,a.tenantId,d))throw changed();
    if((await manager(tx,a.tenantId,row.createdByUserId))?.id!==d.proposerMembership)throw changed();
    const [saved]=await tx.update(items).set({status:'approved',version:2,updatedAt:new Date(),data:{...d,approvalActor:a.userId,approvalMembership:a.membershipId,approvalRequest:cmd.requestId}}).where(and(eq(items.id,row.id),eq(items.version,row.version))).returning();return {listing:projection(saved,!!await publicEntry(tx,a.tenantId,saved,Date.now()))};}
   if(!['pending','approved'].includes(row.status))throw changed();
   const [saved]=await tx.update(items).set({status:'withdrawn',version:row.version+1,updatedAt:new Date(),data:{...d,withdrawActor:a.userId,withdrawMembership:a.membershipId,withdrawRequest:cmd.requestId}}).where(and(eq(items.id,row.id),eq(items.version,row.version))).returning();return {listing:projection(saved,false)};
  });}catch(e){return fail(reply,e);}});
 // Anonymous scope is deliberately independent of caller-controlled tenant headers.
 // Never return native record IDs, names, location, time, roster, capacity, or availability counts.
 app.get(base+'/list',{onRequest:cache},async(r,reply)=>{try{
  z.object({}).strict().parse(r.query);if(!liveEnabled()||!await tenantHasModuleEntitlement(configured(),slug))throw missing();
  return await db.transaction(async tx=>{const t=configured();await lock(tx,t);const rows=await tx.select().from(items).where(and(...scope(t),eq(items.status,'approved'),sql`${field('expiresAt')}>${new Date().toISOString()}`)).limit(101);
   if(rows.length>100)throw changed();const entries=[];for(const row of rows){const entry=await publicEntry(tx,t,row,Date.now());if(entry)entries.push(entry);}return {entries};});
 }catch(e){return fail(reply,e);}});
}
