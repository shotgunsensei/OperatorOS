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
type Reschedule={snapshotDigest:string;assigneeId:string;dueOn:string;reason:string};
type Correction={snapshotDigest:string;scope:string;dueOn:string;reason:string;assigneeId?:string};
type Rebase={snapshotDigest:string;sourceVersion:number;sourceDigest:string;scope:string;dueOn:string;assigneeId:string;reason:string};
type ResidentPublicationInput={sourceVersion:number;snapshotDigest:string;reviewDigest:string};
type PublicationCase=Source&{reporter_id:string;reviewer_id:string;public_note:string|null};
const publicationKind='private_hoa_maintenance_resident_update_v1';
const residentUpdate='Management reviewed the internal maintenance evidence. Your report remains under review.';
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
const reassignedCorrectionHash=(tenant:string,r:Handoff,reason:string,scope:string,dueOn:string,assignee:string)=>hash(['hoa-maintenance-evidence-return-reassignment-v1',tenant,r.handoff_id,snapshot(r),r.author_id,reason,scope,dueOn,assignee]);
const isCorrection=(tenantId:string,prior:Handoff,successor:Handoff)=>prior.state==='superseded'&&!!prior.evidence_at&&!!prior.outcome_note&&
  successor.replaces_id===prior.handoff_id&&successor.case_id===prior.case_id&&successor.unit_id===prior.unit_id&&
  successor.source_version===prior.source_version&&successor.source_digest===prior.source_digest&&successor.title===prior.title&&
  successor.author_id===prior.author_id&&!!successor.assignee_id&&
  prior.outcome_hash===(successor.assignee_id===prior.assignee_id?correctionHash(tenantId,prior,prior.outcome_note,successor.scope,successor.due_on):reassignedCorrectionHash(tenantId,prior,prior.outcome_note,successor.scope,successor.due_on,successor.assignee_id));
const rescheduleHash=(tenant:string,r:Handoff,reason:string,assignee:string,dueOn:string)=>hash(['hoa-maintenance-reschedule-v1',tenant,r.handoff_id,snapshot(r),r.author_id,reason,assignee,dueOn]);
const isReschedule=(tenant:string,prior:Handoff,next:Handoff)=>prior.state==='superseded'&&!prior.evidence_at&&!!prior.outcome_note&&!!next.assignee_id&&
  next.replaces_id===prior.handoff_id&&next.case_id===prior.case_id&&next.unit_id===prior.unit_id&&next.source_version===prior.source_version&&
  next.source_digest===prior.source_digest&&next.title===prior.title&&next.scope===prior.scope&&next.author_id===prior.author_id&&
  prior.outcome_hash===rescheduleHash(tenant,prior,prior.outcome_note,next.assignee_id,next.due_on);
const rebaseHash=(tenant:string,r:Handoff,reason:string,next:Pick<Handoff,'source_version'|'source_digest'|'scope'|'due_on'|'assignee_id'>)=>hash([
  'hoa-maintenance-current-source-replacement-v1',tenant,r.handoff_id,snapshot(r),r.author_id,reason,next.source_version,next.source_digest,next.scope,next.due_on,next.assignee_id]);
