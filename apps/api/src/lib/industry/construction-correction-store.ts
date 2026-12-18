import { createHash, randomUUID } from 'node:crypto';
import { desc, and, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers, users } from '../../schema.js';
import { writeAudit } from '../audit.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import { detectAttachmentMimeType, getMaxAttachmentBytes, postgresAttachmentStorage, RESERVED_CORRECTION_ATTACHMENT_TYPE, type AttachmentScanner, type AttachmentScanStatus } from '../shared-attachments.js';
import { assertReinspection,assertWorkerProof,type CorrectionEvidence } from './construction-correction-rules.js';

const slug='permit-warranty';
const type='construction_inspection_correction_v1'; // Deliberately not exposed by the generic API.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Command={action:'reassign';requestId:string;expectedVersion:number;expectedAssigneeId:string;assigneeId:string;reason:string}|{action:'return';requestId:string;expectedVersion:number;expectedEvidenceId:string;expectedEvidenceVersion:number;reason:string}|{action:'assign';failureId:string;assigneeId:string;instructions:string}|{action:'submit';expectedVersion:number;evidenceId:string}|{action:'verify';expectedVersion:number;reinspectionId:string};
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

const privateCorrectionMaximumDays = 7;

type WorkerAttachmentScope = Omit<Scope, 'manager'> & { correctionId: string; revision: number };

/**
 * Internal worker-only preview boundary. Nothing calls it from an HTTP handler.
 * The caller must derive identity and tenant from the authenticated session.
 * Only the open assignment's exact revision can see its one clean, bound file.
 */
export async function readWorkerCorrectionAttachment(s: WorkerAttachmentScope) {
  if (!Number.isSafeInteger(s.revision) || s.revision < 1 || s.revision > 2147483647) return null;
  const access = await resolveTenantModuleAccess(s.actorId, s.tenantId, slug, { requireTenantGrants: true });
  if (!access.hasAccess || !access.moduleId || !['user', 'manager'].includes(access.accessLevel)) return null;

  const result = await db.execute<{ content: Buffer; sha256: string }>(sql`
    WITH candidate_link AS (
      SELECT link.data FROM module_workflow_items link
      WHERE link.tenant_id=${s.tenantId} AND link.module_slug=${slug}
        AND link.item_type='construction_correction_custody_link_v1' AND link.status='recorded' AND link.deleted_at IS NULL
        AND link.data->>'correctionId'=${s.correctionId} AND link.data->'correctionRevision'=to_jsonb(${s.revision}::int)
      LIMIT 2
    )
    SELECT blob.content, attachment.sha256
    FROM candidate_link link
    JOIN module_workflow_items correction ON correction.id=${s.correctionId}
      AND correction.tenant_id=${s.tenantId} AND correction.module_slug=${slug} AND correction.item_type=${type}
      AND correction.deleted_at IS NULL AND correction.status='assigned' AND correction.version=${s.revision}
      AND correction.data->>'projectId'=${s.projectId} AND correction.data->>'assigneeId'=${s.actorId}
    JOIN module_workflow_items project ON project.id=${s.projectId} AND project.tenant_id=correction.tenant_id
      AND project.module_slug=${slug} AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
    JOIN tenant_users membership ON membership.tenant_id=correction.tenant_id AND membership.user_id=${s.actorId}
      AND membership.role IN ('owner','admin','member')
    JOIN users actor ON actor.id=membership.user_id AND actor.status='active' AND actor.deleted_at IS NULL
    JOIN shared_attachments attachment ON attachment.id=link.data->>'attachmentId' AND attachment.tenant_id=correction.tenant_id
      AND attachment.module_id=${access.moduleId} AND attachment.object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE}
      AND attachment.object_id=correction.id AND attachment.created_by_user_id=actor.id
      AND to_jsonb(attachment.version)=link.data->'attachmentVersion' AND attachment.sha256=link.data->>'sha256'
    JOIN shared_attachment_blobs blob ON blob.tenant_id=attachment.tenant_id AND blob.attachment_id=attachment.id
    WHERE (SELECT COUNT(*) FROM candidate_link)=1 AND link.data->>'projectId'=project.id AND link.data->>'workerId'=actor.id
      AND attachment.scan_status='clean' AND attachment.blob_purged_at IS NULL AND attachment.deleted_at IS NULL
      AND attachment.retention_until>statement_timestamp()
      AND attachment.created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day')>statement_timestamp()
      AND attachment.size_bytes BETWEEN 1 AND ${getMaxAttachmentBytes()}
      AND blob.content_length=attachment.size_bytes AND octet_length(blob.content)=attachment.size_bytes
    LIMIT 2
  `);
  if (result.rows.length !== 1) return null;
  const { content, sha256 } = result.rows[0];
  if (!Buffer.isBuffer(content) || createHash('sha256').update(content).digest('hex') !== sha256) return null;
  return { content, sha256 };
}

