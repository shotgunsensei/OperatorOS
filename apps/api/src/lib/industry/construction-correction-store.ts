import { createHash } from 'node:crypto';
import { desc, and, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers, users } from '../../schema.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import { ATTACHMENT_SCAN_JOB,createAttachmentWithOutcome,detectAttachmentMimeType,getAttachmentServiceStatus,postgresAttachmentStorage } from '../shared-attachments.js';
import { writeAudit } from '../audit.js';
import { permitWarrantyPrivateProofObjectType,readPrivateProofAttachment } from '../private-proof-attachment.js';
import { canStagePrivateCorrectionFile,parsePrivateCorrectionFile,PrivateCorrectionFileInputError,readPrivateCorrectionPin,reviewAbandonedPrivateCorrectionFile,type PrivateCorrectionSelection } from './construction-private-correction-file.js';
import { validPrivateProofRetention } from './construction-private-proof-policy.js';
import { assertReinspection,assertWorkerProof,type CorrectionEvidence } from './construction-correction-rules.js';

const slug='permit-warranty';
const type='construction_inspection_correction_v1'; // Deliberately not exposed by the generic API.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Command={action:'reassign';requestId:string;expectedVersion:number;expectedAssigneeId:string;assigneeId:string;reason:string}|{action:'return';requestId:string;expectedVersion:number;expectedEvidenceId:string;expectedEvidenceVersion:number;reason:string}|{action:'assign';failureId:string;assigneeId:string;instructions:string}|{action:'submit';expectedVersion:number;evidenceId:string;privateFile?:PrivateCorrectionSelection}|{action:'verify';expectedVersion:number;reinspectionId:string};
type Row=typeof items.$inferSelect;
type Source=CorrectionEvidence & { createdAt:number;version:number };
const scoped=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const correctionScope=(s:Scope)=>and(scoped(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`);
const display=(r:Row)=>({id:r.id,status:r.status,version:r.version,data:r.data});
export class CorrectionError extends Error {
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new CorrectionError(404,'Correction or inspection not found.');
const blocked=(message:string)=>new CorrectionError(409,message);
async function ensureProject(tx:Tx,s:Scope) {
  const rows=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!rows.length)throw missing();
}
async function source(tx:Tx,s:Scope,id:string):Promise<Source> {
  const result=await tx.execute<Source>(sql`
    SELECT source.id,substring(source.item_type from 13) AS kind,source.version,source.data, source.created_by_user_id AS creator, (extract(epoch FROM source.created_at)*1000000)::double precision AS "createdAt"
    FROM module_workflow_items source
    JOIN module_workflow_items inspection ON inspection.id::text=source.data->>'inspectionId'
    JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
    WHERE source.id=${id} AND source.tenant_id=${s.tenantId} AND source.module_slug=${slug}
      AND source.item_type IN ('industry_v1:inspection_attempt','industry_v1:inspection_evidence')
      AND source.deleted_at IS NULL AND inspection.tenant_id=source.tenant_id AND inspection.module_slug=source.module_slug
      AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
      AND permit.tenant_id=source.tenant_id AND permit.module_slug=source.module_slug AND permit.item_type='industry_v1:permit'
      AND permit.deleted_at IS NULL AND permit.data->>'projectId'=${s.projectId}`);
  if(!result.rows.length)throw missing();
  return result.rows[0];
}

export async function listConstructionCorrections(s:Scope) {
  return db.transaction(async tx=>{
    if(s.manager)await ensureProject(tx,s);
    const rows=await tx.select().from(items).where(and(correctionScope(s),
      s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`)).orderBy(items.createdAt,items.id).limit(201);
    if(rows.length>200)throw blocked('This job exceeds the correction review limit.');
    const history=await tx.select().from(items).where(and(returnScope(s),
      s.manager?undefined:sql`${items.data}->>'workerId'=${s.actorId}`)).orderBy(desc(items.createdAt),desc(items.id)).limit(201);
    if(history.length>200)throw blocked('This job exceeds the correction return history limit.');
    return rows.map(row=>({...display(row),canSubmit:row.status==='assigned'&&row.data.assigneeId===s.actorId,
      returns:history.filter(h=>h.data.correctionId===row.id).map(returnView)}));
  });
}

/** Only managers receive a list of currently active same-tenant team members; no emails. */
export async function listCorrectionTeam(s:Scope) {
  if(!s.manager)throw missing();
  return db.transaction(async tx=>{
    await ensureProject(tx,s);
    const rows=await tx.selectDistinct({id:users.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
      eq(tenantUsers.tenantId,s.tenantId),ne(tenantUsers.role,'viewer'),eq(users.status,'active'),isNull(users.deletedAt)))
      .orderBy(users.name,users.id).limit(201);
    if(rows.length>200)throw blocked('The correction team exceeds the supported roster size.');
    return rows;
  });
}

const lockCorrectionTenant=(tx:Tx,s:Scope)=>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const proofUnavailable=()=>new CorrectionError(404,'Current private proof file not available.');
const privateProofType=permitWarrantyPrivateProofObjectType;
const privateFilePrefix=(id:string)=>`correction:${id}:`;
const privateFileObject=(r:Row,revision=r.version)=>`${privateFilePrefix(r.id)}${revision}:${String(r.data.assigneeId)}`;
 type StagedFile={id:string;created_by_user_id:string;sha256:string;detected_mime_type:string;scan_status:string;version:number;retained:boolean;size_bytes:string};
