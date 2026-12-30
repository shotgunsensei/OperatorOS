import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyContract} from './property.js';

type Query=Pick<PoolClient,'query'>;
type Row={issue_id:string;unit_id:string|null;title:string;summary:string;due_on:string;represented_on:string|null;
  owner_receipt_id:string|null;owner_account_id:string|null;author_id:string|null;investigator_id:string|null;reviewer_id:string|null;
  revision:number;outcome:'cure_recorded'|'insufficient_evidence'|null;resolution_reason:string|null;resolution_hash:string|null;resolved_at:Date|null};
type Evidence={evidence_id:string;author_id:string|null;ordinal:number;kind:'observation'|'cure_check'|'appeal_record';source_ref:string;notes:string};
type New={unitId:string;title:string;summary:string;dueOn:string;representation:{asOf:string;receiptId:string;confirmed:true}|null};
const fields='issue_id,unit_id,title,summary,due_on::text,represented_on::text,owner_receipt_id,owner_account_id,author_id,investigator_id,reviewer_id,revision,outcome,resolution_reason,resolution_hash,resolved_at';
const evidenceFields='evidence_id,author_id,ordinal,kind,source_ref,notes';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const reinspectionKind='private_hoa_issue_reinspection_v1';
const seal=z.string().regex(/^[a-f0-9]{64}$/);
const appealKind='private_hoa_issue_appeal_disposition_v1';
const appealMarker=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),revision:z.number().int().positive(),
  appealEvidenceId:z.string().uuid(),appealEvidenceDigest:seal,reviewDigest:seal,resolutionHash:seal,
  outcome:z.enum(['cure_recorded','insufficient_evidence'])}).strict();
type AppealMarker=z.infer<typeof appealMarker>;
type AppealInput={revision:number;digest:string;appealEvidenceId:string;outcome:NonNullable<Row['outcome']>;reason:string;reviewedMaintenanceDigest?:string};
const appealKey=(tenant:string,id:string)=>{
  const key=hash([appealKind,tenant,id]);return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
};
const appealEvidenceDigest=(e:Evidence)=>hash([e.evidence_id,e.ordinal,e.kind,e.source_ref,e.notes]);
const lineageData=z.object({priorIssueId:z.string().uuid(),successorId:z.string().uuid(),unitId:z.string().uuid(),actorId:z.string().uuid(),
  receiptHash:seal,reviewDigest:seal,requestDigest:seal}).strict();
type Lineage=z.infer<typeof lineageData>;
type Reinspection={revision:number;digest:string;resolutionHash:string;dueOn:string;plan:string;routing?:{investigatorId:string;reviewerId:string}};
const markerId=(tenantId:string,issueId:string)=>{
  const key=hash(['hoa-issue-reinspection-marker-v1',tenantId,issueId]);
  return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
};
const issueMaintenanceKind='private_hoa_issue_maintenance_origin_v1';
const issueMaintenanceKey=(tenant:string,id:string)=>{const k=hash([issueMaintenanceKind,tenant,id]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
type IssueMaintenanceInput={revision:number;digest:string;title:string;description:string;category:string;priority:string;dueDate:string};
const issueMaintenanceMarker=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),workId:z.string().uuid(),revision:z.number().int().positive(),
 sourceDigest:seal,commandDigest:seal,title:z.string(),description:z.string(),category:z.string(),priority:z.string(),dueDate:z.string()}).strict();
const maintenanceCheckKind='private_hoa_issue_maintenance_check_v1';
const maintenanceReviewKind='private_hoa_issue_maintenance_review_v1';
const maintenanceCheckKey=(tenant:string,id:string)=>{const k=hash([maintenanceCheckKind,tenant,id]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
type MaintenanceCheckInput={revision:number;issueDigest:string;workId:string;workVersion:number;workDigest:string;evidenceId:string;notes:string};
const maintenanceCheckMarker=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),workId:z.string().uuid(),workVersion:z.number().int().positive(),
 workDigest:seal,issueDigest:seal,evidenceId:z.string().uuid(),fromRevision:z.number().int().positive(),revision:z.number().int().positive(),
 notesDigest:seal,commandDigest:seal}).strict();
const draftCorrectionKind='private_hoa_issue_initial_draft_correction_v1';
type DraftCorrection={revision:number;digest:string;title:string;summary:string;reason:string};
const draftCorrectionKey=(tenant:string,id:string)=>{const k=hash([draftCorrectionKind,tenant,id]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const followUpKind='private_hoa_issue_internal_followup_v1';
const followUpData=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),fromRevision:z.number().int().positive(),
  revision:z.number().int().positive(),oldDueOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),newDueOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sourceDigest:seal,reason:z.string().trim().min(8).max(500)}).strict();
