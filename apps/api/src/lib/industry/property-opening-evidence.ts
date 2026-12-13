import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Intake={intake_id:string;unit_id:string|null;owner_account_id:string|null;owner_receipt_id:string;as_of:string};
type Opening={opening_id:string;intake_id:string;unit_snapshot:string;owner_receipt_snapshot:string;as_of:string;opening_cents:number;
  source_code:string;note:string;created_by:string|null;recorded_at:Date;reviewed_by:string|null;reviewed_at:Date|null;review_hash:string|null};
type Proposal={expectedOwnerReceiptId:string;openingCents:number;sourceCode:string;note:string};
const fields='opening_id,intake_id,unit_snapshot,owner_receipt_snapshot,as_of::text,opening_cents,source_code,note,created_by,recorded_at,reviewed_by,reviewed_at,review_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digest=(r:Opening)=>hash([r.opening_id,r.intake_id,r.unit_snapshot,r.owner_receipt_snapshot,r.as_of,r.opening_cents,r.source_code,r.note]);
const view=(r:Opening)=>({id:r.opening_id,intakeId:r.intake_id,unitId:r.unit_snapshot,ownerReceiptId:r.owner_receipt_snapshot,
  asOf:r.as_of,openingCents:r.opening_cents,sourceCode:r.source_code,note:r.note,digest:digest(r),recordedAt:r.recorded_at,
  reviewedAt:r.reviewed_at,reviewHash:r.review_hash});
const statement=(r:Opening)=>r.reviewed_at&&r.review_hash?{
  kind:'SYNTHETIC_HOA_OPENING_STATEMENT',id:r.opening_id,unitId:r.unit_snapshot,ownerReceiptId:r.owner_receipt_snapshot,
  asOf:r.as_of,openingCents:r.opening_cents,reviewedAt:r.reviewed_at,reviewHash:r.review_hash,nonPosting:true,
}:null;

export async function applyPropertyOpeningEvidenceSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_opening_cent_evidence(
      tenant_id varchar(36) NOT NULL,
      opening_id uuid NOT NULL,
      intake_id uuid NOT NULL,
      unit_snapshot varchar(36) NOT NULL,
      owner_receipt_snapshot uuid NOT NULL,
      as_of date NOT NULL,
      opening_cents integer NOT NULL CHECK(opening_cents BETWEEN -100000000 AND 100000000),
      source_code text NOT NULL CHECK(char_length(source_code) BETWEEN 4 AND 100),
      note text NOT NULL CHECK(char_length(note) BETWEEN 8 AND 500),
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at timestamptz,
      review_hash varchar(64),
      PRIMARY KEY(tenant_id,opening_id),
      CONSTRAINT hoa_opening_cent_intake_once UNIQUE(tenant_id,intake_id),
      CONSTRAINT hoa_opening_cent_intake_fk FOREIGN KEY(tenant_id,intake_id)
        REFERENCES hoa_accounting_intakes(tenant_id,intake_id) ON DELETE CASCADE,
      CONSTRAINT hoa_opening_cent_review CHECK((reviewed_at IS NULL AND reviewed_by IS NULL AND review_hash IS NULL)
        OR (reviewed_at IS NOT NULL AND review_hash IS NOT NULL AND review_hash ~ '^[a-f0-9]{64}$'
          AND (created_by IS NULL OR reviewed_by IS NULL OR created_by<>reviewed_by)))
    );
  `);
}
export async function verifyPropertyOpeningEvidenceSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_opening_cent_evidence_pkey','p',NULL),('hoa_opening_cent_intake_once','u',NULL),
        ('hoa_opening_cent_intake_fk','f','c'),('hoa_opening_cent_evidence_created_by_fkey','f','n'),
        ('hoa_opening_cent_evidence_reviewed_by_fkey','f','n'),('hoa_opening_cent_evidence_opening_cents_check','c',NULL),
        ('hoa_opening_cent_review','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_opening_cent_evidence') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA synthetic opening evidence schema incomplete');
}
export function propertyOpeningEvidenceService(pool:Pick<Pool,'connect'>){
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
  async function intake(db:Query,tenant:string,id:string){
    const result=await db.query<Intake>(`
      SELECT intake_id,unit_id,owner_account_id,owner_receipt_id,as_of::text FROM hoa_accounting_intakes
      WHERE tenant_id=$1 AND intake_id=$2 FOR SHARE
    `,[tenant,id]);
    if(!result.rows[0])throw missing();
    return result.rows[0];
  }
  async function validatePin(db:Query,tenant:string,i:Intake){
    if(!i.unit_id||!i.owner_account_id)throw conflict();
    const unit=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR UPDATE
    `,[tenant,i.unit_id]);
    if(!unit.rows.length)throw conflict();
    const owner=await db.query<{transfer_id:string;owner_user_id:string}>(`
      SELECT pinned.transfer_id,pinned.owner_user_id FROM (
        SELECT o.transfer_id,o.owner_user_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=$1 AND o.unit_key=$2
          AND o.effective_on<=$3::date AND $3::date<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1
      )pinned JOIN tenant_users m ON m.tenant_id=$1 AND m.user_id=pinned.owner_user_id
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
    `,[tenant,i.unit_id,i.as_of]);
    if(owner.rows[0]?.transfer_id!==i.owner_receipt_id||owner.rows[0].owner_user_id!==i.owner_account_id)throw conflict();
  }
  async function opening(db:Query,tenant:string,id:string,lock=false){
    const result=await db.query<Opening>(`
      SELECT ${fields} FROM hoa_opening_cent_evidence WHERE tenant_id=$1 AND opening_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  return{
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const available=await db.query<Intake & {unit_name:string}>(`
          SELECT i.intake_id,i.unit_id,i.owner_receipt_id,i.as_of::text,concat_ws(' · ',u.data->>'propertyName',u.data->>'unitCode') AS unit_name
          FROM hoa_accounting_intakes i JOIN module_workflow_items u ON u.id=i.unit_id AND u.tenant_id=i.tenant_id AND u.deleted_at IS NULL AND u.status='active'
          WHERE i.tenant_id=$1 AND i.owner_account_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM hoa_opening_cent_evidence o WHERE o.tenant_id=i.tenant_id AND o.intake_id=i.intake_id)
          ORDER BY i.as_of DESC,i.intake_id LIMIT 100
        `,[actor.tenantId]);
        const rows=await db.query<Opening>(`
          SELECT ${fields} FROM hoa_opening_cent_evidence WHERE tenant_id=$1 ORDER BY recorded_at DESC,opening_id LIMIT 100
        `,[actor.tenantId]);
        return {intakes:available.rows.map(i=>({id:i.intake_id,unitId:i.unit_id,unitName:i.unit_name,ownerReceiptId:i.owner_receipt_id,asOf:i.as_of})),
          openings:rows.rows.map(r=>({id:r.opening_id,unitId:r.unit_snapshot,asOf:r.as_of,reviewedAt:r.reviewed_at}))};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await opening(db,actor.tenantId,id);
        if(!r)throw missing();
        const i=await intake(db,actor.tenantId,r.intake_id);
        return {opening:view(r),statement:statement(r),canReview:!r.reviewed_at&&Boolean(r.created_by&&i.owner_account_id&&r.created_by!==actor.userId
          &&i.owner_account_id!==actor.userId)};
      });
    },
    propose(actor:PropertyActor,id:string,intakeId:string,input:Proposal){
      return managed(actor,async db=>{
        const exact=(r:Opening)=>r.created_by===actor.userId&&r.intake_id===intakeId&&r.owner_receipt_snapshot===input.expectedOwnerReceiptId
          &&r.opening_cents===input.openingCents&&r.source_code===input.sourceCode&&r.note===input.note;
        const before=await opening(db,actor.tenantId,id);
        if(before){if(!exact(before))throw conflict();return {created:false,opening:view(before)};}
        const i=await intake(db,actor.tenantId,intakeId);
        if(i.owner_receipt_id!==input.expectedOwnerReceiptId)throw conflict();
        await validatePin(db,actor.tenantId,i);
        const saved=await db.query<Opening>(`
          INSERT INTO hoa_opening_cent_evidence(tenant_id,opening_id,intake_id,unit_snapshot,owner_receipt_snapshot,as_of,opening_cents,source_code,note,created_by)
          VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,intakeId,i.unit_id,i.owner_receipt_id,i.as_of,input.openingCents,input.sourceCode,input.note,actor.userId]);
        if(saved.rows[0])return {created:true,opening:view(saved.rows[0])};
        const existing=await opening(db,actor.tenantId,id);
        if(!existing||!exact(existing))throw conflict();
        return {created:false,opening:view(existing)};
      });
    },
    approve(actor:PropertyActor,id:string,expectedDigest:string){
      return managed(actor,async db=>{
        const r=await opening(db,actor.tenantId,id,true);
        if(!r)throw missing();
        if(digest(r)!==expectedDigest)throw conflict();
        if(r.reviewed_at){
          if(r.reviewed_by!==actor.userId)throw conflict();
          return {opening:view(r),statement:statement(r)};
        }
        const i=await intake(db,actor.tenantId,r.intake_id);
        if(!r.created_by||r.created_by===actor.userId||!i.owner_account_id||i.owner_account_id===actor.userId||i.unit_id!==r.unit_snapshot||
           i.as_of!==r.as_of||i.owner_receipt_id!==r.owner_receipt_snapshot)throw conflict();
        await validatePin(db,actor.tenantId,i);
        const verified=await db.query<Opening>(`
          UPDATE hoa_opening_cent_evidence SET reviewed_at=now(),reviewed_by=$3,review_hash=$4
          WHERE tenant_id=$1 AND opening_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,actor.userId,hash([expectedDigest,'synthetic_opening_evidence_reviewed'])]);
        return {opening:view(verified.rows[0]),statement:statement(verified.rows[0])};
      });
    },
  };
}