/** Stage one private image for the exact open assignment. No HTTP or scanner caller. */
export async function stageWorkerCorrectionAttachment(
  s: WorkerAttachmentScope,
  input: { content: Buffer; fileName: string },
): Promise<{ duplicate: boolean } | null> {
  if (!Number.isSafeInteger(s.revision) || s.revision < 1 || s.revision > 2147483647) return null;
  if (!Buffer.isBuffer(input.content) || input.content.length < 1 ||
    input.content.length > getMaxAttachmentBytes() || input.fileName!==input.fileName.trim() || !/^[a-z0-9][a-z0-9._ -]{0,78}\.(?:png|jpe?g)$/i.test(input.fileName)) return null;
  const content = Buffer.from(input.content), fileName = input.fileName;
  const expectedMime = /\.png$/i.test(fileName) ? 'image/png' : 'image/jpeg';
  try {
    if (detectAttachmentMimeType(content) !== expectedMime) return null;
  } catch {
    return null;
  }
  const access = await resolveTenantModuleAccess(s.actorId, s.tenantId, slug, { requireTenantGrants: true });
  const moduleId = access.moduleId;
  if (!access.hasAccess || !moduleId || !['user','manager'].includes(access.accessLevel)) return null;
  const sha256 = createHash('sha256').update(content).digest('hex');
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
    const allowed = await tx.execute(sql`
      SELECT 1 FROM module_workflow_items correction
      JOIN module_workflow_items project ON project.id=${s.projectId} AND project.tenant_id=correction.tenant_id
        AND project.module_slug=${slug} AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
      JOIN tenant_users membership ON membership.tenant_id=correction.tenant_id AND membership.user_id=${s.actorId}
        AND membership.role IN ('owner','admin','member')
      JOIN users actor ON actor.id=membership.user_id AND actor.status='active' AND actor.deleted_at IS NULL
      WHERE correction.tenant_id=${s.tenantId} AND correction.id=${s.correctionId} AND correction.module_slug=${slug}
        AND correction.item_type=${type} AND correction.status='assigned' AND correction.deleted_at IS NULL
        AND correction.version=${s.revision} AND correction.data->>'projectId'=project.id AND correction.data->>'assigneeId'=actor.id
      LIMIT 1
    `);
    if (allowed.rows.length !== 1) return null;
    const prior = await tx.execute<{ id: string | null }>(sql`
      SELECT a.id FROM module_workflow_items link
      LEFT JOIN shared_attachments a ON a.id=link.data->>'attachmentId' AND a.tenant_id=link.tenant_id
        AND a.module_id=${moduleId} AND a.object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE} AND a.object_id=${s.correctionId}
        AND a.created_by_user_id=${s.actorId} AND a.sha256=${sha256} AND a.original_name=${fileName}
        AND a.detected_mime_type=${expectedMime} AND a.size_bytes=${content.length}
        AND a.deleted_at IS NULL AND a.blob_purged_at IS NULL AND a.scan_status IN ('pending','clean')
        AND a.retention_until>statement_timestamp()
        AND a.created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day')>statement_timestamp()
        AND link.status='recorded' AND link.deleted_at IS NULL
        AND to_jsonb(a.version)=link.data->'attachmentVersion'
        AND link.data->>'projectId'=${s.projectId} AND link.data->>'workerId'=${s.actorId} AND link.data->>'sha256'=${sha256}
      WHERE link.tenant_id=${s.tenantId} AND link.module_slug=${slug} AND link.item_type='construction_correction_custody_link_v1'
        AND link.data->>'correctionId'=${s.correctionId} AND link.data->'correctionRevision'=to_jsonb(${s.revision}::int)
      LIMIT 2
    `);
    if (prior.rows.length > 0) {
      const id = prior.rows.length === 1 ? prior.rows[0].id : null;
      if (!id) return null;
      const bytes = await postgresAttachmentStorage.get({ tenantId: s.tenantId, attachmentId: id },tx);
      return bytes?.equals(content) ? { duplicate: true } : null;
    }
    const stored = await tx.execute<{ id: string }>(sql`
      INSERT INTO shared_attachments (tenant_id,module_id,object_type,object_id,original_name,storage_key,
        size_bytes,detected_mime_type,sha256,scan_status,retention_until,created_by_user_id)
      VALUES (${s.tenantId},${moduleId},${RESERVED_CORRECTION_ATTACHMENT_TYPE},${s.correctionId},${fileName},${randomUUID()},
        ${content.length},${expectedMime},${sha256},'pending',statement_timestamp()+INTERVAL '3 days',${s.actorId})
      RETURNING id
    `);
    const attachmentId = stored.rows[0].id;
    await postgresAttachmentStorage.put({ tenantId:s.tenantId,attachmentId,content },tx);
    await tx.insert(items).values({ tenantId:s.tenantId,moduleSlug:slug,createdByUserId:s.actorId,
      itemType:'construction_correction_custody_link_v1',title:'Private correction file',status:'recorded',
      data:{ projectId:s.projectId,correctionId:s.correctionId,correctionRevision:s.revision,
        workerId:s.actorId,attachmentId,attachmentVersion:1,sha256 } });
    return { duplicate: false };
  });
}