const fileReceipt=(row:StagedFile,revision:number,scanRetryAvailable=false)=>({
  id:row.id,correctionVersion:revision,attachmentVersion:row.version,sha256:row.sha256,
  mimeType:row.detected_mime_type,scanStatus:row.scan_status,sizeBytes:Number(row.size_bytes),
  ...(scanRetryAvailable?{scanRetryAvailable:true as const}:{}),
});
type RecoverableScanJob={id:string;status:string;attempt_count:number;max_attempts:number;last_error_code:string|null};
// Only the exact original failed safety job for this assigned worker and
// retained private attachment is eligible. Do not surface other job metadata.
async function recoverablePrivateScanJob(tx:Tx,s:Scope,moduleId:string,row:StagedFile,lock=false){
  if(row.scan_status!=='pending'&&row.scan_status!=='unavailable')return null;
  const key='scan:'+row.id+':'+row.sha256;
  const {rows}=await tx.execute<RecoverableScanJob>(sql`SELECT id,status,attempt_count,max_attempts,last_error_code FROM shared_jobs
    WHERE tenant_id=${s.tenantId} AND module_id=${moduleId} AND requested_by_user_id=${s.actorId}
      AND handler_key=${ATTACHMENT_SCAN_JOB} AND idempotency_key=${key}
      AND payload_json=jsonb_build_object('attachmentId',${row.id}::text)
      AND ((${row.scan_status}::text='pending' AND status='dead_letter' AND attempt_count>=max_attempts
        AND last_error_code='ATTACHMENT_SCANNER_UNAVAILABLE' AND completed_at IS NULL)
        OR (${row.scan_status}::text='unavailable' AND status='completed' AND attempt_count>=1
        AND last_error_code IS NULL AND completed_at IS NOT NULL))
      AND lease_owner IS NULL AND lease_expires_at IS NULL
      LIMIT 2 ${lock?sql`FOR UPDATE`:sql``}`);
  return rows.length===1?rows[0]:null;
}
async function privateFileContext(tx:Tx,s:Scope,id:string,revision:number) {
  await lockCorrectionTenant(tx,s);
  const [r]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,id))).limit(1);
  if(!r||(!s.manager&&r.data.assigneeId!==s.actorId))throw proofUnavailable();
  await ensureProject(tx,s);
  const failed=await source(tx,s,String(r.data.failureId));
  if(failed.kind!=='inspection_attempt'||failed.data.outcome!=='corrections_required'||r.version!==revision)
    throw proofUnavailable();
  return {r,failed,moduleId:await privateFileModule(tx),objectId:privateFileObject(r)};
}
async function privateFileModule(tx:Tx){
  const {rows}=await tx.execute<{id:string}>(sql`SELECT id FROM modules WHERE slug=${slug} LIMIT 1`);
  if(!rows[0])throw proofUnavailable();
  return rows[0].id;
}
async function exactPrivateFile(tx:Tx,s:Scope,r:Row,moduleId:string,objectId:string,id:string,sha256:string,version?:number){
  const {rows}=await tx.execute<StagedFile>(sql`SELECT id,created_by_user_id,sha256,detected_mime_type,scan_status,version,size_bytes
    FROM shared_attachments WHERE tenant_id=${s.tenantId} AND module_id=${moduleId}
    AND object_type=${privateProofType} AND object_id=${objectId} AND id=${id} AND sha256=${sha256}
    AND deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()
    AND (${version??null}::int IS NULL OR version=${version??null}) LIMIT 1 FOR SHARE`);
  const row=rows[0];
  return row&&row.created_by_user_id===r.data.assigneeId?row:null;
}
const readCleanPrivateFile=(tx:Tx,s:Scope,moduleId:string,objectId:string,row:StagedFile)=>
  readPrivateProofAttachment(tx,{tenantId:s.tenantId,moduleId,objectType:privateProofType,objectId,
    attachmentId:row.id,version:row.version,sha256:row.sha256});
async function assertPinnedPrivateFile(tx:Tx,s:Scope,r:Row,p:PrivateCorrectionSelection,originRevision:number){
  const moduleId=await privateFileModule(tx),objectId=privateFileObject(r,originRevision);
  const row=await exactPrivateFile(tx,s,r,moduleId,objectId,p.id,p.sha256,p.attachmentVersion);
  if(!row||!await readCleanPrivateFile(tx,s,moduleId,objectId,row))
    throw blocked('The selected private proof was not found as the exact current scanned file. Reload before continuing.');
}

/**
 * Read-only operator tooling seam for ONE explicitly named file. No route,
 * scheduler, or mutation uses this result. It never reads file bytes.
 */
export async function reviewConstructionDraftRetention(s:Scope,id:string,revision:number,fileId:string){
  if(!s.manager)return 'preserve' as const;
  return db.transaction(async tx=>{
    try {
      const {r,moduleId,objectId}=await privateFileContext(tx,s,id,revision);
      const {rows}=await tx.execute<{object_id:string;created_by_user_id:string;expired:boolean}>(sql`
        SELECT object_id,created_by_user_id,retention_until<=statement_timestamp() AS expired
        FROM shared_attachments WHERE tenant_id=${s.tenantId} AND module_id=${moduleId}
          AND object_type=${privateProofType} AND object_id=${objectId} AND id=${fileId}
          AND deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until IS NOT NULL
        LIMIT 1`);
      const row=rows[0];
      if(!row)return 'preserve' as const;
      return reviewAbandonedPrivateCorrectionFile({correctionId:r.id,currentVersion:r.version,status:r.status,
        assigneeId:String(r.data.assigneeId),hasSubmittedPin:Object.hasOwn(r.data,'privateFile'),
        objectId:row.object_id,createdBy:row.created_by_user_id,expired:row.expired===true});
    }catch(error){if(error instanceof CorrectionError)return 'preserve' as const;throw error;}
  });
}

