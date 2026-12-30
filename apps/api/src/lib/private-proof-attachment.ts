import {createHash} from 'node:crypto';
import {sql,type SQL} from 'drizzle-orm';

// This object class is never served by generic download helpers or bearer grants.
export const permitWarrantyPrivateProofObjectType='permit_warranty_private_proof_v1';
export const consignmentPrivateIntakePhotoObjectType='consignment_private_intake_photo_v1';
export const petPrivateHouseholdMediaObjectType='pet_private_household_media_v1';

type ProofScope={
  tenantId:string;moduleId:string;objectType:string;objectId:string;
  attachmentId:string;version:number;sha256:string;
};
type ProofRow={content:unknown;size_bytes:unknown;detected_mime_type:unknown};
type ProofReader={execute(query:SQL):Promise<{rows:ProofRow[]}>};
const supported=new Set(['image/jpeg','image/png','application/pdf']);
const bounded=(v:string,n:number)=>typeof v==='string'&&v.length>0&&v.length<=n&&v.trim()===v;

/**
 * Strict content reader for private photo/PDF proof. The caller must authorize the
 * exact business object and revision in the same transaction before invoking it.
 * Not a route, public handle, or substitute for a module authorization check.
 */
export async function readPrivateProofAttachment(executor:ProofReader,proof:ProofScope){
  if(![proof.tenantId,proof.moduleId,proof.attachmentId].every(v=>bounded(v,36))||
    !bounded(proof.objectType,80)||!bounded(proof.objectId,128)||
    !Number.isInteger(proof.version)||proof.version<1||proof.version>2_147_483_647||
    !/^[a-f0-9]{64}$/.test(proof.sha256))return null;
  const {rows}=await executor.execute(sql`
    SELECT blob.content, file.size_bytes, file.detected_mime_type
    FROM shared_attachments file
    JOIN shared_attachment_blobs blob
      ON blob.tenant_id=file.tenant_id AND blob.attachment_id=file.id
    WHERE file.tenant_id=${proof.tenantId} AND file.module_id=${proof.moduleId}
      AND file.object_type=${proof.objectType} AND file.object_id=${proof.objectId}
      AND file.id=${proof.attachmentId} AND file.version=${proof.version} AND file.sha256=${proof.sha256}
      AND file.scan_status='clean' AND file.deleted_at IS NULL AND file.blob_purged_at IS NULL
      AND file.retention_until > statement_timestamp()
      AND file.detected_mime_type IN ('image/jpeg','image/png','application/pdf')
      AND blob.content_length=file.size_bytes AND octet_length(blob.content)=file.size_bytes
    LIMIT 1
  `);
  if(rows.length!==1)return null;
  const row=rows[0];
  const size=Number(row.size_bytes);
  if(!Buffer.isBuffer(row.content)||!Number.isSafeInteger(size)||size<1||size>25*1024*1024||
    row.content.length!==size||typeof row.detected_mime_type!=='string'||!supported.has(row.detected_mime_type)||
    createHash('sha256').update(row.content).digest('hex')!==proof.sha256)return null;
  return {content:row.content,mimeType:row.detected_mime_type};
}
