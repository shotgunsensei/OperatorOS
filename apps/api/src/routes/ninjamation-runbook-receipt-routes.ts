import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {getDataFabricRun,DataFabricError} from '../lib/cross-module-data-fabric.js';
import {documentRoles,resolutionDocumentReadable} from '../lib/techdeck-document-policy.js';
import {sha256} from '../lib/ninjamation.js';

const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/);
const query=z.object({expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().int().max(2147483646)),expectedSha256:digest}).strict();
const workflow='ninjamation.script_to_techdeck';
type Row=Record<string,unknown>;

/** Read-only recovery for exactly one current approved edition, without a browser
 * receipt, new fabric request, approval, download, or execution. */
export function registerNinjamationRunbookReceipt(app:FastifyInstance){
 const find=async(req:FastifyRequest,reply:FastifyReply,reverse:boolean)=>{
  reply.header('Cache-Control','private, no-store');
  const missing=()=>reply.code(404).send({error:'No authorized exact TechDeck package is available.'});
  const unconfirmed=()=>reply.code(409).send({error:'The current edition or saved package could not be verified. Refresh the source and review the original records.'});
  try{
   const r=req as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
   const tenantId=r.tenantContext.tenantId,userId=r.user.id,requestedId=id.parse((req.params as Row).id);
   if(reverse)z.object({}).strict().parse(req.query);
   let scriptId=requestedId,p=reverse?null:query.parse(req.query);
   if(r.tenantContext.viaPlatformRole||!r.tenantContext.membershipRole||r.tenantContext.status!=='active')return missing();
   const [sourceAccess,destAccess]=await Promise.all([resolveTenantModuleAccess(userId,tenantId,'ninjamation'),resolveTenantModuleAccess(userId,tenantId,'techdeck')]);
   if(!sourceAccess.hasAccess||!destAccess.hasAccess||sourceAccess.viaPlatformRole||destAccess.viaPlatformRole)return missing();
   if(reverse){
    // Resolve only the existing native document link, not a title, tag, user
    // supplied source path, or arbitrary revision embedded in editable prose.
    const linked=(await db.execute(sql`
      SELECT DISTINCT sr.resource_id AS script_id,v.version_number,v.content_sha256
      FROM shared_workflow_runs r
      JOIN modules sm ON sm.id=r.source_module_id AND sm.slug='ninjamation'
      JOIN modules dm ON dm.id=r.destination_module_id AND dm.slug='techdeck'
      JOIN shared_resource_links dl ON dl.tenant_id=r.tenant_id AND dl.workflow_run_id=r.id
        AND dl.relationship='non_executable_runbook_reference' AND dl.source_reference_id=r.source_reference_id
      JOIN shared_resource_references dr ON dr.tenant_id=r.tenant_id AND dr.id=dl.destination_reference_id AND dr.id=r.destination_reference_id
        AND dr.resource_type='techdeck_document' AND dr.module_id=r.destination_module_id AND dr.status='active'
      JOIN shared_resource_references sr ON sr.tenant_id=r.tenant_id AND sr.id=r.source_reference_id AND sr.module_id=r.source_module_id
        AND sr.resource_type='ninjamation_script' AND sr.status='active'
      JOIN ninjamation_scripts s ON s.tenant_id=r.tenant_id AND s.id=sr.resource_id AND s.status='approved' AND s.sync_state='active' AND s.deleted_at IS NULL
      JOIN ninjamation_script_versions v ON v.tenant_id=s.tenant_id AND v.script_id=s.id AND v.version_number=s.current_version_number
        AND dl.metadata_json->>'scriptVersionId'=v.id::text
      WHERE r.tenant_id=${tenantId} AND r.workflow_key=${workflow} AND r.status='completed'
        AND dr.resource_id=${requestedId} AND dr.deep_link=${'/modules/techdeck/runbooks/'+requestedId}
      LIMIT 2
    `)).rows as Row[];
    if(linked.length!==1)return missing();
    const l=linked[0];scriptId=id.parse(l.script_id);
    p=query.parse({expectedVersion:String(l.version_number),expectedSha256:l.content_sha256});
   }
   if(!p)return missing();
   const source=(await db.execute(sql`
    SELECT v.id AS version_id,v.content,v.content_sha256
    FROM ninjamation_scripts s JOIN ninjamation_script_versions v ON v.tenant_id=s.tenant_id AND v.script_id=s.id AND v.version_number=s.current_version_number
    WHERE s.tenant_id=${tenantId} AND s.id=${scriptId} AND s.status='approved' AND s.sync_state='active' AND s.deleted_at IS NULL
      AND v.version_number=${p.expectedVersion} AND v.content_sha256=${p.expectedSha256}
   `)).rows[0] as Row|undefined;
   if(!source||typeof source.content!=='string'||sha256(source.content)!==p.expectedSha256||!id.safeParse(source.version_id).success)return unconfirmed();
   const scriptPath='/modules/ninjamation/scripts/'+scriptId,versionId=String(source.version_id);
   const candidates=(await db.execute(sql`
    SELECT DISTINCT r.id
    FROM shared_workflow_runs r
    JOIN modules sm ON sm.id=r.source_module_id AND sm.slug='ninjamation'
    JOIN modules dm ON dm.id=r.destination_module_id AND dm.slug='techdeck'
    JOIN shared_domain_events e ON e.tenant_id=r.tenant_id AND e.workflow_run_id=r.id AND e.source_module_id=r.source_module_id
    JOIN shared_resource_references sr ON sr.tenant_id=r.tenant_id AND sr.id=r.source_reference_id AND sr.module_id=r.source_module_id
    WHERE r.tenant_id=${tenantId} AND r.workflow_key=${workflow} AND r.status='completed'
      AND e.event_type='ninjamation.script.documentation_requested.v1' AND e.status='delivered'
      AND e.aggregate_type='ninjamation_script' AND e.aggregate_id=${scriptId} AND e.source_deep_link=${scriptPath}
      AND e.payload_json->>'expectedSourceVersion'=${String(p.expectedVersion)}
      AND sr.status='active' AND sr.resource_type='ninjamation_script' AND sr.resource_id=${scriptId} AND sr.deep_link=${scriptPath}
    LIMIT 2
   `)).rows as Row[];
   if(!candidates.length)return reverse?missing():{tenantId,scriptId,expectedVersion:p.expectedVersion,expectedSha256:p.expectedSha256,receipt:null};
   if(candidates.length!==1||!id.safeParse(candidates[0].id).success)return unconfirmed();
   const runId=String(candidates[0].id);
   // Reuse the existing fabric ownership/tenant-outcome visibility contract,
   // not a new broad run-history permission.
   try{
    const visible=await getDataFabricRun({tenantId,actorUserId:userId,sourceModuleSlug:'ninjamation',runId});
    if(visible.run.id!==runId||visible.run.workflow_key!==workflow||visible.run.status!=='completed'||visible.run.source_resource_id!==scriptId)return unconfirmed();
   }catch(e){if(e instanceof DataFabricError&&e.statusCode===404)return missing();throw e;}
   const allowedRoles=sql.join(documentRoles(r.tenantContext.role).map(x=>sql`${x}`),sql`,`);
   // The same native destination records must still exist and be readable.
   // A changed document may be reopened for normal review; its immutable
   // revision one, never its current edited text, proves the original import.
   const proof=(await db.execute(sql`
    SELECT d.id AS runbook_id,ev.id AS evidence_id,dr.deep_link AS runbook_path,er.deep_link AS evidence_path,
      rev.content AS original_content,cv.content AS source_content,cv.content_sha256 AS source_checksum
    FROM shared_workflow_runs r
    JOIN shared_domain_events e ON e.tenant_id=r.tenant_id AND e.workflow_run_id=r.id AND e.source_module_id=r.source_module_id
    JOIN shared_event_inbox i ON i.tenant_id=r.tenant_id AND i.workflow_run_id=r.id AND i.event_id=e.id AND i.destination_module_id=r.destination_module_id AND i.status='completed'
    JOIN shared_resource_links dl ON dl.tenant_id=r.tenant_id AND dl.workflow_run_id=r.id AND dl.event_id=e.id
      AND dl.source_reference_id=r.source_reference_id AND dl.relationship='non_executable_runbook_reference'
    JOIN shared_resource_links el ON el.tenant_id=r.tenant_id AND el.workflow_run_id=r.id AND el.event_id=e.id
      AND el.source_reference_id=r.source_reference_id AND el.relationship='checksum_evidence'
    JOIN shared_resource_references dr ON dr.tenant_id=r.tenant_id AND dr.id=dl.destination_reference_id AND dr.id=r.destination_reference_id
      AND dr.module_id=r.destination_module_id AND dr.resource_type='techdeck_document' AND dr.status='active'
    JOIN shared_resource_references er ON er.tenant_id=r.tenant_id AND er.id=el.destination_reference_id AND er.module_id=r.destination_module_id
      AND er.resource_type='techdeck_evidence' AND er.status='active'
    JOIN techdeck_documents d ON d.tenant_id=r.tenant_id AND d.id=dr.resource_id AND d.page_type='runbook' AND d.archived_at IS NULL
    JOIN techdeck_document_revisions rev ON rev.tenant_id=d.tenant_id AND rev.document_id=d.id AND rev.version=1 AND rev.status='draft'
    JOIN techdeck_evidence ev ON ev.tenant_id=r.tenant_id AND ev.id=er.resource_id AND ev.document_id=d.id AND ev.archived_at IS NULL AND ev.evidence_type='configuration_snapshot'
    JOIN ninjamation_scripts cs ON cs.tenant_id=r.tenant_id AND cs.id=${scriptId} AND cs.status='approved' AND cs.sync_state='active' AND cs.deleted_at IS NULL
    JOIN ninjamation_script_versions cv ON cv.tenant_id=cs.tenant_id AND cv.script_id=cs.id AND cv.id=${versionId} AND cv.version_number=cs.current_version_number
    WHERE r.tenant_id=${tenantId} AND r.id=${runId} AND r.workflow_key=${workflow} AND r.status='completed'
      AND e.status='delivered' AND e.aggregate_type='ninjamation_script' AND e.aggregate_id=${scriptId}
      AND e.payload_json->>'expectedSourceVersion'=${String(p.expectedVersion)} AND e.source_deep_link=${scriptPath}
      AND cv.version_number=${p.expectedVersion} AND cv.content_sha256=${p.expectedSha256}
      AND dl.metadata_json->>'scriptVersionId'=${versionId} AND dl.metadata_json->>'executionAllowed'='false'
      AND el.metadata_json->>'sha256'=${p.expectedSha256}
      AND ev.source_reference=${'ninjamation:'+scriptId+':version:'+versionId+':sha256:'+p.expectedSha256}
      AND d.minimum_role IN (${allowedRoles}) AND rev.minimum_role IN (${allowedRoles})
      AND ${resolutionDocumentReadable({tenantId,actorUserId:userId,role:r.tenantContext.role},sql`d.id`)}
    LIMIT 2
   `)).rows as Row[];
   if(proof.length!==1)return missing();
   const row=proof[0],runbookId=id.parse(row.runbook_id),evidenceId=id.parse(row.evidence_id);
   const runbookPath='/modules/techdeck/runbooks/'+runbookId,evidencePath='/modules/techdeck/evidence/'+evidenceId;
   if(reverse&&runbookId!==requestedId)return missing();
   if(row.runbook_path!==runbookPath||row.evidence_path!==evidencePath||typeof row.source_content!=='string'||
     sha256(row.source_content)!==p.expectedSha256||typeof row.original_content!=='string'||
     !row.original_content.includes('\nVersion: '+p.expectedVersion+'\nSHA-256: '+p.expectedSha256+'\n')||
     !row.original_content.endsWith('\n```\n'+row.source_content+'\n```'))return unconfirmed();
   return {tenantId,scriptId,expectedVersion:p.expectedVersion,expectedSha256:p.expectedSha256,
     receipt:{runId,runbookId,evidenceId,runbookPath,evidencePath},...(reverse?{scriptPath}:{})};
  }catch(e){if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact reviewed script version and checksum.'});
   req.log.error('Script Ops exact runbook receipt lookup failed');return reply.code(503).send({error:'The original TechDeck package could not be confirmed.'});}
 };
 app.get('/v1/modules/ninjamation/scripts/:id/techdeck-package',{preHandler:[requireTenantModuleAccess('ninjamation')]},(req,reply)=>find(req,reply,false));
 app.get('/v1/modules/techdeck/runbooks/:id/scriptops-source',{preHandler:[requireTenantModuleAccess('techdeck')]},(req,reply)=>find(req,reply,true));
}
