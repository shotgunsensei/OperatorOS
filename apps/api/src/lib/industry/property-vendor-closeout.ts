import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Quote={id:string;jobId:string;quoteReference:string;quoteCents:number;assignmentPin?:string};
type Invoice={invoiceReference:string;invoiceCents:number;varianceReason:string|null};
type Row={review_id:string;job_id:string;vendor_key:string;quote_reference:string;quote_cents:number;quote_by:string|null;quote_at:Date;
  invoice_reference:string|null;invoice_cents:number|null;variance_reason:string|null;invoice_by:string|null;invoice_at:Date|null;
  approved_by:string|null;approved_at:Date|null};
const fields='review_id,job_id,vendor_key,quote_reference,quote_cents,quote_by,quote_at,invoice_reference,invoice_cents,variance_reason,invoice_by,invoice_at,approved_by,approved_at';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const assignmentPin=(tenant:string,job:string,vendor:string|null,move:string|null)=>createHash('sha256')
  .update(JSON.stringify(['hoa-vendor-quote-assignment-v1',tenant,job,vendor,move])).digest('hex');
const digest=(r:Row)=>createHash('sha256').update(JSON.stringify([r.review_id,r.job_id,r.quote_reference,r.quote_cents,
  r.invoice_reference,r.invoice_cents,r.variance_reason])).digest('hex');
const view=(r:Row)=>({id:r.review_id,jobId:r.job_id,quoteReference:r.quote_reference,quoteCents:r.quote_cents,quoteAt:r.quote_at,
  invoiceReference:r.invoice_reference,invoiceCents:r.invoice_cents,varianceReason:r.variance_reason,invoiceAt:r.invoice_at,
  varianceCents:r.invoice_cents===null?null:r.invoice_cents-r.quote_cents,approvedAt:r.approved_at,digest:digest(r),
  state:r.approved_at?'reviewed':r.invoice_at?'invoice_recorded':'quoted'});

export async function applyPropertyVendorCloseoutSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_vendor_closeout_reviews(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      review_id uuid NOT NULL,
      job_id uuid NOT NULL,
      vendor_key varchar(36) NOT NULL,
      quote_reference text NOT NULL,
      quote_cents integer NOT NULL,
      quote_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      quote_at timestamptz NOT NULL DEFAULT now(),
      invoice_reference text,
      invoice_cents integer,
      variance_reason text,
      invoice_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      invoice_at timestamptz,
      approved_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_at timestamptz,
      PRIMARY KEY(tenant_id,review_id),
      CONSTRAINT hoa_vendor_closeout_job_key UNIQUE(tenant_id,job_id),
      CONSTRAINT hoa_vendor_closeout_job_fk FOREIGN KEY(tenant_id,job_id) REFERENCES hoa_vendor_work(tenant_id,job_id) ON DELETE CASCADE,
      CONSTRAINT hoa_vendor_closeout_quote_ref CHECK(char_length(quote_reference) BETWEEN 2 AND 100),
      CONSTRAINT hoa_vendor_closeout_quote_amount CHECK(quote_cents BETWEEN 1 AND 100000000),
      CONSTRAINT hoa_vendor_closeout_invoice_state CHECK(
        (invoice_reference IS NULL AND invoice_cents IS NULL AND variance_reason IS NULL AND invoice_by IS NULL AND invoice_at IS NULL AND approved_at IS NULL)
        OR (invoice_reference IS NOT NULL AND char_length(invoice_reference) BETWEEN 2 AND 100
            AND invoice_cents IS NOT NULL AND invoice_cents BETWEEN 0 AND 100000000
            AND invoice_at IS NOT NULL AND
            ((invoice_cents=quote_cents AND variance_reason IS NULL)
              OR (invoice_cents<>quote_cents AND variance_reason IS NOT NULL AND char_length(variance_reason) BETWEEN 5 AND 300)))
      ),
      CONSTRAINT hoa_vendor_closeout_second_review CHECK((approved_at IS NOT NULL OR approved_by IS NULL)
        AND (approved_by IS NULL OR quote_by IS NULL OR approved_by IS DISTINCT FROM quote_by)
        AND (approved_by IS NULL OR invoice_by IS NULL OR approved_by IS DISTINCT FROM invoice_by))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_vendor_closeout_invoice_number
      ON hoa_vendor_closeout_reviews(tenant_id,vendor_key,lower(invoice_reference)) WHERE invoice_reference IS NOT NULL;
  `);
}
export async function verifyPropertyVendorCloseoutSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_vendor_closeout_reviews_pkey','p',NULL),('hoa_vendor_closeout_reviews_tenant_id_fkey','f','c'),
        ('hoa_vendor_closeout_reviews_quote_by_fkey','f','n'),('hoa_vendor_closeout_reviews_invoice_by_fkey','f','n'),
        ('hoa_vendor_closeout_reviews_approved_by_fkey','f','n'),('hoa_vendor_closeout_job_key','u',NULL),('hoa_vendor_closeout_job_fk','f','c'),
        ('hoa_vendor_closeout_quote_ref','c',NULL),('hoa_vendor_closeout_quote_amount','c',NULL),
        ('hoa_vendor_closeout_invoice_state','c',NULL),('hoa_vendor_closeout_second_review','c',NULL)
      ) AS required(name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_vendor_closeout_reviews') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND EXISTS(
      SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('idx_hoa_vendor_closeout_invoice_number')
        AND indrelid=to_regclass('hoa_vendor_closeout_reviews') AND indisunique AND indisvalid AND indisready
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA vendor closeout schema is incomplete');
}

export function propertyVendorCloseoutService(pool:Pick<Pool,'connect'>){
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
      if(!['owner','admin'].includes(auth.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){
      await db.query('ROLLBACK');
      if((error as {code?:string}|null)?.code==='23505')throw conflict();
      throw error;
    }finally{db.release();}
  }
  async function job(db:Query,tenant:string,id:string){
    const found=await db.query<{vendor_id:string|null;state:string;accepted_at:Date|null;proof:string|null;unit_id:string|null;revoked_at:Date|null}>(`
      SELECT vendor_id,state,accepted_at,proof,unit_id,revoked_at FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR SHARE
    `,[tenant,id]);
    if(!found.rows[0])throw missing();
    return found.rows[0];
  }
  async function item(db:Query,tenant:string,id:string,lock=false){
    const result=await db.query<Row>(`
      SELECT ${fields} FROM hoa_vendor_closeout_reviews WHERE tenant_id=$1 AND review_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function latestMove(db:Query,tenant:string,id:string){
    return (await db.query<{receipt_hash:string}>(`SELECT receipt_hash FROM hoa_vendor_offer_events
      WHERE tenant_id=$1 AND job_id=$2 AND kind='reassigned' ORDER BY revision DESC LIMIT 1`,[tenant,id])).rows[0]?.receipt_hash??null;
  }
  async function assertAccepted(db:Query,actor:PropertyActor,row:Row){
    const work=await job(db,actor.tenantId,row.job_id);
    if(work.state!=='accepted'||!work.accepted_at||!work.proof||work.vendor_id!==row.vendor_key)throw conflict();
  }
  return{
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const jobs=await db.query<{id:string;state:string;vendor_id:string;move_hash:string|null}>(`
          SELECT w.job_id AS id,w.state,w.vendor_id,(SELECT receipt_hash FROM hoa_vendor_offer_events e
            WHERE e.tenant_id=w.tenant_id AND e.job_id=w.job_id AND e.kind='reassigned' ORDER BY e.revision DESC LIMIT 1) move_hash FROM hoa_vendor_work w
          WHERE w.tenant_id=$1 AND w.vendor_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM hoa_vendor_closeout_reviews r WHERE r.tenant_id=w.tenant_id AND r.job_id=w.job_id)
          ORDER BY w.dispatched_at DESC,w.job_id LIMIT 100
        `,[actor.tenantId]);
        return {jobs:jobs.rows.map(row=>({id:row.id,state:row.state,assignmentPin:assignmentPin(actor.tenantId,row.id,row.vendor_id,row.move_hash)}))};
      });
    },
    list(actor:PropertyActor){
      return managed(actor,async db=>{
        const result=await db.query<Row>(`
          SELECT ${fields} FROM hoa_vendor_closeout_reviews WHERE tenant_id=$1 ORDER BY quote_at DESC,review_id LIMIT 100
        `,[actor.tenantId]);
        return {reviews:result.rows.map(view)};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const row=await item(db,actor.tenantId,id);
        if(!row)throw missing();
        const work=await job(db,actor.tenantId,row.job_id);
        const eligible=work.state==='accepted'&&work.vendor_id===row.vendor_key&&Boolean(work.accepted_at&&work.proof);
        let internalCostReview=null;
        if(eligible&&!work.revoked_at&&work.unit_id&&work.accepted_at&&row.invoice_at&&row.approved_at&&row.quote_by&&row.invoice_by&&row.approved_by
          &&row.approved_by!==row.quote_by&&row.approved_by!==row.invoice_by&&row.invoice_cents!==null
          &&row.invoice_at>=work.accepted_at&&row.invoice_at>=row.quote_at&&row.approved_at>=row.invoice_at){
          const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE id=$1 AND tenant_id=$2
            AND module_slug='hoa-property-management' AND item_type='industry_v1:unit'
            AND status='active' AND deleted_at IS NULL FOR SHARE`,[work.unit_id,actor.tenantId]);
          if(unit.rows.length===1){
            const sourceDigest=digest(row), reviewedAt=row.approved_at.toISOString();
            const sourceSeal=createHash('sha256').update(JSON.stringify(['hoa-work-cost-review-v1',actor.tenantId,
              work.unit_id,row.job_id,row.review_id,sourceDigest,work.accepted_at.toISOString(),row.invoice_at.toISOString(),reviewedAt,row.approved_by])).digest('hex');
            internalCostReview={reviewId:row.review_id,jobId:row.job_id,quoteCents:row.quote_cents,invoiceCents:row.invoice_cents,
              varianceCents:row.invoice_cents-row.quote_cents,reviewedAt,sourceDigest,sourceSeal};
          }
        }
        return {review:view(row),workAccepted:eligible,canReview:eligible&&Boolean(row.invoice_at&&!row.approved_at&&row.quote_by&&row.invoice_by
          &&row.quote_by!==actor.userId&&row.invoice_by!==actor.userId),internalCostReview};
      });
    },
    quote(actor:PropertyActor,input:Quote){
      return managed(actor,async db=>{
        const old=await item(db,actor.tenantId,input.id);
        if(old){
          if(old.job_id!==input.jobId||old.quote_reference!==input.quoteReference||old.quote_cents!==input.quoteCents)throw conflict();
          if(input.assignmentPin!==undefined){
            const work=await job(db,actor.tenantId,input.jobId),move=await latestMove(db,actor.tenantId,input.jobId);
            if(work.vendor_id!==old.vendor_key||input.assignmentPin!==assignmentPin(actor.tenantId,input.jobId,old.vendor_key,move))throw conflict();
          }
          return {created:false,review:view(old)};
        }
        const work=await job(db,actor.tenantId,input.jobId);
        if(!work.vendor_id)throw conflict();
        const move=await latestMove(db,actor.tenantId,input.jobId);
        if((move!==null||input.assignmentPin!==undefined)&&input.assignmentPin!==assignmentPin(actor.tenantId,input.jobId,work.vendor_id,move))throw conflict();
        const result=await db.query<Row>(`
          INSERT INTO hoa_vendor_closeout_reviews(tenant_id,review_id,job_id,vendor_key,quote_reference,quote_cents,quote_by)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,input.id,input.jobId,work.vendor_id,input.quoteReference,input.quoteCents,actor.userId]);
        if(result.rows[0])return {created:true,review:view(result.rows[0])};
        const raced=await item(db,actor.tenantId,input.id);
        if(!raced||raced.job_id!==input.jobId||raced.quote_reference!==input.quoteReference||raced.quote_cents!==input.quoteCents)throw conflict();
        return {created:false,review:view(raced)};
      });
    },
    invoice(actor:PropertyActor,id:string,input:Invoice){
      return managed(actor,async db=>{
        const row=await item(db,actor.tenantId,id,true);
        if(!row)throw missing();
        if(row.invoice_at){
          if(row.invoice_reference!==input.invoiceReference||row.invoice_cents!==input.invoiceCents||row.variance_reason!==input.varianceReason)throw conflict();
          return view(row);
        }
        await assertAccepted(db,actor,row);
        if((input.invoiceCents===row.quote_cents)!==(input.varianceReason===null))throw conflict();
        const result=await db.query<Row>(`
          UPDATE hoa_vendor_closeout_reviews SET invoice_reference=$3,invoice_cents=$4,variance_reason=$5,invoice_by=$6,invoice_at=now()
          WHERE tenant_id=$1 AND review_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,input.invoiceReference,input.invoiceCents,input.varianceReason,actor.userId]);
        return view(result.rows[0]);
      });
    },
    reviewBatch(actor:PropertyActor,entries:{id:string;digest:string}[]){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>20||new Set(entries.map(e=>e.id)).size!==entries.length)throw conflict();
        const rows:Row[]=[];
        for(const e of [...entries].sort((a,b)=>a.id.localeCompare(b.id))){
          const row=await item(db,actor.tenantId,e.id,true);
          if(!row)throw missing();
          if(row.approved_at||!row.invoice_at||digest(row)!==e.digest||!row.quote_by||!row.invoice_by||row.quote_by===actor.userId||row.invoice_by===actor.userId)throw conflict();
          const work=await job(db,actor.tenantId,row.job_id);
          if(work.state!=='accepted'||!work.accepted_at||!work.proof||work.revoked_at||work.vendor_id!==row.vendor_key)throw conflict();
          rows.push(row);
        }
        const reviewed:ReturnType<typeof view>[]=[];
        for(const row of rows){
          const result=await db.query<Row>(`UPDATE hoa_vendor_closeout_reviews SET approved_by=$3,approved_at=now()
            WHERE tenant_id=$1 AND review_id=$2 AND approved_at IS NULL RETURNING ${fields}`,[actor.tenantId,row.review_id,actor.userId]);
          if(result.rows.length!==1)throw conflict();
          reviewed.push(view(result.rows[0]));
        }
        return {reviews:reviewed};
      });
    },
    review(actor:PropertyActor,id:string,acceptedDigest:string){
      return managed(actor,async db=>{
        const row=await item(db,actor.tenantId,id,true);
        if(!row)throw missing();
        if(digest(row)!==acceptedDigest||!row.invoice_at)throw conflict();
        if(row.approved_at)return view(row);
        await assertAccepted(db,actor,row);
        if(!row.quote_by||!row.invoice_by||row.quote_by===actor.userId||row.invoice_by===actor.userId)throw conflict();
        const result=await db.query<Row>(`
          UPDATE hoa_vendor_closeout_reviews SET approved_by=$3,approved_at=now()
          WHERE tenant_id=$1 AND review_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,actor.userId]);
        return view(result.rows[0]);
      });
    },
  };
}
