import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {readConsignorDocument,CONSIGNOR_PREVIEW_MAX,CONSIGNOR_PREVIEW_PAGE_SIZE} from '../lib/industry/consignment-document-preview.js';

const slug='consignment',kind='industry_v1:private_consignor_document_grant';
const endpoint='/v1/modules/consignment/industry-operations/consignor-portal';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const clock=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pair=z.object({statementId:id,statementVersion:version,recipientId:id}).strict();
const max=CONSIGNOR_PREVIEW_MAX,pageSize=CONSIGNOR_PREVIEW_PAGE_SIZE;
const offset=z.number().int().min(0).max(max-pageSize).refine(v=>v%pageSize===0);
const wireOffset=z.string().regex(/^(?:0|[1-9][0-9]{0,2})$/).transform(Number).pipe(offset);
const query=pair.extend({statementVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version),
 offset:wireOffset.optional(),snapshot:digest.optional()}).strict().refine(v=>(v.offset??0)===0||!!v.snapshot);
const viewerQuery=z.object({entry:z.literal('1').optional(),offset:wireOffset.optional(),snapshot:digest.optional(),grantId:id.optional()}).strict()
 .refine(q=>q.entry==='1'?q.offset===undefined&&q.snapshot===undefined&&q.grantId===undefined:
   q.offset===undefined?q.snapshot===undefined&&q.grantId===undefined:!!q.snapshot&&!!q.grantId);
