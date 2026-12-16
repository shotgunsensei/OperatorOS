import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Source={review_id:string;job_id:string;quote_reference:string;quote_cents:number;quote_by:string|null;
  invoice_reference:string;invoice_cents:number;invoice_by:string|null;variance_reason:string|null;approved_at:Date;accepted_at:Date};
type Entry={evidence_id:string;review_id:string;source_digest:string;reference_code:string;amount_cents:number;occurred_on:string;
  recorded_by:string|null;recorded_at:Date;verified_by:string|null;verified_at:Date|null;verification_note:string|null;verification_hash:string|null};
type Proposal={reviewId:string;sourceDigest:string;referenceCode:string;amountCents:number;occurredOn:string};
const entryFields='evidence_id,review_id,source_digest,reference_code,amount_cents,occurred_on::text,recorded_by,recorded_at,verified_by,verified_at,verification_note,verification_hash';
const sourceFields='r.review_id,r.job_id,r.quote_reference,r.quote_cents,r.quote_by,r.invoice_reference,r.invoice_cents,r.invoice_by,r.variance_reason,r.approved_at,w.accepted_at';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sourceDigest=(s:Source)=>hash([s.review_id,s.job_id,s.quote_reference,s.quote_cents,s.invoice_reference,s.invoice_cents,
  s.variance_reason,s.approved_at.toISOString(),s.accepted_at.toISOString()]);
const evidenceDigest=(s:Entry)=>hash([s.evidence_id,s.review_id,s.source_digest,s.reference_code,s.amount_cents,s.occurred_on]);
const view=(r:Entry)=>({id:r.evidence_id,reviewId:r.review_id,sourceDigest:r.source_digest,referenceCode:r.reference_code,amountCents:r.amount_cents,
  occurredOn:r.occurred_on,recordedAt:r.recorded_at,verifiedAt:r.verified_at,verificationNote:r.verification_note,
  verificationHash:r.verification_hash,digest:evidenceDigest(r)});
export async function applyPropertyHistoricalVendorRefSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_vendor_historical_refs(
      tenant_id varchar(36) NOT NULL,
      evidence_id uuid NOT NULL,
      review_id uuid NOT NULL,
      source_digest varchar(64) NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
      reference_code text NOT NULL CHECK(char_length(reference_code) BETWEEN 4 AND 100),
      amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 1 AND 100000000),
      occurred_on date NOT NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      verified_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      verified_at timestamptz,
      verification_note text,
      verification_hash varchar(64),
      PRIMARY KEY(tenant_id,evidence_id),
      CONSTRAINT hoa_vendor_historical_ref_closeout_once UNIQUE(tenant_id,review_id),
      CONSTRAINT hoa_vendor_historical_ref_closeout_fk FOREIGN KEY(tenant_id,review_id)
        REFERENCES hoa_vendor_closeout_reviews(tenant_id,review_id) ON DELETE CASCADE,
      CONSTRAINT hoa_vendor_historical_ref_verify CHECK((verified_at IS NULL AND verified_by IS NULL AND verification_note IS NULL AND verification_hash IS NULL) OR
        (verified_at IS NOT NULL AND verification_note IS NOT NULL AND char_length(verification_note) BETWEEN 8 AND 300
         AND verification_hash IS NOT NULL AND verification_hash ~ '^[a-f0-9]{64}$' AND
         (recorded_by IS NULL OR verified_by IS NULL OR recorded_by<>verified_by)))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_vendor_historical_ref_code
      ON hoa_vendor_historical_refs(tenant_id,lower(reference_code));
  `);
}
export async function verifyPropertyHistoricalVendorRefSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_vendor_historical_refs_pkey','p',NULL),('hoa_vendor_historical_ref_closeout_once','u',NULL),
        ('hoa_vendor_historical_ref_closeout_fk','f','c'),('hoa_vendor_historical_refs_recorded_by_fkey','f','n'),
        ('hoa_vendor_historical_refs_verified_by_fkey','f','n'),('hoa_vendor_historical_ref_verify','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_vendor_historical_refs') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('idx_hoa_vendor_historical_ref_code')
      AND indrelid=to_regclass('hoa_vendor_historical_refs') AND indisunique AND indisvalid AND indisready) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA historical vendor reference schema incomplete');
}
export function propertyHistoricalVendorRefService(pool:Pick<Pool,'connect'>){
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
    }catch(error){
      await db.query('ROLLBACK');
      if((error as {code?:string}|null)?.code==='23505')throw conflict();
      throw error;
    }finally{db.release();}
  }
  async function source(db:Query,tenant:string,id:string){
    const found=await db.query<Source>(`
      SELECT ${sourceFields} FROM hoa_vendor_closeout_reviews r JOIN hoa_vendor_work w ON w.tenant_id=r.tenant_id AND w.job_id=r.job_id
      WHERE r.tenant_id=$1 AND r.review_id=$2 AND r.approved_at IS NOT NULL AND r.invoice_at IS NOT NULL
        AND r.invoice_cents>0 AND r.invoice_reference IS NOT NULL AND w.state='accepted' AND w.accepted_at IS NOT NULL AND w.proof IS NOT NULL
      FOR SHARE OF r,w
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  async function entry(db:Query,tenant:string,id:string,write=false){
    const found=await db.query<Entry>(`
      SELECT ${entryFields} FROM hoa_vendor_historical_refs WHERE tenant_id=$1 AND evidence_id=$2 ${write?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  function mayVerify(r:Entry,s:Source,actor:PropertyActor){
    return Boolean(r.recorded_by&&s.quote_by&&s.invoice_by&&r.recorded_by!==actor.userId&&s.quote_by!==actor.userId&&s.invoice_by!==actor.userId);
  }
  return{
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=await db.query<Entry>(`
          SELECT ${entryFields} FROM hoa_vendor_historical_refs WHERE tenant_id=$1 ORDER BY recorded_at DESC,evidence_id LIMIT 100
        `,[actor.tenantId]);
        const sources=await db.query<Source>(`
          SELECT ${sourceFields} FROM hoa_vendor_closeout_reviews r JOIN hoa_vendor_work w ON w.tenant_id=r.tenant_id AND w.job_id=r.job_id
          WHERE r.tenant_id=$1 AND r.approved_at IS NOT NULL AND r.invoice_at IS NOT NULL AND r.invoice_cents>0 AND r.invoice_reference IS NOT NULL
            AND w.state='accepted' AND w.accepted_at IS NOT NULL AND w.proof IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM hoa_vendor_historical_refs h WHERE h.tenant_id=r.tenant_id AND h.review_id=r.review_id)
          ORDER BY r.approved_at DESC,r.review_id LIMIT 100
        `,[actor.tenantId]);
        return {refs:rows.rows.map(view),reviewedInvoices:sources.rows.map(s=>({id:s.review_id,invoiceReference:s.invoice_reference,
          quoteCents:s.quote_cents,invoiceCents:s.invoice_cents,sourceDigest:sourceDigest(s)}))};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await entry(db,actor.tenantId,id);
        if(!r)throw missing();
        const s=await source(db,actor.tenantId,r.review_id);
        return {reference:view(r),canVerify:Boolean(s&&!r.verified_at&&sourceDigest(s)===r.source_digest&&mayVerify(r,s,actor))};
      });
    },
    propose(actor:PropertyActor,id:string,input:Proposal){
      return managed(actor,async db=>{
        const same=(r:Entry)=>r.recorded_by===actor.userId&&r.review_id===input.reviewId&&r.source_digest===input.sourceDigest
          &&r.reference_code===input.referenceCode&&r.amount_cents===input.amountCents&&r.occurred_on===input.occurredOn;
        const prior=await entry(db,actor.tenantId,id);
        if(prior){if(!same(prior))throw conflict();return {created:false,reference:view(prior)};}
        const s=await source(db,actor.tenantId,input.reviewId);
        if(!s||sourceDigest(s)!==input.sourceDigest||input.amountCents!==s.invoice_cents)throw conflict();
        const date=await db.query<{historical:boolean}>(`SELECT $1::date<=(now() AT TIME ZONE 'UTC')::date AS historical`,[input.occurredOn]);
        if(!date.rows[0]?.historical)throw conflict();
        const inserted=await db.query<Entry>(`
          INSERT INTO hoa_vendor_historical_refs(tenant_id,evidence_id,review_id,source_digest,reference_code,amount_cents,occurred_on,recorded_by)
          VALUES($1,$2,$3,$4,$5,$6,$7::date,$8) ON CONFLICT DO NOTHING RETURNING ${entryFields}
        `,[actor.tenantId,id,input.reviewId,input.sourceDigest,input.referenceCode,input.amountCents,input.occurredOn,actor.userId]);
        if(inserted.rows[0])return {created:true,reference:view(inserted.rows[0])};
        const raced=await entry(db,actor.tenantId,id);
        if(!raced||!same(raced))throw conflict();
        return {created:false,reference:view(raced)};
      });
    },
    verify(actor:PropertyActor,id:string,digest:string,note:string){
      return managed(actor,async db=>{
        const r=await entry(db,actor.tenantId,id,true);
        if(!r)throw missing();
        if(evidenceDigest(r)!==digest)throw conflict();
        if(r.verified_at){
          if(r.verified_by!==actor.userId||r.verification_note!==note)throw conflict();
          return view(r);
        }
        const s=await source(db,actor.tenantId,r.review_id);
        if(!s||sourceDigest(s)!==r.source_digest||s.invoice_cents!==r.amount_cents||!mayVerify(r,s,actor))throw conflict();
        const verified=await db.query<Entry>(`
          UPDATE hoa_vendor_historical_refs SET verified_by=$3,verified_at=now(),verification_note=$4,verification_hash=$5
          WHERE tenant_id=$1 AND evidence_id=$2 RETURNING ${entryFields}
        `,[actor.tenantId,id,actor.userId,note,hash([digest,note,'historical_evidence_verified'])]);
        return view(verified.rows[0]);
      });
    },
  };
}
