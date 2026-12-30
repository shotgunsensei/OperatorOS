import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {readConsignorPayoutSource} from '../lib/industry/consignment-owner-payout-source.js';
import {readConsignorArchive,readConsignorDocument,CONSIGNOR_PREVIEW_MAX,CONSIGNOR_PREVIEW_PAGE_SIZE} from '../lib/industry/consignment-document-preview.js';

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
 await noConflictingPayoutParty(tx,t,party,recipientId,at);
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
 registerConsignorPayoutPortal(app,canManage);
 registerConsignorArchivePortal(app,canManage);
 registerConsignorSelfWithdrawal(app);
 const headers=async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
 const manager={onRequest:headers,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 const viewer={onRequest:headers,preHandler:[authenticate]};
 function manage(r:FastifyRequest,requirePilot=true){if(!canManage(r))throw missing();return actor(r,true,requirePilot);}
 app.get(endpoint+'/admin/availability',manager,async(r,reply)=>{
  try{const a=manage(r,false);return {tenantId:a.tenantId,enabled:pilot()&&a.tenantId===process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID};}
  catch(e){return failure(reply,r,e);}
 });
 // Resolve one already-known, existing sign-in identity without listing the tenant directory.
 // This does not create memberships, send invitations or release any document.
 app.post(endpoint+'/admin/recipient-lookup',manager,async(r,reply)=>{
  try{
   const a=manage(r,false),q=z.object({email:z.string().trim().email().max(320)}).strict().parse(r.body);
   if(a.tenantId!==process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID||!(pilot()||payoutPilot()||archivePilot()))throw missing();
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
    const found=await tx.execute<{userId:string}>(sql`SELECT u.id AS "userId" FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=${a.tenantId} AND m.role='viewer' AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND lower(u.email)=lower(${q.email}) LIMIT 2 FOR SHARE OF m,u`);
    if(found.rows.length!==1||found.rows[0].userId===a.userId)throw missing();
    const who=await recipient(tx,a.tenantId,found.rows[0].userId);
    if(who.email.trim().toLowerCase()!==q.email.toLowerCase())throw missing();
    return {tenantId:a.tenantId,recipientId:who.userId,access:'explicit_module_deny',membership:'viewer'};
   });
  }catch(e){return failure(reply,r,e);}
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

// Separate purpose: sharing a statement/stock does not authorize a payout receipt.
const payoutKind='industry_v1:private_consignor_payout_grant';
const payoutEndpoint=endpoint+'/payout-history';
const payoutPilot=()=>process.env.OPERATOROS_CONSIGNOR_PAYOUT_HISTORY_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID).success;
const payoutQuery=pair.extend({statementVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const payoutSourceFields={consignorId:id,consignorVersion:version,receiptId:id,receiptDigest:digest};
const payoutApprove=pair.extend({...payoutSourceFields,...binding,action:z.literal('release'),commandId:id,priorGrantId:id.nullable(),confirmed:z.literal(true)}).strict();
const payoutRevoke=revoke.extend({statementId:id}).strict();
const payoutCommand=z.discriminatedUnion('action',[payoutApprove,payoutRevoke]);
const payoutStored=pair.extend({...payoutSourceFields,...binding,commandId:id,generation:version,priorGrantId:id.nullable(),releasedAt:clock,expiresAt:clock,
 revokedAt:clock.optional(),revokedBy:id.optional()}).strict();
type PayoutStored=z.infer<typeof payoutStored>;
type PayoutSource=NonNullable<Extract<Awaited<ReturnType<typeof readConsignorPayoutSource>>,{ok:true}>['source']>;
const payoutLane=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,payoutKind));
const payoutChanged=()=>new Refusal(409,'The exact recorded payout or recipient changed. Review before sharing.');
function payoutGrant(row:Row):PayoutStored{
 const d=payoutStored.parse(row.data);
 if(row.deletedAt||!['active','revoked'].includes(row.status)||row.version!==(row.status==='active'?1:2)||Date.parse(d.expiresAt)-Date.parse(d.releasedAt)!==duration||
   (row.status==='revoked'?(!d.revokedAt||!d.revokedBy||d.revokedAt<d.releasedAt):!!d.revokedAt||!!d.revokedBy))throw payoutChanged();
 return d;
}
async function payoutLatest(tx:Tx,t:string,statementId:string){
 const rows=await tx.select().from(items).where(and(payoutLane(t),sql`${items.data}->>'statementId'=${statementId}`)).limit(51);
 if(rows.length>50)throw payoutChanged();
 const all=rows.map(row=>({row,data:payoutGrant(row)})).sort((a,b)=>a.data.generation-b.data.generation);
 if(new Set(all.map(x=>x.data.commandId)).size!==all.length||all.some((x,i)=>x.data.generation!==i+1||x.data.priorGrantId!==(i?all[i-1].row.id:null)||
   (i>0&&x.data.releasedAt<all[i-1].data.expiresAt&&(all[i-1].row.status!=='revoked'||x.data.releasedAt<all[i-1].data.revokedAt!))))throw payoutChanged();
 return all.at(-1)??null;
}
const payoutActive=(g:{row:Row;data:PayoutStored},at:number)=>g.row.status==='active'&&Date.parse(g.data.expiresAt)>at;
const payoutSame=(a:Pick<PayoutStored,'receiptId'|'receiptDigest'|'consignorId'|'consignorVersion'>,b:PayoutSource)=>a.receiptId===b.receiptId&&a.receiptDigest===b.receiptDigest&&a.consignorId===b.consignorId&&a.consignorVersion===b.consignorVersion;
const payoutInfo=(g:{row:Row;data:PayoutStored},u:string)=>({id:g.row.id,version:g.row.version,expiresAt:g.data.expiresAt,receiptDigest:g.data.receiptDigest,
 commandId:g.row.createdByUserId===u?g.data.commandId:null,revokedByMe:g.data.revokedBy===u});
