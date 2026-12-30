import {createHash} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {z} from 'zod';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {appendVendorProgress,vendorProgressHistory,vendorProgressExists,vendorProgressKind,type VendorProgressInput} from './property-vendor-progress.js';
import {assertVendorRoutingOpen,heldVendorIds,readVendorRoutingHold,saveVendorRoutingHold,vendorRoutingHoldInput} from './property-vendor-routing-hold.js';

type Query=Pick<PoolClient,'query'>;
type State='dispatched'|'proof_submitted'|'accepted';
type Row={tenant_id:string;job_id:string;unit_id:string|null;vendor_id:string|null;instructions:string;proof:string|null;state:State;
  dispatched_at:Date;proof_at:Date|null;accepted_at:Date|null;revoked_at:Date|null;dispatched_by:string|null;revoked_by:string|null;accepted_by:string|null};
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
// A mutable internal contact card is not a portal grant or dispatch authority.
export const vendorDirectoryInput=z.object({company:z.string().trim().min(2).max(120),
  trades:z.string().trim().min(2).max(200),contact:z.string().trim().max(160),
  phone:z.string().trim().max(60),email:z.union([z.literal(''),z.string().trim().email().max(160)]),
  privateNote:z.string().trim().max(500),sourceConfirmed:z.literal(true)}).strict();
type VendorProfile=z.infer<typeof vendorDirectoryInput>;
const directoryKind='private_hoa_vendor_directory_v1';
function profileKey(tenant:string,vendorId:string){
  const key=createHash('sha256').update(JSON.stringify([directoryKind,tenant,vendorId])).digest('hex');
  return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
}
// Immutable original proof binds exactly one possible corrective work record. Native timestamps and actors
// prove the original revocation and successor dispatch occurred together; no guessed lineage or free-text ID.
function correctionId(tenant:string,id:string,digest:string){const key=createHash('sha256').update(JSON.stringify(['hoa-vendor-proof-correction-v1',tenant,id,digest])).digest('hex');
 return `${key.slice(0,8)}-${key.slice(8,12)}-8${key.slice(13,16)}-8${key.slice(17,20)}-${key.slice(20,32)}`;}