const sourceFields={consignorId:id,consignorVersion:version,sourceDigest:digest,snapshot:digest};
const binding={membershipId:id,accessId:id};
const pageReview=z.object({offset,proof:digest}).strict();
const approve=pair.extend({...sourceFields,...binding,reviewedPages:z.array(pageReview).min(1).max(max/pageSize),action:z.literal('release'),priorGrantId:id.nullable(),confirmed:z.literal(true)}).strict();
const revoke=z.object({action:z.literal('revoke'),grantId:id,expectedVersion:version,recipientId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[approve,revoke]);
const stored=pair.extend({...sourceFields,...binding,reviewedPagesDigest:digest.optional(),reviewedStockCount:z.number().int().min(0).max(max).optional(),reviewedPageCount:z.number().int().min(1).max(max/pageSize).optional(),generation:version,priorGrantId:id.nullable(),releasedAt:clock,expiresAt:clock,revokedAt:clock.optional(),revokedBy:id.optional()}).strict();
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
 const evidence=[d.reviewedPagesDigest,d.reviewedStockCount,d.reviewedPageCount];
 if(evidence.some(v=>v!==undefined)&&evidence.some(v=>v===undefined))throw changed();
 if(d.reviewedStockCount!==undefined&&d.reviewedPageCount!==Math.max(1,Math.ceil(d.reviewedStockCount/pageSize)))throw changed();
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
 // The existing archive verifier hashes the entire sorted, versioned current
 // projection before slicing. Keep all projected lines private here; callers
 // see just one exact page, and invalid/incomplete stock withholds all pages.
 if(inventory.knownActive>max||inventory.omitted!==0||r.allStockLines.length!==inventory.knownActive)
  throw new Refusal(409,'The pilot requires a complete current stock snapshot of up to 500 valid items.');
 const amounts={month:statement.month,periodStart:statement.periodStart,periodThrough:statement.periodThrough,openingCents:statement.openingCents,
  salePayableCents:statement.salePayableCents,recordedPaidCents:statement.recordedPaidCents,recordedReturnCents:statement.recordedReturnCents,
  adjustmentCents:statement.adjustmentCents,closingCents:statement.closingCents};
 return {consignorId:r.consignorId,consignorVersion:r.consignorVersion,sourceDigest:archiveProof.sourceDigest,snapshot:inventory.snapshot,
  statement:amounts,asOf:inventory.asOf,allLines:r.allStockLines};
}
type Proof=Awaited<ReturnType<typeof source>>;
function documentPage(s:Proof,start:number){
 const total=s.allLines.length;
 if(!offset.safeParse(start).success||start>0&&start>=total)throw changed();
 return {statement:s.statement,inventory:{asOf:s.asOf,knownActive:total,offset:start,
  nextOffset:start+pageSize<total?start+pageSize:null,lines:s.allLines.slice(start,start+pageSize)}};
}
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function proofFor(t:string,p:Pair,who:Recipient,s:Proof,start:number){
 return sha(['consignor-document-review-v2',t,p.statementId,p.statementVersion,p.recipientId,who.membershipId,who.accessId,
  s.consignorId,s.consignorVersion,s.sourceDigest,s.snapshot,documentPage(s,start)]);
}
function completeReview(t:string,p:Pair,who:Recipient,s:Proof){
 return Array.from({length:Math.max(1,Math.ceil(s.allLines.length/pageSize))},(_,i)=>({offset:i*pageSize,proof:proofFor(t,p,who,s,i*pageSize)}));
}
function preservesReview(t:string,d:Stored,who:Recipient,s:Proof){
 // Legacy single-page grants did not retain a separate coverage digest.
 // Their exact original snapshot remains independently verified rather than
 // silently granting a larger inventory. New grants retain complete evidence.
 if(d.reviewedPagesDigest===undefined)return s.allLines.length<=pageSize;
 const all=completeReview(t,d,who,s);
 return d.reviewedStockCount===s.allLines.length&&d.reviewedPageCount===all.length&&d.reviewedPagesDigest===sha(all);
}
const sameSource=(a:Pick<Stored,'consignorId'|'consignorVersion'|'sourceDigest'|'snapshot'>,b:Proof)=>a.consignorId===b.consignorId&&a.consignorVersion===b.consignorVersion&&a.sourceDigest===b.sourceDigest&&a.snapshot===b.snapshot;
const sameIdentity=(a:Pick<Stored,'recipientId'|'membershipId'|'accessId'>,b:Recipient)=>a.recipientId===b.userId&&a.membershipId===b.membershipId&&a.accessId===b.accessId;
const active=(g:{row:Row;data:Stored},at:number)=>g.row.status==='active'&&Date.parse(g.data.expiresAt)>at;
const grantInfo=(g:{row:Row;data:Stored})=>({id:g.row.id,version:g.row.version,expiresAt:g.data.expiresAt,snapshot:g.data.snapshot});
async function noDuplicateParty(tx:Tx,t:string,party:string,recipientId:string,at:number){
 const entries=await tx.select().from(items).where(and(lane(t),eq(items.status,'active'),sql`${items.data}->>'consignorId'=${party}`)).limit(51);
 if(entries.length>50||entries.some(r=>{const d=parse(r);return Date.parse(d.expiresAt)>at&&d.recipientId!==recipientId;}))throw changed();
}
async function managerReview(tx:Tx,t:string,p:z.infer<typeof query>){
 const start=p.offset??0;
 const old=await latest(tx,t,p.recipientId),at=await now(tx);
 const base={tenantId:t,statementId:p.statementId,statementVersion:p.statementVersion,recipientId:p.recipientId,grant:old?grantInfo(old):null};
 let who:Recipient,s:Proof;
 try{
  who=await recipient(tx,t,p.recipientId);
  s=await source(tx,t,p);
  await noDuplicateParty(tx,t,s.consignorId,p.recipientId,at);
 }catch(e){
  if(old&&start===0&&!p.snapshot&&e instanceof Refusal)return {...base,state:'stale',canRelease:false};
  throw e;
 }
 if(p.snapshot!==undefined&&p.snapshot!==s.snapshot)throw changed();
 if(old&&active(old,at)&&(!samePair(old.data,p)||!sameSource(old.data,s)||!sameIdentity(old.data,who)||!preservesReview(t,old.data,who,s))){
  if(p.snapshot!==undefined)throw changed();
  return {...base,state:'stale',canRelease:false};
 }
 const info={...base,consignorId:s.consignorId,consignorVersion:s.consignorVersion,sourceDigest:s.sourceDigest,snapshot:s.snapshot,
  document:documentPage(s,start),pageProof:proofFor(t,p,who,s,start),recipient:who,priorGrantId:old?.row.id??null};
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
    const reviewed=completeReview(a.tenantId,i,who,s);
    if(i.reviewedPages.length!==reviewed.length||i.reviewedPages.some((p,n)=>p.offset!==reviewed[n].offset||p.proof!==reviewed[n].proof))throw changed();
    await noDuplicateParty(tx,a.tenantId,s.consignorId,i.recipientId,at);
    if(old&&active(old,at)){
     if(old.data.priorGrantId===i.priorGrantId&&samePair(old.data,i)&&sameSource(old.data,s)&&sameIdentity(old.data,who)&&preservesReview(a.tenantId,old.data,who,s))return {grantId:old.row.id,state:'released'};
     throw changed();
    }
    if((old?.row.id??null)!==i.priorGrantId)throw changed();
    const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Private consignor document authorization',status:'active',createdByUserId:a.userId,
     data:{statementId:i.statementId,statementVersion:i.statementVersion,recipientId:i.recipientId,consignorId:s.consignorId,consignorVersion:s.consignorVersion,
       sourceDigest:s.sourceDigest,snapshot:s.snapshot,membershipId:who.membershipId,accessId:who.accessId,
       reviewedPagesDigest:sha(reviewed),reviewedStockCount:s.allLines.length,reviewedPageCount:reviewed.length,generation:(old?.data.generation??0)+1,
       priorGrantId:i.priorGrantId,releasedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
    return {grantId:row.id,state:'released'};
   });
  }catch(e){return failure(reply,r,e);}
 });
 app.get(endpoint,viewer,async(r,reply)=>{
  try{const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=actor(r,false),q=viewerQuery.parse(r.query);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const who=await recipient(tx,a.tenantId,a.userId),old=await latest(tx,a.tenantId,a.userId),at=await now(tx);
    const entry=q.entry==='1';
    const empty=()=>entry?{tenantId:a.tenantId,recipientId:a.userId,active:0}:{tenantId:a.tenantId,recipientId:a.userId,grant:null};
    if(!old||!active(old,at)||!sameIdentity(old.data,who))return empty();
    try{
     const s=await source(tx,a.tenantId,old.data);if(!sameSource(old.data,s)||!preservesReview(a.tenantId,old.data,who,s))return empty();
     if(q.offset!==undefined&&(q.snapshot!==s.snapshot||q.grantId!==old.row.id))return empty();
     await noDuplicateParty(tx,a.tenantId,s.consignorId,a.userId,at);
     if(entry)return {tenantId:a.tenantId,recipientId:a.userId,active:1};
     return {tenantId:a.tenantId,recipientId:a.userId,grant:{grantId:old.row.id,expiresAt:old.data.expiresAt,snapshot:s.snapshot,document:documentPage(s,q.offset??0)}};
    }catch(e){if(e instanceof Refusal)return empty();throw e;}
   });
  }catch(e){return failure(reply,r,e);}
 });
}