type FollowUp=z.infer<typeof followUpData>;
const followUpKey=(tenant:string,id:string,revision:number)=>{const k=hash([followUpKind,tenant,id,revision]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const replacementKind='private_hoa_issue_investigator_replacement_v1';
const investigatorReplacement=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),oldInvestigatorId:z.string().uuid(),newInvestigatorId:z.string().uuid(),reviewerId:z.string().uuid(),fromRevision:z.number().int().positive(),revision:z.number().int().positive(),sourceDigest:seal,reason:z.string().trim().min(8).max(500)}).strict();
const investigatorKey=(tenant:string,issueId:string,user:string)=>{const k=hash([replacementKind,tenant,issueId,user]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const reviewerReplacementKind='private_hoa_issue_unavailable_reviewer_replacement_v1';
const reviewerReplacement=z.object({issueId:z.string().uuid(),unitId:z.string().uuid(),oldReviewerId:z.string().uuid(),newReviewerId:z.string().uuid(),investigatorId:z.string().uuid(),fromRevision:z.number().int().positive(),revision:z.number().int().positive(),sourceDigest:seal,reason:z.string().trim().min(8).max(500)}).strict();
const reviewerReplacementKey=(tenant:string,issueId:string,user:string)=>{const k=hash([reviewerReplacementKind,tenant,issueId,user]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const recusalKind='private_hoa_issue_reviewer_recusal_v1';
const recusalData=z.object({issueId:z.string().uuid(),reviewerId:z.string().uuid(),unitId:z.string().uuid(),
  fromRevision:z.number().int().positive(),returnedRevision:z.number().int().positive(),reason:z.string().trim().min(8).max(500)}).strict();
const recusalKey=(tenant:string,issueId:string,reviewer:string)=>{
  const k=hash([recusalKind,tenant,issueId,reviewer]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);
};
const status=(r:Row)=>r.resolved_at?'reviewed':(r.reviewer_id&&r.investigator_id)?'routed':'unrouted';
const evidenceView=(e:Evidence)=>({id:e.evidence_id,order:e.ordinal,kind:e.kind,sourceRef:e.source_ref,notes:e.notes});
const small=(r:Row)=>({id:r.issue_id,unitId:r.unit_id,title:r.title,dueOn:r.due_on,revision:r.revision,status:status(r)});
const digest=(r:Row,items:Evidence[])=>hash([r.issue_id,r.unit_id,r.title,r.summary,r.due_on,r.represented_on,r.owner_receipt_id,
  r.investigator_id,r.reviewer_id,r.revision,items.map(e=>[e.evidence_id,e.ordinal,e.kind,e.source_ref,e.notes])]);
const matchesPrior=(source:Row,line:Lineage,records:Evidence[])=>source.outcome==='insufficient_evidence'&&!!source.resolved_at&&
  source.issue_id===line.priorIssueId&&source.unit_id===line.unitId&&source.author_id===line.actorId&&
  source.resolution_hash===line.receiptHash&&digest(source,records)===line.reviewDigest;
const matchesSuccessor=(candidate:Row|null,line:Lineage):candidate is Row=>Boolean(candidate&&candidate.issue_id===line.successorId&&
  candidate.unit_id===line.unitId&&candidate.author_id===line.actorId);
const full=(r:Row,items:Evidence[])=>({...small(r),summary:r.summary,representedOn:r.represented_on,ownerReceiptId:r.owner_receipt_id,
  investigatorId:r.investigator_id,reviewerId:r.reviewer_id,evidence:items.map(evidenceView),digest:digest(r,items),
  outcome:r.outcome,resolutionReason:r.resolution_reason,resolutionHash:r.resolution_hash,resolvedAt:r.resolved_at});

export async function applyPropertyIssueCureSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_internal_issues(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      issue_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      title text NOT NULL CHECK(char_length(title) BETWEEN 4 AND 120),
      summary text NOT NULL CHECK(char_length(summary) BETWEEN 10 AND 1500),
      due_on date NOT NULL,
      represented_on date,
      owner_receipt_id uuid,
      owner_account_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      investigator_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewer_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      revision integer NOT NULL DEFAULT 1 CHECK(revision>=1),
      outcome text,
      resolution_reason text,
      resolution_hash varchar(64),
      resolved_at timestamptz,
      PRIMARY KEY(tenant_id,issue_id),
      CONSTRAINT hoa_internal_issues_owner_fk FOREIGN KEY(tenant_id,owner_receipt_id)
        REFERENCES hoa_unit_ownership_events(tenant_id,transfer_id),
      CONSTRAINT hoa_internal_issues_representation CHECK((represented_on IS NULL AND owner_receipt_id IS NULL AND owner_account_id IS NULL)
        OR (represented_on IS NOT NULL AND owner_receipt_id IS NOT NULL)),
      CONSTRAINT hoa_internal_issues_no_self CHECK(reviewer_id IS NULL OR
        (reviewer_id IS DISTINCT FROM author_id AND reviewer_id IS DISTINCT FROM investigator_id AND reviewer_id IS DISTINCT FROM owner_account_id)),
      CONSTRAINT hoa_internal_issues_resolution CHECK((resolved_at IS NULL AND outcome IS NULL AND resolution_reason IS NULL AND resolution_hash IS NULL) OR
        (resolved_at IS NOT NULL AND outcome IS NOT NULL AND outcome IN ('cure_recorded','insufficient_evidence')
         AND resolution_reason IS NOT NULL AND char_length(resolution_reason) BETWEEN 5 AND 600
         AND resolution_hash IS NOT NULL AND resolution_hash ~ '^[a-f0-9]{64}$'))
    );
    CREATE TABLE IF NOT EXISTS hoa_internal_issue_evidence(
      tenant_id varchar(36) NOT NULL,
      issue_id uuid NOT NULL,
      evidence_id uuid NOT NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      ordinal integer NOT NULL CHECK(ordinal>0),
      kind text NOT NULL CHECK(kind IN ('observation','cure_check','appeal_record')),
      source_ref text NOT NULL CHECK(char_length(source_ref) BETWEEN 4 AND 100),
      notes text NOT NULL CHECK(char_length(notes) BETWEEN 5 AND 600),
      PRIMARY KEY(tenant_id,issue_id,evidence_id),
      CONSTRAINT hoa_internal_issue_evidence_order UNIQUE(tenant_id,issue_id,ordinal),
      CONSTRAINT hoa_internal_issue_evidence_issue_fk FOREIGN KEY(tenant_id,issue_id)
        REFERENCES hoa_internal_issues(tenant_id,issue_id) ON DELETE CASCADE
    );
  `);
}
export async function verifyPropertyIssueCureSchema(db:Query){
  const verified=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_internal_issues','hoa_internal_issues_pkey','p',NULL),('hoa_internal_issues','hoa_internal_issues_owner_fk','f','a'),
        ('hoa_internal_issues','hoa_internal_issues_unit_id_fkey','f','n'),('hoa_internal_issues','hoa_internal_issues_reviewer_id_fkey','f','n'),
        ('hoa_internal_issues','hoa_internal_issues_representation','c',NULL),('hoa_internal_issues','hoa_internal_issues_no_self','c',NULL),
        ('hoa_internal_issues','hoa_internal_issues_resolution','c',NULL),('hoa_internal_issue_evidence','hoa_internal_issue_evidence_pkey','p',NULL),
        ('hoa_internal_issue_evidence','hoa_internal_issue_evidence_issue_fk','f','c'),('hoa_internal_issue_evidence','hoa_internal_issue_evidence_order','u',NULL),
        ('hoa_internal_issue_evidence','hoa_internal_issue_evidence_notes_check','c',NULL),('hoa_internal_issue_evidence','hoa_internal_issue_evidence_kind_check','c',NULL)
      ) AS required(table_name,name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated AND c.conname=required.name
        AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!verified.rows[0]?.ready)throw new Error('Database release verification failed: HOA issue cure schema is incomplete');
}
export function propertyIssueCureService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const access=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(access.rows.length!==1||access.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(access.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function activeUnit(db:Query,tenant:string,id:string|null,lock:boolean){
    if(!id)return false;
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    return result.rows.length===1;
  }
  async function unit(db:Query,tenant:string,id:string|null,lock=true){
    if(!await activeUnit(db,tenant,id,lock))throw missing();
  }
  const utcToday=async(db:Query)=>(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0].today;
  async function lineage(db:Query,tenantId:string,id:string,includePredecessor=false){
    const expectedKey=markerId(tenantId,id);
    const links=await db.query<{id:string;data:unknown;status:string;deleted_at:Date|null}>(`
      SELECT id,data,status,deleted_at FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3
        AND (id=$4 OR ($5::boolean AND data->>'successorId'=$6)) ORDER BY (id=$4) DESC,id LIMIT 3
    `,[tenantId,propertyModuleSlug,reinspectionKind,expectedKey,includePredecessor,id]);
    const decoded=links.rows.map(row=>{
      const result=lineageData.safeParse(row.data);
      const parsed=result.success&&row.status==='recorded'&&!row.deleted_at&&row.id===markerId(tenantId,result.data.priorIssueId)?result.data:null;
      return {id:row.id,link:parsed};
    });
    const outgoing=decoded.find(row=>row.id===expectedKey),incoming=decoded.filter(row=>row.id!==expectedKey);
    return {hasOutgoing:Boolean(outgoing),outgoing:outgoing?.link??null,incoming:incoming.length===1?incoming[0].link:null};
  }
  async function issue(db:Query,tenant:string,id:string,mode:'read'|'write'|'plain'='read'){
    const found=await db.query<Row>(`
      SELECT ${fields} FROM hoa_internal_issues WHERE tenant_id=$1 AND issue_id=$2
      ${mode==='read'?'FOR SHARE':mode==='write'?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  async function history(db:Query,tenant:string,id:string){
    const rows=await db.query<Evidence>(`
      SELECT ${evidenceFields} FROM hoa_internal_issue_evidence WHERE tenant_id=$1 AND issue_id=$2 ORDER BY ordinal
    `,[tenant,id]);
    return rows.rows;
  }
  async function maintenanceOrigin(db:Query,actor:PropertyActor,row:Row){
    const found=(await db.query<{data:unknown;created_by_user_id:string|null;version:number;status:string;deleted_at:Date|null}>(`
      SELECT data,created_by_user_id,version,status,deleted_at FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3 AND item_type=$4 FOR SHARE`,
      [actor.tenantId,propertyModuleSlug,issueMaintenanceKey(actor.tenantId,row.issue_id),issueMaintenanceKind])).rows[0];
    if(!found)return null;
    const parsed=issueMaintenanceMarker.safeParse(found.data);
    if(found.created_by_user_id!==actor.userId||found.version!==1||found.status!=='recorded'||found.deleted_at||!parsed.success||
      parsed.data.issueId!==row.issue_id||parsed.data.unitId!==row.unit_id)throw conflict();
    const marker=parsed.data;
    const work=(await db.query<{status:string}>(`SELECT status FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
      AND id=$3 AND item_type='industry_v1:maintenance' AND deleted_at IS NULL AND data->>'unitId'=$4 FOR SHARE`,
      [actor.tenantId,propertyModuleSlug,marker.workId,marker.unitId])).rows[0];
    return {marker,workStatus:work?.status??'unavailable'};
  }
  async function acceptedMaintenanceBasis(db:Query,actor:PropertyActor,r:Row,origin:NonNullable<Awaited<ReturnType<typeof maintenanceOrigin>>>){
    const marker=origin.marker;
    if(origin.workStatus!=='accepted'||!r.unit_id)return null;
    const work=(await db.query<{id:string;title:string;version:number;status:string;data:unknown}>(`
      SELECT id,title,version,status,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3
        AND item_type='industry_v1:maintenance' AND deleted_at IS NULL AND data->>'unitId'=$4 FOR SHARE`,
      [actor.tenantId,propertyModuleSlug,marker.workId,r.unit_id])).rows[0];
    if(!work||work.status!=='accepted'||work.version<3||work.title!==marker.title)return null;
    let data:ReturnType<typeof propertyContract.maintenance.parse>;
    try{data=propertyContract.maintenance.parse(work.data);propertyContract.maintenance.validateState({status:'accepted',data});}catch{return null;}
    if(data.unitId!==marker.unitId||data.description!==marker.description||data.assetId||!data.resolution||!data.reviewNote)return null;
    const transitions=(await db.query<{user_id:string|null;version:string;from_state:string;to_state:string}>(`
      SELECT user_id,metadata->>'version' AS version,metadata->>'from' AS from_state,metadata->>'status' AS to_state FROM activity_feed
      WHERE tenant_id=$1 AND entity_id=$2 AND action=$3 AND entity_type='industry_v1:maintenance' AND metadata->>'moduleSlug'=$4
        AND metadata->>'version'=ANY($5::text[]) FOR SHARE`,[actor.tenantId,work.id,propertyModuleSlug+'_industry_updated',propertyModuleSlug,[String(work.version-1),String(work.version)]])).rows;
    const submitted=transitions.find(e=>e.version===String(work.version-1)&&e.from_state==='scheduled'&&e.to_state==='awaiting_acceptance');
    const accepted=transitions.find(e=>e.version===String(work.version)&&e.from_state==='awaiting_acceptance'&&e.to_state==='accepted');
    if(transitions.length!==2||!submitted?.user_id||!accepted?.user_id||submitted.user_id===accepted.user_id||submitted.user_id===actor.userId||
      r.reviewer_id===accepted.user_id||r.reviewer_id===submitted.user_id)return null;
    const workDigest=hash([maintenanceCheckKind,actor.tenantId,r.issue_id,marker.commandDigest,work.id,work.version,work.title,
      data.unitId,data.category,data.priority,data.description,data.dueDate,data.assignee,data.scheduledDate,data.resolution,data.reviewNote,submitted.user_id,accepted.user_id]);
    return {workId:work.id,workVersion:work.version,workDigest};
  }
  async function recordedMaintenanceCheck(db:Query,actor:PropertyActor,r:Row,records:Evidence[]){
    const stored=(await db.query<{data:unknown;created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(`
      SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3 AND item_type=$4 FOR SHARE`,
      [actor.tenantId,propertyModuleSlug,maintenanceCheckKey(actor.tenantId,r.issue_id),maintenanceCheckKind])).rows[0];
    if(!stored)return null;
    const parsed=maintenanceCheckMarker.safeParse(stored.data);
    if(!parsed.success||stored.created_by_user_id!==actor.userId||stored.status!=='recorded'||stored.version!==1||stored.deleted_at||
      parsed.data.issueId!==r.issue_id||parsed.data.unitId!==r.unit_id)throw conflict();
    const marker=parsed.data,entry=records.find(e=>e.evidence_id===marker.evidenceId);
    if(!entry||entry.author_id!==actor.userId||entry.kind!=='cure_check'||entry.source_ref!=='WORK-'+marker.workId||
      hash([entry.notes])!==marker.notesDigest||marker.revision!==marker.fromRevision+1||r.revision<marker.revision)throw conflict();
    return {marker,entry};
  }
  async function hasLinkedMaintenanceCheck(db:Query,actor:PropertyActor,r:Row){
    const result=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3 AND item_type=$4 FOR SHARE`,
      [actor.tenantId,propertyModuleSlug,maintenanceCheckKey(actor.tenantId,r.issue_id),maintenanceCheckKind]);
    return result.rows.length>0;
  }
  async function linkedMaintenanceReview(db:Query,actor:PropertyActor,r:Row,records:Evidence[]){
    if(!await hasLinkedMaintenanceCheck(db,actor,r))return {linked:false as const,basis:null};
    if(!r.author_id||!r.unit_id)return {linked:true as const,basis:null};
    const author={...actor,userId:r.author_id};
    const check=await recordedMaintenanceCheck(db,author,r,records),origin=await maintenanceOrigin(db,author,r);
    const current=origin?await acceptedMaintenanceBasis(db,author,r,origin):null;
    if(!check||!current||check.marker.workId!==current.workId||check.marker.workVersion!==current.workVersion||
      check.marker.workDigest!==current.workDigest)return {linked:true as const,basis:null};
    const reviewDigest=hash([maintenanceReviewKind,actor.tenantId,actor.userId,r.issue_id,r.unit_id,digest(r,records),check.marker.commandDigest,
      current.workId,current.workVersion,current.workDigest,check.marker.evidenceId]);
    return {linked:true as const,basis:{workId:current.workId,workVersion:current.workVersion,evidenceId:check.marker.evidenceId,reviewDigest}};
  }
  async function recordLinkedMaintenanceReview(db:Query,actor:PropertyActor,r:Row,records:Evidence[],outcome:NonNullable<Row['outcome']>,supplied?:string){
    const review=await linkedMaintenanceReview(db,actor,r,records);
    if(outcome!=='cure_recorded'){if(supplied)throw conflict();return;}
    if(!review.linked){if(supplied)throw conflict();return;}
    if(!review.basis||review.basis.reviewDigest!==supplied)throw conflict();
    const basis=review.basis,data={issueId:r.issue_id,unitId:r.unit_id,revision:r.revision,issueDigest:digest(r,records),...basis};
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
       VALUES($1,$2,$3,$4,$5,'Private independent linked repair review','recorded',$6::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,maintenanceReviewKind,JSON.stringify(data)]);
  }
  async function owner(db:Query,tenant:string,id:string|null,asOf:string){
    if(!id)return null;
    const assigned=await db.query<{transfer_id:string;owner_user_id:string|null}>(`
      SELECT transfer_id,owner_user_id FROM hoa_unit_ownership_events
      WHERE tenant_id=$1 AND unit_key=$2 AND effective_on<=$3::date AND $3::date<=(now() AT TIME ZONE 'UTC')::date
      ORDER BY effective_on DESC LIMIT 1
    `,[tenant,id,asOf]);
    return assigned.rows[0]??null;
  }
  async function officer(db:Query,tenant:string,id:string){
    const result=await db.query(`
      SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=$2)
      FOR SHARE OF m,u
    `,[tenant,id]);
    return result.rows.length===1;
  }
  async function recused(db:Query,tenant:string,issueId:string,user:string){
    const result=await db.query('SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND ((item_type=$3 AND id=$4) OR (item_type=$5 AND id=$6) OR (item_type=$7 AND id=$8))',
      [tenant,propertyModuleSlug,recusalKind,recusalKey(tenant,issueId,user),replacementKind,investigatorKey(tenant,issueId,user),reviewerReplacementKind,reviewerReplacementKey(tenant,issueId,user)]);
    return result.rows.length>0;
  }
  async function authorRecusals(db:Query,tenant:string,issueId:string){
    const rows=await db.query<{id:string;data:unknown;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`
      SELECT id,data,status,deleted_at,created_by_user_id FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'issueId'=$4 ORDER BY created_at,id LIMIT 101`,
      [tenant,propertyModuleSlug,recusalKind,issueId]);
    if(rows.rows.length>100)throw conflict();
    return rows.rows.map(row=>{
      const d=recusalData.parse(row.data);
      if(row.id!==recusalKey(tenant,issueId,d.reviewerId)||row.status!=='recorded'||row.deleted_at||
        row.created_by_user_id!==d.reviewerId||d.returnedRevision!==d.fromRevision+1)throw conflict();
      return {reviewerId:d.reviewerId,reason:d.reason,returnedRevision:d.returnedRevision};
    });
  }
  async function followUps(db:Query,tenant:string,r:Row){
    const result=await db.query<{id:string;data:unknown;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT id,data,status,deleted_at,created_by_user_id FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'issueId'=$4 ORDER BY (data->>'fromRevision')::int LIMIT 51`,[tenant,propertyModuleSlug,followUpKind,r.issue_id]);
    if(result.rows.length>50)throw conflict();
    const entries=result.rows.map(row=>{const d=followUpData.parse(row.data);
      if(row.id!==followUpKey(tenant,r.issue_id,d.fromRevision)||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==r.author_id||
        d.unitId!==r.unit_id||d.revision!==d.fromRevision+1||d.oldDueOn===d.newDueOn||d.revision>r.revision)throw conflict();
      return d;});
    if(entries.some((d,i)=>i>0&&(d.oldDueOn!==entries[i-1].newDueOn||d.fromRevision<entries[i-1].revision))||
      entries.length&&entries.at(-1)!.newDueOn!==r.due_on)throw conflict();
    return entries;
  }
  async function replacements(db:Query,tenant:string,r:Row){
    const rows=await db.query<{id:string;data:unknown;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT id,data,status,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'issueId'=$4 ORDER BY created_at,id LIMIT 51`,[tenant,propertyModuleSlug,replacementKind,r.issue_id]);
    if(rows.rows.length>50)throw conflict();
    return rows.rows.map(row=>{const d=investigatorReplacement.parse(row.data);if(row.id!==investigatorKey(tenant,r.issue_id,d.oldInvestigatorId)||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==r.author_id||d.unitId!==r.unit_id||d.revision!==d.fromRevision+1)throw conflict();return d;});
  }
  async function reviewerReplacements(db:Query,tenant:string,r:Row){
    const rows=await db.query<{id:string;data:unknown;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT id,data,status,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'issueId'=$4 ORDER BY (data->>'fromRevision')::int LIMIT 51`,[tenant,propertyModuleSlug,reviewerReplacementKind,r.issue_id]);
    if(rows.rows.length>50)throw conflict();return rows.rows.map(row=>{const d=reviewerReplacement.safeParse(row.data);if(!d.success||row.id!==reviewerReplacementKey(tenant,r.issue_id,d.data.oldReviewerId)||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==r.author_id||d.data.issueId!==r.issue_id||d.data.unitId!==r.unit_id||d.data.revision!==d.data.fromRevision+1||d.data.revision>r.revision)throw conflict();return d.data;});
  }
  async function reviewerEligible(db:Query,tenant:string,r:Row,user:string){
    if(!r.author_id||!r.unit_id||user===r.author_id||user===r.investigator_id||user===r.owner_account_id||!(await officer(db,tenant,user))||await recused(db,tenant,r.issue_id,user))return false;
    const conflicts=await db.query(`
      SELECT 1 WHERE EXISTS(SELECT 1 FROM hoa_case_residents p WHERE p.tenant_id=$1 AND p.unit_id=$2 AND p.user_id=$3 AND p.active)
        OR (SELECT o.owner_user_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=$1 AND o.unit_key=$2
          AND o.effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1)=$3
        OR EXISTS(SELECT 1 FROM hoa_internal_issue_evidence e WHERE e.tenant_id=$1 AND e.issue_id=$4 AND e.author_id=$3)
    `,[tenant,r.unit_id,user,r.issue_id]);
    return conflicts.rows.length===0;
  }
  async function readAppeal(db:Query,tenant:string,row:Row,records:Evidence[]){
    const markers=await db.query<{data:unknown;created_by_user_id:string|null;status:string;deleted_at:Date|null}>(`
      SELECT data,created_by_user_id,status,deleted_at FROM module_workflow_items
      WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4
    `,[tenant,appealKey(tenant,row.issue_id),propertyModuleSlug,appealKind]);
    const stored=markers.rows[0];
    if(!stored)return null;
    const parsed=appealMarker.safeParse(stored.data);
    if(!parsed.success||stored.status!=='recorded'||stored.deleted_at||stored.created_by_user_id!==row.reviewer_id||
      !row.reviewer_id||!row.resolved_at||!row.resolution_reason)return null;
    const p=parsed.data,selected=records.find(e=>e.evidence_id===p.appealEvidenceId);
    if(p.issueId!==row.issue_id||p.unitId!==row.unit_id||p.revision!==row.revision||p.resolutionHash!==row.resolution_hash||
      p.outcome!==row.outcome||p.reviewDigest!==digest(row,records)||p.resolutionHash!==hash([p.reviewDigest,p.outcome,row.resolution_reason])||
      !selected||selected.kind!=='appeal_record'||p.appealEvidenceDigest!==appealEvidenceDigest(selected))return null;
    return p;
  }
  type FollowInput={revision:number;digest:string;oldDueOn:string;newDueOn:string;reason:string};
  async function inspectFollowUp(db:Query,actor:PropertyActor,id:string,input:FollowInput,recover=false,expectedUnit?:string){
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||!r.unit_id||expectedUnit&&r.unit_id!==expectedUnit)throw missing();
        if(r.resolved_at)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        const records=await history(db,actor.tenantId,id),entries=await followUps(db,actor.tenantId,r);
        const receipt:FollowUp={issueId:id,unitId:r.unit_id,fromRevision:input.revision,revision:input.revision+1,oldDueOn:input.oldDueOn,newDueOn:input.newDueOn,sourceDigest:input.digest,reason:input.reason};
        const prior=entries.find(d=>d.fromRevision===input.revision);
        if(prior){
          if(hash([prior])!==hash([receipt])||r.revision!==receipt.revision||r.due_on!==receipt.newDueOn||
            digest({...r,due_on:receipt.oldDueOn,revision:receipt.fromRevision},records)!==receipt.sourceDigest)throw conflict();
          return {r,receipt:prior,replayed:true as const};
        }
        if(recover||entries.length>=50||r.revision!==input.revision||r.due_on!==input.oldDueOn||input.oldDueOn===input.newDueOn||
          input.newDueOn<await utcToday(db)||digest(r,records)!==input.digest)throw conflict();
        return {r,receipt,replayed:false as const};
  }
  async function writeFollowUp(db:Query,actor:PropertyActor,receipt:FollowUp){
    const id=receipt.issueId;
        const updated=await db.query<Row>(`UPDATE hoa_internal_issues SET due_on=$3::date,revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id,receipt.newDueOn]);
        const stored=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private issue internal follow-up revision','recorded',$6::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,
          [followUpKey(actor.tenantId,id,receipt.fromRevision),actor.tenantId,actor.userId,propertyModuleSlug,followUpKind,JSON.stringify(receipt)]);
        if(stored.rowCount!==1)throw conflict();
        return {issue:small(updated.rows[0]),followUp:receipt};
  }
  async function followUpRound(db:Query,actor:PropertyActor,entries:(FollowInput&{issueId:string;unitId:string})[],recover:boolean){
    if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.issueId)).size!==entries.length)throw conflict();
    const checked=new Map<string,Awaited<ReturnType<typeof inspectFollowUp>>>();
    for(const e of [...entries].sort((a,b)=>a.issueId.localeCompare(b.issueId,'en')))checked.set(e.issueId,await inspectFollowUp(db,actor,e.issueId,e,recover,e.unitId));
    if(recover||[...checked.values()].some(x=>x.replayed)){
      if(![...checked.values()].every(x=>x.replayed))throw conflict();
      return {receipts:entries.map(e=>{const x=checked.get(e.issueId)!;return {issue:small(x.r),followUp:x.receipt};}),written:false};
    }
    const saved=new Map<string,Awaited<ReturnType<typeof writeFollowUp>>>();
    for(const [id,x] of checked)saved.set(id,await writeFollowUp(db,actor,x.receipt));
    return {receipts:entries.map(e=>saved.get(e.issueId)!),written:true};
  }
  return{
    async governanceSource(db:PoolClient,actor:PropertyActor,id:string){
      const r=await issue(db,actor.tenantId,id,'write'),records=await history(db,actor.tenantId,id);
      if(!r||!r.author_id||!r.unit_id||!r.reviewer_id||!r.investigator_id||r.resolved_at||![r.author_id,r.reviewer_id,r.investigator_id].includes(actor.userId)||!await reviewerEligible(db,actor.tenantId,r,r.reviewer_id))throw missing();
      await unit(db,actor.tenantId,r.unit_id);
      return {digest:digest(r,records),revision:r.revision,authorId:r.investigator_id,reviewerId:r.reviewer_id,unitId:r.unit_id};
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND deleted_at IS NULL AND status='active'
          ORDER BY name,id LIMIT 200
        `,[actor.tenantId]);
        const officers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        return {units:units.rows,officers:officers.rows};
      });
    },
    designation(actor:PropertyActor,id:string,asOf:string){
      return managed(actor,async db=>{
        await unit(db,actor.tenantId,id,false);
        const found=await owner(db,actor.tenantId,id,asOf);
        return {receiptId:found?.owner_user_id?found.transfer_id:null,asOf};
      });
    },
    queue(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=await db.query<Row>(`
          SELECT ${fields} FROM hoa_internal_issues WHERE tenant_id=$1 ORDER BY (resolved_at IS NOT NULL),due_on,issue_id LIMIT 100
        `,[actor.tenantId]);
        return {issues:rows.rows.map(small)};
      });
    },
    open(actor:PropertyActor,id:string,input:New){
      return managed(actor,async db=>{
        const exact=(r:Row)=>r.author_id===actor.userId&&r.unit_id===input.unitId&&r.title===input.title&&r.summary===input.summary
          &&r.due_on===input.dueOn&&r.represented_on===(input.representation?.asOf??null)&&r.owner_receipt_id===(input.representation?.receiptId??null);
        const existing=await issue(db,actor.tenantId,id,'plain');
        if(existing){if(!exact(existing))throw conflict();return {created:false,issue:small(existing)};}
        await unit(db,actor.tenantId,input.unitId);
        const pin=input.representation?await owner(db,actor.tenantId,input.unitId,input.representation.asOf):null;
        if(input.representation&&(!pin?.owner_user_id||pin.transfer_id!==input.representation.receiptId))throw conflict();
        const inserted=await db.query<Row>(`
          INSERT INTO hoa_internal_issues(tenant_id,issue_id,unit_id,title,summary,due_on,represented_on,owner_receipt_id,owner_account_id,author_id)
          VALUES($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,input.unitId,input.title,input.summary,input.dueOn,input.representation?.asOf??null,pin?.transfer_id??null,pin?.owner_user_id??null,actor.userId]);
        if(inserted.rows[0])return {created:true,issue:small(inserted.rows[0])};
        const raced=await issue(db,actor.tenantId,id,'plain');
        if(!raced||!exact(raced))throw conflict();
        return {created:false,issue:small(raced)};
      });
    },
    recordMaintenanceCheck(actor:PropertyActor,id:string,input:MaintenanceCheckInput){
      return managed(actor,async db=>{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId||!r.unit_id)throw missing();
        await unit(db,actor.tenantId,r.unit_id);
        const records=await history(db,actor.tenantId,id),prior=await recordedMaintenanceCheck(db,actor,r,records);
        const commandDigest=hash([maintenanceCheckKind,actor.tenantId,actor.userId,id,input.revision,input.issueDigest,input.workId,input.workVersion,input.workDigest,input.evidenceId,input.notes]);
        if(prior){if(prior.marker.commandDigest!==commandDigest)throw conflict();return {created:false,issue:small(r),evidence:evidenceView(prior.entry),link:prior.marker};}
        if(r.resolved_at||!r.investigator_id||!r.reviewer_id||records.length>=50||r.revision!==input.revision||digest(r,records)!==input.issueDigest||
          records.some(e=>e.evidence_id===input.evidenceId)||!await reviewerEligible(db,actor.tenantId,r,r.reviewer_id))throw conflict();
        const origin=await maintenanceOrigin(db,actor,r),basis=origin?await acceptedMaintenanceBasis(db,actor,r,origin):null;
        if(!basis||basis.workId!==input.workId||basis.workVersion!==input.workVersion||basis.workDigest!==input.workDigest)throw conflict();
        const entry=(await db.query<Evidence>(`INSERT INTO hoa_internal_issue_evidence(tenant_id,issue_id,evidence_id,author_id,ordinal,kind,source_ref,notes)
          VALUES($1,$2,$3,$4,$5,'cure_check',$6,$7) RETURNING ${evidenceFields}`,[actor.tenantId,id,input.evidenceId,actor.userId,records.length+1,'WORK-'+basis.workId,input.notes])).rows[0];
        const advanced=(await db.query<Row>(`UPDATE hoa_internal_issues SET revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id])).rows[0];
        const link=maintenanceCheckMarker.parse({issueId:id,unitId:r.unit_id,...basis,issueDigest:input.issueDigest,evidenceId:input.evidenceId,fromRevision:r.revision,
          revision:advanced.revision,notesDigest:hash([input.notes]),commandDigest});
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private accepted work field-check linkage','recorded',$6::jsonb)`,[maintenanceCheckKey(actor.tenantId,id),actor.tenantId,actor.userId,propertyModuleSlug,maintenanceCheckKind,JSON.stringify(link)]);
        return {created:true,issue:small(advanced),evidence:evidenceView(entry),link};
      });
    },
    createMaintenance(actor:PropertyActor,id:string,input:IssueMaintenanceInput){
      return managed(actor,async db=>{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
        const row=await issue(db,actor.tenantId,id,'write');
        if(!row||row.author_id!==actor.userId)throw missing();
        await unit(db,actor.tenantId,row.unit_id);
        const commandDigest=hash([issueMaintenanceKind,actor.tenantId,actor.userId,id,input.revision,input.digest,input.title,input.description,input.category,input.priority,input.dueDate]);
        const prior=await maintenanceOrigin(db,actor,row);
        if(prior){if(prior.marker.commandDigest!==commandDigest||prior.workStatus==='unavailable')throw conflict();return {created:false,receipt:prior.marker};}
        const records=await history(db,actor.tenantId,id);
        if(!row.unit_id||row.resolved_at||!row.investigator_id||!row.reviewer_id||row.revision!==input.revision||digest(row,records)!==input.digest||
          !records.some(e=>e.kind==='observation'||e.kind==='cure_check'))throw conflict();
        if(input.title===row.title||input.description===row.summary)throw conflict(); // no copied private issue narrative
        const contract=propertyContract.maintenance;
        const data=contract.parse({unitId:row.unit_id,category:input.category,priority:input.priority,description:input.description,
          dueDate:input.dueDate,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});
        contract.validateState({status:contract.initial,data});
        const duplicate=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:maintenance'
          AND deleted_at IS NULL AND status<>'accepted' AND data->>'unitId'=$3 AND data->>'dueDate'=$4 AND data->>'category'=$5
          AND data->>'description'=$6 LIMIT 1`,[actor.tenantId,propertyModuleSlug,row.unit_id,input.dueDate,input.category,input.description]);
        if(duplicate.rows.length)throw conflict();
        const workId=randomUUID();
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,'industry_v1:maintenance',$5,$6,$7::jsonb)`,
          [workId,actor.tenantId,actor.userId,propertyModuleSlug,input.title,contract.initial,JSON.stringify(data)]);
        await db.query(`INSERT INTO activity_feed(tenant_id,user_id,action,entity_type,entity_id,metadata)
          VALUES($1,$2,$3,'industry_v1:maintenance',$4,$5::jsonb)`,[actor.tenantId,actor.userId,propertyModuleSlug+'_industry_created',workId,
          JSON.stringify({moduleSlug:propertyModuleSlug,status:contract.initial})]);
        const receipt=issueMaintenanceMarker.parse({issueId:id,unitId:row.unit_id,workId,revision:input.revision,sourceDigest:input.digest,
          commandDigest,title:input.title,description:input.description,category:input.category,priority:input.priority,dueDate:input.dueDate});
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private issue maintenance origin','recorded',$6::jsonb)`,
          [issueMaintenanceKey(actor.tenantId,id),actor.tenantId,actor.userId,propertyModuleSlug,issueMaintenanceKind,JSON.stringify(receipt)]);
        return {created:true,receipt};
      });
    },
    correctInitialDraft(actor:PropertyActor,id:string,input:DraftCorrection){
      return managed(actor,async db=>{
        const row=await issue(db,actor.tenantId,id,'write');
        if(!row||row.author_id!==actor.userId)throw missing();
        await unit(db,actor.tenantId,row.unit_id);
        const evidence=await history(db,actor.tenantId,id),key=draftCorrectionKey(actor.tenantId,id);
        const prior=await db.query<{data:{commandDigest?:string};created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(`
          SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,
          [actor.tenantId,key,propertyModuleSlug,draftCorrectionKind]);
        const commandDigest=hash([draftCorrectionKind,actor.tenantId,actor.userId,id,input.revision,input.digest,input.title,input.summary,input.reason]);
        if(prior.rows.length){
          const saved=prior.rows[0];
          if(saved.created_by_user_id!==actor.userId||saved.status!=='recorded'||saved.version!==1||saved.deleted_at||
            saved.data.commandDigest!==commandDigest||row.revision!==input.revision+1||row.title!==input.title||row.summary!==input.summary||
            row.investigator_id||row.reviewer_id||row.resolved_at||evidence.length)throw conflict();
          return {issue:full(row,evidence),correctionDigest:commandDigest,sourceDigest:input.digest,reason:input.reason};
        }
        if(input.revision!==1||row.revision!==1||row.investigator_id||row.reviewer_id||row.resolved_at||evidence.length||
          digest(row,evidence)!==input.digest||(row.title===input.title&&row.summary===input.summary))throw conflict();
        // A successor's authored scope is already tied to its predecessor's sealed review.
        const linked=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3
          AND (data->>'priorIssueId'=$4 OR data->>'successorId'=$4) LIMIT 1`,[actor.tenantId,propertyModuleSlug,reinspectionKind,id]);
        if(linked.rows.length)throw conflict();
        const changed=(await db.query<Row>(`UPDATE hoa_internal_issues SET title=$3,summary=$4,revision=revision+1
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id,input.title,input.summary])).rows[0];
        if(!changed)throw conflict();
        const data={issueId:id,unitId:row.unit_id,fromRevision:row.revision,revision:changed.revision,sourceDigest:input.digest,commandDigest,
          previousTitle:row.title,previousSummary:row.summary,title:input.title,summary:input.summary,reason:input.reason};
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private initial issue draft correction','recorded',$6::jsonb)`,[key,actor.tenantId,actor.userId,propertyModuleSlug,draftCorrectionKind,JSON.stringify(data)]);
        return {issue:full(changed,evidence),correctionDigest:commandDigest,sourceDigest:input.digest,reason:input.reason};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id);
        if(!r)throw missing();
        const author=r.author_id===actor.userId;
        const investigator=r.investigator_id===actor.userId&&await officer(db,actor.tenantId,actor.userId);
        const reviewer=r.reviewer_id===actor.userId&&await reviewerEligible(db,actor.tenantId,r,actor.userId);
        const evidence=author||investigator||reviewer?await history(db,actor.tenantId,id):null;
        const writable=(author||investigator||reviewer)&&!r.resolved_at&&await activeUnit(db,actor.tenantId,r.unit_id,false);
        const appealDisposition=evidence&&r.resolved_at?await readAppeal(db,actor.tenantId,r,evidence):null;
        const recusals=author&&evidence?await authorRecusals(db,actor.tenantId,id):[];
        const changed=author&&evidence?await replacements(db,actor.tenantId,r):[];
        const changedReviewers=author&&evidence?await reviewerReplacements(db,actor.tenantId,r):[];
        const canReplaceReviewer=Boolean(author&&writable&&r.investigator_id&&r.reviewer_id&&changedReviewers.length<50&&!await reviewerEligible(db,actor.tenantId,r,r.reviewer_id));
        const followUpHistory=author&&evidence?await followUps(db,actor.tenantId,r):[];
        const maintenance=author&&evidence?await maintenanceOrigin(db,actor,r):null;
        const check=author&&evidence?await recordedMaintenanceCheck(db,actor,r,evidence):null;
        const maintenanceCheckBasis=maintenance&&!check&&writable&&r.investigator_id&&r.reviewer_id&&evidence&&evidence.length<50&&
          await reviewerEligible(db,actor.tenantId,r,r.reviewer_id)?await acceptedMaintenanceBasis(db,actor,r,maintenance):null;
        const canCreateMaintenance=Boolean(writable&&author&&!maintenance&&r.investigator_id&&r.reviewer_id&&evidence?.some(e=>e.kind==='observation'||e.kind==='cure_check'));
        const reviewerMaintenance=reviewer&&writable&&evidence?await linkedMaintenanceReview(db,actor,r,evidence):null;
        const result={...(reviewerMaintenance?.linked?{linkedMaintenanceReview:reviewerMaintenance.basis??{unavailable:true as const}}:{}),...(maintenanceCheckBasis?{maintenanceCheckBasis}:{}),...(check?{maintenanceCheckRecorded:{evidenceId:check.marker.evidenceId,workId:check.marker.workId,workVersion:check.marker.workVersion}}:{}),...(canCreateMaintenance?{canCreateMaintenance:true as const}:{}),
          ...(maintenance?{maintenance:{workId:maintenance.marker.workId,status:maintenance.workStatus}}:{}),...(canReplaceReviewer?{canReplaceReviewer:true as const}:{}),...(changedReviewers.length?{reviewerReplacements:changedReviewers.map(({sourceDigest:_source,...entry})=>entry)}:{}),...(writable&&author&&followUpHistory.length<50?{canRescheduleFollowUp:true as const}:{}),...(followUpHistory.length?{followUpHistory}:{}),...(appealDisposition?{appealDisposition}:{}),...(recusals.length?{recusals}:{}),...(changed.length?{investigatorReplacements:changed.map(({sourceDigest:_source,...d})=>d)}:{}),...(writable&&author&&r.investigator_id&&r.investigator_id!==actor.userId&&r.reviewer_id?{canReplaceInvestigator:true as const}:{}),current:evidence?full(r,evidence):small(r),canRoute:writable&&author&&!r.reviewer_id,
          ...(r.reviewer_id===actor.userId&&!r.resolved_at&&await officer(db,actor.tenantId,actor.userId)&&await activeUnit(db,actor.tenantId,r.unit_id,false)?{canRecuse:true as const}:{}),
          canAdd:writable&&(author||investigator),...(writable&&investigator&&r.reviewer_id&&!author?{canFieldRound:true as const}:{}),canResolve:writable&&reviewer&&Boolean(evidence?.length)};
        if(!author||!evidence)return result;
        const links=await lineage(db,actor.tenantId,id,true);
        const canCorrectInitialDraft=Boolean(writable&&r.revision===1&&!r.investigator_id&&!r.reviewer_id&&!evidence.length&&!links.incoming&&!links.hasOutgoing);
        const prior=links.incoming&&matchesSuccessor(r,links.incoming)?await issue(db,actor.tenantId,links.incoming.priorIssueId,'plain'):null;
        const predecessor=links.incoming&&prior&&matchesPrior(prior,links.incoming,await history(db,actor.tenantId,prior.issue_id))?
          {id:prior.issue_id,resolutionHash:links.incoming.receiptHash}:null;
        if(r.outcome!=='insufficient_evidence'||!r.resolved_at||!r.resolution_hash)return {...result,...(canCorrectInitialDraft?{canCorrectInitialDraft:true as const}:{}),...(predecessor?{predecessor}:{})};
        const link=links.outgoing;
        const next=link&&matchesPrior(r,link,evidence)?await issue(db,actor.tenantId,link.successorId,'plain'):null;
        const successor=link&&matchesSuccessor(next,link)?{id:next.issue_id,dueOn:next.due_on}:null;
        return {...result,...(predecessor?{predecessor}:{}),reinspection:{
          canOpen:!links.hasOutgoing&&await activeUnit(db,actor.tenantId,r.unit_id,false),
          earliestDue:await utcToday(db),successor,
        }};
      });
    },
    reinspection(actor:PropertyActor,id:string,input:Reinspection){
      return managed(actor,async db=>{
        const source=await issue(db,actor.tenantId,id,'write');
        if(!source||source.author_id!==actor.userId)throw missing();
        if(source.outcome!=='insufficient_evidence'||!source.resolved_at||source.resolution_hash!==input.resolutionHash||
          source.revision!==input.revision||!source.unit_id)throw conflict();
        await unit(db,actor.tenantId,source.unit_id);
        const records=await history(db,actor.tenantId,id);
        if(digest(source,records)!==input.digest||hash([input.digest,source.outcome,source.resolution_reason])!==input.resolutionHash)throw conflict();
        const requestDigest=hash(['hoa-issue-reinspection-v1',actor.tenantId,actor.userId,id,source.unit_id,input.revision,
          input.digest,input.resolutionHash,input.dueOn,input.plan,...(input.routing?[input.routing.investigatorId,input.routing.reviewerId]:[])]);
        const existing=await lineage(db,actor.tenantId,id);
        if(existing.hasOutgoing){
          const link=existing.outgoing;
          if(!link||link.requestDigest!==requestDigest||!matchesPrior(source,link,records))throw conflict();
          const saved=await issue(db,actor.tenantId,link.successorId,'plain');
          if(!matchesSuccessor(saved,link)||saved.due_on!==input.dueOn||saved.summary!==input.plan)throw conflict();
          if(input.routing&&(saved.investigator_id!==input.routing.investigatorId||saved.reviewer_id!==input.routing.reviewerId))throw conflict();
          return {created:false,issue:{...small(saved),...(input.routing?{investigatorId:saved.investigator_id,reviewerId:saved.reviewer_id}:{})}};
        }
        if(input.dueOn<await utcToday(db))throw conflict();
        const successorId=randomUUID();
        const next=await db.query<Row>(`
          INSERT INTO hoa_internal_issues(tenant_id,issue_id,unit_id,title,summary,due_on,author_id)
          VALUES($1,$2,$3,$4,$5,$6::date,$7) RETURNING ${fields}
        `,[actor.tenantId,successorId,source.unit_id,source.title,input.plan,input.dueOn,actor.userId]);
        let successor=next.rows[0];
        if(input.routing){
          const {investigatorId,reviewerId}=input.routing;
          if(investigatorId===reviewerId||investigatorId===actor.userId||reviewerId===actor.userId||investigatorId===source.owner_account_id||reviewerId===source.owner_account_id||
            !await officer(db,actor.tenantId,investigatorId)||await recused(db,actor.tenantId,id,investigatorId)||await recused(db,actor.tenantId,id,reviewerId))throw conflict();
          const conflicts=await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active)
             OR (SELECT owner_user_id FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2 AND effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY effective_on DESC LIMIT 1)=$3`,[actor.tenantId,source.unit_id,investigatorId]);
          if(conflicts.rows.length||!await reviewerEligible(db,actor.tenantId,{...successor,investigator_id:investigatorId},reviewerId))throw conflict();
          successor=(await db.query<Row>(`UPDATE hoa_internal_issues SET investigator_id=$3,reviewer_id=$4,revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,successorId,investigatorId,reviewerId])).rows[0];
        }
        const newLine:Lineage={priorIssueId:id,successorId,unitId:source.unit_id,actorId:actor.userId,receiptHash:input.resolutionHash,
          reviewDigest:input.digest,requestDigest};
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private issue reinspection linkage','recorded',$6::jsonb)`,
          [markerId(actor.tenantId,id),actor.tenantId,actor.userId,propertyModuleSlug,reinspectionKind,JSON.stringify(newLine)]);
        return {created:true,issue:{...small(successor),...(input.routing?{investigatorId:successor.investigator_id,reviewerId:successor.reviewer_id}:{})}};
      });
    },
    route(actor:PropertyActor,id:string,revision:number,investigatorId:string,reviewerId:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId)throw missing();
        if(r.investigator_id===investigatorId&&r.reviewer_id===reviewerId&&r.revision===revision+1)return small(r);
        if(r.revision!==revision||r.reviewer_id||r.investigator_id&&r.investigator_id!==investigatorId||r.resolved_at||investigatorId===reviewerId)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        if(await recused(db,actor.tenantId,id,investigatorId)||!(await officer(db,actor.tenantId,investigatorId))||!(await reviewerEligible(db,actor.tenantId,r,reviewerId)))throw conflict();
        const result=await db.query<Row>(`
          UPDATE hoa_internal_issues SET investigator_id=$3,reviewer_id=$4,revision=revision+1
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,investigatorId,reviewerId]);
        return small(result.rows[0]);
      });
    },
    rescheduleFollowUp(actor:PropertyActor,id:string,input:FollowInput,recover=false){
      return managed(actor,async db=>{const x=await inspectFollowUp(db,actor,id,input,recover);
        return x.replayed?{issue:small(x.r),followUp:x.receipt}:writeFollowUp(db,actor,x.receipt);});
    },
    rescheduleFollowUpRound(actor:PropertyActor,entries:(FollowInput&{issueId:string;unitId:string})[],recover=false){
      return managed(actor,db=>followUpRound(db,actor,entries,recover));
    },
    replaceInvestigator(actor:PropertyActor,id:string,input:{revision:number;digest:string;oldInvestigatorId:string;newInvestigatorId:string;reason:string}){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');if(!r||r.author_id!==actor.userId||!r.unit_id||!r.reviewer_id)throw missing();
        const checked=await replacements(db,actor.tenantId,r),old=checked.find(x=>x.oldInvestigatorId===input.oldInvestigatorId);
        const receipt={issueId:id,unitId:r.unit_id,oldInvestigatorId:input.oldInvestigatorId,newInvestigatorId:input.newInvestigatorId,reviewerId:r.reviewer_id,fromRevision:input.revision,revision:input.revision+1,sourceDigest:input.digest,reason:input.reason};
        if(old){if(hash([old])!==hash([receipt])||r.revision!==receipt.revision||r.investigator_id!==input.newInvestigatorId||r.resolved_at)throw conflict();return {issue:small(r),investigatorReplacement:old};}
        if(checked.length>=50||r.resolved_at||r.revision!==input.revision||r.investigator_id!==input.oldInvestigatorId||input.oldInvestigatorId===actor.userId||input.newInvestigatorId===input.oldInvestigatorId||input.newInvestigatorId===r.reviewer_id||input.newInvestigatorId===actor.userId)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        const records=await history(db,actor.tenantId,id);
        if(digest(r,records)!==input.digest||!await reviewerEligible(db,actor.tenantId,r,r.reviewer_id)||!await officer(db,actor.tenantId,input.newInvestigatorId)||await recused(db,actor.tenantId,id,input.newInvestigatorId)||input.newInvestigatorId===r.owner_account_id)throw conflict();
        const conflicts=await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active)
          OR (SELECT owner_user_id FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2 AND effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY effective_on DESC LIMIT 1)=$3`,[actor.tenantId,r.unit_id,input.newInvestigatorId]);
        if(conflicts.rows.length)throw conflict();
        const updated=await db.query<Row>(`UPDATE hoa_internal_issues SET investigator_id=$3,revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id,input.newInvestigatorId]);
        const saved=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private issue investigator replacement','recorded',$6::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,[investigatorKey(actor.tenantId,id,input.oldInvestigatorId),actor.tenantId,actor.userId,propertyModuleSlug,replacementKind,JSON.stringify(receipt)]);
        if(saved.rowCount!==1)throw conflict();return {issue:small(updated.rows[0]),investigatorReplacement:receipt};
      });
    },
    replaceUnavailableReviewer(actor:PropertyActor,id:string,input:{revision:number;digest:string;oldReviewerId:string;newReviewerId:string;reason:string}){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');if(!r||r.author_id!==actor.userId||!r.unit_id||!r.investigator_id||!r.reviewer_id)throw missing();
        const retained=await reviewerReplacements(db,actor.tenantId,r),prior=retained.find(d=>d.oldReviewerId===input.oldReviewerId);
        const receipt={issueId:id,unitId:r.unit_id,oldReviewerId:input.oldReviewerId,newReviewerId:input.newReviewerId,investigatorId:r.investigator_id,fromRevision:input.revision,revision:input.revision+1,sourceDigest:input.digest,reason:input.reason};
        if(prior){if(hash([prior])!==hash([receipt])||r.revision!==receipt.revision||r.reviewer_id!==receipt.newReviewerId||r.resolved_at)throw conflict();return {issue:small(r),reviewerReplacement:prior};}
        if(retained.length>=50||r.resolved_at||r.revision!==input.revision||r.reviewer_id!==input.oldReviewerId||input.newReviewerId===input.oldReviewerId)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);const evidence=await history(db,actor.tenantId,id);
        if(digest(r,evidence)!==input.digest||await reviewerEligible(db,actor.tenantId,r,input.oldReviewerId)||!await reviewerEligible(db,actor.tenantId,r,input.newReviewerId))throw conflict();
        const changed=await db.query<Row>(`UPDATE hoa_internal_issues SET reviewer_id=$3,revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id,input.newReviewerId]);
        const saved=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private unavailable issue reviewer replacement','recorded',$6::jsonb) ON CONFLICT DO NOTHING RETURNING id`,[reviewerReplacementKey(actor.tenantId,id,input.oldReviewerId),actor.tenantId,actor.userId,propertyModuleSlug,reviewerReplacementKind,JSON.stringify(receipt)]);
        if(saved.rowCount!==1)throw conflict();return {issue:small(changed.rows[0]),reviewerReplacement:receipt};
      });
    },
    recuseReviewer(actor:PropertyActor,id:string,revision:number,reason:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||!r.unit_id||!await officer(db,actor.tenantId,actor.userId))throw missing();
        const receipt={issueId:id,reviewerId:actor.userId,unitId:r.unit_id,fromRevision:revision,returnedRevision:revision+1,reason};
        const key=recusalKey(actor.tenantId,id,actor.userId);
        const prior=await db.query<{data:unknown;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,deleted_at,created_by_user_id
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4`,[actor.tenantId,propertyModuleSlug,recusalKind,key]);
        if(prior.rows.length){
          const stored=prior.rows[0],d=recusalData.parse(stored.data);
          if(stored.status!=='recorded'||stored.deleted_at||stored.created_by_user_id!==actor.userId||hash([d])!==hash([receipt])||r.revision<receipt.returnedRevision)throw conflict();
          return {id,unitId:r.unit_id,revision:receipt.returnedRevision,reviewerRecused:true as const};
        }
        if(r.reviewer_id!==actor.userId)throw missing();
        if(r.resolved_at||r.revision!==revision||!r.investigator_id)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        await db.query(`UPDATE hoa_internal_issues SET reviewer_id=NULL,revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2`,[actor.tenantId,id]);
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private issue reviewer recusal','recorded',$6::jsonb)`,
          [key,actor.tenantId,actor.userId,propertyModuleSlug,recusalKind,JSON.stringify(receipt)]);
        return {id,unitId:r.unit_id,revision:receipt.returnedRevision,reviewerRecused:true as const};
      });
    },
    fieldRound(actor:PropertyActor,entries:{issueId:string;unitId:string;revision:number;digest:string;evidenceId:string;kind:'observation'|'cure_check';sourceRef:string;notes:string}[],recover=false){
      return managed(actor,async db=>{
        if(!await officer(db,actor.tenantId,actor.userId))throw noManager();
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.issueId)).size!==entries.length||
          new Set(entries.map(e=>e.evidenceId)).size!==entries.length||new Set(entries.map(e=>e.sourceRef.toLowerCase())).size!==entries.length)throw conflict();
        const locked=new Map<string,Row>(),historyById=new Map<string,Evidence[]>(),retained=new Map<string,Evidence>();
        for(const entry of [...entries].sort((a,b)=>a.issueId.localeCompare(b.issueId))){
          const r=await issue(db,actor.tenantId,entry.issueId,'write');
          if(!r||r.investigator_id!==actor.userId||r.author_id===actor.userId||!r.reviewer_id||r.unit_id!==entry.unitId)throw missing();
          if(r.resolved_at)throw conflict();
          const before=await history(db,actor.tenantId,r.issue_id),prior=before.find(e=>e.evidence_id===entry.evidenceId);
          if(prior){
            // Reconstruct the exact pre-observation digest; no inference from a newer case or different observation.
            if(prior.author_id!==actor.userId||prior.kind!==entry.kind||prior.source_ref!==entry.sourceRef||prior.notes!==entry.notes||
               r.revision!==entry.revision+1||before.at(-1)?.evidence_id!==prior.evidence_id||
               digest({...r,revision:entry.revision},before.slice(0,-1))!==entry.digest)throw conflict();
            retained.set(r.issue_id,prior);
          }else if(r.revision!==entry.revision||before.length>=50||digest(r,before)!==entry.digest)throw conflict();
          locked.set(r.issue_id,r);historyById.set(r.issue_id,before);
        }
        for(const unitId of [...new Set(entries.map(e=>e.unitId))].sort())await unit(db,actor.tenantId,unitId);
        for(const r of locked.values())if(!r.reviewer_id||!await reviewerEligible(db,actor.tenantId,r,r.reviewer_id))throw conflict();
        const receipt=(r:Row,e:Evidence)=>({issueId:r.issue_id,unitId:r.unit_id,revision:r.revision,evidenceId:e.evidence_id,order:e.ordinal,kind:e.kind,sourceRef:e.source_ref,notes:e.notes});
        if(retained.size||recover){
          if(retained.size!==entries.length)throw conflict();
          return {created:false,receipts:entries.map(e=>receipt(locked.get(e.issueId)!,retained.get(e.issueId)!))};
        }
        const receipts=[];
        for(const entry of entries){
          const r=locked.get(entry.issueId)!,before=historyById.get(entry.issueId)!;
          const inserted=await db.query<Evidence>(`INSERT INTO hoa_internal_issue_evidence(tenant_id,issue_id,evidence_id,author_id,ordinal,kind,source_ref,notes)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${evidenceFields}`,[actor.tenantId,r.issue_id,entry.evidenceId,actor.userId,before.length+1,entry.kind,entry.sourceRef,entry.notes]);
          const updated=await db.query<Row>(`UPDATE hoa_internal_issues SET revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 AND revision=$3 RETURNING ${fields}`,[actor.tenantId,r.issue_id,entry.revision]);
          if(updated.rows.length!==1)throw conflict();
          receipts.push(receipt(updated.rows[0],inserted.rows[0]));
        }
        return {created:true,receipts};
      });
    },
    addEvidence(actor:PropertyActor,id:string,key:string,input:{kind:Evidence['kind'];sourceRef:string;notes:string;revision?:number}){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||!(r.author_id===actor.userId||r.investigator_id===actor.userId&&await officer(db,actor.tenantId,actor.userId)))throw missing();
        const before=await history(db,actor.tenantId,id),previous=before.find(e=>e.evidence_id===key);
        if(previous){
          // A retry can recover this exact immutable receipt but never writes into a newer or retired issue.
          if(previous.author_id!==actor.userId||previous.kind!==input.kind||previous.source_ref!==input.sourceRef||previous.notes!==input.notes)throw conflict();
          return {created:false,issue:small(r),evidence:evidenceView(previous)};
        }
        if(r.resolved_at||before.length>=50||(input.revision!==undefined&&r.revision!==input.revision))throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        const inserted=await db.query<Evidence>(`
          INSERT INTO hoa_internal_issue_evidence(tenant_id,issue_id,evidence_id,author_id,ordinal,kind,source_ref,notes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${evidenceFields}
        `,[actor.tenantId,id,key,actor.userId,before.length+1,input.kind,input.sourceRef,input.notes]);
        const advanced=await db.query<Row>(`
          UPDATE hoa_internal_issues SET revision=revision+1 WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id]);
        return {created:true,issue:small(advanced.rows[0]),evidence:evidenceView(inserted.rows[0])};
      });
    },
    resolveAppeal(actor:PropertyActor,id:string,input:AppealInput){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.reviewer_id!==actor.userId)throw missing();
        if(r.revision!==input.revision||!r.unit_id)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        if(!await reviewerEligible(db,actor.tenantId,r,actor.userId))throw conflict();
        const records=await history(db,actor.tenantId,id),selected=records.find(e=>e.evidence_id===input.appealEvidenceId);
        if(!selected||selected.kind!=='appeal_record'||digest(r,records)!==input.digest||
          (input.outcome==='cure_recorded'&&!records.some(e=>e.kind==='cure_check')))throw conflict();
        const marker:AppealMarker={issueId:id,unitId:r.unit_id,revision:r.revision,appealEvidenceId:selected.evidence_id,
          appealEvidenceDigest:appealEvidenceDigest(selected),reviewDigest:input.digest,
          resolutionHash:hash([input.digest,input.outcome,input.reason]),outcome:input.outcome};
        if(r.resolved_at){
          const prior=await readAppeal(db,actor.tenantId,r,records);
          if(!prior||hash([prior])!==hash([marker])||r.resolution_reason!==input.reason)throw conflict();
          return {issue:full(r,records),appealDisposition:prior};
        }
        await recordLinkedMaintenanceReview(db,actor,r,records,input.outcome,input.reviewedMaintenanceDigest);
        const updated=await db.query<Row>(`UPDATE hoa_internal_issues SET outcome=$3,resolution_reason=$4,resolution_hash=$5,resolved_at=now()
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}`,[actor.tenantId,id,input.outcome,input.reason,marker.resolutionHash]);
        // Keep the native issue outcome authoritative. The redacted selected-appeal
        // witness is purely internal evidence; missing/corrupt witness cannot imply a legal hearing.
        const inserted=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private internal appeal disposition receipt','recorded',$6::jsonb)
          ON CONFLICT(id) DO NOTHING RETURNING id`,[appealKey(actor.tenantId,id),actor.tenantId,actor.userId,propertyModuleSlug,appealKind,JSON.stringify(marker)]);
        if(inserted.rowCount!==1)throw conflict();
        return {issue:full(updated.rows[0],records),appealDisposition:marker};
      });
    },
    reviewRound(actor:PropertyActor,entries:{issueId:string;unitId:string;revision:number;digest:string;outcome:NonNullable<Row['outcome']>;reason:string}[],recover=false){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.issueId)).size!==entries.length)throw conflict();
        const locked=new Map<string,Row>();
        for(const entry of [...entries].sort((a,b)=>a.issueId.localeCompare(b.issueId))){
          const r=await issue(db,actor.tenantId,entry.issueId,'write');
          if(!r||r.reviewer_id!==actor.userId||r.unit_id!==entry.unitId)throw missing();
          if(r.revision!==entry.revision)throw conflict();locked.set(r.issue_id,r);
        }
        for(const unitId of [...new Set(entries.map(e=>e.unitId))].sort())await unit(db,actor.tenantId,unitId);
        for(const entry of entries){
          const r=locked.get(entry.issueId)!,records=await history(db,actor.tenantId,r.issue_id);
          if(!await reviewerEligible(db,actor.tenantId,r,actor.userId)||digest(r,records)!==entry.digest||
            !records.length||records.some(e=>e.kind==='appeal_record')||
            (entry.outcome==='cure_recorded'&&!records.some(e=>e.kind==='cure_check')))throw conflict();
          if(!r.resolved_at&&entry.outcome==='cure_recorded'&&await hasLinkedMaintenanceCheck(db,actor,r))throw conflict();
          if(r.resolved_at&&(r.outcome!==entry.outcome||r.resolution_reason!==entry.reason||
            r.resolution_hash!==hash([entry.digest,entry.outcome,entry.reason])))throw conflict();
        }
        const prior=entries.filter(entry=>!!locked.get(entry.issueId)!.resolved_at);
        const receipt=(r:Row)=>({issueId:r.issue_id,unitId:r.unit_id,revision:r.revision,outcome:r.outcome,resolutionHash:r.resolution_hash,resolvedAt:r.resolved_at});
        if(prior.length||recover){
          if(prior.length!==entries.length)throw conflict();
          const first=locked.get(entries[0].issueId)!.resolved_at!;
          if([...locked.values()].some(r=>r.resolved_at?.getTime()!==first.getTime()))throw conflict();
          return {created:false,receipts:entries.map(e=>receipt(locked.get(e.issueId)!))};
        }
        const receipts=[];
        for(const entry of entries){
          const result=await db.query<Row>(`UPDATE hoa_internal_issues SET outcome=$3,resolution_reason=$4,resolution_hash=$5,resolved_at=now()
            WHERE tenant_id=$1 AND issue_id=$2 AND resolved_at IS NULL RETURNING ${fields}`,[actor.tenantId,entry.issueId,entry.outcome,entry.reason,hash([entry.digest,entry.outcome,entry.reason])]);
          if(result.rows.length!==1)throw conflict();receipts.push(receipt(result.rows[0]));
        }
        return {created:true,receipts};
      });
    },
    resolve(actor:PropertyActor,id:string,revision:number,snapshot:string,outcome:NonNullable<Row['outcome']>,reason:string,reviewedMaintenanceDigest?:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.reviewer_id!==actor.userId)throw missing();
        if(r.revision!==revision)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        if(!(await reviewerEligible(db,actor.tenantId,r,actor.userId)))throw conflict();
        const records=await history(db,actor.tenantId,id);
        if(digest(r,records)!==snapshot||!records.length||(outcome==='cure_recorded'&&!records.some(e=>e.kind==='cure_check')))throw conflict();
        if(r.resolved_at){
          if(r.outcome!==outcome||r.resolution_reason!==reason)throw conflict();
          return full(r,records);
        }
        await recordLinkedMaintenanceReview(db,actor,r,records,outcome,reviewedMaintenanceDigest);
        const updated=await db.query<Row>(`
          UPDATE hoa_internal_issues SET outcome=$3,resolution_reason=$4,resolution_hash=$5,resolved_at=now()
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,outcome,reason,hash([snapshot,outcome,reason])]);
        return full(updated.rows[0],records);
      });
    },
  };
}
