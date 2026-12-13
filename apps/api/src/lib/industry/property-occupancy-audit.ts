import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');

export function propertyOccupancyAuditService(pool:Pick<Pool,'connect'>){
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
  audit(actor:PropertyActor,unitId:string,asOf:string){
   return managed(actor,async db=>{
    const unit=(await db.query<{label:string}>(`
      SELECT concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS label
      FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE
    `,[actor.tenantId,unitId])).rows[0];
    if(!unit)throw missing();
    // changed_at is the portal grant's latest state change, never an effective occupancy boundary.
    const grants=(await db.query<{label:string;changed_at:Date;observed_at:Date}>(`
      SELECT coalesce(nullif(btrim(u.name),''),'Unnamed portal account') AS label,r.changed_at,
        statement_timestamp() AS observed_at
      FROM hoa_case_residents r
      JOIN tenant_users m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.role='member'
      JOIN users u ON u.id=r.user_id AND u.deleted_at IS NULL AND u.status='active'
      JOIN hoa_case_portal_principals p ON p.tenant_id=r.tenant_id AND p.user_id=r.user_id
      WHERE r.tenant_id=$1 AND r.unit_id=$2 AND r.active
      ORDER BY lower(u.name),r.changed_at,r.user_id LIMIT 101
    `,[actor.tenantId,unitId])).rows;
    return {unit:{id:unitId,label:unit.label},asOf,occupancy:{state:'unresolved' as const,
      reason:'Dated same-unit occupancy records are not available. Portal access and ownership do not establish occupancy.'},
      currentPortalGrants:{state:grants.length>100?'withheld-over-limit' as const:'access-evidence-only' as const,
        observedAt:grants[0]?.observed_at??new Date(),
        rows:grants.length>100?[]:grants.map(grant=>({label:grant.label,grantStateChangedAt:grant.changed_at,
          evidence:'undated-portal-access-only' as const}))}};
   });
  },
 };
}
