import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {validatePropertyTimeZone} from './property-time-zone.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
type Source={job_id:string;unit_id:string;vendor_id:string;receipt_hash:string};
type Hold={job_id:string;offer_hash:string;hold_hash:string;held_at:Date;held_by:string};
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const view=(r:Hold)=>({jobId:r.job_id,offerHash:r.offer_hash,holdHash:r.hold_hash,heldAt:r.held_at});
const fields='job_id,offer_hash,hold_hash,held_at,held_by';
export async function applyPropertyVendorVisitHandoffSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_vendor_visit_holds(
   tenant_id varchar(36) NOT NULL,job_id uuid NOT NULL,offer_hash text NOT NULL CHECK(offer_hash~'^[a-f0-9]{64}$'),
   hold_hash text NOT NULL CHECK(hold_hash~'^[a-f0-9]{64}$'),held_at timestamptz NOT NULL DEFAULT now(),
   held_by varchar(36) NOT NULL,
   PRIMARY KEY(tenant_id,job_id,offer_hash),
   CONSTRAINT hoa_vendor_visit_hold_work_fk FOREIGN KEY(tenant_id,job_id)
     REFERENCES hoa_vendor_work(tenant_id,job_id) ON DELETE CASCADE
 )`);
}
export async function verifyPropertyVendorVisitHandoffSchema(db:Query){
 const result=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
   WHERE conrelid=to_regclass('hoa_vendor_visit_holds') AND convalidated AND conname IN
    ('hoa_vendor_visit_holds_pkey','hoa_vendor_visit_hold_work_fk','hoa_vendor_visit_holds_offer_hash_check','hoa_vendor_visit_holds_hold_hash_check')`);
 if(result.rows[0]?.total!==4)throw new Error('HOA vendor visit hold schema unavailable');
}
const sourceSQL=`
 SELECT w.job_id,w.unit_id,w.vendor_id,e.receipt_hash FROM hoa_vendor_work w
 JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
   AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
 JOIN LATERAL(SELECT kind,vendor_key,receipt_hash FROM hoa_vendor_offer_events
   WHERE tenant_id=w.tenant_id AND job_id=w.job_id ORDER BY revision DESC LIMIT 1)e
   ON e.kind='acknowledged' AND e.vendor_key=w.vendor_id
 JOIN hoa_case_portal_principals p ON p.tenant_id=w.tenant_id AND p.user_id=w.vendor_id
 JOIN tenant_users m ON m.tenant_id=w.tenant_id AND m.user_id=w.vendor_id AND m.role='member'
 JOIN users usr ON usr.id=w.vendor_id AND usr.status='active' AND usr.deleted_at IS NULL
 WHERE w.tenant_id=$1 AND w.revoked_at IS NULL AND w.state='dispatched'
 AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=w.tenant_id AND r.user_id=w.vendor_id AND r.active)
`;
export function propertyVendorVisitHandoffService(pool:Pick<Pool,'connect'>){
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

 return {
  queue(actor:PropertyActor){
   return managed(actor,async db=>{
    const current=(await db.query<Source&{hold_hash:string|null;held_at:Date|null}>(
      `SELECT source.*,h.hold_hash,h.held_at FROM (${sourceSQL}) source
       LEFT JOIN hoa_vendor_visit_holds h ON h.tenant_id=$1 AND h.job_id=source.job_id AND h.offer_hash=source.receipt_hash
       ORDER BY source.job_id LIMIT 80`,[actor.tenantId])).rows;
    const records=(await db.query<Hold>(`SELECT ${fields} FROM hoa_vendor_visit_holds
      WHERE tenant_id=$1 ORDER BY held_at DESC,job_id,offer_hash LIMIT 100`,[actor.tenantId])).rows;
    const jobs=[];
    for(const r of current){
      const access=await resolveTenantModuleAccess(r.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
      if(!access.hasAccess)continue;
      jobs.push({jobId:r.job_id,offerHash:r.receipt_hash,missing:['verified-property-timezone','local-start-and-end'] as const,
        hold:r.hold_hash?{jobId:r.job_id,offerHash:r.receipt_hash,holdHash:r.hold_hash,heldAt:r.held_at}:null});
    }
    return {jobs,history:records.map(view)};
   });
  },
  selected(actor:PropertyActor,jobId:string){
   return managed(actor,async db=>{
    const locked=await db.query('SELECT 1 FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR UPDATE',[actor.tenantId,jobId]);
    if(locked.rowCount!==1)throw missing();
    const current=(await db.query<Source>(sourceSQL+' AND w.job_id=$2 FOR SHARE OF u,p,m,usr',[actor.tenantId,jobId])).rows[0];
    if(!current)return {acceptedOffer:null};
    const access=await resolveTenantModuleAccess(current.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
    if(!access.hasAccess)return {acceptedOffer:null};
    // Zone declarations lock the unit UPDATE; the source read holds its SHARE lock.
    const zone=(await db.query<{event_hash:string;zone:string}>(`SELECT event_hash,zone FROM hoa_unit_time_zone_events
      WHERE tenant_id=$1 AND unit_key=$2 ORDER BY version DESC LIMIT 1`,[actor.tenantId,current.unit_id])).rows[0];
    const prior=(await db.query<Hold>(`SELECT ${fields} FROM hoa_vendor_visit_holds WHERE tenant_id=$1 AND job_id=$2 AND offer_hash=$3`,
      [actor.tenantId,jobId,current.receipt_hash])).rows[0];
    return {acceptedOffer:{unitId:current.unit_id,offerHash:current.receipt_hash,hold:prior?view(prior):null,
      unitZone:zone&&validatePropertyTimeZone(zone.zone)===zone.zone?{zone:zone.zone,zoneHash:zone.event_hash}:null}};
   });
  },
  hold(actor:PropertyActor,jobId:string,offerHash:string){
   return managed(actor,async db=>{
    // Serialize with revoke, proof submission and reassign, then read the latest offer under a fresh snapshot.
    const locked=await db.query('SELECT 1 FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR UPDATE',[actor.tenantId,jobId]);
    if(locked.rowCount!==1)throw missing();
    const current=(await db.query<Source>(sourceSQL+' AND w.job_id=$2 FOR SHARE OF u,p,m,usr',[actor.tenantId,jobId])).rows[0];
    if(!current||current.receipt_hash!==offerHash)throw conflict();
    const access=await resolveTenantModuleAccess(current.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
    if(!access.hasAccess)throw conflict();
    const prior=(await db.query<Hold>(`SELECT ${fields} FROM hoa_vendor_visit_holds
     WHERE tenant_id=$1 AND job_id=$2 AND offer_hash=$3`,[actor.tenantId,jobId,offerHash])).rows[0];
    if(prior){
      if(prior.held_by!==actor.userId)throw conflict();
      return {created:false,hold:view(prior)};
    }
    const holdHash=createHash('sha256').update(JSON.stringify(['hoa-visit-hold-v1',actor.tenantId,jobId,offerHash,actor.userId])).digest('hex');
    const written=(await db.query<Hold>(`INSERT INTO hoa_vendor_visit_holds(tenant_id,job_id,offer_hash,hold_hash,held_by)
       VALUES($1,$2,$3,$4,$5) RETURNING ${fields}`,[actor.tenantId,jobId,offerHash,holdHash,actor.userId])).rows[0];
    return {created:true,hold:view(written)};
   });
  },
 };
}
