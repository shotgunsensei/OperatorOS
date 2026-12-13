import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Pin={unitId:string;ownerAccountId:string;ownershipReceiptId:string};
type Item={review_id:string;effective_on:string;label:string;cents_per_unit:number;inputs:Pin[];state:'previewed'|'approved';
  created_at:Date;approved_at:Date|null};
type Confirmed=Item&{created_by:string|null;approved_by:string|null;today:string};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');

const digest=(row:Item)=>createHash('sha256').update(JSON.stringify([row.review_id,row.effective_on,row.label,row.cents_per_unit,
  row.inputs.map(pin=>[pin.unitId,pin.ownerAccountId,pin.ownershipReceiptId])])).digest('hex');

type Receipt={receipt_digest:string;review_digest:string;effective_on:string;line_count:number;total_cents:number;posted_by:string;posted_at:Date};
const fields='receipt_digest,review_digest,effective_on::text,line_count,total_cents,posted_by,posted_at';
const view=(row:Receipt)=>({receiptDigest:row.receipt_digest,reviewDigest:row.review_digest,effectiveOn:row.effective_on,
  lineCount:row.line_count,totalCents:row.total_cents,postedAt:row.posted_at,syntheticOnly:true as const});
export async function applyPropertyAssessmentPostingSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_synthetic_assessment_posts(
      tenant_id varchar(36) NOT NULL,review_id uuid NOT NULL,posted_by varchar(36) NOT NULL,
      receipt_digest text NOT NULL CHECK(receipt_digest~'^[0-9a-f]{64}$'),
      review_digest text NOT NULL CHECK(review_digest~'^[0-9a-f]{64}$'),
      effective_on date NOT NULL,line_count integer NOT NULL CHECK(line_count BETWEEN 1 AND 100),
      total_cents integer NOT NULL CHECK(total_cents BETWEEN 0 AND 100000000),
      posted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,review_id),
      CONSTRAINT hoa_synthetic_post_review_fk FOREIGN KEY(tenant_id,review_id)
        REFERENCES hoa_assessment_reviews(tenant_id,review_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS hoa_synthetic_assessment_liabilities(
      tenant_id varchar(36) NOT NULL,review_id uuid NOT NULL,unit_id varchar(36) NOT NULL,
      owner_user_id varchar(36) NOT NULL,ownership_receipt_id uuid NOT NULL,effective_on date NOT NULL,
      cents integer NOT NULL CHECK(cents BETWEEN 0 AND 1000000),
      PRIMARY KEY(tenant_id,review_id,unit_id),
      CONSTRAINT hoa_synthetic_liability_post_fk FOREIGN KEY(tenant_id,review_id)
        REFERENCES hoa_synthetic_assessment_posts(tenant_id,review_id) ON DELETE CASCADE,
      CONSTRAINT hoa_synthetic_liability_owner_fk FOREIGN KEY(tenant_id,ownership_receipt_id)
        REFERENCES hoa_unit_ownership_events(tenant_id,transfer_id)
    );
  `);
}
export async function verifyPropertyAssessmentPostingSchema(db:Query){
 const result=await db.query<{ready:boolean}>(`SELECT NOT EXISTS (
   SELECT 1 FROM (VALUES
     ('hoa_synthetic_assessment_posts','hoa_synthetic_assessment_posts_pkey','p'),
     ('hoa_synthetic_assessment_posts','hoa_synthetic_post_review_fk','f'),
     ('hoa_synthetic_assessment_posts','hoa_synthetic_assessment_posts_total_cents_check','c'),
     ('hoa_synthetic_assessment_posts','hoa_synthetic_assessment_posts_line_count_check','c'),
     ('hoa_synthetic_assessment_posts','hoa_synthetic_assessment_posts_receipt_digest_check','c'),
     ('hoa_synthetic_assessment_posts','hoa_synthetic_assessment_posts_review_digest_check','c'),
     ('hoa_synthetic_assessment_liabilities','hoa_synthetic_assessment_liabilities_pkey','p'),
     ('hoa_synthetic_assessment_liabilities','hoa_synthetic_liability_post_fk','f'),
     ('hoa_synthetic_assessment_liabilities','hoa_synthetic_liability_owner_fk','f'),
     ('hoa_synthetic_assessment_liabilities','hoa_synthetic_assessment_liabilities_cents_check','c')
   ) AS required(table_name,name,kind)
   LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
     AND c.conname=required.name AND c.contype::text=required.kind WHERE c.oid IS NULL
 ) AS ready`);
 if(result.rows[0]?.ready!==true)throw new Error('Synthetic HOA posting schema unavailable');
}
export function propertyAssessmentPostingService(pool:Pick<Pool,'connect'>){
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
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function pinned(db:Query,tenant:string,unitIds:string[],asOf:string){
    // The primary-ownership service locks the same unit row before adding any event.
    const units=await db.query<{id:string}>(`
      SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[])
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
      ORDER BY id FOR UPDATE
    `,[tenant,unitIds]);
    if(units.rows.length!==unitIds.length)throw missing();
    const actual=await db.query<Pin>(`
      SELECT unit.id AS "unitId", owner.owner_user_id AS "ownerAccountId", owner.transfer_id AS "ownershipReceiptId"
      FROM unnest($2::varchar[]) AS unit(id)
      JOIN LATERAL (
        SELECT e.transfer_id,e.owner_user_id FROM hoa_unit_ownership_events e
        WHERE e.tenant_id=$1 AND e.unit_key=unit.id AND e.effective_on<=$3::date
        ORDER BY e.effective_on DESC LIMIT 1
      ) owner ON true
      JOIN tenant_users tm ON tm.tenant_id=$1 AND tm.user_id=owner.owner_user_id
      JOIN users u ON u.id=tm.user_id AND u.status='active' AND u.deleted_at IS NULL
      ORDER BY unit.id FOR SHARE OF tm,u
    `,[tenant,unitIds,asOf]);
    if(actual.rows.length!==unitIds.length)throw conflict();
    return actual.rows;
  }

  return { activate(actor:PropertyActor,reviewId:string,reviewDigest:string){
    return managed(actor,async db=>{
      const {rows:[review]}=await db.query<Confirmed>(`
        SELECT review_id,effective_on::text,label,cents_per_unit,inputs,state,created_at,approved_at,created_by,approved_by,
          ((now() AT TIME ZONE 'UTC')::date)::text AS today
        FROM hoa_assessment_reviews WHERE tenant_id=$1 AND review_id=$2 FOR UPDATE
      `,[actor.tenantId,reviewId]);
      if(!review)throw missing();
      if(review.state!=='approved'||!review.approved_at||!review.approved_by||!review.created_by||
         review.effective_on>review.today||!review.label.startsWith('Synthetic ')||!Array.isArray(review.inputs)||
         review.inputs.length<1||review.inputs.length>100||
         review.inputs.some(pin=>!pin||typeof pin.unitId!=='string'||typeof pin.ownerAccountId!=='string'||typeof pin.ownershipReceiptId!=='string')||
         new Set(review.inputs.map(pin=>pin.unitId)).size!==review.inputs.length||
         !Number.isSafeInteger(review.cents_per_unit)||review.cents_per_unit<1||review.cents_per_unit>1000000||
         digest(review)!==reviewDigest)throw conflict();
      if([review.created_by,review.approved_by].includes(actor.userId)||review.inputs.some(pin=>pin.ownerAccountId===actor.userId))throw noManager();
      let fresh:Pin[];
      try{fresh=await pinned(db,actor.tenantId,review.inputs.map(pin=>pin.unitId),review.effective_on);}
      catch(error){if(error instanceof PropertyCaseError)throw conflict();throw error;}
      if(fresh.some((pin,i)=>pin.unitId!==review.inputs[i].unitId||pin.ownerAccountId!==review.inputs[i].ownerAccountId||
        pin.ownershipReceiptId!==review.inputs[i].ownershipReceiptId))throw conflict();
      const receiptDigest=createHash('sha256').update(JSON.stringify(['hoa-synthetic-assessment-post-v1',actor.tenantId,
       reviewId,reviewDigest,actor.userId,review.created_by,review.approved_by,review.approved_at.toISOString()])).digest('hex');
      const prior=(await db.query<Receipt>(`SELECT ${fields} FROM hoa_synthetic_assessment_posts WHERE tenant_id=$1 AND review_id=$2`,
        [actor.tenantId,reviewId])).rows[0];
      if(prior){
        if(prior.posted_by!==actor.userId||prior.receipt_digest!==receiptDigest)throw conflict();
        return {created:false,receipt:view(prior)};
      }
      const posted=(await db.query<Receipt>(`
        INSERT INTO hoa_synthetic_assessment_posts(tenant_id,review_id,posted_by,receipt_digest,review_digest,effective_on,line_count,total_cents)
        VALUES($1,$2,$3,$4,$5,$6::date,$7,$8) RETURNING ${fields}
      `,[actor.tenantId,reviewId,actor.userId,receiptDigest,reviewDigest,review.effective_on,fresh.length,review.cents_per_unit*fresh.length])).rows[0];
      const lines=await db.query(`
        INSERT INTO hoa_synthetic_assessment_liabilities(tenant_id,review_id,unit_id,owner_user_id,ownership_receipt_id,effective_on,cents)
        SELECT $1,$2,"unitId","ownerAccountId","ownershipReceiptId",$3::date,$4
        FROM jsonb_to_recordset($5::jsonb) AS line("unitId" varchar,"ownerAccountId" varchar,"ownershipReceiptId" uuid)
      `,[actor.tenantId,reviewId,review.effective_on,review.cents_per_unit,JSON.stringify(fresh)]);
      if(lines.rowCount!==fresh.length)throw conflict();
      return {created:true,receipt:view(posted)};
    });
  }};
}