// Separate permissions, but an issuer may not claim conflicting consignor/account associations.
async function noConflictingPayoutParty(tx:Tx,t:string,party:string,u:string,at:number){
 const rows=await tx.select().from(items).where(and(payoutLane(t),eq(items.status,'active'),sql`(${items.data}->>'consignorId'=${party} OR ${items.data}->>'recipientId'=${u})`)).limit(51);
 if(rows.length>50||rows.some(r=>{const d=payoutGrant(r);return Date.parse(d.expiresAt)>at&&(d.recipientId!==u||d.consignorId!==party);}))throw payoutChanged();
 await noConflictingArchiveParty(tx,t,party,u,at);
}
async function noConflictingDocumentParty(tx:Tx,t:string,party:string,u:string,at:number){
 const rows=await tx.select().from(items).where(and(lane(t),eq(items.status,'active'),sql`(${items.data}->>'consignorId'=${party} OR ${items.data}->>'recipientId'=${u})`)).limit(51);
 if(rows.length>50||rows.some(r=>{const d=parse(r);return Date.parse(d.expiresAt)>at&&(d.recipientId!==u||d.consignorId!==party);}))throw payoutChanged();
}
async function payoutSource(tx:Tx,t:string,p:Pair){
 const result=await readConsignorPayoutSource(tx,t,p.statementId,p.statementVersion);
 if(!result.ok)throw result.status===404?missing():payoutChanged();return result.source;
}
function payoutActor(r:FastifyRequest,isManager:boolean,requirePilot=true){
 const a=actor(r,isManager,false);
 if(requirePilot&&(!payoutPilot()||a.tenantId!==process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID))throw missing();return a;
}
function payoutFailure(reply:FastifyReply,r:FastifyRequest,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact payout, recipient and confirmation.'});
 r.log.error('Private consignor payout authorization verification unavailable');return reply.code(503).send({error:'The exact recorded payout could not be verified.'});
}
export function registerConsignorPayoutPortal(app:FastifyInstance,canManage:(r:unknown)=>boolean){
 const headers=async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
 const manager={onRequest:headers,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 const viewer={onRequest:headers,preHandler:[authenticate]};
 const manage=(r:FastifyRequest,required=true)=>{if(!canManage(r))throw missing();return payoutActor(r,true,required);};
 app.get(payoutEndpoint+'/admin/availability',manager,async(r,reply)=>{
  try{const a=manage(r,false);z.object({}).strict().parse(r.query);return {tenantId:a.tenantId,enabled:payoutPilot()&&a.tenantId===process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID};}
  catch(e){return payoutFailure(reply,r,e);}
 });
 if(!payoutPilot())return;
 app.get(payoutEndpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),p=payoutQuery.parse(r.query);if(p.recipientId===a.userId)throw missing();return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
   const old=await payoutLatest(tx,a.tenantId,p.statementId),at=await now(tx),active=old&&payoutActive(old,at);
   if(active&&old.data.recipientId!==p.recipientId)throw payoutChanged();
   const grant=old&&old.data.recipientId===p.recipientId?payoutInfo(old,a.userId):null;
   const base={tenantId:a.tenantId,...p,grant,priorGrantId:old?.row.id??null};
   try{
    const who=await recipient(tx,a.tenantId,p.recipientId),s=await payoutSource(tx,a.tenantId,p);
    if(!s)return {...base,state:grant?'stale':'unavailable',canRelease:false};
    await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,p.recipientId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,p.recipientId,at);
    if(active&&(!samePair(old.data,p)||!payoutSame(old.data,s)||!sameIdentity(old.data,who)))return {...base,state:'stale',canRelease:false};
    return {...base,state:active?'released':'available',canRelease:!active,recipient:who,...s};
   }catch(e){if(grant&&e instanceof Refusal)return {...base,state:'stale',canRelease:false};throw e;}
  });}catch(e){return payoutFailure(reply,r,e);}
 });
 app.post(payoutEndpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),i=payoutCommand.parse(r.body);z.object({}).strict().parse(r.query);if(i.recipientId===a.userId)throw missing();return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
   const old=await payoutLatest(tx,a.tenantId,i.statementId),at=await now(tx);
   if(i.action==='revoke'){
    if(!old||old.row.id!==i.grantId||old.data.recipientId!==i.recipientId)throw missing();
    if(old.row.status==='revoked'&&old.row.version===i.expectedVersion+1&&old.data.revokedBy===a.userId)return {grantId:old.row.id,state:'revoked'};
    if(old.row.status!=='active'||old.row.version!==i.expectedVersion)throw payoutChanged();
    const iso=new Date(at).toISOString();await tx.update(items).set({status:'revoked',version:old.row.version+1,updatedAt:new Date(at),data:{...old.row.data,revokedAt:iso,revokedBy:a.userId}}).where(and(payoutLane(a.tenantId),eq(items.id,old.row.id)));
    return {grantId:old.row.id,state:'revoked'};
   }
   const who=await recipient(tx,a.tenantId,i.recipientId),s=await payoutSource(tx,a.tenantId,i);
   if(!s||!sameIdentity(i,who)||!payoutSame(i,s))throw payoutChanged();
   await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,i.recipientId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,i.recipientId,at);
   if(old&&payoutActive(old,at)){
    if(old.row.createdByUserId===a.userId&&old.data.commandId===i.commandId&&old.data.priorGrantId===i.priorGrantId&&samePair(old.data,i)&&payoutSame(old.data,s)&&sameIdentity(old.data,who))return {grantId:old.row.id,state:'released'};
    throw payoutChanged();
   }
   if((old?.row.id??null)!==i.priorGrantId||(old?.data.generation??0)>=50)throw payoutChanged();
   const commandUsed=await tx.select({id:items.id}).from(items).where(and(payoutLane(a.tenantId),sql`${items.data}->>'commandId'=${i.commandId}`)).limit(1);
   if(commandUsed.length)throw payoutChanged();
   const rows=await tx.select().from(items).where(and(payoutLane(a.tenantId),sql`${items.data}->>'recipientId'=${i.recipientId}`)).limit(51);
   if(rows.length>=50||rows.some(r=>payoutGrant(r).commandId===i.commandId)||rows.filter(r=>r.status==='active'&&Date.parse(payoutGrant(r).expiresAt)>at).length>=12)throw payoutChanged();
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:payoutKind,title:'Private consignor recorded payout authorization',status:'active',createdByUserId:a.userId,
    data:{statementId:i.statementId,statementVersion:i.statementVersion,recipientId:i.recipientId,consignorId:s.consignorId,consignorVersion:s.consignorVersion,receiptId:s.receiptId,receiptDigest:s.receiptDigest,
     membershipId:who.membershipId,accessId:who.accessId,commandId:i.commandId,generation:(old?.data.generation??0)+1,priorGrantId:i.priorGrantId,releasedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
   return {grantId:row.id,state:'released'};
  });}catch(e){return payoutFailure(reply,r,e);}
 });
 app.get(payoutEndpoint,viewer,async(r,reply)=>{
  try{const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=payoutActor(r,false),q=z.object({entry:z.literal('1').optional()}).strict().parse(r.query);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const who=await recipient(tx,a.tenantId,a.userId),at=await now(tx);
    const rows=await tx.select().from(items).where(and(payoutLane(a.tenantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(51);
    if(rows.length>50)throw payoutChanged();const grants=[];
    for(const row of rows){
     const d=payoutGrant(row);if(Date.parse(d.expiresAt)<=at||!sameIdentity(d,who))continue;
     try{if((await payoutLatest(tx,a.tenantId,d.statementId))?.row.id!==row.id)continue;
      const s=await payoutSource(tx,a.tenantId,d);if(!s||!payoutSame(d,s))continue;
      await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,a.userId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,a.userId,at);
      grants.push({grantId:row.id,expiresAt:d.expiresAt,document:s.document});
     }catch(e){if(!(e instanceof Refusal))throw e;}
    }
    if(grants.length>12)throw payoutChanged();return q.entry==='1'?{tenantId:a.tenantId,recipientId:a.userId,active:grants.length>0?1:0}:
     {tenantId:a.tenantId,recipientId:a.userId,grants:grants.sort((x,y)=>y.document.recordedOn.localeCompare(x.document.recordedOn)||x.grantId.localeCompare(y.grantId))};
   });
  }catch(e){return payoutFailure(reply,r,e);}
 });
}