// This is staged custody only, not proof submission or manager sign-off.
export async function stageConstructionCorrectionFile(s:Scope,id:string,input:ReturnType<typeof parsePrivateCorrectionFile>,retentionDays:number){
  if(!validPrivateProofRetention(retentionDays))throw proofUnavailable();
  return db.transaction(async tx=>{
    const {r,moduleId,objectId}=await privateFileContext(tx,s,id,input.expectedVersion);
    if(!canStagePrivateCorrectionFile({currentAssigneeId:String(r.data.assigneeId),currentStatus:r.status,
      currentVersion:r.version,actorId:s.actorId,expectedVersion:input.expectedVersion}))throw proofUnavailable();
    try {
      if(detectAttachmentMimeType(input.content,input.declaredMimeType)!==input.declaredMimeType)throw new Error('MIME mismatch');
    } catch { throw new PrivateCorrectionFileInputError(); }
    const where=sql`tenant_id=${s.tenantId} AND module_id=${moduleId} AND object_type=${privateProofType}`;
    const existing=await tx.execute<StagedFile>(sql`SELECT id,created_by_user_id,sha256,detected_mime_type,scan_status,version,size_bytes,
      (deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()) AS retained
      FROM shared_attachments WHERE ${where} AND object_id=${objectId} AND client_mutation_id=${input.requestId}
      LIMIT 1 FOR UPDATE`);
    const prior=existing.rows[0];
    if(prior){
      if(!prior.retained||prior.created_by_user_id!==s.actorId||prior.sha256!==input.confirmedSha256||
        prior.detected_mime_type!==input.declaredMimeType)throw blocked('The private file receipt no longer matches this request.');
      const stored=await postgresAttachmentStorage.get({tenantId:s.tenantId,attachmentId:prior.id},tx);
      if(!stored?.equals(input.content))throw blocked('The saved file cannot be confirmed. Nothing was restored.');
      return {file:fileReceipt(prior,r.version,!!await recoverablePrivateScanJob(tx,s,moduleId,prior)),duplicate:true};
    }
    // A different request key must not stage the same retained file again.
    // The worker can explicitly reopen the existing receipt; do not invent
    // an idempotency mapping or read/revive expired or purged bytes.
    const duplicate=await tx.execute<{id:string}>(sql`SELECT id FROM shared_attachments WHERE ${where}
      AND object_id=${objectId} AND created_by_user_id=${s.actorId} AND sha256=${input.confirmedSha256}
      AND detected_mime_type=${input.declaredMimeType} AND size_bytes=${input.content.length}
      AND deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()
      LIMIT 1 FOR SHARE`);
    if(duplicate.rows.length)throw blocked('That exact file is already staged. Find your saved private files and select it without uploading another copy.');
    const count=await tx.execute<{revisionCount:number;correctionCount:number}>(sql`
      SELECT count(*) FILTER (WHERE object_id=${objectId})::int AS "revisionCount",
        count(*)::int AS "correctionCount"
      FROM shared_attachments WHERE ${where} AND object_id LIKE ${privateFilePrefix(id)+'%'}`);
    if(!count.rows[0]||count.rows[0].revisionCount>=4||count.rows[0].correctionCount>=32)
      throw blocked('This correction reached its private file limit.');
    const {attachment}=await createAttachmentWithOutcome({tenantId:s.tenantId,moduleId,objectId,objectType:privateProofType,
      originalName:input.originalName,declaredMimeType:input.declaredMimeType,content:input.content,
      createdByUserId:s.actorId,idempotencyKey:input.requestId,
      retentionUntil:new Date(Date.now()+retentionDays*86_400_000)},tx);
    return {file:fileReceipt(attachment as unknown as StagedFile,r.version),duplicate:false};
  });
}

// Resume only the current assigned worker's staged metadata after reload.
 // No file bytes, original filename, previous revision, or manager browse.
export async function listConstructionStagedCorrectionFiles(s:Scope,id:string,revision:number){
  return db.transaction(async tx=>{
    const {r,moduleId,objectId}=await privateFileContext(tx,s,id,revision);
    if(!canStagePrivateCorrectionFile({currentAssigneeId:String(r.data.assigneeId),currentStatus:r.status,currentVersion:r.version,
      actorId:s.actorId,expectedVersion:revision}))throw proofUnavailable();
    const {rows}=await tx.execute<StagedFile>(sql`SELECT id,created_by_user_id,sha256,detected_mime_type,scan_status,version,size_bytes
      FROM shared_attachments WHERE tenant_id=${s.tenantId} AND module_id=${moduleId}
        AND object_type=${privateProofType} AND object_id=${objectId} AND created_by_user_id=${s.actorId}
        AND deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()
      ORDER BY created_at DESC,id DESC LIMIT 5 FOR SHARE`);
    if(rows.length>4)throw proofUnavailable();
    return Promise.all(rows.map(async row=>fileReceipt(row,revision,!!await recoverablePrivateScanJob(tx,s,moduleId,row))));
  });
}

async function readCorrectionFile(tx:Tx,s:Scope,r:Row,failed:Source,moduleId:string,revision:number,fileId:string,sha256:string,metadataOnly:boolean){
    const pin=readPrivateCorrectionPin(r.data.privateFile,r.version);
    const isStaged=r.status==='assigned';
    // A selected upload is a worker draft. Reviewers get bytes only after an
    // explicit exact submission; the worker's staged status never serves bytes.
    if(isStaged?(!metadataOnly||r.data.assigneeId!==s.actorId):(!s.manager||
      !['submitted','verified'].includes(r.status)||!pin||pin.id!==fileId||pin.sha256!==sha256||
      r.data.submittedBy!==r.data.assigneeId||typeof r.data.evidenceId!=='string'))throw proofUnavailable();
    if(!isStaged){
      const evidence=await source(tx,s,String(r.data.evidenceId));
      if(evidence.version!==r.data.privateEvidenceVersion)throw proofUnavailable();
      try{assertWorkerProof(failed,evidence,String(r.data.assigneeId));}catch{throw proofUnavailable();}
    }
    const objectId=privateFileObject(r,isStaged?r.version:pin!.stagedRevision);
    const row=await exactPrivateFile(tx,s,r,moduleId,objectId,fileId,sha256,isStaged?undefined:pin!.attachmentVersion);
    if(!row)throw proofUnavailable();
    const file=fileReceipt(row,revision,metadataOnly&&isStaged&&!!await recoverablePrivateScanJob(tx,s,moduleId,row));
    if(metadataOnly)return {file,content:null};
    const saved=await readCleanPrivateFile(tx,s,moduleId,objectId,row);
    if(!saved)throw proofUnavailable();
    return {file,content:saved.content};
}

