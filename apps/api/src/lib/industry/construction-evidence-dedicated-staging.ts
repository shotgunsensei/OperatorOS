import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {permitReviewedPngMaxBytes,permitReviewedPngName,validatePermitReviewedPng} from './construction-private-review-png.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {
  assertPermitEvidenceStaging,authorizeStagedPermitCorrection,decodePermitEvidence,PermitEvidenceStageError,
  type PermitEvidenceMime,type PermitEvidenceScope,
} from './construction-evidence-staging.js';

const MIB=1024*1024;
const maxFiles=12;
const maxJobBytes=24*MIB;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row={id:string;name:string;mime:PermitEvidenceMime;sha256:string;byte_len:number;version:number};
type Scanner=(file:{bytes:Buffer;mime:PermitEvidenceMime;sha256:string})=>Promise<'clean'|'blocked'|'unavailable'>;
const lock=(tx:Tx,s:PermitEvidenceScope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':permit-warranty'},0))`);
const visible=(s:PermitEvidenceScope)=>sql`tenant_id=${s.tenantId} AND project_id=${s.projectId} AND correction_id=${s.correctionId} AND removed_at IS NULL`;
const unavailable=()=>new PermitEvidenceStageError(503,'The scoped file safety check is unavailable. No bytes were stored.');
const missing=()=>new PermitEvidenceStageError(404,'Private correction or evidence file not found.');
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const asFile=(r:Row)=>({id:r.id,fileName:r.name,mime:r.mime,sizeBytes:r.byte_len,sha256:r.sha256,scanStatus:'clean',version:r.version});

/**
 * Explicit disposable-only setup, called by a signed test. No production
 * bootstrap/migration or generic attachment metadata is touched.
 */
export async function prepareDedicatedEvidenceStaging(){
  assertPermitEvidenceStaging();
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS permit_dedicated_file_meta_staging_v1 (
      id varchar(36) NOT NULL, tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id varchar(36) NOT NULL REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      correction_id varchar(36) NOT NULL REFERENCES module_workflow_items(id) ON DELETE CASCADE,
      name varchar(124) NOT NULL, mime text NOT NULL CHECK(mime IN ('application/pdf','image/jpeg','image/png')),
      sha256 char(64) NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
      byte_len int NOT NULL CHECK(byte_len BETWEEN 1 AND 5242880),
      submitted_by varchar(36) REFERENCES users(id) ON DELETE SET NULL, submitted_at timestamp NOT NULL DEFAULT NOW(),
      removed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL, removed_at timestamp,
      version int NOT NULL DEFAULT 1 CHECK(version>0),
      PRIMARY KEY (tenant_id,id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_permit_staging_private_dedupe ON permit_dedicated_file_meta_staging_v1
      (tenant_id,project_id,correction_id,sha256) WHERE removed_at IS NULL;
    CREATE INDEX IF NOT EXISTS ix_permit_staging_private_scope ON permit_dedicated_file_meta_staging_v1
      (tenant_id,project_id,correction_id,submitted_at) WHERE removed_at IS NULL;
    CREATE TABLE IF NOT EXISTS permit_dedicated_file_bytes_staging_v1 (
      id varchar(36) NOT NULL, tenant_id varchar(36) NOT NULL, content bytea NOT NULL
        CHECK(octet_length(content) BETWEEN 1 AND 5242880),
      PRIMARY KEY (tenant_id,id),
      FOREIGN KEY(tenant_id,id) REFERENCES permit_dedicated_file_meta_staging_v1(tenant_id,id) ON DELETE CASCADE
    );
  `));
}
async function existing(tx:Tx,s:PermitEvidenceScope,sha:string,profileScope:ReturnType<typeof sql>){
  const records=await tx.execute<Row>(sql`
    SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
    WHERE ${visible(s)} AND ${profileScope} AND sha256=${sha} LIMIT 1`);
  return records.rows[0];
}
const annotationKind='construction_private_evidence_annotation_staging_v1';
type AnnotationCommand={requestId:string;expectedFileVersion:number;expectedSha256:string;previousAnnotationId:string|null;text:string};
type AnnotationRow=typeof items.$inferSelect;
const annotationScope=(s:PermitEvidenceScope,id:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,'permit-warranty'),
  eq(items.itemType,annotationKind),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'correctionId'=${s.correctionId}`,sql`${items.data}->>'fileId'=${id}`);
async function readVerifiedFile(tx:Tx,s:PermitEvidenceScope,id:string,profileScope:ReturnType<typeof sql>){
        const selected=await tx.execute<Row>(sql`
          SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
          WHERE ${visible(s)} AND ${profileScope} AND id=${id} FOR UPDATE`);
        const row=selected.rows[0];
        if(!row)throw missing();
        const stored=await tx.execute<{content:Buffer}>(sql`
          SELECT content FROM permit_dedicated_file_bytes_staging_v1 WHERE tenant_id=${s.tenantId} AND id=${row.id}`);
        const bytes=stored.rows[0]?.content;
        if(!Buffer.isBuffer(bytes)||bytes.length!==row.byte_len||digest(bytes)!==row.sha256)
          throw new PermitEvidenceStageError(409,'The scoped evidence integrity check failed.');
        const verified=decodePermitEvidence({fileName:row.name,mime:row.mime,contentBase64:bytes.toString('base64')});
        return {fileName:verified.fileName,mime:verified.mime,bytes,sha256:row.sha256,version:row.version};

}
function renderAnnotation(r:AnnotationRow){
  const {payload,annotationSha256}=r.data;
  if(typeof payload!=='string'||typeof annotationSha256!=='string'||digest(Buffer.from(payload))!==annotationSha256)
    throw new PermitEvidenceStageError(409,'The scoped annotation integrity check failed.');
  const data=JSON.parse(payload);
  if(data?.edition!==r.data.edition||data?.recordedAt!==r.createdAt.toISOString()||data?.actorId!==r.createdByUserId||data?.projectId!==r.data.projectId||data?.correctionId!==r.data.correctionId||data?.fileId!==r.data.fileId)
    throw new PermitEvidenceStageError(409,'The scoped annotation integrity check failed.');
  return {...data,id:r.id,recordedAt:r.createdAt.toISOString(),annotationSha256};
}
function verifiedAnnotations(rows:AnnotationRow[],file:{sha256:string;version:number}){
  const annotations=rows.map(renderAnnotation);
  for(const [index,current] of annotations.entries()){
    const prior=annotations[index+1];
    if(current.fileSha256!==file.sha256||current.fileVersion!==file.version||
      current.edition!==(prior?.edition??0)+1||current.previousAnnotationId!==(prior?.id??null)||
      current.previousAnnotationSha256!==(prior?.annotationSha256??null))
      throw new PermitEvidenceStageError(409,'An annotation does not belong to this exact verified file or chain.');
  }
  return annotations;
}
async function annotationRows(tx:Tx,s:PermitEvidenceScope,id:string){
  const rows=await tx.select().from(items).where(annotationScope(s,id)).orderBy(desc(sql`(${items.data}->>'edition')::integer`),desc(items.id)).limit(21);
  if(rows.length>20)throw new PermitEvidenceStageError(409,'This exact file exceeds the test annotation history limit.');
  return rows;
}
const strictMime=(mode:string)=>mode==='strict_single_png';
const pilotCheck=(file:{fileName:string;mime:PermitEvidenceMime;bytes:Buffer})=>{
  if(file.fileName!==permitReviewedPngName||file.mime!=='image/png'||file.bytes.length>permitReviewedPngMaxBytes)
    throw new PermitEvidenceStageError(400,'The strict pilot permits one bounded PNG with the neutral evidence name.');
  try{validatePermitReviewedPng(file.bytes);}catch{throw new PermitEvidenceStageError(400,'The PNG did not pass the strict content bounds. No image was stored.');}
};
export function dedicatedPermitEvidenceStaging(scan:Scanner,options:{profile?:'strict_single_png'}={}){
  assertPermitEvidenceStaging();
  const profile=options.profile??'standard_disposable';
  const pngOnly=strictMime(profile);
  const profileScope=pngOnly?sql`name=${permitReviewedPngName} AND mime='image/png'`:sql`name<>${permitReviewedPngName}`;
  const authorizeCurrent=async(tx:Tx,s:PermitEvidenceScope,write=false,expectedCorrectionVersion?:number)=>{
    await authorizeStagedPermitCorrection(tx,s,write,expectedCorrectionVersion);
    if(!pngOnly)return;
    const access=await tx.execute(sql`SELECT 1 FROM users actor
      JOIN tenant_users member ON member.user_id=actor.id AND member.tenant_id=${s.tenantId}
      WHERE actor.id=${s.actorId} AND actor.status='active' AND actor.deleted_at IS NULL
      ${write?sql`AND member.role<>'viewer'`:sql``}`);
    if(!access.rows.length)throw missing();
  };
  const getScopedFile=async(tx:Tx,s:PermitEvidenceScope,id:string)=>{
    const file=await readVerifiedFile(tx,s,id,profileScope);
    if(pngOnly)pilotCheck(file);
    return file;
  };
  return {
    profile,
    async list(s:PermitEvidenceScope){
      assertPermitEvidenceStaging();
      return db.transaction(async tx=>{
        await authorizeCurrent(tx,s);
        const rows=await tx.execute<Row>(sql`
          SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
          WHERE ${visible(s)} AND ${profileScope} ORDER BY submitted_at DESC,id LIMIT ${pngOnly?1:maxFiles}`);
        return rows.rows.map(asFile);
      });
    },
    async put(s:PermitEvidenceScope,input:{fileName:string;mime:PermitEvidenceMime;contentBase64:string;expectedSha256?:string;expectedCorrectionVersion?:number}){
      assertPermitEvidenceStaging();
      const expected=pngOnly?input.expectedCorrectionVersion:undefined;
      if(pngOnly&&(typeof expected!=='number'||!Number.isSafeInteger(expected)||expected<1))
        throw new PermitEvidenceStageError(400,'Choose the exact correction version for this upload.');
      // Authorize before parsing/scanning. The second validation under the
      // existing tenant lock protects a revoked/reassigned correction.
      const file=await db.transaction(async tx=>{
        await authorizeCurrent(tx,s,true,expected);
        const decoded=decodePermitEvidence(input);
        if(pngOnly)pilotCheck(decoded);
        else if(decoded.fileName===permitReviewedPngName)throw new PermitEvidenceStageError(400,'Use a nonreserved file name.');
        if(!input.expectedSha256||decoded.sha256!==input.expectedSha256)
          throw new PermitEvidenceStageError(409,'The supplied SHA-256 does not match these bytes. No bytes were stored.');
        return decoded;
      });
      let result:'clean'|'blocked'|'unavailable';
      try{result=await scan(file);}catch{throw unavailable();}
      if(result==='unavailable')throw unavailable();
      if(result!=='clean')throw new PermitEvidenceStageError(409,'The file did not pass the scoped safety check. No bytes were stored.');
      if(digest(file.bytes)!==file.sha256)throw unavailable();
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeCurrent(tx,s,true,expected);
        const prior=await existing(tx,s,file.sha256,profileScope);
        if(prior)return {file:asFile(prior),replayed:true};
        if(pngOnly){
          const [occupied]=(await tx.execute<{id:string}>(sql`SELECT id FROM permit_dedicated_file_meta_staging_v1
            WHERE tenant_id=${s.tenantId} AND project_id=${s.projectId} AND removed_at IS NULL AND ${profileScope} LIMIT 1`)).rows;
          if(occupied)throw new PermitEvidenceStageError(409,'An exact image already occupies this synthetic job pilot; no image was overwritten.');
        }
        const count=await tx.execute<{files:number;bytes:string}>(sql`
          SELECT COUNT(*)::int AS files,COALESCE(SUM(byte_len),0)::text AS bytes FROM permit_dedicated_file_meta_staging_v1
          WHERE tenant_id=${s.tenantId} AND project_id=${s.projectId} AND removed_at IS NULL`);
        const used=count.rows[0];
        if(used&&(used.files>=maxFiles||Number(used.bytes)+file.bytes.length>maxJobBytes))
          throw new PermitEvidenceStageError(413,'This job exceeds its private evidence capacity.');
        const id=randomUUID();
        const saved=await tx.execute<Row>(sql`
          INSERT INTO permit_dedicated_file_meta_staging_v1 (tenant_id,id,project_id,correction_id,name,mime,sha256,byte_len,submitted_by)
          VALUES (${s.tenantId},${id},${s.projectId},${s.correctionId},${file.fileName},${file.mime},${file.sha256},${file.bytes.length},${s.actorId})
          RETURNING id,name,mime,sha256,byte_len,version`);
        await tx.execute(sql`INSERT INTO permit_dedicated_file_bytes_staging_v1(tenant_id,id,content) VALUES (${s.tenantId},${id},${file.bytes})`);
        return {file:asFile(saved.rows[0]),replayed:false};
      });
    },
    async read(s:PermitEvidenceScope,id:string){
      assertPermitEvidenceStaging();
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeCurrent(tx,s);
        const {fileName,mime,bytes,sha256}=await getScopedFile(tx,s,id);
        return {fileName,mime,bytes,sha256};
      });
    },
    async listAnnotations(s:PermitEvidenceScope,id:string){
      assertPermitEvidenceStaging();
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeCurrent(tx,s);
        const file=await getScopedFile(tx,s,id),rows=await annotationRows(tx,s,id);
        return {annotations:verifiedAnnotations(rows,file)};
      });
    },
    async annotate(s:PermitEvidenceScope,id:string,input:AnnotationCommand){
      assertPermitEvidenceStaging();
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeCurrent(tx,s,true);
        const file=await getScopedFile(tx,s,id),rows=await annotationRows(tx,s,id);
        const inputSha256=digest(Buffer.from(JSON.stringify(input)));
        const [older]=verifiedAnnotations(rows,file);
        const last=rows[0],prior=rows.find(r=>r.data.requestId===input.requestId);
        if(file.sha256!==input.expectedSha256||file.version!==input.expectedFileVersion)
          throw new PermitEvidenceStageError(409,'The scoped file changed. Recheck the exact version and checksum.');
        if(prior){
          if(prior.createdByUserId!==s.actorId||prior.data.inputSha256!==inputSha256)
            throw new PermitEvidenceStageError(409,'This annotation request already records different details.');
          return {annotation:renderAnnotation(prior),replayed:true};
        }
        if((last?.id??null)!==input.previousAnnotationId)
          throw new PermitEvidenceStageError(409,'Reload the exact annotation revision before continuing.');
        if(rows.length>=20)throw new PermitEvidenceStageError(409,'This test file reached the immutable annotation limit.');
        if(older?.text===input.text)
          throw new PermitEvidenceStageError(409,'The previous annotation is not compatible or the note is unchanged.');
        const binding={projectId:s.projectId,correctionId:s.correctionId,fileId:id};
        const at=new Date();
        const edition=rows.length+1;
        const payload=JSON.stringify({...binding,actorId:s.actorId,fileSha256:file.sha256,fileVersion:file.version,
          text:input.text,previousAnnotationId:older?.id??null,previousAnnotationSha256:older?.annotationSha256??null,
          edition,recordedAt:at.toISOString()});
        const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:'permit-warranty',itemType:annotationKind,
          title:'Private staging evidence annotation',status:'recorded',createdByUserId:s.actorId,createdAt:at,updatedAt:at,
          data:{...binding,edition,requestId:input.requestId,inputSha256,payload,annotationSha256:digest(Buffer.from(payload))}}).returning();
        await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:annotationKind,entityId:row.id,
          action:'permit_staging_evidence_annotated',metadata:{projectId:s.projectId,correctionId:s.correctionId}});
        return {annotation:renderAnnotation(row),replayed:false};
      });
    },
    async remove(s:PermitEvidenceScope,id:string,expectedVersion:number){
      assertPermitEvidenceStaging();
      if(!s.manager)throw new PermitEvidenceStageError(403,'Only a manager can purge test evidence.');
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeCurrent(tx,s);
        const marked=await tx.execute<{id:string}>(sql`
          UPDATE permit_dedicated_file_meta_staging_v1 SET removed_by=${s.actorId},removed_at=NOW(),version=version+1
          WHERE ${visible(s)} AND ${profileScope} AND id=${id} AND version=${expectedVersion} RETURNING id`);
        if(!marked.rows.length)throw missing();
        await tx.execute(sql`DELETE FROM permit_dedicated_file_bytes_staging_v1 WHERE tenant_id=${s.tenantId} AND id=${marked.rows[0].id}`);
        return {removed:true};
      });
    },
  };
}
