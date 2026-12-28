import {assessmentScopePrefix} from './property-assessment-review.js';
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

type Entry={attestation_id:string;reference_token:string;source_digest:string;receipt_hash:string;owner_receipt_id:string;owner_key:string;
  effective_on:string;cents:number;proposed_at:Date;proposed_by:string;reviewed_at:Date|null;reviewed_by:string|null;review_hash:string|null};
const fields='attestation_id,reference_token,source_digest,receipt_hash,owner_receipt_id,owner_key,effective_on::text,cents,proposed_at,proposed_by,reviewed_at,reviewed_by,review_hash';
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const withholding=['No verified opening figure','No signed collection or refund coverage','No balance or amount due available'] as const;
const entryView=(row:Entry)=>({id:row.attestation_id,sourceDigest:row.source_digest,receiptHash:row.receipt_hash,
  referenceToken:row.reference_token,effectiveOn:row.effective_on,cents:row.cents,proposedAt:row.proposed_at,
  reviewedAt:row.reviewed_at,reviewHash:row.review_hash,projection: 'unresolved' as const,withholding});
export async function applyPropertyReceivableReviewSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_receivable_source_attestations(
   tenant_id varchar(36) NOT NULL,review_id uuid NOT NULL,unit_key varchar(36) NOT NULL,attestation_id uuid NOT NULL,
   reference_token text NOT NULL CHECK(reference_token~'^REF-[A-Z0-9][A-Z0-9_.-]{3,27}$'),
   source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),receipt_hash text NOT NULL CHECK(receipt_hash~'^[a-f0-9]{64}$'),
   owner_receipt_id uuid NOT NULL,owner_key varchar(36) NOT NULL,effective_on date NOT NULL,
   cents integer NOT NULL CHECK(cents BETWEEN 1 AND 1000000),proposed_at timestamptz NOT NULL DEFAULT now(),
   proposed_by varchar(36) NOT NULL,reviewed_at timestamptz,reviewed_by varchar(36),review_hash text,
   PRIMARY KEY(tenant_id,review_id,unit_key),
   UNIQUE(tenant_id,reference_token),
   CONSTRAINT hoa_receivable_review_source FOREIGN KEY(tenant_id,review_id) REFERENCES hoa_assessment_reviews(tenant_id,review_id) ON DELETE CASCADE,
   CONSTRAINT hoa_receivable_review_owner FOREIGN KEY(tenant_id,owner_receipt_id) REFERENCES hoa_unit_ownership_events(tenant_id,transfer_id),
   CONSTRAINT hoa_receivable_review_shape CHECK(
    (reviewed_at IS NULL AND reviewed_by IS NULL AND review_hash IS NULL)
    OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_by<>proposed_by AND review_hash IS NOT NULL AND review_hash~'^[a-f0-9]{64}$'))
 )`);
}
export async function verifyPropertyReceivableReviewSchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_receivable_source_attestations') AND convalidated AND
 (conname IN ('hoa_receivable_source_attestations_pkey','hoa_receivable_review_source','hoa_receivable_review_owner',
 'hoa_receivable_review_shape','hoa_receivable_source_attestations_cents_check','hoa_receivable_source_attestations_reference_token_check',
 'hoa_receivable_source_attestations_receipt_hash_check','hoa_receivable_source_attestations_source_digest_check')
  OR (contype='u' AND pg_get_constraintdef(oid,true)='UNIQUE (tenant_id, reference_token)'))`);
 // PostgreSQL truncates the generated multi-column key name at 63 bytes.
 // Require its exact columns plus all eight remaining validated fences.
 if(r.rows[0]?.total!==9)throw new Error('HOA receivable-source review schema unavailable');
}
export function propertyReceivableReviewService(pool:Pick<Pool,'connect'>){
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

 async function source(db:Query,tenant:string,reviewId:string,unitId:string){
  const review=(await db.query<Confirmed>(`SELECT review_id,effective_on::text,label,cents_per_unit,inputs,
    state,created_at,approved_at,created_by,approved_by,((now() AT TIME ZONE 'UTC')::date)::text AS today
    FROM hoa_assessment_reviews WHERE tenant_id=$1 AND review_id=$2 FOR UPDATE`,[tenant,reviewId])).rows[0];
  if(!review||review.label.startsWith(assessmentScopePrefix)||!Array.isArray(review.inputs)||review.inputs.some(pin=>!pin||typeof pin.unitId!=='string'||
      typeof pin.ownerAccountId!=='string'||typeof pin.ownershipReceiptId!=='string'))throw missing();
  const pins=review.inputs.filter(pin=>pin.unitId===unitId);
  if(pins.length!==1)throw missing();
  const pin=pins[0];
  let current=false;
  if(review.state==='approved'&&review.approved_at&&review.approved_by&&review.created_by&&review.effective_on<=review.today&&
     Number.isSafeInteger(review.cents_per_unit)&&review.cents_per_unit>0&&review.cents_per_unit<=1000000){
   try{
    const [atDate]=await pinned(db,tenant,[unitId],review.effective_on);
    current=Boolean(atDate&&atDate.ownerAccountId===pin.ownerAccountId&&atDate.ownershipReceiptId===pin.ownershipReceiptId);
   }catch(error){if(!(error instanceof PropertyCaseError))throw error;}
  }
  return {review,pin,current,digest:digest(review)};
 }
 async function prior(db:Query,tenant:string,reviewId:string,unitId:string){
  return (await db.query<Entry>(`SELECT ${fields} FROM hoa_receivable_source_attestations
    WHERE tenant_id=$1 AND review_id=$2 AND unit_key=$3`,[tenant,reviewId,unitId])).rows[0];
 }
 type Source=Awaited<ReturnType<typeof source>>;
 const exact=(a:Entry,s:Source)=>a.source_digest===s.digest&&a.owner_key===s.pin.ownerAccountId&&
   a.owner_receipt_id===s.pin.ownershipReceiptId&&a.cents===s.review.cents_per_unit&&a.effective_on===s.review.effective_on;
 return {
  read(actor:PropertyActor,reviewId:string,unitId:string){
   return managed(actor,async db=>{
    const src=await source(db,actor.tenantId,reviewId,unitId);
    const old=await prior(db,actor.tenantId,reviewId,unitId);
    const owner=src.pin.ownerAccountId===actor.userId||old?.owner_key===actor.userId;
    if(owner)throw noManager();
    const fullCurrent=src.current&&(!old||exact(old,src));
    return {source:fullCurrent?{reviewDigest:src.digest,effectiveOn:src.review.effective_on,
      cents:src.review.cents_per_unit,isInternalReviewOnly:true as const}:null,
      attestation:old?entryView(old):null,sourceCurrent:fullCurrent,
      canReview:Boolean(old&&!old.review_hash&&fullCurrent&&old.proposed_by!==actor.userId),
      projection:'unresolved' as const, withholding};
   });
  },
  attest(actor:PropertyActor,reviewId:string,unitId:string,id:string,reviewDigest:string,referenceToken:string,enteredCents:number){
   return managed(actor,async db=>{
    const src=await source(db,actor.tenantId,reviewId,unitId);
    if(src.pin.ownerAccountId===actor.userId)throw noManager();
    if(!src.current||src.digest!==reviewDigest||src.review.cents_per_unit!==enteredCents)throw conflict();
    const existing=await prior(db,actor.tenantId,reviewId,unitId);
    if(existing){
     if(existing.attestation_id!==id||existing.reference_token!==referenceToken||
       existing.proposed_by!==actor.userId||!exact(existing,src))throw conflict();
     return {created:false,attestation:entryView(existing)};
    }
    const receipt=hash(['hoa-receivable-source-v1',actor.tenantId,reviewId,unitId,id,reviewDigest,src.pin.ownershipReceiptId,
       src.pin.ownerAccountId,src.review.effective_on,enteredCents,referenceToken,actor.userId]);
    const written=(await db.query<Entry>(`INSERT INTO hoa_receivable_source_attestations(tenant_id,review_id,unit_key,
      attestation_id,reference_token,source_digest,receipt_hash,owner_receipt_id,owner_key,effective_on,cents,proposed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [actor.tenantId,reviewId,unitId,id,referenceToken,reviewDigest,receipt,src.pin.ownershipReceiptId,
       src.pin.ownerAccountId,src.review.effective_on,enteredCents,actor.userId])).rows[0];
    if(!written)throw conflict();
    return {created:true,attestation:entryView(written)};
   });
  },
  approve(actor:PropertyActor,reviewId:string,unitId:string,receiptHash:string){
   return managed(actor,async db=>{
    const src=await source(db,actor.tenantId,reviewId,unitId);
    const old=await prior(db,actor.tenantId,reviewId,unitId);
    if(!old)throw missing();
    if([old.proposed_by,old.owner_key,src.pin.ownerAccountId].includes(actor.userId))throw noManager();
    if(!src.current||!exact(old,src)||receiptHash!==old.receipt_hash)throw conflict();
    if(old.review_hash){
     if(old.reviewed_by!==actor.userId)throw conflict();
     return entryView(old);
    }
    const receipt=hash(['hoa-independent-receivable-review-v1',actor.tenantId,reviewId,unitId,receiptHash,actor.userId]);
    const reviewed=(await db.query<Entry>(`UPDATE hoa_receivable_source_attestations SET reviewed_at=now(),reviewed_by=$4,review_hash=$5
      WHERE tenant_id=$1 AND review_id=$2 AND unit_key=$3 AND reviewed_by IS NULL RETURNING ${fields}`,
      [actor.tenantId,reviewId,unitId,actor.userId,receipt])).rows[0];
    if(!reviewed)throw conflict();
    return entryView(reviewed);
   });
  },
 };
}