export async function getConstructionCorrectionFile(s:Scope,id:string,revision:number,fileId:string,sha256:string,metadataOnly:boolean){
  return db.transaction(async tx=>{
    const {r,failed,moduleId}=await privateFileContext(tx,s,id,revision);
    return readCorrectionFile(tx,s,r,failed,moduleId,revision,fileId,sha256,metadataOnly);
  });
}

/** Reuse the exact existing manager byte authority, inside the current locked packet transaction. */
export async function readVerifiedCorrectionFileForCloseout(tx:Tx,s:Scope,id:string,revision:number,evidenceId:string,evidenceVersion:number){
  const {r,failed,moduleId}=await privateFileContext(tx,s,id,revision);
  const pin=readPrivateCorrectionPin(r.data.privateFile,r.version);
  if(!s.manager||r.status!=='verified'||!pin||r.data.evidenceId!==evidenceId||r.data.privateEvidenceVersion!==evidenceVersion)throw proofUnavailable();
  return readCorrectionFile(tx,s,r,failed,moduleId,revision,pin.id,pin.sha256,false);
}

/** Explicit current-worker recovery of the same stored file and original exhausted job.
 * No upload bytes, no duplicate job, no extension of retention or reassignment.
 * A newer attachment version fences stale and lost-response retry commands.
 */
export async function retryConstructionCorrectionFileScan(s:Scope,id:string,revision:number,fileId:string,sha256:string,version:number){
  return db.transaction(async tx=>{
    const {r,moduleId,objectId}=await privateFileContext(tx,s,id,revision);
    if(!canStagePrivateCorrectionFile({currentAssigneeId:String(r.data.assigneeId),currentStatus:r.status,currentVersion:r.version,
      actorId:s.actorId,expectedVersion:revision}))throw proofUnavailable();
    const row=await exactPrivateFile(tx,s,r,moduleId,objectId,fileId,sha256,version);
    if(!row)throw proofUnavailable();
    if(!getAttachmentServiceStatus().scanner.configured)throw blocked('The file safety service is not configured. Wait for it to be restored.');
    const job=await recoverablePrivateScanJob(tx,s,moduleId,row,true);
    if(!job||row.version>=2_147_483_647)throw blocked('This file does not have a recoverable safety check. Refresh its current scan status.');
    const content=await postgresAttachmentStorage.get({tenantId:s.tenantId,attachmentId:row.id},tx);
    if(!content||content.length!==Number(row.size_bytes)||createHash('sha256').update(content).digest('hex')!==row.sha256)
      throw blocked('The stored private file cannot be confirmed. Nothing was restored or queued.');
    const next=await tx.execute<StagedFile>(sql`UPDATE shared_attachments SET scan_status='pending',version=version+1,updated_at=NOW()
      WHERE tenant_id=${s.tenantId} AND module_id=${moduleId} AND id=${row.id} AND object_type=${privateProofType}
        AND object_id=${objectId} AND created_by_user_id=${s.actorId} AND sha256=${row.sha256} AND version=${row.version}
        AND scan_status=${row.scan_status} AND deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()
      RETURNING id,created_by_user_id,sha256,detected_mime_type,scan_status,version,size_bytes`);
    if(next.rows.length!==1)throw proofUnavailable();
    const retried=await tx.execute(sql`UPDATE shared_jobs SET status='pending',attempt_count=0,run_at=NOW(),
      lease_owner=NULL,lease_expires_at=NULL,last_error_code=NULL,completed_at=NULL,updated_at=NOW()
      WHERE tenant_id=${s.tenantId} AND module_id=${moduleId} AND id=${job.id}
        AND handler_key=${ATTACHMENT_SCAN_JOB} AND status=${job.status} AND attempt_count=${job.attempt_count}
        AND last_error_code IS NOT DISTINCT FROM ${job.last_error_code}::text AND lease_owner IS NULL AND lease_expires_at IS NULL
      RETURNING id`);
    if(retried.rows.length!==1)throw blocked('The original safety check changed. Refresh before retrying.');
    await writeAudit({tenantId:s.tenantId,actorUserId:s.actorId,targetType:'shared_attachment',targetId:row.id,
      action:'permit_private_proof_scan_retry_requested',
      before:{scanStatus:row.scan_status,jobStatus:job.status,attemptCount:job.attempt_count,version:row.version},
      after:{scanStatus:'pending',jobStatus:'pending',attemptCount:0,version:next.rows[0].version}},undefined,tx);
    return {file:fileReceipt(next.rows[0],revision)};
  });
}

