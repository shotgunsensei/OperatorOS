import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db,databasePool} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,modules} from '../../schema.js';
import {
  createAttachmentWithOutcome,detectAttachmentMimeType,getAttachmentContent,getAttachmentServiceStatus,getMaxAttachmentBytes,getAttachmentStorageAdapter,softDeleteAttachment,
} from '../shared-attachments.js';

const slug='permit-warranty';
const objectType='permit_private_correction_evidence_staging_v1';
const MIB=1024*1024;
export const PERMIT_EVIDENCE_MAX_BYTES=5*MIB;
const maxJobBytes=24*MIB;
const maxFiles=12;
const formats={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'} as const;
export type PermitEvidenceMime=keyof typeof formats;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export type PermitEvidenceScope={tenantId:string;projectId:string;correctionId:string;actorId:string;manager:boolean};
type StageRow={id:string;original_name:string;detected_mime_type:PermitEvidenceMime;size_bytes:string|number;sha256:string;
  scan_status:string;version:number;created_at:Date|string;created_by_user_id:string};
export class PermitEvidenceStageError extends Error{
  constructor(readonly status:400|403|404|409|413|503,message:string){super(message);}
}
const missing=()=>new PermitEvidenceStageError(404,'Private correction or evidence file not found.');
const denied=()=>new PermitEvidenceStageError(403,'Only the assigned field worker can attach evidence to this correction.');
const invalid=(message:string)=>new PermitEvidenceStageError(400,message);
const limit=()=>new PermitEvidenceStageError(413,'This file or job exceeds the staged private evidence size limit.');
const notReady=()=>new PermitEvidenceStageError(409,'This evidence has not passed the file safety check.');
const digested=(content:Buffer)=>createHash('sha256').update(content).digest('hex');

/** A test-only surface, including when test environment variables get inherited by an unrelated runtime. */
export function assertPermitEvidenceStaging(){
  if(process.env.NODE_ENV!=='test'||process.env.APP_ENV==='production'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1')throw missing();
  try{
    const url=new URL(databasePool.options.connectionString??'');
    const dbName=decodeURIComponent(url.pathname.slice(1));
    if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||
      !!url.search||!!url.hash||!/(?:^|[_-])(?:test|phase21|ci|disposable)(?:[_-]|$)/i.test(dbName))throw missing();
  }catch{throw missing();}
}
const lock=(tx:Tx,s:PermitEvidenceScope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function display(row:StageRow){
  const {id,original_name,detected_mime_type,size_bytes,sha256,scan_status,version}=row;
  return {id,fileName:original_name,mime:detected_mime_type,sizeBytes:Number(size_bytes),sha256,scanStatus:scan_status,version};
}
export function decodePermitEvidence(input:{fileName:string;mime:PermitEvidenceMime;contentBase64:string}) {
  // Do not accept an ambiguous path, control character, or active extension.
  const name=input.fileName.trim();
  const extension=name.split('.').at(-1)?.toLowerCase();
  if(!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,118}\.[A-Za-z0-9]{2,4}$/.test(name)||
     (extension!==formats[input.mime]&&!(input.mime==='image/jpeg'&&extension==='jpeg'))) {
    throw invalid('Choose a simple PDF, JPG or PNG filename matching the file type.');
  }
  const raw=input.contentBase64,max=Math.min(PERMIT_EVIDENCE_MAX_BYTES,getMaxAttachmentBytes());
  if(raw.length>4*Math.ceil(max/3))throw limit();
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)||raw.length%4!==0)throw invalid('The upload is not valid Base64.');
  const bytes=Buffer.from(raw,'base64');
  if(!bytes.length||bytes.length>max)throw limit();
  if(bytes.toString('base64')!==raw)throw invalid('The upload does not use canonical Base64.');
  try{if(detectAttachmentMimeType(bytes,input.mime)!==input.mime)throw invalid('The file signature does not match its selected type.');}
  catch{throw invalid('The file signature does not match its selected type.');}
  const hasEnding=input.mime==='application/pdf'?
    /^%PDF-[1-2]\.[0-9](?:\r\n|\r|\n)/.test(bytes.subarray(0,12).toString('latin1'))&&/%%EOF[\r\n\t ]*$/.test(bytes.subarray(-128).toString('latin1')):
    input.mime==='image/jpeg'?bytes.length>=4&&bytes[bytes.length-2]===0xff&&bytes[bytes.length-1]===0xd9:
    bytes.length>=45&&bytes.subarray(12,16).toString('ascii')==='IHDR'&&
      bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex'));
  if(!hasEnding)throw invalid('The PDF or image is incomplete or has trailing data.');
  return {fileName:name,mime:input.mime,bytes,sha256:digested(bytes)};
}
export async function authorizeStagedPermitCorrection(tx:Tx,s:PermitEvidenceScope,write=false,expectedCorrectionVersion?:number){
  const project=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId),isNull(items.deletedAt))).limit(1);
  if(!project.length)throw missing();
  const [assigned]=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,'construction_inspection_correction_v1'),eq(items.id,s.correctionId),isNull(items.deletedAt),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!assigned||(!s.manager&&assigned.data.assigneeId!==s.actorId))throw missing();
  if(write&&(assigned.data.assigneeId!==s.actorId||assigned.status!=='assigned'))throw denied();
  if(expectedCorrectionVersion!==undefined&&assigned.version!==expectedCorrectionVersion)
    throw new PermitEvidenceStageError(409,'Reload the current assigned correction. No bytes were stored.');
  const [module]=await tx.select({id:modules.id}).from(modules).where(eq(modules.slug,slug)).limit(1);
  if(!module)throw missing();
  return module.id;
}
async function audit(tx:Tx,s:PermitEvidenceScope,id:string,action:string){
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:objectType,entityId:id,
    action:'permit_evidence_staging_'+action,metadata:{projectId:s.projectId,correctionId:s.correctionId}});
}
export async function listStagedPermitEvidence(s:PermitEvidenceScope){
  assertPermitEvidenceStaging();
  return db.transaction(async tx=>{
    const moduleId=await authorizeStagedPermitCorrection(tx,s);
    const rows=await tx.execute<StageRow>(sql`
      SELECT id,original_name,detected_mime_type,size_bytes,sha256,scan_status,version,created_at,created_by_user_id
      FROM shared_attachments WHERE tenant_id=${s.tenantId} AND module_id=${moduleId}
        AND object_type=${objectType} AND object_id=${s.correctionId} AND deleted_at IS NULL
      ORDER BY created_at DESC,id LIMIT ${maxFiles}`);
    return rows.rows.map(display);
  });
}
export async function putStagedPermitEvidence(s:PermitEvidenceScope,input:{fileName:string;mime:PermitEvidenceMime;contentBase64:string}){
  assertPermitEvidenceStaging();
  return db.transaction(async tx=>{
    await lock(tx,s);
    const moduleId=await authorizeStagedPermitCorrection(tx,s,true);
    if(!getAttachmentServiceStatus().scanner.configured)
      throw new PermitEvidenceStageError(503,'Private evidence upload requires a configured file safety check.');
    const file=decodePermitEvidence(input);
    // Compare digests only inside a single correction. No other job or worker can learn of a match.
    const existing=await tx.execute<StageRow>(sql`
      SELECT id,original_name,detected_mime_type,size_bytes,sha256,scan_status,version,created_at,created_by_user_id
      FROM shared_attachments WHERE tenant_id=${s.tenantId} AND module_id=${moduleId}
        AND object_type=${objectType} AND object_id=${s.correctionId} AND deleted_at IS NULL AND sha256=${file.sha256}
      LIMIT 1`);
    if(existing.rows[0])return {file:display(existing.rows[0]),replayed:true};
    const counts=await tx.execute<{count:number;bytes:string}>(sql`
      SELECT COUNT(*)::int AS count,COALESCE(SUM(a.size_bytes),0)::text AS bytes
      FROM shared_attachments a
      JOIN module_workflow_items correction ON correction.id=a.object_id AND correction.tenant_id=a.tenant_id
      WHERE a.tenant_id=${s.tenantId} AND a.module_id=${moduleId} AND a.object_type=${objectType}
        AND a.blob_purged_at IS NULL AND correction.item_type='construction_inspection_correction_v1'
        AND correction.module_slug=${slug} AND correction.data->>'projectId'=${s.projectId}`);
    const used=counts.rows[0];
    if(used&&(used.count>=maxFiles||Number(used.bytes)+file.bytes.length>maxJobBytes))throw limit();
    const result=await createAttachmentWithOutcome({tenantId:s.tenantId,moduleId,objectType,objectId:s.correctionId,
      originalName:file.fileName,declaredMimeType:file.mime,content:file.bytes,createdByUserId:s.actorId},tx);
    const attachment=result.attachment as unknown as StageRow;
    await audit(tx,s,attachment.id,'stored');
    return {file:display(attachment),replayed:false};
  });
}
export async function readStagedPermitEvidence(s:PermitEvidenceScope,id:string){
  assertPermitEvidenceStaging();
  return db.transaction(async tx=>{
    await lock(tx,s);
    const moduleId=await authorizeStagedPermitCorrection(tx,s);
    const rows=await tx.execute<Pick<StageRow,'id'|'scan_status'|'sha256'|'size_bytes'>>(sql`
      SELECT id,scan_status,sha256,size_bytes FROM shared_attachments
      WHERE id=${id} AND tenant_id=${s.tenantId} AND module_id=${moduleId}
        AND object_type=${objectType} AND object_id=${s.correctionId} AND deleted_at IS NULL FOR UPDATE`);
    const retained=rows.rows[0];
    if(!retained)throw missing();
    if(retained.scan_status!=='clean')throw notReady();
    const file=await getAttachmentContent({attachmentId:id,tenantId:s.tenantId,moduleId,objectType,objectId:s.correctionId},tx);
    if(!file||file.content.length!==Number(retained.size_bytes)||digested(file.content)!==retained.sha256||
      typeof file.metadata.detected_mime_type!=='string'||!Object.hasOwn(formats,file.metadata.detected_mime_type)||
      detectAttachmentMimeType(file.content)!==file.metadata.detected_mime_type)
      throw notReady();
    return {bytes:file.content,mime:String(file.metadata.detected_mime_type),fileName:String(file.metadata.original_name),sha256:retained.sha256};
  });
}
export async function removeStagedPermitEvidence(s:PermitEvidenceScope,id:string,expectedVersion:number){
  assertPermitEvidenceStaging();
  if(!s.manager)throw new PermitEvidenceStageError(403,'Only a manager may remove stored test evidence.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const moduleId=await authorizeStagedPermitCorrection(tx,s);
    const result=await softDeleteAttachment({attachmentId:id,tenantId:s.tenantId,moduleId,objectType,objectId:s.correctionId,
      version:expectedVersion,deletedByUserId:s.actorId,retentionUntil:new Date()},tx);
    if(!result)throw missing();
    await getAttachmentStorageAdapter().purge({tenantId:s.tenantId,attachmentId:id},tx);
    await tx.execute(sql`UPDATE shared_attachments SET blob_purged_at=NOW() WHERE id=${id} AND tenant_id=${s.tenantId}
      AND module_id=${moduleId} AND object_type=${objectType} AND object_id=${s.correctionId} AND deleted_at IS NOT NULL`);
    await audit(tx,s,id,'removed');
    return {removed:true};
  });
}