type ScanSnapshot = {
  linkId: string; linkVersion: number; attachmentId: string; attachmentVersion: number;
  sha256: string; mime: string; status: string; content: Buffer;
};

async function workerAttachmentSnapshot(
  s: WorkerAttachmentScope,
  moduleId: string,
  purpose: 'scan'|'progress'|'delivery',
  executor: Pick<typeof db, 'execute'> = db,
  lock = false,
): Promise<ScanSnapshot | null> {
  const q = await executor.execute<ScanSnapshot>(sql`
    WITH matches AS (
      SELECT id FROM module_workflow_items
      WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type='construction_correction_custody_link_v1'
        AND status='recorded' AND deleted_at IS NULL AND data->>'correctionId'=${s.correctionId}
        AND data->'correctionRevision'=to_jsonb(${s.revision}::int)
      LIMIT 2
    )
    SELECT link.id AS "linkId",link.version AS "linkVersion",a.id AS "attachmentId",a.version AS "attachmentVersion",
      a.sha256,a.detected_mime_type AS mime,a.scan_status AS status,b.content
    FROM module_workflow_items link
    JOIN module_workflow_items correction ON correction.id=${s.correctionId}
      AND correction.tenant_id=link.tenant_id AND correction.module_slug=${slug}
      AND correction.item_type=${type} AND correction.deleted_at IS NULL AND correction.status='assigned'
      AND correction.version=${s.revision} AND correction.data->>'assigneeId'=${s.actorId}
    JOIN module_workflow_items project ON project.id=${s.projectId} AND project.tenant_id=link.tenant_id
      AND project.module_slug=${slug} AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
      AND correction.data->>'projectId'=project.id
    JOIN tenant_users member ON member.tenant_id=link.tenant_id AND member.user_id=${s.actorId}
      AND member.role IN ('owner','admin','member')
    JOIN users actor ON actor.id=member.user_id AND actor.status='active' AND actor.deleted_at IS NULL
    JOIN shared_attachments a ON a.id=link.data->>'attachmentId' AND a.tenant_id=link.tenant_id
      AND a.module_id=${moduleId} AND a.object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE}
      AND a.object_id=correction.id AND a.created_by_user_id=actor.id
      AND to_jsonb(a.version)=link.data->'attachmentVersion' AND a.sha256=link.data->>'sha256'
    JOIN shared_attachment_blobs b ON b.tenant_id=a.tenant_id AND b.attachment_id=a.id
    WHERE link.id IN (SELECT id FROM matches) AND (SELECT COUNT(*) FROM matches)=1
      AND link.data->>'projectId'=project.id AND link.data->>'workerId'=actor.id
      AND a.scan_status IN ('pending','unavailable','error','clean','infected')
      ${purpose==='scan'?sql`AND a.scan_status IN ('pending','unavailable','error')`:
        purpose==='delivery'?sql`AND a.scan_status='clean'`:sql``}
      AND a.deleted_at IS NULL AND a.blob_purged_at IS NULL
      AND a.retention_until>statement_timestamp()
      AND a.created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day')>statement_timestamp()
      AND a.detected_mime_type IN ('image/jpeg','image/png') AND a.size_bytes BETWEEN 1 AND ${getMaxAttachmentBytes()}
      AND b.content_length=a.size_bytes AND octet_length(b.content)=a.size_bytes
    LIMIT 2
    ${purpose==='delivery' ? sql`FOR SHARE OF link, correction, project, member, actor, a, b` :
      lock ? sql`FOR UPDATE OF link, correction, a, b` : sql``}
  `);
  if (q.rows.length !== 1 || !Buffer.isBuffer(q.rows[0].content)) return null;
  const row = q.rows[0];
  return createHash('sha256').update(row.content).digest('hex') === row.sha256 ? row : null;
}