async function requireCurrentWorkerProof(tx:Tx,s:Scope,r:Row,f:Source,e:Source,worker:string){
      try{assertWorkerProof(f,e,worker);}catch(err){throw blocked((err as Error).message);}
      if(r.data.proofBoundary==='reassignment'){
        const handoff=await tx.execute<{createdAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "createdAt"
          FROM ${items} WHERE ${handoffScope(s)} AND ${items.id}=${String(r.data.lastReassignmentId)}
          AND ${items.status}='recorded' AND ${items.data}->>'correctionId'=${r.id} AND ${items.data}->>'workerId'=${worker}`);
        const boundary=handoff.rows[0]?.createdAt;
        if(e.id===r.data.returnedEvidenceId||!Number.isFinite(boundary)||e.createdAt<=boundary)
          throw blocked('Record a new dated proof reference after the correction was reassigned.');
      }else if(r.data.lastReturnId){
        // Compare both durable insert times inside the same database clock and precision.
        // The API process timestamp is for display only and can be ahead of PostgreSQL.
        const boundary=await tx.execute<{createdAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "createdAt"
          FROM ${items} WHERE ${returnScope(s)} AND ${items.id}=${String(r.data.lastReturnId)}
          AND ${items.data}->>'correctionId'=${r.id} AND ${items.data}->>'workerId'=${worker}`);
        const returnedAt=boundary.rows[0]?.createdAt;
        if(e.id===r.data.returnedEvidenceId||!Number.isFinite(returnedAt)||e.createdAt<=returnedAt)
          throw blocked('Record a new dated proof reference after the manager returned the prior evidence.');
      }
      if(e.createdAt<=f.createdAt)throw blocked('Record repair proof after the failed inspection was recorded.');
}
/** Assigned worker's daily correction references, never another worker's private evidence or files. */
export async function listMyCorrectionWork(tenantId:string,actorId:string){
 const scope={tenantId,actorId,projectId:'',manager:false};
 return db.transaction(async tx=>{
  await lockCorrectionTenant(tx,scope);
  const rows=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
   SELECT c.id,p.id AS "projectId",p.title AS "projectTitle" FROM module_workflow_items c
   JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id AND p.module_slug=c.module_slug
    AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type=${type} AND c.deleted_at IS NULL
    AND c.status IN ('assigned','submitted','verified') AND c.data->>'assigneeId'=${actorId}
   ORDER BY (c.status='assigned') DESC,(c.status='submitted') DESC,c.data->>'due',c.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const x of rows.rows.slice(0,100)){
   const s={...scope,projectId:x.projectId};
   try{
    const [r]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,x.id),sql`${items.data}->>'assigneeId'=${actorId}`)).limit(1);
    if(!r)throw missing();
    const f=await source(tx,s,String(r.data.failureId));
    if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required'||typeof f.data.inspectionId!=='string')throw missing();
    const candidates=r.status==='assigned'?await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.itemType,'industry_v1:inspection_evidence'),
     eq(items.createdByUserId,actorId),sql`${items.data}->>'inspectionId'=${f.data.inspectionId}`)).orderBy(desc(items.createdAt),items.id).limit(51):[];
    const proof=[];
    for(const c of candidates.slice(0,50)){
     try{const e=await source(tx,s,c.id);await requireCurrentWorkerProof(tx,s,r,f,e,actorId);
      proof.push({id:e.id,version:e.version,reference:e.data.reference,observed:e.data.observed,category:e.data.category});
     }catch(e){if(!(e instanceof CorrectionError))throw e;}
    }
    work.push({id:r.id,projectId:s.projectId,projectTitle:x.projectTitle,inspectionId:f.data.inspectionId,status:r.status,version:r.version,
     failureId:f.id,due:r.data.due,instructions:r.data.instructions,findings:f.data.findings,proof,proofTruncated:candidates.length>50,
     submittedEvidenceId:r.data.evidenceId??null,submittedByMe:r.data.submittedBy===actorId});
   }catch(e){if(!(e instanceof CorrectionError))throw e;unverified++;}
  }
  return {work,truncated:rows.rows.length>100,unverified};
 });
}
/** Independent manager's actual submitted correction review work; protected private files stay in the exact native job. */
export async function listManagerCorrectionReviewWork(tenantId:string,actorId:string){
 const scope={tenantId,actorId,projectId:'',manager:true};
 return db.transaction(async tx=>{
  await lockCorrectionTenant(tx,scope);
  const rows=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
   SELECT c.id,p.id AS "projectId",p.title AS "projectTitle" FROM module_workflow_items c
   JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id AND p.module_slug=c.module_slug
    AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type=${type} AND c.deleted_at IS NULL
    AND c.status='submitted' AND c.data->>'assigneeId'<>${actorId}
   ORDER BY c.data->>'due',c.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const x of rows.rows.slice(0,100)){
   const s={...scope,projectId:x.projectId};
   try{
    const [r]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,x.id),eq(items.status,'submitted'))).limit(1);
    if(!r||r.data.assigneeId===actorId||r.data.submittedBy!==r.data.assigneeId)throw missing();
    const f=await source(tx,s,String(r.data.failureId)),e=await source(tx,s,String(r.data.evidenceId)),worker=String(r.data.assigneeId);
    if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required')throw missing();
    await requireCurrentWorkerProof(tx,s,r,f,e,worker);
    const privateProof=r.data.privateFile!=null;
    const candidates=privateProof?[]:await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.itemType,'industry_v1:inspection_attempt'),
     sql`${items.data}->>'inspectionId'=${String(f.data.inspectionId)}`,sql`${items.data}->>'outcome'='passed'`)).orderBy(desc(items.createdAt),items.id).limit(51);
    const passes=[];
    for(const c of candidates.slice(0,50)){
     try{
      const p=await source(tx,s,c.id);
      try{assertReinspection(f,e,p,worker,actorId);}catch{throw missing();}
      if(p.createdAt<=e.createdAt)throw missing();
      passes.push({id:p.id,version:p.version,reference:p.data.reference,occurred:p.data.occurred});
     }catch(e){if(!(e instanceof CorrectionError))throw e;}
    }
    work.push({id:r.id,projectId:s.projectId,projectTitle:x.projectTitle,inspectionId:f.data.inspectionId,version:r.version,failureId:f.id,
     due:r.data.due,findings:f.data.findings,instructions:r.data.instructions,proof:{id:e.id,version:e.version,reference:e.data.reference,observed:e.data.observed},
     privateProof,passes,passesTruncated:candidates.length>50});
   }catch(e){if(!(e instanceof CorrectionError))throw e;unverified++;}
  }
  return {work,truncated:rows.rows.length>100,unverified};
 });
}
/** Shares the permit tenant lock with source recording and closeout attestation. */
export async function commandConstructionCorrection(s:Scope,id:string|undefined,c:Command,options:{privateFilesAvailable?:boolean}={}) {
  if(c.action!=='submit'&&!s.manager)throw new CorrectionError(403,'A manager must perform this correction action.');
  const recipientAccess=(c.action==='assign'||c.action==='reassign')?
    await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug):null;
  const recipientCanWrite=!!recipientAccess?.hasAccess&&['user','manager'].includes(recipientAccess.accessLevel);
  if(c.action==='assign'&&!recipientCanWrite)throw blocked('Choose a tenant team member with write access.');
  return db.transaction(async tx=>{
    await lockCorrectionTenant(tx,s);
    if(c.action==='assign'){
      await ensureProject(tx,s);
      const f=await source(tx,s,c.failureId);
      if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required')throw blocked('Choose a failed inspection attempt.');
      const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId))).limit(1);
      if(!member||member.role==='viewer')throw blocked('Choose a tenant team member with write access.');
      const [prior]=await tx.select().from(items).where(and(correctionScope(s),sql`${items.data}->>'failureId'=${f.id}`)).limit(1);
      if(prior)throw blocked('A correction already exists for that attempt; reload its record.');
      const [created]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
        title:'Inspection correction',status:'assigned',createdByUserId:s.actorId,data:{projectId:s.projectId,
          failureId:f.id,assigneeId:c.assigneeId,instructions:c.instructions,due:String(f.data.correctionDue),assignedBy:s.actorId}}).returning();
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:created.id,action:'permit_inspection_correction_assigned',metadata:{projectId:s.projectId,version:created.version}});
      return display(created);
    }
    if(!id)throw missing();
    const [r]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,id))).limit(1);
    if(!r||(!s.manager&&r.data.assigneeId!==s.actorId))throw missing();
    if(c.action==='reassign'){
      if(!recipientCanWrite)throw blocked('Choose a tenant team member with write access.');
      const inputHash=hash(JSON.stringify(c));
      const [prior]=await tx.select().from(items).where(and(handoffScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
      if(prior){
        if(prior.createdByUserId!==s.actorId||prior.status!=='recorded'||prior.data.inputSha256!==inputHash||prior.data.correctionId!==id||
          prior.data.workerId!==c.assigneeId||typeof prior.data.payload!=='string'||hash(prior.data.payload)!==prior.data.sha256)
          throw blocked('This handoff request already recorded a different correction.');
        if(r.status!=='assigned'||r.version!==c.expectedVersion+1||r.data.assigneeId!==c.assigneeId||r.data.lastReassignmentId!==prior.id)
          throw blocked('This handoff was recorded, but the assignment has since changed. Reload the correction.');
        return display(r);
      }
      if(r.status!=='assigned'||r.version!==c.expectedVersion||r.data.assigneeId!==c.expectedAssigneeId||
        c.assigneeId===c.expectedAssigneeId||r.data.evidenceId!=null)
        throw blocked('Choose a different worker for the current open correction. Return submitted proof first.');
      await ensureProject(tx,s);
      const f=await source(tx,s,String(r.data.failureId));
      if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required')
        throw blocked('The original failed inspection is unavailable.');
      const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
        .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId),
          ne(tenantUsers.role,'viewer'),eq(users.status,'active'),isNull(users.deletedAt))).limit(1);
      if(!member)throw blocked('Choose an active tenant team member with write access.');
      const count=await tx.execute<{total:number}>(sql`SELECT COUNT(*)::int AS total FROM module_workflow_items WHERE ${handoffScope(s)}`);
      if((count.rows[0]?.total??0)>=200)throw blocked('This job reached the correction handoff history limit.');
      const payload=JSON.stringify({projectId:s.projectId,correctionId:r.id,failureId:f.id,previousAssigneeId:c.expectedAssigneeId,
        workerId:c.assigneeId,managerId:s.actorId,oldVersion:r.version,newVersion:r.version+1,reason:c.reason,
        previousHandoffId:r.data.lastReassignmentId??null});
      const [handoff]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:handoffType,
        title:'Inspection correction reassigned',status:'recorded',createdByUserId:s.actorId,
        data:{projectId:s.projectId,correctionId:r.id,workerId:c.assigneeId,requestId:c.requestId,inputSha256:inputHash,payload,sha256:hash(payload)}}).returning();
      const [updated]=await tx.update(items).set({data:{...r.data,assigneeId:c.assigneeId,lastReassignmentId:handoff.id,
        proofBoundary:'reassignment'},version:r.version+1,updatedAt:new Date()})
        .where(and(correctionScope(s),eq(items.id,id),eq(items.version,r.version))).returning();
      if(!updated)throw blocked('The exact correction changed.');
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:handoffType,entityId:handoff.id,
        action:'permit_inspection_correction_reassigned',metadata:{projectId:s.projectId,correctionId:r.id,version:updated.version}});
      return display(updated);
    }
    if(c.action==='return'){
      if(r.data.assigneeId===s.actorId)throw new CorrectionError(403,'A manager other than the assigned worker must return proof.');
      const inputHash=hash(JSON.stringify(c));
      const [prior]=await tx.select().from(items).where(and(returnScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
      if(prior){
        if(prior.createdByUserId!==s.actorId||prior.data.inputSha256!==inputHash||prior.data.correctionId!==id)
          throw blocked('This proof return request already recorded different evidence.');
        return {...display(r),returned: returnView(prior)};
      }
      const count=await tx.execute<{total:number}>(sql`SELECT COUNT(*)::int AS total FROM module_workflow_items WHERE ${returnScope(s)}`);
      if((count.rows[0]?.total??0)>=200)throw blocked('This job reached the correction return history limit.');
      if(r.version!==c.expectedVersion||r.status!=='submitted'||r.data.evidenceId!==c.expectedEvidenceId||r.data.submittedBy!==r.data.assigneeId)
        throw blocked('Review the latest submitted proof and exact correction version.');
      const e=await source(tx,s,c.expectedEvidenceId),f=await source(tx,s,String(r.data.failureId));
      if(e.version!==c.expectedEvidenceVersion)throw blocked('The current proof version changed. Reopen the assignment.');
      try{assertWorkerProof(f,e,String(r.data.assigneeId));}catch(err){throw blocked((err as Error).message);}
      const at=new Date(),returnedAt=at.toISOString();
      const payload=JSON.stringify({projectId:s.projectId,correctionId:r.id,workerId:r.data.assigneeId,managerId:s.actorId,
        oldVersion:r.version,returnedVersion:r.version+1,evidenceId:e.id,evidenceVersion:e.version,submittedAt:r.data.submittedAt,
        evidenceSha256:hash(JSON.stringify(e.data)),reason:c.reason,returnedAt,previousReturnId:r.data.lastReturnId??null});
      const [returned]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:returnType,
        title:'Internal inspection proof returned',status:'recorded',createdByUserId:s.actorId,
        data:{projectId:s.projectId,correctionId:r.id,workerId:r.data.assigneeId,requestId:c.requestId,inputSha256:inputHash,payload,sha256:hash(payload)}}).returning();
      const next:Row['data']={...r.data,lastReturnId:returned.id,returnedAt,returnedEvidenceId:e.id,proofBoundary:'return'};
      delete next.evidenceId;delete next.submittedBy;delete next.submittedAt;delete next.privateFile;delete next.privateEvidenceVersion;
      const [updated]=await tx.update(items).set({status:'assigned',data:next,version:r.version+1,updatedAt:at})
        .where(and(correctionScope(s),eq(items.id,id),eq(items.version,r.version))).returning();
      if(!updated)throw blocked('The exact correction changed.');
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:returnType,entityId:returned.id,
        action:'permit_inspection_proof_returned',metadata:{projectId:s.projectId,correctionId:r.id,version:updated.version}});
      return {...display(updated),returned:returnView(returned)};
    }
    if(r.version!==c.expectedVersion)throw blocked('Someone changed this correction. Reload before retrying.');
    const f=await source(tx,s,String(r.data.failureId));
    const worker=String(r.data.assigneeId);
    const data={...r.data};
    if(c.action==='submit'){
      if(worker!==s.actorId)throw new CorrectionError(403,'Only the assigned team member can submit proof.');
      if(r.status!=='assigned')throw blocked('This correction already has submitted proof.');
      const e=await source(tx,s,c.evidenceId);
      await requireCurrentWorkerProof(tx,s,r,f,e,worker);
      if(c.privateFile){
        if(!options.privateFilesAvailable)throw proofUnavailable();
        await assertPinnedPrivateFile(tx,s,r,c.privateFile,r.version);
        data.privateFile=JSON.stringify({...c.privateFile,stagedRevision:r.version});
        data.privateEvidenceVersion=e.version;
      }else{delete data.privateFile;delete data.privateEvidenceVersion;}
      Object.assign(data,{evidenceId:e.id,submittedBy:s.actorId,submittedAt:new Date().toISOString()});
    }else{
      if(r.status!=='submitted')throw blocked('The assigned worker must submit proof before manager verification.');
      const e=await source(tx,s,String(data.evidenceId)),p=await source(tx,s,c.reinspectionId);
      try{assertReinspection(f,e,p,worker,s.actorId);}catch(err){throw blocked((err as Error).message);}
      if(p.createdAt<=e.createdAt)throw blocked('The recorded reinspection predates the repair evidence.');
      if(data.privateFile!=null){
        const pin=readPrivateCorrectionPin(data.privateFile,r.version);
        if(!options.privateFilesAvailable||!pin||data.submittedBy!==worker||data.privateEvidenceVersion!==e.version)
          throw blocked('The exact private proof submission could not be verified.');
        await assertPinnedPrivateFile(tx,s,r,pin,pin.stagedRevision);
      }
      Object.assign(data,{reinspectionId:p.id,verifiedBy:s.actorId,verifiedAt:new Date().toISOString()});
    }
    const status=c.action==='submit'?'submitted':'verified';
    const [updated]=await tx.update(items).set({status,data,version:r.version+1,updatedAt:new Date()}).where(and(correctionScope(s),eq(items.id,id),eq(items.version,r.version))).returning();
    if(!updated)throw blocked('Someone changed this correction. Reload before retrying.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:id,
      action:'permit_inspection_correction_'+status,metadata:{projectId:s.projectId,version:updated.version}});
    return display(updated);
  });
}

