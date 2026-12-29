import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import {
  requireTenantAdmin,
  requireTenantModuleAccess,
  requireTenantModuleWriteAccess,
} from '../lib/tenant-auth.js';
import {
  NINJAMATION_EXTENSIONS,
  NinjamationValidationError,
  analyzeScript,
  parseGeneratedScript,
  parseGeneration,
  parseLifecycle,
  parseScriptCreate,
  parseScriptPatch,
  safeFileName,
  sha256,
  type NinjamationLanguage,
} from '../lib/ninjamation.js';
import { AiProviderDisabledError, getAiProvider } from '../lib/ai-provider.js';
import {
  appendActivityEvent,
  beginIdempotentOperation,
  completeIdempotentOperation,
  failIdempotentOperation,
  recordUsageEvent,
} from '../lib/shared-usage-activity.js';

const readGuards = [requireTenantModuleAccess('ninjamation')];
const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
const adminGuards = [...writeGuards, requireTenantAdmin];
const GENERATION_LIMIT_PER_USER_MONTH = 50;

type Row = Record<string, any>;
type Executor = Pick<typeof db, 'execute'>;

function context(request: FastifyRequest) {
  return {
    tenantId: String((request as any).tenantContext.tenantId),
    userId: String((request as any).user.id),
  };
}

function validation(reply: FastifyReply, error: unknown): boolean {
  if (!(error instanceof NinjamationValidationError)) return false;
  reply.code(error.statusCode).send({
    error: error.message,
    code: error.code,
    ...(error.field ? { field: error.field } : {}),
  });
  return true;
}

function notFound(reply: FastifyReply) {
  return reply.code(404).send({
    error: 'Script not found',
    code: 'NINJAMATION_SCRIPT_NOT_FOUND',
  });
}

function conflict(reply: FastifyReply) {
  return reply.code(409).send({
    error: 'Script changed; reload before saving',
    code: 'NINJAMATION_VERSION_CONFLICT',
  });
}

function camel(row: Row, includeContent = true): Row {
  const result: Row = {};
  for (const [key, value] of Object.entries(row)) {
    result[key.replace(/_([a-z])/g, (_, char) => char.toUpperCase())] = value;
  }
  delete result.tenantId;
  delete result.createdByUserId;
  delete result.approvedByUserId;
  delete result.reviewerUserId;
  delete result.downloadedByUserId;
  delete result.userId;
  delete result.deletedAt;
  delete result.promptSha256;
  if (!includeContent) delete result.content;
  return result;
}

async function moduleId(): Promise<string | null> {
  const result = await db.execute(sql`SELECT id FROM modules WHERE slug='ninjamation' LIMIT 1`);
  return result.rows[0] ? String(result.rows[0].id) : null;
}

async function activity(
  request: FastifyRequest,
  eventType: string,
  objectId: string,
  summary: string,
  metadata: Row = {},
  executor: Executor = db,
) {
  const modId = await moduleId();
  if (!modId) return;
  const { tenantId, userId } = context(request);
  await appendActivityEvent({
    tenantId,
    moduleId: modId,
    actorUserId: userId,
    objectType: 'ninjamation_script',
    objectId,
    eventType,
    summary,
    metadata,
    correlationId: request.id,
  }, executor as any);
}

async function script(
  tenantId: string,
  id: string,
  executor: Executor = db,
): Promise<Row | null> {
  const result = await executor.execute(sql`
    SELECT s.*,v.id AS script_version_id,v.content,v.content_sha256,v.static_analysis,v.provenance_json,v.safety_status,
      v.created_at AS version_created_at
    FROM ninjamation_scripts s
    JOIN ninjamation_script_versions v
      ON v.tenant_id=s.tenant_id AND v.script_id=s.id
      AND v.version_number=s.current_version_number
    WHERE s.tenant_id=${tenantId} AND s.id=${id} AND s.deleted_at IS NULL
    LIMIT 1
  `);
  return (result.rows[0] as Row | undefined) ?? null;
}

function isUniqueViolation(error: unknown): boolean {
  return String((error as any)?.code ?? '') === '23505';
}

