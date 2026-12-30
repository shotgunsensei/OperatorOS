import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {isPropertyPortalOnly,propertyModuleSlug as slug} from './property-case-fence.js';
import {propertyVisitProposalService} from './property-vendor-visit-proposals.js';
import {propertyArcService} from './property-arc.js';
import {propertyIssueCureService} from './property-issue-cure.js';
import {propertyBoardMinutesService} from './property-board-minutes.js';
import {propertyAdvisoryPollService} from './property-advisory-poll.js';
import {financeDate,financeId,financeSeal} from './property-finance-core.js';
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bad=()=>new PropertyCaseError('HOA_CASE_CONFLICT'),missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND'),deny=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
export const governanceKind=z.enum(['visit','guideline','hearing','term','advisory']);
type Kind=z.infer<typeof governanceKind>;
const text=z.string().trim().min(8).max(500),when=z.string().datetime();
const policy=z.object({documentId:financeId,revision:z.number().int().positive(),digest:financeSeal}).strict();
export const governanceDetails=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('visit'),arrivedAt:when,departedAt:when,outcome:z.enum(['observed_complete','observed_incomplete','no_access']),observation:text}).strict(),
 z.object({kind:z.literal('guideline'),checks:z.array(z.object({section:text,result:z.enum(['meets','exception','not_applicable']),evidence:text}).strict()).min(1).max(12)}).strict(),
 z.object({kind:z.literal('hearing'),policy,scheduledAt:when,observedAt:when,outcome:z.enum(['heard','adjourned','not_held']),recordReference:text,cureProposal:text}).strict(),
 z.object({kind:z.literal('term'),policy,actionId:financeId,officerId:financeId,role:z.enum(['records','maintenance','finance','board_coordination']),startsOn:financeDate,endsOn:financeDate,handoff:text}).strict(),
 z.object({kind:z.literal('advisory'),policy,eligibilityBasis:text,requireActiveTerms:z.boolean(),nonbindingConfirmed:z.literal(true)}).strict()
]);
type Details=z.infer<typeof governanceDetails>;
export const governanceDraft=z.object({requestId:financeId,expectedDigest:financeSeal,reviewerId:financeId,details:governanceDetails,confirmed:z.literal(true)}).strict();
type Draft=z.infer<typeof governanceDraft>;
type Source={digest:string;revision:number;authorId?:string;reviewerId?:string;policy?:z.infer<typeof policy>;items?:{id:string;ownerId:string}[];officerIds?:string[];startAt?:string;endAt?:string};
type Row={id:string;source_digest:string;source_revision:number;author_id:string;reviewer_id:string;details:Details;digest:string;status:'pending'|'accepted'|'returned'|'acknowledged'|'withdrawn';reason:string|null;reviewed_at:Date|null;acknowledged_at:Date|null};
const fields='id,source_digest,source_revision,author_id,reviewer_id,details,digest,status,reason,reviewed_at,acknowledged_at';
const view=(r:Row)=>({id:r.id,sourceDigest:r.source_digest,sourceRevision:r.source_revision,authorId:r.author_id,reviewerId:r.reviewer_id,details:r.details,digest:r.digest,status:r.status,reason:r.reason,reviewedAt:r.reviewed_at,acknowledgedAt:r.acknowledged_at});
export async function applyPropertyGovernanceReviewSchema(db:Pick<PoolClient,'query'>){
 await db.query(`CREATE SCHEMA IF NOT EXISTS hoa_governance_review;
 CREATE TABLE IF NOT EXISTS hoa_governance_review.records(
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,kind text NOT NULL CHECK(kind IN ('visit','guideline','hearing','term','advisory')),source_id uuid NOT NULL,id uuid NOT NULL,
 source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),source_revision int NOT NULL CHECK(source_revision>0),
 author_id varchar(36) NOT NULL,reviewer_id varchar(36) NOT NULL,details jsonb NOT NULL,digest text NOT NULL CHECK(digest~'^[a-f0-9]{64}$'),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','returned','acknowledged','withdrawn')),
 reason text,reviewed_at timestamptz,acknowledged_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,kind,source_id,id),CHECK(author_id<>reviewer_id));
 CREATE UNIQUE INDEX IF NOT EXISTS hoa_governance_one_pending ON hoa_governance_review.records(tenant_id,kind,source_id,source_digest) WHERE status='pending';
 CREATE TABLE IF NOT EXISTS hoa_governance_review.actions(
 tenant_id varchar(36) NOT NULL,kind text NOT NULL,source_id uuid NOT NULL,record_id uuid NOT NULL,id uuid NOT NULL,
 actor_id varchar(36) NOT NULL,action text NOT NULL CHECK(action IN ('accept','return','acknowledge','withdraw')),digest text NOT NULL CHECK(digest~'^[a-f0-9]{64}$'),reason text NOT NULL,
 PRIMARY KEY(tenant_id,kind,source_id,id),FOREIGN KEY(tenant_id,kind,source_id,record_id) REFERENCES hoa_governance_review.records(tenant_id,kind,source_id,id) ON DELETE RESTRICT);
 REVOKE ALL ON SCHEMA hoa_governance_review FROM PUBLIC;
 REVOKE ALL ON ALL TABLES IN SCHEMA hoa_governance_review FROM PUBLIC;`);
}
export async function verifyPropertyGovernanceReviewSchema(db:Pick<PoolClient,'query'>){
 if(!(await db.query<{ok:boolean}>(`SELECT to_regclass('hoa_governance_review.records') IS NOT NULL AND to_regclass('hoa_governance_review.actions') IS NOT NULL AS ok`)).rows[0]?.ok)throw Error('HOA governance review schema unavailable');
}
async function policyCurrent(db:PoolClient,tenant:string,p:z.infer<typeof policy>){
 const r=(await db.query<{document_id:string;title:string;revision:number;version_id:string;source_ref:string;note:string}>(`SELECT d.document_id,d.title,v.revision,v.version_id,v.source_ref,v.note FROM hoa_policy_index d JOIN hoa_policy_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.document_id
 WHERE d.tenant_id=$1 AND d.document_id=$2 ORDER BY v.revision DESC LIMIT 1 FOR SHARE OF d,v`,[tenant,p.documentId])).rows[0];
 return !!r&&r.revision===p.revision&&p.digest===digest([r.document_id,r.title,r.revision,r.version_id,r.source_ref,r.note]);
}
export function propertyGovernanceReview(pool:Pick<Pool,'connect'>){
 const visit=propertyVisitProposalService(pool),arc=propertyArcService(pool),issue=propertyIssueCureService(pool),board=propertyBoardMinutesService(pool),advisory=propertyAdvisoryPollService(pool);
 async function officer(db:PoolClient,tenant:string,id?:string){
  return (await db.query<{id:string;name:string}>(`SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND ($2::varchar IS NULL OR m.user_id=$2)
    AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=m.user_id)
    AND EXISTS(SELECT 1 FROM tenant_user_module_access g JOIN modules mod ON mod.id=g.module_id AND mod.slug=$3 AND mod.archived_at IS NULL WHERE g.tenant_id=m.tenant_id AND g.user_id=m.user_id AND g.access_level IN ('user','manager','module_admin'))
    ORDER BY u.id LIMIT 101 FOR SHARE OF m,u`,[tenant,id??null,slug])).rows;
 }
 async function tx<T>(a:PropertyActor,op:(db:PoolClient)=>Promise<T>){const db=await pool.connect();try{await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+a.tenantId+':'+slug]);
  if(!a.manager||await isPropertyPortalOnly(db,a.tenantId,a.userId)||(await officer(db,a.tenantId,a.userId)).length!==1)throw deny();
  const result=await op(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 async function source(db:PoolClient,a:PropertyActor,kind:Kind,id:string):Promise<Source>{
  if(kind==='guideline')return arc.governanceSource(db,a,id);
  if(kind==='hearing')return issue.governanceSource(db,a,id);
  if(kind==='term')return board.governanceSource(db,a,id);
  if(kind==='advisory')return advisory.governanceSource(db,a,id);
  const v=await visit.currentAcknowledgedVisit(db,a,id,true);if(!v||!v.endAt)throw missing();
  return {digest:digest([a.tenantId,id,v]),revision:v.revision,startAt:v.startAt,endAt:v.endAt};
 }
 async function validate(db:PoolClient,a:PropertyActor,kind:Kind,s:Source,d:Details){
  if(d.kind!==kind)throw bad();if('policy'in d&&!await policyCurrent(db,a.tenantId,d.policy))throw bad();
  if(d.kind==='visit'&&(!s.startAt||!s.endAt||Date.parse(d.arrivedAt)<Date.parse(s.startAt)||Date.parse(d.departedAt)>Date.now()||Date.parse(d.arrivedAt)>Date.parse(d.departedAt)||Date.parse(d.departedAt)-Date.parse(d.arrivedAt)>86400000))throw bad();
  if(d.kind==='guideline'&&(!s.policy||new Set(d.checks.map(c=>c.section.toLowerCase())).size!==d.checks.length))throw bad();
  if(d.kind==='hearing'&&(Date.parse(d.observedAt)>Date.now()||Date.parse(d.observedAt)<Date.parse(d.scheduledAt)))throw bad();
  if(d.kind==='term'&&(d.startsOn>=d.endsOn||Date.parse(d.endsOn)-Date.parse(d.startsOn)>3*366*86400000||!s.items?.some(i=>i.id===d.actionId&&i.ownerId===d.officerId)||(await officer(db,a.tenantId,d.officerId)).length!==1))throw bad();
  if(d.kind==='advisory'&&d.requireActiveTerms){
   if(!s.officerIds?.length)throw bad();
   for(const id of s.officerIds){
    const found=await db.query<Row&{source_id:string}>(`SELECT source_id,${fields} FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind='term' AND status='acknowledged' AND details->>'officerId'=$2 AND details->>'startsOn'<=CURRENT_DATE::text AND details->>'endsOn'>=CURRENT_DATE::text LIMIT 10 FOR SHARE`,[a.tenantId,id]);
    let active=false;for(const row of found.rows){const term=governanceDetails.parse(row.details);if(term.kind!=='term'||!await policyCurrent(db,a.tenantId,term.policy))continue;const native=await board.governanceSource(db,a,row.source_id);if(native.digest===row.source_digest&&native.revision===row.source_revision&&native.items.some(i=>i.id===term.actionId&&i.ownerId===id))active=true;}if(!active)throw bad();
   }
  }
 }
 async function list(db:PoolClient,a:PropertyActor,kind:Kind,id:string,s:Source){return (await db.query<Row>(`SELECT ${fields} FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND source_digest=$4 AND (author_id=$5 OR reviewer_id=$5 OR (kind='term' AND details->>'officerId'=$5)) ORDER BY created_at DESC LIMIT 30`,[a.tenantId,kind,id,s.digest,a.userId])).rows;}
 return {
  async assertAdvisory(db:PoolClient,a:PropertyActor,id:string,expected:string,version:number){
   const s=await source(db,a,'advisory',id);if(s.digest!==expected||s.revision!==version)throw bad();
   const r=(await db.query<Row>(`SELECT ${fields} FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind='advisory' AND source_id=$2 AND source_digest=$3 AND source_revision=$4 AND status='accepted' ORDER BY reviewed_at DESC LIMIT 1 FOR SHARE`,[a.tenantId,id,expected,version])).rows[0];
   if(!r||r.author_id!==s.authorId||r.reviewer_id!==s.reviewerId)throw bad();
   const details=governanceDetails.parse(r.details);if(details.kind!=='advisory'||digest([a.tenantId,'advisory',id,s.digest,s.revision,r.author_id,r.reviewer_id,r.id,details])!==r.digest)throw bad();
   await validate(db,a,'advisory',s,details);
  },
  async overview(a:PropertyActor,kind:Kind,id:string){return tx(a,async db=>{const s=await source(db,a,kind,id),officers=await officer(db,a.tenantId);
   const docs=(await db.query<{document_id:string;title:string;revision:number;version_id:string;source_ref:string;note:string}>(`SELECT d.document_id,d.title,v.revision,v.version_id,v.source_ref,v.note FROM hoa_policy_index d JOIN LATERAL(SELECT revision,version_id,source_ref,note FROM hoa_policy_versions WHERE tenant_id=d.tenant_id AND document_id=d.document_id ORDER BY revision DESC LIMIT 1)v ON true WHERE d.tenant_id=$1 ORDER BY d.title,d.document_id LIMIT 100`,[a.tenantId])).rows;
   return {actorId:a.userId,source:s,policies:docs.map(p=>({documentId:p.document_id,title:p.title,revision:p.revision,digest:digest([p.document_id,p.title,p.revision,p.version_id,p.source_ref,p.note])})),officers:officers.length>100?[]:officers,canPrepare:!s.authorId||s.authorId===a.userId,records:(await list(db,a,kind,id,s)).map(view)};});},
  async prepare(a:PropertyActor,kind:Kind,id:string,b:Draft){return tx(a,async db=>{const s=await source(db,a,kind,id);if(s.digest!==b.expectedDigest||s.authorId&&s.authorId!==a.userId||s.reviewerId&&s.reviewerId!==b.reviewerId||b.reviewerId===a.userId||(await officer(db,a.tenantId,b.reviewerId)).length!==1)throw deny();
   await validate(db,a,kind,s,b.details);const pin=digest([a.tenantId,kind,id,s.digest,s.revision,a.userId,b.reviewerId,b.requestId,b.details]);
   const old=(await db.query<Row>(`SELECT ${fields} FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4`,[a.tenantId,kind,id,b.requestId])).rows[0];
   if(old){if(old.author_id!==a.userId||old.digest!==pin)throw bad();return view(old);}
   if((await db.query(`SELECT count(*)::int n FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind=$2 AND source_id=$3`,[a.tenantId,kind,id])).rows[0].n>=30)throw bad();
   const r=(await db.query<Row>(`INSERT INTO hoa_governance_review.records(tenant_id,kind,source_id,id,source_digest,source_revision,author_id,reviewer_id,details,digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING ${fields}`,[a.tenantId,kind,id,b.requestId,s.digest,s.revision,a.userId,b.reviewerId,JSON.stringify(b.details),pin])).rows[0];return view(r);});},
  async transition(a:PropertyActor,kind:Kind,id:string,recordId:string,key:string,expected:string,action:'accept'|'return'|'acknowledge'|'withdraw',reason:string){return tx(a,async db=>{
   const s=await source(db,a,kind,id),r=(await db.query<Row>(`SELECT ${fields} FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4 FOR UPDATE`,[a.tenantId,kind,id,recordId])).rows[0];
   if(!r||r.digest!==expected||r.source_digest!==s.digest||r.source_revision!==s.revision||s.reviewerId&&r.reviewer_id!==s.reviewerId||s.authorId&&r.author_id!==s.authorId)throw bad();
   const details=governanceDetails.parse(r.details);if(digest([a.tenantId,kind,id,s.digest,s.revision,r.author_id,r.reviewer_id,r.id,details])!==r.digest)throw bad();
   const pin=digest([r.digest,a.userId,action,reason]);const old=(await db.query<{actor_id:string;digest:string;record_id:string}>(`SELECT actor_id,digest,record_id FROM hoa_governance_review.actions WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4`,[a.tenantId,kind,id,key])).rows[0];
   if(old){if(old.actor_id!==a.userId||old.digest!==pin||old.record_id!==recordId)throw bad();return view(r);}
   if(action==='accept'||action==='return'){if(r.status!=='pending'||a.userId!==r.reviewer_id||a.userId===r.author_id||(await officer(db,a.tenantId,r.author_id)).length!==1)throw deny();await validate(db,a,kind,s,details);
    if(action==='accept'&&details.kind==='term'){
     const overlap=await db.query(`SELECT 1 FROM hoa_governance_review.records WHERE tenant_id=$1 AND kind='term' AND status IN ('accepted','acknowledged') AND details->>'role'=$2 AND details->>'officerId'=$3 AND details->>'startsOn'<=$4 AND details->>'endsOn'>=$5 LIMIT 1 FOR SHARE`,[a.tenantId,details.role,details.officerId,details.endsOn,details.startsOn]);if(overlap.rows.length)throw bad();}
   }else if(action==='acknowledge'){if(details.kind!=='term'||r.status!=='accepted'||details.officerId!==a.userId||details.endsOn<new Date().toISOString().slice(0,10))throw deny();await validate(db,a,kind,s,details);}
   else if(!['pending','accepted','acknowledged'].includes(r.status)||a.userId!==r.author_id&&a.userId!==r.reviewer_id)throw deny();
   const status=action==='accept'?'accepted':action==='return'?'returned':action==='acknowledge'?'acknowledged':'withdrawn';
   await db.query(`INSERT INTO hoa_governance_review.actions(tenant_id,kind,source_id,record_id,id,actor_id,action,digest,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[a.tenantId,kind,id,recordId,key,a.userId,action,pin,reason]);
   const next=(await db.query<Row>(`UPDATE hoa_governance_review.records SET status=$5,reason=$6,reviewed_at=CASE WHEN $5 IN ('accepted','returned') THEN now() ELSE reviewed_at END,acknowledged_at=CASE WHEN $5='acknowledged' THEN now() ELSE acknowledged_at END WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4 RETURNING ${fields}`,[a.tenantId,kind,id,recordId,status,reason])).rows[0];return view(next);
  });}
 };
}