type WorkerAttachmentProgress={state:'awaiting_check'|'check_unavailable'|'checked'|'blocked'};

/** Internal status only. Do not pass client-provided identity, or convert it into a receipt or grant. */
export async function readWorkerCorrectionAttachmentProgress(s:WorkerAttachmentScope):Promise<WorkerAttachmentProgress|null>{
  if (!Number.isSafeInteger(s.revision) || s.revision < 1 || s.revision > 2147483647) return null;
  const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
  if(!access.hasAccess||!access.moduleId||!['user','manager'].includes(access.accessLevel))return null;
  // Reuse the same assigned-worker byte binding as scanning; the returned value carries no bytes or identifiers.
  const snapshot=await workerAttachmentSnapshot(s,access.moduleId,'progress');
  switch(snapshot?.status){
    case 'pending':return {state:'awaiting_check'};
    case 'unavailable':
    case 'error':return {state:'check_unavailable'};
    case 'clean':return {state:'checked'};
    case 'infected':return {state:'blocked'};
    default:return null;
  }
}

/**
 * Prepare one delivery for the authenticated assigned worker. No HTTP caller is
 * registered. The audit means prepared after authorization, not received by a
 * client. Content is not returned if the audit insert or commit fails.
 */
export async function deliverWorkerCorrectionAttachment(s:WorkerAttachmentScope):Promise<{
  content:Buffer;mime:'image/jpeg'|'image/png';
}|null>{
  if(!Number.isSafeInteger(s.revision)||s.revision<1||s.revision>2147483647)return null;
  const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
  const moduleId=access.moduleId;
  if(!access.hasAccess||!moduleId||!['user','manager'].includes(access.accessLevel))return null;
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
    const candidate=await workerAttachmentSnapshot(s,moduleId,'delivery',tx);
    if(!candidate||(candidate.mime!=='image/jpeg'&&candidate.mime!=='image/png'))return null;
    try{
      if(detectAttachmentMimeType(candidate.content)!==candidate.mime)return null;
    }catch{return null;}
    await writeAudit({actorUserId:s.actorId,tenantId:s.tenantId,targetType:'permit_inspection_correction',
      targetId:s.correctionId,action:'permit_correction_private_file_delivery_prepared',
      extra:{correctionRevision:s.revision,attachmentVersion:candidate.attachmentVersion}},undefined,tx);
    return {content:candidate.content,mime:candidate.mime};
  });
}

