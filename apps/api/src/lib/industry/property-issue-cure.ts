import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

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
const status=(r:Row)=>r.resolved_at?'reviewed':(r.reviewer_id||r.investigator_id)?'routed':'unrouted';
const evidenceView=(e:Evidence)=>({id:e.evidence_id,order:e.ordinal,kind:e.kind,sourceRef:e.source_ref,notes:e.notes});
const small=(r:Row)=>({id:r.issue_id,unitId:r.unit_id,title:r.title,dueOn:r.due_on,revision:r.revision,status:status(r)});
const digest=(r:Row,items:Evidence[])=>hash([r.issue_id,r.unit_id,r.title,r.summary,r.due_on,r.represented_on,r.owner_receipt_id,
  r.investigator_id,r.reviewer_id,r.revision,items.map(e=>[e.evidence_id,e.ordinal,e.kind,e.source_ref,e.notes])]);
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
  async function unit(db:Query,tenant:string,id:string|null,lock=true){
    if(!id)throw missing();
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    if(result.rows.length!==1)throw missing();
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
  async function reviewerEligible(db:Query,tenant:string,r:Row,user:string){
    if(!r.author_id||!r.unit_id||user===r.author_id||user===r.investigator_id||user===r.owner_account_id||!(await officer(db,tenant,user)))return false;
    const conflicts=await db.query(`
      SELECT 1 WHERE EXISTS(SELECT 1 FROM hoa_case_residents p WHERE p.tenant_id=$1 AND p.unit_id=$2 AND p.user_id=$3 AND p.active)
        OR (SELECT o.owner_user_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=$1 AND o.unit_key=$2
          AND o.effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1)=$3
        OR EXISTS(SELECT 1 FROM hoa_internal_issue_evidence e WHERE e.tenant_id=$1 AND e.issue_id=$4 AND e.author_id=$3)
    `,[tenant,r.unit_id,user,r.issue_id]);
    return conflicts.rows.length===0;
  }
  return{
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
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id);
        if(!r)throw missing();
        const author=r.author_id===actor.userId;
        const investigator=r.investigator_id===actor.userId&&await officer(db,actor.tenantId,actor.userId);
        const reviewer=r.reviewer_id===actor.userId&&await reviewerEligible(db,actor.tenantId,r,actor.userId);
        const evidence=author||investigator||reviewer?await history(db,actor.tenantId,id):null;
        return {current:evidence?full(r,evidence):small(r),canRoute:author&&!r.reviewer_id&&!r.investigator_id&&!r.resolved_at,
          canAdd:(author||investigator)&&!r.resolved_at,canResolve:reviewer&&!r.resolved_at&&Boolean(evidence?.length)};
      });
    },
    route(actor:PropertyActor,id:string,revision:number,investigatorId:string,reviewerId:string){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||r.author_id!==actor.userId)throw missing();
        if(r.investigator_id===investigatorId&&r.reviewer_id===reviewerId&&r.revision===revision+1)return small(r);
        if(r.revision!==revision||r.reviewer_id||r.investigator_id||r.resolved_at||investigatorId===reviewerId)throw conflict();
        await unit(db,actor.tenantId,r.unit_id);
        if(!(await officer(db,actor.tenantId,investigatorId))||!(await reviewerEligible(db,actor.tenantId,r,reviewerId)))throw conflict();
        const result=await db.query<Row>(`
          UPDATE hoa_internal_issues SET investigator_id=$3,reviewer_id=$4,revision=revision+1
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,investigatorId,reviewerId]);
        return small(result.rows[0]);
      });
    },
    addEvidence(actor:PropertyActor,id:string,key:string,input:{kind:Evidence['kind'];sourceRef:string;notes:string}){
      return managed(actor,async db=>{
        const r=await issue(db,actor.tenantId,id,'write');
        if(!r||!(r.author_id===actor.userId||r.investigator_id===actor.userId&&await officer(db,actor.tenantId,actor.userId)))throw missing();
        const before=await history(db,actor.tenantId,id),previous=before.find(e=>e.evidence_id===key);
        if(previous){
          if(previous.author_id!==actor.userId||previous.kind!==input.kind||previous.source_ref!==input.sourceRef||previous.notes!==input.notes)throw conflict();
          return {created:false,issue:small(r),evidence:evidenceView(previous)};
        }
        if(r.resolved_at||before.length>=50)throw conflict();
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
    resolve(actor:PropertyActor,id:string,revision:number,snapshot:string,outcome:NonNullable<Row['outcome']>,reason:string){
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
        const updated=await db.query<Row>(`
          UPDATE hoa_internal_issues SET outcome=$3,resolution_reason=$4,resolution_hash=$5,resolved_at=now()
          WHERE tenant_id=$1 AND issue_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,outcome,reason,hash([snapshot,outcome,reason])]);
        return full(updated.rows[0],records);
      });
    },
  };
}
