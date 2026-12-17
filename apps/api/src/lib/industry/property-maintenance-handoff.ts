import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Source={case_id:string;unit_id:string;status:'under_review'|'closed';version:number};
type Handoff={handoff_id:string;case_id:string;unit_id:string|null;source_version:number;source_digest:string;replaces_id:string|null;title:string;scope:string;
  due_on:string;assignee_id:string|null;author_id:string|null;state:'routed'|'evidence_recorded'|'accepted'|'superseded';evidence_ref:string|null;
  evidence_note:string|null;evidence_at:Date|null;outcome_note:string|null;outcome_at:Date|null;outcome_hash:string|null};
type Open={caseId:string;sourceVersion:number;sourceDigest:string;replacesId:string|null;title:string;scope:string;dueOn:string;assigneeId:string};
type Correction={snapshotDigest:string;scope:string;dueOn:string;reason:string};
const fields='handoff_id,case_id,unit_id,source_version,source_digest,replaces_id,title,scope,due_on::text,assignee_id,author_id,state,evidence_ref,evidence_note,evidence_at,outcome_note,outcome_at,outcome_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const sourceDigest=(s:Source)=>hash([s.case_id,s.unit_id,s.status,s.version]);
const snapshot=(r:Handoff)=>hash([r.handoff_id,r.case_id,r.unit_id,r.source_version,r.source_digest,r.replaces_id,r.title,r.scope,r.due_on,
  r.assignee_id,r.evidence_ref,r.evidence_note,r.evidence_at?.toISOString()??null]);
const normalizeText=(value:string)=>value.trim().replace(/\s+/g,' ').toLowerCase();
const correctionHash=(tenantId:string,r:Handoff,reason:string,scope:string,dueOn:string)=>hash([
  'hoa-maintenance-evidence-return-v1',tenantId,r.handoff_id,snapshot(r),r.author_id,reason,scope,dueOn,
]);
const isCorrection=(tenantId:string,prior:Handoff,successor:Handoff)=>prior.state==='superseded'&&!!prior.evidence_at&&!!prior.outcome_note&&
  successor.replaces_id===prior.handoff_id&&successor.case_id===prior.case_id&&successor.unit_id===prior.unit_id&&
  successor.source_version===prior.source_version&&successor.source_digest===prior.source_digest&&successor.title===prior.title&&
  successor.assignee_id===prior.assignee_id&&successor.author_id===prior.author_id&&
  prior.outcome_hash===correctionHash(tenantId,prior,prior.outcome_note,successor.scope,successor.due_on);
const metadata=(r:Handoff)=>({id:r.handoff_id,caseId:r.case_id,unitId:r.unit_id,sourceVersion:r.source_version,
  replacesId:r.replaces_id,title:r.title,dueOn:r.due_on,state:r.state});
const present=(r:Handoff)=>({...metadata(r),sourceDigest:r.source_digest,scope:r.scope,snapshotDigest:snapshot(r),evidenceRef:r.evidence_ref,
  evidenceNote:r.evidence_note,evidenceAt:r.evidence_at,outcomeNote:r.outcome_note,outcomeAt:r.outcome_at,outcomeHash:r.outcome_hash});

export async function applyPropertyMaintenanceHandoffSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_maintenance_handoffs(
      tenant_id varchar(36) NOT NULL,
      handoff_id uuid NOT NULL,
      case_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      source_version integer NOT NULL CHECK(source_version>0),
      source_digest varchar(64) NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
      replaces_id uuid,
      title text NOT NULL CHECK(char_length(title) BETWEEN 4 AND 120),
      scope text NOT NULL CHECK(char_length(scope) BETWEEN 8 AND 600),
      due_on date NOT NULL,
      assignee_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      state text NOT NULL DEFAULT 'routed',
      evidence_ref text,
      evidence_note text,
      evidence_at timestamptz,
      outcome_note text,
      outcome_at timestamptz,
      outcome_hash varchar(64),
      PRIMARY KEY(tenant_id,handoff_id),
      CONSTRAINT hoa_maintenance_handoff_source_fk FOREIGN KEY(tenant_id,case_id) REFERENCES hoa_private_cases(tenant_id,case_id) ON DELETE CASCADE,
      CONSTRAINT hoa_maintenance_handoff_previous_fk FOREIGN KEY(tenant_id,replaces_id) REFERENCES hoa_maintenance_handoffs(tenant_id,handoff_id),
      CONSTRAINT hoa_maintenance_handoff_previous_once UNIQUE(tenant_id,replaces_id),
      CONSTRAINT hoa_maintenance_handoff_officers_distinct CHECK(author_id IS NULL OR assignee_id IS NULL OR author_id<>assignee_id),
      CONSTRAINT hoa_maintenance_handoff_evidence CHECK(
        (evidence_at IS NULL AND evidence_ref IS NULL AND evidence_note IS NULL)
        OR (evidence_at IS NOT NULL AND evidence_ref IS NOT NULL AND char_length(evidence_ref) BETWEEN 4 AND 100
          AND evidence_note IS NOT NULL AND char_length(evidence_note) BETWEEN 8 AND 600)),
      CONSTRAINT hoa_maintenance_handoff_state CHECK(
        (state='routed' AND evidence_at IS NULL AND outcome_at IS NULL AND outcome_hash IS NULL AND outcome_note IS NULL)
        OR (state='evidence_recorded' AND evidence_at IS NOT NULL AND outcome_at IS NULL AND outcome_hash IS NULL AND outcome_note IS NULL)
        OR ((state='accepted' AND evidence_at IS NOT NULL OR state='superseded') AND outcome_at IS NOT NULL
          AND outcome_hash IS NOT NULL AND outcome_hash ~ '^[a-f0-9]{64}$' AND outcome_note IS NOT NULL AND char_length(outcome_note) BETWEEN 8 AND 600))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_maintenance_handoff_root ON hoa_maintenance_handoffs(tenant_id,case_id) WHERE replaces_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_maintenance_handoff_active ON hoa_maintenance_handoffs(tenant_id,case_id) WHERE state IN ('routed','evidence_recorded');
  `);
}
export async function verifyPropertyMaintenanceHandoffSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_maintenance_handoffs_pkey','p',NULL),('hoa_maintenance_handoff_source_fk','f','c'),
        ('hoa_maintenance_handoff_previous_fk','f','a'),('hoa_maintenance_handoff_previous_once','u',NULL),
        ('hoa_maintenance_handoffs_unit_id_fkey','f','n'),('hoa_maintenance_handoffs_assignee_id_fkey','f','n'),
        ('hoa_maintenance_handoff_officers_distinct','c',NULL),('hoa_maintenance_handoff_evidence','c',NULL),('hoa_maintenance_handoff_state','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_maintenance_handoffs') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND (SELECT count(*)=2 FROM pg_index WHERE indexrelid IN(to_regclass('idx_hoa_maintenance_handoff_root'),to_regclass('idx_hoa_maintenance_handoff_active'))
      AND indrelid=to_regclass('hoa_maintenance_handoffs') AND indisunique AND indisvalid AND indisready) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA maintenance handoff schema incomplete');
}
export function propertyMaintenanceHandoffService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function source(db:Query,tenant:string,id:string){
    const result=await db.query<Source>(`
      SELECT c.case_id,c.unit_id,c.status,c.version FROM hoa_private_cases c
      JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id AND u.module_slug='hoa-property-management'
        AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
      WHERE c.tenant_id=$1 AND c.case_id=$2 AND c.status IN ('under_review','closed') AND c.reviewer_id IS NOT NULL
      FOR SHARE OF c,u
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function officer(db:Query,tenant:string,id:string){
    const current=await db.query(`
      SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=$2) FOR SHARE OF m,u
    `,[tenant,id]);
    return current.rows.length===1;
  }
  async function record(db:Query,tenant:string,id:string,mode:'read'|'write'|'plain'='read'){
    const rows=await db.query<Handoff>(`
      SELECT ${fields} FROM hoa_maintenance_handoffs WHERE tenant_id=$1 AND handoff_id=$2
      ${mode==='read'?'FOR SHARE':mode==='write'?'FOR UPDATE':''}
    `,[tenant,id]);
    return rows.rows[0]??null;
  }
  async function replacement(db:Query,tenant:string,id:string){
    const result=await db.query<Handoff>(`SELECT ${fields} FROM hoa_maintenance_handoffs WHERE tenant_id=$1 AND replaces_id=$2`,[tenant,id]);
    return result.rows[0]??null;
  }
  const utcToday=async(db:Query)=>(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0].today;
  async function isCurrent(db:Query,tenant:string,r:Handoff){
    const now=await source(db,tenant,r.case_id);
    return Boolean(now&&r.unit_id===now.unit_id&&r.source_version===now.version&&sourceDigest(now)===r.source_digest);
  }
  return{
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const asOfficer=await officer(db,actor.tenantId,actor.userId);
        const candidates=await db.query<Source & {unit_name:string}>(`
          SELECT c.case_id,c.unit_id,c.status,c.version,concat_ws(' · ',u.data->>'propertyName',u.data->>'unitCode') AS unit_name
          FROM hoa_private_cases c JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id
            AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
          WHERE c.tenant_id=$1 AND c.status IN ('under_review','closed') AND c.reviewer_id IS NOT NULL
          ORDER BY c.created_at DESC,c.case_id LIMIT 100
        `,[actor.tenantId]);
        const queue=await db.query<Handoff & {timing:string}>(`
          SELECT ${fields},CASE WHEN state IN ('accepted','superseded') THEN state WHEN due_on<(now() AT TIME ZONE 'UTC')::date THEN 'overdue'
            WHEN due_on=(now() AT TIME ZONE 'UTC')::date THEN 'due' ELSE 'scheduled' END AS timing
          FROM hoa_maintenance_handoffs WHERE tenant_id=$1 AND (author_id=$2 OR ($3 AND assignee_id=$2))
          ORDER BY (state IN ('accepted','superseded')),due_on,handoff_id LIMIT 100
        `,[actor.tenantId,actor.userId,asOfficer]);
        const officers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL AND u.id<>$2
            AND NOT EXISTS (SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        return {sources:candidates.rows.map(s=>({id:s.case_id,unitId:s.unit_id,unitName:s.unit_name,status:s.status,
          version:s.version,digest:sourceDigest(s)})),queue:queue.rows.map(r=>({...metadata(r),timing:r.timing,yourRole:r.author_id===actor.userId?'author':'assigned'})),officers:officers.rows};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id);
        if(!r)throw missing();
        const isAuthor=r.author_id===actor.userId,isAssignee=r.assignee_id===actor.userId&&await officer(db,actor.tenantId,actor.userId);
        if(!isAuthor&&!isAssignee)throw missing();
        const sourceCurrent=await isCurrent(db,actor.tenantId,r);
        const next=r.state==='superseded'?await replacement(db,actor.tenantId,r.handoff_id):null;
        const prior=r.replaces_id?await record(db,actor.tenantId,r.replaces_id,'plain'):null;
        const canReturnForCorrection=Boolean(isAuthor&&sourceCurrent&&r.state==='evidence_recorded'&&r.assignee_id&&
          await officer(db,actor.tenantId,r.assignee_id));
        return {handoff:present(r),sourceCurrent,canRecord:isAssignee&&sourceCurrent&&r.state==='routed',
          canAccept:isAuthor&&sourceCurrent&&r.state==='evidence_recorded',canReturnForCorrection,
          ...(canReturnForCorrection?{correctionEarliestDue:await utcToday(db)}:{}),
          ...(next&&isCorrection(actor.tenantId,r,next)?{correctedSuccessor:{id:next.handoff_id,dueOn:next.due_on}}:{}),
          ...(prior&&isCorrection(actor.tenantId,prior,r)?{returnedFrom:{id:prior.handoff_id,reason:prior.outcome_note}}:{}),
          canSupersede:isAuthor&&(r.state==='routed'||r.state==='evidence_recorded'),canReplace:isAuthor&&r.state==='superseded'&&!next};
      });
    },
    open(actor:PropertyActor,id:string,input:Open){
      return managed(actor,async db=>{
        const exact=(r:Handoff)=>r.author_id===actor.userId&&r.case_id===input.caseId&&r.source_version===input.sourceVersion
          &&r.source_digest===input.sourceDigest&&r.replaces_id===input.replacesId&&r.title===input.title&&r.scope===input.scope
          &&r.assignee_id===input.assigneeId&&r.due_on===input.dueOn;
        const before=await record(db,actor.tenantId,id,'plain');
        if(before){if(!exact(before))throw conflict();return {created:false,handoff:metadata(before)};}
        const s=await source(db,actor.tenantId,input.caseId);
        if(!s||s.version!==input.sourceVersion||sourceDigest(s)!==input.sourceDigest||actor.userId===input.assigneeId
          ||!await officer(db,actor.tenantId,input.assigneeId))throw conflict();
        if(input.replacesId){
          const chosen=await record(db,actor.tenantId,input.replacesId,'plain');
          if(!chosen||chosen.case_id!==s.case_id||chosen.unit_id!==s.unit_id||chosen.state!=='superseded'||chosen.author_id!==actor.userId)throw conflict();
        }
        const active=await db.query(`SELECT 1 FROM hoa_maintenance_handoffs WHERE tenant_id=$1 AND case_id=$2 AND state IN ('routed','evidence_recorded')`,
          [actor.tenantId,s.case_id]);
        if(active.rows.length){
          const matching=await record(db,actor.tenantId,id,'plain');
          if(matching&&exact(matching))return {created:false,handoff:metadata(matching)};
          throw conflict();
        }
        const saved=await db.query<Handoff>(`
          INSERT INTO hoa_maintenance_handoffs(tenant_id,handoff_id,case_id,unit_id,source_version,source_digest,replaces_id,title,scope,due_on,assignee_id,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,s.case_id,s.unit_id,s.version,input.sourceDigest,input.replacesId,input.title,input.scope,input.dueOn,input.assigneeId,actor.userId]);
        if(saved.rows[0])return {created:true,handoff:metadata(saved.rows[0])};
        const raced=await record(db,actor.tenantId,id,'plain');
        if(!raced||!exact(raced))throw conflict();
        return {created:false,handoff:metadata(raced)};
      });
    },
    evidence(actor:PropertyActor,id:string,reference:string,note:string){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.assignee_id!==actor.userId||!await officer(db,actor.tenantId,actor.userId))throw missing();
        if(r.evidence_at){
          if(r.evidence_ref!==reference||r.evidence_note!==note)throw conflict();
          return present(r);
        }
        if(r.state!=='routed'||!await isCurrent(db,actor.tenantId,r))throw conflict();
        const prior=r.replaces_id?await record(db,actor.tenantId,r.replaces_id,'plain'):null;
        if(prior&&isCorrection(actor.tenantId,prior,r)){
          // A return asks for a fresh field check, not a copy of any earlier proof on this concern.
          const references=await db.query<{evidence_ref:string}>(`
            SELECT evidence_ref FROM hoa_maintenance_handoffs
            WHERE tenant_id=$1 AND case_id=$2 AND handoff_id<>$3 AND evidence_ref IS NOT NULL
          `,[actor.tenantId,r.case_id,r.handoff_id]);
          if(references.rows.some(row=>normalizeText(row.evidence_ref)===normalizeText(reference)))throw conflict();
        }
        const saved=await db.query<Handoff>(`
          UPDATE hoa_maintenance_handoffs SET state='evidence_recorded',evidence_ref=$3,evidence_note=$4,evidence_at=now()
          WHERE tenant_id=$1 AND handoff_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,reference,note]);
        return present(saved.rows[0]);
      });
    },
    returnForCorrection(actor:PropertyActor,id:string,input:Correction){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId)throw missing();
        if(snapshot(r)!==input.snapshotDigest||!r.unit_id||!r.evidence_at||!r.assignee_id||
          !await isCurrent(db,actor.tenantId,r)||!await officer(db,actor.tenantId,r.assignee_id))throw conflict();
        const seal=correctionHash(actor.tenantId,r,input.reason,input.scope,input.dueOn);
        if(r.state==='superseded'){
          const saved=await replacement(db,actor.tenantId,id);
          if(!saved||r.outcome_hash!==seal||!isCorrection(actor.tenantId,r,saved))throw conflict();
          return {created:false,handoff:metadata(saved)};
        }
        if(r.state!=='evidence_recorded'||normalizeText(r.scope)===normalizeText(input.scope)||input.dueOn<await utcToday(db))throw conflict();
        // Release the old active slot and insert the unique replacement in the same transaction.
        // A concurrent accept or retry serializes on the original handoff row; failures roll both writes back.
        await db.query(`
          UPDATE hoa_maintenance_handoffs SET state='superseded',outcome_note=$3,outcome_at=now(),outcome_hash=$4
          WHERE tenant_id=$1 AND handoff_id=$2
        `,[actor.tenantId,id,input.reason,seal]);
        const saved=await db.query<Handoff>(`
          INSERT INTO hoa_maintenance_handoffs(tenant_id,handoff_id,case_id,unit_id,source_version,source_digest,replaces_id,title,scope,due_on,assignee_id,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) RETURNING ${fields}
        `,[actor.tenantId,randomUUID(),r.case_id,r.unit_id,r.source_version,r.source_digest,r.handoff_id,r.title,input.scope,input.dueOn,r.assignee_id,actor.userId]);
        return {created:true,handoff:metadata(saved.rows[0])};
      });
    },
    finish(actor:PropertyActor,id:string,expected:string,outcome:'accepted'|'superseded',note:string){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId)throw missing();
        if(snapshot(r)!==expected)throw conflict();
        if(r.state===outcome){
          if(r.outcome_note!==note)throw conflict();
          return present(r);
        }
        if(r.state==='accepted'||r.state==='superseded'||
          (outcome==='accepted'&&(r.state!=='evidence_recorded'||!await isCurrent(db,actor.tenantId,r))))throw conflict();
        const saved=await db.query<Handoff>(`
          UPDATE hoa_maintenance_handoffs SET state=$3,outcome_note=$4,outcome_at=now(),outcome_hash=$5
          WHERE tenant_id=$1 AND handoff_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,outcome,note,hash([expected,outcome,note])]);
        return present(saved.rows[0]);
      });
    },
  };
}
