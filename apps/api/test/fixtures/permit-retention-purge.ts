import {sql} from 'drizzle-orm';
import {databasePool,db} from '../../src/db.js';
import {ATTACHMENT_SCAN_JOB,PERMIT_CORRECTION_FILE_KIND,postgresAttachmentStorage} from '../../src/lib/shared-attachments.js';

type ExactFixture={tenantId:string;moduleId:string;fileId:string;sha256:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const refused=()=>new Error('Permit purge requires its verified disposable loopback fixture.');

/**
 * Only for the generated inspection-proof fixture. Not a provider, route, job,
 * management command, retention policy, or authorization to purge live data.
 */
export async function rehearseExpiredPermitBlobPurge(input:ExactFixture):Promise<'purged'|'withheld'>{
 const {tenantId,moduleId,fileId,sha256}=input;
 if(process.env.NODE_ENV!=='test'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||
   ![tenantId,moduleId,fileId].every(id=>uuid.test(id))||!/^[a-f0-9]{64}$/.test(sha256))throw refused();
 const target=new URL(databasePool.options.connectionString??'');
 const name=target.pathname.slice(1);
 const local=target.username==='operatoros_test'&&/^operatoros_permit_custody_test_[0-9]+$/.test(name);
 const ci=process.env.CI==='true'&&target.username==='postgres'&&target.port==='55439'&&name==='operatoros_permit_custody_test_ci';
 if(!['postgres:','postgresql:'].includes(target.protocol)||target.hostname!=='127.0.0.1'||
   target.search||target.hash||(!local&&!ci))throw refused();
 return db.transaction(async tx=>{
   const check=await tx.execute<{safe:boolean}>(sql`
     SELECT current_database()=${name} AND inet_server_addr()='127.0.0.1'::inet
       AND current_user=${target.username} AND inet_server_port()=${Number(target.port||5432)} AS safe
   `);
   if(check.rows[0]?.safe!==true)throw refused();
   const selected=await tx.execute<{id:string}>(sql`
     SELECT a.id FROM shared_attachments a
     JOIN module_workflow_items r ON r.id=a.object_id AND r.tenant_id=a.tenant_id
       AND r.module_slug='permit-warranty' AND r.item_type='permit_correction_file_pilot_v1'
       AND r.title='Synthetic private correction file' AND r.status='recorded' AND r.deleted_at IS NULL
       AND r.data->>'attachmentId'=a.id AND r.data->>'sha256'=a.sha256
     WHERE a.tenant_id=${tenantId} AND a.module_id=${moduleId} AND a.object_id=${fileId}
       AND a.object_type=${PERMIT_CORRECTION_FILE_KIND} AND a.sha256=${sha256}
       AND a.retention_until<=NOW() AND a.scan_status='clean' AND a.deleted_at IS NULL AND a.blob_purged_at IS NULL
       AND EXISTS(SELECT 1 FROM shared_attachment_blobs b WHERE b.tenant_id=a.tenant_id AND b.attachment_id=a.id)
       AND NOT EXISTS(SELECT 1 FROM shared_jobs j WHERE j.tenant_id=a.tenant_id AND j.module_id=a.module_id
         AND j.payload_json->>'attachmentId'=a.id AND j.handler_key=${ATTACHMENT_SCAN_JOB}
         AND j.status IN ('pending','retry','processing'))
     FOR UPDATE OF a FOR SHARE OF r
   `);
   if(selected.rows.length!==1)return 'withheld';
   const attachmentId=selected.rows[0].id;
   await postgresAttachmentStorage.purge({tenantId,attachmentId},tx);
   const recorded=await tx.execute<{id:string}>(sql`
     UPDATE shared_attachments SET blob_purged_at=NOW(),updated_at=NOW(),version=version+1
     WHERE tenant_id=${tenantId} AND module_id=${moduleId} AND id=${attachmentId} AND blob_purged_at IS NULL
       AND NOT EXISTS(SELECT 1 FROM shared_attachment_blobs b WHERE b.tenant_id=${tenantId} AND b.attachment_id=${attachmentId})
     RETURNING id
   `);
   if(recorded.rows.length!==1)throw refused();
   return 'purged';
 });
}
