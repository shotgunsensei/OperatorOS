import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug} from './property-case-fence.js';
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
const allocationKind='private_hoa_vendor_fund_allocation_v1';
const seal=z.string().regex(/^[a-f0-9]{64}$/);
const cents=z.number().int().min(0).max(100000000);
const allocationData=z.object({evidenceId:z.string().uuid(),reviewId:z.string().uuid(),sourceSeal:seal,amountCents:cents,
  operatingCents:cents,reserveCents:cents,reason:z.string().trim().min(8).max(300),
  reviewedBy:z.string().uuid().nullable(),reviewHash:seal.nullable()}).strict();
type Allocation=z.infer<typeof allocationData>;
type AllocationRow={id:string;version:number;status:'draft'|'reviewed';created_by_user_id:string|null;data:Allocation};
const allocationKey=(tenant:string,id:string)=>{
  const key=hash([allocationKind,tenant,id]);return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
};
const allocationDigest=(row:AllocationRow)=>hash([allocationKind,row.id,row.created_by_user_id,row.data.evidenceId,row.data.reviewId,row.data.sourceSeal,
  row.data.amountCents,row.data.operatingCents,row.data.reserveCents,row.data.reason]);
const allocationView=(row:AllocationRow,actor:PropertyActor)=>({id:row.id,version:row.version,state:row.status,
  evidenceId:row.data.evidenceId,reviewId:row.data.reviewId,sourceSeal:row.data.sourceSeal,amountCents:row.data.amountCents,
  operatingCents:row.data.operatingCents,reserveCents:row.data.reserveCents,reason:row.data.reason,digest:allocationDigest(row),
  reviewHash:row.data.reviewHash,canRevise:row.status==='draft'&&row.created_by_user_id===actor.userId,
  canReview:row.status==='draft'&&row.created_by_user_id!==null&&row.created_by_user_id!==actor.userId});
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
  async function allocationBasis(db:Query,actor:PropertyActor,id:string){
    const e=await entry(db,actor.tenantId,id,true);
    if(!e||!e.verified_at||!e.verified_by||!e.recorded_by||!e.verification_note||!e.verification_hash)throw missing();
    const rows=await db.query<Source&{unit_id:string;approved_by:string;invoice_at:Date;quote_at:Date}>(`SELECT ${sourceFields},
      w.unit_id,r.approved_by,r.invoice_at,r.quote_at FROM hoa_vendor_closeout_reviews r JOIN hoa_vendor_work w
      ON w.tenant_id=r.tenant_id AND w.job_id=r.job_id JOIN module_workflow_items u
      ON u.tenant_id=w.tenant_id AND u.id=w.unit_id AND u.module_slug=$3 AND u.item_type='industry_v1:unit'
        AND u.status='active' AND u.deleted_at IS NULL
      WHERE r.tenant_id=$1 AND r.review_id=$2 AND w.state='accepted' AND w.accepted_at IS NOT NULL
        AND w.proof IS NOT NULL AND w.revoked_at IS NULL AND w.vendor_id=r.vendor_key AND r.invoice_reference IS NOT NULL
        AND r.invoice_at IS NOT NULL AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL AND r.quote_by IS NOT NULL
        AND r.invoice_by IS NOT NULL AND r.approved_by<>r.quote_by AND r.approved_by<>r.invoice_by
        AND r.invoice_at>=w.accepted_at AND r.invoice_at>=r.quote_at AND r.approved_at>=r.invoice_at
      FOR SHARE OF r,w,u`,[actor.tenantId,e.review_id,propertyModuleSlug]);
    const source=rows.rows[0];
    if(!source||sourceDigest(source)!==e.source_digest||e.amount_cents!==source.invoice_cents||e.verified_by===e.recorded_by||
       e.verified_by===source.quote_by||e.verified_by===source.invoice_by||
       e.verification_hash!==hash([evidenceDigest(e),e.verification_note,'historical_evidence_verified']))throw conflict();
    return {evidenceId:id,reviewId:e.review_id,amountCents:e.amount_cents,verificationHash:e.verification_hash,
      sourceSeal:hash([allocationKind,actor.tenantId,id,e.review_id,source.unit_id,e.source_digest,e.verification_hash,
        source.approved_by,source.invoice_at.toISOString()])};
  }
  async function allocation(db:Query,actor:PropertyActor,id:string,write=false){
    const key=allocationKey(actor.tenantId,id);
    const result=await db.query<Omit<AllocationRow,'data'>&{data:unknown}>(`SELECT id,version,status,created_by_user_id,data FROM module_workflow_items
      WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL ${write?'FOR UPDATE':'FOR SHARE'}`,
      [key,actor.tenantId,propertyModuleSlug,allocationKind]);
    if(!result.rows[0])return null;
    const row=result.rows[0],parsed=allocationData.safeParse(row.data);
    if(!parsed.success||!row.created_by_user_id||!['draft','reviewed'].includes(row.status))throw conflict();
    const stored={...row,data:parsed.data};
    const d=stored.data;
    if(d.evidenceId!==id||d.operatingCents+d.reserveCents!==d.amountCents||
      (row.status==='draft'?(d.reviewedBy!==null||d.reviewHash!==null):
        (!d.reviewedBy||d.reviewedBy===row.created_by_user_id||d.reviewHash!==hash([allocationDigest(stored),'independent_internal_fund_review',d.reviewedBy]))))throw conflict();
    return stored;
  }
  function bindAllocation(row:AllocationRow,basis:Awaited<ReturnType<typeof allocationBasis>>){
    if(row.data.evidenceId!==basis.evidenceId||row.data.reviewId!==basis.reviewId||
       row.data.sourceSeal!==basis.sourceSeal||row.data.amountCents!==basis.amountCents)throw conflict();
  }
  return{
    /** Read only the exact internally approved allocation in the caller's ledger transaction. */
    async ledgerSource(db:PoolClient,actor:PropertyActor,id:string,expectedDigest:string,fund:'operating'|'reserve'){
      const basis=await allocationBasis(db,actor,id),row=await allocation(db,actor,id);
      if(!row||row.status!=='reviewed'||allocationDigest(row)!==expectedDigest)throw conflict();
      bindAllocation(row,basis);
      const amountCents=fund==='operating'?row.data.operatingCents:row.data.reserveCents;
      if(amountCents<=0)throw conflict();
      return {amountCents,sourceDigest:expectedDigest,sourceKey:'vendor-bill:'+id+':'+fund};
    },
    async ledgerChoices(db:PoolClient,actor:PropertyActor,fund:'operating'|'reserve'){
      const found=await db.query<{data:unknown}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3
        AND status='reviewed' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 60`,[actor.tenantId,propertyModuleSlug,allocationKind]);
      const choices=[];
      for(const record of found.rows){
        const parsed=allocationData.safeParse(record.data);if(!parsed.success)continue;
        try{const id=parsed.data.evidenceId,basis=await allocationBasis(db,actor,id),row=await allocation(db,actor,id);
          if(!row||row.status!=='reviewed')continue;bindAllocation(row,basis);
          const amountCents=fund==='operating'?row.data.operatingCents:row.data.reserveCents;
          if(amountCents>0)choices.push({evidenceId:id,allocationDigest:allocationDigest(row),amountCents});
        }catch(error){if(!(error instanceof PropertyCaseError))throw error;}
      }
      return choices;
    },
    readAllocation(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const basis=await allocationBasis(db,actor,id);
        const row=await allocation(db,actor,id);
        if(row)bindAllocation(row,basis);
        return {basis,allocation:row?allocationView(row,actor):null};
      });
    },
    saveAllocation(actor:PropertyActor,id:string,input:{expectedVersion:number;sourceSeal:string;operatingCents:number;reserveCents:number;reason:string}){
      return managed(actor,async db=>{
        const basis=await allocationBasis(db,actor,id);
        if(input.sourceSeal!==basis.sourceSeal||input.operatingCents+input.reserveCents!==basis.amountCents)throw conflict();
        const old=await allocation(db,actor,id,true);
        if(old){bindAllocation(old,basis);if(old.created_by_user_id!==actor.userId)throw missing();}
        const data:Allocation={evidenceId:id,reviewId:basis.reviewId,sourceSeal:basis.sourceSeal,amountCents:basis.amountCents,
          operatingCents:input.operatingCents,reserveCents:input.reserveCents,reason:input.reason,reviewedBy:null,reviewHash:null};
        if(old&&old.status==='draft'&&old.version===input.expectedVersion+1&&JSON.stringify(old.data)===JSON.stringify(data))
          return allocationView(old,actor);
        if((old?.version??0)!==input.expectedVersion||old?.status==='reviewed')throw conflict();
        const key=allocationKey(actor.tenantId,id);
        if(old)await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,key,JSON.stringify(data)]);
        else{
          const inserted=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,$4,$5,'Private internal vendor fund allocation','draft',$6::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,
            [key,actor.tenantId,actor.userId,propertyModuleSlug,allocationKind,JSON.stringify(data)]);
          if(inserted.rowCount!==1)throw conflict();
        }
        const saved=await allocation(db,actor,id);if(!saved)throw conflict();return allocationView(saved,actor);
      });
    },
    reviewAllocation(actor:PropertyActor,id:string,input:{expectedVersion:number;digest:string}){
      return managed(actor,async db=>{
        const basis=await allocationBasis(db,actor,id),row=await allocation(db,actor,id,true);
        if(!row)throw missing();
        bindAllocation(row,basis);
        if(row.created_by_user_id===actor.userId||allocationDigest(row)!==input.digest)throw conflict();
        if(row.status==='reviewed'&&row.version===input.expectedVersion+1&&row.data.reviewedBy===actor.userId)return allocationView(row,actor);
        if(row.version!==input.expectedVersion||row.status!=='draft')throw conflict();
        const reviewHash=hash([input.digest,'independent_internal_fund_review',actor.userId]);
        await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='reviewed',version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,row.id,JSON.stringify({...row.data,reviewedBy:actor.userId,reviewHash})]);
        const saved=await allocation(db,actor,id);if(!saved)throw conflict();return allocationView(saved,actor);
      });
    },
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
