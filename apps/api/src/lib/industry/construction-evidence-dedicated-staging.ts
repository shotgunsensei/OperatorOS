import {createHash,randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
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
async function existing(tx:Tx,s:PermitEvidenceScope,sha:string){
  const records=await tx.execute<Row>(sql`
    SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
    WHERE ${visible(s)} AND sha256=${sha} LIMIT 1`);
  return records.rows[0];
}
export function dedicatedPermitEvidenceStaging(scan:Scanner){
  assertPermitEvidenceStaging();
  return {
    async list(s:PermitEvidenceScope){
      assertPermitEvidenceStaging();
      return db.transaction(async tx=>{
        await authorizeStagedPermitCorrection(tx,s);
        const rows=await tx.execute<Row>(sql`
          SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
          WHERE ${visible(s)} ORDER BY submitted_at DESC,id LIMIT ${maxFiles}`);
        return rows.rows.map(asFile);
      });
    },
    async put(s:PermitEvidenceScope,input:{fileName:string;mime:PermitEvidenceMime;contentBase64:string;expectedSha256?:string}){
      assertPermitEvidenceStaging();
      // Authorize before parsing/scanning. The second validation under the
      // existing tenant lock protects a revoked/reassigned correction.
      const file=await db.transaction(async tx=>{
        await authorizeStagedPermitCorrection(tx,s,true);
        const decoded=decodePermitEvidence(input);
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
        await authorizeStagedPermitCorrection(tx,s,true);
        const prior=await existing(tx,s,file.sha256);
        if(prior)return {file:asFile(prior),replayed:true};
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
        await authorizeStagedPermitCorrection(tx,s);
        const selected=await tx.execute<Row>(sql`
          SELECT id,name,mime,sha256,byte_len,version FROM permit_dedicated_file_meta_staging_v1
          WHERE ${visible(s)} AND id=${id} FOR UPDATE`);
        const row=selected.rows[0];
        if(!row)throw missing();
        const stored=await tx.execute<{content:Buffer}>(sql`
          SELECT content FROM permit_dedicated_file_bytes_staging_v1 WHERE tenant_id=${s.tenantId} AND id=${row.id}`);
        const bytes=stored.rows[0]?.content;
        if(!Buffer.isBuffer(bytes)||bytes.length!==row.byte_len||digest(bytes)!==row.sha256)
          throw new PermitEvidenceStageError(409,'The scoped evidence integrity check failed.');
        const verified=decodePermitEvidence({fileName:row.name,mime:row.mime,contentBase64:bytes.toString('base64')});
        return {fileName:verified.fileName,mime:verified.mime,bytes,sha256:row.sha256};
      });
    },
    async remove(s:PermitEvidenceScope,id:string,expectedVersion:number){
      assertPermitEvidenceStaging();
      if(!s.manager)throw new PermitEvidenceStageError(403,'Only a manager can purge test evidence.');
      return db.transaction(async tx=>{
        await lock(tx,s);
        await authorizeStagedPermitCorrection(tx,s);
        const marked=await tx.execute<{id:string}>(sql`
          UPDATE permit_dedicated_file_meta_staging_v1 SET removed_by=${s.actorId},removed_at=NOW(),version=version+1
          WHERE ${visible(s)} AND id=${id} AND version=${expectedVersion} RETURNING id`);
        if(!marked.rows.length)throw missing();
        await tx.execute(sql`DELETE FROM permit_dedicated_file_bytes_staging_v1 WHERE tenant_id=${s.tenantId} AND id=${marked.rows[0].id}`);
        return {removed:true};
      });
    },
  };
}