const handoffType='construction_inspection_correction_reassignment_v1';
const handoffScope=(s:Scope)=>and(scoped(s),eq(items.itemType,handoffType),sql`${items.data}->>'projectId'=${s.projectId}`);
const returnType='construction_inspection_proof_return_v1';
const returnScope=(s:Scope)=>and(scoped(s),eq(items.itemType,returnType),sql`${items.data}->>'projectId'=${s.projectId}`);
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
function returnView(r:Row){
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||hash(payload)!==sha256)throw blocked('The saved proof return could not be verified.');
  const f=JSON.parse(payload);
  if(!f||f.projectId!==r.data.projectId||f.correctionId!==r.data.correctionId||f.workerId!==r.data.workerId||f.managerId!==r.createdByUserId)
    throw blocked('The saved proof return could not be verified.');
  return {id:r.id,evidenceId:f.evidenceId as string,evidenceVersion:f.evidenceVersion as number,reason:f.reason as string,returnedAt:f.returnedAt as string};
}

const capturedCorrectionType='construction_correction_reference_submission_v1';
type CapturedCorrection={requestId:string;expectedVersion:number;inspectionId:string;failureId:string;title:string;category:'photo_reference'|'report_reference'|'correction';observed:string;reference:string;observation:string};
export async function captureAndSubmitCorrection(s:Scope,id:string,c:CapturedCorrection){return db.transaction(async tx=>{await lockCorrectionTenant(tx,s);return captureCorrectionLocked(tx,s,id,c);});}
async function captureCorrectionLocked(tx:Tx,s:Scope,id:string,c:CapturedCorrection,groupBinding?:string){
 const [row]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,id))).limit(1);
 if(!row||row.data.assigneeId!==s.actorId)throw missing();
 const commandHash=hash(JSON.stringify(groupBinding?{command:c,groupBinding}:c)),captureScope=and(scoped(s),eq(items.itemType,capturedCorrectionType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'correctionId'=${id}`);
 const [prior]=await tx.select().from(items).where(and(captureScope,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 function receipt(saved:Row){const {payload,sha256}=saved.data;
  if(saved.createdByUserId!==s.actorId||typeof payload!=='string'||hash(payload)!==sha256||saved.data.commandHash!==commandHash)throw blocked('The original reference submission could not be verified.');
  const facts=JSON.parse(payload);if(facts.projectId!==s.projectId||facts.correctionId!==id||facts.requestId!==c.requestId||facts.actorId!==s.actorId||facts.expectedVersion!==c.expectedVersion||facts.inspectionId!==c.inspectionId||facts.failureId!==c.failureId)throw blocked('The original reference submission could not be verified.');return {id:saved.id,...facts};
 }
 if(prior)return {receipt:receipt(prior),replayed:true};
 if(row.status!=='assigned'||row.version!==c.expectedVersion||row.data.failureId!==c.failureId||c.observed>new Date().toISOString().slice(0,10))throw blocked('The exact assigned correction or observed date changed.');
 const f=await source(tx,s,c.failureId);if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required'||f.data.inspectionId!==c.inspectionId)throw blocked('The current failed inspection changed.');
 const [duplicate]=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.itemType,'industry_v1:inspection_evidence'),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'inspectionId'=${c.inspectionId}`,sql`lower(btrim(${items.data}->>'reference'))=lower(btrim(${c.reference}))`)).limit(1);
 if(duplicate)throw blocked('This exact reference is already recorded. Select an eligible saved reference or record a genuinely new one.');
 const [savedEvidence]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:inspection_evidence',status:'recorded',title:c.title,createdByUserId:s.actorId,data:{inspectionId:c.inspectionId,category:c.category,observed:c.observed,reference:c.reference,observation:c.observation}}).returning();
 const e=await source(tx,s,savedEvidence.id);await requireCurrentWorkerProof(tx,s,row,f,e,s.actorId);
 const data:Row['data']={...row.data,evidenceId:e.id,submittedBy:s.actorId,submittedAt:new Date().toISOString()};delete data.privateFile;delete data.privateEvidenceVersion;
 const [updated]=await tx.update(items).set({status:'submitted',data,version:row.version+1,updatedAt:new Date()}).where(and(correctionScope(s),eq(items.id,id),eq(items.version,row.version),eq(items.status,'assigned'))).returning();
 if(!updated)throw blocked('The exact correction changed.');
 await tx.insert(activityFeed).values([{tenantId:s.tenantId,userId:s.actorId,entityType:savedEvidence.itemType,entityId:e.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'recorded'}},{tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:id,action:'permit_inspection_correction_submitted',metadata:{projectId:s.projectId,version:updated.version}}]);
 const facts={...c,projectId:s.projectId,correctionId:id,actorId:s.actorId,evidenceId:e.id,evidenceVersion:e.version,version:updated.version,status:'submitted'};
 const payload=JSON.stringify(facts),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:capturedCorrectionType,status:'recorded',title:'Actual reference captured and submitted',createdByUserId:s.actorId,data:{projectId:s.projectId,correctionId:id,requestId:c.requestId,commandHash,payload,sha256:hash(payload)}}).returning();
 return {receipt:receipt(saved),replayed:false};
}

