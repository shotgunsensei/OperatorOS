import {createHash} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type State='dispatched'|'proof_submitted'|'accepted';
type Row={tenant_id:string;job_id:string;unit_id:string|null;vendor_id:string|null;instructions:string;proof:string|null;state:State;
  dispatched_at:Date;proof_at:Date|null;accepted_at:Date|null;revoked_at:Date|null};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const managerRequired=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const vendorView=(r:Row)=>({id:r.job_id,instructions:r.instructions,state:r.state,proof:r.proof,
  dispatchedAt:r.dispatched_at,proofAt:r.proof_at,acceptedAt:r.accepted_at});
const proofDigest=(r:Row)=>r.proof!==null&&r.proof_at&&r.unit_id&&r.vendor_id
  ?createHash('sha256').update(JSON.stringify(['hoa-vendor-proof-v1',r.tenant_id,r.job_id,r.unit_id,r.vendor_id,
    r.instructions,r.dispatched_at.toISOString(),r.proof_at.toISOString(),r.proof])).digest('hex')
  :null;
// Manager-only; vendorView and the assigned device never get this fingerprint.
const routingView=(r:Row)=>({...vendorView(r),unitId:r.unit_id,vendorId:r.vendor_id,revokedAt:r.revoked_at,proofDigest:proofDigest(r)});

export async function applyPropertyVendorWorkSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_vendor_work (
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      job_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      vendor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      dispatched_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      accepted_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      instructions text NOT NULL CHECK (char_length(instructions) BETWEEN 10 AND 1500),
      proof text CHECK (char_length(proof) BETWEEN 10 AND 1500),
      state text NOT NULL DEFAULT 'dispatched' CHECK (state IN ('dispatched','proof_submitted','accepted')),
      dispatched_at timestamptz NOT NULL DEFAULT now(),
      proof_at timestamptz,
      accepted_at timestamptz,
      revoked_at timestamptz,
      revoked_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,job_id),
      CONSTRAINT hoa_vendor_work_valid_state CHECK (
        (state='dispatched' AND proof IS NULL AND proof_at IS NULL AND accepted_at IS NULL) OR
        (state='proof_submitted' AND proof IS NOT NULL AND proof_at IS NOT NULL AND accepted_at IS NULL) OR
        (state='accepted' AND proof IS NOT NULL AND proof_at IS NOT NULL AND accepted_at IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_hoa_vendor_scope ON hoa_vendor_work(tenant_id,vendor_id,dispatched_at DESC);
  `);
}

export async function verifyPropertyVendorWorkSchema(db:Query){
  const check=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_vendor_work_pkey','p',NULL),('hoa_vendor_work_valid_state','c',NULL),
        ('hoa_vendor_work_tenant_id_fkey','f','c'),('hoa_vendor_work_unit_id_fkey','f','n'),
        ('hoa_vendor_work_vendor_id_fkey','f','n'),('hoa_vendor_work_accepted_by_fkey','f','n'),
        ('hoa_vendor_work_dispatched_by_fkey','f','n'),('hoa_vendor_work_revoked_by_fkey','f','n'),
        ('hoa_vendor_work_instructions_check','c',NULL),('hoa_vendor_work_proof_check','c',NULL),
        ('hoa_vendor_work_state_check','c',NULL)
      ) AS required(name,kind,on_delete)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_vendor_work') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind
        AND (required.on_delete IS NULL OR c.confdeltype::text=required.on_delete)
      WHERE c.oid IS NULL
    )
      AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('idx_hoa_vendor_scope')
        AND indrelid=to_regclass('hoa_vendor_work') AND indisready AND indisvalid) AS ready
  `);
  if(!check.rows[0]?.ready)throw new Error('Database release verification failed: HOA vendor work schema is incomplete');
}

