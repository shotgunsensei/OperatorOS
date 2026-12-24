import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {readConsignorDocument} from '../lib/industry/consignment-document-preview.js';

const slug='consignment',kind='industry_v1:private_consignor_document_grant';
const endpoint='/v1/modules/consignment/industry-operations/consignor-portal';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const clock=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pair=z.object({statementId:id,statementVersion:version,recipientId:id}).strict();
const query=pair.extend({statementVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const sourceFields={consignorId:id,consignorVersion:version,sourceDigest:digest,snapshot:digest};
const binding={membershipId:id,accessId:id};
const approve=pair.extend({...sourceFields,...binding,action:z.literal('release'),priorGrantId:id.nullable(),confirmed:z.literal(true)}).strict();
const revoke=z.object({action:z.literal('revoke'),grantId:id,expectedVersion:version,recipientId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[approve,revoke]);
const stored=pair.extend({...sourceFields,...binding,generation:version,priorGrantId:id.nullable(),releasedAt:clock,expiresAt:clock,revokedAt:clock.optional(),revokedBy:id.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Pair=z.infer<typeof pair>;
type Stored=z.infer<typeof stored>;
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
const duration=7*86400000;
class Refusal extends Error{constructor(readonly status:number,detail:string){super(detail);}}
const missing=()=>new Refusal(404,'The exact consignor document authorization is unavailable.');
const changed=()=>new Refusal(409,'The selected statement, current stock or authorization changed. Recheck before continuing.');
const lane=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind));
async function lock(tx:Tx,t:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);}
async function now(tx:Tx){const r=await tx.execute<{ms:string}>(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`);const n=Number(r.rows[0]?.ms);if(!Number.isSafeInteger(n))throw Error();return n;}
const samePair=(a:Pair,b:Pair)=>a.statementId===b.statementId&&a.statementVersion===b.statementVersion&&a.recipientId===b.recipientId;
async function recipient(tx:Tx,t:string,u:string):Promise<Recipient>{
 const found=await tx.execute<Recipient>(sql`SELECT u.id AS "userId",m.id AS "membershipId",a.id AS "accessId",u.name,u.email
 FROM tenant_users m JOIN users u ON u.id=m.user_id
 JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
 JOIN modules mod ON mod.id=a.module_id JOIN tenants t ON t.id=m.tenant_id
 WHERE m.tenant_id=${t} AND m.user_id=${u} AND m.role='viewer'
 AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
 AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
 AND mod.status IN ('live','active','beta') AND t.status='active' FOR SHARE OF m,u,a,mod,t`);
 const d=await resolveTenantModuleAccess(u,t,slug);
 if(found.rows.length!==1||d.hasAccess||d.reason!=='explicit_deny'||d.viaPlatformRole||!await tenantHasModuleEntitlement(t,slug))throw missing();
 return found.rows[0];
}
async function currentManager(tx:Tx,t:string,u:string){
 const found=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
 WHERE m.tenant_id=${t} AND m.user_id=${u} AND m.role IN ('owner','admin','member')
 AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
 if(found.rows.length!==1)throw missing();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
 WHERE a.tenant_id=${t} AND a.user_id=${u} AND mod.slug=${slug} FOR SHARE OF a`);
 const d=await resolveTenantModuleAccess(u,t,slug);
 if(!d.hasAccess||d.viaPlatformRole||!(d.accessLevel==='manager'||d.accessLevel==='user'&&['owner','admin'].includes(found.rows[0].role)))throw missing();
}
function parse(row:Row):Stored{
 const p=stored.safeParse(row.data);
 if(!p.success||row.deletedAt||!['active','revoked'].includes(row.status)||row.version!==(row.status==='active'?1:2))throw changed();
 const d=p.data;
 if(Date.parse(d.expiresAt)-Date.parse(d.releasedAt)!==duration||
  (row.status==='revoked'?(!d.revokedAt||!d.revokedBy||d.revokedAt<d.releasedAt):!!d.revokedAt||!!d.revokedBy))throw changed();
 return d;
}
async function latest(tx:Tx,t:string,u:string){
 const rows=await tx.select().from(items).where(and(lane(t),sql`${items.data}->>'recipientId'=${u}`)).limit(51);
 if(rows.length>50)throw changed();
 const history=rows.map(row=>({row,data:parse(row)})).sort((a,b)=>a.data.generation-b.data.generation);
 if(history.some((x,i)=>x.data.generation!==i+1||x.data.priorGrantId!==(i?history[i-1].row.id:null)))throw changed();
 return history.at(-1)??null;
}
async function source(tx:Tx,t:string,p:Pair){
 const r=await readConsignorDocument(tx,t,p.statementId,p.statementVersion);
 if(!r.ok)throw r.status===404?missing():changed();
 const {statement,inventory,archiveProof}=r.body;
 // Pilot covers a complete explicitly reviewed small-account snapshot, not
 // a partial page. Staff notes, payee contacts, tender and party IDs never
 // cross the grant boundary. The manager sees exactly this projection first.
 if(inventory.knownActive>25||inventory.omitted!==0||inventory.nextOffset!==null||inventory.lines.length!==inventory.knownActive)throw new Refusal(409,'The pilot requires a complete current stock snapshot of up to 25 valid items.');
 const amounts={month:statement.month,periodStart:statement.periodStart,periodThrough:statement.periodThrough,openingCents:statement.openingCents,
  salePayableCents:statement.salePayableCents,recordedPaidCents:statement.recordedPaidCents,recordedReturnCents:statement.recordedReturnCents,
  adjustmentCents:statement.adjustmentCents,closingCents:statement.closingCents};
 return {consignorId:r.consignorId,consignorVersion:r.consignorVersion,sourceDigest:archiveProof.sourceDigest,snapshot:inventory.snapshot,
  document:{statement:amounts,inventory:{asOf:inventory.asOf,lines:inventory.lines}}};
}
type Proof=Awaited<ReturnType<typeof source>>;
const sameSource=(a:Pick<Stored,'consignorId'|'consignorVersion'|'sourceDigest'|'snapshot'>,b:Proof)=>a.consignorId===b.consignorId&&a.consignorVersion===b.consignorVersion&&a.sourceDigest===b.sourceDigest&&a.snapshot===b.snapshot;
const sameIdentity=(a:Pick<Stored,'recipientId'|'membershipId'|'accessId'>,b:Recipient)=>a.recipientId===b.userId&&a.membershipId===b.membershipId&&a.accessId===b.accessId;
const active=(g:{row:Row;data:Stored},at:number)=>g.row.status==='active'&&Date.parse(g.data.expiresAt)>at;
const grantInfo=(g:{row:Row;data:Stored})=>({id:g.row.id,version:g.row.version,expiresAt:g.data.expiresAt,snapshot:g.data.snapshot});
async function noDuplicateParty(tx:Tx,t:string,party:string,recipientId:string,at:number){
 const entries=await tx.select().from(items).where(and(lane(t),eq(items.status,'active'),sql`${items.data}->>'consignorId'=${party}`)).limit(51);
 if(entries.length>50||entries.some(r=>{const d=parse(r);return Date.parse(d.expiresAt)>at&&d.recipientId!==recipientId;}))throw changed();
}
async function managerReview(tx:Tx,t:string,p:Pair){
 const old=await latest(tx,t,p.recipientId),at=await now(tx);
 const base={tenantId:t,...p,grant:old?grantInfo(old):null};
 let who:Recipient,s:Proof;
 try{
  who=await recipient(tx,t,p.recipientId);
  s=await source(tx,t,p);
  await noDuplicateParty(tx,t,s.consignorId,p.recipientId,at);
 }catch(e){
  if(old&&e instanceof Refusal)return {...base,state:'stale',canRelease:false};
  throw e;
 }
 if(old&&active(old,at)&&(!samePair(old.data,p)||!sameSource(old.data,s)||!sameIdentity(old.data,who)))return {...base,state:'stale',canRelease:false};
 const info={...base,...s,recipient:who,priorGrantId:old?.row.id??null};
 if(old&&active(old,at))return {...info,state:'released',canRelease:false};
 return {...info,state:old?(old.row.status==='revoked'?'revoked':'expired'):'available',canRelease:true};
}
const pilot=()=>process.env.OPERATOROS_CONSIGNOR_PORTAL_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID).success;
function actor(request:FastifyRequest,manager:boolean,requirePilot=true){
 const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
 const c=r.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
 (requirePilot&&(!pilot()||c.tenantId!==process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID))||
 (manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
 (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
 return {tenantId:c.tenantId,userId:r.user.id};
}
function failure(reply:FastifyReply,request:FastifyRequest,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact statement, recipient and confirmation.'});
 request.log.error('Consignor document authorization verification unavailable');return reply.code(503).send({error:'The consignor document could not be verified. Reload before retrying.'});
}
export function registerConsignorPortal(app:FastifyInstance,canManage:(r:unknown)=>boolean){
 const headers=async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
 const manager={onRequest:headers,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 const viewer={onRequest:headers,preHandler:[authenticate]};
 function manage(r:FastifyRequest,requirePilot=true){if(!canManage(r))throw missing();return actor(r,true,requirePilot);}
 app.get(endpoint+'/admin/availability',manager,async(r,reply)=>{
  try{const a=manage(r,false);return {tenantId:a.tenantId,enabled:pilot()&&a.tenantId===process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID};}
  catch(e){return failure(reply,r,e);}
 });
 if(!pilot())return;
 app.get(endpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),p=query.parse(r.query);if(p.recipientId===a.userId)throw missing();
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);return managerReview(tx,a.tenantId,p);});
  }catch(e){return failure(reply,r,e);}
 });
 app.post(endpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),i=command.parse(r.body);if(i.recipientId===a.userId)throw missing();
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
    const old=await latest(tx,a.tenantId,i.recipientId),at=await now(tx);
    if(i.action==='revoke'){
     if(!old||old.row.id!==i.grantId||old.data.recipientId!==i.recipientId)throw missing();
     if(old.row.status==='revoked'&&old.row.version===i.expectedVersion+1)return {grantId:old.row.id,state:'revoked'};
     if(old.row.status!=='active'||old.row.version!==i.expectedVersion)throw changed();
     const revokedAt=new Date(at).toISOString();
     await tx.update(items).set({status:'revoked',version:old.row.version+1,updatedAt:new Date(at),data:{...old.row.data,revokedAt,revokedBy:a.userId}}).where(and(lane(a.tenantId),eq(items.id,old.row.id)));
     return {grantId:old.row.id,state:'revoked'};
    }
    const who=await recipient(tx,a.tenantId,i.recipientId),s=await source(tx,a.tenantId,i);
    if(!sameIdentity(i,who)||!sameSource(i,s))throw changed();
    await noDuplicateParty(tx,a.tenantId,s.consignorId,i.recipientId,at);
    if(old&&active(old,at)){
     if(old.data.priorGrantId===i.priorGrantId&&samePair(old.data,i)&&sameSource(old.data,s)&&sameIdentity(old.data,who))return {grantId:old.row.id,state:'released'};
     throw changed();
    }
    if((old?.row.id??null)!==i.priorGrantId)throw changed();
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private consignor document authorization',status:'active',createdByUserId:a.userId,
     data:{statementId:i.statementId,statementVersion:i.statementVersion,recipientId:i.recipientId,consignorId:s.consignorId,consignorVersion:s.consignorVersion,
       sourceDigest:s.sourceDigest,snapshot:s.snapshot,membershipId:who.membershipId,accessId:who.accessId,generation:(old?.data.generation??0)+1,
       priorGrantId:i.priorGrantId,releasedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
    return {grantId:row.id,state:'released'};
   });
  }catch(e){return failure(reply,r,e);}
 });
 app.get(endpoint,viewer,async(r,reply)=>{
  try{const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=actor(r,false),q=z.object({entry:z.literal('1').optional()}).strict().parse(r.query);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const who=await recipient(tx,a.tenantId,a.userId),old=await latest(tx,a.tenantId,a.userId),at=await now(tx);
    const empty=()=>q.entry==='1'?{tenantId:a.tenantId,recipientId:a.userId,active:0}:{tenantId:a.tenantId,recipientId:a.userId,grant:null};
    if(!old||!active(old,at)||!sameIdentity(old.data,who))return empty();
    try{
     const s=await source(tx,a.tenantId,old.data);if(!sameSource(old.data,s))return empty();
     await noDuplicateParty(tx,a.tenantId,s.consignorId,a.userId,at);
     if(q.entry==='1')return {tenantId:a.tenantId,recipientId:a.userId,active:1};
     return {tenantId:a.tenantId,recipientId:a.userId,grant:{grantId:old.row.id,expiresAt:old.data.expiresAt,document:s.document}};
    }catch(e){if(e instanceof Refusal)return empty();throw e;}
   });
  }catch(e){return failure(reply,r,e);}
 });
}
