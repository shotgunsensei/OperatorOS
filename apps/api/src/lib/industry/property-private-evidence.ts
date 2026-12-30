import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyModuleSlug as slug} from './property-case-fence.js';
import {createClamAvScanner,clamAvConfiguration} from '../clamav-scanner.js';
import {detectAttachmentMimeType} from '../shared-attachments.js';

export const evidenceId=z.string().uuid().transform(v=>v.toLowerCase());
export const evidenceKind=z.enum(['repair_photo','records_document']);
export type EvidenceKind=z.infer<typeof evidenceKind>;
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const seal=(value:unknown)=>hash(JSON.stringify(value));
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const forbidden=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const queryVersion=z.number().int().positive().max(2147483646);
export const evidenceUpload=z.object({requestId:evidenceId,expectedVersion:queryVersion,mime:z.enum(['image/png','image/jpeg','application/pdf']),
 sha256:sha,content:z.string().min(4).max(2800000),confirmed:z.literal(true)}).strict();
type Upload=z.infer<typeof evidenceUpload>;
type Scope={kind:EvidenceKind;id:string;version:number;pin:string;canUpload:boolean;canDownload:boolean;retentionDays:number;role:'reporter'|'reviewer'|'officer'|'requester'};
type FileRow={id:string;source_version:number;pin:string;uploader_id:string;sha256:string;mime:string;bytes:number;expires_at:Date;created_at:Date;revoked_at:Date|null;content?:Buffer};
const fields='id,source_version,pin,uploader_id,sha256,mime,bytes,expires_at,created_at,revoked_at';
const view=(f:FileRow)=>({id:f.id,sourceVersion:f.source_version,sha256:f.sha256,mime:f.mime,bytes:f.bytes,expiresAt:f.expires_at,createdAt:f.created_at,revokedAt:f.revoked_at});

/** Private storage lane: never exposed through general attachments or bearer grants. Default off.
 * Deployment must integrate the approved backup, encryption, scan, retention and deletion lifecycle. */
export async function applyPropertyPrivateEvidenceSchema(db:Pick<PoolClient,'query'>){
 await db.query(`
 CREATE SCHEMA IF NOT EXISTS hoa_private_evidence;
 CREATE TABLE IF NOT EXISTS hoa_private_evidence.policy (
 tenant_id varchar(36) PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
 approved_reference text NOT NULL CHECK(char_length(approved_reference) BETWEEN 8 AND 160),
 retention_days int NOT NULL CHECK(retention_days BETWEEN 1 AND 365),
 enabled boolean NOT NULL DEFAULT false);
 CREATE TABLE IF NOT EXISTS hoa_private_evidence.files (
 tenant_id varchar(36) NOT NULL REFERENCES hoa_private_evidence.policy(tenant_id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('repair_photo','records_document')),source_id uuid NOT NULL,id uuid NOT NULL,
 source_version integer NOT NULL CHECK(source_version>0),pin text NOT NULL CHECK(pin~'^[a-f0-9]{64}$'),
 uploader_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),mime text NOT NULL CHECK(mime IN ('image/png','image/jpeg','application/pdf')),
 bytes int NOT NULL CHECK(bytes BETWEEN 1 AND 2097152),content bytea NOT NULL CHECK(octet_length(content)=bytes),
 expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),revoked_at timestamptz,
 PRIMARY KEY(tenant_id,kind,source_id,id));
 REVOKE ALL ON SCHEMA hoa_private_evidence FROM PUBLIC;
 REVOKE ALL ON ALL TABLES IN SCHEMA hoa_private_evidence FROM PUBLIC;
 `);
}
export async function verifyPropertyPrivateEvidenceSchema(db:Pick<PoolClient,'query'>){
 const r=await db.query<{ok:boolean}>(`SELECT to_regclass('hoa_private_evidence.policy') IS NOT NULL AND to_regclass('hoa_private_evidence.files') IS NOT NULL AS ok`);
 if(r.rows[0]?.ok!==true)throw Error('HOA private evidence schema unavailable');
}