const scopeCorrectionKind='private_hoa_vendor_unstarted_scope_correction_v1';
const scopeCorrectionInput=z.object({assignmentDigest:z.string().regex(/^[a-f0-9]{64}$/),instructions:z.string().trim().min(10).max(1500),reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict();
export const vendorScopeCorrectionInput=scopeCorrectionInput;
type ScopeCorrection=z.infer<typeof scopeCorrectionInput>;
const scopeCorrectionId=(tenant:string,job:string,digest:string,suffix:string)=>{const h=createHash('sha256').update(JSON.stringify([scopeCorrectionKind,tenant,job,digest,suffix])).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
const assignmentDigest=(r:Row)=>r.state==='dispatched'&&r.unit_id&&r.vendor_id&&r.proof===null
 ?createHash('sha256').update(JSON.stringify(['hoa-vendor-assignment-v1',r.tenant_id,r.job_id,r.unit_id,r.vendor_id,r.instructions,r.dispatched_at.toISOString()])).digest('hex'):null;
const routingView=(r:Row)=>({...vendorView(r),unitId:r.unit_id,vendorId:r.vendor_id,revokedAt:r.revoked_at,proofDigest:proofDigest(r),assignmentDigest:assignmentDigest(r)});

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
  async function directoryCard(db:Query,tenantId:string,vendorId:string,lock=false){
    const id=profileKey(tenantId,vendorId);
    const result=await db.query<{version:number;data:unknown}>(`SELECT version,data FROM module_workflow_items
      WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3
      AND status='recorded' AND deleted_at IS NULL ${lock?'FOR UPDATE':'FOR SHARE'}`,[id,tenantId,directoryKind]);
    if(!result.rows[0])return null;
    const parsed=vendorDirectoryInput.safeParse(result.rows[0].data);
    if(!parsed.success)throw conflict();
    return {version:result.rows[0].version,profile:parsed.data};
  }
  async function correctUnstarted(db:Query,actor:PropertyActor,id:string,input:ScopeCorrection,recover=false){
    await manager(db,actor);const old=await item(db,actor.tenantId,id);
    if(!old.unit_id||!old.vendor_id||assignmentDigest(old)!==input.assignmentDigest||input.instructions===old.instructions)throw conflict();
    const nextId=scopeCorrectionId(actor.tenantId,id,input.assignmentDigest,'replacement'),markerId=scopeCorrectionId(actor.tenantId,id,input.assignmentDigest,'receipt');
    const commandDigest=createHash('sha256').update(JSON.stringify([scopeCorrectionKind,actor.tenantId,actor.userId,id,input.assignmentDigest,input.instructions,input.reason])).digest('hex');
    const retained=(await db.query<{data:{commandDigest?:string;replacementId?:string;reason?:string};status:string;version:number;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,version,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,[actor.tenantId,markerId,propertyModuleSlug,scopeCorrectionKind])).rows[0];
    const next=(await db.query<Row>('SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR SHARE',[actor.tenantId,nextId])).rows[0];
    if(recover||retained||old.revoked_at||next){
      if(!retained||retained.status!=='recorded'||retained.version!==1||retained.deleted_at||retained.created_by_user_id!==actor.userId||retained.data.commandDigest!==commandDigest||retained.data.replacementId!==nextId||retained.data.reason!==input.reason||!old.revoked_at||old.revoked_by!==actor.userId||!next||next.dispatched_by!==actor.userId||next.unit_id!==old.unit_id||next.vendor_id!==old.vendor_id||next.instructions!==input.instructions||next.dispatched_at.getTime()!==old.revoked_at.getTime())throw conflict();
      return {created:false,prior:routingView(old),replacement:routingView(next),reason:input.reason};
    }
    if(await vendorProgressExists(db,actor.tenantId,id))throw conflict();
    // Acknowledgment, prior offer changes, quotes and visit proposals belong to their own exact workflows.
    // All these writers share the locked native vendor-work row; optional tables may not be mounted.
    for(const table of ['hoa_vendor_offer_events','hoa_vendor_closeout_reviews','hoa_vendor_visit_proposals']){
      const exists=(await db.query<{present:boolean}>('SELECT to_regclass($1) IS NOT NULL AS present',[table])).rows[0]?.present;
      if(exists&&(await db.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND job_id=$2 LIMIT 1`,[actor.tenantId,id])).rows.length)throw conflict();
    }
    await liveUnit(db,actor.tenantId,old.unit_id);await vendor(db,actor.tenantId,old.vendor_id);
    const access=await resolveTenantModuleAccess(old.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
    if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw conflict();
    const saved=(await db.query<Row>(`INSERT INTO hoa_vendor_work(tenant_id,job_id,unit_id,vendor_id,instructions,dispatched_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[actor.tenantId,nextId,old.unit_id,old.vendor_id,input.instructions,actor.userId])).rows[0];
    const revoked=(await db.query<Row>(`UPDATE hoa_vendor_work SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND job_id=$2 AND revoked_at IS NULL AND state='dispatched' RETURNING *`,[actor.tenantId,id,actor.userId])).rows[0];
    if(!saved||!revoked||saved.dispatched_at.getTime()!==revoked.revoked_at?.getTime())throw conflict();
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private unstarted vendor scope correction','recorded',$6::jsonb)`,[markerId,actor.tenantId,actor.userId,propertyModuleSlug,scopeCorrectionKind,JSON.stringify({jobId:id,assignmentDigest:input.assignmentDigest,replacementId:nextId,commandDigest,reason:input.reason})]);
    return {created:true,prior:routingView(revoked),replacement:routingView(saved),reason:input.reason};
  }
  async function correctProof(db:Query,actor:PropertyActor,id:string,expected:string,instructions:string,readOnly:boolean){
    await manager(db,actor);const old=await item(db,actor.tenantId,id);
    if(old.state!=='proof_submitted'||!old.unit_id||!old.vendor_id||proofDigest(old)!==expected||instructions===old.instructions)throw conflict();
    const nextId=correctionId(actor.tenantId,id,expected);
    const next=(await db.query<Row>('SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR SHARE',[actor.tenantId,nextId])).rows[0];
    if(readOnly||old.revoked_at||next){
      if(!old.revoked_at||old.revoked_by!==actor.userId||!next||next.dispatched_by!==actor.userId||next.vendor_id!==old.vendor_id||next.unit_id!==old.unit_id||next.instructions!==instructions||next.dispatched_at.getTime()!==old.revoked_at.getTime())throw conflict();
      return {created:false,prior:routingView(old),replacement:routingView(next)};
    }
    await liveUnit(db,actor.tenantId,old.unit_id);await vendor(db,actor.tenantId,old.vendor_id);
    const access=await resolveTenantModuleAccess(old.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
    if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw conflict();
    const saved=(await db.query<Row>(`INSERT INTO hoa_vendor_work(tenant_id,job_id,unit_id,vendor_id,instructions,dispatched_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[actor.tenantId,nextId,old.unit_id,old.vendor_id,instructions,actor.userId])).rows[0];
    const revoked=(await db.query<Row>(`UPDATE hoa_vendor_work SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND job_id=$2 AND revoked_at IS NULL RETURNING *`,[actor.tenantId,id,actor.userId])).rows[0];
    if(!saved||!revoked||saved.dispatched_at.getTime()!==revoked.revoked_at?.getTime())throw conflict();
    return {created:true,prior:routingView(revoked),replacement:routingView(saved)};
  }
  return{
    correctUnstartedScope(actor:PropertyActor,id:string,input:ScopeCorrection,recover=false){return inTenant(actor,db=>correctUnstarted(db,actor,id,input,recover));},
    revokeUnstartedCohort(actor:PropertyActor,requestId:string,entries:{jobId:string;assignmentDigest:string}[],recover=false){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        if(entries.length<2||entries.length>10||new Set(entries.map(e=>e.jobId)).size!==entries.length)throw conflict();
        const ordered=[...entries].sort((a,b)=>a.jobId.localeCompare(b.jobId)),kind='private_hoa_vendor_revoke_cohort_v1';
        const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
        const commandDigest=sha([kind,actor.tenantId,actor.userId,requestId,ordered]),key=sha([kind,actor.tenantId,actor.userId,requestId]);
        const slot=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[slot]);
        const retained=(await db.query<{data:{commandDigest?:string};created_by_user_id:string|null;status:string;deleted_at:Date|null}>(`SELECT data,created_by_user_id,status,deleted_at FROM module_workflow_items
          WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,[actor.tenantId,slot,propertyModuleSlug,kind])).rows[0];
        const locked:Row[]=[];
        for(const e of ordered){const old=await item(db,actor.tenantId,e.jobId);if(!old.unit_id||!old.vendor_id||assignmentDigest(old)!==e.assignmentDigest)throw conflict();locked.push(old);}
        // Revocation never requires the vendor to remain eligible or the unit active: it removes access rather than grants it.
        if(retained||recover){
          if(!retained||retained.created_by_user_id!==actor.userId||retained.status!=='recorded'||retained.deleted_at||retained.data.commandDigest!==commandDigest||
            !locked[0].revoked_at||locked.some(r=>r.revoked_by!==actor.userId||r.revoked_at?.getTime()!==locked[0].revoked_at?.getTime()))throw conflict();
          return {created:false,requestId,work:locked.map(routingView)};
        }
        if(locked.some(r=>r.revoked_at))throw conflict();
        for(const r of locked)if(await vendorProgressExists(db,actor.tenantId,r.job_id))throw conflict();
        const saved=[];
        for(const old of locked){const row=(await db.query<Row>(`UPDATE hoa_vendor_work SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND job_id=$2 AND revoked_at IS NULL AND state='dispatched' RETURNING *`,[actor.tenantId,old.job_id,actor.userId])).rows[0];
          if(!row)throw conflict();saved.push(row);}
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private unstarted vendor revocation cohort','recorded',$6::jsonb)`,[slot,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({commandDigest})]);
        return {created:true,requestId,work:saved.map(routingView)};
      });
    },
    returnProofCohort(actor:PropertyActor,entries:{jobId:string;proofDigest:string;instructions:string}[],recover=false){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.jobId)).size!==entries.length)throw conflict();
        // Lock every original before making a change. An accepted, stale or
        // revoked-without-matching-replacement member cannot partially succeed.
        const ordered=[...entries].sort((a,b)=>a.jobId.localeCompare(b.jobId));
        const digest=createHash('sha256').update(JSON.stringify(['hoa-vendor-correction-cohort-v1',actor.tenantId,actor.userId,ordered])).digest('hex');
        const cohortId=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
        const originals=new Map<string,Row>();
        for(const entry of ordered){
          const old=await item(db,actor.tenantId,entry.jobId);
          if(old.state!=='proof_submitted'||!old.unit_id||!old.vendor_id||proofDigest(old)!==entry.proofDigest||entry.instructions===old.instructions)throw conflict();
          await liveUnit(db,actor.tenantId,old.unit_id);await vendor(db,actor.tenantId,old.vendor_id);
          const grant=await resolveTenantModuleAccess(old.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
          if(!grant.hasAccess||!['user','manager'].includes(grant.accessLevel))throw conflict();
          originals.set(entry.jobId,old);
        }
        const retained=(await db.query<{data:unknown;created_by_user_id:string;status:string;deleted_at:Date|null}>(`SELECT data,created_by_user_id,status,deleted_at FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type='private_hoa_vendor_correction_cohort_v1' FOR SHARE`,[cohortId,actor.tenantId,propertyModuleSlug])).rows[0];
        const exactReceipt=retained&&retained.created_by_user_id===actor.userId&&retained.status==='recorded'&&!retained.deleted_at&&(retained.data as {digest?:unknown})?.digest===digest;
        const existing=[...originals.values()].filter(old=>old.revoked_at!==null);
        if(existing.length||recover||retained){
          if(!exactReceipt||existing.length!==entries.length||!existing[0].revoked_at||existing.some(old=>old.revoked_by!==actor.userId||old.revoked_at?.getTime()!==existing[0].revoked_at?.getTime()))throw conflict();
          const results=[];for(const entry of entries){const r=await correctProof(db,actor,entry.jobId,entry.proofDigest,entry.instructions,true);if(r.created)throw conflict();results.push({prior:r.prior,replacement:r.replacement});}
          return {created:false,corrections:results};
        }
        const byId=new Map<string,{prior:ReturnType<typeof routingView>;replacement:ReturnType<typeof routingView>}>();
        for(const entry of ordered){const r=await correctProof(db,actor,entry.jobId,entry.proofDigest,entry.instructions,false);if(!r.created)throw conflict();byId.set(entry.jobId,{prior:r.prior,replacement:r.replacement});}
        const results=entries.map(entry=>byId.get(entry.jobId)!);
        if(new Set(results.map(r=>r.prior.revokedAt?.getTime())).size!==1)throw conflict();
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,'private_hoa_vendor_correction_cohort_v1','Private reviewed vendor correction cohort','recorded',$5::jsonb)`,[cohortId,actor.tenantId,actor.userId,propertyModuleSlug,JSON.stringify({digest})]);
        return {created:true,corrections:results};
      });
    },
    returnProof(actor:PropertyActor,id:string,digest:string,instructions:string){return inTenant(actor,db=>correctProof(db,actor,id,digest,instructions,false));},
    recoverReturnedProof(actor:PropertyActor,id:string,digest:string,instructions:string){return inTenant(actor,db=>correctProof(db,actor,id,digest,instructions,true));},
    saveRoutingHold(actor:PropertyActor,vendorId:string,input:z.infer<typeof vendorRoutingHoldInput>){
      return inTenant(actor,async db=>{await manager(db,actor);await vendor(db,actor.tenantId,vendorId);return saveVendorRoutingHold(db,actor,vendorId,input);});
    },
    directory(actor:PropertyActor,vendorId:string){
      return inTenant(actor,async db=>{
        await manager(db,actor);await vendor(db,actor.tenantId,vendorId);
        const card=await directoryCard(db,actor.tenantId,vendorId);
        const counts=(await db.query<{open:number;awaiting:number;accepted:number}>(`SELECT
          count(*) FILTER(WHERE state='dispatched')::int AS open,
          count(*) FILTER(WHERE state='proof_submitted')::int AS awaiting,
          count(*) FILTER(WHERE state='accepted')::int AS accepted
          FROM hoa_vendor_work w JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
          WHERE w.tenant_id=$1 AND w.vendor_id=$2 AND w.revoked_at IS NULL AND u.deleted_at IS NULL
          AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active'`,[actor.tenantId,vendorId])).rows[0];
        return {vendorId,version:card?.version??0,profile:card?.profile??null,counts,availability:await readVendorRoutingHold(db,actor.tenantId,vendorId)};
      });
    },
    saveDirectory(actor:PropertyActor,vendorId:string,expectedVersion:number,input:VendorProfile){
      return inTenant(actor,async db=>{
        await manager(db,actor);await vendor(db,actor.tenantId,vendorId);
        const id=profileKey(actor.tenantId,vendorId);
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[directoryKind+':'+id]);
        const old=await directoryCard(db,actor.tenantId,vendorId,true);
        const equal=old&&JSON.stringify(old.profile)===JSON.stringify(input);
        if(old&&old.version===expectedVersion+1&&equal)return {vendorId,...old};
        if((old?.version??0)!==expectedVersion)throw conflict();
        if(old&&equal)return {vendorId,...old};
        if(!old){
          const created=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,'hoa-property-management',$4,'Private vendor directory contact','recorded',$5::jsonb)
            ON CONFLICT(id) DO NOTHING RETURNING id`,[id,actor.tenantId,actor.userId,directoryKind,JSON.stringify(input)]);
          if(created.rowCount!==1)throw conflict();
        }else{
          await db.query(`UPDATE module_workflow_items SET data=$2::jsonb,version=version+1,updated_at=now() WHERE id=$1`,[id,JSON.stringify(input)]);
        }
        const saved=await directoryCard(db,actor.tenantId,vendorId);
        if(!saved)throw conflict();
        return {vendorId,...saved};
      });
    },
    intakeDirectoryBatch(actor:PropertyActor,requestId:string,entries:{vendorId:string;profile:VendorProfile}[],recover=false){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const membership=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];
        if(!membership)throw missing();
        const ordered=[...entries].sort((a,b)=>a.vendorId.localeCompare(b.vendorId));
        if(ordered.length<2||ordered.length>10||new Set(ordered.map(x=>x.vendorId)).size!==ordered.length)throw conflict();
        const kind='private_hoa_vendor_directory_intake_batch_v1';
        const key=createHash('sha256').update(JSON.stringify([kind,actor.tenantId,actor.userId,membership.id,requestId])).digest('hex');
        const marker=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
        const commandDigest=createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
        const cards=ordered.map(x=>({vendorId:x.vendorId,version:1,profileDigest:createHash('sha256').update(JSON.stringify(x.profile)).digest('hex')}));
        const receiptDigest=createHash('sha256').update(JSON.stringify(cards)).digest('hex');
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[kind+':'+marker]);
        const prior=(await db.query<{created_by_user_id:string|null;version:number;status:string;data:{commandDigest?:string;receiptDigest?:string}}>(`SELECT created_by_user_id,version,status,data FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,kind,marker])).rows[0];
        if(prior){if(prior.created_by_user_id!==actor.userId||prior.version!==1||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||prior.data.receiptDigest!==receiptDigest)throw conflict();return {created:false,requestId,cards};}
        if(recover)throw missing();
        // Lock the same per-vendor rows as individual contact edits. Never
        // overwrite an existing card or confer vendor/work access here.
        for(const entry of ordered){
          await vendor(db,actor.tenantId,entry.vendorId);
          const access=await resolveTenantModuleAccess(entry.vendorId,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
          if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
          const id=profileKey(actor.tenantId,entry.vendorId);await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[directoryKind+':'+id]);
          if(await directoryCard(db,actor.tenantId,entry.vendorId,true))throw conflict();
        }
        for(const entry of ordered){
          const id=profileKey(actor.tenantId,entry.vendorId);
          const created=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,$4,$5,'Private vendor directory contact','recorded',$6::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,
            [id,actor.tenantId,actor.userId,propertyModuleSlug,directoryKind,JSON.stringify(entry.profile)]);
          if(created.rowCount!==1)throw conflict();
        }
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Reviewed vendor contact intake batch','recorded',$6::jsonb)`,
          [marker,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({commandDigest,receiptDigest})]);
        return {created:true,requestId,cards};
      });
    },
    dispatchCohort(actor:PropertyActor,requestId:string,input:{vendorId:string;instructions:string;units:{unitId:string;jobId:string}[]},recover=false){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const ordered=[...input.units].sort((a,b)=>a.unitId.localeCompare(b.unitId));
        if(ordered.length<2||ordered.length>8||new Set(ordered.map(x=>x.unitId)).size!==ordered.length||new Set(ordered.map(x=>x.jobId)).size!==ordered.length)throw conflict();
        const kind='private_hoa_vendor_dispatch_cohort_v1';
        const key=createHash('sha256').update(JSON.stringify([kind,actor.tenantId,actor.userId,requestId])).digest('hex');
        const marker=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
        const digest=createHash('sha256').update(JSON.stringify([input.vendorId,input.instructions,ordered])).digest('hex');
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[kind+':'+marker]);
        const prior=(await db.query<{data:{digest?:string};created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(
          'SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE',[marker,actor.tenantId,propertyModuleSlug,kind])).rows[0];
        if(prior){
          if(prior.created_by_user_id!==actor.userId||prior.status!=='recorded'||prior.version!==1||prior.deleted_at||prior.data.digest!==digest)throw conflict();
          const work:ReturnType<typeof routingView>[]=[];
          for(const entry of ordered){const row=await item(db,actor.tenantId,entry.jobId);if(row.dispatched_by!==actor.userId||row.vendor_id!==input.vendorId||row.unit_id!==entry.unitId||row.instructions!==input.instructions)throw conflict();work.push(routingView(row));}
          return {created:false,work};
        }
        if(recover)throw conflict();
        for(const entry of ordered)await liveUnit(db,actor.tenantId,entry.unitId);
        await vendor(db,actor.tenantId,input.vendorId);
        await assertVendorRoutingOpen(db,actor.tenantId,input.vendorId);
        const work:ReturnType<typeof routingView>[]=[];
        for(const entry of [...ordered].sort((a,b)=>a.jobId.localeCompare(b.jobId))){
          const added=await db.query<Row>(`INSERT INTO hoa_vendor_work(tenant_id,job_id,unit_id,vendor_id,dispatched_by,instructions)
            VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,job_id) DO NOTHING RETURNING *`,
            [actor.tenantId,entry.jobId,entry.unitId,input.vendorId,actor.userId,input.instructions]);
          if(!added.rows[0])throw conflict();
          work.push(routingView(added.rows[0]));
        }
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private reviewed vendor dispatch cohort','recorded',$6::jsonb)`,
          [marker,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({digest})]);
        return {created:true,work:ordered.map(entry=>work.find(row=>row.id===entry.jobId)!)};
      });
    },
    dispatch(actor:PropertyActor,id:string,unitId:string,vendorId:string,instructions:string){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        await liveUnit(db,actor.tenantId,unitId);
        await vendor(db,actor.tenantId,vendorId);
        const existing=(await db.query<Row>('SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR UPDATE',[actor.tenantId,id])).rows[0];
        if(existing){if(existing.unit_id!==unitId||existing.vendor_id!==vendorId||existing.instructions!==instructions)throw conflict();return {created:false,work:routingView(existing)};}
        await assertVendorRoutingOpen(db,actor.tenantId,vendorId);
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
        const pausedVendorIds=await heldVendorIds(db,actor.tenantId,vendors.rows.map(v=>v.id));
        return {units:units.rows,vendors:vendors.rows,...(pausedVendorIds.length?{pausedVendorIds}:{})};
      });
    },
    queue(actor:PropertyActor){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        const result=await db.query<Row>(`
          SELECT * FROM hoa_vendor_work WHERE tenant_id=$1 ORDER BY dispatched_at DESC,job_id LIMIT 100
        `,[actor.tenantId]);
        const progressed=await db.query<{job_id:string}>(`SELECT DISTINCT data->>'jobId' AS job_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'jobId'=ANY($4::text[])`,[actor.tenantId,propertyModuleSlug,vendorProgressKind,result.rows.map(row=>row.job_id)]);
        const hasProgress=new Set(progressed.rows.map(r=>r.job_id));
        return {work:result.rows.map(row=>({...routingView(row),...(hasProgress.has(row.job_id)?{hasProgress:true}:{})}))};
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
    readProgress(actor:PropertyActor,id:string){
      return inTenant(actor,async db=>{
        let row:Row;
        if(actor.manager){await manager(db,actor);row=await item(db,actor.tenantId,id);}
        else{await vendor(db,actor.tenantId,actor.userId);row=await item(db,actor.tenantId,id,actor.userId);await liveUnit(db,actor.tenantId,row.unit_id);}
        const access=actor.manager?null:await resolveTenantModuleAccess(actor.userId,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
        if(!actor.manager&&(!access?.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)))throw missing();
        const history=await vendorProgressHistory(db,actor.tenantId,row);
        return {jobId:id,...history,canRecord:!actor.manager&&row.state==='dispatched'&&history.history.length<20};
      });
    },
    recordProgress(actor:PropertyActor,id:string,input:VendorProgressInput,recover=false){
      return inTenant(actor,async db=>{
        await vendor(db,actor.tenantId,actor.userId);const row=await item(db,actor.tenantId,id,actor.userId);
        await liveUnit(db,actor.tenantId,row.unit_id);
        const access=await resolveTenantModuleAccess(actor.userId,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
        if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
        return appendVendorProgress(db,actor.tenantId,row,input,row.state==='dispatched',recover);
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
    acceptReviewedCohort(actor:PropertyActor,entries:{jobId:string;proofDigest:string}[],recover=false){
      return inTenant(actor,async db=>{
        await manager(db,actor);
        if(entries.length<2||entries.length>10||new Set(entries.map(e=>e.jobId)).size!==entries.length)throw conflict();
        // Ordered locks avoid competing cohort deadlocks. Each exact native proof is independently reviewed.
        const locked=new Map<string,Row>();
        for(const entry of [...entries].sort((a,b)=>a.jobId.localeCompare(b.jobId))){
          const row=await item(db,actor.tenantId,entry.jobId);
          if(row.revoked_at||row.vendor_id===actor.userId||!row.vendor_id||proofDigest(row)!==entry.proofDigest||
            !['accepted','proof_submitted'].includes(row.state))throw conflict();
          await liveUnit(db,actor.tenantId,row.unit_id);
          locked.set(entry.jobId,row);
        }
        const rows=entries.map(e=>locked.get(e.jobId)!);
        const already=rows.filter(row=>row.state==='accepted');
        if(already.length||recover){
          if(already.length!==rows.length||!rows[0].accepted_at||rows.some(row=>row.accepted_by!==actor.userId||
            row.accepted_at?.getTime()!==rows[0].accepted_at?.getTime()))throw conflict();
          return {created:false,work:rows.map(routingView)};
        }
        const accepted=[];
        for(const row of rows){
          const updated=await db.query<Row>(`UPDATE hoa_vendor_work SET state='accepted',accepted_by=$3,accepted_at=now()
            WHERE tenant_id=$1 AND job_id=$2 AND state='proof_submitted' AND revoked_at IS NULL RETURNING *`,
            [actor.tenantId,row.job_id,actor.userId]);
          if(updated.rows.length!==1)throw conflict();
          accepted.push(routingView(updated.rows[0]));
        }
        return {created:true,work:accepted};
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