export function propertyVendorWorkService(pool:Pick<Pool,'connect'>){
  async function inTenant<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      await member(db,actor.tenantId,actor.userId);
      const result=await op(db);
      await db.query('COMMIT');
      return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function member(db:Query,tenantId:string,id:string){
    const result=await db.query<{role:string}>(`
      SELECT m.role FROM tenant_users m JOIN users u ON m.user_id=u.id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
    `,[tenantId,id]);
    if(result.rows.length!==1)throw missing();
    return result.rows[0].role;
  }
  async function liveUnit(db:Query,tenantId:string,id:string|null){
    if(!id)throw missing();
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
        AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE
    `,[tenantId,id]);
    if(result.rows.length!==1)throw missing();
  }
  async function manager(db:Query,actor:PropertyActor){
    const role=await member(db,actor.tenantId,actor.userId);
    if(!actor.manager||role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw managerRequired();
  }
  async function vendor(db:Query,tenantId:string,id:string){
    const role=await member(db,tenantId,id);
    if(role!=='member'||!(await isPropertyPortalOnly(db,tenantId,id)))throw missing();
    // This narrow field-work lane deliberately does not recruit resident or board accounts.
    const residence=await db.query(`
      SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND user_id=$2 AND active LIMIT 1 FOR SHARE
    `,[tenantId,id]);
    if(residence.rows.length)throw missing();
  }
  async function item(db:Query,tenantId:string,id:string,vendorId?:string){
    const result=await db.query<Row>(`
      SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2
        AND ($3::varchar IS NULL OR (vendor_id=$3 AND revoked_at IS NULL)) FOR UPDATE
    `,[tenantId,id,vendorId??null]);
    if(result.rows.length!==1)throw missing();
    return result.rows[0];
  }
  return{
    dispatch(actor:PropertyActor,id:string,unitId:string,vendorId:string,instructions:string){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        await liveUnit(db,actor.tenantId,unitId);
        await vendor(db,actor.tenantId,vendorId);
        const added=await db.query<Row>(`
          INSERT INTO hoa_vendor_work(tenant_id,job_id,unit_id,vendor_id,dispatched_by,instructions)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,job_id) DO NOTHING RETURNING *
        `,[actor.tenantId,id,unitId,vendorId,actor.userId,instructions]);
        if(added.rows[0])return {created:true,work:routingView(added.rows[0])};
        const prior=await item(db,actor.tenantId,id);
        if(prior.unit_id!==unitId||prior.vendor_id!==vendorId||prior.instructions!==instructions)throw conflict();
        return {created:false,work:routingView(prior)};
      });
    },
    visibility(actor:PropertyActor,allowVendorWorkspace:boolean){
      return inTenant(actor,async db=>{
        const role=await member(db,actor.tenantId,actor.userId);
        const restricted=await isPropertyPortalOnly(db,actor.tenantId,actor.userId);
        const canDispatchVendorWork=actor.manager&&role!=='viewer'&&!restricted;
        if(!allowVendorWorkspace||!restricted||role!=='member')return {canDispatchVendorWork,canVendorWork:false};
        const eligible=await db.query(`
          SELECT 1 FROM hoa_vendor_work w
          JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
          WHERE w.tenant_id=$1 AND w.vendor_id=$2 AND w.revoked_at IS NULL
            AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit'
            AND u.status='active' AND u.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM hoa_case_residents r
              WHERE r.tenant_id=w.tenant_id AND r.user_id=w.vendor_id AND r.active)
          LIMIT 1
        `,[actor.tenantId,actor.userId]);
        return {canDispatchVendorWork,canVendorWork:eligible.rows.length>0};
      });
    },
    options(actor:PropertyActor){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND deleted_at IS NULL AND status='active'
          ORDER BY name,id LIMIT 200
        `,[actor.tenantId]);
        const vendors=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM hoa_case_portal_principals p
          JOIN tenant_users m ON m.tenant_id=p.tenant_id AND m.user_id=p.user_id
          JOIN users u ON u.id=m.user_id
          WHERE p.tenant_id=$1 AND m.role='member' AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS (SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=p.tenant_id AND r.user_id=p.user_id AND r.active)
          ORDER BY u.name,u.id LIMIT 200
        `,[actor.tenantId]);
        return {units:units.rows,vendors:vendors.rows};
      });
    },
    queue(actor:PropertyActor){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const result=await db.query<Row>(`
          SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 ORDER BY dispatched_at DESC,job_id LIMIT 100
        `,[actor.tenantId]);
        return {work:result.rows.map(routingView)};
      });
    },
    assigned(actor:PropertyActor){
      return inTenant(actor,async db=>{
        await vendor(db,actor.tenantId,actor.userId);
        const result=await db.query<Row>(`
          SELECT w.* FROM hoa_vendor_work w JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
          WHERE w.tenant_id=$1 AND w.vendor_id=$2 AND w.revoked_at IS NULL AND u.module_slug='hoa-property-management'
            AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
          ORDER BY w.dispatched_at DESC,w.job_id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        return {work:result.rows.map(vendorView)};
      });
    },
    submitProof(actor:PropertyActor,id:string,proof:string){
      return inTenant(actor,async db=>{
        await vendor(db,actor.tenantId,actor.userId);
        const row=await item(db,actor.tenantId,id,actor.userId);
        await liveUnit(db,actor.tenantId,row.unit_id);
        if(row.proof!==null){
          if(row.proof!==proof)throw conflict();
          return vendorView(row);
        }
        const updated=await db.query<Row>(`
          UPDATE hoa_vendor_work SET proof=$3,state='proof_submitted',proof_at=now()
          WHERE tenant_id=$1 AND job_id=$2 RETURNING *
        `,[actor.tenantId,id,proof]);
        return vendorView(updated.rows[0]);
      });
    },
    revoke(actor:PropertyActor,id:string){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const row=await item(db,actor.tenantId,id);
        if(row.revoked_at)return routingView(row);
        const updated=await db.query<Row>(`
          UPDATE hoa_vendor_work SET revoked_by=$3,revoked_at=now()
          WHERE tenant_id=$1 AND job_id=$2 RETURNING *
        `,[actor.tenantId,id,actor.userId]);
        return routingView(updated.rows[0]);
      });
    },
    accept(actor:PropertyActor,id:string,expectedProof?:string){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const row=await item(db,actor.tenantId,id);
        if(row.revoked_at||(row.state!=='accepted'&&row.state!=='proof_submitted'))throw conflict();
        // The same row lock used by revocation and proof submission protects the
        // basis. Lock the exact live unit before either closeout path proceeds.
        await liveUnit(db,actor.tenantId,row.unit_id);
        const reviewed=proofDigest(row);
        if(!reviewed||(expectedProof!==undefined&&expectedProof!==reviewed))throw conflict();
        if(row.state==='accepted')return routingView(row);
        const updated=await db.query<Row>(`
          UPDATE hoa_vendor_work SET state='accepted',accepted_by=$3,accepted_at=now()
          WHERE tenant_id=$1 AND job_id=$2 RETURNING *
        `,[actor.tenantId,id,actor.userId]);
        return routingView(updated.rows[0]);
      });
    },
  };
}