export async function registerNinjamationRoutes(app: FastifyInstance) {
  app.get('/v1/modules/ninjamation/workspace', { preHandler: readGuards }, async (request) => {
    const { tenantId } = context(request);
    const [scripts, reviews, downloads, generations] = await Promise.all([
      db.execute(sql`
        SELECT s.id,s.name,s.description,s.language,s.category,s.source,s.risk_tier,s.status,
          s.current_version_number,s.version,s.approved_at,s.retired_at,s.created_at,s.updated_at,
          v.content_sha256,v.static_analysis,
          COALESCE(d.download_count,0)::integer AS download_count
        FROM ninjamation_scripts s
        JOIN ninjamation_script_versions v
          ON v.tenant_id=s.tenant_id AND v.script_id=s.id
          AND v.version_number=s.current_version_number
        LEFT JOIN (
          SELECT tenant_id,script_id,COUNT(*)::integer AS download_count
          FROM ninjamation_downloads WHERE tenant_id=${tenantId}
          GROUP BY tenant_id,script_id
        ) d ON d.tenant_id=s.tenant_id AND d.script_id=s.id
        WHERE s.tenant_id=${tenantId} AND s.deleted_at IS NULL
        ORDER BY s.updated_at DESC LIMIT 200
      `),
      db.execute(sql`
        SELECT r.id,r.script_id,r.script_version_id,r.decision,r.note,r.created_at,
          COALESCE(u.name,u.email,'Former user') AS reviewer_name
        FROM ninjamation_reviews r
        LEFT JOIN users u ON u.id=r.reviewer_user_id
        WHERE r.tenant_id=${tenantId}
        ORDER BY r.created_at DESC LIMIT 100
      `),
      db.execute(sql`
        SELECT d.id,d.script_id,d.script_version_id,d.file_name,d.content_sha256,d.created_at,
          COALESCE(u.name,u.email,'Former user') AS downloaded_by
        FROM ninjamation_downloads d
        LEFT JOIN users u ON u.id=d.downloaded_by_user_id
        WHERE d.tenant_id=${tenantId}
        ORDER BY d.created_at DESC LIMIT 100
      `),
      db.execute(sql`
        SELECT id,script_id,language,provider,model,provider_version,token_count,duration_ms,created_at
        FROM ninjamation_generations
        WHERE tenant_id=${tenantId}
        ORDER BY created_at DESC LIMIT 100
      `),
    ]);
    return {
      scripts: scripts.rows.map((row) => camel(row as Row, false)),
      reviews: reviews.rows.map((row) => camel(row as Row, false)),
      downloads: downloads.rows.map((row) => camel(row as Row, false)),
      generations: generations.rows.map((row) => camel(row as Row, false)),
      executionSupported: false,
      approvalRequiredForDownload: true,
    };
  });

  app.get('/v1/modules/ninjamation/scripts/:id', { preHandler: readGuards }, async (request, reply) => {
    reply.header('Cache-Control','private, no-store');
    const { tenantId } = context(request);
    const id = String((request.params as any).id);
    const current = await script(tenantId, id);
    if (!current) return notFound(reply);
    const [versions, reviews] = await Promise.all([
      db.execute(sql`
        SELECT id,version_number,content_sha256,static_analysis,created_at
        FROM ninjamation_script_versions
        WHERE tenant_id=${tenantId} AND script_id=${id}
        ORDER BY version_number DESC LIMIT 100
      `),
      db.execute(sql`
        SELECT r.id,r.script_version_id,r.decision,r.note,r.created_at,
          COALESCE(u.name,u.email,'Former user') AS reviewer_name
        FROM ninjamation_reviews r
        LEFT JOIN users u ON u.id=r.reviewer_user_id
        WHERE r.tenant_id=${tenantId} AND r.script_id=${id}
        ORDER BY r.created_at DESC LIMIT 100
      `),
    ]);
    return {
      script: camel(current),
      versions: versions.rows.map((row) => camel(row as Row, false)),
      reviews: reviews.rows.map((row) => camel(row as Row, false)),
      executionSupported: false,
    };
  });

  app.post('/v1/modules/ninjamation/scripts', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseScriptCreate(request.body);
      const { tenantId, userId } = context(request);
      const analysis = analyzeScript(input.content);
      const created = await db.transaction(async (tx) => {
        const inserted = await tx.execute(sql`
          INSERT INTO ninjamation_scripts (
            tenant_id,created_by_user_id,owner_user_id,name,source_display_name,description,
            language,category,risk_tier,file_name,tags
          ) VALUES (
            ${tenantId},${userId},${userId},${input.name},${input.name},${input.description},
            ${input.language},${input.category},${input.riskTier},
            ${safeFileName(input.name, input.language)},${JSON.stringify([input.language, 'manual'])}::jsonb
          ) RETURNING *
        `);
        const row = inserted.rows[0] as Row;
        const version = await tx.execute(sql`
          INSERT INTO ninjamation_script_versions (
            tenant_id,script_id,version_number,content,content_sha256,static_analysis,created_by_user_id
          ) VALUES (
            ${tenantId},${String(row.id)},1,${input.content},${analysis.contentSha256},
            ${JSON.stringify(analysis)}::jsonb,${userId}
          ) RETURNING *
        `);
        await activity(request, 'script.created', String(row.id), 'Script Ops draft created.', {
          language: input.language,
          criticalCount: analysis.criticalCount,
          warningCount: analysis.warningCount,
        }, tx as any);
        return { ...row, ...(version.rows[0] as Row), id: row.id, script_version_id: version.rows[0].id };
      });
      return reply.code(201).send({ script: camel(created), reviewRequired: true });
    } catch (error) {
      if (validation(reply, error)) return;
      if (isUniqueViolation(error)) {
        return reply.code(409).send({
          error: 'A non-archived script with this name already exists',
          code: 'NINJAMATION_SCRIPT_NAME_CONFLICT',
        });
      }
      throw error;
    }
  });

  // Create a distinct inert draft from an exact current approved source. The
  // existing review chain and sync identity are never inherited or rewritten.
  app.post('/v1/modules/ninjamation/scripts/:id/adapt', {preHandler:writeGuards,bodyLimit:4096}, async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenantId,userId}=context(request),sourceId=String((request.params as any).id);
    if((request as any).tenantContext.viaPlatformRole)return reply.code(403).send({error:'Current organization write access required.'});
    const input=request.body as Record<string,unknown>,uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='confirmed,expectedSha256,expectedSourceVersion,expectedVersion,name,reason,requestId'||input.confirmed!==true||!uuid(sourceId)||!uuid(input.requestId)||
      typeof input.expectedVersion!=='number'||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<1||typeof input.expectedSourceVersion!=='number'||!Number.isSafeInteger(input.expectedSourceVersion)||input.expectedSourceVersion<1||typeof input.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(input.expectedSha256)||
      typeof input.name!=='string'||input.name.trim().length<2||input.name.trim().length>180||typeof input.reason!=='string'||input.reason.trim().length<6||input.reason.trim().length>750||/[\u0000-\u001f\u007f]/.test(input.name)||/[\u0000\u007f]/.test(input.reason))return reply.code(400).send({error:'Choose an exact approved source, a distinct draft name, and the adaptation purpose.'});
    const command={sourceId,requestId:String(input.requestId),expectedVersion:input.expectedVersion,expectedSourceVersion:input.expectedSourceVersion,expectedSha256:input.expectedSha256,name:input.name.trim(),reason:input.reason.trim()},commandSha256=sha256(JSON.stringify(command));
    try{
      const result=await db.transaction(async tx=>{
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ninjamation-adaptation:'+tenantId+':'+command.requestId},0))`);
        const module=await tx.execute(sql`SELECT id FROM modules WHERE slug='ninjamation' LIMIT 1`);if(!module.rows[0])return {state:'conflict' as const};const modId=String(module.rows[0].id);
        const prior=await tx.execute(sql`SELECT id,object_id,actor_user_id,metadata_json FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${modId} AND object_type='ninjamation_script' AND event_type='script.adaptation_created' AND correlation_id=${command.requestId} LIMIT 2`);
        if(prior.rows.length){const r=prior.rows[0] as Row;
          if(prior.rows.length!==1||r.actor_user_id!==userId||r.metadata_json?.commandSha256!==commandSha256||r.metadata_json?.sourceId!==sourceId)return {state:'conflict' as const};
          const child=await script(tenantId,String(r.object_id),tx);
          if(!child||child.owner_user_id!==userId||child.source!=='manual'||child.status!=='draft'||child.version!==1||child.current_version_number!==1||child.content_sha256!==command.expectedSha256||sha256(String(child.content))!==command.expectedSha256||child.provenance_json?.derivedFrom?.scriptId!==sourceId||child.provenance_json?.requestId!==command.requestId)return {state:'conflict' as const};
          return {state:'ok' as const,receipt:{id:String(r.id),requestId:command.requestId,sourceId,sourceVersion:command.expectedSourceVersion,sourceSha256:command.expectedSha256,draftId:String(child.id),draftName:String(child.name),draftVersion:1,draftStatus:'draft',reviewRequired:true,replayed:true}};
        }
        const locked=await tx.execute(sql`SELECT s.*,v.id AS script_version_id,v.content,v.content_sha256,v.provenance_json FROM ninjamation_scripts s JOIN ninjamation_script_versions v ON v.tenant_id=s.tenant_id AND v.script_id=s.id AND v.version_number=s.current_version_number WHERE s.tenant_id=${tenantId} AND s.id=${sourceId} AND s.deleted_at IS NULL FOR UPDATE OF s`);
        const source=locked.rows[0] as Row|undefined;if(!source)return {state:'missing' as const};
        if(source.status!=='approved'||source.sync_state!=='active'||!source.approved_at||!source.approved_by_user_id||source.version!==command.expectedVersion||source.current_version_number!==command.expectedSourceVersion||source.content_sha256!==command.expectedSha256||typeof source.content!=='string'||sha256(source.content)!==command.expectedSha256||source.name.toLowerCase()===command.name.toLowerCase())return {state:'conflict' as const};
        if(source.source==='catalog_import'&&(!['Apache-2.0','MIT','BSD-2-Clause','BSD-3-Clause'].includes(source.source_license)||!source.source_repository||!source.source_path||!source.source_commit))return {state:'conflict' as const};
        const review=await tx.execute(sql`SELECT id FROM ninjamation_reviews WHERE tenant_id=${tenantId} AND script_id=${sourceId} AND script_version_id=${source.script_version_id} AND reviewer_user_id=${source.approved_by_user_id} AND decision='approved' LIMIT 1`);
        if(!review.rows[0])return {state:'conflict' as const};
        const validated=parseScriptCreate({name:command.name,description:source.description,language:source.language,category:source.category,riskTier:source.risk_tier,content:source.content});
        const analysis=analyzeScript(source.content);if(analysis.contentSha256!==command.expectedSha256||analysis.criticalCount>0)return {state:'conflict' as const};
        const derivedFrom={scriptId:sourceId,versionId:source.script_version_id,versionNumber:command.expectedSourceVersion,contentSha256:command.expectedSha256,source:source.source,repository:source.source_repository??null,path:source.source_path??null,commit:source.source_commit??null,license:source.source_license??null};
        const earlier=source.provenance_json?.rootSource,rootSource=earlier&&typeof earlier==='object'&&!Array.isArray(earlier)&&uuid(earlier.scriptId)&&typeof earlier.contentSha256==='string'&&/^[a-f0-9]{64}$/.test(earlier.contentSha256)?earlier:derivedFrom;
        const child=await tx.execute(sql`INSERT INTO ninjamation_scripts(tenant_id,created_by_user_id,owner_user_id,name,source_display_name,description,language,category,source,risk_tier,file_name,tags,source_license) VALUES (${tenantId},${userId},${userId},${validated.name},${validated.name},${validated.description},${validated.language},${validated.category},'manual',${validated.riskTier},${safeFileName(validated.name,validated.language)},${JSON.stringify([validated.language,'adapted-draft'])}::jsonb,${source.source_license??null}) ON CONFLICT DO NOTHING RETURNING id`);
        if(!child.rows[0])return {state:'conflict' as const};
        const draftId=String(child.rows[0].id);await tx.execute(sql`INSERT INTO ninjamation_script_versions(tenant_id,script_id,version_number,content,content_sha256,static_analysis,created_by_user_id,provenance_json,safety_status) VALUES (${tenantId},${draftId},1,${source.content},${analysis.contentSha256},${JSON.stringify(analysis)}::jsonb,${userId},${JSON.stringify({derivedFrom,rootSource,adaptationReason:command.reason,requestId:command.requestId,reviewRequired:true})}::jsonb,'review_required')`);
        const event=await appendActivityEvent({tenantId,moduleId:modId,actorUserId:userId,objectType:'ninjamation_script',objectId:draftId,eventType:'script.adaptation_created',summary:'Created a separate unapproved adaptation draft from the exact reviewed source.',metadata:{sourceId,sourceVersion:command.expectedSourceVersion,sourceSha256:command.expectedSha256,commandSha256},correlationId:command.requestId},tx);
        return {state:'ok' as const,receipt:{id:String(event.id),requestId:command.requestId,sourceId,sourceVersion:command.expectedSourceVersion,sourceSha256:command.expectedSha256,draftId,draftName:validated.name,draftVersion:1,draftStatus:'draft',reviewRequired:true,replayed:false}};
      });
      if(result.state==='missing')return notFound(reply);if(result.state==='conflict')return reply.code(409).send({error:'Exact approved source or original adaptation changed; no new draft was created.'});return reply.code(result.receipt.replayed?200:201).send(result.receipt);
    }catch(error){if(validation(reply,error))return;if(isUniqueViolation(error))return reply.code(409).send({error:'A distinct draft name or the original request is required.'});throw error;}
  });
  app.patch('/v1/modules/ninjamation/scripts/:id', { preHandler: writeGuards }, async (request, reply) => {
    reply.header('Cache-Control','private, no-store');
    try {
      const input = parseScriptPatch(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const updated = await db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT * FROM ninjamation_scripts
          WHERE tenant_id=${tenantId} AND id=${id} AND deleted_at IS NULL
          FOR UPDATE
        `);
        const current = locked.rows[0] as Row | undefined;
        if (!current) return { state: 'missing' as const };
        if (Number(current.version) !== input.expectedVersion) return { state: 'conflict' as const };
        if (current.status === 'retired') return { state: 'retired' as const };

        let nextVersionNumber = Number(current.current_version_number);
        const sourceVersion=await tx.execute(sql`SELECT content,content_sha256,provenance_json FROM ninjamation_script_versions WHERE tenant_id=${tenantId} AND script_id=${id} AND version_number=${nextVersionNumber} LIMIT 1`);
        const priorVersion=sourceVersion.rows[0] as Row|undefined;
        if(current.source==='catalog_import'&&typeof priorVersion?.provenance_json?.reviewedCatalogDigest==='string')return {state:'reviewed_source' as const};
        if(input.draftOnly&&(current.status!=='draft'||priorVersion?.content_sha256!==input.expectedContentSha256||typeof priorVersion?.content!=='string'||sha256(priorVersion.content)!==input.expectedContentSha256))return {state:'conflict' as const};
        let analysis: ReturnType<typeof analyzeScript> | null = null;
        if (input.content !== undefined) {
          analysis = analyzeScript(input.content);
          if (String(priorVersion?.content_sha256) !== analysis.contentSha256) {
            nextVersionNumber += 1;
            await tx.execute(sql`
              INSERT INTO ninjamation_script_versions (
                tenant_id,script_id,version_number,content,content_sha256,static_analysis,created_by_user_id,provenance_json,safety_status
              ) VALUES (
                ${tenantId},${id},${nextVersionNumber},${input.content},${analysis.contentSha256},
                ${JSON.stringify(analysis)}::jsonb,${userId},${JSON.stringify(priorVersion?.provenance_json?.derivedFrom?{derivedFrom:priorVersion.provenance_json.derivedFrom,rootSource:priorVersion.provenance_json.rootSource,adaptationReason:priorVersion.provenance_json.adaptationReason,previousContentSha256:priorVersion.content_sha256,reviewRequired:true}:{})}::jsonb,${analysis.criticalCount>0?'critical_findings':'review_required'}
              )
            `);
          }
        }
        const result = await tx.execute(sql`
          UPDATE ninjamation_scripts SET
            name=${input.name ?? current.name},
            source_display_name=${input.name ?? current.source_display_name ?? current.name},
            description=${input.description === undefined ? current.description : input.description},
            language=${input.language ?? current.language},
            file_name=${safeFileName(input.name ?? current.name, input.language ?? current.language)},
            category=${input.category ?? current.category},
            risk_tier=${input.riskTier ?? current.risk_tier},
            current_version_number=${nextVersionNumber},
            status='draft',approved_by_user_id=NULL,approved_at=NULL,
            version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${id} AND version=${input.expectedVersion}
          RETURNING *
        `);
        await activity(request, 'script.updated', id, 'Script Ops script updated and returned to draft.', {
          contentChanged: nextVersionNumber !== Number(current.current_version_number),
          scriptVersion: nextVersionNumber,
          criticalCount: analysis?.criticalCount,
          warningCount: analysis?.warningCount,
        }, tx as any);
        return { state: 'ok' as const, row: result.rows[0] as Row };
      });
      if (updated.state === 'missing') return notFound(reply);
      if (updated.state === 'conflict') return conflict(reply);
      if (updated.state === 'reviewed_source') return reply.code(409).send({error:'Keep the platform-reviewed original intact. Create a separate adaptation draft.',code:'NINJAMATION_REVIEWED_SOURCE_IMMUTABLE'});
      if (updated.state === 'retired') {
        return reply.code(409).send({
          error: 'Retired scripts cannot be edited',
          code: 'NINJAMATION_SCRIPT_RETIRED',
        });
      }
      return { script: camel((await script(tenantId, id)) ?? updated.row) };
    } catch (error) {
      if (validation(reply, error)) return;
      if (isUniqueViolation(error)) {
        return reply.code(409).send({
          error: 'A non-archived script with this name already exists',
          code: 'NINJAMATION_SCRIPT_NAME_CONFLICT',
        });
      }
      throw error;
    }
  });

  app.post('/v1/modules/ninjamation/scripts/:id/review', { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = parseLifecycle(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const result = await db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE ninjamation_scripts SET status='review',version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${id} AND deleted_at IS NULL
            AND status='draft' AND version=${input.expectedVersion}
          RETURNING *
        `);
        if (!updated.rows[0]) return null;
        const version = await tx.execute(sql`
          SELECT id FROM ninjamation_script_versions
          WHERE tenant_id=${tenantId} AND script_id=${id}
            AND version_number=${Number(updated.rows[0].current_version_number)} LIMIT 1
        `);
        await tx.execute(sql`
          INSERT INTO ninjamation_reviews (
            tenant_id,script_id,script_version_id,reviewer_user_id,decision,note
          ) VALUES (
            ${tenantId},${id},${String(version.rows[0].id)},${userId},'submitted',${input.note}
          )
        `);
        await activity(request, 'review.submitted', id, 'Script Ops script submitted for review.', {}, tx as any);
        return updated.rows[0] as Row;
      });
      if (!result) {
        const current = await script(tenantId, id);
        if (!current) return notFound(reply);
        if (Number(current.version) !== input.expectedVersion) return conflict(reply);
        return reply.code(409).send({
          error: 'Only draft scripts can be submitted for review',
          code: 'NINJAMATION_REVIEW_TRANSITION_INVALID',
        });
      }
      return { script: camel((await script(tenantId, id)) ?? result) };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/ninjamation/scripts/:id/approve', { preHandler: adminGuards }, async (request, reply) => {
    try {
      const input = parseLifecycle(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const current = await script(tenantId, id);
      if (!current) return notFound(reply);
      if (Number(current.version) !== input.expectedVersion) return conflict(reply);
      if (current.status !== 'review') {
        return reply.code(409).send({
          error: 'Only scripts in review can be approved',
          code: 'NINJAMATION_APPROVAL_TRANSITION_INVALID',
        });
      }
      const analysis = current.static_analysis as { criticalCount?: number };
      if (Number(analysis?.criticalCount ?? 0) > 0) {
        return reply.code(409).send({
          error: 'Critical static-analysis findings must be resolved before approval',
          code: 'NINJAMATION_CRITICAL_FINDINGS',
          staticAnalysis: analysis,
        });
      }
      const result = await db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE ninjamation_scripts SET
            status='approved',approved_by_user_id=${userId},approved_at=NOW(),
            retired_at=NULL,version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${id} AND deleted_at IS NULL
            AND status='review' AND version=${input.expectedVersion}
          RETURNING *
        `);
        if (!updated.rows[0]) return null;
        await tx.execute(sql`
          INSERT INTO ninjamation_reviews (
            tenant_id,script_id,script_version_id,reviewer_user_id,decision,note
          ) VALUES (
            ${tenantId},${id},${String(current.script_version_id)},${userId},'approved',${input.note}
          )
        `);
        await activity(request, 'script.approved', id, 'Script Ops script approved for download.', {
          contentSha256: current.content_sha256,
        }, tx as any);
        return updated.rows[0] as Row;
      });
      if (!result) return conflict(reply);
      return { script: camel((await script(tenantId, id)) ?? result) };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/ninjamation/scripts/:id/reject', { preHandler: adminGuards }, async (request, reply) => {
    try {
      const input = parseLifecycle(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const current = await script(tenantId, id);
      if (!current) return notFound(reply);
      if (Number(current.version) !== input.expectedVersion) return conflict(reply);
      if (current.status !== 'review') {
        return reply.code(409).send({
          error: 'Only scripts in review can be rejected',
          code: 'NINJAMATION_REJECTION_TRANSITION_INVALID',
        });
      }
      const result = await db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE ninjamation_scripts SET status='draft',version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${id} AND status='review'
            AND version=${input.expectedVersion} RETURNING *
        `);
        if (!updated.rows[0]) return null;
        await tx.execute(sql`
          INSERT INTO ninjamation_reviews (
            tenant_id,script_id,script_version_id,reviewer_user_id,decision,note
          ) VALUES (
            ${tenantId},${id},${String(current.script_version_id)},${userId},'rejected',${input.note}
          )
        `);
        await activity(request, 'review.rejected', id, 'Script Ops script returned to draft.', {}, tx as any);
        return updated.rows[0] as Row;
      });
      if (!result) return conflict(reply);
      return { script: camel((await script(tenantId, id)) ?? result) };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/ninjamation/scripts/:id/retire', { preHandler: adminGuards }, async (request, reply) => {
    try {
      const input = parseLifecycle(request.body);
      const { tenantId, userId } = context(request);
      const id = String((request.params as any).id);
      const current = await script(tenantId, id);
      if (!current) return notFound(reply);
      if (Number(current.version) !== input.expectedVersion) return conflict(reply);
      if (current.status === 'retired') {
        return reply.code(409).send({
          error: 'Script is already retired',
          code: 'NINJAMATION_SCRIPT_RETIRED',
        });
      }
      const result = await db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE ninjamation_scripts SET status='retired',retired_at=NOW(),
            version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${id} AND version=${input.expectedVersion}
          RETURNING *
        `);
        if (!updated.rows[0]) return null;
        await tx.execute(sql`
          INSERT INTO ninjamation_reviews (
            tenant_id,script_id,script_version_id,reviewer_user_id,decision,note
          ) VALUES (
            ${tenantId},${id},${String(current.script_version_id)},${userId},'retired',${input.note}
          )
        `);
        await activity(request, 'script.retired', id, 'Script Ops script retired.', {}, tx as any);
        return updated.rows[0] as Row;
      });
      if (!result) return conflict(reply);
      return { script: camel((await script(tenantId, id)) ?? result) };
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });

  app.post('/v1/modules/ninjamation/scripts/:id/downloads', { preHandler: readGuards }, async (request, reply) => {
    const { tenantId, userId } = context(request);
    const id = String((request.params as any).id);
    const current = await script(tenantId, id);
    if (!current) return notFound(reply);
    if (current.status !== 'approved') {
      return reply.code(409).send({
        error: 'Only the approved current version can be downloaded',
        code: 'NINJAMATION_DOWNLOAD_NOT_APPROVED',
      });
    }
    const content = String(current.content);
    if (sha256(content) !== String(current.content_sha256)) {
      return reply.code(409).send({
        error: 'Stored script integrity check failed',
        code: 'NINJAMATION_DOWNLOAD_INTEGRITY_FAILED',
      });
    }
    const fileName = safeFileName(current.name, current.language as NinjamationLanguage);
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO ninjamation_downloads (
          tenant_id,script_id,script_version_id,downloaded_by_user_id,file_name,
          content_sha256,request_id
        ) VALUES (
          ${tenantId},${id},${String(current.script_version_id)},${userId},${fileName},
          ${String(current.content_sha256)},${request.id}
        )
      `);
      await activity(request, 'script.downloaded', id, 'Approved Script Ops script downloaded.', {
        fileName,
        contentSha256: current.content_sha256,
      }, tx as any);
    });
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Ninjamation-Content-SHA256', String(current.content_sha256))
      .send(content);
  });

  app.post('/v1/modules/ninjamation/generations', { preHandler: writeGuards }, async (request, reply) => {
    let operation: Awaited<ReturnType<typeof beginIdempotentOperation>> | null = null;
    try {
      const input = parseGeneration(request.body);
      const { tenantId, userId } = context(request);
      const modId = await moduleId();
      if (!modId) {
        return reply.code(404).send({ error: 'Module not found', code: 'NINJAMATION_MODULE_NOT_FOUND' });
      }
      const usage = await db.execute(sql`
        SELECT COUNT(*)::integer AS count FROM ninjamation_generations
        WHERE tenant_id=${tenantId} AND user_id=${userId}
          AND created_at >= date_trunc('month',NOW())
      `);
      if (Number(usage.rows[0]?.count ?? 0) >= GENERATION_LIMIT_PER_USER_MONTH) {
        return reply.code(429).send({
          error: 'Monthly script generation limit reached',
          code: 'NINJAMATION_GENERATION_LIMIT',
        });
      }
      const safeRequest = {
        promptSha256: sha256(input.prompt),
        language: input.language,
        name: input.name,
        description: input.description,
        category: input.category,
        riskTier: input.riskTier,
      };
      operation = await beginIdempotentOperation({
        tenantId,
        moduleId: modId,
        scope: 'ninjamation.generation',
        idempotencyKey: input.idempotencyKey,
        request: safeRequest,
        leaseMs: 120_000,
      });
      if (operation.state === 'replay') {
        return reply.code(operation.responseStatus).send({
          ...(operation.responseJson as Row),
          replayed: true,
        });
      }
      if (operation.state === 'conflict') {
        return reply.code(409).send({
          error: 'Idempotency key was reused for different input',
          code: 'IDEMPOTENCY_CONFLICT',
        });
      }
      if (operation.state === 'in_progress') {
        return reply.code(409).send({
          error: 'Script generation is already processing',
          code: 'IDEMPOTENCY_IN_PROGRESS',
        });
      }
      const acquired = operation;
      const completion = await getAiProvider().complete({
        systemPrompt: [
          'OPERATOROS_NINJAMATION_V1',
          `Create one ${input.language} PC automation script from the supplied request.`,
          'Return strict JSON with name, description, and content string fields.',
          'Use readable, defensive code with comments, validation, explicit errors, and no embedded credentials.',
          'Never use encoded commands, dynamic eval, remote pipe-to-shell, persistence, security-control bypasses, or destructive root/volume operations.',
          'The output is an unapproved draft. Do not claim it was executed, tested, deployed, or approved.',
        ].join('\n'),
        userPrompt: JSON.stringify({
          prompt: input.prompt,
          requestedName: input.name,
          requestedDescription: input.description,
          language: input.language,
        }),
        responseFormat: 'json',
        temperature: 0.2,
        maxTokens: 5_000,
      });
      const generated = parseGeneratedScript(completion.text);
      const scriptInput = {
        name: input.name ?? generated.name,
        description: input.description ?? generated.description,
        language: input.language,
        category: input.category,
        riskTier: input.riskTier,
        content: generated.content,
      };
      const analysis = analyzeScript(scriptInput.content);
      const response = await db.transaction(async (tx) => {
        const inserted = await tx.execute(sql`
          INSERT INTO ninjamation_scripts (
            tenant_id,created_by_user_id,name,description,language,category,source,risk_tier
          ) VALUES (
            ${tenantId},${userId},${scriptInput.name},${scriptInput.description},${scriptInput.language},
            ${scriptInput.category},'ai_generated',${scriptInput.riskTier}
          ) RETURNING *
        `);
        const scriptRow = inserted.rows[0] as Row;
        const version = await tx.execute(sql`
          INSERT INTO ninjamation_script_versions (
            tenant_id,script_id,version_number,content,content_sha256,static_analysis,created_by_user_id
          ) VALUES (
            ${tenantId},${String(scriptRow.id)},1,${scriptInput.content},${analysis.contentSha256},
            ${JSON.stringify(analysis)}::jsonb,${userId}
          ) RETURNING *
        `);
        const generation = await tx.execute(sql`
          INSERT INTO ninjamation_generations (
            tenant_id,script_id,user_id,idempotency_key,prompt_sha256,language,
            provider,model,provider_version,token_count,duration_ms
          ) VALUES (
            ${tenantId},${String(scriptRow.id)},${userId},${input.idempotencyKey},
            ${safeRequest.promptSha256},${input.language},${completion.provider},${completion.model},
            ${completion.version},${completion.tokenCount},${completion.durationMs}
          ) RETURNING *
        `);
        await recordUsageEvent({
          tenantId,
          moduleId: modId,
          userId,
          operation: 'ninjamation.ai_generation',
          units: 1,
          unitKind: 'generation',
          idempotencyKey: `ninjamation:${String(generation.rows[0].id)}`,
          externalReference: String(generation.rows[0].id),
          metadata: {
            language: input.language,
            tokenCount: completion.tokenCount,
            criticalCount: analysis.criticalCount,
            warningCount: analysis.warningCount,
          },
        }, tx);
        const payload = {
          script: camel({
            ...scriptRow,
            ...(version.rows[0] as Row),
            id: scriptRow.id,
            script_version_id: version.rows[0].id,
          }),
          generation: camel(generation.rows[0] as Row, false),
          reviewRequired: true,
          executionSupported: false,
          replayed: false,
        };
        await completeIdempotentOperation({
          tenantId,
          id: acquired.id,
          leaseExpiresAt: acquired.leaseExpiresAt,
          responseStatus: 201,
          responseJson: payload,
        }, tx);
        await activity(request, 'generation.completed', String(scriptRow.id), 'AI script draft generated for review.', {
          generationId: generation.rows[0].id,
          language: input.language,
          criticalCount: analysis.criticalCount,
          warningCount: analysis.warningCount,
        }, tx as any);
        return payload;
      });
      return reply.code(201).send(response);
    } catch (error) {
      if (operation?.state === 'acquired') {
        await failIdempotentOperation({
          tenantId: context(request).tenantId,
          id: operation.id,
          leaseExpiresAt: operation.leaseExpiresAt,
        }).catch(() => undefined);
      }
      if (validation(reply, error)) return;
      if (error instanceof AiProviderDisabledError) {
        return reply.code(503).send({
          error: 'AI generation is disabled until the shared provider is configured',
          code: error.code,
        });
      }
      if (isUniqueViolation(error)) {
        return reply.code(409).send({
          error: 'A non-archived script with this name already exists',
          code: 'NINJAMATION_SCRIPT_NAME_CONFLICT',
        });
      }
      throw error;
    }
  });

  app.get('/v1/modules/ninjamation/formats', { preHandler: readGuards }, async () => ({
    languages: Object.entries(NINJAMATION_EXTENSIONS).map(([language, extension]) => ({
      language,
      extension,
    })),
    statuses: ['draft', 'review', 'approved', 'retired'],
    executionSupported: false,
  }));
}
