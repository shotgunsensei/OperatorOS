import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Source={intake_id:string;entry_id:string;unit_id:string;owner_receipt_id:string;owner_account_id:string|null;amount_cents:number;recorded_on:string;seal_hash:string};
type Comparison={comparison_id:string;intake_id:string;evidence_id:string;unit_snapshot:string;owner_receipt_snapshot:string;source_hash:string;
  evidence_cents:number;evidence_on:string;row_token:string;row_cents:number;row_on:string;author_id:string|null;recorded_at:Date;
  acknowledged_by:string|null;acknowledged_at:Date|null;outcome:'exact'|'exception'|null;reason:string|null;ack_hash:string|null};
type Proposal={intakeId:string;evidenceId:string;sourceDigest:string;rowToken:string;rowCents:number;rowOn:string};
const fields='comparison_id,intake_id,evidence_id,unit_snapshot,owner_receipt_snapshot,source_hash,evidence_cents,evidence_on::text,row_token,row_cents,row_on::text,author_id,recorded_at,acknowledged_by,acknowledged_at,outcome,reason,ack_hash';
const sourceFields='i.intake_id,e.entry_id,i.unit_id,i.owner_receipt_id,i.owner_account_id,e.amount_cents,e.recorded_on::text,e.seal_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const sourceDigest=(s:Source)=>hash([s.intake_id,s.entry_id,s.unit_id,s.owner_receipt_id,s.amount_cents,s.recorded_on,s.seal_hash]);
const digest=(r:Comparison)=>hash([r.comparison_id,r.source_hash,r.row_token,r.row_cents,r.row_on,r.evidence_cents,r.evidence_on]);
const comparisonView=(r:Comparison)=>({id:r.comparison_id,unitId:r.unit_snapshot,ownerReceiptId:r.owner_receipt_snapshot,evidenceId:r.evidence_id,
  sourceDigest:r.source_hash,evidenceCents:r.evidence_cents,evidenceOn:r.evidence_on,rowToken:r.row_token,rowCents:r.row_cents,rowOn:r.row_on,
  differenceCents:r.row_cents-r.evidence_cents,dateMatches:r.row_on===r.evidence_on,digest:digest(r),recordedAt:r.recorded_at,
  acknowledgedAt:r.acknowledged_at,outcome:r.outcome,reason:r.reason,acknowledgmentHash:r.ack_hash,noSettlement:true});

export async function applyPropertyReconciliationEvidenceSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_synthetic_reconciliation_comparisons(
      tenant_id varchar(36) NOT NULL,
      comparison_id uuid NOT NULL,
      intake_id uuid NOT NULL,
      evidence_id uuid NOT NULL,
      unit_snapshot varchar(36) NOT NULL,
      owner_receipt_snapshot uuid NOT NULL,
      source_hash varchar(64) NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
      evidence_cents integer NOT NULL CHECK(evidence_cents BETWEEN 1 AND 100000000),
      evidence_on date NOT NULL,
      row_token varchar(52) NOT NULL CHECK(row_token ~ '^FIXTURE-[A-Z0-9][A-Z0-9_.-]{2,43}$'),
      row_cents integer NOT NULL CHECK(row_cents BETWEEN 1 AND 100000000),
      row_on date NOT NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      acknowledged_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      acknowledged_at timestamptz,
      outcome text,
      reason text,
      ack_hash varchar(64),
      PRIMARY KEY(tenant_id,comparison_id),
      CONSTRAINT hoa_synth_reconciliation_evidence_once UNIQUE(tenant_id,intake_id,evidence_id),
      CONSTRAINT hoa_synth_reconciliation_fixture_once UNIQUE(tenant_id,row_token),
      CONSTRAINT hoa_synth_reconciliation_evidence_fk FOREIGN KEY(tenant_id,intake_id,evidence_id)
        REFERENCES hoa_accounting_evidence(tenant_id,intake_id,entry_id) ON DELETE CASCADE,
      CONSTRAINT hoa_synth_reconciliation_ack CHECK(
        (acknowledged_at IS NULL AND acknowledged_by IS NULL AND outcome IS NULL AND reason IS NULL AND ack_hash IS NULL)
        OR (acknowledged_at IS NOT NULL AND outcome IS NOT NULL AND ack_hash IS NOT NULL AND ack_hash ~ '^[a-f0-9]{64}$'
          AND (author_id IS NULL OR acknowledged_by IS NULL OR author_id<>acknowledged_by)
          AND ((outcome='exact' AND row_cents=evidence_cents AND row_on=evidence_on AND reason IS NULL)
            OR (outcome='exception' AND (row_cents<>evidence_cents OR row_on<>evidence_on)
              AND reason IS NOT NULL AND char_length(reason) BETWEEN 8 AND 400))))
    );
  `);
}
export async function verifyPropertyReconciliationEvidenceSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_synthetic_reconciliation_comparisons_pkey','p',NULL),('hoa_synth_reconciliation_evidence_once','u',NULL),
        ('hoa_synth_reconciliation_fixture_once','u',NULL),('hoa_synth_reconciliation_evidence_fk','f','c'),
        ('hoa_synth_reconciliation_ack','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_synthetic_reconciliation_comparisons') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA synthetic comparison schema incomplete');
}
export function propertyReconciliationEvidenceService(pool:Pick<Pool,'connect'>){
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
  async function source(db:Query,tenant:string,intake:string,id:string,lock=false){
    if(lock){
      const record=await db.query(`SELECT 1 FROM hoa_accounting_intakes WHERE tenant_id=$1 AND intake_id=$2 FOR UPDATE`,[tenant,intake]);
      if(!record.rows.length)return null;
    }
    const found=await db.query<Source>(`
      SELECT ${sourceFields}
      FROM hoa_accounting_intakes i JOIN hoa_accounting_evidence e ON e.tenant_id=i.tenant_id AND e.intake_id=i.intake_id
      JOIN module_workflow_items u ON u.tenant_id=i.tenant_id AND u.id=i.unit_id AND u.module_slug='hoa-property-management'
        AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
      WHERE i.tenant_id=$1 AND i.intake_id=$2 AND e.entry_id=$3 AND e.kind='historical_credit' AND e.sealed_at IS NOT NULL
        AND e.seal_hash IS NOT NULL AND i.owner_account_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM hoa_accounting_evidence reversal WHERE reversal.tenant_id=e.tenant_id AND reversal.intake_id=e.intake_id
          AND reversal.related_id=e.entry_id AND reversal.kind='reversal' AND reversal.sealed_at IS NOT NULL)
    `,[tenant,intake,id]);
    return found.rows[0]??null;
  }
  async function comparison(db:Query,tenant:string,id:string,lock=false){
    const found=await db.query<Comparison>(`
      SELECT ${fields} FROM hoa_synthetic_reconciliation_comparisons WHERE tenant_id=$1 AND comparison_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  return{
    list(actor:PropertyActor){
      return managed(actor,async db=>{
        const candidates=await db.query<Source>(`
          SELECT ${sourceFields}
          FROM hoa_accounting_intakes i JOIN hoa_accounting_evidence e ON e.tenant_id=i.tenant_id AND e.intake_id=i.intake_id
          JOIN module_workflow_items u ON u.tenant_id=i.tenant_id AND u.id=i.unit_id AND u.module_slug='hoa-property-management'
            AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
          WHERE i.tenant_id=$1 AND e.kind='historical_credit' AND e.sealed_at IS NOT NULL AND e.seal_hash IS NOT NULL AND i.owner_account_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM hoa_accounting_evidence reversal WHERE reversal.tenant_id=e.tenant_id AND reversal.intake_id=e.intake_id
            AND reversal.related_id=e.entry_id AND reversal.kind='reversal' AND reversal.sealed_at IS NOT NULL)
          AND NOT EXISTS(SELECT 1 FROM hoa_synthetic_reconciliation_comparisons r WHERE r.tenant_id=e.tenant_id AND r.intake_id=e.intake_id AND r.evidence_id=e.entry_id)
          ORDER BY e.sealed_at DESC,e.entry_id LIMIT 100
        `,[actor.tenantId]);
        const rows=await db.query<Comparison>(`
          SELECT ${fields} FROM hoa_synthetic_reconciliation_comparisons WHERE tenant_id=$1 ORDER BY recorded_at DESC,comparison_id LIMIT 100
        `,[actor.tenantId]);
        return {candidates:candidates.rows.map(s=>({intakeId:s.intake_id,evidenceId:s.entry_id,unitId:s.unit_id,ownerReceiptId:s.owner_receipt_id,
          evidenceCents:s.amount_cents,evidenceOn:s.recorded_on,sourceDigest:sourceDigest(s)})),
          comparisons:rows.rows.map(r=>({id:r.comparison_id,rowToken:r.row_token,outcome:r.outcome}))};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await comparison(db,actor.tenantId,id);
        if(!r)throw missing();
        const candidate=await source(db,actor.tenantId,r.intake_id,r.evidence_id);
        const sourceCurrent=Boolean(candidate&&sourceDigest(candidate)===r.source_hash);
        return {comparison:comparisonView(r),sourceCurrent,canAcknowledge:!r.acknowledged_at&&sourceCurrent&&Boolean(r.author_id
          &&r.author_id!==actor.userId&&candidate?.owner_account_id!==actor.userId)};
      });
    },
    propose(actor:PropertyActor,id:string,input:Proposal){
      return managed(actor,async db=>{
        const matches=(r:Comparison)=>r.author_id===actor.userId&&r.intake_id===input.intakeId&&r.evidence_id===input.evidenceId&&
          r.source_hash===input.sourceDigest&&r.row_token===input.rowToken&&r.row_cents===input.rowCents&&r.row_on===input.rowOn;
        const previous=await comparison(db,actor.tenantId,id);
        if(previous){if(!matches(previous))throw conflict();return {created:false,comparison:comparisonView(previous)};}
        const s=await source(db,actor.tenantId,input.intakeId,input.evidenceId,true);
        if(!s||sourceDigest(s)!==input.sourceDigest)throw conflict();
        const date=await db.query<{historical:boolean}>(`SELECT $1::date<=(now() AT TIME ZONE 'UTC')::date AS historical`,[input.rowOn]);
        if(!date.rows[0]?.historical)throw conflict();
        const exists=await db.query(`
          SELECT 1 FROM hoa_synthetic_reconciliation_comparisons WHERE tenant_id=$1 AND intake_id=$2 AND evidence_id=$3
        `,[actor.tenantId,s.intake_id,s.entry_id]);
        if(exists.rows.length){
          const concurrent=await comparison(db,actor.tenantId,id);
          if(concurrent&&matches(concurrent))return {created:false,comparison:comparisonView(concurrent)};
          throw conflict();
        }
        const written=await db.query<Comparison>(`
          INSERT INTO hoa_synthetic_reconciliation_comparisons(tenant_id,comparison_id,intake_id,evidence_id,unit_snapshot,owner_receipt_snapshot,
            source_hash,evidence_cents,evidence_on,row_token,row_cents,row_on,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12::date,$13) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,s.intake_id,s.entry_id,s.unit_id,s.owner_receipt_id,input.sourceDigest,s.amount_cents,s.recorded_on,input.rowToken,input.rowCents,input.rowOn,actor.userId]);
        if(written.rows[0])return {created:true,comparison:comparisonView(written.rows[0])};
        const raced=await comparison(db,actor.tenantId,id);
        if(!raced||!matches(raced))throw conflict();
        return {created:false,comparison:comparisonView(raced)};
      });
    },
    acknowledge(actor:PropertyActor,id:string,expected:string,outcome:'exact'|'exception',reason:string|null){
      return managed(actor,async db=>{
        const r=await comparison(db,actor.tenantId,id,true);
        if(!r)throw missing();
        if(digest(r)!==expected)throw conflict();
        if(r.acknowledged_at){
          if(r.acknowledged_by!==actor.userId||r.outcome!==outcome||r.reason!==reason)throw conflict();
          return comparisonView(r);
        }
        const s=await source(db,actor.tenantId,r.intake_id,r.evidence_id,true);
        if(!s||sourceDigest(s)!==r.source_hash||!r.author_id||r.author_id===actor.userId||s.owner_account_id===actor.userId)throw conflict();
        const exact=r.row_cents===r.evidence_cents&&r.row_on===r.evidence_on;
        if(exact!==(outcome==='exact')||exact!==(reason===null))throw conflict();
        const stored=await db.query<Comparison>(`
          UPDATE hoa_synthetic_reconciliation_comparisons SET acknowledged_by=$3,acknowledged_at=now(),outcome=$4,reason=$5,ack_hash=$6
          WHERE tenant_id=$1 AND comparison_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,actor.userId,outcome,reason,hash([expected,outcome,reason,'synthetic_nonsettlement_acknowledgment'])]);
        return comparisonView(stored.rows[0]);
      });
    },
  };
}
