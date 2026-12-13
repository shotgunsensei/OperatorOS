import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import type {SyntheticBankRow} from './property-synthetic-bank-preview.js';
type Query=Pick<PoolClient,'query'>;
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
export type FixtureEvidence={occurredOn:string;direction:'debit'|'credit';cents:number;fixtureKind:'fixture-bank-direction'|'fixture-operational-only'};
type MatchReason='out-of-window'|'duplicate-bank-row'|'no-eligible-exact-evidence'|'wrong-direction'|'non-bank-source-only'|'multiple-equal-candidates'|'one-exact-candidate-only';
export function classifySyntheticBankCandidates(rows:SyntheticBankRow[],evidence:FixtureEvidence[],from:string,to:string){
 return rows.map(row=>{
   function result(reason:MatchReason,testCandidateCount=0){
    return {ordinal:row.ordinal,reason,testCandidateCount};
   }
   if(row.occurredOn<from||row.occurredOn>to)return result('out-of-window');
   if(row.duplicate)return result('duplicate-bank-row');
   const same=evidence.filter(item=>item.occurredOn===row.occurredOn&&item.cents===row.cents);
   const scoped=same.filter(item=>item.fixtureKind==='fixture-bank-direction');
   const exact=scoped.filter(item=>item.direction===row.direction).length;
   if(exact>1)return result('multiple-equal-candidates',exact);
   if(exact===1)return result('one-exact-candidate-only',1);
   if(scoped.some(item=>item.direction!==row.direction))return result('wrong-direction');
   if(same.length)return result('non-bank-source-only');
   return result('no-eligible-exact-evidence');
 });
}

export async function applyPropertySyntheticBankMatchingSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_synthetic_bank_match_fixtures(
   tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,evidence_id uuid NOT NULL,
   occurred_on date NOT NULL,direction text NOT NULL CHECK(direction IN ('debit','credit')),
   cents integer NOT NULL CHECK(cents BETWEEN 1 AND 999999999),
   fixture_kind text NOT NULL CHECK(fixture_kind IN ('fixture-bank-direction','fixture-operational-only')),
   prepared_by varchar(36) NOT NULL,independent_witness varchar(36) NOT NULL,witnessed_at timestamptz NOT NULL,
   PRIMARY KEY(tenant_id,evidence_id),
   CONSTRAINT hoa_synthetic_bank_match_distinct CHECK(prepared_by<>independent_witness)
 )`);
}
export async function verifyPropertySyntheticBankMatchingSchema(db:Query){
 const result=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_synthetic_bank_match_fixtures') AND convalidated AND conname IN
 ('hoa_synthetic_bank_match_fixtures_pkey','hoa_synthetic_bank_match_distinct','hoa_synthetic_bank_match_fixtures_fixture_kind_check',
 'hoa_synthetic_bank_match_fixtures_direction_check','hoa_synthetic_bank_match_fixtures_cents_check',
 'hoa_synthetic_bank_match_fixtures_tenant_id_fkey')`);
 if(result.rows[0]?.total!==6)throw new Error('Missing synthetic HOA matching schema');
}
export function propertySyntheticBankMatchingService(pool:Pick<Pool,'connect'>){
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
  examine(actor:PropertyActor,previewId:string,fingerprint:string,from:string,to:string){
   return managed(actor,async db=>{
    const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(to+'T00:00:00Z');
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||end-start>30*86400000)throw conflict();
    const preview=(await db.query<{fingerprint:string;normalized_rows:SyntheticBankRow[]}>(`
     SELECT fingerprint,normalized_rows FROM hoa_synthetic_bank_previews
      WHERE tenant_id=$1 AND id=$2 AND created_by=$3 FOR SHARE
    `,[actor.tenantId,previewId,actor.userId])).rows[0];
    if(!preview)throw missing();
    if(preview.fingerprint!==fingerprint)throw conflict();
    const evidence=(await db.query<FixtureEvidence>(`
     SELECT e.occurred_on::text AS "occurredOn",e.direction,e.cents,e.fixture_kind AS "fixtureKind"
     FROM hoa_synthetic_bank_match_fixtures e
     WHERE e.tenant_id=$1 AND e.occurred_on BETWEEN $2::date AND $3::date AND e.witnessed_at<=now()
       AND e.prepared_by<>$4 AND e.independent_witness<>$4
       AND NOT EXISTS(
         SELECT 1 FROM unnest(ARRAY[e.prepared_by,e.independent_witness]) AS participant(id)
         WHERE NOT EXISTS(
           SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
           WHERE m.tenant_id=e.tenant_id AND m.user_id=participant.id AND m.role<>'viewer'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=e.tenant_id AND p.user_id=m.user_id)
            AND (m.role IN ('admin','owner') OR EXISTS(
             SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
             WHERE a.tenant_id=e.tenant_id AND a.user_id=m.user_id AND a.access_level IN ('manager','module_admin')
                AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
            ))
         )
       )
     ORDER BY e.evidence_id LIMIT 501
    `,[actor.tenantId,from,to,actor.userId])).rows;
    // A partial evidence snapshot is not allowed to establish exactness or ambiguity.
    if(evidence.length>500)throw conflict();
    return {previewFingerprint:preview.fingerprint,from,to,rows:classifySyntheticBankCandidates(preview.normalized_rows,evidence,from,to),
      syntheticCandidateOnly:true as const,noSettlementOrMatchingApplied:true as const};
   });
  },
 };
}