// Assigned technician records distinct real opaque repair references across jobs in one native operation.
const correctionCaptureGroupType='construction_correction_capture_group_v1';
type CaptureGroup={requestId:string;items:{projectId:string;id:string;capture:CapturedCorrection}[]};
const captureGroupRows=(s:Scope,requestId:string)=>and(scoped(s),eq(items.itemType,correctionCaptureGroupType),sql`${items.data}->>'requestId'=${requestId}`);
async function requireCaptureWorker(tx:Tx,s:Scope){const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');if(!member||member.role==='viewer')throw missing();const a=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!a.hasAccess||a.viaPlatformRole||!['user','manager'].includes(a.accessLevel))throw missing();}
async function captureGroupReceipt(tx:Tx,row:Row,s:Scope,requestId:string,binding?:string){const p=row.data.payload;if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof p!=='string'||hash(p)!==row.data.sha256)throw missing();let r;try{r=JSON.parse(p);}catch{throw missing();}if(r.requestId!==requestId||r.binding!==row.data.binding||!Array.isArray(r.items)||r.items.length<2||r.items.length>12)throw missing();
 for(const item of r.items){const scope={...s,projectId:item.projectId};const [current]=await tx.select({id:items.id}).from(items).where(and(correctionScope(scope),eq(items.id,item.correctionId),sql`${items.data}->>'assigneeId'=${s.actorId}`)).limit(1);if(!current)throw missing();}
 return {...r,id:row.id};}