const isRebase=(tenant:string,prior:Handoff,next:Handoff)=>prior.state==='superseded'&&!!prior.outcome_note&&!!next.assignee_id&&
  next.replaces_id===prior.handoff_id&&next.case_id===prior.case_id&&next.unit_id===prior.unit_id&&next.source_version>prior.source_version&&
  next.title===prior.title&&next.author_id===prior.author_id&&prior.outcome_hash===rebaseHash(tenant,prior,prior.outcome_note,next);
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
  // Only the original handoff author who is ALSO the currently assigned case reviewer
  // can deliberately publish a neutral status. Ordinary internal acceptance stays private.
  async function publicationContext(db:Query,actor:PropertyActor,id:string,write:boolean){
    const [role]=(await db.query<{role:string}>(`SELECT role FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE`,[actor.tenantId,actor.userId])).rows;
    const level=(await db.query<{access_level:string}>(`SELECT a.access_level FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
      WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug='hoa-property-management' AND m.archived_at IS NULL FOR SHARE OF a,m`,[actor.tenantId,actor.userId])).rows;
    if(!role||level.length>1||!(level[0]?.access_level==='manager'||['owner','admin'].includes(role.role)&&(!level.length||level[0].access_level==='user')))throw noManager();
    const r=await record(db,actor.tenantId,id,write?'write':'read');
    if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId||r.state!=='accepted'||!r.unit_id||
      !r.evidence_at||!r.outcome_at||!r.outcome_note||r.outcome_hash!==hash([snapshot(r),'accepted',r.outcome_note]))throw missing();
    const [c]=(await db.query<PublicationCase>(`SELECT case_id,unit_id,status,version,reporter_id,reviewer_id,public_note
      FROM hoa_private_cases WHERE tenant_id=$1 AND case_id=$2 AND reviewer_id=$3 AND reporter_id IS DISTINCT FROM $3
      ${write?'FOR UPDATE':'FOR SHARE'}`,[actor.tenantId,r.case_id,actor.userId])).rows;
    if(!c||c.unit_id!==r.unit_id||!c.reporter_id)throw missing();
    // Recheck the exact reporting resident, their current tenant membership and active unit.
    // Lock all relevant grant rows so revocation cannot race a publication.
    const grants=await db.query<{grant_version:string;membership_id:string;unit_version:number}>(`SELECT g.changed_at::text AS grant_version,m.id AS membership_id,u.version AS unit_version FROM hoa_case_residents g
      JOIN module_workflow_items u ON u.tenant_id=g.tenant_id AND u.id=g.unit_id AND u.module_slug='hoa-property-management'
        AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
      JOIN tenant_users m ON m.tenant_id=g.tenant_id AND m.user_id=g.user_id
      JOIN users person ON person.id=g.user_id AND person.status='active' AND person.deleted_at IS NULL
      WHERE g.tenant_id=$1 AND g.unit_id=$2 AND g.user_id=$3 AND g.active FOR SHARE OF g,u,m,person`,[actor.tenantId,c.unit_id,c.reporter_id]);
    const conflictGrant=await db.query(`SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active FOR SHARE`,
      [actor.tenantId,c.unit_id,actor.userId]);
    if(grants.rows.length!==1||conflictGrant.rows.length)throw missing();
    const digest=hash(['hoa-maintenance-resident-update-v1',actor.tenantId,actor.userId,r.handoff_id,r.source_version]);
    const key=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
    const prior=(await db.query<{status:string;deleted_at:Date|null;created_by_user_id:string|null;data:Record<string,unknown>}>(`
      SELECT status,deleted_at,created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2
        AND module_slug='hoa-property-management' AND item_type=$3`,[actor.tenantId,key,publicationKind])).rows[0];
    if(prior){
      const d=prior.data;
      if(prior.status!=='recorded'||prior.deleted_at||prior.created_by_user_id!==actor.userId||d.handoffId!==r.handoff_id||d.caseId!==r.case_id||
        d.unitId!==c.unit_id||d.sourceVersion!==r.source_version||d.publishedVersion!==r.source_version+1||
        d.snapshotDigest!==snapshot(r)||typeof d.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(d.reviewDigest)||
        typeof d.publicNoteHash!=='string'||!/^[a-f0-9]{64}$/.test(d.publicNoteHash)||c.version<r.source_version+1||
        c.version===r.source_version+1&&hash([c.public_note])!==d.publicNoteHash)throw conflict();
      return {r,c,key,receipt:{state:'published' as const,handoffId:r.handoff_id,caseId:r.case_id,sourceVersion:r.source_version,
        publishedVersion:r.source_version+1,reviewDigest:d.reviewDigest,current:c.version===r.source_version+1}};
    }
    if(c.status!=='under_review'||c.version!==r.source_version||sourceDigest(c)!==r.source_digest||c.version>=2147483646)throw conflict();
    const preview=c.public_note?c.public_note+'\n'+residentUpdate:residentUpdate;
    if(c.public_note?.includes(residentUpdate)||[...preview].length>300)throw conflict();
    const reviewDigest=hash(['hoa-maintenance-resident-publication-review-v1',actor.tenantId,actor.userId,r.handoff_id,
      c.case_id,c.unit_id,c.reporter_id,c.version,grants.rows[0].grant_version,grants.rows[0].membership_id,grants.rows[0].unit_version,
      snapshot(r),r.outcome_hash,c.public_note,preview]);
    return {r,c,key,review:{state:'ready' as const,handoffId:r.handoff_id,caseId:r.case_id,sourceVersion:c.version,
      snapshotDigest:snapshot(r),reviewDigest,preview}};
  }
  return{
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
      residentUpdatePreview(actor:PropertyActor,id:string){
        return managed(actor,async db=>{
          const context=await publicationContext(db,actor,id,false);
          return context.receipt??context.review!;
        });
      },
      publishResidentUpdate(actor:PropertyActor,id:string,input:ResidentPublicationInput){
        return managed(actor,async db=>{
          const ctx=await publicationContext(db,actor,id,true),{r,c,key}=ctx;
          if(input.sourceVersion!==r.source_version||input.snapshotDigest!==snapshot(r))throw conflict();
          if(ctx.receipt){if(input.reviewDigest!==ctx.receipt.reviewDigest)throw conflict();return {created:false,receipt:ctx.receipt};}
          const review=ctx.review!;
          if(input.reviewDigest!==review.reviewDigest)throw conflict();
          const result=await db.query<{version:number}>(`UPDATE hoa_private_cases SET public_note=$3,version=version+1,updated_at=now()
            WHERE tenant_id=$1 AND case_id=$2 AND reviewer_id=$4 AND version=$5 AND status='under_review' RETURNING version`,
            [actor.tenantId,c.case_id,review.preview,actor.userId,c.version]);
          if(result.rows[0]?.version!==c.version+1)throw conflict();
          await db.query(`INSERT INTO hoa_case_audit(tenant_id,actor_id,case_id,unit_id,event,case_version)
            VALUES($1,$2,$3,$4,'review_updated',$5)`,[actor.tenantId,actor.userId,c.case_id,c.unit_id,c.version+1]);
          await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,'hoa-property-management',$4,'Private resident maintenance update receipt','recorded',$5::jsonb)`,[key,actor.tenantId,actor.userId,publicationKind,
            JSON.stringify({handoffId:r.handoff_id,caseId:c.case_id,unitId:c.unit_id,sourceVersion:c.version,publishedVersion:c.version+1,
              snapshotDigest:review.snapshotDigest,reviewDigest:review.reviewDigest,publicNoteHash:hash([review.preview])})]);
          return {created:true,receipt:{state:'published' as const,handoffId:r.handoff_id,caseId:c.case_id,sourceVersion:c.version,
            publishedVersion:c.version+1,reviewDigest:review.reviewDigest,current:true}};
        });
      },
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
        const current=await source(db,actor.tenantId,r.case_id);
        const sourceCurrent=Boolean(current&&r.unit_id===current.unit_id&&r.source_version===current.version&&sourceDigest(current)===r.source_digest);
        const next=r.state==='superseded'?await replacement(db,actor.tenantId,r.handoff_id):null;
        const prior=r.replaces_id?await record(db,actor.tenantId,r.replaces_id,'plain'):null;
        const correctionEligible=Boolean(isAuthor&&sourceCurrent&&r.state==='evidence_recorded'&&r.assignee_id);
        const originalOfficerAvailable=correctionEligible&&await officer(db,actor.tenantId,r.assignee_id!);
        const replacementOfficers=correctionEligible?(await db.query<{id:string;name:string}>(`SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL AND u.id<>$2 AND u.id<>$3 AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id) ORDER BY u.name,u.id LIMIT 100`,[actor.tenantId,actor.userId,r.assignee_id])).rows:[];
        const canReturnForCorrection=correctionEligible&&(originalOfficerAvailable||replacementOfficers.length>0);
        const residentUpdateAvailable=isAuthor&&r.state==='accepted'&&(await db.query(`SELECT 1 FROM hoa_private_cases
          WHERE tenant_id=$1 AND case_id=$2 AND reviewer_id=$3 FOR SHARE`,[actor.tenantId,r.case_id,actor.userId])).rows.length===1;
        return {handoff:{...present(r),...(isAuthor?{assignedOfficerId:r.assignee_id}:{})},sourceCurrent,
          ...(isAuthor&&current?.status==='under_review'&&current.unit_id===r.unit_id&&current.version>r.source_version&&['routed','evidence_recorded'].includes(r.state)?{rebaseSource:{version:current.version,digest:sourceDigest(current),earliestDue:await utcToday(db)}}:{}),
          ...(isAuthor&&next&&isRebase(actor.tenantId,r,next)?{rebasedSuccessor:{id:next.handoff_id,dueOn:next.due_on}}:{}),
          ...(isAuthor&&sourceCurrent&&r.state==='routed'?{canReschedule:true as const,rescheduleEarliestDue:await utcToday(db)}:{}),
          ...(isAuthor&&next&&isReschedule(actor.tenantId,r,next)?{rescheduledSuccessor:{id:next.handoff_id,dueOn:next.due_on}}:{}),canRecord:isAssignee&&sourceCurrent&&r.state==='routed',
          canAccept:isAuthor&&sourceCurrent&&r.state==='evidence_recorded',canReturnForCorrection,
          ...(residentUpdateAvailable?{residentUpdateAvailable:true as const}:{}),
          ...(canReturnForCorrection?{correctionEarliestDue:await utcToday(db),originalOfficerAvailable,replacementOfficers}:{}),
          ...(next&&isCorrection(actor.tenantId,r,next)&&(isAuthor||next.assignee_id===actor.userId)?{correctedSuccessor:{id:next.handoff_id,dueOn:next.due_on}}:{}),
          ...(prior&&isCorrection(actor.tenantId,prior,r)&&(isAuthor||prior.assignee_id===actor.userId)?{returnedFrom:{id:prior.handoff_id,reason:prior.outcome_note}}:{}),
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
        if(prior&&(isCorrection(actor.tenantId,prior,r)||isReschedule(actor.tenantId,prior,r)||isRebase(actor.tenantId,prior,r))){
          // A correction or rescheduled successor requires fresh evidence, never inherited proof.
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
    rebaseSource(actor:PropertyActor,id:string,input:Rebase){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId)throw missing();
        if(!r.unit_id||snapshot(r)!==input.snapshotDigest||input.assigneeId===actor.userId||!await officer(db,actor.tenantId,input.assigneeId))throw conflict();
        const proposed={source_version:input.sourceVersion,source_digest:input.sourceDigest,scope:input.scope,due_on:input.dueOn,assignee_id:input.assigneeId};
        const seal=rebaseHash(actor.tenantId,r,input.reason,proposed);
        if(r.state==='superseded'){
          const next=await replacement(db,actor.tenantId,id);
          if(!next||r.outcome_hash!==seal||!isRebase(actor.tenantId,r,next))throw conflict();
          return {created:false,handoff:{...metadata(next),assignedOfficerId:next.assignee_id}};
        }
        const current=await source(db,actor.tenantId,r.case_id);
        if(!current||current.status!=='under_review'||current.unit_id!==r.unit_id||current.version<=r.source_version||current.version!==input.sourceVersion||
          sourceDigest(current)!==input.sourceDigest||!['routed','evidence_recorded'].includes(r.state)||input.dueOn<await utcToday(db))throw conflict();
        await db.query(`UPDATE hoa_maintenance_handoffs SET state='superseded',outcome_note=$3,outcome_at=now(),outcome_hash=$4 WHERE tenant_id=$1 AND handoff_id=$2`,[actor.tenantId,id,input.reason,seal]);
        const saved=(await db.query<Handoff>(`INSERT INTO hoa_maintenance_handoffs(tenant_id,handoff_id,case_id,unit_id,source_version,source_digest,replaces_id,title,scope,due_on,assignee_id,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) RETURNING ${fields}`,[actor.tenantId,randomUUID(),r.case_id,r.unit_id,input.sourceVersion,input.sourceDigest,r.handoff_id,r.title,input.scope,input.dueOn,input.assigneeId,actor.userId])).rows[0];
        return {created:true,handoff:{...metadata(saved),assignedOfficerId:saved.assignee_id}};
      });
    },
    reschedule(actor:PropertyActor,id:string,input:Reschedule){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId)throw missing();
        if(snapshot(r)!==input.snapshotDigest||!r.unit_id||r.evidence_at||!await isCurrent(db,actor.tenantId,r)||
          input.assigneeId===actor.userId||!await officer(db,actor.tenantId,input.assigneeId))throw conflict();
        const seal=rescheduleHash(actor.tenantId,r,input.reason,input.assigneeId,input.dueOn);
        if(r.state==='superseded'){
          const next=await replacement(db,actor.tenantId,id);
          if(!next||r.outcome_hash!==seal||!isReschedule(actor.tenantId,r,next))throw conflict();
          return {created:false,handoff:{...metadata(next),assignedOfficerId:next.assignee_id}};
        }
        if(r.state!=='routed'||input.dueOn<await utcToday(db)||(r.assignee_id===input.assigneeId&&r.due_on===input.dueOn))throw conflict();
        await db.query(`UPDATE hoa_maintenance_handoffs SET state='superseded',outcome_note=$3,outcome_at=now(),outcome_hash=$4 WHERE tenant_id=$1 AND handoff_id=$2`,[actor.tenantId,id,input.reason,seal]);
        const saved=(await db.query<Handoff>(`INSERT INTO hoa_maintenance_handoffs(tenant_id,handoff_id,case_id,unit_id,source_version,source_digest,replaces_id,title,scope,due_on,assignee_id,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) RETURNING ${fields}`,
          [actor.tenantId,randomUUID(),r.case_id,r.unit_id,r.source_version,r.source_digest,r.handoff_id,r.title,r.scope,input.dueOn,input.assigneeId,actor.userId])).rows[0];
        return {created:true,handoff:{...metadata(saved),assignedOfficerId:saved.assignee_id}};
      });
    },
    returnForCorrection(actor:PropertyActor,id:string,input:Correction){
      return managed(actor,async db=>{
        const r=await record(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||r.assignee_id===actor.userId)throw missing();
        const assignee=input.assigneeId??r.assignee_id;
        if(snapshot(r)!==input.snapshotDigest||!r.unit_id||!r.evidence_at||!r.assignee_id||!assignee||assignee===actor.userId||input.assigneeId===r.assignee_id||
          !await isCurrent(db,actor.tenantId,r)||!await officer(db,actor.tenantId,assignee))throw conflict();
        const seal=input.assigneeId?reassignedCorrectionHash(actor.tenantId,r,input.reason,input.scope,input.dueOn,assignee):correctionHash(actor.tenantId,r,input.reason,input.scope,input.dueOn);
        if(r.state==='superseded'){
          const saved=await replacement(db,actor.tenantId,id);
          if(!saved||r.outcome_hash!==seal||!isCorrection(actor.tenantId,r,saved))throw conflict();
          return {created:false,handoff:{...metadata(saved),...(input.assigneeId?{assignedOfficerId:saved.assignee_id}:{})}};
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
        `,[actor.tenantId,randomUUID(),r.case_id,r.unit_id,r.source_version,r.source_digest,r.handoff_id,r.title,input.scope,input.dueOn,assignee,actor.userId]);
        return {created:true,handoff:{...metadata(saved.rows[0]),...(input.assigneeId?{assignedOfficerId:saved.rows[0].assignee_id}:{})}};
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