/** For a trusted internal worker only; no queue or provider is wired by this function. */
export async function scanWorkerCorrectionAttachment(
  s: WorkerAttachmentScope,
  scanner: AttachmentScanner,
): Promise<Exclude<AttachmentScanStatus,'pending'> | null> {
  if (!Number.isSafeInteger(s.revision) || s.revision < 1 || s.revision > 2147483647) return null;
  const resolve = () => resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
  const access = await resolve(), moduleId = access.moduleId;
  if (!moduleId || !access.hasAccess || !['user','manager'].includes(access.accessLevel)) return null;
  const snapshot = await workerAttachmentSnapshot(s,moduleId,'scan');
  if (!snapshot) return null;
  let result: Exclude<AttachmentScanStatus,'pending'> = 'unavailable';
  if (scanner.configured) {
    const copy = Buffer.from(snapshot.content);
    try {
      const verdict = await scanner.scan({ content:copy,detectedMimeType:snapshot.mime,sha256:snapshot.sha256 });
      result = copy.equals(snapshot.content) && ['clean','infected','unavailable'].includes(verdict) ? verdict : 'error';
    } catch { result = 'error'; }
  }
  const currentAccess = await resolve();
  if (currentAccess.moduleId!==moduleId || !currentAccess.hasAccess || !['user','manager'].includes(currentAccess.accessLevel)) return null;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
    const current = await workerAttachmentSnapshot(s,moduleId,'scan',tx,true);
    if (!current || current.linkId!==snapshot.linkId || current.linkVersion!==snapshot.linkVersion ||
      current.attachmentId!==snapshot.attachmentId || current.attachmentVersion!==snapshot.attachmentVersion ||
      current.sha256!==snapshot.sha256 || current.mime!==snapshot.mime || current.status!==snapshot.status ||
      !current.content.equals(snapshot.content)) return null;
    const updated = await tx.execute(sql`
      UPDATE shared_attachments SET scan_status=${result},version=version+1,updated_at=statement_timestamp()
      WHERE tenant_id=${s.tenantId} AND id=${snapshot.attachmentId} AND object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE}
        AND version=${snapshot.attachmentVersion} AND scan_status=${snapshot.status}
        AND retention_until>statement_timestamp() AND deleted_at IS NULL AND blob_purged_at IS NULL
        AND created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day')>statement_timestamp()
      RETURNING id
    `);
    if (updated.rows.length!==1) return null;
    const linked = await tx.execute(sql`
      UPDATE module_workflow_items SET data=jsonb_set(data,'{attachmentVersion}',to_jsonb(${snapshot.attachmentVersion+1}::int)),
        version=version+1,updated_at=statement_timestamp()
      WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND id=${snapshot.linkId} AND version=${snapshot.linkVersion}
      RETURNING id
    `);
    if (linked.rows.length!==1) throw new Error('Private correction scan binding changed');
    return result;
  });
}

