import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Pin={unitId:string;ownerAccountId:string;ownershipReceiptId:string};
type Item={review_id:string;effective_on:string;label:string;cents_per_unit:number;inputs:Pin[];state:'previewed'|'approved';
  created_at:Date;approved_at:Date|null};
type Preview={effectiveOn:string;label:string;centsPerUnit:number;unitIds:string[]};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const allFields='review_id,effective_on::text,label,cents_per_unit,inputs,state,created_at,approved_at';
const digest=(row:Item)=>createHash('sha256').update(JSON.stringify([row.review_id,row.effective_on,row.label,row.cents_per_unit,
  row.inputs.map(pin=>[pin.unitId,pin.ownerAccountId,pin.ownershipReceiptId])])).digest('hex');
const view=(row:Item)=>({id:row.review_id,effectiveOn:row.effective_on,label:row.label,centsPerUnit:row.cents_per_unit,
  reviewDigest:digest(row),totalCents:row.cents_per_unit*row.inputs.length,units:row.inputs,state:row.state,createdAt:row.created_at,approvedAt:row.approved_at});

export async function applyPropertyAssessmentReviewSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_assessment_reviews(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      review_id uuid NOT NULL,
      effective_on date NOT NULL,
      label text NOT NULL,
      cents_per_unit integer NOT NULL,
      inputs jsonb NOT NULL,
      state text NOT NULL DEFAULT 'previewed',
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      approved_at timestamptz,
      PRIMARY KEY(tenant_id,review_id),
      CONSTRAINT hoa_assessment_review_effective CHECK(effective_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
      CONSTRAINT hoa_assessment_review_label CHECK(char_length(label) BETWEEN 4 AND 120),
      CONSTRAINT hoa_assessment_review_cents CHECK(cents_per_unit BETWEEN 1 AND 1000000),
      CONSTRAINT hoa_assessment_review_units CHECK(CASE WHEN jsonb_typeof(inputs)='array' THEN jsonb_array_length(inputs) BETWEEN 1 AND 100 ELSE false END),
      CONSTRAINT hoa_assessment_review_state CHECK((state='previewed' AND approved_at IS NULL AND approved_by IS NULL)
        OR (state='approved' AND approved_at IS NOT NULL))
    );
  `);
}
export async function verifyPropertyAssessmentReviewSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_assessment_reviews_pkey','p',NULL),('hoa_assessment_reviews_tenant_id_fkey','f','c'),
        ('hoa_assessment_reviews_created_by_fkey','f','n'),('hoa_assessment_reviews_approved_by_fkey','f','n'),
        ('hoa_assessment_review_effective','c',NULL),('hoa_assessment_review_label','c',NULL),
        ('hoa_assessment_review_cents','c',NULL),('hoa_assessment_review_units','c',NULL),('hoa_assessment_review_state','c',NULL)
      ) AS required(name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_assessment_reviews') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND to_regclass('hoa_unit_ownership_events') IS NOT NULL AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA assessment review schema is incomplete');
}

export function propertyAssessmentReviewService(pool:Pick<Pool,'connect'>){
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
  async function load(db:Query,tenantId:string,reviewId:string,lock=false){
    const review=await db.query<Item>(`
      SELECT ${allFields} FROM hoa_assessment_reviews WHERE tenant_id=$1 AND review_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenantId,reviewId]);
    return review.rows[0]??null;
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
  function sameInputs(stored:Item,inputs:Preview){
    return stored.effective_on===inputs.effectiveOn&&stored.label===inputs.label&&stored.cents_per_unit===inputs.centsPerUnit&&
      stored.inputs.length===inputs.unitIds.length&&stored.inputs.every((pin,index)=>pin.unitId===inputs.unitIds[index]);
  }
  return{
    preview(actor:PropertyActor,reviewId:string,input:Preview){
      return managed(actor,async db=>{
        const unitIds=[...input.unitIds].sort();
        if(!unitIds.length||unitIds.length>100||new Set(unitIds).size!==unitIds.length||
          !Number.isInteger(input.centsPerUnit)||input.centsPerUnit<1||input.centsPerUnit>1000000)throw conflict();
        const normalized={...input,unitIds};
        const previous=await load(db,actor.tenantId,reviewId);
        if(previous){
          if(!sameInputs(previous,normalized))throw conflict();
          return {created:false,review:view(previous)};
        }
        const pins=await pinned(db,actor.tenantId,unitIds,input.effectiveOn);
        const result=await db.query<Item>(`
          INSERT INTO hoa_assessment_reviews(tenant_id,review_id,effective_on,label,cents_per_unit,inputs,created_by)
          VALUES($1,$2,$3::date,$4,$5,$6::jsonb,$7) ON CONFLICT(tenant_id,review_id) DO NOTHING RETURNING ${allFields}
        `,[actor.tenantId,reviewId,input.effectiveOn,input.label,input.centsPerUnit,JSON.stringify(pins),actor.userId]);
        if(result.rows[0])return {created:true,review:view(result.rows[0])};
        const raced=await load(db,actor.tenantId,reviewId);
        if(!raced||!sameInputs(raced,normalized))throw conflict();
        return {created:false,review:view(raced)};
      });
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
          ORDER BY name,id LIMIT 250
        `,[actor.tenantId]);
        return {units:units.rows};
      });
    },
    read(actor:PropertyActor,reviewId:string){
      return managed(actor,async db=>{
        const row=await load(db,actor.tenantId,reviewId);
        if(!row)throw missing();
        return view(row);
      });
    },
    approve(actor:PropertyActor,reviewId:string,reviewDigest:string){
      return managed(actor,async db=>{
        const row=await load(db,actor.tenantId,reviewId,true);
        if(!row)throw missing();
        if(digest(row)!==reviewDigest)throw conflict();
        if(row.state==='approved')return view(row);
        let fresh:Pin[];
        try{fresh=await pinned(db,actor.tenantId,row.inputs.map(pin=>pin.unitId),row.effective_on);}
        catch(error){if(error instanceof PropertyCaseError)throw conflict();throw error;}
        if(fresh.some((pin,index)=>{
          const old=row.inputs[index];
          return pin.unitId!==old.unitId||pin.ownerAccountId!==old.ownerAccountId||pin.ownershipReceiptId!==old.ownershipReceiptId;
        }))throw conflict();
        const approved=await db.query<Item>(`
          UPDATE hoa_assessment_reviews SET state='approved',approved_by=$3,approved_at=now()
          WHERE tenant_id=$1 AND review_id=$2 RETURNING ${allFields}
        `,[actor.tenantId,reviewId,actor.userId]);
        return view(approved.rows[0]);
      });
    },
  };
}