export async function readCorrectionCaptureGroup(tenantId:string,actorId:string,requestId:string){const s={tenantId,actorId,manager:false,projectId:''};return db.transaction(async tx=>{await lockCorrectionTenant(tx,s);await requireCaptureWorker(tx,s);const rows=await tx.select().from(items).where(captureGroupRows(s,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:await captureGroupReceipt(tx,rows[0],s,requestId)};});}
export async function captureAndSubmitCorrectionGroup(tenantId:string,actorId:string,input:CaptureGroup){const s={tenantId,actorId,manager:false,projectId:''};return db.transaction(async tx=>{
 await lockCorrectionTenant(tx,s);await requireCaptureWorker(tx,s);const binding=hash(JSON.stringify(input)),prior=await tx.select().from(items).where(captureGroupRows(s,input.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw missing();return {receipt:await captureGroupReceipt(tx,prior[0],s,input.requestId,binding),replayed:true};}
 if(input.items.length<2||input.items.length>12||new Set(input.items.map(x=>x.id)).size!==input.items.length||new Set(input.items.map(x=>x.capture.requestId)).size!==input.items.length||new Set(input.items.map(x=>x.capture.inspectionId+':'+x.capture.reference.trim().toLowerCase())).size!==input.items.length)throw blocked('Choose two to twelve distinct actual assigned repairs and current reference identities.');
 const results=[];for(const x of input.items){const scope={...s,projectId:x.projectId},r=await captureCorrectionLocked(tx,scope,x.id,x.capture,binding);if(r.replayed)throw blocked('An existing reference request cannot be reused by another group.');results.push(r.receipt);}
 const receipt={requestId:input.requestId,binding,items:results},payload=JSON.stringify(receipt);
 const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:correctionCaptureGroupType,title:'Actual assigned correction reference group',status:'recorded',createdByUserId:actorId,data:{requestId:input.requestId,binding,payload,sha256:hash(payload)}}).returning();return {receipt:{...receipt,id:row.id},replayed:false};
});}