/** Internal custody maintenance primitive. No scheduler or live caller enables it. */
export async function purgeExpiredWorkerCorrectionAttachments(tenantId: string, limit = 25): Promise<number> {
  if (!tenantId || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return 0;
  return db.transaction(async tx => {
    const result = await tx.execute<{ id: string }>(sql`
      SELECT attachment.id FROM shared_attachments attachment
      JOIN modules module ON module.id=attachment.module_id AND module.slug=${slug}
      WHERE attachment.tenant_id=${tenantId} AND attachment.object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE}
        AND attachment.blob_purged_at IS NULL
        AND LEAST(attachment.retention_until, attachment.created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day'))<=statement_timestamp()
      ORDER BY LEAST(attachment.retention_until, attachment.created_at + (${privateCorrectionMaximumDays}::int * INTERVAL '1 day')), attachment.id
      LIMIT ${limit}
      FOR UPDATE OF attachment SKIP LOCKED
    `);
    for (const { id } of result.rows) {
      await postgresAttachmentStorage.purge({ tenantId, attachmentId: id }, tx);
      await tx.execute(sql`
        UPDATE shared_attachments SET blob_purged_at=statement_timestamp(),
          deleted_at=COALESCE(deleted_at,statement_timestamp()), updated_at=statement_timestamp(), version=version+1
        WHERE id=${id} AND tenant_id=${tenantId} AND object_type=${RESERVED_CORRECTION_ATTACHMENT_TYPE}
          AND blob_purged_at IS NULL
      `);
    }
    return result.rows.length;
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

/** Shares the permit tenant lock with source recording and closeout attestation. */
export async function commandConstructionCorrection(s:Scope,id:string|undefined,c:Command) {
  if(c.action!=='submit'&&!s.manager)throw new CorrectionError(403,'A manager must perform this correction action.');
  const recipientAccess=(c.action==='assign'||c.action==='reassign')?
    await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug):null;
  const recipientCanWrite=!!recipientAccess?.hasAccess&&['user','manager'].includes(recipientAccess.accessLevel);
  if(c.action==='assign'&&!recipientCanWrite)throw blocked('Choose a tenant team member with write access.');
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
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
      delete next.evidenceId;delete next.submittedBy;delete next.submittedAt;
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
      try{assertWorkerProof(f,e,worker);}catch(err){throw blocked((err as Error).message);}
      if(data.proofBoundary==='reassignment'){
        const handoff=await tx.execute<{createdAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "createdAt"
          FROM ${items} WHERE ${handoffScope(s)} AND ${items.id}=${String(data.lastReassignmentId)}
          AND ${items.status}='recorded' AND ${items.data}->>'correctionId'=${r.id} AND ${items.data}->>'workerId'=${worker}`);
        const boundary=handoff.rows[0]?.createdAt;
        if(e.id===data.returnedEvidenceId||!Number.isFinite(boundary)||e.createdAt<=boundary)
          throw blocked('Record a new dated proof reference after the correction was reassigned.');
      }else if(data.lastReturnId){
        // Compare both durable insert times inside the same database clock and precision.
        // The API process timestamp is for display only and can be ahead of PostgreSQL.
        const boundary=await tx.execute<{createdAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "createdAt"
          FROM ${items} WHERE ${returnScope(s)} AND ${items.id}=${String(data.lastReturnId)}
          AND ${items.data}->>'correctionId'=${r.id} AND ${items.data}->>'workerId'=${worker}`);
        const returnedAt=boundary.rows[0]?.createdAt;
        if(e.id===data.returnedEvidenceId||!Number.isFinite(returnedAt)||e.createdAt<=returnedAt)
          throw blocked('Record a new dated proof reference after the manager returned the prior evidence.');
      }
      if(e.createdAt<=f.createdAt)throw blocked('Record repair proof after the failed inspection was recorded.');
      Object.assign(data,{evidenceId:e.id,submittedBy:s.actorId,submittedAt:new Date().toISOString()});
    }else{
      if(r.status!=='submitted')throw blocked('The assigned worker must submit proof before manager verification.');
      const e=await source(tx,s,String(data.evidenceId)),p=await source(tx,s,c.reinspectionId);
      try{assertReinspection(f,e,p,worker,s.actorId);}catch(err){throw blocked((err as Error).message);}
      if(p.createdAt<=e.createdAt)throw blocked('The recorded reinspection predates the repair evidence.');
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