// Independent, deliberately reviewed history of exact immutable archived statements.
const archiveKind='industry_v1:private_consignor_archive_grant';
const archiveEndpoint=endpoint+'/statement-history';
const archivePilot=()=>process.env.OPERATOROS_CONSIGNOR_STATEMENT_HISTORY_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID).success;
const archiveQuery=pair.extend({statementVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const archiveSourceFields={consignorId:id,consignorVersion:version,receiptId:id,receiptDigest:digest};
const archiveApprove=pair.extend({...archiveSourceFields,...binding,action:z.literal('release'),commandId:id,priorGrantId:id.nullable(),confirmed:z.literal(true)}).strict();
const archiveRevoke=revoke.extend({statementId:id}).strict();
const archiveCommand=z.discriminatedUnion('action',[archiveApprove,archiveRevoke]);
const archiveStored=pair.extend({...archiveSourceFields,...binding,commandId:id,generation:version,priorGrantId:id.nullable(),releasedAt:clock,expiresAt:clock,
 revokedAt:clock.optional(),revokedBy:id.optional()}).strict();
type ArchiveStored=z.infer<typeof archiveStored>;
type ArchiveSource={receiptId:string;receiptDigest:string;consignorId:string;consignorVersion:number;document:{month:string;periodStart:string;periodThrough:string;openingCents:number;salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number}};
const archiveLane=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,archiveKind));
const archiveChanged=()=>new Refusal(409,'The exact archived statement or recipient changed. Review before sharing.');
function archiveGrant(row:Row):ArchiveStored{
 const d=archiveStored.parse(row.data);
 if(row.deletedAt||!['active','revoked'].includes(row.status)||row.version!==(row.status==='active'?1:2)||Date.parse(d.expiresAt)-Date.parse(d.releasedAt)!==duration||
   (row.status==='revoked'?(!d.revokedAt||!d.revokedBy||d.revokedAt<d.releasedAt):!!d.revokedAt||!!d.revokedBy))throw archiveChanged();
 return d;
}
async function archiveLatest(tx:Tx,t:string,statementId:string){
 const rows=await tx.select().from(items).where(and(archiveLane(t),sql`${items.data}->>'statementId'=${statementId}`)).limit(51);
 if(rows.length>50)throw archiveChanged();
 const all=rows.map(row=>({row,data:archiveGrant(row)})).sort((a,b)=>a.data.generation-b.data.generation);
 if(new Set(all.map(x=>x.data.commandId)).size!==all.length||all.some((x,i)=>x.data.generation!==i+1||x.data.priorGrantId!==(i?all[i-1].row.id:null)||
   (i>0&&x.data.releasedAt<all[i-1].data.expiresAt&&(all[i-1].row.status!=='revoked'||x.data.releasedAt<all[i-1].data.revokedAt!))))throw archiveChanged();
 return all.at(-1)??null;
}
const archiveActive=(g:{row:Row;data:ArchiveStored},at:number)=>g.row.status==='active'&&Date.parse(g.data.expiresAt)>at;
const archiveSame=(a:Pick<ArchiveStored,'receiptId'|'receiptDigest'|'consignorId'|'consignorVersion'>,b:ArchiveSource)=>a.receiptId===b.receiptId&&a.receiptDigest===b.receiptDigest&&a.consignorId===b.consignorId&&a.consignorVersion===b.consignorVersion;
const archiveInfo=(g:{row:Row;data:ArchiveStored},u:string)=>({id:g.row.id,version:g.row.version,expiresAt:g.data.expiresAt,receiptDigest:g.data.receiptDigest,
 commandId:g.row.createdByUserId===u?g.data.commandId:null,revokedByMe:g.data.revokedBy===u});
