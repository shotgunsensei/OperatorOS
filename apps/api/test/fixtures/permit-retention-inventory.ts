import {sql} from 'drizzle-orm';
import {databasePool,db} from '../../src/db.js';
import {ATTACHMENT_SCAN_JOB,PERMIT_CORRECTION_FILE_KIND} from '../../src/lib/shared-attachments.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const limit=32;
const fixtureName=/^operatoros_permit_custody_test_[a-z0-9_]+$/;
const refused=()=>new Error('Permit retention inventory requires its verified disposable loopback fixture.');

type Counts={
  attachments:number;
  attachmentsWithoutExactReceipt:number;
  noRetentionDeadline:number;
  expiredPrimaryBlobs:number;
  expiredPrimaryBytes:number;
  expiredOutsideSharedPurge:number;
  expiredWithOutstandingScan:number;
};

/**
 * Synthetic, metadata-only acceptance fixture. Never import into startup,
 * a route, or an operator command. No purge, scan, storage read, or mutation.
 */
export async function inspectFixturePermitRetention(tenantId:string,moduleId:string){
  if(process.env.NODE_ENV!=='test'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||
    !uuid.test(tenantId)||!uuid.test(moduleId))throw refused();
  const target=new URL(databasePool.options.connectionString??'');
  const name=target.pathname.slice(1);
  if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
    target.search||target.hash||!fixtureName.test(name))throw refused();

  return db.transaction(async tx=>{
    const verified=await tx.execute<{safe:boolean}>(sql`
      SELECT current_database()=${name} AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1')
        AND current_setting('transaction_read_only')='on' AS safe
    `);
    if(verified.rows[0]?.safe!==true)throw refused();
    const result=await tx.execute<Counts>(sql`
      WITH bounded AS (
        SELECT id, tenant_id, module_id, object_id, sha256, retention_until, deleted_at, blob_purged_at
        FROM shared_attachments WHERE tenant_id=${tenantId} AND module_id=${moduleId}
          AND object_type=${PERMIT_CORRECTION_FILE_KIND}
        LIMIT ${limit+1}
      ), classified AS (
        SELECT r.id IS NOT NULL AS bound, b.attachment_id IS NOT NULL AS has_blob,
          b.content_length, a.retention_until IS NULL AS missing_deadline,
          a.retention_until<=now() AS expired,
          a.deleted_at IS NOT NULL AND a.blob_purged_at IS NULL AS generic_purge_eligible,
          EXISTS (SELECT 1 FROM shared_jobs j WHERE j.tenant_id=a.tenant_id AND j.module_id=a.module_id
            AND j.payload_json->>'attachmentId'=a.id AND j.handler_key=${ATTACHMENT_SCAN_JOB}
            AND j.status IN ('pending','retry','processing')) AS outstanding
        FROM bounded a
        LEFT JOIN module_workflow_items r ON r.id=a.object_id AND r.tenant_id=a.tenant_id
          AND r.module_slug='permit-warranty' AND r.item_type='permit_correction_file_pilot_v1' AND r.deleted_at IS NULL
          AND r.data->>'attachmentId'=a.id AND r.data->>'sha256'=a.sha256
        LEFT JOIN shared_attachment_blobs b ON b.tenant_id=a.tenant_id AND b.attachment_id=a.id
      )
      SELECT count(*)::int AS attachments,
        count(*) FILTER (WHERE NOT bound)::int AS "attachmentsWithoutExactReceipt",
        count(*) FILTER (WHERE bound AND missing_deadline)::int AS "noRetentionDeadline",
        count(*) FILTER (WHERE bound AND expired AND has_blob)::int AS "expiredPrimaryBlobs",
        coalesce(sum(content_length) FILTER (WHERE bound AND expired AND has_blob),0)::int AS "expiredPrimaryBytes",
        count(*) FILTER (WHERE bound AND expired AND has_blob AND NOT generic_purge_eligible)::int AS "expiredOutsideSharedPurge",
        count(*) FILTER (WHERE bound AND expired AND outstanding)::int AS "expiredWithOutstandingScan"
      FROM classified
    `);
    const row=result.rows[0];
    if(!row||row.attachments>limit)return {state:'unverified' as const};
    return {state:'counted' as const,...row};
  },{accessMode:'read only',isolationLevel:'repeatable read'});
}
