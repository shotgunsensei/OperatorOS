import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
type Input={occupantToken:string;sourceToken:string;startOn:string;endBefore:string;expectedPriorHash:string|null;changeKind:'initial'|'date-correction'};
type Receipt={track_id:string;event_id:string;revision:number;occupant_token:string;source_token:string;start_on:string;end_before:string;
 prior_hash:string|null;proposal_hash:string;change_kind:Input['changeKind'];proposed_by:string;proposed_at:Date;
 approved_by:string|null;approved_at:Date|null;approval_hash:string|null};
const fields='track_id,event_id,revision,occupant_token,source_token,start_on::text,end_before::text,prior_hash,proposal_hash,change_kind,proposed_by,proposed_at,approved_by,approved_at,approval_hash';
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const view=(r:Receipt)=>({trackId:r.track_id,eventId:r.event_id,version:r.revision,occupantToken:r.occupant_token,sourceToken:r.source_token,
 startOn:r.start_on,endBefore:r.end_before,priorHash:r.prior_hash,proposalHash:r.proposal_hash,changeKind:r.change_kind,
 proposedAt:r.proposed_at,approvedAt:r.approved_at,approvalHash:r.approval_hash,syntheticOnly:true as const});

export async function applyPropertyDatedOccupancySchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_synthetic_occupancy_records(
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,unit_key varchar(36) NOT NULL,
  track_id uuid NOT NULL,event_id uuid NOT NULL,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 100),
  occupant_token text NOT NULL CHECK(occupant_token~'^FIX-PERSON-[A-Z0-9]{3,16}$'),
  source_token text NOT NULL CHECK(source_token~'^FIX-SOURCE-[A-Z0-9]{3,16}$'),
  start_on date NOT NULL,end_before date NOT NULL,
  prior_hash text,proposal_hash text NOT NULL CHECK(proposal_hash~'^[a-f0-9]{64}$'),
  change_kind text NOT NULL,proposed_by varchar(36) NOT NULL,proposed_at timestamptz NOT NULL DEFAULT now(),
  approved_by varchar(36),approved_at timestamptz,approval_hash text,
  PRIMARY KEY(tenant_id,unit_key,track_id,event_id),
  CONSTRAINT hoa_synthetic_occupancy_version_once UNIQUE(tenant_id,unit_key,track_id,revision),
  CONSTRAINT hoa_synthetic_occupancy_approval_once UNIQUE(tenant_id,unit_key,track_id,approval_hash),
  CONSTRAINT hoa_synthetic_occupancy_prior_fk FOREIGN KEY(tenant_id,unit_key,track_id,prior_hash)
    REFERENCES hoa_synthetic_occupancy_records(tenant_id,unit_key,track_id,approval_hash),
  CONSTRAINT hoa_synthetic_occupancy_dates CHECK(start_on<end_before AND start_on>=DATE '2000-01-01' AND end_before<=DATE '2099-12-31'),
  CONSTRAINT hoa_synthetic_occupancy_version_shape CHECK(
    (revision=1 AND prior_hash IS NULL AND change_kind='initial') OR (revision>1 AND prior_hash IS NOT NULL AND change_kind='date-correction')),
  CONSTRAINT hoa_synthetic_occupancy_review_shape CHECK(
    (approved_by IS NULL AND approved_at IS NULL AND approval_hash IS NULL) OR
    (approved_by IS NOT NULL AND approved_at IS NOT NULL AND approval_hash~'^[a-f0-9]{64}$' AND approval_hash IS NOT NULL AND approved_by<>proposed_by))
 )`);
}
export async function verifyPropertyDatedOccupancySchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_synthetic_occupancy_records') AND convalidated AND conname IN
 ('hoa_synthetic_occupancy_records_pkey','hoa_synthetic_occupancy_version_once','hoa_synthetic_occupancy_approval_once',
  'hoa_synthetic_occupancy_prior_fk','hoa_synthetic_occupancy_dates','hoa_synthetic_occupancy_version_shape','hoa_synthetic_occupancy_review_shape')`);
 if(r.rows[0]?.total!==7)throw new Error('Synthetic HOA dated occupancy records unavailable');
}
export function propertyDatedOccupancyService(pool:Pick<Pool,'connect'>){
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

 async function unit(db:Query,tenantId:string,unitId:string,write:boolean){
  const row=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2
    AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
    ${write?'FOR UPDATE':'FOR SHARE'}`,[tenantId,unitId]);
  if(row.rowCount!==1)throw missing();
 }
 async function one(db:Query,actor:PropertyActor,unitId:string,track:string,eventId?:string){
  return (await db.query<Receipt>(`SELECT ${fields} FROM hoa_synthetic_occupancy_records
    WHERE tenant_id=$1 AND unit_key=$2 AND track_id=$3 ${eventId?'AND event_id=$4':''}
    ORDER BY revision DESC LIMIT 1`,[actor.tenantId,unitId,track,...(eventId?[eventId]:[])])).rows[0];
 }
 const latestApproved=`SELECT DISTINCT ON(track_id) ${fields} FROM hoa_synthetic_occupancy_records
   WHERE tenant_id=$1 AND unit_key=$2 AND approval_hash IS NOT NULL ORDER BY track_id,revision DESC`;
 return {
  audit(actor:PropertyActor,unitId:string,asOf:string){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,unitId,false);
    const r=await db.query<Receipt>(`SELECT * FROM (${latestApproved}) approved
      WHERE start_on::date<=$3::date AND end_before::date>$3::date ORDER BY track_id LIMIT 101`,[actor.tenantId,unitId,asOf]);
    if(r.rows.length>100)throw conflict();
    return {asOf,records:r.rows.map(view),syntheticOnly:true as const,noOccupancyInferenceFromAccess:true as const};
   });
  },
  history(actor:PropertyActor,unitId:string,track:string){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,unitId,false);
    const r=await db.query<Receipt>(`SELECT ${fields} FROM hoa_synthetic_occupancy_records
      WHERE tenant_id=$1 AND unit_key=$2 AND track_id=$3 ORDER BY revision DESC`,[actor.tenantId,unitId,track]);
    if(!r.rows.length)throw missing();
    return {records:r.rows.map(view),syntheticOnly:true as const};
   });
  },
  propose(actor:PropertyActor,unitId:string,track:string,id:string,input:Input){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,unitId,true);
    if(input.startOn>=input.endBefore)throw conflict();
    const original=await one(db,actor,unitId,track,id);
    if(original){
     if(original.proposed_by!==actor.userId||original.occupant_token!==input.occupantToken||original.source_token!==input.sourceToken||
       original.start_on!==input.startOn||original.end_before!==input.endBefore||original.change_kind!==input.changeKind||
       original.prior_hash!==input.expectedPriorHash)throw conflict();
     return {created:false,receipt:view(original)};
    }
    const last=await one(db,actor,unitId,track);
    if((last?.approval_hash??null)!==input.expectedPriorHash||(!last&&input.changeKind!=='initial')||
       (last&&(!last.approval_hash||last.occupant_token!==input.occupantToken||last.revision>=100||
        input.changeKind!=='date-correction'||(last.start_on===input.startOn&&last.end_before===input.endBefore))))throw conflict();
    const revision=(last?.revision??0)+1;
    const fingerprint=hash(['hoa-fixture-dated-occupancy-v1',actor.tenantId,unitId,track,id,revision,
       input.occupantToken,input.sourceToken,input.startOn,input.endBefore,input.expectedPriorHash,input.changeKind,actor.userId]);
    const row=(await db.query<Receipt>(`INSERT INTO hoa_synthetic_occupancy_records
       (tenant_id,unit_key,track_id,event_id,revision,occupant_token,source_token,start_on,end_before,prior_hash,proposal_hash,change_kind,proposed_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$9::date,$10,$11,$12,$13) RETURNING ${fields}`,
      [actor.tenantId,unitId,track,id,revision,input.occupantToken,input.sourceToken,input.startOn,input.endBefore,
       input.expectedPriorHash,fingerprint,input.changeKind,actor.userId])).rows[0];
    return {created:true,receipt:view(row)};
   });
  },
  approve(actor:PropertyActor,unitId:string,track:string,id:string,proposalHash:string){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,unitId,true);
    const row=await one(db,actor,unitId,track,id),latest=await one(db,actor,unitId,track);
    if(!row)throw missing();
    if(row.proposed_by===actor.userId)throw noManager();
    if(row.proposal_hash!==proposalHash||latest?.event_id!==id)throw conflict();
    if(row.approval_hash){
     if(row.approved_by!==actor.userId)throw conflict();
     return view(row);
    }
    // Different opaque occupants can coexist. The same person may not have overlapping current intervals on this unit.
    const collisions=await db.query(`SELECT 1 FROM (${latestApproved}) approved WHERE track_id<>$3
      AND occupant_token=$4 AND start_on::date<$6::date AND end_before::date>$5::date LIMIT 1`,
      [actor.tenantId,unitId,track,row.occupant_token,row.start_on,row.end_before]);
    if(collisions.rowCount)throw conflict();
    const approvalHash=hash(['hoa-fixture-dated-occupancy-approval-v1',actor.tenantId,unitId,track,id,proposalHash,actor.userId]);
    const signed=(await db.query<Receipt>(`UPDATE hoa_synthetic_occupancy_records SET approved_at=now(),approved_by=$5,approval_hash=$6
      WHERE tenant_id=$1 AND unit_key=$2 AND track_id=$3 AND event_id=$4 AND approved_at IS NULL RETURNING ${fields}`,
      [actor.tenantId,unitId,track,id,actor.userId,approvalHash])).rows[0];
    if(!signed)throw conflict();
    return view(signed);
   });
  },
 };
}