export function propertyPrivateEvidence(pool:Pick<Pool,'connect'>){
 async function tx<T>(a:PropertyActor,op:(db:PoolClient)=>Promise<T>){
  const db=await pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+a.tenantId+':'+slug]);const result=await op(db);await db.query('COMMIT');return result;}
  catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 async function member(db:PoolClient,a:PropertyActor){
  const r=await db.query<{role:string;membership:string;level:string}>(`SELECT m.role,m.id membership,g.access_level level FROM tenant_users m
   JOIN users u ON u.id=m.user_id AND u.deleted_at IS NULL AND u.status='active'
   JOIN tenant_user_module_access g ON g.tenant_id=m.tenant_id AND g.user_id=m.user_id
   JOIN modules mod ON mod.id=g.module_id AND mod.slug=$3 AND mod.archived_at IS NULL
   WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role<>'viewer' AND g.access_level IN ('user','manager','module_admin') FOR SHARE OF m,u,g,mod`,[a.tenantId,a.userId,slug]);
  if(r.rows.length!==1)throw forbidden();return r.rows[0];
 }
 async function scope(db:PoolClient,a:PropertyActor,kind:EvidenceKind,id:string):Promise<Scope>{
  const m=await member(db,a),p=(await db.query<{retention_days:number}>(`SELECT retention_days FROM hoa_private_evidence.policy WHERE tenant_id=$1 AND enabled FOR SHARE`,[a.tenantId])).rows[0];
  if(!p)throw missing();
  if(kind==='repair_photo'){
   const row=(await db.query<{version:number;status:string;reporter_id:string;reviewer_id:string|null;unit_id:string;epoch:string;membership:string;portal_epoch:string;unit_version:number}>(`
    SELECT c.version,c.status,c.reporter_id,c.reviewer_id,c.unit_id,r.changed_at::text epoch,m.id membership,pr.limited_at::text portal_epoch,u.version unit_version
    FROM hoa_private_cases c JOIN hoa_case_residents r ON r.tenant_id=c.tenant_id AND r.unit_id=c.unit_id AND r.user_id=c.reporter_id AND r.active
    JOIN tenant_users m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.role='member'
    JOIN users u2 ON u2.id=m.user_id AND u2.status='active' AND u2.deleted_at IS NULL
    JOIN hoa_case_portal_principals pr ON pr.tenant_id=r.tenant_id AND pr.user_id=r.user_id
    JOIN module_workflow_items u ON u.tenant_id=c.tenant_id AND u.id=c.unit_id AND u.module_slug=$3 AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
    WHERE c.tenant_id=$1 AND c.case_id=$2 FOR SHARE OF c,r,m,u2,pr,u`,[a.tenantId,id,slug])).rows[0];
   if(!row)throw missing();
   const reporter=row.reporter_id===a.userId&&m.role==='member'&&m.membership===row.membership;
   const reviewer=row.reviewer_id===a.userId&&row.reporter_id!==a.userId&&!(await db.query(`SELECT 1 FROM hoa_case_portal_principals WHERE tenant_id=$1 AND user_id=$2 UNION ALL SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND user_id=$2 AND unit_id=$3`,[a.tenantId,a.userId,row.unit_id])).rows.length;
   if(!reporter&&!reviewer)throw missing();
   return {id,kind,version:row.version,pin:seal([a.tenantId,id,row.unit_id,row.reporter_id,row.epoch,row.membership,row.portal_epoch,row.unit_version]),
    retentionDays:p.retention_days,role:reporter?'reporter':'reviewer',canUpload:reporter&&row.status!=='closed',canDownload:true};
  }
  // Exact internal preparation request only. Reopened, recalled or superseded requests do not release bytes.
  if(!a.manager||!['owner','admin'].includes(m.role)||(await db.query('SELECT 1 FROM hoa_case_portal_principals WHERE tenant_id=$1 AND user_id=$2',[a.tenantId,a.userId])).rows.length)throw missing();
  const r=(await db.query<{version:number;state:string;requester_id:string;officer_id:string;document_id:string;requested_revision:number;requested_digest:string;title:string;version_id:string;source_ref:string;note:string}>(`
   SELECT r.version,r.state,r.requester_id,r.officer_id,r.document_id,r.requested_revision,r.requested_digest,d.title,v.version_id,v.source_ref,v.note
   FROM hoa_internal_record_requests r JOIN hoa_policy_index d ON d.tenant_id=r.tenant_id AND d.document_id=r.document_id
   JOIN hoa_policy_versions v ON v.tenant_id=r.tenant_id AND v.document_id=r.document_id AND v.revision=r.requested_revision
   WHERE r.tenant_id=$1 AND r.request_id=$2 AND r.state IN ('working','closed') AND r.officer_id<>r.requester_id FOR SHARE OF r,d,v`,[a.tenantId,id])).rows[0];
  if(!r||seal([r.document_id,r.title,r.requested_revision,r.version_id,r.source_ref,r.note])!==r.requested_digest)throw missing();
  const officer=r.officer_id===a.userId,requester=r.requester_id===a.userId;
  if(!officer&&!requester)throw missing();
  const participants=await db.query(`SELECT m.user_id FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   JOIN tenant_user_module_access g ON g.tenant_id=m.tenant_id AND g.user_id=m.user_id JOIN modules mod ON mod.id=g.module_id AND mod.slug=$4 AND mod.archived_at IS NULL
   WHERE m.tenant_id=$1 AND m.user_id IN ($2,$3) AND m.role IN ('owner','admin') AND g.access_level IN ('user','manager','module_admin')
   AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=m.user_id) FOR SHARE OF m,u,g,mod`,[a.tenantId,r.officer_id,r.requester_id,slug]);
  if(participants.rows.length!==2)throw missing();
  if(r.state==='closed'){
   const e=await db.query(`SELECT 1 FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND expected_version=$3 AND actor_id=$4 AND to_state='closed' FOR SHARE`,[a.tenantId,id,r.version-1,r.officer_id]);
   if(e.rows.length!==1)throw missing();
  }
  return {kind,id,version:r.version,pin:seal([a.tenantId,id,r.document_id,r.requested_revision,r.requested_digest,r.requester_id,r.officer_id]),
   retentionDays:p.retention_days,role:officer?'officer':'requester',canUpload:officer&&r.state==='working',canDownload:officer||r.state==='closed'};
 }
 async function find(db:PoolClient,a:PropertyActor,s:Scope,id:string,content=false){
  const r=await db.query<FileRow>(`SELECT ${fields}${content?',content':''} FROM hoa_private_evidence.files WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4 AND pin=$5 FOR SHARE`,[a.tenantId,s.kind,s.id,id,s.pin]);
  const f=r.rows[0];if(!f)throw missing();return f;
 }
 function allowed(s:Scope,f:FileRow){
  return s.canDownload&&!f.revoked_at&&f.expires_at.getTime()>Date.now()&&(s.kind==='repair_photo'?f.source_version<=s.version:f.source_version===(s.canUpload?s.version:s.version-1));
 }
 return {
  async access(a:PropertyActor){return tx(a,async db=>{await member(db,a);const r=await db.query('SELECT 1 FROM hoa_private_evidence.policy WHERE tenant_id=$1 AND enabled',[a.tenantId]);return {enabled:r.rows.length===1&&!!clamAvConfiguration()};});},
  async list(a:PropertyActor,kind:EvidenceKind,id:string){return tx(a,async db=>{const s=await scope(db,a,kind,id);const rows=(await db.query<FileRow>(`SELECT ${fields} FROM hoa_private_evidence.files WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND pin=$4 ORDER BY created_at DESC,id LIMIT 20`,[a.tenantId,kind,id,s.pin])).rows;
   return {version:s.version,canUpload:s.canUpload&&!!clamAvConfiguration(),files:rows.filter(f=>allowed(s,f)).map(f=>({...view(f),canRevoke:f.uploader_id===a.userId||s.role==='requester'&&s.canDownload})),retentionDays:s.retentionDays};});},
  async upload(a:PropertyActor,kind:EvidenceKind,id:string,input:Upload){
   const config=clamAvConfiguration();if(!config)throw forbidden();
   const content=Buffer.from(input.content,'base64');if(content.length<1||content.length>2097152||content.toString('base64')!==input.content||hash(content)!==input.sha256||detectAttachmentMimeType(content,input.mime)!==input.mime||kind==='repair_photo'&&input.mime==='application/pdf')throw conflict();
   // Authorize before any scan, then recheck the exact source and grant in the write transaction.
   const before=await tx(a,async db=>{const s=await scope(db,a,kind,id);if(!s.canUpload||s.version!==input.expectedVersion)throw conflict();return s;});
   if(await createClamAvScanner(config).scan({content,detectedMimeType:input.mime,sha256:input.sha256})!=='clean')throw conflict();
   return tx(a,async db=>{const s=await scope(db,a,kind,id);if(!s.canUpload||s.version!==input.expectedVersion||s.pin!==before.pin||s.retentionDays!==before.retentionDays)throw conflict();
    const old=(await db.query<FileRow>(`SELECT ${fields} FROM hoa_private_evidence.files WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4 FOR SHARE`,[a.tenantId,kind,id,input.requestId])).rows[0];
    if(old){if(old.uploader_id!==a.userId||old.pin!==s.pin||old.source_version!==s.version||old.sha256!==input.sha256||old.mime!==input.mime||old.bytes!==content.length||!allowed(s,old))throw conflict();return view(old);}
    const count=(await db.query<{n:number}>(`SELECT count(*)::int n FROM hoa_private_evidence.files WHERE tenant_id=$1 AND kind=$2 AND source_id=$3`,[a.tenantId,kind,id])).rows[0].n;
    if(count>=20)throw conflict();
    const added=(await db.query<FileRow>(`INSERT INTO hoa_private_evidence.files (tenant_id,kind,source_id,id,source_version,pin,uploader_id,sha256,mime,bytes,content,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+$12::int*interval '1 day') RETURNING ${fields}`,[a.tenantId,kind,id,input.requestId,s.version,s.pin,a.userId,input.sha256,input.mime,content.length,content,s.retentionDays])).rows[0];
    return view(added);
   });
  },
  async download(a:PropertyActor,kind:EvidenceKind,id:string,fileId:string){
   return tx(a,async db=>{const s=await scope(db,a,kind,id),f=await find(db,a,s,fileId,true);if(!allowed(s,f)||!f.content||f.content.length!==f.bytes||hash(f.content)!==f.sha256)throw missing();return {content:f.content,mime:f.mime};});
  },
  async revoke(a:PropertyActor,kind:EvidenceKind,id:string,fileId:string){
   return tx(a,async db=>{const s=await scope(db,a,kind,id),f=await find(db,a,s,fileId);if(f.uploader_id!==a.userId&&!(s.role==='requester'&&s.canDownload))throw missing();
    const row=(await db.query<FileRow>(`UPDATE hoa_private_evidence.files SET revoked_at=COALESCE(revoked_at,now()) WHERE tenant_id=$1 AND kind=$2 AND source_id=$3 AND id=$4 RETURNING ${fields}`,[a.tenantId,kind,id,fileId])).rows[0];return view(row);});
  }
 };
}