// Separate permissions, but an issuer may not claim conflicting consignor/account associations.
async function noConflictingArchiveParty(tx:Tx,t:string,party:string,u:string,at:number){
 const rows=await tx.select().from(items).where(and(archiveLane(t),eq(items.status,'active'),sql`(${items.data}->>'consignorId'=${party} OR ${items.data}->>'recipientId'=${u})`)).limit(51);
 if(rows.length>50||rows.some(r=>{const d=archiveGrant(r);return Date.parse(d.expiresAt)>at&&(d.recipientId!==u||d.consignorId!==party);}))throw archiveChanged();
}
async function archiveSource(tx:Tx,t:string,p:Pair):Promise<ArchiveSource>{
 const r=await readConsignorArchive(tx,t,p.statementId,p.statementVersion);
 if(!r.ok)throw r.status===404?missing():archiveChanged();
 const d=r.doc;
 const document={month:d.month,periodStart:d.periodStart,periodThrough:d.periodThrough,openingCents:d.openingCents,
   salePayableCents:d.salePayableCents,recordedPaidCents:d.recordedPaidCents,recordedReturnCents:d.recordedReturnCents,
   adjustmentCents:d.adjustmentCents,closingCents:d.closingCents};
 // No current inventory or date in this exact, immutable statement witness.
 return {receiptId:p.statementId,receiptDigest:sha(['consignor-archived-statement-v1',t,p.statementId,p.statementVersion,r.consignorId,r.consignorVersion,r.archiveProof,document]),
   consignorId:r.consignorId,consignorVersion:r.consignorVersion,document};
}
function archiveActor(r:FastifyRequest,isManager:boolean,requirePilot=true){
 const a=actor(r,isManager,false);
 if(requirePilot&&(!archivePilot()||a.tenantId!==process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID))throw missing();return a;
}
function archiveFailure(reply:FastifyReply,r:FastifyRequest,e:unknown){
 if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact archived statement, recipient and confirmation.'});
 r.log.error('Private consignor archived statement authorization verification unavailable');return reply.code(503).send({error:'The exact archived statement could not be verified.'});
}
// Manager offboarding of explicit historical statement authorizations, independent of stock/payout grants.
const revokeBatchLane='consignor-archive-admin-private',revokeBatchKind='archived_statement_revocation_batch_v1';
const revokeChoice=z.object({statementId:id,grantId:id,expectedVersion:z.literal(1)}).strict();
const revokeBatchQuery=z.object({consignorId:id,recipientId:id}).strict();
const revokeBatchCommand=revokeBatchQuery.extend({commandId:id,selection:z.array(revokeChoice).min(2).max(12),confirmed:z.literal(true)}).strict().refine(v=>new Set(v.selection.map(s=>s.statementId)).size===v.selection.length&&new Set(v.selection.map(s=>s.grantId)).size===v.selection.length);
type RevokeBatchCommand=z.infer<typeof revokeBatchCommand>;
const revokeBatchScope=(tenant:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,revokeBatchLane),eq(items.itemType,revokeBatchKind));
async function batchRevocationReceipt(tx:Tx,t:string,u:string,commandId:string,expectedDigest?:string){
 const rows=await tx.select().from(items).where(and(revokeBatchScope(t),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;
 const row=rows[0];if(rows.length!==1||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==u)throw archiveChanged();
 const d=z.object({commandId:id,recipientId:id,consignorId:id,selection:z.string().max(2400),digest,revokedAt:clock}).strict().parse(row.data);
 const selection=z.array(revokeChoice).min(2).max(12).parse(JSON.parse(d.selection));
 if(new Set(selection.map(s=>s.statementId)).size!==selection.length||new Set(selection.map(s=>s.grantId)).size!==selection.length||d.commandId!==commandId||d.digest!==sha(['archive-batch-revocation-v1',t,u,commandId,d.consignorId,d.recipientId,selection])||(expectedDigest&&d.digest!==expectedDigest))throw archiveChanged();
 for(const choice of selection){const [grant]=await tx.select().from(items).where(and(archiveLane(t),eq(items.id,choice.grantId))).limit(1);if(!grant)throw archiveChanged();const data=archiveGrant(grant);
  if(grant.status!=='revoked'||grant.version!==2||data.statementId!==choice.statementId||data.recipientId!==d.recipientId||data.consignorId!==d.consignorId||data.revokedBy!==u||data.revokedAt!==d.revokedAt)throw archiveChanged();}
 return {receiptId:row.id,commandId,consignorId:d.consignorId,recipientId:d.recipientId,revokedAt:d.revokedAt,selection};
}
function registerArchiveRevocationBatch(app:FastifyInstance,manager:{onRequest:(r:FastifyRequest,res:FastifyReply)=>Promise<void>;preHandler:(typeof requireTenantMember|ReturnType<typeof requireTenantModuleAccess>|typeof requireTenantModuleWriteAccess)[];bodyLimit:number},manage:(r:FastifyRequest,required?:boolean)=>ReturnType<typeof archiveActor>){
 const path=archiveEndpoint+'/admin/revocation-batch';
 app.get(path,manager,async(r,reply)=>{
  try{const a=manage(r),q=revokeBatchQuery.parse(r.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
   const rows=await tx.select().from(items).where(and(archiveLane(a.tenantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${q.recipientId} and ${items.data}->>'consignorId'=${q.consignorId}`)).limit(51);
   if(rows.length>50)throw archiveChanged();const grants=[];for(const row of rows){const data=archiveGrant(row),latest=await archiveLatest(tx,a.tenantId,data.statementId);if(latest?.row.id!==row.id)throw archiveChanged();grants.push({statementId:data.statementId,statementVersion:data.statementVersion,grantId:row.id,expectedVersion:row.version,expiresAt:data.expiresAt});}
   return {tenantId:a.tenantId,...q,grants:grants.sort((x,y)=>x.statementId.localeCompare(y.statementId))};
  });}catch(e){return archiveFailure(reply,r,e);}
 });
 app.post(path,manager,async(r,reply)=>{
  try{const a=manage(r),i:RevokeBatchCommand=revokeBatchCommand.parse(r.body),commitment=sha(['archive-batch-revocation-v1',a.tenantId,a.userId,i.commandId,i.consignorId,i.recipientId,i.selection]);z.object({}).strict().parse(r.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
    const prior=await batchRevocationReceipt(tx,a.tenantId,a.userId,i.commandId,commitment);if(prior)return prior;
    const grants=[];for(const choice of i.selection){const old=await archiveLatest(tx,a.tenantId,choice.statementId);if(!old||old.row.id!==choice.grantId||old.row.status!=='active'||old.row.version!==choice.expectedVersion||old.data.consignorId!==i.consignorId||old.data.recipientId!==i.recipientId)throw archiveChanged();grants.push(old);}
    const at=await now(tx),revokedAt=new Date(at).toISOString();
    for(const grant of grants){const [saved]=await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date(at),data:{...grant.row.data,revokedAt,revokedBy:a.userId}}).where(and(archiveLane(a.tenantId),eq(items.id,grant.row.id),eq(items.status,'active'),eq(items.version,1))).returning({id:items.id});if(!saved)throw archiveChanged();}
    await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:revokeBatchLane,itemType:revokeBatchKind,title:'Reviewed archived statement authorization withdrawal',status:'recorded',createdByUserId:a.userId,data:{commandId:i.commandId,recipientId:i.recipientId,consignorId:i.consignorId,selection:JSON.stringify(i.selection),digest:commitment,revokedAt}});
    const result=await batchRevocationReceipt(tx,a.tenantId,a.userId,i.commandId,commitment);if(!result)throw archiveChanged();return result;
   });
  }catch(e){return archiveFailure(reply,r,e);}
 });
 app.get(path+'/receipt',manager,async(r,reply)=>{try{const a=manage(r),{commandId}=z.object({commandId:id}).strict().parse(r.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);const result=await batchRevocationReceipt(tx,a.tenantId,a.userId,commandId);if(!result)throw missing();return result;});}catch(e){return archiveFailure(reply,r,e);}});
}

export function registerConsignorArchivePortal(app:FastifyInstance,canManage:(r:unknown)=>boolean){
 const headers=async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
 const manager={onRequest:headers,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
 const viewer={onRequest:headers,preHandler:[authenticate]};
 const manage=(r:FastifyRequest,required=true)=>{if(!canManage(r))throw missing();return archiveActor(r,true,required);};
 app.get(archiveEndpoint+'/admin/availability',manager,async(r,reply)=>{
  try{const a=manage(r,false);z.object({}).strict().parse(r.query);return {tenantId:a.tenantId,enabled:archivePilot()&&a.tenantId===process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID};}
  catch(e){return archiveFailure(reply,r,e);}
 });
 if(!archivePilot())return;
 registerArchiveRevocationBatch(app,manager,manage);
 app.get(archiveEndpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),p=archiveQuery.parse(r.query);if(p.recipientId===a.userId)throw missing();return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
   const old=await archiveLatest(tx,a.tenantId,p.statementId),at=await now(tx),active=old&&archiveActive(old,at);
   if(active&&old.data.recipientId!==p.recipientId)throw archiveChanged();
   const grant=old&&old.data.recipientId===p.recipientId?archiveInfo(old,a.userId):null;
   const base={tenantId:a.tenantId,...p,grant,priorGrantId:old?.row.id??null};
   try{
    const who=await recipient(tx,a.tenantId,p.recipientId),s=await archiveSource(tx,a.tenantId,p);
    if(!s)return {...base,state:grant?'stale':'unavailable',canRelease:false};
    await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,p.recipientId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,p.recipientId,at);
    if(active&&(!samePair(old.data,p)||!archiveSame(old.data,s)||!sameIdentity(old.data,who)))return {...base,state:'stale',canRelease:false};
    return {...base,state:active?'released':'available',canRelease:!active,recipient:who,...s};
   }catch(e){if(grant&&e instanceof Refusal)return {...base,state:'stale',canRelease:false};throw e;}
  });}catch(e){return archiveFailure(reply,r,e);}
 });
 app.post(archiveEndpoint+'/admin',manager,async(r,reply)=>{
  try{const a=manage(r),i=archiveCommand.parse(r.body);z.object({}).strict().parse(r.query);if(i.recipientId===a.userId)throw missing();return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await currentManager(tx,a.tenantId,a.userId);
   const old=await archiveLatest(tx,a.tenantId,i.statementId),at=await now(tx);
   if(i.action==='revoke'){
    if(!old||old.row.id!==i.grantId||old.data.recipientId!==i.recipientId)throw missing();
    if(old.row.status==='revoked'&&old.row.version===i.expectedVersion+1&&old.data.revokedBy===a.userId)return {grantId:old.row.id,state:'revoked'};
    if(old.row.status!=='active'||old.row.version!==i.expectedVersion)throw archiveChanged();
    const iso=new Date(at).toISOString();await tx.update(items).set({status:'revoked',version:old.row.version+1,updatedAt:new Date(at),data:{...old.row.data,revokedAt:iso,revokedBy:a.userId}}).where(and(archiveLane(a.tenantId),eq(items.id,old.row.id)));
    return {grantId:old.row.id,state:'revoked'};
   }
   const who=await recipient(tx,a.tenantId,i.recipientId),s=await archiveSource(tx,a.tenantId,i);
   if(!s||!sameIdentity(i,who)||!archiveSame(i,s))throw archiveChanged();
   await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,i.recipientId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,i.recipientId,at);
   if(old&&archiveActive(old,at)){
    if(old.row.createdByUserId===a.userId&&old.data.commandId===i.commandId&&old.data.priorGrantId===i.priorGrantId&&samePair(old.data,i)&&archiveSame(old.data,s)&&sameIdentity(old.data,who))return {grantId:old.row.id,state:'released'};
    throw archiveChanged();
   }
   if((old?.row.id??null)!==i.priorGrantId||(old?.data.generation??0)>=50)throw archiveChanged();
   const commandUsed=await tx.select({id:items.id}).from(items).where(and(archiveLane(a.tenantId),sql`${items.data}->>'commandId'=${i.commandId}`)).limit(1);
   if(commandUsed.length)throw archiveChanged();
   const rows=await tx.select().from(items).where(and(archiveLane(a.tenantId),sql`${items.data}->>'recipientId'=${i.recipientId}`)).limit(51);
   if(rows.length>=50||rows.some(r=>archiveGrant(r).commandId===i.commandId)||rows.filter(r=>r.status==='active'&&Date.parse(archiveGrant(r).expiresAt)>at).length>=12)throw archiveChanged();
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:archiveKind,title:'Private consignor archived statement authorization',status:'active',createdByUserId:a.userId,
    data:{statementId:i.statementId,statementVersion:i.statementVersion,recipientId:i.recipientId,consignorId:s.consignorId,consignorVersion:s.consignorVersion,receiptId:s.receiptId,receiptDigest:s.receiptDigest,
     membershipId:who.membershipId,accessId:who.accessId,commandId:i.commandId,generation:(old?.data.generation??0)+1,priorGrantId:i.priorGrantId,releasedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
   return {grantId:row.id,state:'released'};
  });}catch(e){return archiveFailure(reply,r,e);}
 });
 // Own-only intersection of two independent existing releases, never a new
 // grant or a same-month guess. Both native source proofs and current binding
 // must still succeed under the same lock. No current balance is calculated.
 app.get(endpoint+'/history-crosswalk',viewer,async(r,reply)=>{
  try{const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=archiveActor(r,false),p=payoutActor(r,false);if(a.tenantId!==p.tenantId||a.userId!==p.userId)throw missing();z.object({}).strict().parse(r.query);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);const who=await recipient(tx,a.tenantId,a.userId),at=await now(tx);
    const archives=await tx.select().from(items).where(and(archiveLane(a.tenantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(51);
    const payouts=await tx.select().from(items).where(and(payoutLane(a.tenantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(51);
    if(archives.length>50||payouts.length>50)throw archiveChanged();const eligiblePayouts=payouts.map(row=>({row,data:payoutGrant(row)})),pairs=[];
    for(const row of archives){const d=archiveGrant(row);if(Date.parse(d.expiresAt)<=at||!sameIdentity(d,who))continue;
     const matches=eligiblePayouts.filter(x=>x.data.statementId===d.statementId&&x.data.statementVersion===d.statementVersion&&x.data.consignorId===d.consignorId&&x.data.consignorVersion===d.consignorVersion&&sameIdentity(x.data,who)&&payoutActive(x,at));if(matches.length!==1)continue;const other=matches[0];
     try{if((await archiveLatest(tx,a.tenantId,d.statementId))?.row.id!==row.id||(await payoutLatest(tx,a.tenantId,d.statementId))?.row.id!==other.row.id)continue;
      const archive=await archiveSource(tx,a.tenantId,d),payout=await payoutSource(tx,a.tenantId,other.data);if(!archiveSame(d,archive)||!payout||!payoutSame(other.data,payout)||archive.document.month!==payout.document.month)continue;
      await noConflictingPayoutParty(tx,a.tenantId,d.consignorId,a.userId,at);await noConflictingDocumentParty(tx,a.tenantId,d.consignorId,a.userId,at);
      pairs.push({archiveGrantId:row.id,payoutGrantId:other.row.id,expiresAt:d.expiresAt<other.data.expiresAt?d.expiresAt:other.data.expiresAt,statement:archive.document,payout:payout.document});
     }catch(e){if(!(e instanceof Refusal))throw e;}
    }
    if(pairs.length>12)throw archiveChanged();return {tenantId:a.tenantId,recipientId:a.userId,pairs:pairs.sort((x,y)=>y.statement.month.localeCompare(x.statement.month)||x.archiveGrantId.localeCompare(y.archiveGrantId))};
   });
  }catch(e){return archiveFailure(reply,r,e);}
 });
 app.get(archiveEndpoint,viewer,async(r,reply)=>{
  try{const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=archiveActor(r,false),q=z.object({entry:z.literal('1').optional()}).strict().parse(r.query);
   return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const who=await recipient(tx,a.tenantId,a.userId),at=await now(tx);
    const rows=await tx.select().from(items).where(and(archiveLane(a.tenantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(51);
    if(rows.length>50)throw archiveChanged();const grants=[];
    for(const row of rows){
     const d=archiveGrant(row);if(Date.parse(d.expiresAt)<=at||!sameIdentity(d,who))continue;
     try{if((await archiveLatest(tx,a.tenantId,d.statementId))?.row.id!==row.id)continue;
      const s=await archiveSource(tx,a.tenantId,d);if(!s||!archiveSame(d,s))continue;
      await noConflictingPayoutParty(tx,a.tenantId,s.consignorId,a.userId,at);await noConflictingDocumentParty(tx,a.tenantId,s.consignorId,a.userId,at);
      grants.push({grantId:row.id,expiresAt:d.expiresAt,document:s.document});
     }catch(e){if(!(e instanceof Refusal))throw e;}
    }
    if(grants.length>12)throw archiveChanged();return q.entry==='1'?{tenantId:a.tenantId,recipientId:a.userId,active:grants.length>0?1:0}:
     {tenantId:a.tenantId,recipientId:a.userId,grants:grants.sort((x,y)=>y.document.month.localeCompare(x.document.month)||x.grantId.localeCompare(y.grantId))};
   });
  }catch(e){return archiveFailure(reply,r,e);}
 });
}

// Self-withdrawal only narrows an existing exact viewer grant. No new role, data scope or financial action.
const declineScope=z.enum(['document','archive','payout']);
const declineCommand=z.object({scope:declineScope,grantId:id,expectedVersion:z.literal(1),confirmed:z.literal(true)}).strict();
const declineQuery=z.object({scope:declineScope,grantId:id}).strict();
type DeclineScope=z.infer<typeof declineScope>;
const selfWithdrawalEnabled=()=>process.env.OPERATOROS_CONSIGNOR_SELF_WITHDRAW_ENABLED==='1';
function declineActor(r:FastifyRequest,s:DeclineScope){return s==='document'?actor(r,false):s==='archive'?archiveActor(r,false):payoutActor(r,false);}
async function exactOwnGrant(tx:Tx,t:string,u:string,s:DeclineScope,grantId:string){const who=await recipient(tx,t,u),l=s==='document'?lane(t):s==='archive'?archiveLane(t):payoutLane(t);const [row]=await tx.select().from(items).where(and(l,eq(items.id,grantId),sql`${items.data}->>'recipientId'=${u}`)).limit(1);if(!row)throw missing();const data=s==='document'?parse(row):s==='archive'?archiveGrant(row):payoutGrant(row);if(!sameIdentity(data,who))throw missing();if(row.status==='active'){const current=s==='document'?await latest(tx,t,u):s==='archive'?await archiveLatest(tx,t,data.statementId):await payoutLatest(tx,t,data.statementId);if(!current||current.row.id!==grantId)throw missing();}return {row,data,l};}
const pairWithdrawalLane='consignor-self-withdrawal-private',pairWithdrawalKind='paired_history_withdrawal_v1';
const pairWithdrawalQuery=z.object({archiveGrantId:id,payoutGrantId:id}).strict().refine(v=>v.archiveGrantId!==v.payoutGrantId);
const pairWithdrawalCommand=z.object({archiveGrantId:id,payoutGrantId:id,commandId:id,expectedVersion:z.literal(1),confirmed:z.literal(true)}).strict().refine(v=>v.archiveGrantId!==v.payoutGrantId);
const pairWithdrawalScope=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,pairWithdrawalLane),eq(items.itemType,pairWithdrawalKind));
async function ownHistoryPair(tx:Tx,t:string,u:string,archiveGrantId:string,payoutGrantId:string){
 const archive=await exactOwnGrant(tx,t,u,'archive',archiveGrantId),payout=await exactOwnGrant(tx,t,u,'payout',payoutGrantId);
 if(!samePair(archive.data,payout.data)||archive.data.consignorId!==payout.data.consignorId||archive.data.consignorVersion!==payout.data.consignorVersion)throw changed();
 return {archive,payout};
}
async function ownPairReceipt(tx:Tx,t:string,u:string,commandId:string,expected?:{archiveGrantId:string;payoutGrantId:string}){
 const rows=await tx.select().from(items).where(and(pairWithdrawalScope(t),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;const row=rows[0];
 if(rows.length!==1||row.createdByUserId!==u||row.deletedAt||row.status!=='recorded'||row.version!==1)throw missing();
 const d=z.object({commandId:id,archiveGrantId:id,payoutGrantId:id,revokedAt:clock,digest}).strict().parse(row.data);
 if(d.commandId!==commandId||d.digest!==sha(['own-history-pair-withdrawal-v1',t,u,commandId,d.archiveGrantId,d.payoutGrantId])||expected&&(expected.archiveGrantId!==d.archiveGrantId||expected.payoutGrantId!==d.payoutGrantId))throw changed();
 const p=await ownHistoryPair(tx,t,u,d.archiveGrantId,d.payoutGrantId);
 if([p.archive,p.payout].some(g=>g.row.status!=='revoked'||g.row.version!==2||g.data.revokedBy!==u||g.data.revokedAt!==d.revokedAt))throw changed();
 return {tenantId:t,recipientId:u,receiptId:row.id,commandId,archiveGrantId:d.archiveGrantId,payoutGrantId:d.payoutGrantId,state:'revoked',version:2};
}
function registerOwnPairWithdrawal(app:FastifyInstance){
 const path=endpoint+'/self-withdrawal/pair',viewer={onRequest:async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');},preHandler:[authenticate],bodyLimit:1024};
 async function resolved(r:FastifyRequest){const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;const a=archiveActor(r,false),p=payoutActor(r,false);if(a.tenantId!==p.tenantId||a.userId!==p.userId)throw missing();return a;}
 app.get(path,viewer,async(r,reply)=>{try{const a=await resolved(r),q=r.query as Record<string,unknown>;
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);
   if(Object.hasOwn(q,'commandId')){const {commandId}=z.object({commandId:id}).strict().parse(q);const found=await ownPairReceipt(tx,a.tenantId,a.userId,commandId);if(!found)throw missing();return found;}
   const i=pairWithdrawalQuery.parse(q),p=await ownHistoryPair(tx,a.tenantId,a.userId,i.archiveGrantId,i.payoutGrantId);
   const at=await now(tx);if([p.archive,p.payout].some(g=>g.row.status!=='active'||g.row.version!==1||Date.parse(g.data.expiresAt)<=at))throw changed();
   return {tenantId:a.tenantId,recipientId:a.userId,...i,state:'active',version:1,writeEnabled:selfWithdrawalEnabled()};
  });
 }catch(e){return failure(reply,r,e);}});
 app.post(path,viewer,async(r,reply)=>{try{const i=pairWithdrawalCommand.parse(r.body),a=await resolved(r);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);const prior=await ownPairReceipt(tx,a.tenantId,a.userId,i.commandId,i);if(prior)return prior;
  const p=await ownHistoryPair(tx,a.tenantId,a.userId,i.archiveGrantId,i.payoutGrantId),at=await now(tx);
  if(!selfWithdrawalEnabled()||[p.archive,p.payout].some(g=>g.row.status!=='active'||g.row.version!==1||Date.parse(g.data.expiresAt)<=at))throw changed();
  const iso=new Date(at).toISOString();
  for(const g of [p.archive,p.payout]){const [saved]=await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date(at),data:{...g.row.data,revokedAt:iso,revokedBy:a.userId}}).where(and(g.l,eq(items.id,g.row.id),eq(items.status,'active'),eq(items.version,1))).returning({id:items.id});if(!saved)throw changed();}
  await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:pairWithdrawalLane,itemType:pairWithdrawalKind,title:'Viewer withdrew exact historical statement and payout pair',status:'recorded',data:{commandId:i.commandId,archiveGrantId:i.archiveGrantId,payoutGrantId:i.payoutGrantId,revokedAt:iso,digest:sha(['own-history-pair-withdrawal-v1',a.tenantId,a.userId,i.commandId,i.archiveGrantId,i.payoutGrantId])}});
  const result=await ownPairReceipt(tx,a.tenantId,a.userId,i.commandId,i);if(!result)throw changed();return result;
 });}catch(e){return failure(reply,r,e);}});
}
export function registerConsignorSelfWithdrawal(app:FastifyInstance){registerOwnPairWithdrawal(app);const path=endpoint+'/self-withdrawal',viewer={onRequest:async(_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');},preHandler:[authenticate],bodyLimit:1024};
 async function resolved(r:FastifyRequest,s:DeclineScope){const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return declineActor(r,s);}
 app.get(path,viewer,async(r,reply)=>{try{const q=declineQuery.parse(r.query),a=await resolved(r,q.scope);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const g=await exactOwnGrant(tx,a.tenantId,a.userId,q.scope,q.grantId);return {tenantId:a.tenantId,recipientId:a.userId,scope:q.scope,grantId:g.row.id,state:g.row.status,version:g.row.version,writeEnabled:selfWithdrawalEnabled()};});}catch(e){return failure(reply,r,e);}});
 app.post(path,viewer,async(r,reply)=>{try{const i=declineCommand.parse(r.body),a=await resolved(r,i.scope);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const g=await exactOwnGrant(tx,a.tenantId,a.userId,i.scope,i.grantId);if(g.row.status==='revoked'&&g.row.version===2&&g.data.revokedBy===a.userId)return {tenantId:a.tenantId,recipientId:a.userId,scope:i.scope,grantId:g.row.id,state:'revoked',version:2};if(!selfWithdrawalEnabled()||g.row.status!=='active'||g.row.version!==i.expectedVersion)throw changed();const at=await now(tx),iso=new Date(at).toISOString();const [saved]=await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date(at),data:{...g.row.data,revokedAt:iso,revokedBy:a.userId}}).where(and(g.l,eq(items.id,g.row.id),eq(items.status,'active'),eq(items.version,1))).returning({id:items.id});if(!saved)throw changed();return {tenantId:a.tenantId,recipientId:a.userId,scope:i.scope,grantId:g.row.id,state:'revoked',version:2};});}catch(e){return failure(reply,r,e);}});
}
